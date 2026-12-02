import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkRunEvidence } from './evidence.js';
import { pullLatest } from './git-sync.js';
import { ReplySchema } from './model.js';
import { lintNewReply, parseReplyText } from './reply-format.js';
import { publishRuns } from './runs.js';
import { FileStore } from './store.js';
import { classifyFeature, evaluateTrace, TraceLog, type TraceNode } from './trace.js';
import type { ActionRecord, RunRecord } from './model.js';

const temps: string[] = []; const temp = async () => { const d = await mkdtemp(path.join(tmpdir(), 'gis-ai-')); temps.push(d); return d; };
afterAll(async () => { await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true }))); });

describe('evidence checks', () => {
  const record: ActionRecord = { uid: randomUUID(), requestUid: randomUUID(), actionAid: 'A1', state: 'done', note: '', workspace: 'QC.sde', version: 'DIDIT.QC', runTag: 'RUN-1', producedBy: 'GIS-01', loadedCounts: { SM: 10, BIV: 3 }, by: 'x', at: new Date().toISOString(), machine: 'GIS-01', toolVersion: '0.2.0' };
  const runs: RunRecord[] = [{ uid: randomUUID(), runTag: 'RUN-1', producedBy: 'GIS-01', publishedBy: 'GIS-01', loadedCounts: {}, at: new Date().toISOString() }];
  const snapshot = { workspace: 'QC.sde', version: 'DIDIT.QC', objectIds: [], globalIds: [], attributes: [], geometry: {} };
  it('accepts a run on the requester\'s workspace, with counts, published by its producer', () => { expect(checkRunEvidence({ snapshot }, record, runs).isEvidence).toBe(true); });
  it('rejects a run on another version', () => { const v = checkRunEvidence({ snapshot }, { ...record, version: 'SDE.DEFAULT' }, runs); expect(v.isEvidence).toBe(false); expect(v.checks.find((c) => c.name === 'workspace')?.ok).toBe(false); });
  it('rejects a run that loaded 0 of an entity', () => { expect(checkRunEvidence({ snapshot }, { ...record, loadedCounts: { SM: 10, BIV: 0 } }, runs).isEvidence).toBe(false); });
  it('rejects a run published by a machine that did not produce it', () => { expect(checkRunEvidence({ snapshot }, record, [{ ...runs[0], publishedBy: 'GIS-02' }]).isEvidence).toBe(false); });
});

describe('run provenance', () => {
  it('publishes only runs this machine produced and skips runs already published by another machine', async () => {
    const root = await temp(); const runsDir = path.join(root, 'runs'); const store = new FileStore(path.join(root, 'data'));
    const make = async (tag: string, producedBy: string) => { await mkdir(path.join(runsDir, tag), { recursive: true }); await writeFile(path.join(runsDir, tag, 'manifest.json'), JSON.stringify({ runTag: tag, producedBy, loadedCounts: { SM: 1 } })); await writeFile(path.join(runsDir, tag, 'report.json'), '{}'); };
    await make('RUN-MINE', 'GIS-01'); await make('RUN-COPIED', 'GIS-02'); await make('RUN-TAKEN', 'GIS-01');
    await store.append('runs', { uid: randomUUID(), runTag: 'RUN-TAKEN', producedBy: 'GIS-01', publishedBy: 'GIS-03', loadedCounts: {}, at: new Date().toISOString() });
    const outcomes = Object.fromEntries((await publishRuns(store, runsDir, 'GIS-01')).map((o) => [o.runTag, o.outcome]));
    expect(outcomes).toEqual({ 'RUN-MINE': 'published', 'RUN-COPIED': 'skipped-other-machine', 'RUN-TAKEN': 'skipped-published-by-other' });
    expect((await publishRuns(store, runsDir, 'GIS-01')).find((o) => o.runTag === 'RUN-MINE')?.outcome).toBe('already-published');
  });
});

describe('reply format', () => {
  it('maps legacy Answer/Evidence replies onto sections', () => {
    const s = parseReplyText('Answer: The check failed because the valve is closed.\nEvidence:\n- [OK] Main 17 loaded\n- Valve 21 status CLOSED\nRoot cause: closed valve (high confidence)');
    expect(s.conclusion).toBe('The check failed because the valve is closed.');
    expect(s.evidence).toEqual([{ tag: 'OK', text: 'Main 17 loaded' }, { tag: 'VERIFY', text: 'Valve 21 status CLOSED' }]);
    expect(s.rootCause).toEqual({ classification: 'closed valve', confidence: 'high' });
  });
  it('turns plain free text into a CONCLUSION and parses stored legacy replies', () => {
    const reply = ReplySchema.parse({ uid: randomUUID(), to: randomUUID(), conclusion: 'Plain answer.', version: '0.1.0', via: 'ai', by: 'AI', at: new Date().toISOString(), machine: 'GIS-01' });
    expect(reply.format).toBe('legacy'); expect(reply.sections.conclusion).toBe('Plain answer.');
  });
  it('enforces the word limit and the "fixed" rule', () => {
    expect(lintNewReply({ conclusion: Array(260).fill('word').join(' '), evidence: [] }).errors[0]).toMatch(/maximum is 250/);
    expect(lintNewReply({ conclusion: 'The connectivity issue is fixed.', evidence: [] }).errors.join()).toMatch(/fixed/);
    expect(lintNewReply({ conclusion: 'The connectivity issue is fixed.', evidence: [] }, { askerConfirmedFix: true }).errors).toHaveLength(0);
  });
});

