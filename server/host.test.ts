import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { describeStep, parseStreamLine, plain, roundOutcome, splitLines } from './host-activity.js';
import { RoundGate, requestMark, spentOn, waitingOnPeople, type RoundRecord } from './host-rounds.js';
import { autoApprovedCount, heldByCap } from './runner.js';
import type { Action, ActionRecord } from './model.js';
import type { RequestView } from './store.js';

const assistant = (...content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });

describe('the readable AI host log', () => {
  it('turns tool calls into plain sentences with where the information came from', () => {
    expect(describeStep('Bash', { command: 'npm run cli -- inbox' })).toBe('Reading the inbox   <- requests and results from the GIS machines (via data store)');
    expect(describeStep('Bash', { command: 'npm run cli -- evidence AI0007' })).toMatch(/^Checking the evidence for AI0007 /);
    expect(describeStep('Read', { file_path: 'data/screenshots/SS0003.png' })).toBe('Looking at picture SS0003.png   <- picture from the asker (via data store)');
    expect(describeStep('Write', { file_path: 'logs/replies/AI0004-20261214-101500.json' })).toBe('Writing the reply AI0004-20261214-101500.json   <- reply to the asker');
    expect(describeStep('Write', { file_path: 'logs/develop/AI0004.json' })).toBe('Asking for a new version: logs/develop/AI0004.json   <- request for a new version');
    expect(describeStep('Bash', { command: 'npm run cli -- reply logs/replies/AI0004-1.json' })).toMatch(/^Posting the reply AI0004-1\.json /);
    expect(describeStep('Grep', { pattern: 'version', path: 'server/' })).toBe('Searching for “version” in server   <- app code');
  });

  it('reads the AI\'s words, its steps and failed steps from the stream', () => {
    expect(parseStreamLine(assistant({ type: 'text', text: '**Done.** I answered `AI0004`.' }))).toEqual([{ kind: 'text', text: 'Done. I answered AI0004.' }]);
    expect(parseStreamLine(assistant({ type: 'tool_use', name: 'Bash', input: { command: 'npm run cli -- inbox' } }))[0]).toMatchObject({ kind: 'step', text: expect.stringMatching(/^Reading the inbox/) });
    const failed = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'Permission denied' }] }] } });
    expect(parseStreamLine(failed)).toEqual([{ kind: 'step-failed', text: 'Permission denied' }]);
    expect(parseStreamLine(JSON.stringify({ type: 'system', subtype: 'init' }))).toEqual([]);
    expect(parseStreamLine('not json at all')).toEqual([{ kind: 'raw', text: 'not json at all' }]);
  });

  it('counts an API error as a failed round even when Claude exits with 0, and a budget stop as its own outcome', () => {
    const [ok] = parseStreamLine(JSON.stringify({ type: 'result', subtype: 'success', result: 'All answered.', total_cost_usd: 0.91, num_turns: 12, is_error: false }));
    expect(ok).toEqual({ kind: 'result', result: { text: 'All answered.', cost: 0.91, turns: 12, error: false, budget: false } });
    const [api] = parseStreamLine(JSON.stringify({ type: 'result', subtype: 'success', result: 'API Error: Unable to connect to API: SSL certificate has expired', is_error: true }));
    expect(api.kind === 'result' && roundOutcome(0, false, api.result)).toBe('failed');
    const [budget] = parseStreamLine(JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 8.02, errors: ['Reached maximum budget'] }));
    expect(budget.kind === 'result' && budget.result).toMatchObject({ budget: true, error: false, cost: 8.02, text: 'Reached maximum budget' });
    expect(budget.kind === 'result' && roundOutcome(1, false, budget.result)).toBe('budget');
    expect(roundOutcome(0, false, ok.kind === 'result' ? ok.result : undefined)).toBe('done');
    expect(roundOutcome(1, false)).toBe('failed');
    expect(roundOutcome(null, true)).toBe('timeout');
  });

  it('keeps an unfinished line for the next chunk, and strips Markdown', () => {
    expect(splitLines('{"a":1}\r\n{"b":')).toEqual({ lines: ['{"a":1}'], rest: '{"b":' });
    expect(plain('# Title\n\n```\ncode\n```\n* one\n  * two')).toBe('Title\ncode\n- one\n  - two');
  });
});

