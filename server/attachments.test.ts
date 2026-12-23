import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attachmentPath, checkAttachments, countLines, saveAttachment } from './attachments.js';
import { config } from './config.js';
import { describeStep } from './host-activity.js';
import { ReplySchema, RequestSchema } from './model.js';

const dataUrl = (content: string | Buffer, type = 'text/csv') => `data:${type};base64,${Buffer.from(content as string).toString('base64')}`;

describe('attached text files', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'files-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const save = (name: string, content: string | Buffer, type?: string) => saveAttachment(name, dataUrl(content, type), { dataDir: dir, machine: 'GIS-02', now: new Date('2026-12-23T10:00:00Z') });
  const saved = (name: string) => readFile(attachmentPath(name, dir), 'utf8');

  it('saves a CSV and a TXT under unique names, whatever type the browser claims', async () => {
    const csv = await save('Mains.CSV', 'ID,DIAM\n1,100\n', 'application/vnd.ms-excel'); const txt = await save('run.txt', 'done', 'text/plain');
    expect(csv).toMatch(/^FL20261223-GIS-02-[a-f0-9]{8}\.csv$/); expect(txt).toMatch(/\.txt$/);
    expect(await saved(csv)).toBe('ID,DIAM\n1,100\n'); expect(await countLines(attachmentPath(csv, dir))).toBe(2);
    expect(await checkAttachments([{ name: csv, original: 'C:\\in\\Mains.CSV', size: 999 }], dir)).toEqual([{ name: csv, original: 'Mains.CSV', size: 14 }]);
  });

  it('reads the encodings Excel writes and saves them as UTF-8', async () => {
    expect(await saved(await save('a.csv', Buffer.from('Caf\xe9,1', 'latin1')))).toBe('Café,1');
    expect(await saved(await save('b.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Café\t1', 'utf16le')])))).toBe('Café\t1');
    expect(await saved(await save('c.csv', '\uFEFFCafé,1'))).toBe('Café,1');
  });

  it('redacts passwords, as in typed text', async () => {
    expect(await saved(await save('log.txt', 'user=gis password=hunter2; ok'))).toBe('user=gis [REDACTED]; ok');
  });

  it('refuses other types, binary, empty and large files', async () => {
    await expect(save('book.xlsx', 'x')).rejects.toThrow(/Only \.txt and \.csv/);
    await expect(save('fake.csv', Buffer.from([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toThrow(/not a text file/);
    await expect(save('none.txt', '')).rejects.toThrow(/is empty/);
    await expect(save('big.csv', Buffer.alloc(2 * 1024 * 1024 + 1, 'a'))).rejects.toThrow(/2 MB at most/);
  });

  it('accepts only files that were uploaded, never a path', async () => {
    await expect(checkAttachments([{ name: '../../.env' }], dir)).rejects.toThrow(/not an uploaded file/);
    await expect(checkAttachments([{ name: 'FL20261223-GIS-02-0123abcd.csv' }], dir)).rejects.toThrow(/not found/);
    await expect(checkAttachments(Array(6).fill({}), dir)).rejects.toThrow(/5 files at most/);
    expect(() => attachmentPath('../x.csv', dir)).toThrow(); expect(await checkAttachments(undefined, dir)).toEqual([]);
  });

  it('keeps files on requests and follow-ups; records without them still load', () => {
    const files = [{ name: 'FL20261223-GIS-02-0123abcd.csv', original: 'mains.csv', size: 14 }]; const at = new Date().toISOString();
    const request = { id: 'AI0009', uid: crypto.randomUUID(), pack: 'data-qc', source: 'manual', question: 'What is this?', snapshot: {}, state: 'waiting-ai', waitingReason: 'New request', createdBy: 'A', createdAt: at, machine: 'GIS-02', toolVersion: '0.4.29' };
    const reply = { uid: crypto.randomUUID(), to: crypto.randomUUID(), sections: { conclusion: '(1 file attached)', evidence: [] }, version: '0.4.29', via: 'person', by: 'A', at, machine: 'GIS-02' };
    expect(RequestSchema.parse({ ...request, files }).files).toEqual(files); expect(RequestSchema.parse(request).files).toEqual([]);
    expect(ReplySchema.parse({ ...reply, files }).files).toEqual(files); expect(ReplySchema.parse(reply).files).toEqual([]);
  });

  it('lets the AI round read the folder, and names the step in the log', () => {
    if (!process.env.GIS_AI_HOST_ALLOWED_TOOLS) expect(config.host.allowedTools.some((t) => /^Read\(.*\/attachments\/\*\*\)$/.test(t))).toBe(true);
    expect(describeStep('Read', { file_path: 'data/attachments/FL1.csv' })).toBe('Reading attached file FL1.csv   <- file from the asker (via data store)');
  });
});
