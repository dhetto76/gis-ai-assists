import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Archive, ArrowUp, ArchiveRestore, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Clock3, Copy, CornerDownRight, Database, Filter, Lock, FolderOpen, HardDrive, Layers3, LockOpen, Map, MessageSquarePlus, Play, Radio, RefreshCw, RotateCcw, Search, Send, Settings, ShieldCheck, Sparkles, UserRound, X } from 'lucide-react';
import { api } from './api';
import type { Action, ActionRecord, AllowedFolders, Health, Pack, Release, Reply, Request, Tool } from './types';
import { syncProblem } from './sync-status';
import { clock, hostBrief, hostLine, withHostWork } from './host-status';
import { AttachButton, AttachmentTray, SentFiles, SentPictures, useAttachments } from './pictures';
import { retryFrom, startTarget } from './approve-target';
import { findSimilar } from './similar-requests';
import { GIS_SUB_CATEGORIES } from './sub-categories';
import { findLinks } from './find-links';
import { findPaths } from './find-paths';
import { SettingsPanel, type SectionId } from './settings';
import { showOnTab } from './tab-status';
import { canChange, reasonText, rowPill, showBackToTop, sourceChip, stateMeta, stateTabs, toggleExpanded, togglePicked, type StatusVerb } from './request-row';

/** What an action card needs to know about the machine this page runs on. */
type Here = { machine: string; allowedFolders?: number; defaultConnection?: Health['defaultConnection']; openFolders: () => void; openConnection: () => void; host?: Health['host']; sync?: Health['sync'] };
/** Re-renders every 30 s, so "since" and "min ago" lines stay current. */
function useNow(ms = 30_000) { const [now, setNow] = useState(Date.now()); useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]); return now; }

const scopeOf = (r: Request) => r.scopeTag || r.snapshot.run?.scopeTag;
/** 'general' or 'gis', as on the server: old requests without one are GIS when they name GIS fields or a GIS source. */
const categoryOf = (r: Request) => r.snapshot.category === 'gis' || r.snapshot.category === 'general' ? r.snapshot.category : (r.source !== 'manual' || ['dataset', 'layer', 'workspace', 'version'].some((k) => String(r.snapshot[k] ?? '').trim()) ? 'gis' : 'general');
/** What the request is about, in the words of the New request form. */
const categoryLabel = (r: Request) => r.subCategory || (categoryOf(r) === 'gis' ? 'GIS' : 'General');
type Flash = { requestUid: string; replyUid: string; nonce: number };
/** A question typed as a new request, carried into the reply box of the thread that already covers it. */
type Draft = { requestUid: string; text: string; files: File[] };

/** Opens a path in Windows Explorer; undefined when this page is not on the app's own machine. */
const OpenPath = createContext<((path: string) => void) | undefined>(undefined);

