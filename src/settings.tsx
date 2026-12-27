import { useEffect, useState } from 'react';
import { Check, CircleAlert, Database, FolderOpen, HardDrive, RefreshCw, Settings as SettingsIcon, ShieldCheck, Sparkles, X, Zap } from 'lucide-react';
import { api } from './api';
import type { AllowedFolders, AutoApprove, ConnectionCheck, DefaultConnection, Health, Release } from './types';

/**
 * Settings for THIS machine, in one window opened from the machine name at the bottom of the sidebar (or from a
 * button where a setting is needed, e.g. an action card). Each setting is a section in SECTIONS below.
 *
 * Adding a machine-wide setting: write one section component and add it to SECTIONS. Never add a sidebar item for
 * it. Anything about a single request belongs in that request's thread or action card, not here.
 */
type SectionProps = { notify: (s: string) => void };
export type SectionId = 'folders' | 'connection' | 'auto-approve' | 'updates';
const SECTIONS: { id: SectionId; label: string; icon: React.ReactNode; Body: (p: SectionProps) => React.ReactElement }[] = [
  { id: 'folders', label: 'Allowed folders', icon: <FolderOpen size={16}/>, Body: AllowedFoldersSection },
  { id: 'connection', label: 'Default connection', icon: <Database size={16}/>, Body: DefaultConnectionSection },
  { id: 'auto-approve', label: 'Auto-approve', icon: <Zap size={16}/>, Body: AutoApproveSection },
  { id: 'updates', label: 'Updates', icon: <RefreshCw size={16}/>, Body: UpdatesSection },
];

export function SettingsPanel({ machine, initial = 'folders', onClose, notify }: { machine: string; initial?: SectionId; onClose: () => void; notify: (s: string) => void }) {
  const [current, setCurrent] = useState<SectionId>(initial);
  const section = SECTIONS.find((s) => s.id === current) ?? SECTIONS[0];
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.currentTarget === e.target) onClose(); }}><div className="modal settings-modal">
    <div className="modal-head"><div><span className="kicker">THIS MACHINE{machine ? ` · ${machine}` : ''}</span><h2><SettingsIcon size={18}/> Settings</h2><p>These settings apply to this machine only. The AI cannot change them.</p></div><button type="button" aria-label="Close settings" onClick={onClose}><X/></button></div>
    <div className="settings-body">
      <nav className="settings-nav" aria-label="Settings">{SECTIONS.map((s) => <button key={s.id} type="button" className={s.id === current ? 'active' : ''} aria-current={s.id === current ? 'page' : undefined} onClick={() => setCurrent(s.id)}>{s.icon}{s.label}</button>)}</nav>
      <section className="settings-section"><section.Body notify={notify}/></section>
    </div>
  </div></div>;
}

/**
 * This machine's allowed folders: the only places approved file and GIS actions may use. A person here adds a drive or
 * folder (typing ALLOW) or removes one; .env entries are shown read-only. Changes apply without a restart.
 */
