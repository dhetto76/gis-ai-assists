import { FILE_GDB_VERSION } from './actions.js';
import { findTool } from './packs.js';
import type { ActionRecord, Request, RunRecord } from './model.js';

export type EvidenceCheck = { name: 'workspace' | 'loaded-counts' | 'provenance'; ok: boolean; detail: string };
export type EvidenceVerdict = { runTag?: string; actionAid: string; isEvidence: boolean; checks: EvidenceCheck[] };

const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Before a run's result is treated as fact: the run's workspace must be the requester's, its loaded-feature
 * counts must not be unexpectedly 0, and it must have been published by the machine that produced it.
 * If any check fails, the result is not evidence.
 */
export function checkRunEvidence(request: Pick<Request, 'snapshot'>, record: ActionRecord, runs: RunRecord[], expectedEmpty: string[] = []): EvidenceVerdict {
  const checks: EvidenceCheck[] = [];
  const want = request.snapshot;
  const tool = record.tool ? findTool(record.tool) : undefined;
  const fileGdb = record.version === FILE_GDB_VERSION;

  if (tool?.target === 'files') checks.push({ name: 'workspace', ok: true, detail: `File tool: works on ${record.machine}'s allowed folders, not a workspace.` });
  else if (tool?.target === 'local') checks.push({ name: 'workspace', ok: true, detail: `${tool.name} opens no GIS workspace; it ran on ${record.machine}.` });
  else if (fileGdb && record.workspace) checks.push(want.workspace && !same(want.workspace, record.workspace)
    ? { name: 'workspace', ok: false, detail: `Run used file geodatabase ${record.workspace}; the requester is on ${want.workspace}.` }
    : { name: 'workspace', ok: true, detail: `File geodatabase ${record.workspace}${want.workspace ? ' matches the requester' : ''}.` });
  else if (!record.workspace || !record.version) checks.push({ name: 'workspace', ok: false, detail: 'Run has no recorded workspace/version.' });
  else if (!want.version) checks.push({ name: 'workspace', ok: false, detail: `Requester's version is unknown; run used ${record.version}.` });
  else if (!same(want.version, record.version)) checks.push({ name: 'workspace', ok: false, detail: `Run used version ${record.version}; the requester is on ${want.version}.` });
  else if (want.workspace && !same(want.workspace, record.workspace)) checks.push({ name: 'workspace', ok: false, detail: `Run used workspace ${record.workspace}; the requester is on ${want.workspace}.` });
  else checks.push({ name: 'workspace', ok: true, detail: `${record.workspace} @ ${record.version} matches the requester.` });

  const counts = record.loadedCounts;
  const needsCounts = !tool || (tool.target ?? 'gis') === 'gis' && !!tool.requiredEntities;
  if (!needsCounts) checks.push({ name: 'loaded-counts', ok: true, detail: `${record.tool} loads no GIS features.` });
  else if (tool?.name === 'gis.script' && counts && !Object.keys(counts).length) checks.push({ name: 'loaded-counts', ok: true, detail: 'The script named no datasets to count.' });
  else if (!counts || !Object.keys(counts).length) checks.push({ name: 'loaded-counts', ok: false, detail: 'Run has no loaded-feature counts.' });
  else {
    const zero = Object.entries(counts).filter(([entity, n]) => n === 0 && !expectedEmpty.includes(entity)).map(([e]) => e);
    checks.push(zero.length ? { name: 'loaded-counts', ok: false, detail: `Loaded 0 features of ${zero.join(', ')}.` } : { name: 'loaded-counts', ok: true, detail: Object.entries(counts).map(([e, n]) => `${e}=${n}`).join(', ') });
  }

  const published = record.runTag ? runs.filter((r) => r.runTag === record.runTag) : [];
  if (!record.runTag) checks.push({ name: 'provenance', ok: false, detail: 'Run has no run tag.' });
  else if (record.producedBy && record.producedBy !== record.machine) checks.push({ name: 'provenance', ok: false, detail: `Result recorded by ${record.machine} but produced by ${record.producedBy}.` });
  else if (!published.length) checks.push({ name: 'provenance', ok: false, detail: `Run ${record.runTag} has not been published.` });
  else if (published.some((p) => p.producedBy !== p.publishedBy || p.publishedBy !== record.machine)) checks.push({ name: 'provenance', ok: false, detail: `Run ${record.runTag} was published by ${published.map((p) => p.publishedBy).join(', ')}, not only by its producer ${record.machine}.` });
  else checks.push({ name: 'provenance', ok: true, detail: `Produced and published by ${record.machine}.` });

  return { runTag: record.runTag, actionAid: record.actionAid, isEvidence: checks.every((c) => c.ok), checks };
}
