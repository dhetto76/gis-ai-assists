import { useEffect, useState } from 'react';
import { Check, CircleAlert, FolderOpen, HardDrive, Settings as SettingsIcon, ShieldCheck, X } from 'lucide-react';
import { api } from './api';
import type { AllowedFolders } from './types';

/**
 * Settings for THIS machine, in one window opened from the machine name at the bottom of the sidebar (or from a
 * button where a setting is needed, e.g. an action card). Each setting is a section in SECTIONS below.
 *
 * Adding a machine-wide setting: write one section component and add it to SECTIONS. Never add a sidebar item for
 * it. Anything about a single request belongs in that request's thread or action card, not here.
 */
type SectionProps = { notify: (s: string) => void };
export type SectionId = 'folders';
const SECTIONS: { id: SectionId; label: string; icon: React.ReactNode; hint: string; Body: (p: SectionProps) => React.ReactElement }[] = [
  { id: 'folders', label: 'Allowed folders', icon: <FolderOpen size={16}/>, hint: 'Where file and GIS actions may work', Body: AllowedFoldersSection },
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
