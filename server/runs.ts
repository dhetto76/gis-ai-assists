import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import type { FileStore } from './store.js';
import type { RunRecord } from './model.js';

type Manifest = { runTag: string; producedBy: string; workspace?: string; version?: string; loadedCounts?: Record<string, number>; scopeTag?: string };
export type PublishOutcome = { runTag: string; outcome: 'published' | 'already-published' | 'skipped-other-machine' | 'skipped-published-by-other' | 'skipped-no-report' | 'invalid'; detail: string };

/**
 * Publishes this machine's local runs to the shared store. Only the machine that produced a run publishes it:
 * runs whose manifest names another machine (e.g. a folder copied from that machine) are skipped, and runs
 * already published by another machine are never re-published.
 */
export async function publishRuns(store: FileStore, runsDir = config.runsDir, machine = config.machine, link: Record<string, { requestUid: string; actionAid: string; runName?: string }> = {}): Promise<PublishOutcome[]> {
  const folders = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  const published = await store.runs(); const outcomes: PublishOutcome[] = [];
  for (const folder of folders.filter((f) => f.isDirectory())) {
    const dir = path.join(runsDir, folder.name);
    let manifest: Manifest;
    try { manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8')); } catch { outcomes.push({ runTag: folder.name, outcome: 'invalid', detail: 'No readable manifest.json' }); continue; }
    const tag = manifest.runTag || folder.name;
    const existing = published.filter((r) => r.runTag === tag);
    if (manifest.producedBy !== machine) { outcomes.push({ runTag: tag, outcome: 'skipped-other-machine', detail: `Produced by ${manifest.producedBy || 'unknown'}, not ${machine}` }); continue; }
    if (existing.some((r) => r.publishedBy !== machine)) { outcomes.push({ runTag: tag, outcome: 'skipped-published-by-other', detail: `Already published by ${existing.map((r) => r.publishedBy).join(', ')}` }); continue; }
    if (existing.length) { outcomes.push({ runTag: tag, outcome: 'already-published', detail: '' }); continue; }
    if (!(await readFile(path.join(dir, 'report.json')).then(() => true, () => false))) { outcomes.push({ runTag: tag, outcome: 'skipped-no-report', detail: 'Run did not finish a report' }); continue; }
    const record: RunRecord = { uid: randomUUID(), runTag: tag, producedBy: manifest.producedBy, publishedBy: machine, workspace: manifest.workspace, version: manifest.version,
      loadedCounts: manifest.loadedCounts || {}, at: new Date().toISOString(), ...link[tag] };
    await store.append('runs', record); outcomes.push({ runTag: tag, outcome: 'published', detail: '' });
  }
  return outcomes;
}
