import { config } from './config.js';

export type Signal = 'ai-request' | 'ai-reply';

export async function publish(signal: Signal) {
  if (!config.relay.enabled || !config.relay.topic) return { delivered: false, reason: 'Relay disabled; periodic sync remains active' };
  try {
    const response = await fetch(`${config.relay.server.replace(/\/$/, '')}/${encodeURIComponent(config.relay.topic)}`, { method: 'POST', body: signal, headers: { 'Content-Type': 'text/plain' }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Relay returned ${response.status}`);
    return { delivered: true };
  } catch (error) { return { delivered: false, reason: error instanceof Error ? error.message : 'Relay unavailable' }; }
}

export async function subscribe(onSignal: (signal: Signal) => void, abort: AbortSignal) {
  if (!config.relay.enabled || !config.relay.topic) return;
  while (!abort.aborted) {
    try {
      const response = await fetch(`${config.relay.server.replace(/\/$/, '')}/${encodeURIComponent(config.relay.topic)}/sse`, { signal: abort });
      if (!response.body) throw new Error('No relay stream');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader(); let buffer = '';
      while (!abort.aborted) {
        const { value, done } = await reader.read(); if (done) break; buffer += value;
        const chunks = buffer.split('\n\n'); buffer = chunks.pop() || '';
        for (const chunk of chunks) { const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue; const data = JSON.parse(line.slice(6)); if (data.message === 'ai-request' || data.message === 'ai-reply') onSignal(data.message); }
      }
    } catch { if (!abort.aborted) await new Promise((resolve) => setTimeout(resolve, 5000)); }
  }
}
