import { describe, expect, it } from 'vitest';
import { categorize, requestCategory, RequestSchema, subCategoryFor } from './model.js';
import { findPack, packForRequest, packs } from './packs.js';
import { scrubSecrets } from './security.js';
import { GIS_SUB_CATEGORIES } from '../src/sub-categories.js';
import { randomUUID } from 'node:crypto';

/** What POST /api/requests stores: the categorized source and snapshot, parsed like the server does. */
const created = (body: { category?: unknown; source?: string; snapshot?: Record<string, unknown>; subCategory?: unknown }) => {
  const chosen = categorize(body.category, body.source, body.snapshot ?? {});
  return RequestSchema.parse({ id: 'AI0001', uid: randomUUID(), pack: 'data-qc', source: chosen.source, question: 'Why does this fail?', snapshot: chosen.snapshot, subCategory: subCategoryFor(chosen.snapshot.category, body.subCategory),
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

describe('sub category', () => {
  it('has the seven options in order, and a GIS request stores the chosen one', () => {
    expect(GIS_SUB_CATEGORIES).toEqual(['GIS Development', 'GIS Database & Data Management', 'GIS Automation & Integration', 'GIS Enterprise & Infrastructure', 'GIS Spatial Analysis', 'GIS Visualization & Web Applications', 'GIS AI & Innovation']);
    for (const subCategory of GIS_SUB_CATEGORIES) expect(created({ category: 'gis', subCategory }).subCategory).toBe(subCategory);
  });
  it('refuses an unknown one on a GIS request; none at all is fine (older clients)', () => {
    for (const bad of ['Cooking', '', 5]) expect(() => subCategoryFor('gis', bad)).toThrow();
    expect(created({ category: 'gis' }).subCategory).toBeUndefined();
  });
  it('a general request stores none, even if one is sent', () => {
    expect(created({ category: 'general', subCategory: 'GIS Development' }).subCategory).toBeUndefined();
    expect(created({ category: 'general', subCategory: 'Cooking' }).subCategory).toBeUndefined();
  });
  it('a stored request with an option that is no longer in the list still loads', () => {
    expect(RequestSchema.parse({ ...created({ category: 'gis' }), subCategory: 'GIS Something Old' }).subCategory).toBe('GIS Something Old');
  });
});

describe('the pack of a new request', () => {
  it('is data-qc when none is named, the named one when it exists, and refused when it does not', () => {
    expect(packForRequest(undefined)?.id).toBe('data-qc'); expect(packForRequest(null)?.id).toBe('data-qc');
    for (const p of packs) expect(packForRequest(p.id)).toBe(p);
    expect(packForRequest('nonsense')).toBeUndefined(); expect(packForRequest('')).toBeUndefined();
  });
  it('without a named pack, secrets are scrubbed from the snapshot and from follow-ups', () => {
    const pack = packForRequest(undefined)!;
    expect(pack.denyFields).toEqual(expect.arrayContaining(['password', 'secret', 'token', 'connectionString', 'ssn']));
    expect(scrubSecrets({ attributes: [{ OBJECTID: 1, Password: 'a', secret: 'b', token: 'c', connectionString: 'd', SSN: 'e' }] }, pack.denyFields)).toEqual({ attributes: [{ OBJECTID: 1 }] });
    // A follow-up looks the pack up again from the id stored on the request.
    expect(scrubSecrets('log in with password=hunter2', findPack(pack.id)!.denyFields)).toBe('log in with [REDACTED]');
  });
});
