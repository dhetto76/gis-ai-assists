import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { config } from './config.js';
import { clearStaleGitLocks, syncData } from './git-sync.js';
import { appLockPath, beforeBoot, takeLock } from './instance-lock.js';
import { syncProblem } from '../src/sync-status.js';

const temps: string[] = []; const temp = async () => { const d = await mkdtemp(path.join(tmpdir(), 'gis-ai-')); temps.push(d); return d; };
afterAll(async () => { for (const d of temps) await rm(d, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync(config.git, ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const old = async (file: string) => { const t = new Date(Date.now() - 10 * 60_000); await utimes(file, t, t); };

describe('single copy of the app per data folder', () => {
  it('refuses a second copy while the first one runs, and takes over a lock its dead owner left', async () => {
    const dir = await temp(); const lockPath = path.join(dir, 'app.pid');
    const since = new Date().toISOString(); await writeFile(lockPath, `${process.ppid}\n${since}`); // the parent process is alive: another copy
    const refused = await takeLock(lockPath);
    expect(refused).toMatchObject({ holder: { pid: process.ppid, since } });
    await writeFile(lockPath, '999999\n2026-12-14T08:00:00Z'); // no such process: a copy that was killed
    const taken = await takeLock(lockPath);
    if (!('lock' in taken)) throw new Error('lock not taken');
    expect(taken.tookStale).toBe(true);
    expect((await readFile(lockPath, 'utf8')).split('\n')[0]).toBe(String(process.pid));
    await taken.lock.release(); expect(existsSync(lockPath)).toBe(false);
  });

  it('takes over a lock from before the last restart, even when its process number is in use again', async () => {
    const now = Date.parse('2026-12-15T05:00:00Z');
    expect(beforeBoot('2026-12-14T12:33:15Z', now, 3600)).toBe(true);
    expect(beforeBoot('2026-12-15T04:14:17Z', now, 3600)).toBe(false);
    expect(beforeBoot(undefined, now, 3600)).toBe(false);
    const lockPath = path.join(await temp(), 'app.pid'); await writeFile(lockPath, `${process.ppid}\n2000-01-01T00:00:00Z`);
    expect(await takeLock(lockPath)).toMatchObject({ tookStale: true });
  });

  it('keeps the lock inside the data folder\'s .git, where it is never synced', async () => {
    const data = await temp(); await mkdir(path.join(data, '.git'));
    expect(appLockPath(data)).toBe(path.join(data, '.git', 'gis-ai-assist-app.pid'));
  });
});

describe('stale Git locks', () => {
  it('removes old *.lock files from refs and the .git folder, but not new ones, objects, or the app lock', async () => {
    const gitDir = await temp();
    for (const dir of ['refs/remotes/origin', 'objects/ab']) await mkdir(path.join(gitDir, dir), { recursive: true });
    const files = { ref: 'refs/remotes/origin/main.lock', index: 'index.lock', fresh: 'HEAD.lock', object: 'objects/ab/x.lock', app: 'gis-ai-assist-app.pid' };
    for (const f of Object.values(files)) await writeFile(path.join(gitDir, f), '');
    for (const f of [files.ref, files.index, files.object, files.app]) await old(path.join(gitDir, f));
    expect((await clearStaleGitLocks(gitDir)).sort()).toEqual([files.index, files.ref]);
    for (const f of [files.fresh, files.object, files.app]) expect(existsSync(path.join(gitDir, f))).toBe(true);
  });

  it('repairs a sync stuck on "unable to update local ref" and pulls the reply it was missing', async () => {
    const root = await temp(); const remote = path.join(root, 'remote.git'); const host = path.join(root, 'host'); const gis = path.join(root, 'gis');
    execFileSync(config.git, ['init', '--bare', '-b', 'main', remote]);
    for (const dir of [host, gis]) { execFileSync(config.git, ['clone', remote, dir], { stdio: 'ignore' }); git(dir, 'config', 'user.email', 't@example.com'); git(dir, 'config', 'user.name', 't'); }
    await writeFile(path.join(host, 'seed.txt'), 'seed'); git(host, 'add', '.'); git(host, 'commit', '-m', 'seed'); git(host, 'push', '-u', 'origin', 'main');
    git(gis, 'pull', 'origin', 'main'); git(gis, 'branch', '--set-upstream-to=origin/main');
    // The AI host answers; GIS-02 has a lock left on its remote-tracking ref, so its fetch cannot update origin/main.
    await mkdir(path.join(host, 'replies')); await writeFile(path.join(host, 'replies', 'p1.json'), '{"to":"AI0005"}');
    await syncData(host, { message: 'AI replies', machine: 'HPROLP09' });
    const lock = path.join(gis, '.git', 'refs', 'remotes', 'origin', 'main.lock'); await writeFile(lock, ''); await old(lock);
    const result = await syncData(gis, { message: 'sync', machine: 'GIS-02' });
    expect(result.ok).toBe(true); expect(result.warnings).toEqual([]); expect(result.pulled).toBe(true);
    expect(result.notes.join(' ')).toMatch(/Repaired: removed a stale Git lock \(refs\/remotes\/origin\/main\.lock\)/);
    expect(await readFile(path.join(gis, 'replies', 'p1.json'), 'utf8')).toContain('AI0005');
  }, 30_000);
});

describe('sync problem on the page', () => {
  const sync = (failures: number, warning: string) => ({ enabled: true, ok: false, failures, failingSince: '2026-12-14T09:13:00Z', warnings: [warning] });
  it('stays quiet for one failed sync and when sync works', () => {
    expect(syncProblem(sync(1, 'WARNING: git fetch failed (x)'))).toBeUndefined();
    expect(syncProblem({ enabled: true, ok: true, failures: 0, warnings: [] })).toBeUndefined();
    expect(syncProblem(undefined)).toBeUndefined();
  });
  it('names the cause in plain words', () => {
    expect(syncProblem(sync(3, "WARNING: git fetch failed (error: cannot lock ref 'refs/remotes/origin/main': unable to update local ref). Data may be stale; will retry."))?.cause).toMatch(/Git lock/);
    expect(syncProblem(sync(2, 'WARNING: git fetch failed (fatal: unable to access https://github.com/x: Could not resolve host). Data may be stale.'))?.cause).toMatch(/cannot be reached/);
    expect(syncProblem(sync(2, 'WARNING: git push failed (rejected).'))).toMatchObject({ since: '2026-12-14T09:13:00Z', cause: expect.stringMatching(/cannot send/) });
  });
});
