import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { STATUS_CHANGES, statusRefusal, store, type RequestView, type StatusVerb } from './store.js';
import { packs, findPack, packForRequest } from './packs.js';
import { scrubSecrets } from './security.js';
import { idleLimit, publish, subscribe, type HostSignal, type SignalDetail } from './relay.js';
import { actionRecord } from './actions.js';
import { adapter, ArcpyAdapter, ConnectionError } from './adapter.js';
import { autoApproveSweep, cancelDependents, executeAction } from './runner.js';
import { publishRuns } from './runs.js';
import { syncData } from './git-sync.js';
import { appLockPath, takeLock } from './instance-lock.js';
import { readFileSync, unlinkSync } from 'node:fs';
import { categorize, ReplySchema, RequestSchema, RequestStatusSchema, subCategoryFor, type Action, type Release } from './model.js';
import { GIS_SUB_CATEGORIES } from '../src/sub-categories.js';
import { installRelease, latestTagRelease, restartApp } from './self-update.js';
import { isEnterpriseWrite, versionAtLeast } from './actions.js';
import { defaultConnection, parseConnection, withDefaultConnection } from './default-connection.js';
import { connectionStatus } from './connection-status.js';
import { allowedFolders, isInside, isLocalUi, localDrives } from './allowed-folders.js';
import { autoApprove } from './auto-approve.js';
import { openInExplorer } from './open-path.js';
import { checkScreenshots, saveScreenshot, screenshotPath, SCREENSHOT_NAME } from './screenshots.js';
import { ATTACHMENT_NAME, attachmentPath, checkAttachments, saveAttachment } from './attachments.js';

// One copy of the app per data folder: two would sync the same Git folder at once (leaving stale Git locks that stop
// every later sync) and run each approved action twice.
const appLock = await takeLock(appLockPath(config.dataDir), `http://localhost:${config.port}`);
if ('holder' in appLock) {
  console.error(`GIS AI Assist is already running on this machine (process ${appLock.holder.pid}${appLock.holder.since ? `, started ${appLock.holder.since}` : ''}) with the same data folder.`);
  console.error(`Use that copy${appLock.holder.note ? ` at ${appLock.holder.note}` : ''}, or close its window first. This copy will not start.`);
  process.exit(1);
}
process.on('exit', () => { try { if (readFileSync(appLockPath(config.dataDir), 'utf8').split('\n')[0] === String(process.pid)) unlinkSync(appLockPath(config.dataDir)); } catch { /* already gone */ } });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, () => process.exit(0));

const app = express(); const clients = new Set<express.Response>();
app.use(cors());
/** Pictures and files are larger than any other body, so only their upload routes take up to 12 MB (8 MB once decoded). */
const smallJson = express.json({ limit: '2mb' }); const uploadJson = express.json({ limit: '12mb' });
app.use((req, res, next) => (['/api/screenshots', '/api/attachments'].includes(req.path) ? uploadJson : smallJson)(req, res, next));
const broadcast = (event = 'change') => { for (const client of clients) client.write(`event: ${event}\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`); };

/**
 * Two-way Git sync of the data folder. Every local change is committed and pushed shortly after it happens,
 * and the app pulls on a timer; when a pull brings new data (e.g. an AI reply), open pages refresh.
 */
let syncTimer: NodeJS.Timeout | undefined;
/** The last sync, plus how many syncs in a row have failed and since when (shown on the page from two failures on). */
let lastSync: { at?: string; ok?: boolean; warnings: string[]; failures: number; failingSince?: string } = { warnings: [], failures: 0 };
const scheduleSync = (delay = 1500) => { if (!config.gitSync.enabled) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => void runSync(), delay); };
async function runSync() {
  const result = await syncData(config.dataDir, { message: `GIS AI Assist (${config.machine})`, machine: config.machine });
  const at = new Date().toISOString(); const failed = !result.ok || result.warnings.length > 0;
  const wasShown = lastSync.failures >= 2;
  lastSync = { at, ok: result.ok, warnings: result.warnings, failures: failed ? lastSync.failures + 1 : 0, failingSince: failed ? lastSync.failingSince ?? at : undefined };
  for (const note of result.notes) console.log(`Sync: ${note}`);
  for (const warning of result.warnings) console.warn(warning);
  if (result.pushed) await publish('ai-request'); // signal only once the data is on the remote
  if (result.pulled) broadcast();
  if (wasShown !== (lastSync.failures >= 2)) broadcast('host'); // the page shows or clears the sync problem
}
/** A local change: refresh open pages and share it. */
const emit = (event = 'change') => { broadcast(event); scheduleSync(); };
const asyncRoute = (fn: express.RequestHandler): express.RequestHandler => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Releases come from two places: records in the synced data folder (written by the AI host when it builds one) and
 * v<version> tags on GitHub, checked from this machine's app folder (finds releases that have no record).
 */
