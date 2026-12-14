import { execFile } from 'node:child_process';
import { readdir, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';

const exec = promisify(execFile);
export type SyncResult = { ok: boolean; head?: string; pulled: boolean; pushed: number; warnings: string[]; notes: string[] };

async function git(dir: string, args: string[]) {
  const { stdout } = await exec(config.git, ['-C', dir, ...args], { windowsHide: true, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return stdout.trim();
}
const msg = (e: unknown) => (e as { stderr?: string }).stderr?.trim() || (e instanceof Error ? e.message : String(e));

/** One sync at a time in this process: concurrent git commands on one working copy collide on index.lock. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> { const next = chain.then(fn, fn); chain = next.catch(() => undefined); return next; }

/** The data folder must be its own repository, never a subfolder of another (e.g. the app's own repo). */
async function ownRepoWarning(dir: string): Promise<string | undefined> {
  let top: string;
  try { top = await git(dir, ['rev-parse', '--show-toplevel']); }
  catch { return `WARNING: ${dir} is not a Git working copy; not syncing. Local data only, which may be stale.`; }
  const norm = async (p: string) => (await realpath(p)).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
  if (await norm(top) !== await norm(dir)) return `WARNING: ${dir} is not its own Git repository (it is inside ${top}); not syncing. Local data only, which may be stale.`;
}

async function hasIdentity(dir: string) { try { return Boolean(await git(dir, ['config', 'user.email'])); } catch { return false; } }

/** Git errors that a leftover lock file (or a ref file a killed Git left broken) causes; every later sync fails the same way. */
export const LOCK_TROUBLE = /\.lock\b|cannot lock ref|unable to update local ref|reference broken|unable to resolve reference|unable to create .*: file exists/i;
/** A Git lock older than this is left over: Git holds one only while a command runs, which takes seconds. */
export const STALE_GIT_LOCK_MS = 2 * 60_000;

/**
 * Removes Git's *.lock files older than maxAgeMs from a .git folder (not its object store), as a killed Git command or
 * two app copies syncing at once leave them. Returns their paths relative to the .git folder.
 */
export async function clearStaleGitLocks(gitDir: string, maxAgeMs = STALE_GIT_LOCK_MS, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (dir !== gitDir || !['objects', 'lfs', 'modules', 'worktrees'].includes(entry.name)) await walk(full); continue; }
      if (!entry.name.endsWith('.lock')) continue;
      const info = await stat(full).catch(() => undefined);
      if (info && now - info.mtimeMs >= maxAgeMs && await unlink(full).then(() => true, () => false)) removed.push(path.relative(gitDir, full).replace(/\\/g, '/'));
    }
  }
  await walk(gitDir);
  return removed;
}

/**
 * Repairs what LOCK_TROUBLE errors point at: stale lock files, else a broken remote-tracking ref (e.g. refs/remotes/
 * origin/main), which is only Git's note of where the remote was: the next fetch writes it again, and no data is lost.
 */
async function repairGit(dir: string, error: string): Promise<string[]> {
  const gitDir = await git(dir, ['rev-parse', '--absolute-git-dir']).catch(() => '');
  if (!gitDir) return [];
  const locks = await clearStaleGitLocks(gitDir);
  if (locks.length) return [`Repaired: removed ${locks.length === 1 ? 'a stale Git lock' : `${locks.length} stale Git locks`} (${locks.join(', ')}) left by a Git command that did not finish.`];
  if (!/local ref|reference broken|unable to resolve reference/i.test(error)) return [];
  const upstream = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '');
  if (!upstream.includes('/')) return [];
  const ref = `refs/remotes/${upstream}`;
  const gone = await git(dir, ['update-ref', '-d', ref]).then(() => true, () => unlink(path.join(gitDir, ...ref.split('/'))).then(() => true, () => false));
  return gone ? [`Repaired: reset the broken remote-tracking ref ${ref}; the fetch writes it again.`] : [];
}

