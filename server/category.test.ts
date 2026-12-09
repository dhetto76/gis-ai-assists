import { describe, expect, it } from 'vitest';
import { categorize, requestCategory, RequestSchema } from './model.js';
import { randomUUID } from 'node:crypto';

/** What POST /api/requests stores: the categorized source and snapshot, parsed like the server does. */
const created = (body: { category?: unknown; source?: string; snapshot?: Record<string, unknown> }) => {
  const chosen = categorize(body.category, body.source, body.snapshot ?? {});
  return RequestSchema.parse({ id: 'AI0001', uid: randomUUID(), pack: 'data-qc', source: chosen.source, question: 'Why does this fail?', snapshot: chosen.snapshot,
    state: 'waiting-ai', waitingReason: 'New request', createdBy: 'tester', createdAt: '2026-12-09T10:00:00.000Z', machine: 'GIS-02', toolVersion: '0.4.10' });
};
const typed = { dataset: 'Utilities.WaterMains', workspace: 'C:/data/w.gdb', version: 'sde.DEFAULT', objectIds: [], globalIds: [], attributes: [], geometry: {} };

describe('request category', () => {
  it('a general request is a blank request with no GIS fields, even if they were typed first', () => {
    const r = created({ category: 'general', source: 'feature', snapshot: typed });
    expect(r.source).toBe('manual');
    expect(r.snapshot.category).toBe('general');
    expect(r.snapshot).not.toHaveProperty('dataset'); expect(r.snapshot).not.toHaveProperty('workspace'); expect(r.snapshot).not.toHaveProperty('version');
    expect(requestCategory(r)).toBe('general');
  });

  it('a GIS request keeps its source and GIS fields', () => {
    const r = created({ category: 'gis', source: 'layer', snapshot: typed });
    expect(r).toMatchObject({ source: 'layer', snapshot: { category: 'gis', dataset: 'Utilities.WaterMains', workspace: 'C:/data/w.gdb', version: 'sde.DEFAULT' } });
    expect(requestCategory(r)).toBe('gis');
  });

  it('refuses an unknown category', () => {
    expect(() => categorize('maps', 'manual', {})).toThrow();
  });

  it('a client that sends no category keeps everything and gets a category worked out', () => {
    expect(created({ source: 'manual', snapshot: { workspace: 'C:/data/w.gdb' } }).snapshot).toMatchObject({ category: 'gis', workspace: 'C:/data/w.gdb' });
    expect(created({ source: 'run', snapshot: {} })).toMatchObject({ source: 'run', snapshot: { category: 'gis' } });
    expect(created({ source: 'manual', snapshot: {} }).snapshot.category).toBe('general');
  });

  it('old requests without a category: GIS when they name GIS fields or a GIS source, otherwise general', () => {
    expect(requestCategory({ source: 'manual', snapshot: { dataset: 'Parcels' } })).toBe('gis');
    expect(requestCategory({ source: 'manual', snapshot: { version: '  ' } })).toBe('general');
    expect(requestCategory({ source: 'feature', snapshot: {} })).toBe('gis');
    expect(requestCategory({ source: 'manual', snapshot: {} })).toBe('general');
    expect(requestCategory({ snapshot: { category: 'nonsense' } })).toBe('general');
  });
});
