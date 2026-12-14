import { describe, expect, it } from 'vitest';
import { rowPill, sourceChip, toggleExpanded, waitingChip } from '../src/request-row.js';

describe('request list row', () => {
  it('shows Answered, Open, Closed and Archived pills', () => {
    expect(rowPill({ state: 'answered' })).toMatchObject({ kind: 'answered', label: 'Answered', tone: 'green' });
    for (const state of ['waiting-ai', 'waiting-user', 'running']) expect(rowPill({ state })).toMatchObject({ kind: 'open', label: 'Open', tone: 'amber' });
    expect(rowPill({ state: 'closed', closed: true })).toMatchObject({ kind: 'closed', label: 'Closed', tone: 'blue' });
    expect(rowPill({ state: 'answered', closed: true })).toMatchObject({ kind: 'closed' });
    expect(rowPill({ state: 'closed', closed: true, archived: true })).toMatchObject({ kind: 'archived', label: 'Archived', tone: 'slate' });
  });

  it('names where a request came from, but not for typed requests', () => {
    expect(sourceChip('report-row')).toBe('from the Trace Report');
    expect(sourceChip('run-failed')).toBe('run failed (sent automatically)');
    expect(sourceChip('manual')).toBeUndefined();
  });

  it('shows "Waiting for you" with its reason only while the request waits on the person', () => {
    expect(waitingChip({ state: 'waiting-user', waitingReason: 'run CR-0144 done: result to read' })).toBe('Waiting for you · run CR-0144 done: result to read');
    expect(waitingChip({ state: 'waiting-user', waitingReason: 'Waiting for you' })).toBe('Waiting for you');
    expect(waitingChip({ state: 'waiting-user', waitingReason: '' })).toBe('Waiting for you');
    expect(waitingChip({ state: 'waiting-ai', waitingReason: 'New request' })).toBeUndefined();
    expect(waitingChip({ state: 'waiting-user', waitingReason: 'x', archived: true })).toBeUndefined();
  });

  it('opens and closes rows independently', () => {
    const one = toggleExpanded([], 'a');
    const two = toggleExpanded(one, 'b');
    expect(two).toEqual(['a', 'b']);
    expect(toggleExpanded(two, 'a')).toEqual(['b']);
    expect(one).toEqual(['a']);
  });
});
