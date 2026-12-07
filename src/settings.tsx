import { useEffect, useState } from 'react';
import { Check, CircleAlert, FolderOpen, HardDrive, RefreshCw, Settings as SettingsIcon, ShieldCheck, Sparkles, X, Zap } from 'lucide-react';
import { api } from './api';
import type { AllowedFolders, AutoApprove, Health, Release } from './types';

/**
 * Settings for THIS machine, in one window opened from the machine name at the bottom of the sidebar (or from a
 * button where a setting is needed, e.g. an action card). Each setting is a section in SECTIONS below.
 *
 * Adding a machine-wide setting: write one section component and add it to SECTIONS. Never add a sidebar item for
 * it. Anything about a single request belongs in that request's thread or action card, not here.
 */
type SectionProps = { notify: (s: string) => void };
export type SectionId = 'folders' | 'auto-approve' | 'updates';
const SECTIONS: { id: SectionId; label: string; icon: React.ReactNode; hint: string; Body: (p: SectionProps) => React.ReactElement }[] = [
  { id: 'folders', label: 'Allowed folders', icon: <FolderOpen size={16}/>, hint: 'Where file and GIS actions may work', Body: AllowedFoldersSection },
  { id: 'auto-approve', label: 'Auto-approve', icon: <Zap size={16}/>, hint: 'Let read-only actions run without a click', Body: AutoApproveSection },
  { id: 'updates', label: 'Updates', icon: <RefreshCw size={16}/>, hint: 'Version, check and install', Body: UpdatesSection },
];

export function SettingsPanel({ machine, initial = 'folders', onClose, notify }: { machine: string; initial?: SectionId; onClose: () => void; notify: (s: string) => void }) {
  const [current, setCurrent] = useState<SectionId>(initial);
  const section = SECTIONS.find((s) => s.id === current) ?? SECTIONS[0];
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.currentTarget === e.target) onClose(); }}><div className="modal settings-modal">
    <div className="modal-head"><div><span className="kicker">THIS MACHINE{machine ? ` · ${machine}` : ''}</span><h2><SettingsIcon size={18}/> Settings</h2><p>These settings apply to this machine only. The AI cannot change them.</p></div><button type="button" onClick={onClose}><X/></button></div>
    <div className="settings-body">
      <nav className="settings-nav">{SECTIONS.map((s) => <button key={s.id} type="button" className={s.id === current ? 'active' : ''} onClick={() => setCurrent(s.id)}>{s.icon}<span><b>{s.label}</b><small>{s.hint}</small></span></button>)}</nav>
      <section className="settings-section"><section.Body notify={notify}/></section>
    </div>
    <div className="modal-actions"><button type="button" className="cancel" onClick={onClose}>Close</button></div>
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
    <div className="privacy"><ShieldCheck size={18}/><p><b>Credential files (.env, .sde, keys) are never read, even inside an allowed folder.</b><span>Every write still needs a person to type REPAIR.</span></p></div>
  </div>;
}

/**
 * Auto-approve: one switch, and which read-only tools it covers. Saved on this machine only, and only from its own app.
 * Writes (repairs, file writes, scripts, updates) are never listed: they always need a person.
 */
