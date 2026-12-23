import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { config } from './config.js';
import { scrubSecrets } from './security.js';

/**
 * Text files (.txt, .csv) a person attaches to a request or follow-up. They are saved as UTF-8 in the synced data folder
 * (attachments/) so the AI host can read them, under a name unique across machines: FL<date>-<machine>-<id>.<ext>.
 * Records keep them in `files`, apart from `screenshots`: a machine on an older version ignores a field it does not
 * know, but would refuse a record whose screenshots hold a name that is not a picture.
 */
export const ATTACHMENT_NAME = /^FL\d{8}-[A-Za-z0-9_-]{1,40}-[a-f0-9]{8}\.(txt|csv)$/;
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_ATTACHMENTS = 5;

/** name: the file in attachments/; original: what the asker called it; size: bytes as saved. */
export const AttachmentSchema = z.object({ name: z.string().regex(ATTACHMENT_NAME), original: z.string().min(1).max(200), size: z.number().int().nonnegative() });
export type Attachment = z.infer<typeof AttachmentSchema>;

export const attachmentDir = (dataDir = config.dataDir) => path.join(dataDir, 'attachments');
export const attachmentPath = (name: string, dataDir = config.dataDir) => {
  if (!ATTACHMENT_NAME.test(name)) throw new Error(`${name} is not an attached file's name.`);
  return path.join(attachmentDir(dataDir), name);
};

const extension = (name: string) => /\.(txt|csv)$/i.exec(name)?.[1].toLowerCase() as 'txt' | 'csv' | undefined;
/** The asker's file name for display: no folder, no control characters, 200 characters at most (the end is kept). */
const displayName = (name: string) => (name.split(/[\\/]/).at(-1) ?? '').replace(/\p{C}/gu, '').trim().slice(-200);

/** The text of a file: UTF-8, UTF-16 with a byte order mark (Excel's "Unicode text"), else Windows-1252 (Excel's plain CSV). */
export function decodeText(bytes: Buffer): string | undefined {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined;
  let text: string;
  if (utf16) text = new TextDecoder(utf16).decode(bytes);
  else try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  return text.includes('\0') ? undefined : text; // text files have no NUL characters; binary files nearly always do
}

/** Saves one file sent as a data URL. Passwords and keys are redacted, as in typed text. Returns its name. */
export async function saveAttachment(original: string, dataUrl: string, { dataDir = config.dataDir, machine = config.machine, now = new Date() } = {}) {
  const type = extension(original); if (!type) throw new Error('Only .txt and .csv files can be attached.');
  const match = /^data:[^,]*;base64,([A-Za-z0-9+/=\s]*)$/i.exec(dataUrl); const bytes = Buffer.from(match?.[1] ?? '', 'base64');
  if (!bytes.length) throw new Error(`${displayName(original)} is empty.`);
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`${displayName(original)} is ${(bytes.length / 1048576).toFixed(1)} MB; 2 MB at most.`);
  const text = decodeText(bytes); if (text === undefined) throw new Error(`${displayName(original)} is not a text file.`);
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const name = `FL${day}-${machine.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'machine'}-${randomUUID().slice(0, 8)}.${type}`;
  await mkdir(attachmentDir(dataDir), { recursive: true });
  await writeFile(attachmentPath(name, dataDir), scrubSecrets(text, []) as string, { encoding: 'utf8', flag: 'wx' });
  return name;
}

/** Checks the files named in a request or follow-up: uploaded names that exist, not too many. The size is read from disk. */
export async function checkAttachments(input: unknown, dataDir = config.dataDir): Promise<Attachment[]> {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('files must be a list.');
  if (input.length > MAX_ATTACHMENTS) throw new Error(`Attach ${MAX_ATTACHMENTS} files at most.`);
  return Promise.all(input.map(async (item) => {
    const name = String(item?.name ?? '');
    if (!ATTACHMENT_NAME.test(name)) throw new Error(`${name || 'A file'} is not an uploaded file.`);
    const info = await stat(attachmentPath(name, dataDir)).catch(() => undefined);
    if (!info?.isFile()) throw new Error(`File ${name} was not found.`);
    return { name, original: displayName(String(item.original ?? '')) || name, size: info.size };
  }));
}

/** Lines in an attached file, so the AI knows whether one Read shows all of it. */
export async function countLines(file: string) { const text = await readFile(file, 'utf8'); return text ? text.replace(/\r?\n$/, '').split('\n').length : 0; }
