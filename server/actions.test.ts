import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { assertScopeLoaded, dependencyGate, dependentsToCancel, EmptyScopeError, isEnterpriseWrite, isTransientError, resolveAutoTarget, startBlocker, validateAction, validateTarget, versionAtLeast } from './actions.js';
import type { Action, ActionRecord } from './model.js';

const req = randomUUID();
const rec = (aid: string, state: ActionRecord['state'], extra: Partial<ActionRecord> = {}): ActionRecord => ({ uid: randomUUID(), requestUid: req, actionAid: aid, state, note: '', by: 'Analyst', at: new Date(Date.now() + Math.random()).toISOString(), machine: 'GIS-01', toolVersion: '0.2.0', ...extra });
const run = (aid: string, extra: Partial<Action> = {}): Action => ({ aid, type: 'run', tool: 'qc.recheck', parameters: { dataset: 'mains' }, scope: 'mains', targetMachine: 'GIS-01', requiresVersion: '0.1.0', mode: 'read', ...extra } as Action);

describe('action safety', () => {
  it('compares semantic versions', () => { expect(versionAtLeast('1.2.0', '1.1.9')).toBe(true); expect(versionAtLeast('1.0.0', '1.0.1')).toBe(false); });
  it('rejects tools outside the catalogue', () => { expect(() => validateAction({ aid: 'A1', type: 'run', tool: 'shell.exec', parameters: {}, scope: 'test', targetMachine: 'GIS-01', requiresVersion: '0.1.0', mode: 'read' }, 'GIS-01')).toThrow(/catalogue/); });
  it('rejects production writes', () => { expect(() => validateAction({ aid: 'A2', type: 'run', tool: 'qc.repair', parameters: { dataset: 'mains', repairId: 'R1', version: 'SDE.DEFAULT' }, scope: 'SDE.DEFAULT', targetMachine: 'GIS-01', requiresVersion: '0.1.0', mode: 'write' }, 'GIS-01')).toThrow(/blocked/); });
  it('marks only GIS writes off a file geodatabase as enterprise edits', () => {
    const repair = run('A3', { tool: 'qc.repair', mode: 'write' } as Partial<Action>);
    expect(isEnterpriseWrite(repair, 'C:/conn/gis.sde')).toBe(true);
    expect(isEnterpriseWrite(repair, 'D:/data/work.gdb')).toBe(false);
    expect(isEnterpriseWrite(run('A4'), 'C:/conn/gis.sde')).toBe(false); // a read
    expect(isEnterpriseWrite(run('A5', { tool: 'fs.write', mode: 'write' } as Partial<Action>), '-')).toBe(false);
    expect(isEnterpriseWrite(run('A6', { tool: 'py.run', mode: 'write' } as Partial<Action>), '-')).toBe(false);
  });
});