/**
 * Two-way sync of the shared data folder: commits every local change, rebases onto the remote, and pushes.
 * The store is append-only with unique file names, so a rebase does not conflict in normal use. Anything
 * that does go wrong (no upstream, offline, a real conflict, a rejected push) is returned as a WARNING for
 * the caller to log; nothing is skipped silently, and the next sync retries.
 */
export function syncData(dir: string, opts: { message: string; machine: string }): Promise<SyncResult> {
  return serial(async () => {
    const first = await syncOnce(dir, opts);
    const trouble = first.warnings.find((w) => LOCK_TROUBLE.test(w));
    if (!trouble) return first;
    const repaired = await repairGit(dir, trouble);
    if (!repaired.length) return first;
    const again = await syncOnce(dir, opts);
    return { ...again, pushed: first.pushed + again.pushed, pulled: first.pulled || again.pulled, notes: [...first.notes, ...repaired, ...again.notes] };
  });
}

/** One pass of syncData; when it fails on a Git lock, syncData repairs that and runs one more pass. */
async function syncOnce(dir: string, opts: { message: string; machine: string }): Promise<SyncResult> {
  {
    const warnings: string[] = [], notes: string[] = []; let pulled = false, pushed = 0;
    const notRepo = await ownRepoWarning(dir); if (notRepo) return { ok: false, pulled, pushed, warnings: [notRepo], notes };

    // 1. Commit local changes. Use a machine identity if this machine has no Git identity configured.
    try {
      await git(dir, ['add', '-A']);
      const staged = (await git(dir, ['diff', '--cached', '--name-only'])).split('\n').filter(Boolean);
      if (staged.length) {
        const id = await hasIdentity(dir) ? [] : ['-c', `user.name=GIS AI Assist (${opts.machine})`, '-c', `user.email=${opts.machine.toLowerCase()}@gis-ai-assist.invalid`];
        await git(dir, [...id, 'commit', '-q', '-m', opts.message]);
        notes.push(`Committed ${staged.length} file${staged.length === 1 ? '' : 's'}.`);
      }
    } catch (e) { warnings.push(`WARNING: could not commit local data changes (${msg(e)}). They will be retried on the next sync.`); }

    let upstream: string;
    try { upstream = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']); }
    catch { warnings.push(`WARNING: the data branch has no upstream; cannot pull or push. Run "${config.git}" -C data branch -u origin/main.`); return { ok: false, pulled, pushed, warnings, notes }; }

    // 2. Pull, then push. A rejected push means someone pushed in between: pull and try once more.
    let ok = true;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { await git(dir, ['fetch', '--prune']); }
      catch (e) { warnings.push(`WARNING: git fetch failed (${msg(e)}). Data may be stale; will retry.`); ok = false; break; }

      const before = await git(dir, ['rev-parse', 'HEAD']);
      const behind = Number(await git(dir, ['rev-list', '--count', `HEAD..${upstream}`]));
      if (behind) {
        try { await git(dir, ['rebase', '--autostash', upstream]); }
        catch (e) {
          await git(dir, ['rebase', '--abort']).catch(() => undefined);
          warnings.push(`WARNING: cannot rebase local data onto ${upstream} (${msg(e)}). Resolve by hand; data may be stale.`); ok = false; break;
        }
        const after = await git(dir, ['rev-parse', 'HEAD']); pulled = true;
        notes.push(`Pulled ${behind} commit${behind === 1 ? '' : 's'} from ${upstream} (${before.slice(0, 8)}..${after.slice(0, 8)}).`);
      }

      const ahead = Number(await git(dir, ['rev-list', '--count', `${upstream}..HEAD`]));
      if (!ahead) break;
      try { await git(dir, ['push', '-q']); pushed += ahead; notes.push(`Pushed ${ahead} commit${ahead === 1 ? '' : 's'}.`); break; }
      catch (e) {
        if (attempt === 2) { warnings.push(`WARNING: git push failed (${msg(e)}). Local data is committed and will be pushed on the next sync.`); ok = false; }
      }
    }
    const head = await git(dir, ['rev-parse', 'HEAD']).catch(() => undefined);
    return { ok, head, pulled, pushed, warnings, notes };
  }
}