let tagRelease: Release | undefined; let lastCheck: { at?: string; error?: string } = {};
const knownReleases = async () => [...await store.releases().catch(() => [] as Release[]), ...(tagRelease ? [tagRelease] : [])];
/** The newest release this machine is not on yet, if any. A record wins over a tag for the same version (it has the better summary). */
const availableRelease = async () => (await knownReleases()).filter((r) => !versionAtLeast(config.version, r.version)).sort((a, b) => a.version === b.version ? (a.by === 'GitHub' ? 1 : -1) : versionAtLeast(a.version, b.version) ? -1 : 1)[0];
/** Pulls the data folder (release records) and asks GitHub for tags. Never throws; the error is kept for the page. */
async function checkForUpdates() {
  if (config.gitSync.enabled) { clearTimeout(syncTimer); await runSync().catch(() => undefined); }
  try {
    const found = await latestTagRelease();
    tagRelease = found && { ...found, uid: randomUUID(), files: [], by: 'GitHub', machine: '-' };
    lastCheck = { at: new Date().toISOString() };
  } catch (error) { lastCheck = { at: new Date().toISOString(), error: `Could not reach GitHub: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}` }; }
  broadcast();
  return { current: config.version, release: await availableRelease(), checkedAt: lastCheck.at, error: lastCheck.error };
}
/** "Check for updates" in Settings › Updates. Installing is a separate click. */
app.post('/api/update/check', asyncRoute(async (_req, res) => res.json(await checkForUpdates())));
/**
 * What the AI host is doing, from its relay signals: idle (sent after every round, so also a heartbeat), answering or
 * building. Without the relay nothing is known. An idle host silent for longer than three checks counts as offline.
 */
let hostSignal: { signal: HostSignal; at: string; detail?: SignalDetail } | undefined;
function hostStatus() {
  if (!config.relay.enabled) return { state: 'unknown' as const };
  if (!hostSignal) return { state: 'unknown' as const };
  const state = ({ 'host-idle': 'idle', 'host-answering': 'answering', 'host-building': 'building' } as const)[hostSignal.signal];
  // The host sends nothing during a round or a build, and either can take up to its time limit; an idle host signals after every check.
  const quiet = Date.now() - Date.parse(hostSignal.at) > (state === 'building' ? config.develop.timeout + 15 * 60_000 : state === 'answering' ? config.host.timeout + 5 * 60_000 : idleLimit(config.syncInterval));
  return { state: quiet ? 'offline' as const : state, since: hostSignal.at, ...(quiet ? {} : hostSignal.detail ?? {}) };
}

/** After an update is installed: push the records first, so every machine sees it, then restart on the new code. */
const restartAfterUpdate = (version: string) => setTimeout(() => void (async () => { if (config.gitSync.enabled) { clearTimeout(syncTimer); await runSync().catch(() => undefined); } await restartApp(`Updated to ${version}.`); })(), 500);
/** Why the default connection does not open, when that is known. */
const connectionProblem = () => { const c = defaultConnection.current(); const check = c && connectionStatus.get(c); return check && !check.ok ? check.message : undefined; };
app.get('/api/health', asyncRoute(async (req, res) => res.json({ ok: true, canOpenPaths: process.platform === 'win32' && isLocalUi(req), release: await availableRelease(), version: config.version, machine: config.machine, user: config.user, relay: config.relay.enabled ? 'connected' : 'fallback', host: hostStatus(), updateCheck: lastCheck, autoApprove: autoApprove.current(),allowedFolders: allowedFolders.effective().length, defaultConnection: defaultConnection.current(), connectionProblem: connectionProblem(), sync: { enabled: config.gitSync.enabled, ...lastSync } })));