describe('trace logs', () => {
  it('writes tag first, OID second, never repeats a line, and requires a STOP reason', () => {
    const log = new TraceLog(); log.step('PASS', 17, '[PASS] main connected'); log.step('PASS', 17, 'main connected');
    expect(log.lines).toEqual(['[PASS] 17 main connected']);
    expect(() => log.step('STOP', 17, 'stopped')).toThrow(/reason/);
  });
  it('labels filter failures as "possible X" and never counts them as reached', () => {
    const entity = { name: 'Service Meter', filter: { ASSETTYPE: ['Meter'] } };
    expect(classifyFeature({ oid: 5, attributes: { ASSETTYPE: 'Hydrant' } }, entity)).toMatchObject({ match: false, label: 'possible Service Meter, needs checking: ASSETTYPE is Hydrant' });
    const tree: TraceNode = { level: 'root', oid: 'R', children: [{ level: 'branch', oid: 'B1', children: [
      { level: 'path', oid: 'P1', children: [{ level: 'hop', oid: 10, description: 'main 10', status: 'pass', passesThroughJunction: 77 }, { level: 'hop', oid: 11, description: 'service 11', status: 'pass', target: { oid: 5, attributes: { ASSETTYPE: 'Hydrant' } } }] },
      { level: 'path', oid: 'P2', children: [{ level: 'hop', oid: 12, description: 'service 12', status: 'pass', target: { oid: 6, attributes: { ASSETTYPE: 'Meter' } } }] },
    ] }] };
    const result = evaluateTrace(tree, entity);
    expect(result).toMatchObject({ passed: true, pathsPassed: 2, pathsFailed: 0, targetsReached: [6] });
    expect(result.log.lines).toContain('[WARN] 5 possible Service Meter, needs checking: ASSETTYPE is Hydrant');
    expect(result.log.lines).toContain('[PASS] 10 main 10 passes through junction 77 without an end on it');
    expect(result.log.lines.at(-1)).toMatch(/^\[PASS\] R summary: 2 paths passed, 0 failed, 1 target reached, 1 possible target need/);
  });
  it('fails every parent of a failing hop (strict)', () => {
    const tree: TraceNode = { level: 'root', oid: 'R', children: [{ level: 'branch', oid: 'B', children: [{ level: 'path', oid: 'P', children: [{ level: 'hop', oid: 1, description: 'a', status: 'pass' }, { level: 'hop', oid: 2, description: 'b', status: 'fail', stopReason: 'open valve' }] }] }] };
    const result = evaluateTrace(tree);
    expect(result.passed).toBe(false); expect(result.pathsFailed).toBe(1);
    expect(result.log.lines).toContain('[STOP] 2 trace stopped — reason: open valve');
    expect(result.log.lines).toContain('[FAIL] B branch failed: a path failed');
  });
});

describe('AI Host pull', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  it('fast-forwards a dirty working copy and keeps the local changes', async () => {
    const root = await temp(); const remote = path.join(root, 'remote.git'); const host = path.join(root, 'host'); const other = path.join(root, 'other');
    execFileSync('git', ['init', '--bare', '-b', 'main', remote]);
    for (const dir of [host, other]) { execFileSync('git', ['clone', remote, dir], { stdio: 'ignore' }); git(dir, 'config', 'user.email', 't@example.com'); git(dir, 'config', 'user.name', 't'); }
    await writeFile(path.join(other, 'seed.txt'), 'seed'); git(other, 'add', '.'); git(other, 'commit', '-m', 'seed'); git(other, 'push', '-u', 'origin', 'main');
    git(host, 'pull'); git(host, 'branch', '--set-upstream-to=origin/main');
    await mkdir(path.join(other, 'requests'), { recursive: true }); await writeFile(path.join(other, 'requests', 'new.json'), '{"id":"AI0002"}'); git(other, 'add', '.'); git(other, 'commit', '-m', 'new request'); git(other, 'push');
    await writeFile(path.join(host, 'local-note.txt'), 'uncommitted'); await writeFile(path.join(host, 'seed.txt'), 'locally edited');
    const result = await pullLatest(host);
    expect(result.ok).toBe(true); expect(result.warnings).toEqual([]);
    expect(await readFile(path.join(host, 'requests', 'new.json'), 'utf8')).toContain('AI0002');
    expect(await readFile(path.join(host, 'local-note.txt'), 'utf8')).toBe('uncommitted');
    expect(await readFile(path.join(host, 'seed.txt'), 'utf8')).toBe('locally edited');
  }, 30_000);
  it('refuses to pull when the data folder is only a subfolder of another repository', async () => {
    const root = await temp(); execFileSync('git', ['init', '-q', root]); const data = path.join(root, 'data'); await mkdir(data);
    const result = await pullLatest(data); expect(result.ok).toBe(false); expect(result.warnings[0]).toMatch(/not its own Git repository/);
  });
  it('warns instead of skipping silently when the folder is not a Git working copy', async () => {
    const result = await pullLatest(await temp()); expect(result.ok).toBe(false); expect(result.warnings[0]).toMatch(/WARNING/);
  });
});
