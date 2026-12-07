import { afterAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { FileStore } from './store.js';
import type { RequestStatus } from './model.js';

const roots: string[] = [];
afterAll(async () => { await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true }))); });

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'gis-ai-status-')); roots.push(root);
  const store = new FileStore(root); const uid = randomUUID();
  await store.append('requests', { id: 'AI0001', uid, pack: 'files', source: 'manual', question: 'List C:\\', snapshot: {}, state: 'waiting-ai', waitingReason: 'New request', createdBy: 'tester', createdAt: '2026-12-07T10:00:00.000Z', machine: 'GIS-01', toolVersion: '0.4.7' });
  let minute = 0;
  const change = async (c: RequestStatus['change'], note = '') => {
    minute += 1; // distinct times, like real clicks
    await store.append('status', { uid: randomUUID(), requestUid: uid, change: c, note, by: 'tester', at: `2026-12-07T10:${String(minute).padStart(2, '0')}:00.000Z`, machine: 'GIS-01', toolVersion: '0.4.7' });
  };
  const view = async () => (await store.view()).find((r) => r.uid === uid)!;
  return { change, view };
}

describe('closing and archiving a request', () => {
  it('closes with a note, and reopening sends it back to where it was', async () => {
    const { change, view } = await setup();
    expect(await view()).toMatchObject({ state: 'waiting-ai', closed: false, archived: false });
    await change('closed', 'no longer needed');
    expect(await view()).toMatchObject({ state: 'closed', waitingReason: 'Closed by tester', closed: true, archived: false, closedBy: 'tester', closeNote: 'no longer needed' });
    await change('reopened');
    expect(await view()).toMatchObject({ state: 'waiting-ai', waitingReason: 'New request', closed: false, closeNote: undefined });
  });

  it('archiving also closes it; restoring keeps it closed until it is reopened', async () => {
    const { change, view } = await setup();
    await change('archived');
    expect(await view()).toMatchObject({ state: 'closed', waitingReason: 'Archived', closed: true, archived: true });
    await change('restored');
    expect(await view()).toMatchObject({ state: 'waiting-ai', closed: false, archived: false }); // archived an open request: restored open
    await change('closed'); await change('archived'); await change('restored');
    expect(await view()).toMatchObject({ state: 'closed', closed: true, archived: false });
  });

  it('keeps every request record: nothing is deleted', async () => {
    const { change, view } = await setup();
    await change('closed'); await change('archived');
    expect((await view()).question).toBe('List C:\\');
  });
});