/** Installs a release from the 'Update available' banner or Settings › Updates, after a person confirms it. */
app.post('/api/update', asyncRoute(async (req, res) => {
  const version = String(req.body.version || ''); const release = (await knownReleases()).find((r) => r.version === version);
  if (!release) return res.status(404).json({ error: `Release ${version} is not known on this machine yet.` });
  const done = await installRelease(version); res.json(done); restartAfterUpdate(version);
}));
/**
 * This machine's allowed folders. Anyone may look; only a person in this machine's own app may change them
 * (adding needs ALLOW typed). No action, reply, request thread or update goes through these routes.
 */
const foldersView = async (req: express.Request) => ({ ...allowedFolders.state(), drives: await localDrives(), canEdit: isLocalUi(req), machine: config.machine });
const localOnly = (req: express.Request, res: express.Response, what = 'Allowed folders') => { if (isLocalUi(req)) return true; res.status(403).json({ error: `${what} can be changed only in the app on ${config.machine} itself (http://localhost:${config.port}).` }); return false; };
/** A file or folder path clicked in the page: shown in Windows Explorer here, so only for the app opened on this machine itself. */
app.post('/api/open-path', asyncRoute(async (req, res) => {
  if (!isLocalUi(req)) return res.status(403).json({ error: `Files open only in the app on ${config.machine} itself (http://localhost:${config.port}).` });
  res.json(await openInExplorer(String(req.body.path ?? '')));
}));
app.get('/api/allowed-folders', asyncRoute(async (req, res) => res.json(await foldersView(req))));
app.post('/api/allowed-folders', asyncRoute(async (req, res) => {
  if (!localOnly(req, res)) return;
  if (req.body.confirmation !== 'ALLOW') return res.status(400).json({ error: 'Type ALLOW to let approved actions use this folder.' });
  await allowedFolders.add(String(req.body.path || ''), config.user); console.log(`Allowed folders: ${config.user} added ${req.body.path}.`); res.json(await foldersView(req));
}));
app.post('/api/allowed-folders/remove', asyncRoute(async (req, res) => {
  if (!localOnly(req, res)) return;
  await allowedFolders.remove(String(req.body.path || ''), config.user); console.log(`Allowed folders: ${config.user} removed ${req.body.path}.`); res.json(await foldersView(req));
}));
/**
 * Auto-approve on this machine: on/off, which tools (reads and writes), and whether enterprise (.sde) edits are
 * included. Anyone may look; only a person in this machine's own app may change it. Turning it on starts waiting
 * eligible actions at once.
 */
const autoApproveView = (req: express.Request) => ({ ...autoApprove.state(), canEdit: isLocalUi(req), machine: config.machine, maxPerRequest: config.autoApprove.maxPerRequest });
app.get('/api/auto-approve', (req, res) => res.json(autoApproveView(req)));
app.post('/api/auto-approve', asyncRoute(async (req, res) => {
  if (!localOnly(req, res, 'Auto-approve')) return;
  const state = await autoApprove.set({ enabled: req.body.enabled, tools: req.body.tools, enterpriseWrites: req.body.enterpriseWrites, scriptWrites: req.body.scriptWrites }, config.user);
  console.log(`Auto-approve: ${config.user} turned it ${state.enabled ? `on (${state.tools.join(', ') || 'no tools'}${state.scriptWrites ? '; script files' : ''}${state.enterpriseWrites ? '; enterprise edits included' : ''})` : 'off'}.`);
  broadcast('host'); res.json(autoApproveView(req)); // 'host' makes open pages re-read /api/health (sidebar label)
  if (state.enabled) void autoApproveSweep(emit).catch((e) => console.error('Auto-approve sweep failed', e));
}));
/**
 * The default workspace and version for GIS actions on this machine. Anyone may look; only a person in this machine's
 * own app may change it. `allowed` says whether the allowed folders cover it (if not, actions on it are refused).
 */
