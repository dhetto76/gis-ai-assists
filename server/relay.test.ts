import { describe, expect, it } from 'vitest';
import { heartbeatDue, idleLimit, parseSignal } from './relay.js';

describe('relay signals', () => {
  it('sends few heartbeats, yet never lets an idle host look offline', () => {
    for (const min of [1, 2, 3, 4, 5]) {
      const every = min * 60_000; let last = 0, sent = 0;
      for (let now = every; now <= 24 * 60 * 60_000; now += every) if (heartbeatDue(last, now, every)) { expect(now - last).toBeLessThan(idleLimit(every)); last = now; sent++; }
      expect(sent).toBeLessThanOrEqual(180); // the free relay takes 250 messages a day
    }
  });
  it('reads request, reply and host status signals with their relay time', () => {
    expect(parseSignal('id: a\nevent: message\ndata: {"id":"a","time":1765099200,"event":"message","topic":"t","message":"host-building"}')).toEqual({ signal: 'host-building', at: new Date(1765099200 * 1000).toISOString() });
    expect(parseSignal('data: {"message":"ai-reply","time":1765099200}')?.signal).toBe('ai-reply');
    expect(parseSignal('data: {"message":"ai-request","time":1765099200}')?.signal).toBe('ai-request');
  });
  it('ignores keep-alives, unknown messages and broken data', () => {
    expect(parseSignal('event: keepalive\ndata: {"event":"keepalive","time":1765099200}')).toBeUndefined();
    expect(parseSignal('data: {"message":"connection-test","time":1765099200}')).toBeUndefined();
    expect(parseSignal('data: {not json')).toBeUndefined();
    expect(parseSignal('event: open')).toBeUndefined();
  });
});
