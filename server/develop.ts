/**
 * Development rounds on the AI host. The inbox round asks for new functionality by writing
 * logs/develop/<AI id>.json ({ "to": "AI0002", "task": "…" }). For each task the host:
 *
 *   1. checks out origin/<release branch> into a separate worktree (never the host's own folder);
 *   2. runs the /gis-ai-develop round there; the AI may only edit files in that worktree and run tests/builds;
 *   3. refuses the change if it touches the release pipeline, the AI's own permissions, or the package list;
 *   4. bumps the version, runs the tests and the build ITSELF, and only then commits, tags v<version> and pushes;
 *   5. records the release and replies to the request with an "Update to <version>" action.
 *
 * Nothing is installed anywhere until a person approves that update on a machine.
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { store, type FileStore } from './store.js';
import { resolveHostCommand, killTree } from './host-command.js';
import { releaseTag, SELF_UPDATE_SINCE, shell, type Shell } from './self-update.js';
import { ReplySchema, type Action } from './model.js';

export const developDir = path.resolve('logs', 'develop');

/** Paths a development round may never change: the pipeline that builds and installs releases, and the start scripts. */
export const PROTECTED_PATHS: RegExp[] = [
  /^server\/(ai-host|develop|self-update|host-command|git-sync)\.ts$/,
  /^\.claude\/(?!commands\/gis-ai-inbox\.md$)/, // the inbox instructions may document new tools; nothing else under .claude
  /^(start-host|start-remote)\.bat$/, /^scripts\//, /^\.github\//, /^\.gitignore$/, /^\.gitattributes$/,
  /^package(-lock)?\.json$/, // no new packages: nothing is installed that a person has not added
];
/** Lines of config.ts that hold the AI's own permissions and the release settings. They must not change. */
const PROTECTED_CONFIG = /allowedTools|autoPull|develop:|GIS_AI_DEVELOP|GIS_AI_HOST|GIS_AI_RELEASE|version:/;

export const nextPatch = (version: string) => { const [a, b, c] = version.split('.').map(Number); return `${a}.${b}.${c + 1}`; };
const readVersion = async (dir: string) => /version:\s*'(\d+\.\d+\.\d+)'/.exec(await readFile(path.join(dir, 'server', 'config.ts'), 'utf8'))?.[1] ?? '0.0.0';

/** Sets the version in config.ts, package.json and package-lock.json's own entries. */
export async function setVersion(dir: string, version: string) {
  const cfg = path.join(dir, 'server', 'config.ts');
  await writeFile(cfg, (await readFile(cfg, 'utf8')).replace(/version:\s*'\d+\.\d+\.\d+'/, `version: '${version}'`));
  const pkg = path.join(dir, 'package.json'); const pj = JSON.parse(await readFile(pkg, 'utf8')); pj.version = version; await writeFile(pkg, `${JSON.stringify(pj, null, 2)}\n`);
  const lockFile = path.join(dir, 'package-lock.json'); const lock = JSON.parse(await readFile(lockFile, 'utf8').catch(() => 'null'));
  if (lock) { lock.version = version; if (lock.packages?.['']) lock.packages[''].version = version; await writeFile(lockFile, `${JSON.stringify(lock, null, 2)}\n`); }
}

/** Why a change may not be released, or undefined when it may. */
export function protectedChange(files: string[], configBefore: string, configAfter: string): string | undefined {
  const hits = files.filter((f) => PROTECTED_PATHS.some((p) => p.test(f.replace(/\\/g, '/'))));
  if (hits.length) return `it changes protected files (${hits.join(', ')}). The release pipeline, start scripts, AI permissions and package list may only be changed by a developer`;
  const guarded = (text: string) => text.split(/\r?\n/).filter((l) => PROTECTED_CONFIG.test(l)).join('\n');
  if (guarded(configBefore) !== guarded(configAfter)) return 'it changes the AI\'s permissions or release settings in server/config.ts, which only a developer may change';
}

