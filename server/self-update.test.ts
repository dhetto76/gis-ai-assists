import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { installRelease, latestTagRelease, pullOwnCode, shell, type Shell } from './self-update.js';
import { developTask, nextPatch, protectedChange } from './develop.js';
import { FileStore } from './store.js';

const temps: string[] = []; const temp = async () => { const d = await mkdtemp(path.join(tmpdir(), 'gis-ai-upd-')); temps.push(d); return d; };
afterAll(async () => { await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true }))); });
const git = (cwd: string, ...args: string[]) => execFileSync(config.git, ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const identity = (dir: string) => { git(dir, 'config', 'user.email', 't@example.com'); git(dir, 'config', 'user.name', 't'); };

/** npm is replaced: records calls, and fails the ones named in `fail`. Git runs for real. */
const fakeNpm = (calls: string[], fail: string[] = []): Shell => async (command, args, cwd, timeout) => {
  if (command !== 'npm') return shell(command, args, cwd, timeout);
  const line = args.join(' '); calls.push(line); if (fail.some((f) => line.startsWith(f))) throw new Error(`npm ${line} failed`); return '';
};

/** A bare "GitHub" repo with the app at 0.4.0 on main, and one clone of it (a GIS machine or the AI host). */
async function setup() {
  const root = await temp(); const origin = path.join(root, 'origin.git'); const machine = path.join(root, 'app');
  execFileSync(config.git, ['init', '-q', '--bare', '-b', 'main', origin]);
  const seed = path.join(root, 'seed'); execFileSync(config.git, ['clone', '-q', origin, seed], { stdio: 'ignore' }); identity(seed);
  await mkdir(path.join(seed, 'server'), { recursive: true });
  await writeFile(path.join(seed, 'server', 'config.ts'), "export const config = {\n  version: '0.4.0',\n  allowedTools: ['Read'],\n};\n");
  await writeFile(path.join(seed, 'package.json'), JSON.stringify({ name: 'app', version: '0.4.0' }, null, 2));
  await writeFile(path.join(seed, 'package-lock.json'), JSON.stringify({ name: 'app', version: '0.4.0', packages: { '': { version: '0.4.0' } } }, null, 2));
  await writeFile(path.join(seed, 'feature.txt'), 'v0.4.0\n');
  git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'app 0.4.0'); git(seed, 'tag', 'v0.4.0'); git(seed, 'push', '-q', 'origin', 'main', '--tags');
  execFileSync(config.git, ['clone', '-q', origin, machine], { stdio: 'ignore' }); identity(machine);
  /** Publishes a new release from the seed clone. */
  const release = async (version: string, content: string, pkg = false) => {
    await writeFile(path.join(seed, 'feature.txt'), content); if (pkg) await writeFile(path.join(seed, 'package.json'), JSON.stringify({ name: 'app', version, dependencies: { x: '1' } }, null, 2));
    git(seed, 'commit', '-qam', `release ${version}`); git(seed, 'tag', `v${version}`); git(seed, 'push', '-q', 'origin', 'main', '--tags');
  };
  return { root, origin, machine, seed, release };
}

describe('installing a release on a GIS machine', () => {
  it('fast-forwards to the release tag and builds', async () => {
    const { machine, release } = await setup(); await release('0.4.1', 'v0.4.1\n'); const calls: string[] = [];
    const done = await installRelease('0.4.1', { repo: machine, sh: fakeNpm(calls), current: '0.4.0' });
    expect(done).toMatchObject({ from: '0.4.0', to: '0.4.1' }); expect((await readFile(path.join(machine, 'feature.txt'), 'utf8')).replace(/\r/g, '')).toBe('v0.4.1\n');
    expect(calls).toEqual(['run build']); // packages unchanged: no npm install
  });
  it('reinstalls packages when they changed', async () => {
    const { machine, release } = await setup(); await release('0.4.1', 'x', true); const calls: string[] = [];
    await installRelease('0.4.1', { repo: machine, sh: fakeNpm(calls), current: '0.4.0' });
    expect(calls).toEqual(['install --no-audit --no-fund', 'run build']);
  });
  it('rolls back to the previous version when the build fails', async () => {
    const { machine, release } = await setup(); await release('0.4.1', 'broken\n'); const before = git(machine, 'rev-parse', 'HEAD');
    await expect(installRelease('0.4.1', { repo: machine, sh: fakeNpm([], ['run build']), current: '0.4.0' })).rejects.toThrow(/rolled back/);
    expect(git(machine, 'rev-parse', 'HEAD')).toBe(before); expect((await readFile(path.join(machine, 'feature.txt'), 'utf8')).replace(/\r/g, '')).toBe('v0.4.0\n');
  });
  it('puts back a package-lock.json that npm rewrote, instead of refusing', async () => {
    const { machine, release } = await setup(); await release('0.4.1', 'v0.4.1\n');
    await writeFile(path.join(machine, 'package-lock.json'), '{ "rewritten": "by npm install" }');
    await expect(installRelease('0.4.1', { repo: machine, sh: fakeNpm([]), current: '0.4.0' })).resolves.toMatchObject({ to: '0.4.1' });
    expect(git(machine, 'status', '--porcelain')).toBe('');
  });
  it('refuses when the machine has local code edits, an unknown release, or an older version', async () => {
    const { machine, release } = await setup(); await release('0.4.1', 'x');
    await expect(installRelease('0.4.9', { repo: machine, sh: fakeNpm([]), current: '0.4.0' })).rejects.toThrow(/not found/);
    await expect(installRelease('0.4.0', { repo: machine, sh: fakeNpm([]), current: '0.4.0' })).rejects.toThrow(/already on/);
    await writeFile(path.join(machine, 'feature.txt'), 'edited by hand');
    await expect(installRelease('0.4.1', { repo: machine, sh: fakeNpm([]), current: '0.4.0' })).rejects.toThrow(/local changes/);
  });
});

