import { z } from 'zod';
import { normalizeReply } from './reply-format.js';
import { SCREENSHOT_NAME } from './screenshots.js';
import { AttachmentSchema, MAX_ATTACHMENTS } from './attachments.js';
import { GIS_SUB_CATEGORIES } from '../src/sub-categories.js';

export const RequestState = z.enum(['waiting-ai', 'waiting-user', 'running', 'closed']);
export const ActionState = z.enum(['proposed', 'approved', 'running', 'done', 'failed', 'rejected', 'cancelled']);
export type RequestState = z.infer<typeof RequestState>;
export type ActionState = z.infer<typeof ActionState>;

export const RequestCategory = z.enum(['general', 'gis']);
export type RequestCategory = z.infer<typeof RequestCategory>;
/** Snapshot fields that only a GIS-data request carries. */
export const GIS_SNAPSHOT_FIELDS = ['dataset', 'layer', 'workspace', 'version'] as const;

export const SnapshotSchema = z.object({
  /** What the asker chose on the New request form: a general question, or one about GIS data. Old requests have none. */
  category: RequestCategory.optional(),
  dataset: z.string().max(500).optional(), layer: z.string().max(300).optional(),
  objectIds: z.array(z.union([z.string(), z.number()])).max(300).default([]),
  globalIds: z.array(z.string()).max(300).default([]),
  attributes: z.array(z.record(z.string(), z.unknown())).max(300).default([]),
  geometry: z.object({ type: z.string().optional(), extent: z.array(z.number()).length(4).optional(), crs: z.string().optional(), length: z.number().optional(), area: z.number().optional() }).default({}),
  workspace: z.string().max(500).optional(), version: z.string().max(200).optional(),
  report: z.object({ row: z.string().optional(), node: z.string().optional(), generatedAt: z.string().datetime().optional(), sourceVersion: z.string().optional() }).optional(),
  run: z.object({ tag: z.string(), folder: z.string().optional(), log: z.string().optional(), report: z.string().optional(), toolVersion: z.string().optional(), scopeTag: z.string().optional() }).optional(),
}).default({ objectIds: [], globalIds: [], attributes: [], geometry: {} });

export const RequestSchema = z.object({
  id: z.string().regex(/^AI\d{4,}$/), uid: z.string().uuid(), pack: z.string(),
  source: z.enum(['manual', 'feature', 'selection', 'layer', 'run', 'run-failed', 'report-row', 'map']),
  question: z.string().min(3).max(10000), snapshot: SnapshotSchema,
  /** Scope unit shown on titles and run names, e.g. "SM + BIV". One thread per scope unit. */
  scopeTag: z.string().max(80).optional(),
  /** What kind of GIS work a GIS request is about. Checked against the list when created (subCategoryFor), not when read, so the list can change. */
  subCategory: z.string().max(80).optional(),
  /** Pictures attached by the asker: file names in the data folder's screenshots/. */
  screenshots: z.array(z.string().regex(SCREENSHOT_NAME)).max(6).default([]),
  /** Text files (.txt, .csv) attached by the asker, saved in the data folder's attachments/. */
  files: z.array(AttachmentSchema).max(MAX_ATTACHMENTS).default([]),
  state: RequestState, waitingReason: z.string(), createdBy: z.string(), createdAt: z.string().datetime(), machine: z.string(), toolVersion: z.string(),
});
export type Request = z.infer<typeof RequestSchema>;

/**
 * A request's category. Old requests without one count as GIS when they came from a GIS source (feature, layer, run…)
 * or name a dataset, layer, workspace or version; otherwise general.
 */
export function requestCategory(request: { source?: string; snapshot?: Record<string, unknown> }): RequestCategory {
  const snapshot = request.snapshot ?? {}; const chosen = RequestCategory.safeParse(snapshot.category);
  if (chosen.success) return chosen.data;
  if (request.source && request.source !== 'manual') return 'gis';
  return GIS_SNAPSHOT_FIELDS.some((key) => typeof snapshot[key] === 'string' && (snapshot[key] as string).trim()) ? 'gis' : 'general';
}

