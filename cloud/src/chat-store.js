import { publicAttachment } from './chat-attachments.js';

const roomPattern = /^[A-Za-z0-9_-]{16}$/;
const resumePattern = /^[A-Za-z0-9_-]{32}$/;
const encoder = new TextEncoder();

export async function sha256Hex(value) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(String(value)));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function timingSafeEqualStrings(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const [a, b] = await Promise.all([sha256Hex(left), sha256Hex(right)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const HISTORY_TOKEN_TTL = 4 * 60 * 60 * 1000;

async function signHistoryExpiry(secret, expiresAt) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(`history:${expiresAt}`));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function issueHistoryToken(secret, now = Date.now(), ttlMs = HISTORY_TOKEN_TTL) {
  const expiresAt = Math.floor(now + ttlMs);
  const sig = await signHistoryExpiry(secret, expiresAt);
  return `${expiresAt}.${sig}`;
}

export async function verifyHistoryToken(secret, token, now = Date.now()) {
  if (typeof secret !== 'string' || !secret || typeof token !== 'string') return false;
  const match = token.match(/^(\d{10,16})\.([0-9a-f]{64})$/);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return false;
  const expected = await signHistoryExpiry(secret, expiresAt);
  return timingSafeEqualStrings(expected, match[2]);
}

export function ensureChatSchema(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS chat_archives (
      room TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      teacher_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS classroom_archive_trash (
      room TEXT PRIMARY KEY,
      trashed_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      room TEXT NOT NULL,
      name TEXT NOT NULL,
      teacher INTEGER NOT NULL,
      text TEXT NOT NULL,
      at TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'message'
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_room_seq
      ON chat_messages (room, seq);
    CREATE TABLE IF NOT EXISTS classroom_activities (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      room TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      UNIQUE (room, id)
    );
    CREATE TABLE IF NOT EXISTS chat_attachments (
      id TEXT PRIMARY KEY, room TEXT NOT NULL, owner TEXT NOT NULL,
      filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
      status TEXT NOT NULL, expires_at INTEGER NOT NULL, cleanup_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS chat_attachments_room ON chat_attachments (room);
    CREATE INDEX IF NOT EXISTS chat_attachments_cleanup ON chat_attachments (cleanup_at);
    CREATE TABLE IF NOT EXISTS class_captions (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      room TEXT NOT NULL,
      speaker TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      texts TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_class_captions_room_seq
      ON class_captions (room, seq);
  `);
  try {
    sql.exec("ALTER TABLE chat_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message'");
  } catch {
    // Column already exists on newly created or migrated databases.
  }
}

export function saveActivity(sql, room, kind, { id, ...details }) {
  sql.exec(`INSERT INTO classroom_activities (room, id, kind, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT (room, id) DO UPDATE SET payload = excluded.payload`, room, id, kind, JSON.stringify(details));
}

export function saveCaption(sql, room, { id, speaker, rawText, texts, startedAt, at }) {
  sql.exec(
    `INSERT INTO class_captions (id, room, speaker, raw_text, texts, started_at, at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET texts = excluded.texts`,
    id,
    room,
    speaker,
    rawText,
    JSON.stringify(texts),
    startedAt,
    at,
  );
}

export async function createChatArchive(sql, room, title, teacherResume) {
  const teacherHash = await sha256Hex(teacherResume);
  sql.exec(
    'INSERT INTO chat_archives (room, title, teacher_hash, created_at) VALUES (?, ?, ?, ?)',
    room,
    title,
    teacherHash,
    Date.now(),
  );
}

export function chatArchiveInfo(sql, room) {
  if (typeof room !== 'string' || !roomPattern.test(room)) return null;
  const rows = sql.exec(`SELECT title, teacher_hash, created_at, trashed_at
    FROM chat_archives LEFT JOIN classroom_archive_trash USING (room) WHERE chat_archives.room = ?`, room).toArray();
  if (!rows.length) return null;
  const { title, teacher_hash: teacherHash, created_at: createdAt, trashed_at: trashedAt } = rows[0];
  return { title, teacherHash, createdAt, trashedAt };
}

export function listChatArchives(sql) {
  return sql.exec(`SELECT chat_archives.room, chat_archives.title, chat_archives.created_at, classroom_archive_trash.trashed_at
    FROM chat_archives LEFT JOIN classroom_archive_trash USING (room)
    ORDER BY chat_archives.created_at DESC`).toArray()
    .map(row => ({
      room: row.room,
      title: row.title,
      createdAt: row.created_at,
      trashedAt: row.trashed_at ?? null,
    }));
}

export function appendChat(sql, room, message) {
  sql.exec(
    'INSERT OR IGNORE INTO chat_messages (id, room, name, teacher, text, at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)',
    message.id,
    room,
    message.name,
    message.teacher ? 1 : 0,
    message.text,
    message.at,
    message.announcement ? 'announcement' : 'message',
  );
}

export async function authorizedArchive(sql, room, resume) {
  if (typeof room !== 'string' || !roomPattern.test(room) || typeof resume !== 'string' || !resumePattern.test(resume)) return null;
  const candidateHash = await sha256Hex(resume);
  const archive = chatArchiveInfo(sql, room);
  if (!archive) return null;
  let diff = archive.teacherHash.length ^ candidateHash.length;
  for (let i = 0; i < Math.min(archive.teacherHash.length, candidateHash.length); i++) {
    diff |= archive.teacherHash.charCodeAt(i) ^ candidateHash.charCodeAt(i);
  }
  if (diff !== 0) return null;
  return archive;
}

export async function exportChat(sql, room, resume, scope, options = {}) {
  const archive = options.authorized ? chatArchiveInfo(sql, room) : await authorizedArchive(sql, room, resume);
  if (!archive) return null;
  if (scope === 'library') return { title: archive.title, createdAt: archive.createdAt, trashedAt: archive.trashedAt };
  if (archive.trashedAt) return null;
  const metadata = { title: archive.title };
  if (scope === 'summary' || scope === 'history') {
    metadata.createdAt = archive.createdAt;
  }
  if (scope === 'summary') return metadata;
  const attachments = new Map(sql.exec('SELECT * FROM chat_attachments WHERE room = ? AND status != ?', room, 'pending')
    .toArray().map(row => [row.id, publicAttachment(row)]));
  const rows = sql.exec(
    'SELECT id, name, teacher, text, at, kind FROM chat_messages WHERE room = ? ORDER BY seq ASC',
    room,
  ).toArray();
  return {
    ...metadata,
    ...(scope === 'history' ? {
      activities: sql.exec('SELECT id, kind, payload FROM classroom_activities WHERE room = ? ORDER BY seq', room)
        .toArray().map(row => ({ id: row.id, kind: row.kind, ...JSON.parse(row.payload) })),
      captions: sql.exec('SELECT id, speaker, raw_text, texts, started_at, at FROM class_captions WHERE room = ? ORDER BY seq ASC', room)
        .toArray().map(row => ({
          id: row.id,
          speaker: row.speaker,
          rawText: row.raw_text,
          texts: JSON.parse(row.texts),
          startedAt: row.started_at,
          at: row.at,
        })),
    } : {}),
    messages: rows.map(row => ({
      id: row.id,
      name: row.name,
      teacher: Boolean(row.teacher),
      text: row.text,
      at: row.at,
      ...(attachments.has(row.id) ? { attachment: attachments.get(row.id) } : {}),
      ...(row.kind === 'announcement' ? { announcement: true } : {}),
    })),
  };
}
