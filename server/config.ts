import path from 'node:path';

const asBool = (value: string | undefined, fallback = false) => value == null ? fallback : /^(1|true|yes)$/i.test(value);
const asInt = (value: string | undefined, fallback: number) => value && Number.isFinite(Number(value)) ? Number(value) : fallback;
const asNumber = (value: string | undefined, fallback: number) => value && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
const asList =(value: string | undefined, separator = ',') => (value || '').split(separator).map((v) => v.trim()).filter(Boolean);
/**
 * A Claude Code permission path for a folder: /rel/** inside the app folder (relative to the project), else
 * //abs/** (on Windows D:\x becomes //d/x).
 */
export const permissionPath = (folder: string, cwd = process.cwd()) => {
  const rel = path.relative(cwd, folder);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return `/${rel.split(path.sep).join('/')}/**`;
  const abs = path.resolve(folder).split(path.sep).join('/').replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`);
  return `/${abs.startsWith('/') ? abs : `/${abs}`}/**`;
};
const dataDir = path.resolve(process.env.GIS_AI_DATA_DIR || './data');

export const config = {
  port: asInt(process.env.PORT, 4310),
  machine: process.env.GIS_MACHINE_ID || 'GIS-01',
  user: process.env.GIS_USER || process.env.USERNAME || 'Analyst',
  version: '0.4.35',
  /** Full path of the Git executable used for every Git command. */
  git: process.env.GIS_AI_GIT || 'C:\\Apps\\PortableGit\\bin\\git.exe',
  dataDir,
  /** Local folder where this machine's GIS runner writes run folders (each with manifest.json). */
  runsDir: path.resolve(process.env.GIS_AI_RUNS_DIR || './runs'),
  relay: { enabled: asBool(process.env.GIS_AI_RELAY_ENABLED), server: process.env.GIS_AI_RELAY_SERVER || 'https://ntfy.sh', topic: process.env.GIS_AI_RELAY_TOPIC || '' },
  syncInterval: asInt(process.env.GIS_AI_SYNC_INTERVAL_MS, 180_000),
  /** How often the app asks GitHub for a newer version (release tags). 0 = only when someone clicks "Check for updates". */
  updateCheckInterval: asInt(process.env.GIS_AI_UPDATE_CHECK_MS, 6 * 3_600_000),
  /** Two-way Git sync of the data folder: every change is committed and pushed; the app also pulls on this interval. */
  gitSync: { enabled: asBool(process.env.GIS_AI_GIT_SYNC, true), interval: asInt(process.env.GIS_AI_DATA_SYNC_MS, 60_000) },
  /**
   * Catalogue tools that may run without a click; enterprise (.sde) writes only with enterpriseWrites. These are the
   * starting values; once someone changes auto-approve in Settings, the choice saved in autoApproveFile is used instead.
   */
  autoApprove: { enabled: asBool(process.env.GIS_AI_AUTO_APPROVE), tools: asList(process.env.GIS_AI_AUTO_APPROVE_TOOLS || 'qc.inspect,qc.recheck,gp.describe,migration.validate,migration.reconcile,fs.list,fs.read,gis.query'), enterpriseWrites: asBool(process.env.GIS_AI_AUTO_APPROVE_ENTERPRISE_WRITES),
    /** fs.write on script/code files runs without a click (other files still wait for a person). On unless set to false. */
    scriptWrites: asBool(process.env.GIS_AI_AUTO_APPROVE_SCRIPT_WRITES, true),
    /** At most this many actions are auto-approved on one request; after that each one waits for a person. Counted since a person last sent a follow-up or approved by hand. Bounds the AI's investigation loop. Script-file writes (scriptWrites) are not counted or held back. */
    maxPerRequest: asInt(process.env.GIS_AI_AUTO_APPROVE_MAX_PER_REQUEST, 15) },
  /** Local file holding the auto-approve choice made in the app's Settings › Auto-approve. Never synced. */
  autoApproveFile: path.resolve(process.env.GIS_AI_AUTO_APPROVE_FILE || './auto-approve.local'),
  /**
   * Folders on THIS machine that approved file and GIS actions may touch (semicolon-separated). Files are read and
   * written only inside them, and every gis.* workspace (.gdb / .sde) and dataset path must be inside them. Empty = none.
   */
  allowedFolders: asList(process.env.GIS_AI_ALLOWED_FOLDERS, ';').map((f) => path.resolve(f)),
  /** Local file holding the folders a person added in the app's "Allowed folders" panel (added to the list above). Never synced. */
  allowedFoldersFile: path.resolve(process.env.GIS_AI_ALLOWED_FOLDERS_FILE || './allowed-folders.local'),
  /** Local file holding the workspace and version chosen in Settings › Default connection. Never synced. */
  defaultConnectionFile: path.resolve(process.env.GIS_AI_DEFAULT_CONNECTION_FILE || './default-connection.local'),
  /** ArcGIS Pro's Python, used to run gis.* actions on this machine. */
  arcpy: { python: process.env.GIS_AI_ARCPY_PYTHON || 'C:\\Program Files\\ArcGIS\\Pro\\bin\\Python\\envs\\arcgispro-py3\\python.exe', timeout: asInt(process.env.GIS_AI_ARCPY_TIMEOUT_MS, 1_800_000) },
  /** Python used for py.run (plain Python, no workspace). Defaults to ArcGIS Pro's Python, which every GIS machine has. */
  python: process.env.GIS_AI_PYTHON || process.env.GIS_AI_ARCPY_PYTHON || 'C:\\Program Files\\ArcGIS\\Pro\\bin\\Python\\envs\\arcgispro-py3\\python.exe',
  host: { command: process.env.GIS_AI_HOST_COMMAND || 'claude', args: (process.env.GIS_AI_HOST_ARGS || '-p,/gis-ai-inbox').split(','), timeout: asInt(process.env.GIS_AI_ROUND_TIMEOUT_MS, 3_600_000),
    /**
     * Passed as --allowedTools: the only things the unattended round may do without a person. Given on the
     * command line because a project's .claude/settings.json is ignored until the folder is trusted interactively.
     */
    allowedTools: asList(process.env.GIS_AI_HOST_ALLOWED_TOOLS || 'Bash(npm run cli -- inbox),Bash(npm run cli -- evidence *),Bash(npm run cli -- reply *),Edit(/logs/replies/**),Edit(/logs/develop/**)').concat(
      // Pictures and text files the asker attached (npm run cli -- inbox lists them under "pictures" and "attachments"): the round may read them, nothing else.
      process.env.GIS_AI_HOST_ALLOWED_TOOLS ? [] : ['screenshots', 'attachments'].map((folder) => `Read(${permissionPath(path.join(dataDir, folder))})`)),
    /** Before each round the host fast-forwards its own code to origin/main and restarts if it changed (only when on main with no local edits). */
    autoPull: asBool(process.env.GIS_AI_HOST_AUTO_PULL, true),
    /** A round stops at this cost in US dollars (Claude's --max-budget-usd). 0 = no limit. */
    roundBudget: asNumber(process.env.GIS_AI_ROUND_BUDGET_USD, 8),
    /** No new round once this host's rounds cost this much today; the requests wait until tomorrow. 0 = no daily limit. */
    dailyBudget: asNumber(process.env.GIS_AI_DAILY_BUDGET_USD, 0),
    /** A request whose round failed (API or network error) is tried again at the next checks, at most this many times. */
    retries: asInt(process.env.GIS_AI_ROUND_RETRIES, 5) },
  /**
   * Development rounds: when the inbox round asks for new functionality (logs/develop/<id>.json), the host builds it
   * in a separate worktree, tests and builds it itself, then tags and pushes a release to main. A person still
   * approves installing it on each machine.
   */
  develop: { enabled: asBool(process.env.GIS_AI_DEVELOP, true), timeout: asInt(process.env.GIS_AI_DEVELOP_TIMEOUT_MS, 3_600_000), branch: process.env.GIS_AI_RELEASE_BRANCH || 'main',
    /** What the development round may do, inside its worktree only. No git commit/push, no npm install: the host does those. */
    allowedTools: asList(process.env.GIS_AI_DEVELOP_ALLOWED_TOOLS || 'Read,Glob,Grep,Edit(/**),Bash(npm test),Bash(npm run test*),Bash(npm run build),Bash(npx tsc *),Bash(npx vitest *),Bash(git diff*),Bash(git status*),Bash(git log*)') },
};