describe('explicit workspace', () => {
  it('requires a workspace and version for every run', () => { expect(() => validateTarget(run('A1'), {})).toThrow(); expect(() => validateTarget(run('A1'), { workspace: 'QC.sde', version: '' })).toThrow(); });
  it('blocks writes on a default version even if the proposal scope looked safe', () => {
    const repair = run('A2', { tool: 'qc.repair', mode: 'write', parameters: { dataset: 'mains', repairId: 'R1' } } as Partial<Action>);
    expect(() => validateTarget(repair, { workspace: 'QC.sde', version: 'sde.DEFAULT' })).toThrow(/blocked/);
  });
  it('refuses a chosen version that differs from the version the action names', () => {
    const repair = run('A2', { tool: 'qc.repair', mode: 'write', parameters: { dataset: 'mains', repairId: 'R1', version: 'DIDIT.QC' } } as Partial<Action>);
    expect(() => validateTarget(repair, { workspace: 'QC.sde', version: 'OTHER.QC' })).toThrow(/DIDIT.QC/);
  });
  it('auto approval uses this request\'s last manual version on this machine first', () => {
    const records = [rec('A0', 'approved', { approval: 'manual', workspace: 'W', version: 'USER.LATEST', requestUid: randomUUID() }), rec('A1', 'approved', { approval: 'manual', workspace: 'W', version: 'REQ.V' })];
    records[0].at = '2030-01-01T00:00:00.000Z';
    expect(resolveAutoTarget(records, req, 'GIS-01', 'Analyst')).toMatchObject({ target: { version: 'REQ.V' }, source: 'request-history' });
  });
  it('falls back to the user\'s last manual approval, ignoring auto ones', () => {
    const records = [rec('X', 'approved', { approval: 'manual', workspace: 'W', version: 'USER.V', requestUid: randomUUID() }), rec('Y', 'approved', { approval: 'auto', workspace: 'W', version: 'AUTO.V', requestUid: randomUUID() })];
    expect(resolveAutoTarget(records, req, 'GIS-01', 'Analyst')).toMatchObject({ target: { version: 'USER.V' }, source: 'user-history' });
  });
  it('skips file and Python approvals, which record no workspace', () => {
    const records = [
      rec('A1', 'approved', { approval: 'manual', workspace: 'C:/conn/gis.sde', version: 'REQ.V', tool: 'gis.query', at: '2030-01-01T00:00:00.000Z' }),
      rec('A2', 'approved', { approval: 'manual', workspace: '-', version: '-', tool: 'fs.write', at: '2030-01-02T00:00:00.000Z' }),
    ];
    expect(resolveAutoTarget(records, req, 'GIS-01', 'Analyst')).toMatchObject({ target: { workspace: 'C:/conn/gis.sde', version: 'REQ.V' }, source: 'request-history' });
    const onlyFiles = [records[1], rec('A3', 'approved', { approval: 'manual', workspace: '-', version: '-', tool: 'py.run' }), rec('A4', 'approved', { approval: 'manual', workspace: '-', version: '-' })];
    expect(resolveAutoTarget(onlyFiles, req, 'GIS-01', 'Analyst', { workspace: 'D:/GIS/Water.gdb' })).toMatchObject({ target: { workspace: 'D:/GIS/Water.gdb' }, source: 'request-snapshot' });
    const waiting = resolveAutoTarget(onlyFiles, req, 'GIS-01', 'Analyst');
    expect(waiting.target).toBeUndefined();
    expect(waiting).toMatchObject({ reason: expect.stringMatching(/waiting for a person/) });
  });
  it('waits for a person when nothing was approved by hand', () => { expect(resolveAutoTarget([], req).target).toBeUndefined(); });
  describe('an action that names its workspace', () => {
    const userHistory = rec('X', 'approved', { approval: 'manual', workspace: 'C:\\Work\\y.gdb', version: 'file-gdb', tool: 'gis.query', requestUid: randomUUID() });
    it('waits instead of using user history on another workspace', () => {
      const resolved = resolveAutoTarget([userHistory], req, 'GIS-01', 'Analyst', { workspace: 'C:\\Work\\y.gdb' }, { workspace: 'S:\\GIS\\Data\\x.sde' });
      expect(resolved.target).toBeUndefined();
      expect(resolved).toMatchObject({ reason: expect.stringMatching(/x\.sde.*waiting for a person/) });
    });
    it('auto-targets it once this user approved it by hand on this machine', () => {
      const onX = rec('Z', 'approved', { approval: 'manual', workspace: 'S:/GIS/Data/x.sde', version: 'DIDIT.QC', tool: 'gis.query', requestUid: randomUUID(), at: '2020-01-01T00:00:00.000Z' });
      expect(resolveAutoTarget([onX, userHistory], req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\GIS\\Data\\x.sde' })).toMatchObject({ target: { workspace: 'S:/GIS/Data/x.sde', version: 'DIDIT.QC' }, source: 'user-history' });
    });
    describe('and its version', () => {
      const a = rec('A', 'approved', { approval: 'manual', workspace: 'S:\\x.sde', version: 'OLD.V', tool: 'gis.query', at: '2020-01-01T00:00:00.000Z' });
      const b = rec('B', 'approved', { approval: 'manual', workspace: 'S:\\x.sde', version: 'Default', tool: 'gis.query', at: '2021-01-01T00:00:00.000Z' });
      it('uses the named version if it was approved there by hand before (any case)', () => {
        expect(resolveAutoTarget([a, b], req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\x.sde', version: 'old.v' })).toMatchObject({ target: { workspace: 'S:\\x.sde', version: 'OLD.V' }, source: 'request-history' });
      });
      it('waits instead of swapping in the last version approved there', () => {
        const resolved = resolveAutoTarget([a, b], req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\x.sde', version: 'dbo.DEFAULT' });
        expect(resolved.target).toBeUndefined();
        expect(resolved).toMatchObject({ reason: expect.stringMatching(/version dbo\.DEFAULT on S:\\x\.sde.*waiting for a person/) });
      });
      it('uses the default connection only when its version is the one named', () => {
        const fallback = { workspace: 'S:/x.sde', version: 'dbo.DEFAULT' };
        expect(resolveAutoTarget([a, b], req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\x.sde', version: 'DBO.default' }, fallback)).toMatchObject({ target: fallback, source: 'default-connection' });
        expect(resolveAutoTarget([a, b], req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\x.sde', version: 'NEVER.V' }, fallback).target).toBeUndefined();
      });
      it('without a named version, uses the last version approved there, as before', () => {
        expect(resolveAutoTarget([a, b], req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\x.sde' })).toMatchObject({ target: { version: 'Default' }, source: 'request-history' });
        expect(resolveAutoTarget([a, b], req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\x.sde', version: '  ' })).toMatchObject({ target: { version: 'Default' } });
      });
    });
    it('ignores approvals of it by another user, on another machine, or by auto-approval', () => {
      const others = [
        rec('A', 'approved', { approval: 'manual', workspace: 'S:\\x.sde', version: 'V', by: 'Someone' }),
        rec('B', 'approved', { approval: 'manual', workspace: 'S:\\x.sde', version: 'V', machine: 'GIS-02' }),
        rec('C', 'approved', { approval: 'auto', workspace: 'S:\\x.sde', version: 'V' }),
      ];
      expect(resolveAutoTarget(others, req, 'GIS-01', 'Analyst', undefined, { workspace: 'S:\\x.sde' }).target).toBeUndefined();
    });
    it('leaves actions without the field as before', () => {
      expect(resolveAutoTarget([userHistory], req, 'GIS-01', 'Analyst', undefined, {})).toMatchObject({ target: { workspace: 'C:\\Work\\y.gdb' }, source: 'user-history' });
    });
    it('blocks a write that names a default/production workspace or version', () => {
      const base = { aid: 'A9', type: 'run', tool: 'qc.repair', parameters: { dataset: 'mains', repairId: 'R1' }, scope: 'mains', targetMachine: 'GIS-01', requiresVersion: '0.1.0', mode: 'write' };
      expect(() => validateAction({ ...base, workspace: 'S:/x.sde', version: 'sde.DEFAULT' }, 'GIS-01')).toThrow(/blocked/);
      expect(validateAction({ ...base, workspace: 'S:/x.sde', version: 'DIDIT.QC' }, 'GIS-01')).toMatchObject({ workspace: 'S:/x.sde', version: 'DIDIT.QC' });
    });
  });
  it('does not reuse another machine\'s approval of this request as request history', () => {
    const records = [rec('A1', 'approved', { approval: 'manual', workspace: 'W', version: 'OTHER.V', machine: 'GIS-02', by: 'Someone' })];
    expect(resolveAutoTarget(records, req, 'GIS-01', 'Analyst').target).toBeUndefined();
  });
});

describe('action ordering', () => {
  const recheck = run('A2', { dependsOn: 'A1' });
  it('waits until the dependency is Done', () => {
    expect(dependencyGate(recheck, []).status).toBe('wait');
    expect(dependencyGate(recheck, [rec('A1', 'running')]).status).toBe('wait');
    expect(startBlocker(recheck, [rec('A1', 'approved')])).toMatch(/Waits for A1/);
    expect(dependencyGate(recheck, [rec('A1', 'done')]).status).toBe('ready');
  });
  it('cancels the dependent if the dependency fails or is rejected', () => {
    expect(dependentsToCancel([recheck], [rec('A1', 'failed')])).toHaveLength(1);
    expect(dependentsToCancel([recheck], [rec('A1', 'rejected')])).toHaveLength(1);
    expect(dependentsToCancel([recheck], [rec('A1', 'failed', { transient: true })])).toHaveLength(0);
  });
  it('never starts an action twice, but allows retrying a transient failure', () => {
    expect(startBlocker(run('A1'), [rec('A1', 'done')])).toMatch(/already done/);
    expect(startBlocker(run('A1'), [rec('A1', 'failed')])).toMatch(/already failed/);
    expect(startBlocker(run('A1'), [rec('A1', 'failed', { transient: true })])).toBeUndefined();
  });
  it('recognises known transient platform errors', () => {
    expect(isTransientError('ERROR 999999: Product License has not been initialized.')).toBe(true);
    expect(isTransientError('Field FACILITYID does not exist')).toBe(false);
  });
});

describe('empty-scope guard', () => {
  it('stops when a required entity loaded 0 features', () => {
    const action = run('A1', { parameters: { dataset: 'mains', entities: ['SM', 'BIV'] } } as Partial<Action>);
    expect(() => assertScopeLoaded(action, { SM: 120, BIV: 0 })).toThrow(EmptyScopeError);
    expect(() => assertScopeLoaded(action, { SM: 120, BIV: 4 })).not.toThrow();
  });
});
