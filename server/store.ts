import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { checkRunEvidence } from './evidence.js';
import { RoundRecordSchema, type RoundRecord } from './host-rounds.js';
import { ActionRecordSchema, ReleaseSchema, ReplySchema, RequestSchema, RequestStatusSchema, RunRecordSchema, type ActionRecord, type Release, type Reply, type Request, type RequestStatus, type RunRecord } from './model.js';
import { BUILD_STALLED } from '../src/host-status.js';

type Collection = 'requests' | 'replies' | 'actions' | 'rounds' | 'runs' | 'releases' | 'status';

export class FileStore {
  constructor(public root = config.dataDir) {}
  async init() { await Promise.all(['requests', 'replies', 'actions', 'rounds', 'runs', 'releases', 'status', 'screenshots', 'attachments'].map((p) => mkdir(path.join(this.root, p), { recursive: true }))); }
  private async listRaw(collection: Collection) {
    await this.init(); const dir = path.join(this.root, collection);
    const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
    return Promise.all(names.map(async (name) => JSON.parse(await readFile(path.join(dir, name), 'utf8'))));
  }
  async requests(): Promise<Request[]> { return (await this.listRaw('requests')).map((v) => RequestSchema.parse(v)); }
  async replies(): Promise<Reply[]> { return (await this.listRaw('replies')).map((v) => ReplySchema.parse(v)); }
  async actionRecords(): Promise<ActionRecord[]> { return (await this.listRaw('actions')).map((v) => ActionRecordSchema.parse(v)); }
  async runs(): Promise<RunRecord[]> { return (await this.listRaw('runs')).map((v) => RunRecordSchema.parse(v)); }
  async statuses(): Promise<RequestStatus[]> { return (await this.listRaw('status')).map((v) => RequestStatusSchema.parse(v)); }
  async releases(): Promise<Release[]> { return (await this.listRaw('releases')).map((v) => ReleaseSchema.parse(v)); }
  /** The AI host's round records (cost, duration, outcome). A record that does not parse is skipped, not fatal. */
  async rounds(): Promise<RoundRecord[]> { return (await this.listRaw('rounds')).flatMap((v) => { const r = RoundRecordSchema.safeParse(v); return r.success ? [r.data] : []; }); }
  async append(collection: Collection, record: Record<string, unknown>) {
    await this.init(); const stamp = new Date().toISOString().replace(/[:.]/g, '-'); const uid = String(record.uid || randomUUID());
    const target = path.join(this.root, collection, `${stamp}--${config.machine}--${uid}.json`);
    await writeFile(target, JSON.stringify(record, null, 2), { encoding: 'utf8', flag: 'wx' }); return target;
  }
  async nextId(prefix: 'AI' | 'SS') {
    const names = await readdir(path.join(this.root, prefix === 'AI' ? 'requests' : 'screenshots')).catch(() => []);
    const max = names.map((n) => new RegExp(`${prefix}(\\d+)`).exec(n)?.[1]).filter(Boolean).reduce((m, n) => Math.max(m, Number(n)), 0);
    const requests = prefix === 'AI' ? await this.requests().catch(() => []) : [];
    const recordMax = requests.reduce((m, r) => Math.max(m, Number(r.id.slice(2))), 0);
    return `${prefix}${String(Math.max(max, recordMax) + 1).padStart(4, '0')}`;
  }
  async view() {
    const [requests, replies, records, runs, statuses] = await Promise.all([this.requests(), this.replies(), this.actionRecords(), this.runs(), this.statuses()]);
    return requests.map((request) => {
      const requestReplies = replies.filter((r) => r.to === request.uid).sort((a, b) => a.at.localeCompare(b.at));
      const actionRecords = records.filter((r) => r.requestUid === request.uid).sort((a, b) => a.at.localeCompare(b.at));
      const evidence = actionRecords.filter((r) => r.state === 'done' && r.runTag).map((r) => checkRunEvidence(request, r, runs));
      const lifecycle = lifecycleOf(statuses.filter((s) => s.requestUid === request.uid));
      const latestState = deriveState(request, requestReplies, actionRecords, lifecycle);
      return { ...request, ...latestState, ...lifecycle, replies: requestReplies, actionRecords, evidence };
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
export type RequestView = Awaited<ReturnType<FileStore['view']>>[number];

export type Lifecycle = { closed: boolean; archived: boolean; closedBy?: string; closedAt?: string; closeNote?: string; archivedAt?: string };
/** Whether a request is closed and/or archived, from its status changes (the latest of each pair wins; archived implies closed). */
export function lifecycleOf(changes: RequestStatus[]): Lifecycle {
  const sorted = [...changes].sort((a, b) => a.at.localeCompare(b.at));
  const close = sorted.filter((c) => c.change === 'closed' || c.change === 'reopened').at(-1);
  const archive = sorted.filter((c) => c.change === 'archived' || c.change === 'restored').at(-1);
  const archived = archive?.change === 'archived'; const closed = close?.change === 'closed' || archived;
  const by = close?.change === 'closed' ? close : archived ? archive : undefined;
  return { closed, archived, closedBy: by?.by, closedAt: by?.at, closeNote: close?.change === 'closed' && close.note ? close.note : undefined, archivedAt: archived ? archive?.at : undefined };
}

/** What a person can do to a request's status, and the change each one records. */
export const STATUS_CHANGES = { close: 'closed', reopen: 'reopened', archive: 'archived', restore: 'restored' } as const;
export type StatusVerb = keyof typeof STATUS_CHANGES;
/** Why a request cannot take this status change now; undefined when it can. */
export function statusRefusal(verb: StatusVerb, r: Pick<Lifecycle, 'closed' | 'archived'>): string | undefined {
  if (verb === 'close') return r.closed ? 'This request is already closed.' : undefined;
  if (verb === 'reopen') return !r.closed ? 'This request is open.' : r.archived ? 'Restore it from the archive first.' : undefined;
  if (verb === 'archive') return r.archived ? 'This request is already archived.' : undefined;
  return r.archived ? undefined : 'This request is not archived.';
}

/** How long "a new version is being built" is believed without a newer reply. An interrupted build never replies. */
export const BUILD_REPLY_LIMIT = 90 * 60_000;
/** `preparingUntil`: a version is being built and nothing is asked of the person; the page itself shows it as stalled after that time (withHostWork). */
export type DerivedState = { state: string; waitingReason: string; preparingUntil?: string; buildStalled?: boolean };
export function deriveState(request: Request, replies: Reply[], records: ActionRecord[], lifecycle?: Lifecycle, now = Date.now()): DerivedState {
  if (request.state === 'closed' || lifecycle?.closed) return { state: 'closed', waitingReason: lifecycle?.archived ? 'Archived' : lifecycle?.closedBy ? `Closed by ${lifecycle.closedBy}` : 'Closed by user' };
  const lastRecord = records.at(-1); const lastReply = replies.at(-1);
  if (lastRecord?.state === 'running' || lastRecord?.state === 'approved') return { state: 'running', waitingReason: 'Action running on GIS machine' };
  if (lastRecord && ['done', 'failed', 'rejected', 'cancelled'].includes(lastRecord.state) && (!lastReply || lastReply.at < lastRecord.at)) {
    const reason = lastRecord.state === 'rejected' ? 'Rejection to review' : lastRecord.state === 'cancelled' ? 'Dependent action cancelled' : lastRecord.connectionProblem ? 'Connection to fix in Settings' : lastRecord.transient ? 'Transient platform error — retry offered' : 'Run result to read';
    return { state: lastRecord.transient ? 'waiting-user' : 'waiting-ai', waitingReason: reason };
  }
  if (lastReply?.via === 'person') return { state: 'waiting-ai', waitingReason: 'Follow-up to answer' };
  if (lastReply?.codeUpdated === 'In progress' && !lastReply.actions.length) {
    const until = Date.parse(lastReply.at) + BUILD_REPLY_LIMIT;
    return now < until ? { state: 'running', waitingReason: 'New version being prepared', preparingUntil: new Date(until).toISOString() } : { state: 'waiting-user', waitingReason: BUILD_STALLED, buildStalled: true };
  }
  if (lastReply) return { state: 'waiting-user', waitingReason: lastReply.actions.length ? 'Action approval' : 'Reply to review' };
  return { state: 'waiting-ai', waitingReason: 'New request' };
}

export const store = new FileStore();