function AutoApproveSection({ notify }: SectionProps) {
  const [data, setData] = useState<AutoApprove>(); const [enabled, setEnabled] = useState(false); const [tools, setTools] = useState<string[]>([]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const load = (d: AutoApprove) => { setData(d); setEnabled(d.enabled); setTools(d.tools); };
  useEffect(() => { api.autoApprove().then(load).catch((e) => setError(e instanceof Error ? e.message : 'Could not load auto-approve')); }, []);
  const changed = !!data && (enabled !== data.enabled || tools.length !== data.tools.length || tools.some((t) => !data.tools.includes(t)));
  const toggle = (name: string) => setTools((list) => list.includes(name) ? list.filter((t) => t !== name) : [...list, name]);
  const save = async () => {
    setBusy(true); setError('');
    try { const d = await api.setAutoApprove(enabled, tools); load(d); notify(d.enabled ? `Auto-approve is on for ${d.tools.length} tool${d.tools.length === 1 ? '' : 's'}` : 'Auto-approve is off'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save auto-approve'); } finally { setBusy(false); }
  };
  const groups = [...new Set((data?.eligible || []).map((t) => t.pack))];
  const readOnly = !data?.canEdit || busy;
  return <div className="auto-approve-section">
    <h3>Auto-approve</h3>
    <p className="section-intro">When on, the read-only actions ticked below start by themselves on this machine, without anyone clicking Approve. They run on the workspace and version last approved by hand; if there is none yet, they wait for a person.</p>
    {data && !data.canEdit && <p className="form-warn"><CircleAlert size={13}/> View only. Change auto-approve in the app on {data.machine} itself (localhost).</p>}
    <label className="switch-row"><input type="checkbox" checked={enabled} disabled={readOnly} onChange={(e) => setEnabled(e.target.checked)}/><span className="switch" aria-hidden/><span><b>{enabled ? 'Auto-approve is on' : 'Auto-approve is off'}</b><small>{data?.source === 'env' ? 'Using the starting value from .env until you save here.' : data?.updatedAt ? `Saved by ${data.updatedBy || 'someone'} on ${new Date(data.updatedAt).toLocaleString()}.` : ''}</small></span></label>
    <div className={`tool-picks${enabled ? '' : ' off'}`}>
      {groups.map((g) => <fieldset key={g}><legend>{g}</legend>{data!.eligible.filter((t) => t.pack === g).map((t) => <label key={t.name}><input type="checkbox" checked={tools.includes(t.name)} disabled={readOnly || !enabled} onChange={() => toggle(t.name)}/><span>{t.label}</span><code>{t.name}</code></label>)}</fieldset>)}
    </div>
    {enabled && tools.length === 0 && <p className="form-warn"><CircleAlert size={13}/> No tools are ticked, so nothing will run by itself.</p>}
    {data?.canEdit && <div className="section-actions"><button className="send" disabled={busy || !changed} onClick={() => void save()}><Check size={17}/>{busy ? 'Saving…' : 'Save'}</button></div>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
    <div className="privacy"><ShieldCheck size={18}/><p><b>Writes are never auto-approved.</b><span>Repairs, file writes, scripts and updates always need a person to approve them. Auto-approved reads still stay inside the allowed folders.</span></p></div>
  </div>;
}

/**
 * Which version this machine runs, whether a newer one exists, and installing it. New versions are also found by
 * themselves (release records in the synced data folder, and GitHub every few hours); the button checks now.
 */
function UpdatesSection({ notify }: SectionProps) {
  const [health, setHealth] = useState<Health>(); const [release, setRelease] = useState<Release>(); const [checkedAt, setCheckedAt] = useState<string>();
  const [checking, setChecking] = useState(false); const [installing, setInstalling] = useState(false); const [confirmation, setConfirmation] = useState(''); const [error, setError] = useState(''); const [checked, setChecked] = useState(false);
  useEffect(() => { api.health().then((h) => { setHealth(h); setRelease(h.release); setCheckedAt(h.updateCheck?.at); if (h.updateCheck?.error) setError(h.updateCheck.error); }).catch(() => undefined); }, []);
  const check = async () => {
    setChecking(true); setError('');
    try { const r = await api.checkUpdate(); setRelease(r.release); setCheckedAt(r.checkedAt); setChecked(true); if (r.error) setError(r.error); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not check for updates'); } finally { setChecking(false); }
  };
  const install = async () => {
    if (!release) return; setInstalling(true); setError('');
    try { await api.install(release.version, confirmation.trim()); notify(`Installed ${release.version}. The app is restarting…`); }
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
      <label>Type UPDATE to install {release.version}. The app restarts in about a minute and this page reloads by itself.<input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} disabled={installing}/></label>
      <div className="section-actions"><button type="button" className="send" disabled={installing || confirmation.trim() !== 'UPDATE'} onClick={() => void install()}><Check size={16}/>{installing ? 'Installing…' : `Install ${release.version}`}</button></div>
    </div>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
  </div>;
}