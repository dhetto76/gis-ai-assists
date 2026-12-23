import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { packs } from './packs.js';

/**
 * Auto-approve on THIS machine: whether catalogue tools run without a click, and which ones. Starts from
 * GIS_AI_AUTO_APPROVE / GIS_AI_AUTO_APPROVE_TOOLS / GIS_AI_AUTO_APPROVE_ENTERPRISE_WRITES in .env; once a person changes
 * it in the app's Settings › Auto-approve, that choice is saved in a local file (GIS_AI_AUTO_APPROVE_FILE, git-ignored,
 * never synced) and wins over .env. Only the local UI can change it.
 * Write tools may be ticked too. A write on enterprise data (.sde) is auto-approved only when `enterpriseWrites` is
 * also on. Writes to DEFAULT/production stay blocked either way, and app updates are never auto-approved.
 * `scriptWrites` auto-approves fs.write on script/code files only (see SCRIPT_EXTENSIONS) even when fs.write is not
 * ticked: creating or changing a script changes no data. Any other file (CSV, JSON, Markdown…) still waits for a person.
 */
export type AutoApproveChoice = { enabled: boolean; tools: string[]; enterpriseWrites: boolean; scriptWrites: boolean };
export type AutoApproveTool = { name: string; label: string; pack: string; mode: 'read' | 'write' };
export type AutoApproveState = AutoApproveChoice & { source: 'app' | 'env'; eligible: AutoApproveTool[]; file: string; updatedAt?: string; updatedBy?: string };

/** Tools that may be auto-approved: every `run` tool in the catalogue, reads and writes. */
export const eligibleTools = (): AutoApproveTool[] => packs.flatMap((p) => p.tools.map((t) => ({ name: t.name, label: t.label, pack: p.name, mode: t.mode })));
const keepEligible = (tools: unknown) => { const names = new Set(eligibleTools().map((t) => t.name)); return [...new Set((Array.isArray(tools) ? tools : []).map(String))].filter((t) => names.has(t)); };
/** Files that hold code, not data. Writing one runs nothing; running it is py.run / gis.script, approved on its own. */
export const SCRIPT_EXTENSIONS = ['.py', '.pyt', '.pyw', '.ipynb', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.html', '.htm', '.css', '.vue', '.svelte',
  '.ps1', '.psm1', '.bat', '.cmd', '.sh', '.r', '.sql', '.arcade', '.vb', '.cs', '.java', '.go', '.rs', '.rb', '.php', '.lua'];
export const isScriptFile = (file: unknown) => typeof file === 'string' && SCRIPT_EXTENSIONS.includes(path.win32.extname(file).toLowerCase());
/** An fs.write of a script that "Create and change script files" lets through. It is outside the per-request cap. */
export const isAutoScriptWrite = (settings: Pick<AutoApproveChoice, 'scriptWrites'>, action: { tool: string; parameters?: Record<string, unknown> }) =>
  settings.scriptWrites && action.tool === 'fs.write' && isScriptFile(action.parameters?.path);
/** Whether this run action may start without a click under these settings (before the workspace, cap and enterprise checks). */
export const coveredByAutoApprove = (settings: AutoApproveChoice, action: { tool: string; parameters?: Record<string, unknown> }) =>
  settings.tools.includes(action.tool) || isAutoScriptWrite(settings, action);
const inside = (child: string, parent: string) => { const k = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p; const c = k(path.resolve(child)), p = k(path.resolve(parent)); return c === p || c.startsWith(p + path.sep); };

export class AutoApproveSettings {
  private saved?: AutoApproveChoice & { updatedAt?: string; updatedBy?: string };
  constructor(readonly file: string, private env: AutoApproveChoice, private syncedDir = config.dataDir) { this.saved = this.load(); }
  /** A settings file inside the Git-synced data folder could be changed from another machine, so it is not used. */
  private get synced() { return inside(this.file, this.syncedDir); }
  private load() {
    if (this.synced) { console.warn(`GIS_AI_AUTO_APPROVE_FILE (${this.file}) is inside the synced data folder; it is ignored.`); return undefined; }
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      // A file saved before scriptWrites existed (0.4.27) takes the .env starting value for it.
      return { enabled: raw.enabled === true, tools: keepEligible(raw.tools), enterpriseWrites: raw.enterpriseWrites === true,
        scriptWrites: typeof raw.scriptWrites === 'boolean' ? raw.scriptWrites : this.env.scriptWrites !== false,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined, updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined };
    } catch { return undefined; }
  }
  /** What applies now (read on every sweep, so a change applies without a restart). */
  current(): AutoApproveChoice {
    const c = this.saved ?? { enabled: this.env.enabled, tools: keepEligible(this.env.tools), enterpriseWrites: this.env.enterpriseWrites === true, scriptWrites: this.env.scriptWrites !== false };
    return { enabled: c.enabled, tools: [...c.tools], enterpriseWrites: c.enterpriseWrites, scriptWrites: c.scriptWrites };
  }
  state(): AutoApproveState { return { ...this.current(), source: this.saved ? 'app' : 'env', eligible: eligibleTools(), file: this.file, updatedAt: this.saved?.updatedAt, updatedBy: this.saved?.updatedBy }; }
  async set(choice: { enabled: unknown; tools: unknown; enterpriseWrites?: unknown; scriptWrites?: unknown }, by = config.user) {
    if (this.synced) throw new Error(`The auto-approve file ${this.file} is inside the synced data folder. Set GIS_AI_AUTO_APPROVE_FILE in .env to a local path.`);
    if (typeof choice.enabled !== 'boolean') throw new Error('Say whether auto-approve is on or off.');
    const asked = Array.isArray(choice.tools) ? choice.tools.map(String) : [];
    const refused = asked.filter((t) => !keepEligible([t]).length);
    if (refused.length) throw new Error(`Not in the tool catalogue: ${refused.join(', ')}.`);
    const next = { enabled: choice.enabled, tools: keepEligible(asked), enterpriseWrites: choice.enterpriseWrites === true,
      scriptWrites: typeof choice.scriptWrites === 'boolean' ? choice.scriptWrites : this.current().scriptWrites, updatedAt: new Date().toISOString(), updatedBy: by };
    await mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await writeFile(temp, JSON.stringify(next, null, 2), 'utf8'); await rename(temp, this.file);
    this.saved = next; return this.state();
  }
}

export const autoApprove = new AutoApproveSettings(config.autoApproveFile, config.autoApprove);
