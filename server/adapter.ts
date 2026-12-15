import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { assertScopeLoaded, EmptyScopeError, requiredEntities } from './actions.js';
import { allowedPath, listFolder, readTextFile, writeTextFile } from './files.js';
import { currentAllowedFolders } from './allowed-folders.js';
import { killTree } from './host-command.js';
import { scrubSecrets } from './security.js';
import { installRelease } from './self-update.js';
import type { Action, ExecTarget } from './model.js';

/** `data`: what the run found or changed, stored on the action record so the AI can read it. */
export type RunResult = { runTag: string; runDir: string; outputs: string[]; lastLogLine: string; loadedCounts: Record<string, number>; producedBy: string; data?: unknown };

/** A run that failed after producing something the AI should see (for example a script's output). */
export class RunError extends Error { constructor(message: string, public data?: unknown) { super(message); this.name = 'RunError'; } }

/** The workspace or version itself is wrong or unreachable: nothing ran, and a person fixes it in Settings, not the AI. */
export class ConnectionError extends RunError { constructor(message: string, public versions: string[] = []) { super(message); this.name = 'ConnectionError'; } }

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

/** Largest result kept on an action record (it is synced through Git and read by the AI). */
const MAX_RESULT_CHARS = 120_000;
export function capData(data: unknown): unknown {
  if (data === undefined) return undefined;
  const clean = scrubSecrets(data, ['password', 'secret', 'token', 'connectionString']);
  const json = JSON.stringify(clean);
  return json.length <= MAX_RESULT_CHARS ? clean : { truncated: true, note: `The result was ${json.length} characters; only the first ${MAX_RESULT_CHARS} are kept. The full result is in the run folder.`, preview: json.slice(0, MAX_RESULT_CHARS) };
}
export const resultForRecord = (result: RunResult) => ({ outputs: result.outputs, ...(result.data === undefined ? {} : { data: capData(result.data) }) });