const defaultConnectionView = (req: express.Request) => { const state = defaultConnection.state(); const ws = state.connection?.workspace;
  return { ...state, allowed: !ws || allowedFolders.effective().some((f) => isInside(ws, f)), canEdit: isLocalUi(req), machine: config.machine, check: state.connection && connectionStatus.get(state.connection) }; };
/** Opens a connection with ArcGIS Pro and remembers the outcome. An error that says nothing about the connection (no licence, folder not allowed) is thrown. */
async function testConnection(target: { workspace: string; version: string }) {
  try {
    const found = await new ArcpyAdapter().check(target);
    return connectionStatus.good(target, found.version.toLowerCase() === target.version.toLowerCase() ? `Connection works${found.versions.length ? `, version ${found.version}` : ''}.` : `Connection works. ${target.version} is ${found.version} there.`, found.versions);
  } catch (error) { if (error instanceof ConnectionError) return connectionStatus.bad(target, error.message, error.versions); throw error; }
}
app.post('/api/default-connection/test', asyncRoute(async (req, res) => {
  if (!localOnly(req, res, 'The default connection')) return;
  const check = await testConnection(parseConnection({ workspace: req.body.workspace, version: req.body.version }));
  console.log(`Connection test: ${check.message}`); broadcast('host'); res.json(check);
  if (check.ok) void autoApproveSweep(emit).catch((e) => console.error('Auto-approve sweep failed', e)); // actions held back by it
}));
app.get('/api/default-connection', (req, res) => res.json(defaultConnectionView(req)));
app.post('/api/default-connection', asyncRoute(async (req, res) => {
  if (!localOnly(req, res, 'The default connection')) return;
  const { connection } = await defaultConnection.set({ workspace: req.body.workspace, version: req.body.version }, config.user);
  console.log(`Default connection: ${config.user} set ${connection!.workspace} @ ${connection!.version}.`);
  broadcast('host'); res.json(defaultConnectionView(req));
  void autoApproveSweep(emit).catch((e) => console.error('Auto-approve sweep failed', e)); // actions that waited for a workspace
}));
app.post('/api/default-connection/clear', asyncRoute(async (req, res) => {
  if (!localOnly(req, res, 'The default connection')) return;
  await defaultConnection.clear(); console.log(`Default connection: ${config.user} cleared it.`); broadcast('host'); res.json(defaultConnectionView(req));
}));
/**
 * Pictures pasted or attached in the app. Uploaded first, then named in the request or follow-up that sends them.
 * A page from another website may not upload; the file's own bytes must be PNG, JPEG, GIF or WebP.
 */
const sameSite = (req: express.Request) => { const origin = req.headers.origin; if (!origin) return true; try { return new URL(origin).host === req.headers.host; } catch { return false; } };
app.post('/api/screenshots', asyncRoute(async (req, res) => {
  if (!sameSite(req)) return res.status(403).json({ error: 'Pictures can be attached only from this app.' });
  res.status(201).json({ name: await saveScreenshot(String(req.body?.dataUrl || '')) });
}));
app.get('/api/screenshots/:name', (req, res) => {
  const name = String(req.params.name); if (!SCREENSHOT_NAME.test(name) || !name.includes('.')) return res.status(404).json({ error: 'Picture not found' });
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'private, max-age=86400, immutable' });
  res.sendFile(screenshotPath(name), (error) => { if (error && !res.headersSent) res.status(404).json({ error: 'Picture not found' }); });
});
/** Text files (.txt, .csv), uploaded the same way. Always served as plain text, so nothing in one can run in the page. */
app.post('/api/attachments', asyncRoute(async (req, res) => {
  if (!sameSite(req)) return res.status(403).json({ error: 'Files can be attached only from this app.' });
  res.status(201).json({ name: await saveAttachment(String(req.body?.name || ''), String(req.body?.dataUrl || '')) });
}));
app.get('/api/attachments/:name', (req, res) => {
  const name = String(req.params.name); if (!ATTACHMENT_NAME.test(name)) return res.status(404).json({ error: 'File not found' });
  res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'private, max-age=86400, immutable' });
  res.sendFile(attachmentPath(name), (error) => { if (error && !res.headersSent) res.status(404).json({ error: 'File not found' }); });
});
app.get('/api/packs',(_req, res) => res.json(packs.map((p) => ({ ...p, tools: p.tools.map(({ parameters: _parameters, requiredEntities: _required, ...tool }) => tool) }))));
app.get('/api/requests', asyncRoute(async (_req, res) => res.json(await store.view())));
app.get('/api/events', (req, res) => { res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.flushHeaders(); res.write(`event: ready\ndata: {}\n\n`); clients.add(res); req.on('close', () => clients.delete(res)); });

