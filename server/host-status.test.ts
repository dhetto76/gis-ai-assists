import { describe, expect, it } from 'vitest';
import { parseSignal, signalMessage } from './relay.js';
import { elapsed, hostBrief, hostLine, withHostWork } from '../src/host-status.js';

const event = (message: string) => `data: ${JSON.stringify({ message, time: 1765699980 })}`;

describe('host signals carry request ids and the build version (FR-13)', () => {
  it('formats and parses them, and plain signals still work', () => {
    expect(signalMessage('host-building', { ids: ['AI0008'], version: '0.4.17' })).toBe('host-building|AI0008|0.4.17');
    expect(signalMessage('host-answering', { ids: ['AI0007', 'AI0008'] })).toBe('host-answering|AI0007,AI0008');
    expect(signalMessage('host-idle')).toBe('host-idle');
    expect(parseSignal(event('host-building|AI0008|0.4.17'))).toMatchObject({ signal: 'host-building', detail: { ids: ['AI0008'], version: '0.4.17' } });
    expect(parseSignal(event('host-answering|AI0007,AI0008'))?.detail).toEqual({ ids: ['AI0007', 'AI0008'] });
    expect(parseSignal(event('host-idle'))).toEqual({ signal: 'host-idle', at: new Date(1765699980_000).toISOString() });
  });
  it('never sends or accepts anything but request ids and a version', () => {
    expect(signalMessage('host-answering', { ids: ['AI0007', 'drop table', 'secret text'], version: 'v1; rm' })).toBe('host-answering|AI0007');
    expect(parseSignal(event('host-building|<script>|9.9'))).toEqual({ signal: 'host-building', at: expect.any(String) });
    expect(parseSignal(event('nonsense|AI0001'))).toBeUndefined();
  });
});

describe('a request the AI host is working on shows as Running', () => {
  const waiting = { id: 'AI0007', state: 'waiting-ai', waitingReason: 'New request' };
  const review = { id: 'AI0007', state: 'waiting-user', waitingReason: 'Reply to review' };
  it('while it is answered, and only that request', () => {
    const host = { state: 'answering' as const, ids: ['AI0007'] };
    expect(withHostWork(waiting, host)).toMatchObject({ state: 'running', waitingReason: 'AI is answering', aiWorking: true });
    expect(withHostWork({ ...waiting, id: 'AI0009' }, host).state).toBe('waiting-ai');
    expect(withHostWork(review, host)).toBe(review); // answered, the round goes on for others
    expect(withHostWork({ ...waiting, state: 'closed' }, host).state).toBe('closed');
  });
  it('while a version is built for it, unless an action waits for approval', () => {
    const host = { state: 'building' as const, ids: ['AI0007'], version: '0.4.19' };
    expect(withHostWork(review, host)).toMatchObject({ state: 'running', waitingReason: 'AI is building version 0.4.19' });
    expect(withHostWork({ ...review, waitingReason: 'Action approval' }, host).state).toBe('waiting-user');
  });
  it('goes back to waiting when the host is idle, offline or unknown', () => {
    for (const state of ['idle', 'offline', 'unknown'] as const) expect(withHostWork(waiting, { state })).toBe(waiting);
    expect(withHostWork(waiting, undefined)).toBe(waiting);
  });
});

describe('what a waiting request says', () => {
  const now = Date.parse('2026-12-14T12:30:00Z');
  const building = { state: 'building' as const, since: '2026-12-14T12:13:20Z', ids: ['AI0008'], version: '0.4.17' };
  it('a request queued behind another request\'s build names it, its version and how long it has run', () => {
    const line = hostLine(building, undefined, 'AI0007', now);
    expect(line.title).toBe('Queued behind a build: the AI host is building version 0.4.17 for AI0008');
    expect(line.detail).toMatch(/\(16 min ago\)/); expect(line.detail).toMatch(/answers nothing else; this request is answered right after the build/);
  });
  it('the request being built says so, and a long build is called out', () => {
    expect(hostLine(building, undefined, 'AI0008', now).title).toBe('Building version 0.4.17 for this request');
    expect(hostLine(building, undefined, 'AI0008', Date.parse('2026-12-14T12:40:00Z')).detail).toMatch(/taking longer than usual/);
  });
  it('answering: this request, or queued behind the round that is running', () => {
    const answering = { state: 'answering' as const, since: '2026-12-14T12:29:00Z', ids: ['AI0005', 'AI0007'] };
    expect(hostLine(answering, undefined, 'AI0007', now).title).toBe('AI is answering this now');
    expect(hostLine(answering, undefined, 'AI0009', now).title).toBe('Queued: the AI host is answering AI0005 and AI0007 first');
    expect(hostLine({ state: 'answering', since: '2026-12-14T12:29:00Z' }, undefined, 'AI0009', now).title).toBe('AI is answering this now'); // host from before ids
  });
  it('a failing sync comes first', () => {
    expect(hostLine(building, { enabled: true, ok: false, failures: 2, warnings: ['WARNING: git fetch failed (x)'] }, 'AI0007', now).title).toMatch(/sync is failing/);
  });
  it('the sidebar says what the host does, for whom, for how long', () => {
    expect(hostBrief(building, 'connected', now)).toBe('Building 0.4.17 for AI0008 · 16 min');
    expect(hostBrief({ state: 'answering', since: '2026-12-14T12:29:59Z', ids: ['AI0007'] }, 'connected', now)).toBe('Answering AI0007');
    expect(hostBrief(building, 'fallback', now)).toMatch(/relay off/);
    expect(elapsed('2026-12-14T11:00:00Z', now)).toBe('1 h 30 min');
  });
});
