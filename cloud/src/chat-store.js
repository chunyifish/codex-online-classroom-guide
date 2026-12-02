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

export function ensureChatSchema(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS chat_archives (
      room TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      teacher_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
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
  const rows = sql.exec('SELECT title, teacher_hash FROM chat_archives WHERE room = ?', room).toArray();
  if (!rows.length) return null;
  return { title: rows[0].title, teacherHash: rows[0].teacher_hash };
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
  if (typeof resume !== 'string' || !resumePattern.test(resume)) return null;
  const archive = chatArchiveInfo(sql, room);
  if (!archive) return null;
  const candidateHash = await sha256Hex(resume);
  let diff = archive.teacherHash.length ^ candidateHash.length;
  for (let i = 0; i < Math.min(archive.teacherHash.length, candidateHash.length); i++) {
    diff |= archive.teacherHash.charCodeAt(i) ^ candidateHash.charCodeAt(i);
  }
  if (diff !== 0) return null;
  return archive;
}

export async function exportChat(sql, room, resume, scope) {
  const archive = await authorizedArchive(sql, room, resume);
  if (!archive) return null;
  const metadata = { title: archive.title };
  if (scope === 'summary' || scope === 'history') {
    metadata.createdAt = sql.exec('SELECT created_at FROM chat_archives WHERE room = ?', room).toArray()[0]?.created_at;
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