type Task = { to: string; task: string };
export type DevelopOptions = {
  repo?: string; sh?: Shell; data?: FileStore; log?: (line: string) => Promise<void> | void; push?: boolean;
  /** Called when the AI round of a build starts (the AI host tells the apps which request and version). */
  onStart?: (info: { requestId: string; version: string }) => Promise<unknown> | unknown;
  /** Runs the AI in the worktree. Default: the host's Claude command with /gis-ai-develop and the develop allowed tools. */
  runAi?: (worktree: string, taskFile: string) => Promise<{ code: number | null; timedOut: boolean }>;
};
export type DevelopOutcome = { status: 'released'; version: string; commit: string } | { status: 'no-change' | 'refused' | 'failed'; reason: string };

async function defaultRunAi(worktree: string, taskFile: string) {
  const host = await resolveHostCommand(config.host.command, ['-p', `/gis-ai-develop ${taskFile}`, '--allowedTools', ...config.develop.allowedTools]);
  const rawPath = path.resolve('logs', 'raw', `develop-${new Date().toISOString().replace(/[:.]/g, '-')}.log`); await mkdir(path.dirname(rawPath), { recursive: true });
  return new Promise<{ code: number | null; timedOut: boolean }>((resolve) => {
    const child = spawn(host.command, host.args, { cwd: worktree, shell: host.shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIS_AI_UNATTENDED: '1' } });
    let raw = ''; const keep = (c: Buffer) => { raw += c; void writeFile(rawPath, raw); }; child.stdout.on('data', keep); child.stderr.on('data', keep);
    let timedOut = false; const timer = setTimeout(() => { timedOut = true; killTree(child); }, config.develop.timeout);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut }); }); child.on('error', () => { clearTimeout(timer); resolve({ code: -1, timedOut: false }); });
  });
}