function AllowedFoldersSection({ notify }: SectionProps) {
  const [data, setData] = useState<AllowedFolders>(); const [folder, setFolder] = useState(''); const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => { api.allowedFolders().then(setData).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the allowed folders')); }, []);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const add = async () => { setBusy(true); setError(''); try { setData(await api.allowFolder(folder.trim(), confirmation.trim())); notify(`${folder.trim()} is now allowed`); setFolder(''); setConfirmation(''); } catch (e) { setError(e instanceof Error ? e.message : 'Could not add the folder'); } finally { setBusy(false); } };
  const remove = async (path: string) => { if (!confirm(`Stop allowing ${path}? File and GIS actions there will be refused.`)) return; setBusy(true); setError(''); try { setData(await api.removeFolder(path)); notify(`${path} is no longer allowed`); } catch (e) { setError(e instanceof Error ? e.message : 'Could not remove the folder'); } finally { setBusy(false); } };
  const picks = (data?.drives || []).filter((d) => !data?.effective.some((f) => same(f, d)));
  return <div className="folders-section">
    <h3>Allowed folders</h3>
    <p className="section-intro">Approved file and GIS actions may use only these folders. Changes apply at once.</p>
    {data && !data.canEdit && <p className="form-warn"><CircleAlert size={13}/> View only. Change this list in the app on {data.machine} itself (localhost).</p>}
    <ul className="folder-list">
      {data && data.effective.length === 0 && <li className="folder-empty">No folders are allowed: every file and GIS action is refused.</li>}
      {data?.effective.map((f) => { const fromEnv = data.env.some((e) => same(e, f)); return <li key={f}><HardDrive size={15}/><code>{f}</code>{fromEnv ? <span className="folder-tag" title="Set by GIS_AI_ALLOWED_FOLDERS in this machine's .env">.env · read-only</span> : data.canEdit && <button className="reject" disabled={busy} onClick={() => void remove(f)}><X size={14}/> Remove</button>}</li>; })}
    </ul>
    {data?.canEdit && <>
      {picks.length > 0 && <div className="drive-picks"><small>Drives on this machine</small>{picks.map((d) => <button key={d} type="button" className={same(folder.trim(), d) ? 'picked' : ''} onClick={() => setFolder(d)}><HardDrive size={14}/>{d}</button>)}</div>}
      <label>Drive or folder <span>full path, e.g. C:\ or D:\GISData</span><input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="D:\GISData"/></label>
      <label>Type ALLOW to let approved actions read and write in this folder<input value={confirmation} onChange={(e) => setConfirmation(e.target.value)}/></label>
      <div className="section-actions"><button className="send" disabled={busy || !folder.trim() || confirmation.trim() !== 'ALLOW'} onClick={() => void add()}><Check size={17}/>{busy ? 'Saving…' : 'Allow folder'}</button></div>
    </>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
    <div className="privacy"><ShieldCheck size={18}/><p><b>Credential files (.env, .sde, keys) are never read, even inside an allowed folder.</b><span>Writes need a person's approval unless they are ticked in Settings › Auto-approve.</span></p></div>
  </div>;
}

/**
 * The .sde or .gdb and version GIS actions use on this machine when neither the action nor the request names one: it
 * fills in the approval form, new GIS requests and auto-approved actions. Saved on this machine only.
 */
const isGdb = (path: string) => /\.gdb["\\/]*$/i.test(path.trim());
function DefaultConnectionSection({ notify }: SectionProps) {
  const [data, setData] = useState<DefaultConnection>(); const [workspace, setWorkspace] = useState(''); const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [testing, setTesting] = useState(false); const [check, setCheck] = useState<ConnectionCheck>();
  const load = (d: DefaultConnection) => { setData(d); setCheck(d.check); setWorkspace(d.connection?.workspace ?? ''); setVersion(d.connection && !isGdb(d.connection.workspace) ? d.connection.version : ''); };
  useEffect(() => { api.defaultConnection().then(load).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the default connection')); }, []);
  const gdb = isGdb(workspace); const saved = data?.connection; const readOnly = !data?.canEdit || busy || testing;
  const changed = workspace.trim() !== (saved?.workspace ?? '') || (!gdb && version.trim() !== (saved?.version ?? ''));
  /** Opens the connection with ArcGIS Pro: says why it fails, and lists the versions it has. */
  const test = async (ws = workspace, ver = version) => {
    setTesting(true); setError(''); setCheck(undefined);
    try { setCheck(await api.testConnection(ws, ver)); } catch (e) { setError(e instanceof Error ? e.message : 'Could not test the connection'); } finally { setTesting(false); }
  };
  const save = () => run(() => api.setDefaultConnection(workspace, version), 'Default connection saved', () => test());
  const run = async (work: () => Promise<DefaultConnection>, done: string, then?: () => Promise<void>) => { setBusy(true); setError(''); try { load(await work()); notify(done); void then?.(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the default connection'); } finally { setBusy(false); } };
  return <div className="connection-section">
    <h3>Default connection</h3>
    <p className="section-intro">The geodatabase GIS actions use when the request does not name one. It is filled in for you when you approve, and auto-approved actions use it without asking.</p>
    {data && !data.canEdit && <p className="form-warn"><CircleAlert size={13}/> View only. Change it in the app on {data.machine} itself (localhost).</p>}
    <label>Connection file or geodatabase <span>full path to a .sde or .gdb</span><input value={workspace} disabled={readOnly} onChange={(e) => { setWorkspace(e.target.value); setCheck(undefined); }} placeholder="S:\GIS\Connections\water.sde"/></label>
    <label>Version {gdb && <span>not needed for a file geodatabase</span>}<input value={gdb ? '' : version} disabled={readOnly || gdb} onChange={(e) => { setVersion(e.target.value); setCheck((c) => c && { ...c, ok: true, message: '' }); }} placeholder={gdb ? '' : 'e.g. DIDIT.QC or Default'}/></label>
    {!gdb && !!check?.versions.length && <div className="drive-picks"><small>Versions on this connection</small>{check.versions.map((v) => <button key={v} type="button" disabled={readOnly} className={v.toLowerCase() === version.trim().toLowerCase() ? 'picked' : ''} onClick={() => { setVersion(v); setCheck({ ...check, ok: true, message: '' }); }}>{v}</button>)}</div>}
    {testing && <p className="field-note">Opening the connection with ArcGIS Pro. This can take up to a minute…</p>}
    {!testing && check?.message && (check.ok ? <p className="up-to-date"><Check size={15}/> {check.message}</p> : <p className="form-error"><CircleAlert size={15}/>{check.message}</p>)}
    {!gdb && /(^|\.)default$/i.test(version.trim()) && <p className="field-note">Reads work on Default. Edits to Default stay blocked, so choose a named version when you approve an edit.</p>}
    {saved && !data.allowed && <p className="form-warn"><CircleAlert size={13}/> This connection is outside the allowed folders, so actions on it are refused. Add its folder under Allowed folders.</p>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
    {data?.canEdit && <div className="section-actions">
      {saved && <button type="button" className="cancel" disabled={busy} onClick={() => void run(api.clearDefaultConnection, 'Default connection cleared')}>Clear</button>}
      <button type="button" className="cancel" disabled={readOnly || !workspace.trim() || (!gdb && !version.trim())} onClick={() => void test()}>{testing ? 'Testing…' : 'Test connection'}</button>
      <button type="button" className="send" disabled={readOnly || !changed || !workspace.trim() || (!gdb && !version.trim())} onClick={() => void save()}><Check size={17}/>{busy ? 'Saving…' : 'Save'}</button></div>}
  </div>;
}

/**
 * Auto-approve: one switch, which tools it covers (reads, and optionally writes), and whether writes may also edit
 * enterprise (.sde) data. Saved on this machine only, and only from its own app. App updates are never auto-approved.
 */
function AutoApproveSection({ notify }: SectionProps) {
  const [data, setData] = useState<AutoApprove>(); const [enabled, setEnabled] = useState(false); const [tools, setTools] = useState<string[]>([]);
  const [enterprise, setEnterprise] = useState(false); const [scripts, setScripts] = useState(true);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const load = (d: AutoApprove) => { setData(d); setEnabled(d.enabled); setTools(d.tools); setEnterprise(d.enterpriseWrites); setScripts(d.scriptWrites); };
  useEffect(() => { api.autoApprove().then(load).catch((e) => setError(e instanceof Error ? e.message : 'Could not load auto-approve')); }, []);
  const changed = !!data && (enabled !== data.enabled || enterprise !== data.enterpriseWrites || scripts !== data.scriptWrites || tools.length !== data.tools.length || tools.some((t) => !data.tools.includes(t)));
  const toggle = (name: string) => setTools((list) => list.includes(name) ? list.filter((t) => t !== name) : [...list, name]);
  const save = async () => {
    setBusy(true); setError('');
    try { const d = await api.setAutoApprove(enabled, tools, enterprise, scripts); load(d); notify(d.enabled ? `Auto-approve is on for ${d.tools.length} tool${d.tools.length === 1 ? '' : 's'}${d.scriptWrites ? ' and script files' : ''}${d.enterpriseWrites ? ', enterprise edits included' : ''}` : 'Auto-approve is off'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save auto-approve'); } finally { setBusy(false); }
  };
  const readOnly = !data?.canEdit || busy;
  const picks = (mode: 'read' | 'write') => { const list = (data?.eligible || []).filter((t) => t.mode === mode); return [...new Set(list.map((t) => t.pack))].map((g) =>
    <fieldset key={`${mode}-${g}`}><legend>{g}</legend>{list.filter((t) => t.pack === g).map((t) => <label key={t.name}><input type="checkbox" checked={tools.includes(t.name)} disabled={readOnly || !enabled} onChange={() => toggle(t.name)}/><span>{t.label}</span><code>{t.name}</code></label>)}</fieldset>); };
  const writesTicked = tools.some((t) => data?.eligible.find((e) => e.name === t)?.mode === 'write');
  return <div className="auto-approve-section">
    <h3>Auto-approve</h3>
    <p className="section-intro">When on, the actions ticked below start by themselves on this machine, without anyone clicking Approve. GIS actions run on the workspace last approved by hand on the same request, then the one written on the request, then the default connection. With no default they use the one you last approved by hand, or wait for a person.{data?.maxPerRequest ? ` At most ${data.maxPerRequest} actions run by themselves on one request, then the next one waits for a person. The count starts again when someone sends a follow-up or approves an action. Script file writes, when switched on below, do not count.` : ''}</p>
    {data && !data.canEdit && <p className="form-warn"><CircleAlert size={13}/> View only. Change auto-approve in the app on {data.machine} itself (localhost).</p>}
    <label className="switch-row"><input type="checkbox" checked={enabled} disabled={readOnly} onChange={(e) => setEnabled(e.target.checked)}/><span className="switch" aria-hidden/><span><b>{enabled ? 'Auto-approve is on' : 'Auto-approve is off'}</b><small>{data?.source === 'env' ? 'Using the starting value from .env until you save here.' : data?.updatedAt ? `Saved by ${data.updatedBy || 'someone'} on ${new Date(data.updatedAt).toLocaleString()}.` : ''}</small></span></label>
    <h4>Reads</h4>
    <div className={`tool-picks${enabled ? '' : ' off'}`}>{picks('read')}</div>
    <h4>Writes</h4>
    <p className="section-intro">Ticked writes run without a click too: repairs, file writes and scripts written by the AI. Writes to DEFAULT/production stay blocked, and edits still stop if the row count is not what was expected.</p>
    <label className="switch-row"><input type="checkbox" checked={scripts} disabled={readOnly || !enabled} onChange={(e) => setScripts(e.target.checked)}/><span className="switch" aria-hidden/><span><b>Create and change script files</b><small>{scripts ? 'The AI may write code files (.py, .js, .html, .ps1, .sql…) without a click. Data and other files (.csv, .json, .md…) still wait for a person, unless Write text file is ticked below. Running a script is py.run or gis.script, approved on its own.' : 'Writing a script file waits for a person, like any other file write.'}</small></span></label>
    <div className={`tool-picks${enabled ? '' : ' off'}`}>{picks('write')}</div>
    <label className="switch-row"><input type="checkbox" checked={enterprise} disabled={readOnly || !enabled} onChange={(e) => setEnterprise(e.target.checked)}/><span className="switch" aria-hidden/><span><b>Include edits to enterprise geodatabases (.sde)</b><small>{enterprise ? 'Ticked GIS writes also edit enterprise data without a click (auto data repair).' : 'Ticked GIS writes run by themselves only on file geodatabases; enterprise edits wait for a person to tick the box.'}</small></span></label>
    {enabled && tools.length === 0 && !scripts && <p className="form-warn"><CircleAlert size={13}/> No tools are ticked, so nothing will run by itself.</p>}
    {enabled && enterprise && !writesTicked && <p className="form-warn"><CircleAlert size={13}/> No write tools are ticked, so no enterprise edit will run by itself.</p>}
    {data?.canEdit && <div className="section-actions"><button className="send" disabled={busy || !changed} onClick={() => void save()}><Check size={17}/>{busy ? 'Saving…' : 'Save'}</button></div>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
    <div className="privacy"><ShieldCheck size={18}/><p><b>App updates are never auto-approved.</b><span>File and GIS actions stay inside the allowed folders, every edit backs up what it changes first, and writes to DEFAULT/production are always blocked. Scripts (py.run, gis.script) are not confined to the allowed folders: tick them only if you are happy for AI-written code to run here unread.</span></p></div>
  </div>;
}

/**
 * Which version this machine runs, whether a newer one exists, and installing it. New versions are also found by
 * themselves (release records in the synced data folder, and GitHub every few hours); the button checks now.
 */
function UpdatesSection({ notify }: SectionProps) {
  const [health, setHealth] = useState<Health>(); const [release, setRelease] = useState<Release>(); const [checkedAt, setCheckedAt] = useState<string>();
  const [checking, setChecking] = useState(false); const [installing, setInstalling] = useState(false); const [error, setError] = useState(''); const [checked, setChecked] = useState(false);
  useEffect(() => { api.health().then((h) => { setHealth(h); setRelease(h.release); setCheckedAt(h.updateCheck?.at); if (h.updateCheck?.error) setError(h.updateCheck.error); }).catch(() => undefined); }, []);
  const check = async () => {
    setChecking(true); setError('');
    try { const r = await api.checkUpdate(); setRelease(r.release); setCheckedAt(r.checkedAt); setChecked(true); if (r.error) setError(r.error); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not check for updates'); } finally { setChecking(false); }
  };
  const install = async () => {
    if (!release) return; setInstalling(true); setError('');
    try { await api.install(release.version); notify(`Installed ${release.version}. The app is restarting…`); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not install the update'); setInstalling(false); }
  };
  const when = (iso?: string) => iso ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : 'not yet';
  return <div className="updates-section">
    <h3>Updates</h3>
    <p className="section-intro">This machine runs <b>version {health?.version || '…'}</b>. New versions are found by themselves: the AI host's releases arrive with the shared data, and GitHub is checked every few hours.</p>
    <div className="update-check"><button type="button" className="send" disabled={checking || installing} onClick={() => void check()}><RefreshCw size={15} className={checking ? 'spin' : ''}/>{checking ? 'Checking…' : 'Check for updates'}</button><small>Last checked on GitHub: {when(checkedAt)}</small></div>
    {checked && !release && !error && <p className="up-to-date"><Check size={15}/> You have the latest version ({health?.version}).</p>}
    {release && <div className="update-found">
      <div className="update-found-head"><Sparkles size={16}/><b>Version {release.version} is available</b><small>{release.requestId ? `built for ${release.requestId}` : release.by === 'GitHub' ? 'found on GitHub' : ''}</small></div>
      <p>{release.summary}</p>
      <p className="section-intro">Installing restarts the app in about a minute; this page reloads by itself.</p>
      <div className="section-actions"><button type="button" className="send" disabled={installing} onClick={() => void install()}><Check size={16}/>{installing ? 'Installing…' : `Install ${release.version}`}</button></div>
    </div>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
  </div>;
}