export function App() {
  const now = useNow(); const [stored, setRequests] = useState<Request[]>([]); const [packs, setPacks] = useState<Pack[]>([]); const [health, setHealth] = useState<Health>({ version: '', machine: '', user: '', relay: '', autoApprove: { enabled: false, tools: [] } });
  /** The stored requests, with the ones the AI host is working on now shown as Running. */
  const requests = useMemo(() => stored.map((r) => withHostWork(r, health.host, now)), [stored, health.host, now]);
  /** Rows opened in place (by uid). Kept across refreshes; several may be open at once. */
  const [expanded, setExpanded] = useState<string[]>([]); const [creating, setCreating] = useState(false); const [query, setQuery] = useState(''); const [stateFilter, setStateFilter] = useState('all'); const [machineFilter, setMachineFilter] = useState('all');
  const [loading, setLoading] = useState(true); const [toast, setToast] = useState(''); const [toastBad, setToastBad] = useState(false); const [flash, setFlash] = useState<Flash>(); const [draft, setDraft] = useState<Draft>(); const draftUsed = useCallback(() => setDraft(undefined), []); const [settings, setSettings] = useState<SectionId>();
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const notify = useCallback((m: string, bad = false) => { clearTimeout(toastTimer.current); setToast(m); setToastBad(bad); toastTimer.current = setTimeout(() => setToast(''), bad ? 7000 : 2600); }, []);
  /** Shows a clicked file or folder in Windows Explorer. Only in the app on the machine itself: elsewhere paths stay plain text. */
  const openPath = useMemo(() => health.canOpenPaths ? (path: string) => void api.openPath(path).then(({ folder }) => notify(folder ? 'Folder opened in Windows Explorer' : 'File shown in Windows Explorer')).catch((e) => notify(e instanceof Error ? e.message : 'Could not open Windows Explorer', true)) : undefined, [health.canOpenPaths, notify]);
  /** The app version this page was loaded from. When the app comes back on another version (an update), the page reloads. */
  const pageVersion = useRef('');
  const refresh = useCallback(async () => { try { const [r, p, h] = await Promise.all([api.requests(), api.packs(), api.health()]);
    if (h.version && pageVersion.current && h.version !== pageVersion.current) { window.location.reload(); return; }
    if (h.version) pageVersion.current = h.version;
    setRequests(r); setPacks(p); setHealth(h); } finally { setLoading(false); } }, []);
  useEffect(() => { void refresh(); const events = new EventSource('/api/events'); events.addEventListener('change', () => { void refresh(); notify('Activity updated'); }); events.addEventListener('ready', () => void refresh()); events.addEventListener('host', () => void api.health().then(setHealth).catch(() => undefined));
    // The host's status ages (idle → offline) without any event, so look again now and then.
    const tick = setInterval(() => void api.health().then(setHealth).catch(() => undefined), 60_000); return () => { clearInterval(tick); events.close(); }; }, [refresh, notify]);
  const machines = useMemo(() => [...new Set(requests.map((r) => r.machine))].sort(), [requests]);
  /** Archived requests show only under the "Archived" filter; every other view leaves them out. */
  const inTab = (r: Request, s: string) => s === 'archived' ? !!r.archived : !r.archived && (s === 'all' || r.state === s);
  /** The requests the search box and the machine filter leave. The list and the tab counts both use these, so each count is what its tab shows. */
  const inView = useMemo(() => requests.filter((r) => (machineFilter === 'all' || r.machine === machineFilter) && `${r.id} ${r.question} ${r.pack} ${r.subCategory || ''} ${scopeOf(r) || ''}`.toLowerCase().includes(query.toLowerCase())), [requests, query, machineFilter]);
  const filtered = inView.filter((r) => inTab(r, stateFilter));
  /** Ticked rows (by uid). Only the ones the list shows count, so a status change never touches a request out of view. */
  const [picked, setPicked] = useState<string[]>([]); const lastPicked = useRef<string>(undefined);
  const selection = filtered.filter((r) => picked.includes(r.uid));
  const pick = (uid: string, range: boolean) => { setPicked(togglePicked(selection.map((r) => r.uid), filtered.map((r) => r.uid), uid, range ? lastPicked.current : undefined)); lastPicked.current = uid; };
  const pickAll = (on: boolean) => { setPicked(on ? filtered.map((r) => r.uid) : []); lastPicked.current = undefined; };
  const toggle = useCallback((uid: string) => setExpanded((e) => toggleExpanded(e, uid)), []);
  const listRef = useRef<HTMLDivElement>(null); const [atDepth, setAtDepth] = useState(false);
  const notifyCopy = useCallback((id: string) => void copyText(id).then((ok) => notify(ok ? `${id} copied` : `Could not copy ${id}`)), [notify]);
  const waitingForYou = requests.filter((r) => r.state === 'waiting-user').length;
  useEffect(() => showOnTab(waitingForYou), [waitingForYou]);
  const latestOverall = useMemo(() => requests.flatMap((r) => r.replies.filter((reply) => reply.via !== 'person').map((reply) => ({ request: r, reply }))).sort((a, b) => b.reply.at.localeCompare(a.reply.at))[0], [requests]);

  const openLatest = () => {
    if (!latestOverall) return;
    if (!filtered.includes(latestOverall.request)) { setQuery(''); setStateFilter('all'); setMachineFilter('all'); }
    const uid = latestOverall.request.uid; setExpanded((e) => e.includes(uid) ? e : [...e, uid]);
    setFlash({ requestUid: latestOverall.request.uid, replyUid: latestOverall.reply.uid, nonce: Date.now() });
  };

  /** "Continue in AI0001" in the new-request form: opens that thread with what was typed in its reply box. Nothing is sent yet. */
  const continueIn = (r: Request, text: string, files: File[]) => {
    setCreating(false); setDraft({ requestUid: r.uid, text, files });
    if (!filtered.some((x) => x.uid === r.uid)) { setQuery(''); setMachineFilter('all'); setStateFilter(r.archived ? 'archived' : 'all'); }
    setExpanded((e) => e.includes(r.uid) ? e : [...e, r.uid]);
    const answer = r.replies.filter((x) => x.via !== 'person').at(-1);
    if (answer) setFlash({ requestUid: r.uid, replyUid: answer.uid, nonce: Date.now() });
    else setTimeout(() => document.getElementById(`row-${r.uid}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    notify(r.archived ? `Restore ${r.id} to continue it` : r.closed ? `Reopen ${r.id} to continue it` : `Your question is in the reply box of ${r.id}`);
  };
  // Restoring or reopening moves a request to another tab; while a draft waits for it, the list follows so the thread stays in view.
  useEffect(() => { const r = draft && requests.find((x) => x.uid === draft.requestUid); if (r && !inTab(r, stateFilter)) setStateFilter(r.archived ? 'archived' : 'all'); }, [draft, requests, stateFilter]);

  return <OpenPath.Provider value={openPath}><div className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brandmark"><Map size={20}/></div><div><strong>GIS AI</strong><span>ASSIST</span></div></div>
      <button className="new-button" onClick={() => setCreating(true)}><MessageSquarePlus size={18}/> New request <kbd>N</kbd></button>
      <nav><p>Workspace</p><button className="nav-active"><Layers3 size={18}/> Requests {waitingForYou > 0 && <em className="nav-badge" title={`${waitingForYou} waiting for you`}>{waitingForYou}</em>}<b>{requests.filter((r) => !r.archived).length}</b></button></nav>
      <div className="sidebar-status"><div><span className="pulse"/><strong>AI Host</strong><small>{hostBrief(health.host, health.relay, now)}</small></div><Radio size={17}/></div>
      <button className="identity" onClick={() => setSettings(health.allowedFolders === 0 ? 'folders' : health.connectionProblem ? 'connection' : health.release ? 'updates' : 'folders')} title="Settings for this machine (allowed folders, …)"><div className="avatar">{health.machine.slice(0,2)}</div><div><strong>{health.machine}</strong><small>GIS machine · v{health.version}{health.autoApprove.enabled ? ' · auto-approve on' : ''}</small></div><span className="identity-gear"><Settings size={16}/>{(health.allowedFolders === 0 || health.release || health.connectionProblem) && <i className="attention" title={[health.connectionProblem && 'The default connection cannot be opened', health.release && `Version ${health.release.version} is available`, health.allowedFolders === 0 && 'No folders allowed yet: file actions are refused'].filter(Boolean).join(' · ')}/>}</span></button>
    </aside>
    <main>
      <div className="topbar"><div className="search"><Search size={16}/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search requests…" aria-label="Search requests"/></div>
        <div className="head-actions"><button className="icon-button" onClick={() => void refresh()} title="Refresh"><RefreshCw size={17}/></button><button className="latest-button" disabled={!latestOverall} onClick={openLatest} title={latestOverall ? `${latestOverall.request.id} · ${formatDate(latestOverall.reply.at)}` : 'No replies yet'}><CornerDownRight size={16}/> Latest reply</button></div></div>
      <header title="Every question, answer, and approved GIS action in one place."><h1>Requests</h1>
        <section className="stat-strip" aria-label="Delivery status">
          {syncProblem(health.sync) ? <div className="relay-card failing" title={`Replies cannot arrive: ${syncProblem(health.sync)?.cause}. ${syncProblem(health.sync)?.detail || ''}`}><span className="pulse"/><b>Sync failing since {clock(syncProblem(health.sync)?.since)}</b><small>Replies cannot arrive: {syncProblem(health.sync)?.cause}.</small></div>
            : <div className="relay-card"><span className="pulse"/><b>Delivery active</b><small>{health.relay === 'connected' ? 'Replies arrive by push' : 'Using 3-minute fallback sync'}</small></div>}
        </section></header>
      {health.release && <UpdateBanner release={health.release} current={health.version} onOpen={() => setSettings('updates')}/>}
      <section className="workspace">
        <div className="list-panel">
          <div className="toolbar"><div className="tabs" role="tablist" aria-label="Request state">{stateTabs(inView).map((t) => <button type="button" role="tab" key={t.value} aria-selected={stateFilter === t.value} className={stateFilter === t.value ? 'on' : ''} onClick={() => setStateFilter(t.value)}>{t.label}{t.count > 0 && <span>{t.count}</span>}</button>)}</div>
            <select value={machineFilter} onChange={(e) => setMachineFilter(e.target.value)} title="Machine"><option value="all">All machines</option>{machines.map((m) => <option key={m} value={m}>{m}</option>)}</select></div>
          {machineFilter !== 'all' && <div className="filter-banner"><Filter size={14}/><span><b>Filtered</b> to machine {machineFilter} · showing {filtered.length} of {requests.length} requests</span><button onClick={() => setMachineFilter('all')}>Show all machines</button></div>}
          <div className="list-head"><PickBox checked={filtered.length > 0 && selection.length === filtered.length} some={selection.length > 0} disabled={!filtered.length} label="Select all requests in this view" onPick={() => pickAll(selection.length < filtered.length)}/>
            {selection.length ? <SelectionBar selection={selection} onClear={() => pickAll(false)} onChanged={refresh} notify={notify}/>
              : <><span className="col-chevron"/><span className="col-id">Request</span><span className="col-status">Status</span><span>Question</span></>}</div>
          <div className="request-list" ref={listRef} onScroll={(e) => setAtDepth(showBackToTop(e.currentTarget.scrollTop, e.currentTarget.clientHeight))}>{loading ? <Empty text="Loading requests…"/> : filtered.length === 0 ? <Empty text="No requests match this view."/> : filtered.map((r) => { const open = expanded.includes(r.uid); return <div key={r.uid} id={`row-${r.uid}`} className={`request-item${open ? ' open' : ''}${picked.includes(r.uid) ? ' picked' : ''}`}>
            <RequestRow request={r} open={open} picked={picked.includes(r.uid)} onPick={(range) => pick(r.uid, range)} onToggle={() => toggle(r.uid)} onCopy={() => notifyCopy(r.id)}/>
            {open && <div className="row-detail"><RequestDetail request={r} tools={packs.flatMap((p) => p.tools || [])} flash={flash?.requestUid === r.uid ? flash : undefined} draft={draft?.requestUid === r.uid ? draft : undefined} onDraftUsed={draftUsed} onClose={() => toggle(r.uid)} notify={notify} here={{ machine: health.machine, allowedFolders: health.allowedFolders, defaultConnection: health.defaultConnection, openFolders: () => setSettings('folders'), openConnection: () => setSettings('connection'), host: health.host, sync: health.sync }}/></div>}
          </div>; })}</div>
          {atDepth && <button type="button" className="back-to-top" onClick={() => listRef.current?.scrollTo({ top: 0, behavior: 'smooth' })} title="Back to the top of the list" aria-label="Back to top"><ArrowUp size={16}/> Back to top</button>}
        </div>
      </section>
    </main>
    {creating && <NewRequest requests={requests} onContinue={continueIn} connection={health.defaultConnection} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void refresh(); }}/>} {settings && <SettingsPanel machine={health.machine} initial={settings} onClose={() => { setSettings(undefined); void refresh(); }} notify={notify}/>} {toast && <div className="toast" role="status">{toastBad ? <CircleAlert size={17}/> : <Check size={17}/>}{toast}</div>}
  </div></OpenPath.Provider>;
}

function Empty({ text }: { text: string }) { return <div className="empty"><Sparkles size={24}/><p>{text}</p></div>; }
function ScopeTag({ value }: { value?: string }) { return value ? <span className="scope-tag" title="Scope unit">{value}</span> : null; }
const pillIcon = { 'waiting-ai': Clock3, 'waiting-user': UserRound, running: Play, closed: Lock, archived: Archive } as const;
/** The tick box of a row, and of the list head (a dash when only some rows are ticked). `range` is a Shift+click. */
function PickBox({ checked, some = false, disabled, label, onPick }: { checked: boolean; some?: boolean; disabled?: boolean; label: string; onPick: (range: boolean) => void }) {
  return <label className="pick" title={label} onClick={(e) => e.stopPropagation()} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}><input type="checkbox" checked={checked} disabled={disabled} aria-label={label} ref={(el) => { if (el) el.indeterminate = some && !checked; }} onChange={(e) => onPick(!!(e.nativeEvent as MouseEvent).shiftKey)}/></label>;
}

const bulkVerbs = [
  { verb: 'close', label: 'Close', done: 'closed', Icon: CircleCheck }, { verb: 'reopen', label: 'Reopen', done: 'reopened', Icon: LockOpen },
  { verb: 'archive', label: 'Archive', done: 'archived', Icon: Archive }, { verb: 'restore', label: 'Restore', done: 'restored', Icon: ArchiveRestore },
] as const;
const count = (n: number) => `${n} request${n === 1 ? '' : 's'}`;
/** Replaces the list head while rows are ticked: sets the status of all of them. Each button counts the rows it applies to. */
function SelectionBar({ selection, onClear, onChanged, notify }: { selection: Request[]; onClear: () => void; onChanged: () => Promise<void>; notify: (s: string) => void }) {
  const [closing, setClosing] = useState(false); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const able = (verb: StatusVerb) => selection.filter((r) => canChange(verb, r));
  const run = async (verb: StatusVerb, done: string, text = '') => {
    const targets = able(verb); if (busy || !targets.length) return;
    if (verb === 'archive' && !confirm(`Archive ${count(targets.length)}? They are closed (the AI stops on them) and move to the "Archived" list. You can restore them from there.`)) return;
    setBusy(true); setError('');
    try {
      const { changed, skipped } = await api.setStatusMany(targets.map((r) => r.uid), verb, text);
      await onChanged().catch(() => undefined); // the change is saved even when the list cannot refresh
      notify(`${count(changed.length)} ${done}${skipped.length ? ` · skipped ${skipped.map((s) => s.id).join(', ')}` : ''}`); onClear();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change the requests'); } finally { setBusy(false); }
  };
  const close = () => void run('close', 'closed', note.trim());
  return <div className="selection-bar" role="group" aria-label="Selected requests"><b>{selection.length} selected</b>
    {closing ? <div className="close-form">
      <input autoFocus value={note} maxLength={2000} disabled={busy} onChange={(e) => setNote(e.target.value)} aria-label="Closing note" placeholder="Why are they done? (optional, saved on each request)" onKeyDown={(e) => { if (e.key === 'Enter') close(); if (e.key === 'Escape') setClosing(false); }}/>
      <button type="button" className="reject" disabled={busy} onClick={() => setClosing(false)}>Cancel</button>
      <button type="button" className="approve" disabled={busy || !able('close').length} onClick={close}><Check size={14}/>{busy ? 'Closing…' : `Close ${count(able('close').length)}`}</button>
    </div> : <div className="control-buttons">
      {bulkVerbs.map(({ verb, label, done, Icon }) => { const n = able(verb).length; return n > 0 && <button type="button" key={verb} disabled={busy} title={`${label} ${count(n)}`} onClick={() => verb === 'close' ? setClosing(true) : void run(verb, done)}><Icon size={14}/> {label}{n < selection.length && ` (${n})`}</button>; })}
      <button type="button" disabled={busy} onClick={onClear}><X size={14}/> Clear</button>
    </div>}
    {error && <span className="form-error" role="alert">{error}</span>}
  </div>;
}

/** One line per request: tick box, chevron, id (copy), state pill and its reason, source chip, scope and question. Click to open it in place. */
function RequestRow({ request, open, picked, onPick, onToggle, onCopy }: { request: Request; open: boolean; picked: boolean; onPick: (range: boolean) => void; onToggle: () => void; onCopy: () => void }) {
  const pill = rowPill(request); const Icon = pillIcon[pill.kind]; const source = sourceChip(request.source); const reason = reasonText(request); const scope = scopeOf(request);
  const replies = request.replies.length;
  const info = [stateMeta[request.state]?.label, categoryLabel(request), request.machine, relative(request.createdAt), replies && `${replies} repl${replies === 1 ? 'y' : 'ies'}`].filter(Boolean).join(' · ');
  return <div className="request-row" onClick={onToggle} title={info}>
    <PickBox checked={picked} label={`Select ${request.id}`} onPick={onPick}/>
    <button type="button" className="row-chevron" aria-expanded={open} aria-label={open ? `Collapse ${request.id}` : `Expand ${request.id}`} onClick={(e) => { e.stopPropagation(); onToggle(); }}>{open ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</button>
    <span className="row-id-pill"><code>{request.id}</code><button type="button" title={`Copy ${request.id}`} aria-label={`Copy ${request.id}`} onClick={(e) => { e.stopPropagation(); onCopy(); }}><Copy size={12}/></button></span>
    <span className={`row-pill ${pill.tone}`}><Icon size={13}/>{pill.label}</span>
    {reason && <span className="row-reason" title={reason}>{reason}</span>}
    {source && <span className="row-chip">{source}</span>}
    <span className="row-question">{scope && <>{scope} — </>}{request.question}</span>
  </div>;
}

/** Copies text; falls back to a hidden text box where the Clipboard API is not allowed (plain http on another machine). */
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const box = document.createElement('textarea'); box.value = text; box.style.position = 'fixed'; box.style.opacity = '0'; document.body.appendChild(box); box.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { box.remove(); }
}

function RequestDetail({ request, tools, flash, draft, onDraftUsed, onClose, notify, here }: { request: Request; tools: Tool[]; flash?: Flash; draft?: Draft; onDraftUsed: () => void; onClose: () => void; notify: (s: string) => void; here: Here }) {
  const now = useNow(); const latest = request.replies.filter((r) => r.via !== 'person').at(-1); const [flashing, setFlashing] = useState<string>();
  const awaitingAi = request.state === 'waiting-ai' && request.replies.at(-1)?.via === 'person';
  const scrollToReply = useCallback((uid: string) => { requestAnimationFrame(() => { document.getElementById(`reply-${uid}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); setFlashing(uid); setTimeout(() => setFlashing(undefined), 1800); }); }, []);
  useEffect(() => { if (flash) scrollToReply(flash.replyUid); }, [flash, scrollToReply]);
  const open = request.state !== 'closed';
  return <article className="detail">
    <div className="detail-head"><button className="back" onClick={onClose}><ChevronLeft size={18}/></button><div><div className="eyebrow"><code>{request.id}</code><ScopeTag value={scopeOf(request)}/><span>·</span><span>{categoryLabel(request)}</span></div><h2 title={request.question}>{request.question}</h2></div>
      <div className="head-side"><span className={`badge ${stateMeta[request.state]?.tone}`}><i/>{request.archived ? 'Archived' : stateMeta[request.state]?.label}</span>{open && latest && <button className="last-reply" onClick={() => scrollToReply(latest.uid)}><CornerDownRight size={13}/> Last reply</button>}</div></div>
    <RequestControls request={request} notify={notify}/>
    <div className="detail-scroll"><section className="context-card"><div className="section-title"><Layers3 size={17}/><h3>Captured context</h3><span>{categoryOf(request) === 'gis' ? `GIS · ${request.source.replace('-', ' ')}` : 'General'}</span></div><div className="context-grid"><KeyValue label="Workspace" value={<Paths text={String(request.snapshot.workspace || 'Not supplied')}/>}/><KeyValue label="Version" value={String(request.snapshot.version || 'Not supplied')}/><KeyValue label="Dataset" value={<Paths text={String(request.snapshot.dataset || 'General request')}/>}/>{request.subCategory && <KeyValue label="Sub category" value={request.subCategory}/>}<KeyValue label="Requested by" value={`${request.createdBy} · ${request.machine}`}/></div></section>
      <div className="timeline"><div className="timeline-item user"><div className="timeline-dot">{request.createdBy.slice(0,1)}</div><div className="message"><div className="message-meta"><b>{request.createdBy}</b><span>{formatDate(request.createdAt)}</span></div><p><Linked text={request.question}/></p><SentPictures names={request.screenshots}/><SentFiles files={request.files}/></div></div>
        {request.replies.map((reply) => reply.via === 'person'
          ? <div id={`reply-${reply.uid}`} className="timeline-item user" key={reply.uid}><div className="timeline-dot">{reply.by.slice(0,1)}</div><div className="message follow-up"><div className="message-meta"><b>{reply.by}</b><span>{formatDate(reply.at)} · follow-up</span></div>{(reply.message || !(reply.screenshots?.length || reply.files?.length)) && <p><Linked text={reply.message || reply.sections.conclusion}/></p>}<SentPictures names={reply.screenshots}/><SentFiles files={reply.files}/></div></div>
          : <div id={`reply-${reply.uid}`} className={`timeline-item ai ${flashing === reply.uid ? 'flash' : ''}`} key={reply.uid}><div className="timeline-dot"><Bot size={17}/></div><div className="message ai-message"><div className="message-meta"><b>AI Assist</b><span>{formatDate(reply.at)} · v{reply.version}{reply.format === 'legacy' ? ' · earlier format' : ''}</span></div><ReplyView reply={reply}/>{reply.actions.map((action) => <ActionCard key={action.aid} request={request} action={action} tool={tools.find((t) => t.name === action.tool)} notify={notify} here={here}/>)}</div></div>)}
        {open && (!latest || awaitingAi || request.aiWorking) && <div className="thinking"><span className="thinking-orb"><Bot size={17}/></span><div><b>{hostLine(here.host, here.sync, request.id, now).title}</b><p>{hostLine(here.host, here.sync, request.id, now).detail}</p></div><span className="dots"><i/><i/><i/></span></div>}
        {open && !request.aiWorking && request.preparingUntil && <div className="thinking"><span className="thinking-orb"><Bot size={17}/></span><div><b>New version being prepared</b><p>Nothing for you to do now. A reply with an Update button, or the reason there is none, arrives here.</p></div></div>}
        {open && !request.aiWorking && request.buildStalled && <div className="folder-warning"><CircleAlert size={15}/><p><b>The build did not finish.</b> No result arrived within 90 minutes, so it was probably interrupted. Send a follow-up below to ask for it again, or close the request.</p></div>}</div></div>
    {open && <FollowUp request={request} notify={notify} draft={draft} onDraftUsed={onDraftUsed}/>}
    <footer className="detail-footer"><span><ShieldCheck size={15}/> Append-only audit trail</span><span>Created {formatDate(request.createdAt)}</span></footer>
  </article>;
}

