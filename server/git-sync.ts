import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export type SyncResult = { ok: boolean; head?: string; warnings: string[]; notes: string[] };

async function git(dir: string, args: string[]) {
  const { stdout } = await exec('git', ['-C', dir, ...args], { windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
  return stdout.trim();
}
const msg = (e: unknown) => (e as { stderr?: string }).stderr?.trim() || (e instanceof Error ? e.message : String(e));

/**
 * Fast-forwards the shared data folder to the latest remote state before the inbox is read.
 * Uncommitted local files never cause a silent skip: they are stashed, the pull runs, and they are
 * restored. Any conflict or failure is returned as a warning for the caller to log.
 */
export async function pullLatest(dir: string): Promise<SyncResult> {
  const warnings: string[] = [], notes: string[] = [];
  let top: string;
  try { top = await git(dir, ['rev-parse', '--show-toplevel']); }
  catch { return { ok: false, warnings: [`WARNING: ${dir} is not a Git working copy; reading the local inbox only, which may be stale.`], notes }; }
  // The data folder must be its own repository, never a subfolder of another (e.g. the app's own repo).
  const norm = async (p: string) => (await realpath(p)).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
  if (await norm(top) !== await norm(dir)) return { ok: false, warnings: [`WARNING: ${dir} is not its own Git repository (it is inside ${top}); not pulling. Reading the local inbox only, which may be stale.`], notes };

  try { await git(dir, ['fetch', '--prune']); }
  catch (e) { warnings.push(`WARNING: git fetch failed (${msg(e)}). The inbox may be stale.`); }

  let upstream: string;
  try { upstream = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']); }
  catch { warnings.push('WARNING: the data branch has no upstream; cannot pull. The inbox may be stale.'); return { ok: false, warnings, notes }; }

  const dirty = (await git(dir, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean);
  let stashed = false;
  if (dirty.length) {
    try {
      const before = await git(dir, ['stash', 'list']);
      await git(dir, ['stash', 'push', '--include-untracked', '-m', `ai-host autostash ${new Date().toISOString()}`]);
      stashed = (await git(dir, ['stash', 'list'])) !== before;
      notes.push(`Working copy had ${dirty.length} uncommitted file${dirty.length === 1 ? '' : 's'}; stashed them to pull.`);
    } catch (e) { warnings.push(`WARNING: could not stash ${dirty.length} uncommitted file(s) (${msg(e)}); trying the pull anyway.`); }
  }

  let ok = true;
  try {
    const before = await git(dir, ['rev-parse', 'HEAD']);
    await git(dir, ['merge', '--ff-only', upstream]);
    const after = await git(dir, ['rev-parse', 'HEAD']);
    notes.push(before === after ? `Already at ${upstream} (${after.slice(0, 8)}).` : `Fast-forwarded ${before.slice(0, 8)}..${after.slice(0, 8)} from ${upstream}.`);
  } catch (e) {
    ok = false;
    warnings.push(`WARNING: cannot fast-forward to ${upstream}: local commits have diverged from the remote (${msg(e)}). Resolve by hand; the inbox may be stale.`);
  }

  if (stashed) {
    try { await git(dir, ['stash', 'apply']); await git(dir, ['stash', 'drop']); notes.push('Restored the uncommitted files.'); }
    catch (e) {
      await git(dir, ['reset', '--hard', 'HEAD']).catch(() => undefined);
      warnings.push(`WARNING: uncommitted local files conflict with the remote (${msg(e)}). The working copy now matches the remote; your local changes are kept in "git stash list" (stash@{0}).`);
    }
  }
  const head = await git(dir, ['rev-parse', 'HEAD']).catch(() => undefined);
  return { ok, head, warnings, notes };
}
