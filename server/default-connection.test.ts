import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveAutoTarget } from './actions.js';
import { DefaultConnection, parseConnection, withDefaultConnection } from './default-connection.js';
import { retryFrom, startTarget } from '../src/approve-target.js';
import { ConnectionStatus } from './connection-status.js';
import { deriveState } from './store.js';
import { startBlocker } from './actions.js';
import type { ActionRecord } from './model.js';

const dir = mkdtempSync(path.join(tmpdir(), 'gis-ai-conn-'));
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
const sde = path.join(dir, 'water.sde'); writeFileSync(sde, '');
const fallback = { workspace: 'S:\\c\\water.sde', version: 'Default' };
const req = randomUUID();
const approved = (workspace: string, version: string, requestUid: string = randomUUID()) => ({ uid: randomUUID(), requestUid, actionAid: 'A1', state: 'approved', note: '', by: 'Analyst', at: '2026-01-01T00:00:00.000Z', machine: 'GIS-02', toolVersion: '0.4.24', approval: 'manual', workspace, version, tool: 'gis.query' }) as ActionRecord;
const resolve = (records: ActionRecord[], snapshot?: object, named?: object, d: typeof fallback | undefined = fallback) => resolveAutoTarget(records, req, 'GIS-02', 'Analyst', snapshot, named, d);

describe('default connection', () => {
  it('is saved, survives a restart and can be cleared', async () => {
    const file = path.join(dir, 'c.local'); const c = new DefaultConnection(file, path.join(dir, 'data'));
    expect(c.current()).toBeUndefined();
    await c.set({ workspace: `"${sde}"`, version: ' Default ' }, 'tester');
    expect(new DefaultConnection(file, path.join(dir, 'data')).state()).toMatchObject({ connection: { version: 'Default' }, updatedBy: 'tester' });
    await c.clear();
    expect(new DefaultConnection(file, path.join(dir, 'data')).current()).toBeUndefined();
  });
  it('refuses a wrong path, a missing file, a missing version and a synced settings file', async () => {
    expect(() => parseConnection({ workspace: 'water.sde', version: 'x' })).toThrow(/full path/);
    expect(() => parseConnection({ workspace: path.join(dir, 'a.txt'), version: 'x' })).toThrow(/\.sde/);
    expect(() => parseConnection({ workspace: sde })).toThrow(/version/);
    expect(parseConnection({ workspace: path.join(dir, 'a.gdb') }).version).toBe('file-gdb');
    await expect(new DefaultConnection(path.join(dir, 'd.local'), path.join(dir, 'data')).set({ workspace: path.join(dir, 'no.sde'), version: 'x' })).rejects.toThrow(/not found/);
    await expect(new DefaultConnection(path.join(dir, 'data', 'd.local'), path.join(dir, 'data')).set({ workspace: sde, version: 'x' })).rejects.toThrow(/synced/);
  });
  it('is used for auto-approval instead of an unrelated geodatabase approved last', () => {
    const other = approved('C:\\Work\\other.gdb', 'file-gdb');
    expect(resolve([other])).toMatchObject({ target: fallback, source: 'default-connection' });
    expect(resolveAutoTarget([other], req, 'GIS-02', 'Analyst')).toMatchObject({ source: 'user-history' });
  });
  it('gives way to this request\'s own approval and to what the request names', () => {
    expect(resolve([approved('D:\\a.gdb', 'file-gdb', req)])).toMatchObject({ source: 'request-history' });
    expect(resolve([], { workspace: 'D:\\b.gdb' })).toMatchObject({ target: { workspace: 'D:\\b.gdb' } });
    expect(resolve([], { workspace: 'D:\\b.sde' }).target).toBeUndefined();
  });
  it('counts as approved for an action that names it, but not for another workspace', () => {
    expect(resolve([], undefined, { workspace: 's:/c/water.sde' })).toMatchObject({ target: fallback });
    expect(resolve([], undefined, { workspace: 'S:\\c\\other.sde' }).target).toBeUndefined();
    expect(resolve([], undefined, { workspace: 's:/c/water.sde', version: 'default' })).toMatchObject({ target: fallback });
    expect(resolve([], undefined, { workspace: 's:/c/water.sde', version: 'dbo.DEFAULT' }).target).toBeUndefined();
  });
  it('fills in GIS requests sent without a workspace only', () => {
    expect(withDefaultConnection({ category: 'gis' }, fallback)).toMatchObject(fallback);
    expect(withDefaultConnection({ category: 'general' }, fallback)).toEqual({ category: 'general' });
    expect(withDefaultConnection({ category: 'gis', workspace: 'D:\\b.gdb' }, fallback)).not.toHaveProperty('version');
  });
  it('a connection problem waits for the person, not the AI, and can be retried on the fixed default', () => {
    const failed = { ...approved(fallback.workspace, 'Wrong', req), state: 'failed', transient: true, connectionProblem: true } as ActionRecord;
    expect(deriveState({ state: 'waiting-ai' } as never, [], [failed])).toEqual({ state: 'waiting-user', waitingReason: 'Connection to fix in Settings' });
    expect(startBlocker({ aid: 'A1' } as never, [failed])).toBeUndefined();
    expect(retryFrom(failed, '', fallback)).toEqual(fallback);
    expect(retryFrom(failed, 'S:/c/water.sde', fallback)).toEqual(fallback);
    expect(retryFrom(failed, 'S:\\c\\other.sde', fallback)).toBe(failed);
    expect(retryFrom({ ...failed, connectionProblem: undefined }, '', fallback)).toMatchObject({ version: 'Wrong' });
  });
  it('remembers whether a connection opened, per workspace and version', () => {
    const status = new ConnectionStatus(); status.bad(fallback, 'cannot be opened', ['dbo.DEFAULT']);
    expect(status.get({ workspace: 's:/C/water.sde', version: 'default' })).toMatchObject({ ok: false, versions: ['dbo.DEFAULT'] });
    expect(status.get({ ...fallback, version: 'dbo.DEFAULT' })).toBeUndefined();
    status.good(fallback); expect(status.get(fallback)?.ok).toBe(true);
  });
  it('fills in the approval form, never pairing a workspace with another one\'s version', () => {
    expect(startTarget({ records: [], fallback })).toEqual(fallback);
    expect(startTarget({ records: [], named: { workspace: 'S:/c/water.sde' }, fallback }).version).toBe('Default');
    expect(startTarget({ records: [], snapshot: { workspace: 'D:\\b.sde' }, fallback })).toEqual({ workspace: 'D:\\b.sde', version: '' });
    expect(startTarget({ records: [{ workspace: '-', version: '-' }], fallback })).toEqual(fallback);
  });
});
