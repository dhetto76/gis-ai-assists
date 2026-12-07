import path from 'node:path';

const asBool = (value: string | undefined, fallback = false) => value == null ? fallback : /^(1|true|yes)$/i.test(value);
const asInt = (value: string | undefined, fallback: number) => value && Number.isFinite(Number(value)) ? Number(value) : fallback;
const asList = (value: string | undefined) => (value || '').split(',').map((v) => v.trim()).filter(Boolean);

export const config = {
  port: asInt(process.env.PORT, 4310),
  machine: process.env.GIS_MACHINE_ID || 'GIS-01',
  user: process.env.GIS_USER || process.env.USERNAME || 'Analyst',
  version: '0.2.0',
  /** Full path of the Git executable used for every Git command. */
  git: process.env.GIS_AI_GIT || 'C:\\Apps\\PortableGit\\bin\\git.exe',
  dataDir: path.resolve(process.env.GIS_AI_DATA_DIR || './data'),
  /** Local folder where this machine's GIS runner writes run folders (each with manifest.json). */
  runsDir: path.resolve(process.env.GIS_AI_RUNS_DIR || './runs'),
  relay: { enabled: asBool(process.env.GIS_AI_RELAY_ENABLED), server: process.env.GIS_AI_RELAY_SERVER || 'https://ntfy.sh', topic: process.env.GIS_AI_RELAY_TOPIC || '' },
  syncInterval: asInt(process.env.GIS_AI_SYNC_INTERVAL_MS, 180_000),
  /** Two-way Git sync of the data folder: every change is committed and pushed; the app also pulls on this interval. */
  gitSync: { enabled: asBool(process.env.GIS_AI_GIT_SYNC, true), interval: asInt(process.env.GIS_AI_DATA_SYNC_MS, 60_000) },
  /** Read-only catalogue tools may run without a click. Writes always need a person. */
  autoApprove: { enabled: asBool(process.env.GIS_AI_AUTO_APPROVE), tools: asList(process.env.GIS_AI_AUTO_APPROVE_TOOLS || 'qc.inspect,qc.recheck,gp.describe,migration.validate,migration.reconcile') },
  host: { command: process.env.GIS_AI_HOST_COMMAND || 'claude', args: (process.env.GIS_AI_HOST_ARGS || '-p,/gis-ai-inbox').split(','), timeout: asInt(process.env.GIS_AI_ROUND_TIMEOUT_MS, 3_600_000),
    /**
     * Passed as --allowedTools: the only things the unattended round may do without a person. Given on the
     * command line because a project's .claude/settings.json is ignored until the folder is trusted interactively.
     */
    allowedTools: asList(process.env.GIS_AI_HOST_ALLOWED_TOOLS || 'Bash(npm run cli -- inbox),Bash(npm run cli -- evidence *),Bash(npm run cli -- reply *),Edit(/logs/replies/**)') },
};
