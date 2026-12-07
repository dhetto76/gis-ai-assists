import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { versionAtLeast } from './actions.js';

/** start-remote.bat / start-host.bat restart the app when it exits with this file present. */
export const RESTART_MARKER = path.resolve('server/.restart');
export const releaseTag = (version: string) => `v${version}`;
/** The first version that can install releases itself. Update actions require it. */
export const SELF_UPDATE_SINCE = '0.4.0';

export type Shell = (command: string, args: string[], cwd: string, timeoutMs?: number) => Promise<string>;

/** Runs a command and returns its output; throws with the last lines of output when it fails. npm needs a shell on Windows. */
export const shell: Shell = (command, args, cwd, timeoutMs = 900_000) => new Promise((resolve, reject) => {
  const useShell = process.platform === 'win32' && !/\.exe$/i.test(command);
  const quote = (s: string) => /[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  const child = useShell
    ? spawn([command, ...args].map(quote).join(' '), [], { cwd, shell: true, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    : spawn(command, args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  let out = ''; const keep = (c: Buffer) => { out = (out + c).slice(-200_000); };
  child.stdout?.on('data', keep); child.stderr?.on('data', keep);
  const timer = setTimeout(() => child.kill(), timeoutMs);
  child.on('error', (e) => { clearTimeout(timer); reject(e); });
  child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(out.trim()); else reject(new Error(`${[command, ...args].join(' ')} failed (exit ${code}):\n${out.trim().split(/\r?\n/).slice(-25).join('\n')}`)); });
});

const git = (repo: string, sh: Shell, ...args: string[]) => sh(config.git, ['-C', repo, ...args], repo);

/** Rewritten by `npm install` on each machine; a local change to it is never someone's work. */
const NPM_LOCK = 'package-lock.json';

/**
 * Files tracked by Git that were changed locally. An update would overwrite them, so it refuses. A changed
 * package-lock.json (npm rewrites it during setup) is put back to the committed version instead.
 */
async function localEdits(repo: string, sh: Shell) {
  const changed = () => git(repo, sh, 'diff', '--name-only', 'HEAD').then((out) => out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  if ((await changed()).includes(NPM_LOCK)) await git(repo, sh, 'checkout', '--', NPM_LOCK);
  return changed();
}

/**
 * Fast-forwards the app at `repo` to `ref`, reinstalls packages if they changed, and optionally builds. On any
 * failure after the code moved, it goes back to the previous commit, so the machine keeps running its old version.
 */
async function moveTo(repo: string, ref: string, sh: Shell, build: boolean) {
  const edits = await localEdits(repo, sh);
  if (edits.length) throw new Error(`This machine has local changes to the app's code (${edits.slice(0, 5).join(', ')}${edits.length > 5 ? ', …' : ''}). An update would overwrite them, so it stopped. Undo or commit them first.`);
  const before = await git(repo, sh, 'rev-parse', 'HEAD'); const target = await git(repo, sh, 'rev-parse', `${ref}^{commit}`);
  if (before === target) return { before, after: target, changed: false };
  try { await git(repo, sh, 'merge-base', '--is-ancestor', before, target); }
  catch { throw new Error(`${ref} does not follow this machine's code (${before.slice(0, 7)}), so it cannot be installed by fast-forward. Someone must update this machine by hand.`); }
  const packagesChanged = (await git(repo, sh, 'diff', '--name-only', before, target, '--', 'package.json', 'package-lock.json')).length > 0;
  await git(repo, sh, 'merge', '--ff-only', target);
  try {
    if (packagesChanged) await sh('npm', ['install', '--no-audit', '--no-fund'], repo);
    if (build) await sh('npm', ['run', 'build'], repo);
  } catch (error) {
    await git(repo, sh, 'reset', '--hard', before).catch(() => undefined);
    if (packagesChanged) await sh('npm', ['install', '--no-audit', '--no-fund'], repo).catch(() => undefined);
    throw new Error(`The update was rolled back to the previous version: ${error instanceof Error ? error.message : error}`);
  }
  return { before, after: target, changed: true };
}

/** Installs release `version` (Git tag v<version>) on this machine. The caller restarts the app afterwards. */
export async function installRelease(version: string, { repo = process.cwd(), sh = shell, current = config.version } = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${version} is not a release version.`);
  if (versionAtLeast(current, version)) throw new Error(`This machine is already on ${current}, which includes ${version}.`);
  await git(repo, sh, 'fetch', '--tags', '--force', 'origin');
  const tag = releaseTag(version);
  await git(repo, sh, 'rev-parse', '--verify', `${tag}^{commit}`).catch(() => { throw new Error(`Release ${tag} was not found on GitHub. Is this machine's app folder a clone of the app repository?`); });
  const moved = await moveTo(repo, tag, sh, true);
  return { from: current, to: version, commit: moved.after };
}

/** A release found as a v<version> tag on GitHub (origin), newer than this machine's version. */
export type TagRelease = { version: string; tag: string; commit: string; summary: string; notes: string; at: string };

/**
 * Asks GitHub for its release tags and returns the newest one this machine is not on yet, if any. Finds releases that
 * have no record in the data folder (e.g. pushed by a developer). Throws when GitHub cannot be reached.
 */
export async function latestTagRelease({ repo = process.cwd(), sh = shell, current = config.version } = {}): Promise<TagRelease | undefined> {
  await git(repo, sh, 'fetch', '--tags', '--force', 'origin');
  const versions = (await git(repo, sh, 'tag', '--list', 'v*')).split(/\r?\n/).map((t) => /^v(\d+\.\d+\.\d+)$/.exec(t.trim())?.[1]).filter((v): v is string => !!v);
  const newest = versions.filter((v) => !versionAtLeast(current, v)).sort((a, b) => versionAtLeast(a, b) ? -1 : 1)[0];
  if (!newest) return undefined;
  const tag = releaseTag(newest);
  const [commit, at, ...message] = (await git(repo, sh, 'log', '-1', '--format=%H%n%cI%n%B', `${tag}^{commit}`)).split(/\r?\n/);
  const subject = (message[0] || '').replace(/^Release \d+\.\d+\.\d+:\s*/, '').replace(/\s*\(v\d+\.\d+\.\d+\)$/, '').trim();
  const body = message.slice(1).filter((l) => !/^Co-Authored-By:/i.test(l)).join('\n').trim();
  return { version: newest, tag, commit, summary: subject || `Version ${newest} is available.`, notes: body, at: new Date(at).toISOString() };
}

/**
 * The AI host keeps its own code current: when it is on the release branch with no local edits, it fast-forwards
 * to origin/<branch>. Returns true when the code changed and the host should restart. Never throws.
 */
export async function pullOwnCode({ repo = process.cwd(), sh = shell, branch = config.develop.branch } = {}): Promise<{ changed: boolean; note?: string }> {
  try {
    const current = await git(repo, sh, 'rev-parse', '--abbrev-ref', 'HEAD');
    if (current !== branch) return { changed: false, note: `Host code is on branch ${current}, not ${branch}; not updating it automatically.` };
    if ((await localEdits(repo, sh)).length) return { changed: false, note: 'Host code has local edits; not updating it automatically.' };
    await git(repo, sh, 'fetch', 'origin', branch);
    const moved = await moveTo(repo, `origin/${branch}`, sh, false);
    return moved.changed ? { changed: true, note: `Host code updated ${moved.before.slice(0, 7)} → ${moved.after.slice(0, 7)}.` } : { changed: false };
  } catch (error) { return { changed: false, note: `WARNING: could not update the host's code: ${error instanceof Error ? error.message : error}` }; }
}

/** Leaves the restart marker and exits; the start script starts the app again on the new code. */
export async function restartApp(reason: string) {
  console.log(`${reason} Restarting…`);
  await writeFile(RESTART_MARKER, `${new Date().toISOString()} ${reason}\n`);
  process.exit(0);
}
