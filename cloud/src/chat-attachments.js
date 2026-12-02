const MiB = 1024 * 1024;
const day = 24 * 60 * 60 * 1000;
export const attachmentLimit = 10 * MiB;
export const classroomAttachmentLimit = 200 * MiB;
export const attachmentRetention = 90 * day;
export const uploadWindow = 15 * 60 * 1000;
export const attachmentIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

const office = {
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'word/document.xml'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'ppt/presentation.xml'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xl/workbook.xml'],
};
const decoder = new TextDecoder();

function matchesOfficePackage(bytes, requiredEntry) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = (offset, value) => offset >= 0 && offset + 4 <= bytes.length && view.getUint32(offset, true) === value;
  if (!signature(0, 0x04034b50)) return false;
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 65535);
  while (end >= earliest && (!signature(end, 0x06054b50) || end + 22 + view.getUint16(end + 20, true) !== bytes.length)) end--;
  if (end < earliest || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) return false;
  let cursor = view.getUint32(end + 16, true);
  if (cursor + view.getUint32(end + 12, true) !== end) return false;
  let manifest = false;
  let document = false;
  while (cursor < end) {
    if (cursor + 46 > end || !signature(cursor, 0x02014b50) || (view.getUint16(cursor + 8, true) & 1)) return false;
    const nameEnd = cursor + 46 + view.getUint16(cursor + 28, true);
    if (nameEnd > end) return false;
    const name = decoder.decode(bytes.subarray(cursor + 46, nameEnd));
    if (/vbaproject|(?:^|\/)activex\//i.test(name)) return false;
    manifest ||= name === '[Content_Types].xml';
    document ||= name === requiredEntry;
    cursor = nameEnd + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
  }
  return cursor === end && manifest && document;
}

export function recognizeAttachment(name, bytes) {
  const extension = name.toLowerCase().split('.').pop();
  const starts = (...signature) => signature.every((byte, index) => bytes[index] === byte);
  if ((extension === 'jpg' || extension === 'jpeg') && starts(255, 216, 255)) return 'image/jpeg';
  if (extension === 'png' && starts(137, 80, 78, 71, 13, 10, 26, 10)) return 'image/png';
  if (extension === 'webp' && decoder.decode(bytes.subarray(0, 4)) === 'RIFF' &&
      decoder.decode(bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  if (extension === 'pdf' && decoder.decode(bytes.subarray(0, 5)) === '%PDF-') return 'application/pdf';
  if (Object.hasOwn(office, extension) && matchesOfficePackage(bytes, office[extension][1])) return office[extension][0];
  return null;
}

export async function readAttachmentBytes(request, size) {
  if (!request.body) return null;
  const bytes = new Uint8Array(size);
  const reader = request.body.getReader();
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return offset === size ? bytes : null;
      if (offset + value.byteLength > size) {
        await reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export function publicAttachment(row, now = Date.now()) {
  const status = row.status === 'ready' && row.expires_at <= now ? 'expired' : row.status;
  return { id: row.id, filename: row.filename, mime: row.mime, size: row.size, expiresAt: row.expires_at, status };
}

export function attachmentKey(room, id) {
  return `class-chat/${room}/${id}`;
}

export function getAttachment(sql, id) {
  if (typeof id !== 'string' || !attachmentIdPattern.test(id)) return null;
  return sql.exec('SELECT * FROM chat_attachments WHERE id = ?', id).toArray()[0] ?? null;
}
