import type { Health, Request } from './types.js';
import { syncProblem } from './sync-status.js';

export const clock = (iso?: string) => iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
/** "just now", "1 min", "14 min", "1 h 5 min" since iso. */
export function elapsed(iso: string | undefined, now: number) {
  if (!iso) return '';
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  return min < 1 ? 'just now' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}
const started = (iso: string | undefined, now: number) => { const e = elapsed(iso, now); return `Started ${clock(iso)}${e && e !== 'just now' ? ` (${e} ago)` : ''}`; };
const minutes = (iso: string | undefined, now: number) => iso ? (now - Date.parse(iso)) / 60_000 : 0;
const list = (ids: string[]) => ids.length <= 1 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}`;

/**
 * What a request waiting for the AI tells the person: what the AI host is doing right now, for which request, since
 * when, and what that means for this request (BRD FR-13). A failing sync comes first: replies cannot arrive at all.
 */
export function hostLine(host: Health['host'] | undefined, sync: Health['sync'] | undefined, requestId: string, now = Date.now()): { title: string; detail: string } {
  const problem = syncProblem(sync);
  if (problem) return { title: 'Replies cannot arrive: sync is failing', detail: `Since ${clock(problem.since)} this machine cannot sync the shared data: ${problem.cause}. The AI host may already have answered; the answer shows here as soon as sync works again. Close any second copy of the app; a stale Git lock is removed automatically after a couple of minutes.` };
  const ids = host?.ids ?? []; const mine = ids.includes(requestId); const others = ids.filter((id) => id !== requestId);
  switch (host?.state) {
    case 'answering':
      if (mine || !ids.length) return { title: 'AI is answering this now', detail: `${started(host.since, now)}. Replies usually arrive within a minute or two.` };
      return { title: `Queued: the AI host is answering ${list(others)} first`, detail: `${started(host.since, now)}. This request is answered in the next round, right after that one (usually a few minutes).` };
    case 'building': {
      const what = `version ${host.version ?? 'a new version'}`.replace('version a new version', 'a new version');
      const long = minutes(host.since, now) > 20 ? ' This build is taking longer than usual; it is stopped after 60 minutes at most.' : ' Building and testing usually takes 10–20 minutes (stopped after 60).';
      if (mine) return { title: `Building ${what} for this request`, detail: `${started(host.since, now)}.${long} The reply here says when it is ready to install.` };
      return { title: `Queued behind a build: the AI host is building ${what}${others.length ? ` for ${list(others)}` : ''}`, detail: `${started(host.since, now)}.${long} While it builds, the AI host answers nothing else; this request is answered right after the build.` };
    }
    case 'idle': return { title: 'Sent to the AI host', detail: `The AI host is online (last signal ${clock(host.since)}) and starts on this within seconds.` };
    case 'offline': return { title: 'AI host seems to be offline', detail: `No signal from it since ${clock(host.since)}. This waits safely until it is started again (start-host.bat on the AI host PC).` };
    default: return { title: 'Waiting for AI host', detail: 'Queued safely. The AI host picks it up on its next check (every few minutes).' };
  }
}

/** Why a request is back with the person when the build it was promised never reported a result. */
export const BUILD_STALLED = 'Build did not finish: send a follow-up';

/**
 * A request the AI host is working on right now shows as Running, not as waiting. This comes from the host's signal and
 * is never stored: when the host finishes, fails or goes offline, the request is back in its recorded state. A request
 * already answered in this round, or with an action to approve, keeps waiting for the person. Without that signal, a
 * promised version that is overdue (preparingUntil) goes back to the person, also when no new data arrives.
 */
export function withHostWork<T extends Pick<Request, 'id' | 'state' | 'waitingReason' | 'preparingUntil' | 'buildStalled'>>(stored: T, host: Health['host'] | undefined, now = Date.now()): T & { aiWorking?: boolean } {
  const overdue = !!stored.preparingUntil && now >= Date.parse(stored.preparingUntil);
  const request: T = overdue ? { ...stored, state: 'waiting-user', waitingReason: BUILD_STALLED, preparingUntil: undefined, buildStalled: true } : stored;
  if (!host?.ids?.includes(request.id)) return request;
  if (host.state === 'answering' && request.state === 'waiting-ai') return { ...request, state: 'running', waitingReason: 'AI is answering', aiWorking: true };
  // While a new version is built, the latest reply only says that it is coming: nothing for the person to do yet.
  const nothingToApprove = !!request.preparingUntil || !!request.buildStalled || request.state === 'waiting-user' && request.waitingReason === 'Reply to review';
  if (host.state === 'building' && (request.state === 'waiting-ai' || nothingToApprove)) return { ...request, state: 'running', waitingReason: `AI is building ${host.version ? `version ${host.version}` : 'a new version'}`, aiWorking: true };
  return request;
}

/** The AI host line in the sidebar: what it is doing, for whom, and for how long. */
export function hostBrief(host: Health['host'] | undefined, relay: string, now = Date.now()) {
  if (relay !== 'connected') return 'Periodic sync fallback (relay off)';
  const ids = host?.ids?.length ? ` ${list(host.ids)}` : ''; const e = elapsed(host?.since, now); const time = e && e !== 'just now' ? ` · ${e}` : '';
  switch (host?.state ?? 'unknown') {
    case 'answering': return `Answering${ids}${time}`;
    case 'building': return `Building ${host?.version ?? 'a new version'}${ids ? ` for${ids}` : ''}${time}`;
    case 'idle': return 'Online, ready';
    case 'offline': return `Offline since ${clock(host?.since)}`;
    default: return 'Waiting for its first signal';
  }
}
