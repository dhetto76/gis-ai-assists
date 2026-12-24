import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canChange, togglePicked, reasonText, rowPill, showBackToTop, sourceChip, stateTabs, toggleExpanded } from '../src/request-row.js';
import { statusRefusal } from './store.js';

describe('selecting several requests', () => {
  it('ticks and unticks one row, and a range with Shift in either direction', () => {
    const shown = ['a', 'b', 'c', 'd', 'e'];
    expect(togglePicked([], shown, 'b')).toEqual(['b']);
    expect(togglePicked(['a', 'b'], shown, 'b')).toEqual(['a']);
    expect(togglePicked(['b'], shown, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(togglePicked(['d'], shown, 'b', 'd').sort()).toEqual(['b', 'c', 'd']);
    expect(togglePicked(['a', 'b', 'c', 'd'], shown, 'd', 'b')).toEqual(['a']);
    expect(togglePicked(['a'], shown, 'c', 'gone')).toEqual(['a', 'c']); // the last row clicked is no longer in view
  });

  it('offers a status change exactly when the server accepts it', () => {
    for (const r of [{ closed: false, archived: false }, { closed: true, archived: false }, { closed: true, archived: true }]) for (const verb of ['close', 'reopen', 'archive', 'restore'] as const) {
      expect(canChange(verb, r), `${verb} ${JSON.stringify(r)}`).toBe(statusRefusal(verb, r) === undefined);
    }
  });
});

describe('request list row', () => {
  it('shows the state itself as the pill, named as on its filter tab', () => {
    const tabs = Object.fromEntries(stateTabs([]).map((t) => [t.value, t.label]));
    for (const [state, tone] of [['waiting-ai', 'violet'], ['waiting-user', 'amber'], ['running', 'blue'], ['closed', 'slate']]) expect(rowPill({ state })).toEqual({ kind: state, label: tabs[state], tone });
    expect(rowPill({ state: 'waiting-user', closed: true })).toMatchObject({ kind: 'closed' });
    expect(rowPill({ state: 'closed', closed: true, archived: true })).toMatchObject({ kind: 'archived', label: 'Archived', tone: 'slate' });
  });

  it('names where a request came from, but not for typed requests', () => {
    expect(sourceChip('report-row')).toBe('from the Trace Report');
    expect(sourceChip('run-failed')).toBe('run failed (sent automatically)');
    expect(sourceChip('manual')).toBeUndefined();
  });

  it('gives the reason beside the pill, without repeating the pill', () => {
    expect(reasonText({ state: 'waiting-user', waitingReason: 'Action approval' })).toBe('Action approval');
    expect(reasonText({ state: 'waiting-ai', waitingReason: 'New request' })).toBe('New request');
    expect(reasonText({ state: 'running', waitingReason: 'AI is answering' })).toBe('AI is answering');
    expect(reasonText({ state: 'closed', closed: true, waitingReason: 'Closed by Didit' })).toBe('by Didit');
    expect(reasonText({ state: 'waiting-user', waitingReason: 'Waiting for you' })).toBeUndefined();
    expect(reasonText({ state: 'waiting-user', waitingReason: '' })).toBeUndefined();
    expect(reasonText({ state: 'closed', waitingReason: 'Archived', archived: true })).toBeUndefined();
  });

  it('offers the state filter as tabs with counts, archived counted only under Archived', () => {
    const tabs = stateTabs([{ state: 'waiting-user' }, { state: 'waiting-user' }, { state: 'waiting-ai' }, { state: 'closed', closed: true, archived: true }]);
    expect(tabs.map((t) => t.value)).toEqual(['all', 'waiting-ai', 'waiting-user', 'running', 'closed', 'archived']);
    expect(Object.fromEntries(tabs.map((t) => [t.value, t.count]))).toEqual({ all: 3, 'waiting-ai': 1, 'waiting-user': 2, running: 0, closed: 0, archived: 1 });
  });

  it('opens and closes rows independently', () => {
    const one = toggleExpanded([], 'a');
    const two = toggleExpanded(one, 'b');
    expect(two).toEqual(['a', 'b']);
    expect(toggleExpanded(two, 'a')).toEqual(['b']);
    expect(one).toEqual(['a']);
  });

  it('shows Back to top only after scrolling more than one list height', () => {
    expect(showBackToTop(0, 800)).toBe(false);
    expect(showBackToTop(800, 800)).toBe(false);
    expect(showBackToTop(801, 800)).toBe(true);
    expect(showBackToTop(500, 0)).toBe(false);
  });
});

describe('compact Requests page top', () => {
  const app = readFileSync(fileURLToPath(new URL('../src/App.tsx', import.meta.url)), 'utf8');
  const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');

  it('counts each state once, on the tabs, over the same search and machine as the list', () => {
    expect(app).not.toContain('<Stat ');
    expect(app).toContain('stateTabs(inView)');
    expect(app).toContain('inView.filter((r) => inTab(r, stateFilter))');
  });

  it('puts the sync chip on the title line and drops the subtitle', () => {
    expect(app).toMatch(/<header[^>]*><h1>Requests<\/h1>\s*<section className="stat-strip"/);
    expect(app).not.toMatch(/<header><div><h1>Requests<\/h1><p>/);
    for (const label of ['Delivery active', 'Sync failing since']) expect(app).toContain(label);
  });

  it('keeps the update banner on one line with an Install update button that opens Settings › Updates', () => {
    expect(app).toMatch(/className=\{`update-banner\$\{open \? ' open' : ''\}`\}/);
    expect(app).toMatch(/<button onClick=\{onOpen\}[^>]*>Install update<\/button>/);
    expect(app).toContain("onOpen={() => setSettings('updates')}");
    expect(css).toMatch(/\.update-banner>div\{[^}]*white-space:nowrap[^}]*text-overflow:ellipsis/);
  });

  it('has a Back to top button that scrolls the request list smoothly', () => {
    expect(app).toMatch(/className="request-list" ref=\{listRef\} onScroll=/);
    expect(app).toMatch(/className="back-to-top" onClick=\{\(\) => listRef\.current\?\.scrollTo\(\{ top: 0, behavior: 'smooth' \}\)\}/);
    expect(css).toMatch(/\.back-to-top\{position:absolute;right:18px;bottom:18px/);
  });
});