app.post('/api/requests', asyncRoute(async (req, res) => {
  const pack = packForRequest(req.body.pack); if (!pack) return res.status(400).json({ error: 'Unknown domain pack' });
  let chosen: ReturnType<typeof categorize>;
  try { chosen = categorize(req.body.category ?? req.body.snapshot?.category, req.body.source, req.body.snapshot || {}); } catch { return res.status(400).json({ error: 'Category must be general or gis' }); }
  let subCategory: string | undefined;
  try { subCategory = subCategoryFor(chosen.snapshot.category, req.body.subCategory); } catch { return res.status(400).json({ error: `Sub category must be one of: ${GIS_SUB_CATEGORIES.join('; ')}` }); }
  const now = new Date().toISOString(); const captured = await adapter.capture(chosen.source, withDefaultConnection(chosen.snapshot));
  const scopeTag = String(req.body.scopeTag || '').trim() || undefined; const screenshots = await checkScreenshots(req.body.screenshots); const files = await checkAttachments(req.body.files);
  const record = RequestSchema.parse({ id: await store.nextId('AI'), uid: randomUUID(), pack: pack.id, source: chosen.source, question: req.body.question, scopeTag, subCategory,
    snapshot: scrubSecrets(captured, pack.denyFields), screenshots, files, state: 'waiting-ai', waitingReason: 'New request', createdBy: config.user, createdAt: now, machine: config.machine, toolVersion: config.version });
  await store.append('requests', record); const relay = await publish('ai-request'); emit(); res.status(201).json({ record, relay });
}));

/**
 * Close, reopen, archive or restore a request. A closed request takes no follow-ups or approvals and the AI leaves it
 * alone; reopening sends it back to where it was. Archiving also closes it and hides it from the normal list.
 * Nothing is deleted: each change is a record in data/status, so every machine sees it and the history stays.
 */
const changeStatus = async (request: RequestView, verb: StatusVerb, note: string) => {
  const change = STATUS_CHANGES[verb];
  await store.append('status', RequestStatusSchema.parse({ uid: randomUUID(), requestUid: request.uid, change, note, by: config.user, at: new Date().toISOString(), machine: config.machine, toolVersion: config.version }));
  console.log(`${request.id}: ${change} by ${config.user}${note ? ` (${note})` : ''}.`);
};
const statusNote = (value: unknown) => String(value || '').trim().slice(0, 2000);
for (const verb of Object.keys(STATUS_CHANGES) as StatusVerb[]) app.post(`/api/requests/:uid/${verb}`, asyncRoute(async (req, res) => {
  const request = (await store.view()).find((r) => r.uid === req.params.uid); if (!request) return res.status(404).json({ error: 'Request not found' });
  const refused = statusRefusal(verb, request); if (refused) return res.status(400).json({ error: refused });
  await changeStatus(request, verb, statusNote(req.body?.note));
  emit(); res.json((await store.view()).find((r) => r.uid === request.uid));
}));

/**
 * The same change for several requests at once (the ticked rows of the list). A request that cannot take it, for example
 * because another machine closed it meanwhile, is skipped with the reason; the others still change.
 */
app.post('/api/requests/status', asyncRoute(async (req, res) => {
  const { verb, uids } = req.body ?? {};
  if (typeof verb !== 'string' || !Object.hasOwn(STATUS_CHANGES, verb)) return res.status(400).json({ error: 'Status must be close, reopen, archive or restore.' });
  if (!Array.isArray(uids) || !uids.length || !uids.every((u) => typeof u === 'string')) return res.status(400).json({ error: 'Select at least one request.' });
  const note = statusNote(req.body.note); const requests = await store.view();
  const changed: string[] = []; const skipped: { id: string; reason: string }[] = [];
  try {
    for (const uid of new Set<string>(uids)) {
      const request = requests.find((r) => r.uid === uid); const refused = request ? statusRefusal(verb as StatusVerb, request) : 'Request not found';
      if (!request || refused) { skipped.push({ id: request?.id || uid, reason: refused! }); continue; }
      await changeStatus(request, verb as StatusVerb, note); changed.push(request.id);
    }
  } finally { if (changed.length) emit(); }
  res.json({ changed, skipped });
}));

