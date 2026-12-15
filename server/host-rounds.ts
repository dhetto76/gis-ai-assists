/**
 * What the AI host remembers about its rounds: one record per round in the data store (BRD FR-99, NFR-09), today's
 * cost, which waiting requests are worth another (paid) round, and what waits for a person on the GIS machines (FR-37).
 */
import { z } from 'zod';
import { dependencyGate, latestRecord, versionAtLeast } from './actions.js';
import type { Action } from './model.js';
import type { RequestView } from './store.js';
import type { Outcome } from './host-activity.js';

export const RoundRecordSchema = z.object({
  uid: z.string().uuid(), host: z.string(), start: z.string().datetime(), trigger: z.string(),
  /** Request IDs the round was started for. */
  ids: z.array(z.string()).default([]),
  seconds: z.number().nonnegative(), cost: z.number().nonnegative().default(0), turns: z.number().int().nonnegative().default(0),
  outcome: z.enum(['done', 'failed', 'budget', 'timeout', 'skipped-daily-limit']),
  /** Raw output file on the AI host, for debugging. */
  raw: z.string().optional(), version: z.string(),
});
export type RoundRecord = z.infer<typeof RoundRecordSchema>;

/** What this host's rounds cost on the given day (local date). */
export function spentOn(rounds: RoundRecord[], host: string, day = new Date()): number {
  const key = localDay(day);
  return rounds.filter((r) => r.host === host && localDay(new Date(r.start)) === key).reduce((sum, r) => sum + (r.cost || 0), 0);
}
const localDay = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** What the AI would see of a request: a new reply, follow-up or action result changes it. */
export function requestMark(request: Pick<RequestView, 'id' | 'replies' | 'actionRecords'>): string {
  return `${request.id}|${request.replies.at(-1)?.at ?? ''}|${request.actionRecords.at(-1)?.at ?? ''}`;
}

/**
 * Decides which waiting requests get a round. A round costs money, and the host also checks every few minutes, so a
 * request that a round left unanswered, or that kept failing, would otherwise start a new round at every check.
 *
 * - The round finished but the request still waits, unchanged: held. Claude had its turn; repeating it gives the same.
 * - The round stopped at its cost or time limit: held (it would stop at the same limit again).
 * - The round failed (API or network error, crash): tried again at the next checks, up to `retries` times, then held.
 *
 * A held request comes back by itself as soon as anything about it changes (a follow-up, an action result), and a
 * restart of the host forgets every hold.
 */
export class RoundGate {
  private held = new Map<string, { mark: string; why: string }>();
  private failures = new Map<string, { mark: string; count: number }>();
  constructor(private retries = 5) {}

  select<T extends Pick<RequestView, 'id' | 'replies' | 'actionRecords'>>(waiting: T[]) {
    const todo: T[] = []; const held: Array<{ id: string; why: string }> = [];
    for (const request of waiting) {
      const hold = this.held.get(request.id);
      if (hold && hold.mark === requestMark(request)) held.push({ id: request.id, why: hold.why });
      else { if (hold) this.held.delete(request.id); todo.push(request); }
    }
    return { todo, held };
  }

  /** Call after a round with the requests it was started for and the requests still waiting afterwards. */
  after(attempted: Array<{ id: string; mark: string }>, outcome: Outcome, stillWaiting: Array<Pick<RequestView, 'id' | 'replies' | 'actionRecords'>>) {
    const now = new Map(stillWaiting.map((r) => [r.id, requestMark(r)]));
    const result: Array<{ id: string; why: string }> = [];
    for (const { id, mark } of attempted) {
      if (now.get(id) !== mark) { this.failures.delete(id); continue; } // answered, or something new arrived
      let why: string | undefined;
      if (outcome === 'done') why = 'the last round finished without answering it';
      else if (outcome === 'budget') why = 'the last round stopped at its cost limit';
      else if (outcome === 'timeout') why = 'the last round stopped at its time limit';
      else {
        const previous = this.failures.get(id); const count = previous?.mark === mark ? previous.count + 1 : 1;
        this.failures.set(id, { mark, count });
        if (count > this.retries) why = `${this.retries} ${this.retries === 1 ? "retry" : "retries"} after errors failed`;
      }
      if (why) { this.held.set(id, { mark, why }); this.failures.delete(id); result.push({ id, why }); }
    }
    return result;
  }

  /** How many times a request has failed in a row (for the log). */
  failureCount(id: string) { return this.failures.get(id)?.count ?? 0; }
}

/**
 * Proposed actions that wait for a person on a GIS machine (FR-37), e.g.
 * 'AI0010: run fs.read “Read the load log” on GIS-02: approve it there'. Nothing starts there until then.
 * An update to a version older than `current` is superseded: any newer update includes it.
 */
export function waitingOnPeople(view: RequestView[], current: string): string[] {
  const out: string[] = [];
  for (const request of view) {
    // Only the user's turn, and only the latest AI reply: proposals from earlier turns were superseded by it.
    if (request.closed || request.state !== 'waiting-user') continue;
    const latest = request.replies.filter((r) => r.via === 'ai').at(-1);
    for (const action of (latest?.actions ?? []) as Action[]) {
      const last = latestRecord(request.actionRecords, action.aid);
      if (last && !(last.state === 'failed' && last.transient)) continue;
      const gate = dependencyGate(action, request.actionRecords);
      if (gate.status === 'cancel') continue;
      const what = action.type === 'update' ? `update to ${action.version}` : `${action.mode} ${action.tool}`;
      let step = last ? (last.connectionProblem ? 'fix the connection in Settings there, then retry it' : 'retry it there (transient platform error)') : action.type === 'update' ? 'approve the update there' : 'approve it there';
      if (gate.status === 'wait') step = gate.reason.replace(/\.$/, '').replace(/^Waits/, 'waits');
      else if (!versionAtLeast(current, action.requiresVersion)) step = `needs version ${action.requiresVersion}, newer than this host's ${current}`;
      if (action.type === 'update' && !versionAtLeast(action.version, current)) step = `superseded: ${current} is out (any update includes it); reject it there`;
      out.push(`${request.id}: ${what} “${action.scope.split('\n')[0].slice(0, 70)}” on ${action.targetMachine}: ${step}`);
    }
  }
  return out;
}
