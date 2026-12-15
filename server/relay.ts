import { config } from './config.js';

/**
 * Signals carry no data, only what happened: a request is waiting (ai-request), replies were pushed (ai-reply), or
 * what the AI host is doing now (host-idle is also its heartbeat, sent after every round).
 */
export const HOST_STATES = ['host-idle', 'host-answering', 'host-building'] as const;
export type HostSignal = typeof HOST_STATES[number];
export type Signal = 'ai-request' | 'ai-reply' | HostSignal;
const SIGNALS: readonly string[] = ['ai-request', 'ai-reply', ...HOST_STATES];

/**
 * What a host signal is about (BRD FR-13): the request ids and, for a build, the version. Never request text: the
 * relay topic is not private. Sent as "host-building|AI0008|0.4.17" or "host-answering|AI0007,AI0008".
 */
export type SignalDetail = { ids?: string[]; version?: string };
const REQUEST_ID = /^AI\d{1,6}$/; const VERSION = /^\d+\.\d+\.\d+$/;
export function signalMessage(signal: Signal, detail?: SignalDetail) {
  const ids = (detail?.ids ?? []).filter((id) => REQUEST_ID.test(id)); const version = detail?.version && VERSION.test(detail.version) ? detail.version : '';
  return ids.length || version ? [signal, ids.join(','), version].join('|').replace(/\|+$/, '') : signal;
}

/** How long the apps wait for an idle host's next signal before they show it as offline. */
export const idleLimit = (syncInterval: number) => Math.max(3 * syncInterval, 10 * 60_000);
/**
 * Is an idle heartbeat needed at this check? Only when the next check would come too late. The free ntfy.sh relay takes
 * 250 messages a day per address, and one at every 3-minute check (480 a day) used that up, so replies were refused (429).
 */
export const heartbeatDue = (lastSent: number, now: number, syncInterval: number) => now + syncInterval - lastSent >= idleLimit(syncInterval) - 30_000;

async function post(body: string) {
  const response = await fetch(`${config.relay.server.replace(/\/$/, '')}/${encodeURIComponent(config.relay.topic)}`, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Relay returned ${response.status}`);
}

/** Sends a signal. With detail, the plain signal goes first, for apps from before 0.4.15 that only know plain signals. */
export async function publish(signal: Signal, detail?: SignalDetail) {
  if (!config.relay.enabled || !config.relay.topic) return { delivered: false, reason: 'Relay disabled; periodic sync remains active' };
  try {
    const message = signalMessage(signal, detail);
    if (message !== signal) await post(signal);
    await post(message);
    return { delivered: true };
  } catch (error) { return { delivered: false, reason: error instanceof Error ? error.message : 'Relay unavailable' }; }
}

/** Parses one server-sent event from the relay. Returns undefined for keep-alives and unknown messages. */
export function parseSignal(chunk: string): { signal: Signal; at: string; detail?: SignalDetail } | undefined {
  const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) return;
  try {
    const data = JSON.parse(line.slice(6)) as { message?: string; time?: number };
    const [signal, ids, version] = (data.message ?? '').split('|');
    if (!signal || !SIGNALS.includes(signal)) return;
    const at = new Date((data.time ?? Date.now() / 1000) * 1000).toISOString();
    const detail: SignalDetail = {
      ...(ids ? { ids: ids.split(',').filter((id) => REQUEST_ID.test(id)) } : {}),
      ...(version && VERSION.test(version) ? { version } : {}),
    };
    return { signal: signal as Signal, at, ...(detail.ids?.length || detail.version ? { detail } : {}) };
  } catch { return; }
}

/**
 * Listens to the relay until aborted, reconnecting after errors. `since` (e.g. '30m') first replays the relay's recent
 * signals, so a page that starts up learns what the AI host is doing without waiting for its next signal.
 */
export async function subscribe(onSignal: (signal: Signal, at: string, detail?: SignalDetail) => void, abort: AbortSignal, opts: { since?: string } = {}) {
  if (!config.relay.enabled || !config.relay.topic) return;
  let since = opts.since;
  while (!abort.aborted) {
    try {
      const response = await fetch(`${config.relay.server.replace(/\/$/, '')}/${encodeURIComponent(config.relay.topic)}/sse${since ? `?since=${encodeURIComponent(since)}` : ''}`, { signal: abort });
      if (!response.body) throw new Error('No relay stream');
      since = undefined; // replay once; after a reconnect only new signals matter
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader(); let buffer = '';
      while (!abort.aborted) {
        const { value, done } = await reader.read(); if (done) break; buffer += value.replace(/\r/g, '');
        const chunks = buffer.split('\n\n'); buffer = chunks.pop() || '';
        for (const chunk of chunks) { const parsed = parseSignal(chunk); if (parsed) onSignal(parsed.signal, parsed.at, parsed.detail); }
      }
    } catch { if (!abort.aborted) await new Promise((resolve) => setTimeout(resolve, 5000)); }
  }
}
