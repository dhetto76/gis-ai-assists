import { open, readFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { uptime } from 'node:os';
import path from 'node:path';

/**
 * One process at a time per lock file. The file holds "<pid>\n<start time>"; a lock whose process is gone (killed, or
 * closed with Ctrl+C on Windows, which skips the cleanup) is stale and taken over.
 */
export const alive = (pid: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** A lock written before this machine last started: its process is gone, and Windows may have given the number to another one. */
export const beforeBoot = (since: string | undefined, now = Date.now(), up = uptime()) => !!since && Date.parse(since) < now - up * 1000 - 60_000;

/** note: a free-form third line the owner wrote, e.g. the app's address. */
export type Holder = { pid: number; since?: string; note?: string };

/** The running process that holds this lock, if any (the caller itself counts as a holder too). */
export async function lockHolder(lockPath: string): Promise<Holder | undefined> {
  const [pid, since, note] = (await readFile(lockPath, 'utf8').catch(() => '')).split('\n');
  return alive(Number(pid)) && !beforeBoot(since) ? { pid: Number(pid), since, ...(note ? { note } : {}) } : undefined;
}

export type Lock = { release: () => Promise<void> };

/** Takes the lock, or returns who holds it. A stale lock is removed and taken. */
export async function takeLock(lockPath: string, note?: string): Promise<{ lock: Lock; tookStale: boolean } | { holder: Holder }> {
  let tookStale = false;
  let file: Awaited<ReturnType<typeof open>>;
  try { file = await open(lockPath, 'wx'); }
  catch {
    const holder = await lockHolder(lockPath);
    if (holder && holder.pid !== process.pid) return { holder };
    await unlink(lockPath).catch(() => {}); tookStale = true;
    try { file = await open(lockPath, 'wx'); }
    catch { const other = await lockHolder(lockPath); return { holder: other ?? { pid: 0 } }; } // another process won the race
  }
  await file.write(`${process.pid}\n${new Date().toISOString()}${note ? `\n${note}` : ''}`); await file.close();
  let released = false;
  return { tookStale, lock: { release: async () => {
    if (released) return; released = true;
    // Only remove the file if it is still ours.
    const [pid] = (await readFile(lockPath, 'utf8').catch(() => '')).split('\n');
    if (Number(pid) === process.pid) await unlink(lockPath).catch(() => {});
  } } };
}

/**
 * The app's lock is per data folder: two copies syncing one data folder collide on Git (stale ref and index locks) and
 * run each approved action twice. Kept inside .git so it is never synced; the name does not end in .lock so the
 * stale Git lock cleanup in git-sync.ts leaves it alone.
 */
export const appLockPath = (dataDir: string) => existsSync(path.join(dataDir, '.git')) ? path.join(dataDir, '.git', 'gis-ai-assist-app.pid') : path.join(path.dirname(dataDir), `.${path.basename(dataDir)}-gis-ai-assist-app.pid`);