const view = (id: string, extra: Partial<RequestView> = {}) => ({ id, uid: randomUUID(), replies: [], actionRecords: [], state: 'waiting-ai', closed: false, ...extra }) as unknown as RequestView;
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 14, 8, minutes)).toISOString();

describe('which waiting requests get a paid round', () => {
  it('holds a request that a finished round left unanswered, until something about it changes', () => {
    const gate = new RoundGate(5); const a = view('AI0001'); const b = view('AI0002');
    expect(gate.select([a, b]).todo.map((r) => r.id)).toEqual(['AI0001', 'AI0002']);
    // The round answered AI0002 but not AI0001.
    expect(gate.after([a, b].map((r) => ({ id: r.id, mark: requestMark(r) })), 'done', [a])).toEqual([{ id: 'AI0001', why: 'the last round finished without answering it' }]);
    expect(gate.select([a])).toEqual({ todo: [], held: [{ id: 'AI0001', why: 'the last round finished without answering it' }] });
    // A follow-up arrives: it is the AI's turn again.
    const followedUp = view('AI0001', { replies: [{ at: at(5), via: 'person' }] as RequestView['replies'] });
    expect(gate.select([followedUp]).todo.map((r) => r.id)).toEqual(['AI0001']);
  });

  it('retries a round that failed on an error a few times, then holds it', () => {
    const gate = new RoundGate(2); const a = view('AI0003'); const attempt = () => gate.after([{ id: a.id, mark: requestMark(a) }], 'failed', [a]);
    expect(attempt()).toEqual([]); expect(gate.select([a]).todo).toHaveLength(1);
    expect(attempt()).toEqual([]); expect(gate.failureCount('AI0003')).toBe(2);
    expect(attempt()).toEqual([{ id: 'AI0003', why: '2 retries after errors failed' }]);
    expect(gate.select([a]).todo).toEqual([]);
  });

  it('does not retry a round that stopped at its cost or time limit', () => {
    const gate = new RoundGate(5); const a = view('AI0004');
    expect(gate.after([{ id: a.id, mark: requestMark(a) }], 'budget', [a])[0].why).toMatch(/cost limit/);
    expect(gate.select([a]).todo).toEqual([]);
  });

  it('adds up today\'s cost for this host only', () => {
    const r = (host: string, start: Date, cost: number): RoundRecord => ({ uid: randomUUID(), host, start: start.toISOString(), trigger: 'Signal', ids: [], seconds: 60, cost, turns: 3, outcome: 'done', version: '0.4.12' });
    const now = new Date(); const yesterday = new Date(now.getTime() - 86_400_000);
    expect(spentOn([r('HOST', now, 1.25), r('HOST', now, 0.5), r('OTHER', now, 9), r('HOST', yesterday, 7)], 'HOST', now)).toBeCloseTo(1.75);
  });
});

describe('what waits for a person on the GIS machines', () => {
  const reply = (actions: unknown[], when = at(1)) => ({ via: 'ai', at: when, actions });
  const run = { aid: 'A1', type: 'run', tool: 'fs.read', mode: 'read', scope: 'Read the load log', targetMachine: 'GIS-02', requiresVersion: '0.3.0', parameters: {} };

  it('lists the latest reply\'s proposals that no one has acted on, with what must happen there', () => {
    const update = { aid: 'U1', type: 'update', version: '0.4.10', mode: 'read', scope: 'Install 0.4.10', targetMachine: 'GIS-02', requiresVersion: '0.4.0' };
    const dependent = { ...run, aid: 'A2', scope: 'Recheck', dependsOn: 'A1' };
    const request = view('AI0010', { state: 'waiting-user', replies: [reply([run, dependent, update])] as unknown as RequestView['replies'] });
    expect(waitingOnPeople([request], '0.4.12')).toEqual([
      'AI0010: read fs.read “Read the load log” on GIS-02: approve it there',
      'AI0010: read fs.read “Recheck” on GIS-02: waits for A1, which has not started',
      'AI0010: update to 0.4.10 “Install 0.4.10” on GIS-02: superseded: 0.4.12 is out (any update includes it); reject it there',
    ]);
  });

  it('leaves out acted-on actions, earlier replies, closed requests and requests waiting for the AI', () => {
    const done = { actionAid: 'A1', state: 'done', at: at(3) } as ActionRecord;
    const old = reply([{ ...run, aid: 'A0', scope: 'Old proposal' }], at(0));
    const acted = view('AI0011', { state: 'waiting-user', replies: [old, reply([run])] as unknown as RequestView['replies'], actionRecords: [done] });
    const closed = view('AI0012', { state: 'closed', closed: true, replies: [reply([run])] as unknown as RequestView['replies'] });
    const aiTurn = view('AI0013', { state: 'waiting-ai', replies: [reply([run])] as unknown as RequestView['replies'] });
    expect(waitingOnPeople([acted, closed, aiTurn], '0.4.12')).toEqual([]);
  });
});