/** Builds, tests and releases one task. Always replies on the request, whatever happens. */
export async function developTask(task: Task, opts: DevelopOptions = {}): Promise<DevelopOutcome> {
  const repo = opts.repo ?? process.cwd(); const sh = opts.sh ?? shell; const data = opts.data ?? store; const log = opts.log ?? ((l: string) => console.log(l));
  const branch = config.develop.branch; const git = (cwd: string, ...args: string[]) => sh(config.git, ['-C', cwd, ...args], cwd);
  const request = (await data.view()).find((r) => r.id === task.to || r.uid === task.to);
  if (!request) return { status: 'failed', reason: `Request ${task.to} not found.` };
  const worktree = path.resolve(repo, '..', `${path.basename(repo)}.develop`);
  const reply = async (body: Record<string, unknown>, actions: Action[] = []) => {
    await data.append('replies', ReplySchema.parse({ uid: randomUUID(), to: request.uid, via: 'ai', by: 'AI Assist (development)', at: new Date().toISOString(), machine: config.machine, version: config.version, actions, ...body }));
  };
  const fail = async (status: 'no-change' | 'refused' | 'failed', reason: string, detail = '') => {
    await log(`Development for ${request.id} ${status}: ${reason}`);
    await reply({ sections: { conclusion: status === 'no-change' ? `No new version was released: ${reason}` : `The new version for this request was not released: ${reason}`, evidence: detail ? [{ tag: 'ISSUE', text: detail.slice(-1500) }] : [], decisionRequired: status === 'refused' ? 'A developer must make this change by hand.' : undefined }, codeUpdated: 'No', configUpdated: 'No', nextAction: status === 'failed' ? 'Developer to review the development log on the AI host' : 'Developer to review' });
    return { status, reason } as DevelopOutcome;
  };

  try {
    await log(`Development for ${request.id}: preparing a worktree of origin/${branch}.`);
    await git(repo, 'fetch', '--tags', 'origin', branch);
    await git(repo, 'worktree', 'remove', '--force', worktree).catch(() => undefined); await rm(worktree, { recursive: true, force: true }); await git(repo, 'worktree', 'prune');
    await git(repo, 'worktree', 'add', '--detach', worktree, `origin/${branch}`);
    let base = await git(worktree, 'rev-parse', 'HEAD'); const configBefore = await readFile(path.join(worktree, 'server', 'config.ts'), 'utf8');
    let version = nextPatch(await readVersion(worktree));
    await sh('npm', ['ci', '--no-audit', '--no-fund'], worktree);

    await mkdir(path.join(developDir, 'work'), { recursive: true });
    const taskFile = path.join(developDir, 'work', `${request.id}-task.json`);
    await writeFile(taskFile, JSON.stringify({ request: { id: request.id, machine: request.machine, pack: request.pack, question: request.question, snapshot: request.snapshot,
      thread: request.replies.map((r) => ({ via: r.via, at: r.at, text: r.via === 'person' ? r.message : r.sections.conclusion })) }, task: task.task, releaseVersion: version, worktree }, null, 2));
    await log(`Development for ${request.id}: AI round started for release ${version}.`); await opts.onStart?.({ requestId: request.id, version });
    const ran = await (opts.runAi ?? defaultRunAi)(worktree, taskFile);
    if (ran.timedOut) return fail('failed', `the development round stopped at the ${Math.round(config.develop.timeout / 60000)} minute limit.`);
    if (ran.code !== 0) return fail('failed', `the development round ended with exit code ${ran.code}.`);

    const notesFile = path.join(worktree, '.release.json');
    const notes = JSON.parse(await readFile(notesFile, 'utf8').catch(() => '{}')) as { summary?: string; notes?: string; impossible?: string; inboxNotes?: string };
    // The round cannot edit .claude/; what the inbox AI must now be told goes to a developer through the notes.
    if (notes.inboxNotes) notes.notes = `${notes.notes || ''}

TO DO for a developer, add to .claude/commands/gis-ai-inbox.md: ${notes.inboxNotes}`.trim();
    await rm(notesFile, { force: true });
    if (notes.impossible) return fail('no-change', notes.impossible);
    await git(worktree, 'add', '-A'); // stage everything, new files included, so the list below is complete
    const files = (await git(worktree, '-c', 'core.quotePath=false', 'diff', '--cached', '--name-only')).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!files.length) return fail('no-change', notes.summary || 'the development round changed no files.');
    const refused = protectedChange(files, configBefore, await readFile(path.join(worktree, 'server', 'config.ts'), 'utf8'));
    if (refused) return fail('refused', refused);

    const identity = await git(worktree, 'config', 'user.email').then(() => [] as string[], () => ['-c', `user.name=GIS AI Assist (${config.machine})`, '-c', `user.email=gis-ai-assist@${config.machine.toLowerCase()}.invalid`]);
    // A round takes minutes; another release may have landed meanwhile. Move the work on top of the newest code,
    // so the version number is still free and the tests below run on exactly what will ship.
    await git(repo, 'fetch', '--tags', 'origin', branch);
    const latest = await git(repo, 'rev-parse', `origin/${branch}`);
    if (latest !== base) {
      await log(`Development for ${request.id}: ${branch} moved on while the AI worked; moving the work on top of it.`);
      await sh(config.git, ['-C', worktree, ...identity, 'commit', '-q', '-m', 'Development work in progress'], worktree);
      try { await sh(config.git, ['-C', worktree, ...identity, 'rebase', '-q', latest], worktree); }
      catch (e) {
        await git(worktree, 'rebase', '--abort').catch(() => undefined);
        return fail('failed', `${branch} changed while the AI worked and the new work conflicts with those changes, so nothing was released. Ask again to have it built on the newer code.`, e instanceof Error ? e.message : String(e));
      }
      await git(worktree, 'reset', '-q', '--soft', latest);
      const packagesChanged = await git(worktree, 'diff', '--name-only', base, latest, '--', 'package.json', 'package-lock.json');
      base = latest; version = nextPatch(await readVersion(worktree));
      if (packagesChanged) await sh('npm', ['ci', '--no-audit', '--no-fund'], worktree);
    }

    await setVersion(worktree, version);
    await log(`Development for ${request.id}: running the tests and the build.`);
    try { await sh('npm', ['test'], worktree, 1_800_000); } catch (e) { return fail('failed', 'the tests did not pass, so nothing was released.', e instanceof Error ? e.message : String(e)); }
    try { await sh('npm', ['run', 'build'], worktree); } catch (e) { return fail('failed', 'the app did not build, so nothing was released.', e instanceof Error ? e.message : String(e)); }

    const summary = (notes.summary || `New functionality for ${request.id}`).trim();
    await git(worktree, 'add', '-A');
    await sh(config.git, ['-C', worktree, ...identity, 'commit', '-q', '-m', `Release ${version}: ${summary.split('\n')[0].slice(0, 120)} (${request.id})\n\n${notes.notes || summary}\n\nBuilt by the GIS AI Assist development round on ${config.machine}; tests and build passed on the host.`], worktree);
    const commit = await git(worktree, 'rev-parse', 'HEAD'); const tag = releaseTag(version);
    await git(worktree, 'tag', tag);
    if (opts.push !== false) {
      try { await git(worktree, 'push', 'origin', `HEAD:refs/heads/${branch}`); await git(worktree, 'push', 'origin', tag); }
      catch (e) { return fail('failed', `the release could not be pushed (someone may have pushed to ${branch} meanwhile). It will be built again from the newer code on a later request.`, e instanceof Error ? e.message : String(e)); }
    }
    const diffStat = await git(worktree, 'diff', '--stat', base, commit);
    await data.append('releases', { uid: randomUUID(), version, tag, commit, summary, notes: notes.notes || '', files, requestUid: request.uid, requestId: request.id, by: 'AI Assist (development)', at: new Date().toISOString(), machine: config.machine });
    const aid = `U${request.replies.flatMap((r) => r.actions).filter((a) => a.aid.startsWith('U')).length + 1}`;
    await reply({
      sections: {
        conclusion: summary,
        evidence: [{ tag: 'OK', text: `All tests and the build passed on the AI host before release.` }, { tag: 'OK', text: `Released as ${tag} (commit ${commit.slice(0, 7)}): ${files.length} file${files.length === 1 ? '' : 's'} changed.` }],
        expectedResult: notes.notes || undefined,
        recommendation: `Approve "Update to ${version}" on ${request.machine} (one click). The app installs it and restarts by itself in about a minute; other machines show an "Update available" banner.`,
      },
      codeUpdated: `Release ${version} (${commit.slice(0, 7)})`, configUpdated: 'No', nextAction: `Approve the update on ${request.machine}`,
    }, [{ aid, type: 'update', version, targetMachine: request.machine, requiresVersion: SELF_UPDATE_SINCE, scope: `Install ${version}: ${summary.split('\n')[0].slice(0, 200)}\n\n${diffStat.split(/\r?\n/).slice(-15).join('\n')}`, mode: 'read' }]);
    await log(`Development for ${request.id}: released ${version} (${commit.slice(0, 7)}).`);
    return { status: 'released', version, commit };
  } catch (error) {
    return fail('failed', 'the development round could not be completed.', error instanceof Error ? error.message : String(error));
  } finally {
    await git(repo, 'worktree', 'remove', '--force', worktree).catch(() => undefined);
  }
}

