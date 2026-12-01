import { createHash, timingSafeEqual } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = process.env.MEETING_CHAT_DIRECTORY || fileURLToPath(new URL('.classroom-data/', import.meta.url));
const roomPattern = /^[A-Za-z0-9_-]{16}$/;
const hash = value => createHash('sha256').update(value).digest();

async function readIfPresent(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export async function createChatArchive(room, title, teacher) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, room + '.json'), JSON.stringify({
    title, teacherHash: hash(teacher).toString('hex'),
  }), { flag: 'wx' });
}

export async function chatArchiveInfo(room) {
  if (typeof room !== 'string' || !roomPattern.test(room)) return null;
  const content = await readIfPresent(join(directory, room + '.json'));
  return content && JSON.parse(content);
}

export function appendChat(room, message) {
  return appendFile(join(directory, room + '.jsonl'), JSON.stringify(message) + '\n');
}

export async function exportChat(room, resume) {
  if (typeof resume !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(resume)) return null;
  const archive = await chatArchiveInfo(room);
  if (!archive || !timingSafeEqual(hash(resume), Buffer.from(archive.teacherHash, 'hex'))) return null;
  const jsonl = await readIfPresent(join(directory, room + '.jsonl'));
  const messages = (jsonl ?? '').split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { title: archive.title, messages };
}