/**
 * Source and snapshot for a new request in the category the asker chose. A general request is a blank ('manual')
 * request with no GIS fields, even if some were typed before switching to General; a GIS request keeps them.
 * No category (an older client): GIS when it names a GIS source or GIS fields, otherwise general; nothing is dropped.
 */
export function categorize(category: unknown, source: unknown, snapshot: Record<string, unknown> = {}): { source: string; snapshot: Record<string, unknown> } {
  if (category === undefined || category === null) {
    const kept = String(source || 'manual');
    return { source: kept, snapshot: { ...snapshot, category: requestCategory({ source: kept, snapshot }) } };
  }
  const chosen = RequestCategory.parse(category);
  if (chosen === 'gis') return { source: String(source || 'manual'), snapshot: { ...snapshot, category: 'gis' } };
  const rest = { ...snapshot }; for (const key of GIS_SNAPSHOT_FIELDS) delete rest[key];
  return { source: 'manual', snapshot: { ...rest, category: 'general' } };
}

/** The sub category to store on a new request: one of the list for a GIS request (or none, from an older client), never one on a general request. */
export function subCategoryFor(category: unknown, value: unknown): string | undefined {
  if (category !== 'gis' || value === undefined || value === null) return undefined;
  return z.enum(GIS_SUB_CATEGORIES).parse(value);
}

const actionBase = {
  aid: z.string(), targetMachine: z.string(), requiresVersion: z.string(), scope: z.string(),
  /** aid of an action that must be Done before this one may start (manual or auto). */
  dependsOn: z.string().optional(),
};
export const RunActionSchema = z.object({
  ...actionBase, type: z.literal('run'), tool: z.string(), parameters: z.record(z.string(), z.unknown()).default({}),
  scope: z.string().min(1), mode: z.enum(['read', 'write']),
  /**
   * Optional, GIS tools only: the workspace (full path to a .sde or .gdb) and version this action is meant for.
   * Auto-approval uses it only if this user already approved it by hand on this machine; the approval card pre-fills it.
   */
  workspace: z.string().trim().min(1).max(500).optional(), version: z.string().trim().min(1).max(200).optional(),
});
export const UpdateActionSchema = z.object({ ...actionBase, type: z.literal('update'), version: z.string(), mode: z.literal('read') });
export const ActionSchema = z.discriminatedUnion('type', [RunActionSchema, UpdateActionSchema]);
export type Action = z.infer<typeof ActionSchema>;

/** The workspace/version an action executes against. Required for every run action. */
export const ExecTargetSchema = z.object({ workspace: z.string().trim().min(1, 'Workspace is required'), version: z.string().trim().min(1, 'Version is required') });
export type ExecTarget = z.infer<typeof ExecTargetSchema>;

export const EvidenceTag = z.enum(['OK', 'ISSUE', 'VERIFY']);
export const ReplySectionsSchema = z.object({
  conclusion: z.string().min(1),
  failedConnection: z.string().optional(),
  rootCause: z.object({ classification: z.string().min(1), confidence: z.enum(['high', 'medium', 'low']) }).optional(),
  evidence: z.array(z.object({ tag: EvidenceTag, text: z.string().min(1) })).default([]),
  expectedResult: z.string().optional(),
  recommendation: z.string().optional(),
  alternative: z.string().optional(),
  decisionRequired: z.string().optional(),
});
export type ReplySections = z.infer<typeof ReplySectionsSchema>;

export const ReplySchema = z.preprocess(normalizeReply, z.object({
  uid: z.string().uuid(), to: z.string().uuid(),
  format: z.enum(['sections', 'legacy']).default('sections'),
  sections: ReplySectionsSchema,
  // 4-line status block
  codeUpdated: z.string().default('No'), configUpdated: z.string().default('No'), nextAction: z.string().default('None'), version: z.string(),
  actions: z.array(ActionSchema).max(10).default([]), via: z.enum(['ai', 'person']), by: z.string(), at: z.string().datetime(), machine: z.string(),
  /** A follow-up from the asker (via 'person'): their words, as typed. */
  message: z.string().max(10000).optional(),
  /** Pictures the asker attached to a follow-up: file names in the data folder's screenshots/. */
  screenshots: z.array(z.string().regex(SCREENSHOT_NAME)).max(6).default([]),
  /** Text files the asker attached to a follow-up. */
  files: z.array(AttachmentSchema).max(MAX_ATTACHMENTS).default([]),
}));
export type Reply = z.infer<typeof ReplySchema>;