/** True when development is on and at least one task is queued (the host then tells pages it is building). */
export async function developTasksWaiting() {
  return config.develop.enabled && (await readdir(developDir).catch(() => [] as string[])).some((n) => n.endsWith('.json'));
}

/** Runs every queued develop task, one at a time, moving each to logs/develop/done afterwards. */
export async function runDevelopTasks(log: (line: string) => Promise<void> | void, opts: DevelopOptions = {}) {
  if (!config.develop.enabled) return [];
  const names = (await readdir(developDir).catch(() => [])).filter((n) => n.endsWith('.json')).sort();
  const outcomes: DevelopOutcome[] = [];
  for (const name of names) {
    const file = path.join(developDir, name); await mkdir(path.join(developDir, 'done'), { recursive: true });
    let task: Task | undefined;
    try { task = JSON.parse(await readFile(file, 'utf8')); } catch { await log(`WARNING: ${name} is not valid JSON; skipped.`); }
    await rename(file, path.join(developDir, 'done', `${new Date().toISOString().replace(/[:.]/g, '-')}--${name}`));
    if (!task?.to || !task.task) { if (task) await log(`WARNING: ${name} needs "to" and "task"; skipped.`); continue; }
    outcomes.push(await developTask(task, { log, ...opts }));
  }
  return outcomes;
}
