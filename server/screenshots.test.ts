import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkScreenshots, imageType, saveScreenshot, screenshotPath, SCREENSHOT_NAME } from './screenshots.js';
import { permissionPath } from './config.js';
import { ReplySchema, RequestSchema } from './model.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a picture')]);
const dataUrl = (bytes: Buffer, type = 'image/png') => `data:${type};base64,${bytes.toString('base64')}`;

describe('pasted pictures', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'shots-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('saves a pasted PNG under a name unique to this machine and reads back the same bytes', async () => {
    const name = await saveScreenshot(dataUrl(PNG), { dataDir: dir, machine: 'GIS-02', now: new Date('2026-12-07T10:00:00Z') });
    expect(name).toMatch(/^SS20261207-GIS-02-[a-f0-9]{8}\.png$/);
    expect(SCREENSHOT_NAME.test(name)).toBe(true);
    expect(await readFile(screenshotPath(name, dir))).toEqual(PNG);
    expect(await checkScreenshots([name], dir)).toEqual([name]);
  });

  it('judges the type by the bytes, not by what the browser claims', async () => {
    await expect(saveScreenshot(dataUrl(Buffer.from('<script>alert(1)</script>')), { dataDir: dir })).rejects.toThrow(/Only PNG, JPEG, GIF and WebP/);
    await expect(saveScreenshot('data:text/html;base64,PGh0bWw+', { dataDir: dir })).rejects.toThrow(/as an image/);
    const jpeg = await saveScreenshot(dataUrl(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), 'image/png'), { dataDir: dir });
    expect(jpeg.endsWith('.jpg')).toBe(true);
    expect(imageType(Buffer.from('GIF89a....'))).toBe('gif');
  });

  it('refuses pictures over 8 MB', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]);
    await expect(saveScreenshot(dataUrl(big), { dataDir: dir })).rejects.toThrow(/8 MB at most/);
  });

  it('accepts only names of pictures that were uploaded, never a path', async () => {
    await expect(checkScreenshots(['..\\..\\.env'], dir)).rejects.toThrow(/not an uploaded picture/);
    await expect(checkScreenshots(['SS20261207-GIS-02-0123abcd.png'], dir)).rejects.toThrow(/not found/);
    expect(() => screenshotPath('../x.png', dir)).toThrow();
    await expect(checkScreenshots(Array.from({ length: 7 }, (_, i) => `n${i}`), dir)).rejects.toThrow(/6 pictures at most/);
    expect(await checkScreenshots(undefined, dir)).toEqual([]);
  });

  it('keeps pictures on requests and follow-ups, and still reads old SS0001-style ids', () => {
    const name = 'SS20261207-GIS-02-0123abcd.png';
    const reply = ReplySchema.parse({ uid: crypto.randomUUID(), to: crypto.randomUUID(), sections: { conclusion: '(1 picture attached)', evidence: [] }, screenshots: [name], version: '0.4.3', via: 'person', by: 'Analyst', at: new Date().toISOString(), machine: 'GIS-02' });
    expect(reply.screenshots).toEqual([name]);
    const request = RequestSchema.parse({ id: 'AI0009', uid: crypto.randomUUID(), pack: 'data-qc', source: 'manual', question: 'What is this?', snapshot: {}, screenshots: ['SS0001', name], state: 'waiting-ai', waitingReason: 'New request', createdBy: 'A', createdAt: new Date().toISOString(), machine: 'GIS-02', toolVersion: '0.4.3' });
    expect(request.screenshots).toEqual(['SS0001', name]);
    expect(() => ReplySchema.parse({ ...reply, screenshots: ['../secret.png'] })).toThrow();
  });
});

describe('permission path for the AI round', () => {
  it('is relative to the app folder when the data folder is inside it', () => {
    expect(permissionPath(path.join(process.cwd(), 'data', 'screenshots'))).toBe('/data/screenshots/**');
  });
  it('is absolute (//) when the data folder is elsewhere', () => {
    const outside = path.resolve(process.cwd(), '..', 'shared-data', 'screenshots');
    const expected = process.platform === 'win32' ? `//${outside[0].toLowerCase()}${outside.slice(2).split(path.sep).join('/')}/**` : `/${outside}/**`;
    expect(permissionPath(outside)).toBe(expected);
  });
});