/** A follow-up from the asker. It is added to the thread and the request goes back to the AI. */
app.post('/api/requests/:uid/messages', asyncRoute(async (req, res) => {
  const request = (await store.view()).find((r) => r.uid === req.params.uid); if (!request) return res.status(404).json({ error: 'Request not found' });
  if (request.state === 'closed') return res.status(400).json({ error: 'This request is closed. Start a new request instead.' });
  const text = String(req.body.text || '').trim(); const screenshots = await checkScreenshots(req.body.screenshots); const files = await checkAttachments(req.body.files);
  if (!text && !screenshots.length && !files.length) return res.status(400).json({ error: 'Write a message or attach a picture or file first.' });
  if (text.length > 10000) return res.status(400).json({ error: 'The message is too long (10,000 characters at most).' });
  const message = text ? scrubSecrets(text, findPack(request.pack)?.denyFields || []) as string : '';
  const conclusion = message || `(${[[screenshots.length, 'picture'], [files.length, 'file']].filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`).join(' and ')} attached)`;
  const reply = ReplySchema.parse({ uid: randomUUID(), to: request.uid, sections: { conclusion, evidence: [] }, message: message || undefined, screenshots, files,
    version: config.version, via: 'person', by: config.user, at: new Date().toISOString(), machine: config.machine });
  await store.append('replies', reply);
  if (!config.gitSync.enabled) await publish('ai-request'); // with Git sync on, the signal goes out once the push lands
  emit(); res.status(201).json(reply);
}));

const findAction = async (uid: string, aid: string) => {
  const request = (await store.view()).find((r) => r.uid === uid);
  const action = request?.replies.flatMap((reply) => reply.actions).find((a) => a.aid === aid) as Action | undefined;
  return { request, action };
};

/** Manual approval: runs on the workspace/version chosen in the app. */
app.post('/api/requests/:uid/actions/:aid/approve', asyncRoute(async (req, res) => {
  const { request, action } = await findAction(String(req.params.uid), String(req.params.aid));
  if (!request) return res.status(404).json({ error: 'Request not found' }); if (!action) return res.status(404).json({ error: 'Action not found' });
  if (request.closed) return res.status(400).json({ error: `${request.id} is closed. Reopen it to approve its actions.` });
  // Only edits to enterprise data ask for more than a click: a ticked box. Other writes are approved like reads.
  if (isEnterpriseWrite(action, String(req.body.workspace ?? '')) && req.body.confirmEnterprise !== true) return res.status(400).json({ error: 'Tick the box to confirm this edit to enterprise (.sde) data.' });
  const record = await executeAction(request, action, { workspace: req.body.workspace, version: req.body.version }, { approval: 'manual', workspaceSource: 'chosen' }, emit);
  if (action.type === 'update' && record.state === 'done') restartAfterUpdate(action.version);
  void autoApproveSweep(emit);
  res.status(record.state === 'done' ? 200 : 500).json(record);
}));

app.post('/api/requests/:uid/actions/:aid/reject', asyncRoute(async (req, res) => {
  const note = String(req.body.reason || '').trim(); if (!note) return res.status(400).json({ error: 'A rejection reason is required.' });
  const record = actionRecord(String(req.params.uid), String(req.params.aid), 'rejected', note); await store.append('actions', record);
  await cancelDependents(String(req.params.uid)); await publish('ai-request'); emit(); res.json(record);
}));

app.get('/api/requests/:uid/evidence', asyncRoute(async (req, res) => {
  const request = (await store.view()).find((r) => r.uid === req.params.uid || r.id === req.params.uid); if (!request) return res.status(404).json({ error: 'Request not found' });
  res.json({ id: request.id, requester: { workspace: request.snapshot.workspace, version: request.snapshot.version }, evidence: request.evidence });
}));

/** Defaults to all machines; `?machine=` filters and the response says so, so the UI can show a banner. */
app.get('/api/dashboard', asyncRoute(async (req, res) => {
  const all = await store.view(); const machine = typeof req.query.machine === 'string' && req.query.machine && req.query.machine !== 'all' ? req.query.machine : null;
  const rows = machine ? all.filter((r) => r.machine === machine || r.actionRecords.some((a) => a.machine === machine)) : all;
  const runs = await store.runs(); const machines = [...new Set([...all.map((r) => r.machine), ...runs.map((r) => r.producedBy)])].sort();
  const states = Object.fromEntries(['waiting-ai', 'waiting-user', 'running', 'closed'].map((s) => [s, rows.filter((r) => r.state === s).length]));
  res.json({ filtered: machine, machines, total: rows.length, totalAllMachines: all.length, states, actionCount: rows.reduce((n, r) => n + r.actionRecords.length, 0), runCount: (machine ? runs.filter((r) => r.producedBy === machine) : runs).length });
}));

/** index.html is always checked with the server, so a reload after an update gets the new page; its scripts have hashed names. */
const noCache = (res: express.Response) => res.set('Cache-Control', 'no-cache');
app.use(express.static(path.resolve('dist'), { setHeaders: (res, file) => { if (path.basename(file) === 'index.html') noCache(res); } }));
app.use((req, res, next) => { if (req.method !== 'GET' || req.path.startsWith('/api/')) return next(); noCache(res); res.sendFile(path.resolve('dist/index.html')); });
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => { const message = error instanceof Error ? error.message : 'Unexpected error'; console.error(error); res.status(400).json({ error: message }); });

await store.init();
const sweep = async () => {
  const outcomes = await publishRuns(store).catch(() => []);
  for (const o of outcomes.filter((o) => o.outcome.startsWith('skipped-other') || o.outcome === 'skipped-published-by-other')) console.warn(`Run ${o.runTag} not published: ${o.detail}`);
  await autoApproveSweep(emit).catch((e) => console.error('Auto-approve sweep failed', e));
};
setInterval(() => void sweep(), Math.min(config.syncInterval, 60_000)); void sweep();
if (config.gitSync.enabled) { setInterval(() => scheduleSync(0), config.gitSync.interval); scheduleSync(0); }
// Relay signals: replies are pulled the moment the AI host says they are pushed, not on the next sync timer; host
// status is shown on waiting requests. The last 30 minutes are replayed at start-up so the status is known at once.
// A host signal with detail (request ids, version) is sent right after its plain twin, in the same second: the plain one
// must not wipe the detail. The replay covers a whole build (its time limit), so a page opened mid-build knows about it.
void subscribe((signal, at, detail) => {
  if (signal === 'ai-reply') scheduleSync(0);
  else if (signal.startsWith('host-') && (!hostSignal || at >= hostSignal.at)) {
    if (!detail && hostSignal?.signal === signal && hostSignal.at === at && hostSignal.detail) return;
    hostSignal = { signal: signal as HostSignal, at, ...(detail ? { detail } : {}) }; broadcast('host');
  }
}, new AbortController().signal, { since: `${Math.ceil(config.develop.timeout / 60_000) + 15}m` });
// GitHub is asked for new versions shortly after start and then every few hours (GIS_AI_UPDATE_CHECK_MS, 0 = only on request).
if (config.updateCheckInterval > 0) { setTimeout(() => void checkForUpdates(), 30_000); setInterval(() => void checkForUpdates(), config.updateCheckInterval); }
// The default connection is tested once at start, so a broken one shows in Settings before an action needs it.
setTimeout(() => { const c = defaultConnection.current(); if (c) void testConnection(c).then((check) => { if (!check.ok) console.warn(`Default connection: ${check.message}`); broadcast('host'); }).catch((e) => console.warn(`Default connection could not be tested: ${e instanceof Error ? e.message : e}`)); }, 5_000);
app.listen(config.port, () => console.log(`GIS AI Assist ${config.version} listening on http://localhost:${config.port}${autoApprove.current().enabled ? ` (auto-approve: ${autoApprove.current().tools.join(', ')})` : ''}`));