const newRun = async () => { const runTag = `RUN-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`; const runDir = path.join(config.runsDir, runTag); await mkdir(runDir, { recursive: true }); return { runTag, runDir }; };
/** Writes the manifest and report; call only once the scope check has passed. */
async function finishRun(runTag: string, runDir: string, target: ExecTarget, scopeTag: string | undefined, loadedCounts: Record<string, number>, data: unknown) {
  const manifest = { runTag, producedBy: config.machine, workspace: target.workspace, version: target.version, scopeTag, loadedCounts, startedAt: new Date().toISOString() };
  await writeFile(path.join(runDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const report = path.join(runDir, 'report.json');
  await writeFile(report, JSON.stringify({ ...manifest, finishedAt: new Date().toISOString(), data }, null, 2));
  return report;
}
/** A run that stopped before changing anything leaves no folder behind. */
const dropIfEmpty = async (runDir: string) => { if (!(await readdir(runDir).catch(() => ['?'])).length) await rm(runDir, { recursive: true, force: true }); };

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

/** fs.list / fs.read / fs.write on this machine's allowed folders (read at each run, so a change in the app applies at once). */
export class FilesAdapter {
  constructor(private fixedRoots?: string[]) {}
  private get roots() { return this.fixedRoots ?? currentAllowedFolders(); }
  async run(action: Action & { type: 'run' }, target: ExecTarget, scopeTag?: string): Promise<RunResult> {
    const p = action.parameters as Record<string, unknown>;
    const { runTag, runDir } = await newRun();
    try {
      let data: unknown; let lastLogLine: string;
      if (action.tool === 'fs.list') { const r = await listFolder(String(p.path), Number(p.depth ?? 1), this.roots); data = r; lastLogLine = `Listed ${r.entries.length} entries in ${r.folder}${r.truncated ? ' (truncated)' : ''}`; }
      else if (action.tool === 'fs.read') { const r = await readTextFile(String(p.path), Number(p.maxBytes ?? 32_000), this.roots); data = r; lastLogLine = 'binary' in r ? `${r.file} is binary; content not returned` : `Read ${r.content.length} characters of ${r.file}${r.truncated ? ' (truncated)' : ''}`; }
      else if (action.tool === 'fs.write') { const r = await writeTextFile(String(p.path), String(p.content ?? ''), (p.mode as 'create' | 'overwrite' | 'append') ?? 'create', path.join(runDir, 'backup'), this.roots); data = r; lastLogLine = `${r.mode === 'create' ? 'Created' : r.mode === 'append' ? 'Appended to' : 'Overwrote'} ${r.file} (${r.bytesWritten} bytes)${r.backup ? `; original backed up to ${r.backup}` : ''}`; }
      else throw new Error(`${action.tool} is not a file tool.`);
      const report = await finishRun(runTag, runDir, target, scopeTag, {}, data);
      return { runTag, runDir, outputs: [report], loadedCounts: {}, producedBy: config.machine, lastLogLine, data };
    } catch (error) { await dropIfEmpty(runDir); throw error; }
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
const sidecar = path.join(here, 'arcpy', 'sidecar.py');
const pyPrelude = path.join(here, 'python', 'prelude.py');

/** Runs `python script` in `cwd`, killing it at `timeout`. Output keeps only the last 8000 characters. */
function runPython(python: string, script: string, cwd: string, env: NodeJS.ProcessEnv, timeout: number) {
  return new Promise<{ code: number | null; output: string; timedOut: boolean }>((resolve, reject) => {
    const child = spawn(python, ['-X', 'utf8', script], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let output = ''; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeout);
    child.stdout.on('data', (c) => { output = (output + c).slice(-8000); }); child.stderr.on('data', (c) => { output = (output + c).slice(-8000); });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Could not start Python at ${python} (set GIS_AI_PYTHON in .env): ${e.message}`)); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output, timedOut }); });
  });
}

/** py.run: a plain Python script, run in its own run folder with no workspace. */
export class PythonAdapter {
  constructor(private python = config.python, private timeout = config.arcpy.timeout) {}
  async run(action: Action & { type: 'run' }, target: ExecTarget, scopeTag?: string): Promise<RunResult> {
    if (action.tool !== 'py.run') throw new Error(`${action.tool} is not a Python tool.`);
    const p = action.parameters as { purpose: string; script: string };
    const { runTag, runDir } = await newRun();
    const scriptPath = path.join(runDir, 'script.py');
    await writeFile(scriptPath, `${await readFile(pyPrelude, 'utf8')}\n# ---- AI-written script (approved by a person) ----\n${p.script}\n`);
    const outcome = await runPython(this.python, scriptPath, runDir, { ...process.env, GIS_AI_RUN_DIR: runDir, PYTHONIOENCODING: 'utf-8' }, this.timeout);
    await writeFile(path.join(runDir, 'script.log'), outcome.output);
    const text = await readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => undefined);
    let result: unknown = text;
    if (text !== undefined) { try { result = JSON.parse(text); } catch { result = text.slice(0, 20_000); } }
    const data = { purpose: p.purpose, exitCode: outcome.code, output: outcome.output, result };
    if (outcome.timedOut) throw new RunError(`The script was stopped at the ${Math.round(this.timeout / 60000)} minute limit.`, data);
    if (outcome.code !== 0) throw new RunError(`The script stopped with exit code ${outcome.code}: ${outcome.output.trim().split(/\r?\n/).at(-1) || 'no output'}`, data);
    const report = await finishRun(runTag, runDir, target, scopeTag, {}, data);
    return { runTag, runDir, outputs: [report], loadedCounts: {}, producedBy: config.machine, lastLogLine: `py.run finished: ${p.purpose}`, data };
  }
}
const datasetParams: Record<string, string[]> = { 'gis.query': ['dataset'], 'gis.update': ['dataset'], 'gis.calculate': ['dataset'], 'gis.delete': ['dataset'], 'gis.append': ['source', 'target'] };

type SidecarResponse = { ok: boolean; loadedCounts?: Record<string, number>; data?: unknown; lastLogLine?: string; error?: { kind: string; message: string; trace?: string } };
function sidecarError(response: SidecarResponse): Error {
  const loadedCounts = response.loadedCounts ?? {}; const message = response.error?.message || 'The GIS action failed.';
  if (response.error?.kind === 'connection') return new ConnectionError(message, (response.data as { versions?: string[] } | null)?.versions);
  if (response.error?.kind === 'empty-scope') return new EmptyScopeError(Object.keys(loadedCounts).filter((k) => !loadedCounts[k]), loadedCounts);
  return new RunError(message, response.data ?? (response.error?.trace ? { trace: response.error.trace } : undefined));
}

/** gis.* tools: run by server/arcpy/sidecar.py with ArcGIS Pro's Python. */
export class ArcpyAdapter {
  constructor(private python = config.arcpy.python, private fixedRoots?: string[], private timeout = config.arcpy.timeout) {}
  private get roots() { return this.fixedRoots ?? currentAllowedFolders(); }
  /** Full path of every dataset the action names; each must be inside the workspace's allowed folders. */
  async paths(action: Action & { type: 'run' }, workspace: string) {
    const p = action.parameters as Record<string, unknown>;
    const names = [...(datasetParams[action.tool] ?? []).map((k) => String(p[k] ?? '')), ...(Array.isArray(p.datasets) ? p.datasets.map(String) : [])].filter(Boolean);
    const out: Record<string, string> = {};
    for (const name of names) out[name] = await allowedPath(path.isAbsolute(name) ? name : path.join(workspace, name), this.roots, { credentials: true });
    return out;
  }
  /** Opens a workspace and looks up the version, nothing else. Throws ConnectionError when either is wrong. */
  async check(target: ExecTarget): Promise<{ version: string; versions: string[] }> {
    const workspace = await allowedPath(target.workspace, this.roots, { credentials: true });
    const { runTag, runDir } = await newRun();
    try {
      const response = await this.sidecar(runTag, { tool: 'connection.check', parameters: {}, workspace, version: target.version, paths: {}, runDir }, Math.min(this.timeout, 180_000));
      if (!response.ok) throw sidecarError(response);
      return response.data as { version: string; versions: string[] };
    } finally { await dropIfEmpty(runDir); }
  }
  /** Runs sidecar.py on one request and returns its response. */
  private async sidecar(runTag: string, request: Record<string, unknown>, timeout = this.timeout): Promise<SidecarResponse> {
    const requestFile = path.join(config.runsDir, `${runTag}.request.json`); const responseFile = path.join(config.runsDir, `${runTag}.response.json`);
    try {
      await writeFile(requestFile, JSON.stringify(request));
      const outcome = await new Promise<{ code: number | null; output: string; timedOut: boolean }>((resolve, reject) => {
        const child = spawn(this.python, [sidecar, requestFile, responseFile], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let output = ''; let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeout);
        child.stdout.on('data', (c) => { output = (output + c).slice(-8000); }); child.stderr.on('data', (c) => { output = (output + c).slice(-8000); });
        child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Could not start ArcGIS Pro's Python at ${this.python} (set GIS_AI_ARCPY_PYTHON in .env): ${e.message}`)); });
        child.on('close', (code) => { clearTimeout(timer); resolve({ code, output, timedOut }); });
      });
      if (outcome.timedOut) throw new Error(`${request.tool === 'connection.check' ? 'The connection test' : 'The GIS action'} was stopped at the ${Math.round(timeout / 60000)} minute limit.`);
      return JSON.parse(await readFile(responseFile, 'utf8').catch(() => { throw new Error(`ArcGIS Pro's Python exited with code ${outcome.code} without a result: ${outcome.output.trim().split(/\r?\n/).at(-1) || 'no output'}`); })) as SidecarResponse;
    } finally { await rm(requestFile, { force: true }); await rm(responseFile, { force: true }); }
  }
  async run(action: Action & { type: 'run' }, target: ExecTarget, scopeTag?: string): Promise<RunResult> {
    const workspace = await allowedPath(target.workspace, this.roots, { credentials: true });
    const paths = await this.paths(action, workspace);
    const { runTag, runDir } = await newRun();
    try {
      const response = await this.sidecar(runTag, { tool: action.tool, parameters: action.parameters, workspace, version: target.version, paths, runDir });
      const loadedCounts = response.loadedCounts ?? {};
      if (!response.ok) throw sidecarError(response);
      assertScopeLoaded(action, loadedCounts);
      const report = await finishRun(runTag, runDir, target, scopeTag, loadedCounts, response.data);
      return { runTag, runDir, outputs: [report], loadedCounts, producedBy: config.machine, lastLogLine: response.lastLogLine || `${action.tool} completed on ${target.workspace} @ ${target.version}`, data: response.data };
    } catch (error) { await dropIfEmpty(runDir); throw error; }
  }
}

/** Sends each action to the adapter for its tool: fs.* to files, py.* to Python, gis.* to ArcGIS Pro, the rest to the mock. */
export class RoutingAdapter implements GisAdapter {
  constructor(private mock = new MockArcGisAdapter(), private files = new FilesAdapter(), private arcpy = new ArcpyAdapter(), private python = new PythonAdapter()) {}
  capture(source: string, input: Record<string, unknown>) { return this.mock.capture(source, input); }
  run(action: Action, target: ExecTarget, scopeTag?: string): Promise<RunResult> {
    if (action.type === 'run' && action.tool.startsWith('fs.')) return this.files.run(action, target, scopeTag);
    if (action.type === 'run' && action.tool.startsWith('py.')) return this.python.run(action, target, scopeTag);
    if (action.type === 'run' && action.tool.startsWith('gis.')) return this.arcpy.run(action, target, scopeTag);
    if (action.type === 'update') return this.update(action.version);
    return this.mock.run(action, target, scopeTag);
  }
  /** Installs a release on this machine (git fast-forward to its tag, packages, build). The caller restarts the app. */
  private async update(version: string): Promise<RunResult> {
    const done = await installRelease(version);
    return { runTag: '', runDir: '', outputs: [], loadedCounts: {}, producedBy: config.machine, lastLogLine: `Installed ${done.to} (was ${done.from}, commit ${done.commit.slice(0, 7)}). The app is restarting.`, data: done };
  }
}

export const adapter: GisAdapter = new RoutingAdapter();
