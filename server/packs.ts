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
];

export const findPack = (id: string) => packs.find((p) => p.id === id);
export const findTool = (name: string) => packs.flatMap((p) => p.tools).find((t) => t.name === name);
