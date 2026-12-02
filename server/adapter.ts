import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { assertScopeLoaded, requiredEntities } from './actions.js';
import type { Action, ExecTarget } from './model.js';

export type RunResult = { runTag: string; runDir: string; outputs: string[]; lastLogLine: string; loadedCounts: Record<string, number>; producedBy: string };

/**
 * GIS platform boundary. Implementations must:
 * - open `target.workspace` at `target.version` explicitly (never the machine default),
 * - count loaded features per required entity and call `assertScopeLoaded` BEFORE writing any report,
 * - write `<runsDir>/<runTag>/manifest.json` with `producedBy` = this machine,
 * - write trace/check logs with `TraceLog` (server/trace.ts).
 */
export interface GisAdapter {
  capture(source: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  run(action: Action, target: ExecTarget, scopeTag?: string): Promise<RunResult>;
}

export class MockArcGisAdapter implements GisAdapter {
  async capture(_source: string, input: Record<string, unknown>) { return input; }
  async run(action: Action, target: ExecTarget, scopeTag?: string): Promise<RunResult> {
    await new Promise((resolve) => setTimeout(resolve, 900));
    const runTag = `RUN-${Date.now()}`; const runDir = path.join(config.runsDir, runTag);
    // Mock counts: parameters._mockCounts lets a test simulate an empty scope.
    const mockCounts = action.type === 'run' && action.parameters._mockCounts && typeof action.parameters._mockCounts === 'object' ? action.parameters._mockCounts as Record<string, number> : {};
    const loadedCounts = Object.fromEntries(requiredEntities(action).map((e) => [e, mockCounts[e] ?? 42]));
    assertScopeLoaded(action, loadedCounts); // stops before anything (manifest or report) is written
    await mkdir(runDir, { recursive: true });
    const manifest = { runTag, producedBy: config.machine, workspace: target.workspace, version: target.version, scopeTag, loadedCounts, startedAt: new Date().toISOString() };
    await writeFile(path.join(runDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const report = path.join(runDir, 'report.json');
    await writeFile(report, JSON.stringify({ ...manifest, finishedAt: new Date().toISOString() }, null, 2));
    return { runTag, runDir, outputs: [report], loadedCounts, producedBy: config.machine,
      lastLogLine: action.type === 'run' ? `${action.tool} completed on ${target.workspace} @ ${target.version}` : `Updated to ${action.version}` };
  }
}

export const adapter: GisAdapter = new MockArcGisAdapter();
