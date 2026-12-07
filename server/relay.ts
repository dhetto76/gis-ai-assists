import { config } from './config.js';

/**
 * Signals carry no data, only what happened: a request is waiting (ai-request), replies were pushed (ai-reply), or
 * what the AI host is doing now (host-idle is also its heartbeat, sent after every round).
 */
export const HOST_STATES = ['host-idle', 'host-answering', 'host-building'] as const;
export type HostSignal = typeof HOST_STATES[number];
export type Signal = 'ai-request' | 'ai-reply' | HostSignal;
const SIGNALS: readonly string[] = ['ai-request', 'ai-reply', ...HOST_STATES];

export async function publish(signal: Signal) {
  if (!config.relay.enabled || !config.relay.topic) return { delivered: false, reason: 'Relay disabled; periodic sync remains active' };
  try {
    const response = await fetch(`${config.relay.server.replace(/\/$/, '')}/${encodeURIComponent(config.relay.topic)}`, { method: 'POST', body: signal, headers: { 'Content-Type': 'text/plain' }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Relay returned ${response.status}`);
    return { delivered: true };
  } catch (error) { return { delivered: false, reason: error instanceof Error ? error.message : 'Relay unavailable' }; }
}

/** Parses one server-sent event from the relay. Returns undefined for keep-alives and unknown messages. */
export function parseSignal(chunk: string): { signal: Signal; at: string } | undefined {
  const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) return;
  try {
    const data = JSON.parse(line.slice(6)) as { message?: string; time?: number };
    if (!data.message || !SIGNALS.includes(data.message)) return;
    return { signal: data.message as Signal, at: new Date((data.time ?? Date.now() / 1000) * 1000).toISOString() };
  } catch { return; }
}

/**
 * Listens to the relay until aborted, reconnecting after errors. `since` (e.g. '30m') first replays the relay's recent
 * signals, so a page that starts up learns what the AI host is doing without waiting for its next signal.
 */
export async function subscribe(onSignal: (signal: Signal, at: string) => void, abort: AbortSignal, opts: { since?: string } = {}) {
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
        for (const chunk of chunks) { const parsed = parseSignal(chunk); if (parsed) onSignal(parsed.signal, parsed.at); }
      }
    } catch { if (!abort.aborted) await new Promise((resolve) => setTimeout(resolve, 5000)); }
  }
}