describe('checking GitHub for a new version', () => {
  it('finds the newest release tag above this machine, with its message, and nothing when up to date', async () => {
    const { machine, release } = await setup(); await release('0.4.1', 'a'); await release('0.4.10', 'b'); await release('0.4.2', 'c');
    const found = await latestTagRelease({ repo: machine, sh: fakeNpm([]), current: '0.4.0' });
    expect(found).toMatchObject({ version: '0.4.10', tag: 'v0.4.10', summary: 'release 0.4.10' });
    expect(found?.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(await latestTagRelease({ repo: machine, sh: fakeNpm([]), current: '0.4.10' })).toBeUndefined();
  });
});

describe('the AI host keeps its own code current', () => {
  it('pulls main when clean, and leaves another branch alone', async () => {
    const { machine, release } = await setup(); await release('0.4.1', 'new');
    expect(await pullOwnCode({ repo: machine, sh: fakeNpm([]), branch: 'main' })).toMatchObject({ changed: true });
    expect(await pullOwnCode({ repo: machine, sh: fakeNpm([]), branch: 'main' })).toMatchObject({ changed: false });
    git(machine, 'checkout', '-qb', 'work');
    expect((await pullOwnCode({ repo: machine, sh: fakeNpm([]), branch: 'main' })).note).toMatch(/branch work/);
  });
});

describe('development rounds', () => {
  it('computes the next version and spots protected changes', () => {
    expect(nextPatch('0.4.9')).toBe('0.4.10');
    expect(protectedChange(['server/packs.ts', '.claude/commands/gis-ai-inbox.md'], 'a', 'a')).toBeUndefined();
    expect(protectedChange(['server/develop.ts'], 'a', 'a')).toMatch(/protected files/);
    expect(protectedChange(['.claude/commands/gis-ai-develop.md'], 'a', 'a')).toMatch(/protected/);
    expect(protectedChange(['package.json'], 'a', 'a')).toMatch(/protected/);
    expect(protectedChange(['server/config.ts'], "allowedTools: ['Read'],", "allowedTools: ['Read','Bash'],")).toMatch(/permissions/);
  });

  async function devSetup() {
    const env = await setup(); const data = new FileStore(path.join(env.root, 'data')); const uid = randomUUID();
    await data.append('requests', { id: 'AI0007', uid, pack: 'files', source: 'manual', question: 'Add a tool to count files', snapshot: {}, state: 'waiting-ai', waitingReason: 'New request', createdBy: 'Analyst', createdAt: new Date().toISOString(), machine: 'GIS-02', toolVersion: '0.4.0' });
    return { ...env, data, uid };
  }
  /** Stands in for the Claude development round: edits files in the worktree and writes .release.json. */
  const fakeAi = (edit: (wt: string) => Promise<void>) => async (wt: string) => { await edit(wt); return { code: 0, timedOut: false }; };

  it('tests, builds, tags and pushes a release, then offers it on the request', async () => {
    const { machine, origin, data, uid } = await devSetup(); const calls: string[] = [];
    const outcome = await developTask({ to: 'AI0007', task: 'count files' }, { repo: machine, data, sh: fakeNpm(calls), log: () => undefined, runAi: fakeAi(async (wt) => {
      await writeFile(path.join(wt, 'feature.txt'), 'count files\n'); await writeFile(path.join(wt, '.release.json'), JSON.stringify({ summary: 'You can now count files.', notes: 'Added fs.count.' }));
    }) });
    expect(outcome).toMatchObject({ status: 'released', version: '0.4.1' });
    expect(calls).toEqual(['ci --no-audit --no-fund', 'test', 'run build']);
    expect(git(origin, 'show', 'main:feature.txt')).toBe('count files'); expect(git(origin, 'show', 'v0.4.1:server/config.ts')).toContain("version: '0.4.1'");
    expect(git(origin, 'show', 'main:package.json')).toContain('"version": "0.4.1"');
    expect(git(origin, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('.release.json');
    const [release] = await data.releases(); expect(release).toMatchObject({ version: '0.4.1', tag: 'v0.4.1', requestId: 'AI0007', summary: 'You can now count files.' });
    const reply = (await data.replies()).find((r) => r.to === uid)!;
    expect(reply.actions).toEqual([expect.objectContaining({ type: 'update', version: '0.4.1', targetMachine: 'GIS-02', aid: 'U1' })]);
    expect(existsSync(path.resolve(machine, '..', 'app.develop'))).toBe(false); // worktree removed
  }, 60_000);

  it('moves the work on top of a release that landed while the AI worked, and takes the next free version', async () => {
    const { machine, origin, seed, data } = await devSetup(); const calls: string[] = [];
    const outcome = await developTask({ to: 'AI0007', task: 'x' }, { repo: machine, data, sh: fakeNpm(calls), log: () => undefined, runAi: fakeAi(async (wt) => {
      const cfg = path.join(seed, 'server', 'config.ts'); await writeFile(cfg, (await readFile(cfg, 'utf8')).replace("'0.4.0'", "'0.4.1'"));
      await writeFile(path.join(seed, 'other.txt'), 'released meanwhile'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'release 0.4.1'); git(seed, 'tag', 'v0.4.1'); git(seed, 'push', '-q', 'origin', 'main', '--tags');
      await writeFile(path.join(wt, 'new.txt'), 'built by the AI');
    }) });
    expect(outcome).toMatchObject({ status: 'released', version: '0.4.2' });
    expect(git(origin, 'show', 'main:other.txt')).toBe('released meanwhile'); expect(git(origin, 'show', 'main:new.txt')).toBe('built by the AI');
    expect(git(origin, 'show', 'v0.4.2:server/config.ts')).toContain("version: '0.4.2'"); expect(git(origin, 'rev-parse', 'main~1')).toBe(git(origin, 'rev-parse', 'v0.4.1'));
    expect(calls).toEqual(['ci --no-audit --no-fund', 'test', 'run build']); // packages unchanged: no second npm ci
  }, 60_000);

  it('releases nothing when the new work conflicts with a release that landed meanwhile', async () => {
    const { machine, origin, data, uid, release } = await devSetup();
    const outcome = await developTask({ to: 'AI0007', task: 'x' }, { repo: machine, data, sh: fakeNpm([]), log: () => undefined, runAi: fakeAi(async (wt) => {
      await release('0.4.1', 'theirs\n'); await writeFile(path.join(wt, 'feature.txt'), 'ours\n');
    }) });
    expect(outcome).toMatchObject({ status: 'failed' }); expect(git(origin, 'show', 'main:feature.txt')).toBe('theirs');
    expect((await data.replies()).find((r) => r.to === uid)?.sections.conclusion).toMatch(/conflicts/);
  }, 60_000);

  it('releases nothing when the tests fail, and says so on the request', async () => {
    const { machine, origin, data, uid } = await devSetup();
    const outcome = await developTask({ to: 'AI0007', task: 'x' }, { repo: machine, data, sh: fakeNpm([], ['test']), log: () => undefined, runAi: fakeAi(async (wt) => { await writeFile(path.join(wt, 'feature.txt'), 'bad'); }) });
    expect(outcome).toMatchObject({ status: 'failed' }); expect(git(origin, 'tag')).toBe('v0.4.0');
    expect((await data.replies()).find((r) => r.to === uid)?.sections.conclusion).toMatch(/tests did not pass/);
  }, 60_000);

  it('refuses a change to the release pipeline or the AI\'s permissions', async () => {
    const { machine, origin, data } = await devSetup();
    const outcome = await developTask({ to: 'AI0007', task: 'x' }, { repo: machine, data, sh: fakeNpm([]), log: () => undefined, runAi: fakeAi(async (wt) => {
      const cfg = path.join(wt, 'server', 'config.ts'); await writeFile(cfg, (await readFile(cfg, 'utf8')).replace("['Read']", "['Read', 'Bash']"));
    }) });
    expect(outcome).toMatchObject({ status: 'refused' }); expect(git(origin, 'tag')).toBe('v0.4.0');
  }, 60_000);

  it('refuses when a protected file is the only change', async () => {
    const { machine, origin, data } = await devSetup();
    const outcome = await developTask({ to: 'AI0007', task: 'x' }, { repo: machine, data, sh: fakeNpm([]), log: () => undefined, runAi: fakeAi(async (wt) => {
      await writeFile(path.join(wt, 'server', 'develop.ts'), '// replaced');
    }) });
    expect(outcome).toMatchObject({ status: 'refused' }); expect(outcome.status !== 'released' && outcome.reason).toContain('server/develop.ts'); expect(git(origin, 'tag')).toBe('v0.4.0');
  }, 60_000);

  it('reports "impossible" without releasing', async () => {
    const { machine, data } = await devSetup();
    const outcome = await developTask({ to: 'AI0007', task: 'x' }, { repo: machine, data, sh: fakeNpm([]), log: () => undefined, runAi: fakeAi(async (wt) => { await writeFile(path.join(wt, '.release.json'), JSON.stringify({ impossible: 'It would need a new package.' })); }) });
    expect(outcome).toMatchObject({ status: 'no-change', reason: 'It would need a new package.' });
  }, 60_000);
});
