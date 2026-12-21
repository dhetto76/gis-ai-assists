/** What one line of the request list shows: the state pill and the small chips before the question. */
/** The parts of a request a row looks at. */
type RowFacts = { state: string; archived?: boolean; closed?: boolean; waitingReason?: string };

export type RowPill = { kind: 'answered' | 'open' | 'closed' | 'archived'; label: string; tone: string };

/** Answered (green), Open (amber: waiting for the AI or for you, or running), Closed (blue), Archived (grey). */
export function rowPill(r: RowFacts): RowPill {
  if (r.archived) return { kind: 'archived', label: 'Archived', tone: 'slate' };
  if (r.closed || r.state === 'closed') return { kind: 'closed', label: 'Closed', tone: 'blue' };
  if (r.state === 'answered') return { kind: 'answered', label: 'Answered', tone: 'green' };
  return { kind: 'open', label: 'Open', tone: 'amber' };
}

const SOURCES: Record<string, string> = {
  'report-row': 'from the Trace Report', 'run-failed': 'run failed (sent automatically)', run: 'from a run',
  feature: 'from a feature', selection: 'from a selection', layer: 'from a layer', map: 'from the map',
};
/** Where the request came from, when it was not typed by hand. */
export const sourceChip = (source: string): string | undefined => SOURCES[source];

/** "Waiting for you", with the reason when it says more than that. Only while the request waits on the person. */
export function waitingChip(r: RowFacts): string | undefined {
  if (r.archived || r.closed || r.state !== 'waiting-user') return undefined;
  const reason = (r.waitingReason || '').trim();
  return reason && reason.toLowerCase() !== 'waiting for you' ? `Waiting for you · ${reason}` : 'Waiting for you';
}

export type StatusVerb = 'close' | 'reopen' | 'archive' | 'restore';
/** Whether a request can take a status change now (the same rules as statusRefusal on the server). */
export function canChange(verb: StatusVerb, r: { closed?: boolean; archived?: boolean }): boolean {
  if (verb === 'close') return !r.closed && !r.archived;
  if (verb === 'reopen') return !!r.closed && !r.archived;
  return verb === 'archive' ? !r.archived : !!r.archived;
}

/** Ticks or unticks a row. With Shift, every row from the last one clicked to this one follows it. */
export function togglePicked(picked: string[], shown: string[], uid: string, last?: string): string[] {
  const from = last === undefined ? -1 : shown.indexOf(last); const to = shown.indexOf(uid);
  const range = from < 0 || to < 0 ? [uid] : shown.slice(Math.min(from, to), Math.max(from, to) + 1);
  return picked.includes(uid) ? picked.filter((u) => !range.includes(u)) : [...new Set([...picked, ...range])];
}

export type StateTab = { value: string; label: string; count: number };
/** The state filter as tabs: All, each state, then Archived. Archived requests count only under Archived. */
export function stateTabs(requests: RowFacts[]): StateTab[] {
  const live = requests.filter((r) => !r.archived);
  const n = (state: string) => live.filter((r) => r.state === state).length;
  return [
    { value: 'all', label: 'All', count: live.length },
    { value: 'waiting-ai', label: 'Waiting for AI', count: n('waiting-ai') },
    { value: 'waiting-user', label: 'Waiting for you', count: n('waiting-user') },
    { value: 'running', label: 'Running', count: n('running') },
    { value: 'closed', label: 'Closed', count: n('closed') },
    { value: 'archived', label: 'Archived', count: requests.length - live.length },
  ];
}

/** "Running", with what is running: the AI answering or building, or an action on a GIS machine. */
export function runningChip(r: RowFacts): string | undefined {
  if (r.archived || r.closed || r.state !== 'running') return undefined;
  const reason = (r.waitingReason || '').trim();
  return reason ? `Running · ${reason}` : 'Running';
}

/** Expanded rows: opening one leaves the others as they are. */
export const toggleExpanded = (expanded: string[], uid: string): string[] => expanded.includes(uid) ? expanded.filter((u) => u !== uid) : [...expanded, uid];

/** "Back to top" shows once the request list has been scrolled more than one list height down. */
export const showBackToTop = (scrollTop: number, viewHeight: number): boolean => viewHeight > 0 && scrollTop > viewHeight;