export const ActionRecordSchema = z.object({
  uid: z.string().uuid(), requestUid: z.string().uuid(), actionAid: z.string(), state: ActionState, note: z.string().default(''),
  /** Catalogue tool of a run action. */
  tool: z.string().optional(),
  /** Explicit workspace/version the action ran on. Absent only on legacy, rejected or cancelled records. */
  workspace: z.string().optional(), version: z.string().optional(),
  approval: z.enum(['manual', 'auto']).optional(),
  workspaceSource: z.enum(['chosen', 'request-history', 'user-history', 'request-snapshot']).optional(),
  runTag: z.string().optional(), runDir: z.string().optional(), runName: z.string().optional(), producedBy: z.string().optional(),
  /** Features loaded per entity for this run. */
  loadedCounts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  transient: z.boolean().optional(),
  /** The connection could not be opened or has no such version: a person fixes it in Settings and retries (also marked transient, so older versions offer the retry). */
  connectionProblem: z.boolean().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  by: z.string(), at: z.string().datetime(), machine: z.string(), toolVersion: z.string(),
});
export type ActionRecord = z.infer<typeof ActionRecordSchema>;

/**
 * A person closed, reopened, archived or restored a request. Append-only like everything else: the latest change of
 * each pair wins. A closed request takes no follow-ups and no action approvals, and the AI does not answer it. An
 * archived request is also closed and is hidden from the normal list (shown under "Archived").
 */
export const StatusChange = z.enum(['closed', 'reopened', 'archived', 'restored']);
export const RequestStatusSchema = z.object({
  uid: z.string().uuid(), requestUid: z.string().uuid(), change: StatusChange, note: z.string().max(2000).default(''),
  by: z.string(), at: z.string().datetime(), machine: z.string(), toolVersion: z.string(),
});
export type RequestStatus = z.infer<typeof RequestStatusSchema>;

/** A run published to the shared store. Only the producing machine may publish it. */
export const RunRecordSchema = z.object({
  uid: z.string().uuid(), runTag: z.string(), producedBy: z.string(), publishedBy: z.string(), requestUid: z.string().uuid().optional(), actionAid: z.string().optional(),
  workspace: z.string().optional(), version: z.string().optional(), loadedCounts: z.record(z.string(), z.number().int().nonnegative()).default({}),
  runName: z.string().optional(), at: z.string().datetime(),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

/** A new app version built by the AI host, tested, tagged v<version> and pushed. Every machine sees it and may install it. */
export const ReleaseSchema = z.object({
  uid: z.string().uuid(), version: z.string().regex(/^\d+\.\d+\.\d+$/), tag: z.string(), commit: z.string(),
  summary: z.string(), notes: z.string().default(''), files: z.array(z.string()).default([]),
  requestUid: z.string().uuid().optional(), requestId: z.string().optional(),
  by: z.string(), at: z.string().datetime(), machine: z.string(),
});
export type Release = z.infer<typeof ReleaseSchema>;

/**
 * target: 'gis' (default) runs on a chosen workspace/version. 'files' works on this machine's allowed folders and
 * 'local' runs plain Python in its own run folder; neither needs a workspace.
 */
export type ToolEntry = { name: string; label: string; pack: string; mode: 'read' | 'write'; minVersion: string; parameters: z.ZodType; requiredEntities?: (parameters: Record<string, unknown>) => string[]; target?: 'gis' | 'files' | 'local' };
export type DomainPack = { id: string; name: string; description: string; standingRules: string[]; denyFields: string[]; tools: ToolEntry[] };
