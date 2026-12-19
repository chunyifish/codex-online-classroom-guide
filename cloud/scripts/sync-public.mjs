import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceDir = join(dirname(root), 'public');
const targetDir = join(root, 'public');

// group.js 由 cloud/public/group.js 維護（支援 Cloudflare Realtime SFU），其餘共用檔案自根目錄 public/ 同步。
const sharedFiles = [
  'index.html',
  'soil-meet-logo.svg',
  'soil-meet-icon.svg',
  'style.css',
  'app.js',
  'classroom.js',
  'interact-tools.js',
  'captions.js',
  'breakout.js',
  'download.js',
  'lesson-recording.js',
  'teacher-tools.js',
  'attachments.js',
  'qrcode.js',
];

await mkdir(targetDir, { recursive: true });
for (const name of sharedFiles) {
  await copyFile(join(sourceDir, name), join(targetDir, name));
}
console.log(`已同步 ${sharedFiles.length} 個共用前端檔案至 cloud/public/。`);
