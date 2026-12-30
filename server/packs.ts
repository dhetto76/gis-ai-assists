import { z } from 'zod';
import type { DomainPack } from './model.js';

const qcEntities = (p: Record<string, unknown>) => Array.isArray(p.entities) && p.entities.length ? p.entities.map(String) : [String(p.dataset)];

export const packs: DomainPack[] = [
  {
    id: 'data-qc', name: 'Data QC', description: 'Inspect findings, rerun checks, and verify repairs.',
    standingRules: [
      'Every query, run, and repair carries an explicit workspace/version.',
      'Writes require a named non-default workspace/version.',
      'A recheck is required after every repair, and it depends on the repair (it never starts before the repair is Done).',
      'A run that loads 0 features of a required entity stops and writes no report.',
    ],
    denyFields: ['password', 'secret', 'token', 'connectionString', 'ssn'],
    tools: [
      { name: 'qc.inspect', label: 'Inspect QC scope', pack: 'data-qc', mode: 'read', minVersion: '0.1.0', parameters: z.object({ dataset: z.string(), check: z.string().optional(), entities: z.array(z.string()).optional() }), requiredEntities: qcEntities },
      { name: 'qc.recheck', label: 'Rerun QC checks', pack: 'data-qc', mode: 'read', minVersion: '0.1.0', parameters: z.object({ dataset: z.string(), checkIds: z.array(z.string()).default([]), entities: z.array(z.string()).optional() }), requiredEntities: qcEntities },
      { name: 'qc.repair', label: 'Apply approved repair', pack: 'data-qc', mode: 'write', minVersion: '0.1.0', parameters: z.object({ dataset: z.string(), repairId: z.string(), version: z.string().min(1).optional(), entities: z.array(z.string()).optional() }), requiredEntities: qcEntities },
    ],
  },
  {
    id: 'data-migration', name: 'Data migration', description: 'Validate mappings, load data, and reconcile results.',
    standingRules: ['Every query and load carries an explicit workspace/version.', 'Production/default workspaces cannot be write targets.', 'Every load must produce reconciliation totals.'], denyFields: ['password', 'secret', 'token'],
    tools: [
      { name: 'migration.validate', label: 'Validate field mapping', pack: 'data-migration', mode: 'read', minVersion: '0.1.0', parameters: z.object({ mapping: z.string() }) },
      { name: 'migration.reconcile', label: 'Reconcile migration', pack: 'data-migration', mode: 'read', minVersion: '0.1.0', parameters: z.object({ source: z.string(), target: z.string() }), requiredEntities: (p) => [String(p.source), String(p.target)] },
    ],
  },
  {
    id: 'geoprocessing', name: 'Geoprocessing helper', description: 'Run and diagnose registered geoprocessing tools.',
    standingRules: ['Only catalogue tools may run.', 'Every run carries an explicit workspace/version.'], denyFields: ['password', 'secret', 'token'],
    tools: [{ name: 'gp.describe', label: 'Describe dataset', pack: 'geoprocessing', mode: 'read', minVersion: '0.1.0', parameters: z.object({ dataset: z.string() }), requiredEntities: (p) => [String(p.dataset)] }],
  },
  {
    id: 'files', name: 'Files', description: 'List folders, read files, and write files on a GIS machine, inside its allowed folders.',
    standingRules: [
      'Only folders listed in the machine\'s GIS_AI_ALLOWED_FOLDERS can be read or written; everything else is refused on that machine.',
      'Connection files, keys and .env files are never read. Secrets in file text are redacted.',
      'Every overwrite or append backs up the original file into the run folder first. Writes need a person unless the machine auto-approves them.',
    ],
    denyFields: ['password', 'secret', 'token'],
    tools: [
      { name: 'fs.list', label: 'List folder', pack: 'files', mode: 'read', minVersion: '0.3.0', target: 'files',
        parameters: z.object({ path: z.string().min(1), depth: z.number().int().min(1).max(3).default(1) }).strict() },
      { name: 'fs.read', label: 'Read text file', pack: 'files', mode: 'read', minVersion: '0.3.0', target: 'files',
        parameters: z.object({ path: z.string().min(1), maxBytes: z.number().int().min(1).max(100_000).default(32_000) }).strict() },
      { name: 'fs.write', label: 'Write text file', pack: 'files', mode: 'write', minVersion: '0.3.0', target: 'files',
        parameters: z.object({ path: z.string().min(1), content: z.string().max(1_000_000), mode: z.enum(['create', 'overwrite', 'append']).default('create') }).strict() },
    ],
  },
  {
    id: 'python', name: 'Python', description: 'Run a plain Python script on a GIS machine for work that touches no GIS data.',
    standingRules: [
      'py.run is for work that does not open GIS data (parsing logs or CSVs, calculations, checking a config). Anything that reads or edits a feature class or table uses a gis.* tool.',
      'py.run needs no workspace or version. It runs in its own run folder; it is not confined to the allowed folders, so the reviewer must read the script.',
      'py.run needs a person who reads the script, unless the machine has chosen to auto-approve it.',
    ],
    denyFields: ['password', 'secret', 'token', 'connectionString'],
    tools: [
      { name: 'py.run', label: 'Run Python script', pack: 'python', mode: 'write', minVersion: '0.3.1', target: 'local',
        parameters: z.object({ purpose: z.string().min(1).max(500), script: z.string().min(1).max(50_000) }).strict() },
    ],
  },
  {
    id: 'gis-edit', name: 'GIS editing', description: 'Query and edit feature classes and tables with ArcGIS Pro on a GIS machine.',
    standingRules: [
      'Every query and edit runs on an explicit workspace (.sde or .gdb inside the allowed folders) and, for enterprise data, a named version.',
      'Writes to default/production versions are blocked. Writes need a person (a ticked box for enterprise data) unless the machine auto-approves them.',
      'Every edit states expectedCount; the edit stops before changing anything if the where clause matches a different number of rows.',
      'Before an edit, a file geodatabase is copied to the run folder; enterprise edits save the matched rows first.',
      'gis.script runs AI-written arcpy code. Use it only when no fixed tool can do the job; the reviewer must read the script.',
    ],
    denyFields: ['password', 'secret', 'token', 'connectionString'],
    tools: [
      { name: 'gis.query', label: 'Query rows', pack: 'gis-edit', mode: 'read', minVersion: '0.3.0',
        parameters: z.object({ dataset: z.string().min(1), where: z.string().default(''), fields: z.array(z.string()).max(100).default([]), limit: z.number().int().min(0).max(500).default(50) }).strict(),
        requiredEntities: (p) => [String(p.dataset)] },
      { name: 'gis.update', label: 'Update attributes', pack: 'gis-edit', mode: 'write', minVersion: '0.3.0',
        parameters: z.object({ dataset: z.string().min(1), where: z.string().min(1), values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).refine((v) => Object.keys(v).length > 0, 'values must name at least one field'), expectedCount: z.number().int().min(1) }).strict(),
        requiredEntities: (p) => [String(p.dataset)] },
      { name: 'gis.calculate', label: 'Calculate field', pack: 'gis-edit', mode: 'write', minVersion: '0.3.0',
        parameters: z.object({ dataset: z.string().min(1), where: z.string().min(1), field: z.string().min(1), expression: z.string().min(1), codeBlock: z.string().default(''), expectedCount: z.number().int().min(1) }).strict(),
        requiredEntities: (p) => [String(p.dataset)] },
      { name: 'gis.delete', label: 'Delete rows', pack: 'gis-edit', mode: 'write', minVersion: '0.3.0',
        parameters: z.object({ dataset: z.string().min(1), where: z.string().min(1), expectedCount: z.number().int().min(1) }).strict(),
        requiredEntities: (p) => [String(p.dataset)] },
      { name: 'gis.append', label: 'Append rows', pack: 'gis-edit', mode: 'write', minVersion: '0.3.0',
        parameters: z.object({ source: z.string().min(1), target: z.string().min(1), where: z.string().default(''), schemaType: z.enum(['TEST', 'NO_TEST']).default('NO_TEST'), expectedCount: z.number().int().min(1) }).strict(),
        requiredEntities: (p) => [String(p.source)] },
      { name: 'gis.script', label: 'Run arcpy script', pack: 'gis-edit', mode: 'write', minVersion: '0.3.0',
        parameters: z.object({ purpose: z.string().min(1).max(500), script: z.string().min(1).max(50_000), datasets: z.array(z.string()).max(20).default([]) }).strict(),
        requiredEntities: (p) => Array.isArray(p.datasets) ? p.datasets.map(String) : [] },
    ],
  },
];

export const findPack = (id: string) => packs.find((p) => p.id === id);
/** The pack of a request that names none (the New request form does not ask). It has the strictest denyFields. */
export const DEFAULT_PACK = 'data-qc';
/** The pack for a new request: the one named, or the default. Undefined when the named one does not exist. */
export const packForRequest = (id: unknown) => findPack(id === undefined || id === null ? DEFAULT_PACK : String(id));
export const findTool = (name: string) => packs.flatMap((p) => p.tools).find((t) => t.name === name);
