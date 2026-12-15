import { describe, expect, it } from 'vitest';
import { findSimilar, tellingWords } from '../src/similar-requests.js';

const request = (id: string, question: string, more: { scopeTag?: string; dataset?: string; followUps?: string[]; aiMessage?: string; createdAt?: string } = {}) => ({
  uid: id, id, question, createdAt: more.createdAt || '2026-12-01T00:00:00.000Z', scopeTag: more.scopeTag, snapshot: { dataset: more.dataset },
  replies: [...(more.followUps || []).map((message) => ({ via: 'person' as const, message })), ...(more.aiMessage ? [{ via: 'ai' as const, message: more.aiMessage }] : [])],
});
const script = 'S:\\GIS\\Scripts\\Working\\UpdateManifolds.py';
const requests = [
  request('AI0001', 'Investigate the failed topology validation'),
  request('AI0002', 'can you tell me what are the main folders of my c drive?'),
  request('AI0003', `can you help me with this script, error when I sync after deleting 2 records: "${script}"`),
  request('AI0004', `Update this script "${script}" but make it read the well name from Well_Heads`),
];
const ids = (question: string, list = requests, more = {}) => findSimilar({ question, ...more }, list).map((m) => m.request.id);

describe('finding an earlier request that asks the same thing', () => {
  it('finds the same question whatever its case, spacing and punctuation', () => {
    expect(findSimilar({ question: '  investigate the FAILED topology validation?? ' }, requests)).toMatchObject([{ request: { id: 'AI0001' }, exact: true, score: 1 }]);
  });
  it('finds the question in other words', () => {
    expect(ids('why did the topology validation fail?')).toEqual(['AI0001']);
    expect(ids('list the main folders on C drive')).toEqual(['AI0002']);
  });
  it('does not match different questions about the same script', () => {
    expect(ids(requests[2].question, requests.filter((r) => r.id !== 'AI0003'))).toEqual([]);
    expect(ids(requests[3].question, requests.filter((r) => r.id !== 'AI0004'))).toEqual([]);
  });
  it('stays quiet for empty, very short and general text', () => {
    for (const text of ['', '  ', '?', 'topology', 'can you help me', 'can you help me with this script']) expect(ids(text)).toEqual([]);
  });
  it("looks at the person's follow-ups, not at the AI's replies", () => {
    const list = [request('AI0005', 'Make a new form', { followUps: ['export attachments from the inspection layer'] }), request('AI0006', 'Something else entirely', { aiMessage: 'export attachments from the inspection layer' })];
    expect(ids('export attachments from the inspection layer', list)).toEqual(['AI0005']);
  });
  it('leaves out a request for another scope or dataset', () => {
    const list = [request('AI0007', 'check valve connectivity errors', { scopeTag: 'SM', dataset: 'Valves' })]; const q = 'check valve connectivity errors';
    expect(ids(q, list)).toEqual(['AI0007']);
    expect(ids(q, list, { scopeTag: 'sm', dataset: 'valves' })).toEqual(['AI0007']);
    expect(ids(q, list, { scopeTag: 'BIV' })).toEqual([]);
    expect(ids(q, list, { dataset: 'Mains' })).toEqual([]);
  });
  it('gives the newest first among equal matches, three at most', () => {
    const list = [1, 2, 3, 4].map((n) => request(`AI000${n}`, 'check valve connectivity errors', { createdAt: `2026-12-0${n}T00:00:00.000Z` }));
    expect(ids('check valve connectivity errors', list)).toEqual(['AI0004', 'AI0003', 'AI0002']);
  });
  it('works in other scripts than Latin, and keeps a path as one word', () => {
    expect(ids('فحص أخطاء شبكة المياه', [request('AI0008', 'فحص أخطاء شبكة المياه؟')])).toEqual(['AI0008']);
    expect([...tellingWords(`"${script}"`)]).toEqual([script.toLowerCase()]);
  });
});