describe('the per-request auto-approve cap', () => {
  it('counts each action approved without a click once', () => {
    const rec = (aid: string, state: ActionRecord['state'], approval?: 'manual' | 'auto') => ({ actionAid: aid, state, approval }) as ActionRecord;
    expect(autoApprovedCount([rec('A1', 'approved', 'auto'), rec('A1', 'running', 'auto'), rec('A1', 'approved', 'auto'), rec('A2', 'approved', 'manual'), rec('A3', 'approved', 'auto')])).toBe(2);
  });

  it('never holds back script-file writes, nor counts them; everything else still waits at the cap', () => {
    const act = (aid: string, tool: string, path?: string) => ({ type: 'run', aid, tool, parameters: path ? { path } : {} }) as unknown as Extract<Action, { type: 'run' }>;
    const auto = (aid: string) => ({ actionAid: aid, state: 'approved', approval: 'auto', at: '2026-12-24T01:00:00.000Z' }) as ActionRecord;
    const js = act('A3', 'fs.write', 'C:\\a\\x.js'); const csv = act('A4', 'fs.write', 'C:\\a\\x.csv'); const py = act('A5', 'py.run');
    const all = [act('A1', 'fs.read'), act('A2', 'fs.read'), js, csv, py]; const on = { scriptWrites: true };
    const full = [auto('A1'), auto('A2')];
    expect(heldByCap(on, js, all, full, [], 2)).toBe(false);
    expect(heldByCap(on, csv, all, full, [], 2)).toBe(true);
    expect(heldByCap(on, py, all, full, [], 2)).toBe(true);
    expect(heldByCap(on, py, all, [auto('A1'), auto('A3')], [], 2)).toBe(false); // A3 is a script write: not counted
    expect(heldByCap({ scriptWrites: false }, js, all, full, [], 2)).toBe(true);
  });

  it('starts counting again when a person sends a follow-up or approves by hand, not when the AI replies', () => {
    const t = (n: number) => `2026-12-24T0${n}:00:00.000Z`;
    const rec = (aid: string, approval: 'manual' | 'auto', n: number) => ({ actionAid: aid, state: 'approved', approval, at: t(n) }) as ActionRecord;
    const py = { type: 'run', aid: 'A9', tool: 'py.run', parameters: {} } as unknown as Extract<Action, { type: 'run' }>;
    const held = (records: ActionRecord[], replies: { via: 'ai' | 'person'; at: string }[] = []) => heldByCap({ scriptWrites: true }, py, [py], records, replies, 2);
    const full = [rec('A1', 'auto', 1), rec('A2', 'auto', 2)];
    expect(held(full)).toBe(true);
    expect(held(full, [{ via: 'ai', at: t(3) }])).toBe(true);
    expect(held(full, [{ via: 'person', at: t(3) }])).toBe(false);
    expect(held(full, [{ via: 'person', at: t(0) }])).toBe(true);
    expect(held([...full, rec('A3', 'manual', 3)])).toBe(false);
    expect(held([...full, rec('A3', 'manual', 3), rec('A4', 'auto', 4), rec('A5', 'auto', 5)])).toBe(true); // the limit still bites
    expect(held([...full, { ...rec('A3', 'manual', 3), state: 'rejected' } as ActionRecord])).toBe(true);
  });
});