/**
 * Close / Reopen and Archive / Restore, under the request title. Closing asks for an optional note; archiving asks
 * to confirm. Nothing is deleted: each change is recorded, so the thread stays readable and can be brought back.
 */
function RequestControls({ request, notify }: { request: Request; notify: (s: string) => void }) {
  const [closing, setClosing] = useState(false); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const run = async (verb: StatusVerb, done: string, text = '') => {
    setBusy(true); setError('');
    try { await api.setStatus(request.uid, verb, text); setClosing(false); setNote(''); notify(done); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the request'); } finally { setBusy(false); }
  };
  const archive = () => { if (confirm(`Archive ${request.id}? It is closed (the AI stops on it) and moves to the "Archived" list. You can restore it from there.`)) void run('archive', `${request.id} archived`); };
  const when = (iso?: string) => iso ? formatDate(iso) : '';
  return <div className={`request-controls${request.closed ? ' is-closed' : ''}`}>
    {request.closed && <p className="closed-note"><CircleCheck size={15}/><span><b>{request.archived ? `Archived ${when(request.archivedAt)}` : `Closed by ${request.closedBy || 'user'} ${when(request.closedAt)}`}</b>{request.closeNote && <> · {request.closeNote}</>}<small>{request.archived ? 'Restore it to put it back in the list as it was before.' : 'No follow-ups or approvals. Reopen to continue the thread.'}</small></span></p>}
    {!closing && <div className="control-buttons">
      {!request.closed && <button type="button" disabled={busy} onClick={() => setClosing(true)}><CircleCheck size={14}/> Close request</button>}
      {request.closed && !request.archived && <button type="button" disabled={busy} onClick={() => void run('reopen', `${request.id} reopened`)}><LockOpen size={14}/> Reopen</button>}
      {!request.archived ? <button type="button" disabled={busy} onClick={archive}><Archive size={14}/> Archive</button>
        : <button type="button" disabled={busy} onClick={() => void run('restore', `${request.id} restored`)}><ArchiveRestore size={14}/> Restore</button>}
    </div>}
    {closing && <div className="close-form">
      <input autoFocus value={note} maxLength={2000} disabled={busy} onChange={(e) => setNote(e.target.value)} placeholder="Why is it done? (optional, e.g. fixed in v2 / no longer needed)"
        onKeyDown={(e) => { if (e.key === 'Enter') void run('close', `${request.id} closed`, note.trim()); if (e.key === 'Escape') setClosing(false); }}/>
      <button type="button" className="reject" disabled={busy} onClick={() => setClosing(false)}>Cancel</button>
      <button type="button" className="approve" disabled={busy} onClick={() => void run('close', `${request.id} closed`, note.trim())}><Check size={14}/>{busy ? 'Closing…' : 'Close request'}</button>
    </div>}
    {error && <p className="form-error"><CircleAlert size={14}/>{error}</p>}
  </div>;
}

/** Reply box under the thread: a follow-up goes into the thread and the request goes back to the AI. */
function FollowUp({ request, notify, draft, onDraftUsed }: { request: Request; notify: (s: string) => void; draft?: Draft; onDraftUsed: () => void }) {
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const attachments = useAttachments(); const ready = !!text.trim() || !!attachments.label;
  // A question carried over from the new-request form. The ref keeps it from being added twice.
  const taken = useRef<Draft>(undefined); const { add } = attachments;
  useEffect(() => {
    if (!draft || taken.current === draft) return; taken.current = draft;
    setText((t) => t.trim() ? `${t.trimEnd()}\n\n${draft.text}` : draft.text); if (draft.files.length) add(draft.files); onDraftUsed();
  }, [draft, add, onDraftUsed]);
  const send = async () => {
    if (!ready || busy) return; setBusy(true); setError('');
    try { const sent = await attachments.upload(); await api.followUp(request.uid, text.trim(), sent.screenshots, sent.files); setText(''); attachments.clear(); notify(attachments.label ? `Follow-up with ${attachments.label} sent to AI` : 'Follow-up sent to AI'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not send the follow-up'); } finally { setBusy(false); }
  };
  return <div className="follow-up-box" onDrop={attachments.onDrop} onDragOver={attachments.onDragOver}>
    <AttachmentTray attachments={attachments} disabled={busy}/>
    <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={10000} disabled={busy} onPaste={attachments.onPaste}
      placeholder={`Reply to the AI about ${request.id}… Paste a screenshot with Ctrl+V, or attach a .txt or .csv file. (Ctrl+Enter to send)`}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }}/>
    <div className="follow-up-buttons"><AttachButton attachments={attachments} disabled={busy}/>
      <button className="send" disabled={busy || !ready} onClick={() => void send()}><Send size={15}/>{busy ? 'Sending…' : 'Send'}</button></div>
    {(error || attachments.problem) && <p className="form-error"><CircleAlert size={15}/>{error || attachments.problem}</p>}
  </div>;
}

function Section({ title, tone, children }: { title: string; tone?: string; children: React.ReactNode }) { return <section className={`reply-section ${tone || ''}`}><h4>{title}</h4>{children}</section>; }
/** Text with its file and folder paths clickable: the folder part opens in Windows Explorer, the file part is selected there. */
function Paths({ text }: { text: string }) {
  const open = useContext(OpenPath); if (!open) return <>{text}</>;
  return <>{findPaths(text).map((part, i) => { const path = part.path; return path ? <a key={i} className="text-link" href="#" role="button" title={`Show in Windows Explorer: ${path}`} onClick={(e) => { e.preventDefault(); open(path); }}>{part.text}</a> : part.text; })}</>;
}
/** Text with its web addresses (open in a new tab) and file paths (open in Windows Explorer) clickable. `code` is for JSON and scripts. */
function Linked({ text, code }: { text: string; code?: boolean }) { return <>{findLinks(text, !code).map((part, i) => part.href ? <a key={i} className="text-link" href={part.href} title={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a> : <Paths key={i} text={part.text}/>)}</>; }
function ReplyView({ reply }: { reply: Reply }) {
  const s = reply.sections;
  return <div className="reply-body">
    <Section title="Conclusion"><p><Linked text={s.conclusion}/></p></Section>
    {s.failedConnection && <Section title="Failed connection"><p><Linked text={s.failedConnection}/></p></Section>}
    {s.rootCause && <Section title="Root cause"><p><Linked text={s.rootCause.classification}/> <span className={`confidence ${s.rootCause.confidence}`}>{s.rootCause.confidence} confidence</span></p></Section>}
    {s.evidence.length > 0 && <Section title="Evidence"><ul className="evidence">{s.evidence.map((e, i) => <li key={i}><span className={`etag ${e.tag.toLowerCase()}`}>[{e.tag}]</span><span><Linked text={e.text}/></span></li>)}</ul></Section>}
    {s.expectedResult && <Section title="Expected result"><p><Linked text={s.expectedResult}/></p></Section>}
    {s.recommendation && <Section title="Recommendation"><p><Linked text={s.recommendation}/></p></Section>}
    {s.alternative && <Section title="Alternative"><p><Linked text={s.alternative}/></p></Section>}
    {s.decisionRequired && <Section title="Decision required" tone="decision"><p><Linked text={s.decisionRequired}/></p></Section>}
    <div className="status-grid"><KeyValue label="Code updated" value={reply.codeUpdated}/><KeyValue label="Config updated" value={reply.configUpdated}/><KeyValue label="Next action" value={<Linked text={reply.nextAction}/>}/><KeyValue label="Version" value={`v${reply.version}`}/></div>
  </div>;
}

function ActionCard({ request, action, tool, notify, here }: { request: Request; action: Action; tool?: Tool; notify: (s: string) => void; here: Here }) {
  const records = request.actionRecords; const record = records.filter((r) => r.actionAid === action.aid).at(-1);
  const dep = action.dependsOn ? records.filter((r) => r.actionAid === action.dependsOn).at(-1) : undefined;
  const waitingOn = action.dependsOn && dep?.state !== 'done' ? `Waits for ${action.dependsOn}${dep ? ` (${dep.state})` : ' (not started)'}` : '';
  const retry = record?.state === 'failed' && record.transient; const canAct = !request.closed && (!record || retry);
  const [form, setForm] = useState<{ workspace: string; version: string; confirmation: string; confirmEnterprise: boolean }>();
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  // A GIS action may name the workspace (and version) it is meant for: pre-fill it so the person confirms or changes it.
  const named = action.type === 'run' && action.workspace ? action.workspace : '';
  // The default connection is this machine's, so it is offered only for actions that run here.
  const fallback = action.targetMachine === here.machine ? here.defaultConnection : undefined;
  const startApprove = () => setForm({ ...startTarget({ own: retryFrom(record, named, fallback), named: named ? { workspace: named, version: action.version } : undefined, snapshot: request.snapshot, records, fallback }), confirmation: '', confirmEnterprise: false });
  const approve = async () => { if (!form) return; setBusy(true); setError(''); try { await api.approve(request.uid, action.aid, { workspace: form.workspace, version: form.version }, form.confirmation, enterpriseEdit && form.confirmEnterprise); setForm(undefined); notify(action.type === 'update' ? `Installed ${action.version}. The app is restarting…` : 'Action completed and result sent to AI'); } catch (e) { setError(e instanceof Error ? e.message : 'Could not run action'); } finally { setBusy(false); } };
  const reject = async () => { const reason = prompt('Why are you rejecting this action?') || ''; if (!reason) return; setBusy(true); try { await api.reject(request.uid, action.aid, reason); notify('Action rejected'); } catch (e) { setError(e instanceof Error ? e.message : 'Could not reject action'); } finally { setBusy(false); } };
  const verdict = request.evidence.filter((v) => v.actionAid === action.aid).at(-1);
  const needsTarget = action.type === 'run' && (tool?.target ?? 'gis') === 'gis';
  // File and GIS actions use only the allowed folders. Known only for this machine, so warn only for actions that run here.
  const noFolders = action.type === 'run' && (tool?.target === 'files' || !!action.tool?.startsWith('gis.')) && action.targetMachine === here.machine && here.allowedFolders === 0;
  const fileGdb = !!form && /\.gdb[\\/]?$/i.test(form.workspace.trim()); const versionMissing = needsTarget && !!form && !form.version.trim() && !fileGdb;
  // Only an edit to enterprise (.sde) data asks for more than a click: one ticked box.
  const enterpriseEdit = needsTarget && action.mode === 'write' && !!form && !!form.workspace.trim() && !fileGdb;
  return <div className={`action-card ${action.mode}`}>
    <div className="action-head"><div className="action-icon"><Activity size={18}/></div><div><small>{action.aid} · PROPOSED {action.mode.toUpperCase()} ACTION</small><b>{action.type === 'run' ? action.tool : `Update to ${action.version}`}</b></div>{record && <span className={`record-state ${record.state}`}>{record.connectionProblem ? 'connection problem' : retry ? 'transient error' : record.state}</span>}</div>
    <p><Linked text={action.scope}/></p>
    {action.type === 'run' && <ActionParameters action={action} tool={tool}/>}
    <div className="action-meta"><span>Target <b>{action.targetMachine}</b></span><span>Requires <b>v{action.requiresVersion}</b></span>{action.dependsOn && <span>Depends on <b>{action.dependsOn}</b></span>}{named && <span>For <b><Paths text={named}/>{action.version ? ` @ ${action.version}` : ''}</b></span>}</div>
    {record && <RecordDetail record={record} scopeTag={scopeOf(request)}/>}
    {verdict && <div className={`verdict ${verdict.isEvidence ? 'ok' : 'bad'}`}><b>{verdict.isEvidence ? 'Usable as evidence' : 'Not evidence'}</b>{verdict.checks.map((c) => <span key={c.name} className={c.ok ? 'ok' : 'bad'} title={c.detail}>{c.ok ? '✓' : '✗'} {c.name}{c.ok ? '' : `: ${c.detail}`}</span>)}</div>}
    {canAct && noFolders && <div className="folder-warning"><CircleAlert size={15}/><p><b>No folders are allowed on {here.machine} yet,</b> so this action will be refused. Approving does not allow a folder. Add the drive or folder it needs first.</p><button type="button" onClick={here.openFolders}><FolderOpen size={14}/> Settings › Allowed folders</button></div>}
    {canAct && record?.connectionProblem && <div className="folder-warning"><CircleAlert size={15}/><p><b>The database connection on {action.targetMachine} needs fixing.</b> Nothing was run. {action.targetMachine === here.machine ? 'Check and test it in Settings, then retry.' : `Check and test it in Settings in the app on ${action.targetMachine}, then retry there.`}</p>{action.targetMachine === here.machine && <button type="button" onClick={here.openConnection}><Database size={14}/> Settings › Default connection</button>}</div>}
    {canAct && waitingOn && <p className="waits"><Clock3 size={13}/> {waitingOn}. It cannot start until that action is Done.</p>}
    {canAct && !waitingOn && !form && <div className="action-buttons">{!retry && <button className="reject" disabled={busy} onClick={reject}><X size={16}/> Reject</button>}<button className="approve" disabled={busy} onClick={startApprove}>{retry ? <><RotateCcw size={16}/> Retry</> : <><Check size={16}/>{action.type === 'update' ? 'Install update' : action.mode === 'write' ? 'Approve repair' : 'Approve & run'}</>}</button></div>}
    {canAct && !waitingOn && form && <div className="approve-form">
      {needsTarget && <div className="form-grid"><label>Workspace<input value={form.workspace} onChange={(e) => setForm({ ...form, workspace: e.target.value })} placeholder="Connection / geodatabase" required/></label><label>Version{fileGdb && <span> not needed for a file geodatabase</span>}<input value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} placeholder={fileGdb ? 'File geodatabase: leave empty' : 'Your editing version'} required={!fileGdb}/></label></div>}
      {needsTarget && !here.defaultConnection && action.targetMachine === here.machine && <p className="field-note">Always the same connection? <button type="button" className="link-button" onClick={here.openConnection}>Set a default connection</button> and it is filled in for you.</p>}
      {needsTarget && form.version && request.snapshot.version && form.version !== request.snapshot.version && <p className="form-warn"><CircleAlert size={13}/> The requester is on {String(request.snapshot.version)}; a run on another version will not count as evidence.</p>}
      {action.type === 'update' && <p>{`Approving installs ${action.version} and restarts the app.`}</p>}
      {enterpriseEdit && <label className="confirm-tick"><input type="checkbox" checked={form.confirmEnterprise} onChange={(e) => setForm({ ...form, confirmEnterprise: e.target.checked })}/><span>I have checked this edit to enterprise data on <b>{form.version || '…'}</b></span></label>}
      <div className="action-buttons"><button className="reject" disabled={busy} onClick={() => setForm(undefined)}>Cancel</button><button className="approve" disabled={busy || (needsTarget && (!form.workspace.trim() || versionMissing)) || (enterpriseEdit && !form.confirmEnterprise)} onClick={() => void approve()}><Check size={16}/>{busy ? (action.type === 'update' ? 'Installing…' : 'Running…') : action.type === 'update' ? 'Install and restart' : !needsTarget ? `Run on ${action.targetMachine}` : `Run on ${form.version || (fileGdb ? 'file geodatabase' : '…')}`}</button></div>
    </div>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
  </div>;
}

function RecordDetail({ record, scopeTag }: { record: ActionRecord; scopeTag?: string }) {
  const name = record.runName || (record.runTag ? (scopeTag ? `${record.runTag} · ${scopeTag}` : record.runTag) : undefined);
  return <div className="record-detail">
    {name && <span>Run <b>{name}</b></span>}
    {record.workspace && record.workspace !== '-' && <span>On <b><Paths text={record.workspace}/> @ {record.version}</b></span>}
    {record.approval && <span>{record.approval === 'auto' ? 'Auto-approved' : 'Approved by hand'}</span>}
    {record.loadedCounts && <span className="counts">Loaded {Object.entries(record.loadedCounts).map(([e, n]) => <b key={e} className={n === 0 ? 'zero' : ''}>{e} {n}</b>)}</span>}
    {record.note && <p><Linked text={record.note}/></p>}
    {record.result?.data !== undefined && <details className="run-result"><summary>Result sent to AI</summary><pre><Linked code text={JSON.stringify(record.result.data, null, 2)}/></pre></details>}
  </div>;
}

/** What an action will do, shown in full before anyone approves it. A script is shown as code. */
function ActionParameters({ action, tool }: { action: Action; tool?: Tool }) {
  const { script, ...rest } = (action.parameters || {}) as Record<string, unknown>;
  return <details className="action-params" open={action.mode === 'write'}>
    <summary>{tool?.label || action.tool} · {action.mode === 'write' ? 'review exactly what will change' : 'parameters'}</summary>
    {Object.keys(rest).length > 0 && <pre><Linked code text={JSON.stringify(rest, null, 2)}/></pre>}
    {typeof script === 'string' && <><small>Script (runs with ArcGIS Pro's Python on {action.targetMachine})</small><pre className="script"><Linked code text={script}/></pre></>}
  </details>;
}

/** A newer release exists. The button opens Settings › Updates, where one click installs it. */
function UpdateBanner({ release, current, onOpen }: { release: Release; current: string; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  return <div className={`update-banner${open ? ' open' : ''}`}><Sparkles size={15}/><div role="button" tabIndex={0} aria-expanded={open} title={open ? 'Show less' : 'Show the whole summary'} onClick={() => setOpen(!open)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!open); } }}><b>Version {release.version} is available</b> <small>(this machine: {current}{release.requestId ? ` · built for ${release.requestId}` : ''})</small> <span className="update-summary">{release.summary}</span></div><button onClick={onOpen} title="Installing asks you to type UPDATE in Settings › Updates">Install update</button></div>;
}

function KeyValue({ label, value }: { label: string; value: React.ReactNode }) { return <div className="key-value"><small>{label}</small><span>{value}</span></div>; }
/** Earlier requests that ask the same thing, under the question while it is typed: what the AI answered, and a button to continue there. */
function SimilarRequests({ matches, disabled, onContinue }: { matches: ReturnType<typeof findSimilar<Request>>; disabled: boolean; onContinue: (r: Request) => void }) {
  return <div className="similar" role="status">{matches.length > 0 && <div className="similar-box">
    <p><CornerDownRight size={15}/><span><b>{matches[0].exact ? 'This was already asked.' : 'This looks like an earlier request.'}</b> Continue that thread so the AI keeps its answers and results.</span></p>
    <ul>{matches.map(({ request: r }) => { const answer = r.replies.filter((x) => x.via !== 'person').at(-1); return <li key={r.uid}>
      <div><small><code>{r.id}</code> · {r.archived ? 'Archived' : stateMeta[r.state]?.label || r.state} · {r.createdBy}, {relative(r.createdAt)}</small>
        <span className="similar-question" title={r.question}>{r.question}</span>
        <span className="similar-answer" title={answer?.sections.conclusion}>{answer ? <><b>AI:</b> {answer.sections.conclusion}</> : 'Not answered yet.'}</span></div>
      <button type="button" disabled={disabled} onClick={() => onContinue(r)}>Continue in {r.id}</button></li>; })}</ul>
  </div>}</div>;
}
function NewRequest({ requests, connection, onContinue, onClose, onCreated }: { requests: Request[]; onContinue: (r: Request, text: string, files: File[]) => void; connection?: Health['defaultConnection']; onClose: () => void; onCreated: () => void }) { const [form, setForm] = useState({ question: '', category: 'general' as 'general' | 'gis', subCategory: GIS_SUB_CATEGORIES[0] as string, source: 'feature', dataset: '', workspace: '', version: '', scopeTag: '' }); const gis = form.category === 'gis'; const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const attachments = useAttachments(); const similar = useMemo(() => findSimilar({ question: form.question, scopeTag: form.scopeTag, dataset: gis ? form.dataset : '' }, requests), [form.question, form.scopeTag, form.dataset, gis, requests]); const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setError(''); try { const { screenshots, files } = await attachments.upload(); await api.create({ question: form.question, category: form.category, subCategory: gis ? form.subCategory : undefined, source: gis ? form.source : 'manual', scopeTag: form.scopeTag || undefined, screenshots, files, snapshot: { category: form.category, ...(gis ? { dataset: form.dataset || undefined, workspace: form.workspace || undefined, version: form.version || undefined } : {}), objectIds: [], globalIds: [], attributes: [], geometry: {} } }); onCreated(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not create request'); } finally { setBusy(false); } }; const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: e.target.value }); return <div className="modal-backdrop" onMouseDown={(e) => { if (e.currentTarget === e.target) onClose(); }}><form className="modal" onSubmit={submit}><div className="modal-head"><div><span className="kicker">NEW AI REQUEST</span><h2>What should AI investigate?</h2><p>{gis ? 'The GIS context you give is captured with the question.' : 'Ask anything; choose GIS to add a dataset, workspace and version.'}</p></div><button type="button" onClick={onClose}><X/></button></div><label>Question <span>paste a screenshot with Ctrl+V, or drop a .txt or .csv file</span><textarea autoFocus rows={4} value={form.question} onChange={set('question')} onPaste={attachments.onPaste} onDrop={attachments.onDrop} onDragOver={attachments.onDragOver} placeholder="Describe the issue, unexpected result, or decision you need help with…" required minLength={3}/></label><SimilarRequests matches={similar} disabled={busy} onContinue={(r) => onContinue(r, form.question.trim(), attachments.all())}/><div className="new-pictures"><AttachmentTray attachments={attachments} disabled={busy}/><AttachButton attachments={attachments} disabled={busy}/><small>{attachments.label ? `${attachments.label} attached` : 'Attach a picture or a .txt or .csv file'}</small></div>{attachments.problem && <p className="form-error"><CircleAlert size={15}/>{attachments.problem}</p>}<div className="category-field"><small>Category</small><div className="segmented" role="radiogroup" aria-label="Category">{([['general', 'General'], ['gis', 'GIS']] as const).map(([value, label]) => <button type="button" role="radio" aria-checked={form.category === value} className={form.category === value ? 'on' : ''} key={value} onClick={() => setForm({ ...form, category: value })}>{label}</button>)}</div></div><div className={gis ? 'form-grid' : undefined}>{gis && <label>Sub category<select value={form.subCategory} onChange={set('subCategory')}>{GIS_SUB_CATEGORIES.map((s) => <option key={s}>{s}</option>)}</select></label>}<label>Scope <span>one thread per scope</span><input value={form.scopeTag} onChange={set('scopeTag')} placeholder="e.g. SM + BIV" maxLength={80}/></label></div>{gis && <><div className="form-grid"><label>Source<select value={form.source} onChange={set('source')}><option value="feature">Feature</option><option value="selection">Selection</option><option value="layer">Layer / dataset</option><option value="report-row">Report row</option><option value="run">Job / run</option><option value="map">Map view</option></select></label><label>Dataset or layer <span>optional</span><input value={form.dataset} onChange={set('dataset')} placeholder="e.g. Utilities.WaterMains"/></label></div><div className="form-grid"><label>Workspace <span>optional</span><input value={form.workspace} onChange={set('workspace')} placeholder={connection?.workspace || 'Connection / geodatabase'}/></label><label>Version <span>optional</span><input value={form.version} onChange={set('version')} placeholder={connection && !form.workspace ? connection.version : 'Your editing version'}/></label></div>{connection && !form.workspace.trim() && !form.version.trim() && <p className="field-note">Left empty, this machine's default connection is used.</p>}</>}{error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}<div className="privacy"><ShieldCheck size={18}/><p><b>Context is filtered before it leaves this machine.</b><span>Deny-lists and secret scanning are always enforced on text. Attached files are scanned for secrets but keep every column, and pictures are shared as they are, so remove anything private.</span></p></div><div className="modal-actions"><button type="button" className="cancel" onClick={onClose}>Cancel</button><button className="send" disabled={busy}><Send size={17}/>{busy ? 'Sending…' : similar.length ? 'Send as new request anyway' : 'Send to AI'}</button></div></form></div>; }

const relative = (date: string) => { const mins = Math.floor((Date.now() - new Date(date).getTime()) / 60000); return mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`; };
const formatDate = (date: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(date));
