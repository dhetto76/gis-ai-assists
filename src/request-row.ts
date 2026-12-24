/** What one line of the request list shows: the state pill and the small chips before the question. */
/** The parts of a request a row looks at. */
type RowFacts = { state: string; archived?: boolean; closed?: boolean; waitingReason?: string };

/** The states of a request, by whose turn it is: the AI's, yours, nobody's while something runs, or finished. */
export const stateMeta: Record<string, { label: string; tone: string }> = {
  'waiting-ai': { label: 'Waiting for AI', tone: 'violet' }, 'waiting-user': { label: 'Waiting for you', tone: 'amber' },
  running: { label: 'Running', tone: 'blue' }, closed: { label: 'Closed', tone: 'slate' },
};

export type RowPill = { kind: 'waiting-ai' | 'waiting-user' | 'running' | 'closed' | 'archived'; label: string; tone: string };
/** The state of the request, with the same name as its filter tab. Archived wins over the state. */
export function rowPill(r: RowFacts): RowPill {
  if (r.archived) return { kind: 'archived', label: 'Archived', tone: 'slate' };
  const kind = r.closed ? 'closed' : r.state as Exclude<RowPill['kind'], 'archived'>;
  return { kind, ...stateMeta[kind] };
}

const SOURCES: Record<string, string> = {
  'report-row': 'from the Trace Report', 'run-failed': 'run failed (sent automatically)', run: 'from a run',
  feature: 'from a feature', selection: 'from a selection', layer: 'from a layer', map: 'from the map',
};
/** Where the request came from, when it was not typed by hand. */
export const sourceChip = (source: string): string | undefined => SOURCES[source];

/** The reason beside the pill ("Action approval", "AI is answering", "by Didit"), when it says more than the pill does. */
export function reasonText(r: RowFacts): string | undefined {
  if (r.archived) return undefined;
  const { kind, label } = rowPill(r); const reason = (r.waitingReason || '').trim();
  if (!reason || reason.toLowerCase() === label.toLowerCase()) return undefined;
  return kind === 'closed' ? reason.replace(/^Closed (?=by )/, '') : reason;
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

/** Expanded rows: opening one leaves the others as they are. */
export const toggleExpanded = (expanded: string[], uid: string): string[] => expanded.includes(uid) ? expanded.filter((u) => u !== uid) : [...expanded, uid];

/** "Back to top" shows once the request list has been scrolled more than one list height down. */
export const showBackToTop = (scrollTop: number, viewHeight: number): boolean => viewHeight > 0 && scrollTop > viewHeight;
