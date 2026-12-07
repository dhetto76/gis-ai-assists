import { randomUUID } from 'node:crypto';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

/**
 * Pictures a person pastes or attaches to a request or follow-up. They are saved in the synced data folder
 * (screenshots/) so the AI host can look at them. A name is the file name: SS<date>-<machine>-<id>.<ext>, unique
 * across machines without asking anyone. Older records may still name an SS0001-style id with no file.
 */
export const SCREENSHOT_NAME = /^(SS\d{4,}|SS\d{8}-[A-Za-z0-9_-]{1,40}-[a-f0-9]{8}\.(png|jpg|gif|webp))$/;
export const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
export const MAX_SCREENSHOTS = 6;

/** The image type from the file's first bytes; the browser's claimed type is not trusted. */
export function imageType(bytes: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | undefined {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return 'gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return undefined;
}

export const screenshotDir = (dataDir = config.dataDir) => path.join(dataDir, 'screenshots');
export const screenshotPath = (name: string, dataDir = config.dataDir) => {
  if (!SCREENSHOT_NAME.test(name)) throw new Error(`${name} is not a screenshot name.`);
  return path.join(screenshotDir(dataDir), name);
};

/** Saves one image sent as a data URL (data:image/png;base64,…). Returns its name. */
export async function saveScreenshot(dataUrl: string, { dataDir = config.dataDir, machine = config.machine, now = new Date() } = {}) {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl ?? ''));
  if (!match) throw new Error('Send the picture as an image (PNG, JPEG, GIF or WebP).');
  const bytes = Buffer.from(match[1], 'base64');
  if (!bytes.length) throw new Error('The picture is empty.');
  if (bytes.length > MAX_SCREENSHOT_BYTES) throw new Error(`The picture is ${(bytes.length / 1048576).toFixed(1)} MB; 8 MB at most.`);
  const type = imageType(bytes); if (!type) throw new Error('Only PNG, JPEG, GIF and WebP pictures can be attached.');
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const name = `SS${day}-${machine.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'machine'}-${randomUUID().slice(0, 8)}.${type}`;
  await mkdir(screenshotDir(dataDir), { recursive: true });
  await writeFile(screenshotPath(name, dataDir), bytes, { flag: 'wx' });
  return name;
}

/** Checks a list of names sent with a request or follow-up: valid names, files that exist, not too many. */
export async function checkScreenshots(input: unknown, dataDir = config.dataDir): Promise<string[]> {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('screenshots must be a list of names.');
  const names = [...new Set(input.map(String))];
  if (names.length > MAX_SCREENSHOTS) throw new Error(`Attach ${MAX_SCREENSHOTS} pictures at most.`);
  for (const name of names) {
    if (!SCREENSHOT_NAME.test(name) || !name.includes('.')) throw new Error(`${name} is not an uploaded picture.`);
    if (!(await stat(screenshotPath(name, dataDir)).catch(() => undefined))?.isFile()) throw new Error(`Picture ${name} was not found.`);
  }
  return names;
}
