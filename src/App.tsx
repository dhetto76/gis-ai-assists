import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Archive, ArchiveRestore, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Clock3, Copy, CornerDownRight, Filter, Lock, FolderOpen, HardDrive, Layers3, LockOpen, Map, MessageSquarePlus, Radio, RefreshCw, RotateCcw, Search, Send, Settings, ShieldCheck, Sparkles, X } from 'lucide-react';
import { api } from './api';
import type { Action, ActionRecord, AllowedFolders, Health, Pack, Release, Reply, Request, Tool } from './types';
import { syncProblem } from './sync-status';
import { AttachButton, MAX_PICTURES, PictureTray, SentPictures, usePictures } from './pictures';
import { SettingsPanel, type SectionId } from './settings';
import { rowPill, sourceChip, toggleExpanded, waitingChip } from './request-row';

/** What an action card needs to know about the machine this page runs on. */
type Here = { machine: string; allowedFolders?: number; openFolders: () => void; host?: Health['host']; sync?: Health['sync'] };
const clock = (iso?: string) => iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';

/** What a waiting request tells the person, from the AI host's relay status (or the sync problem that hides its replies). */
function hostLine(host?: Health['host'], sync?: Health['sync']): { title: string; detail: string } {
  const problem = syncProblem(sync);
  if (problem) return { title: 'Replies cannot arrive: sync is failing', detail: `Since ${clock(problem.since)} this machine cannot sync the shared data: ${problem.cause}. The AI host may already have answered; the answer shows here as soon as sync works again. Close any second copy of the app; a stale Git lock is removed automatically after a couple of minutes.` };
  switch (host?.state) {
    case 'answering': return { title: 'AI is answering now', detail: `The AI host started a round at ${clock(host.since)}. Replies usually arrive within a minute or two.` };
    case 'building': return { title: 'AI host is building a new version', detail: `Since ${clock(host.since)}. Building and testing takes 10–20 minutes; this message is answered right after, or sooner if it was sent before the build started.` };
    case 'idle': return { title: 'Sent to the AI host', detail: `The AI host is online (last signal ${clock(host.since)}) and starts on this within seconds.` };
    case 'offline': return { title: 'AI host seems to be offline', detail: `No signal from it since ${clock(host.since)}. This waits safely until it is started again (start-host.bat on the AI host PC).` };
    default: return { title: 'Waiting for AI host', detail: 'Queued safely. The AI host picks it up on its next check (every few minutes).' };
  }
}

const stateMeta: Record<string, { label: string; tone: string }> = {
  'waiting-ai': { label: 'Waiting for AI', tone: 'violet' }, 'waiting-user': { label: 'Waiting for you', tone: 'amber' }, running: { label: 'Running', tone: 'blue' }, answered: { label: 'Answered', tone: 'green' }, closed: { label: 'Closed', tone: 'slate' },
};
const scopeOf = (r: Request) => r.scopeTag || r.snapshot.run?.scopeTag;
/** 'general' or 'gis', as on the server: old requests without one are GIS when they name GIS fields or a GIS source. */
const categoryOf = (r: Request) => r.snapshot.category === 'gis' || r.snapshot.category === 'general' ? r.snapshot.category : (r.source !== 'manual' || ['dataset', 'layer', 'workspace', 'version'].some((k) => String(r.snapshot[k] ?? '').trim()) ? 'gis' : 'general');
type Flash = { requestUid: string; replyUid: string; nonce: number };

export function App() {
  const [requests, setRequests] = useState<Request[]>([]); const [packs, setPacks] = useState<Pack[]>([]); const [health, setHealth] = useState<Health>({ version: '', machine: '', user: '', relay: '', autoApprove: { enabled: false, tools: [] } });
  /** Rows opened in place (by uid). Kept across refreshes; several may be open at once. */
  const [expanded, setExpanded] = useState<string[]>([]); const [creating, setCreating] = useState(false); const [query, setQuery] = useState(''); const [stateFilter, setStateFilter] = useState('all'); const [machineFilter, setMachineFilter] = useState('all');
  const [loading, setLoading] = useState(true); const [toast, setToast] = useState(''); const [flash, setFlash] = useState<Flash>(); const [settings, setSettings] = useState<SectionId>();
  const notify = useCallback((m: string) => { setToast(m); setTimeout(() => setToast(''), 2600); }, []);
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
  const matches = useCallback((r: Request, q = query, s = stateFilter, m = machineFilter) => (s === 'archived' ? !!r.archived : !r.archived && (s === 'all' || r.state === s)) &&(m === 'all' || r.machine === m) && `${r.id} ${r.question} ${r.pack} ${scopeOf(r) || ''}`.toLowerCase().includes(q.toLowerCase()), [query, stateFilter, machineFilter]);
  const filtered = useMemo(() => requests.filter((r) => matches(r)), [requests, matches]);
  const toggle = useCallback((uid: string) => setExpanded((e) => toggleExpanded(e, uid)), []);
  const notifyCopy = useCallback((id: string) => void copyText(id).then((ok) => notify(ok ? `${id} copied` : `Could not copy ${id}`)), [notify]);
  const counts = { ai: requests.filter((r) => r.state === 'waiting-ai').length, you: requests.filter((r) => r.state === 'waiting-user').length, running: requests.filter((r) => r.state === 'running').length };
  const latestOverall = useMemo(() => requests.flatMap((r) => r.replies.filter((reply) => reply.via !== 'person').map((reply) => ({ request: r, reply }))).sort((a, b) => b.reply.at.localeCompare(a.reply.at))[0], [requests]);

  const openLatest = () => {
    if (!latestOverall) return;
    if (!matches(latestOverall.request)) { setQuery(''); setStateFilter('all'); setMachineFilter('all'); }
    const uid = latestOverall.request.uid; setExpanded((e) => e.includes(uid) ? e : [...e, uid]);
    setFlash({ requestUid: latestOverall.request.uid, replyUid: latestOverall.reply.uid, nonce: Date.now() });
  };

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brandmark"><Map size={20}/></div><div><strong>GIS AI</strong><span>ASSIST</span></div></div>
      <button className="new-button" onClick={() => setCreating(true)}><MessageSquarePlus size={18}/> New request <kbd>N</kbd></button>
      <nav><p>Workspace</p><button className="nav-active"><Layers3 size={18}/> Requests <b>{requests.filter((r) => !r.archived).length}</b></button></nav>
      <div className="sidebar-status"><div><span className="pulse"/><strong>AI Host</strong><small>{health.relay !== 'connected' ? 'Periodic sync fallback (relay off)' : ({ idle: 'Online, ready', answering: 'Answering now', building: 'Building a new version', offline: `Offline since ${clock(health.host?.since)}`, unknown: 'Waiting for its first signal' } as const)[health.host?.state ?? 'unknown']}</small></div><Radio size={17}/></div>
      <button className="identity" onClick={() => setSettings(health.release && health.allowedFolders !== 0 ? 'updates' : 'folders')} title="Settings for this machine (allowed folders, …)"><div className="avatar">{health.machine.slice(0,2)}</div><div><strong>{health.machine}</strong><small>GIS machine · v{health.version}{health.autoApprove.enabled ? ' · auto-approve on' : ''}</small></div><span className="identity-gear"><Settings size={16}/>{(health.allowedFolders === 0 || health.release) && <i className="attention" title={[health.release && `Version ${health.release.version} is available`, health.allowedFolders === 0 && 'No folders allowed yet: file actions are refused'].filter(Boolean).join(' · ')}/>}</span></button>
    </aside>
    <main>
      <header><div><h1>Requests</h1><p>Every question, answer, and approved GIS action in one place.</p></div>
        <div className="head-actions"><button className="latest-button" disabled={!latestOverall} onClick={openLatest} title={latestOverall ? `${latestOverall.request.id} · ${formatDate(latestOverall.reply.at)}` : 'No replies yet'}><CornerDownRight size={16}/> Latest reply</button><button className="icon-button" onClick={() => void refresh()} title="Refresh"><RefreshCw size={18}/></button></div></header>
      {health.release && <UpdateBanner release={health.release} current={health.version} notify={notify}/>}
      <section className="stat-strip">
        <Stat icon={<Bot/>} value={counts.ai} label="Waiting for AI" tone="violet"/><Stat icon={<Clock3/>} value={counts.you} label="Waiting for you" tone="amber"/><Stat icon={<Activity/>} value={counts.running} label="Running now" tone="blue"/>{syncProblem(health.sync) ? <div className="relay-card failing" title={syncProblem(health.sync)?.detail}><span className="pulse"/><div><b>Sync failing since {clock(syncProblem(health.sync)?.since)}</b><small>Replies cannot arrive: {syncProblem(health.sync)?.cause}.</small></div></div>
          : <div className="relay-card"><span className="pulse"/><div><b>Delivery active</b><small>{health.relay === 'connected' ? 'Replies arrive by push' : 'Using 3-minute fallback sync'}</small></div></div>}
      </section>
      <section className="workspace">
        <div className="list-panel">
          <div className="toolbar"><div className="search"><Search size={17}/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search requests…"/></div>
            <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)}><option value="all">All states</option><option value="waiting-ai">Waiting for AI</option><option value="waiting-user">Waiting for you</option><option value="running">Running</option><option value="closed">Closed</option><option value="archived">Archived ({requests.filter((r) => r.archived).length})</option></select>
            <select value={machineFilter} onChange={(e) => setMachineFilter(e.target.value)} title="Machine"><option value="all">All machines</option>{machines.map((m) => <option key={m} value={m}>{m}</option>)}</select></div>
          {machineFilter !== 'all' && <div className="filter-banner"><Filter size={14}/><span><b>Filtered</b> to machine {machineFilter} · showing {filtered.length} of {requests.length} requests</span><button onClick={() => setMachineFilter('all')}>Show all machines</button></div>}
          <div className="request-list">{loading ? <Empty text="Loading requests…"/> : filtered.length === 0 ? <Empty text="No requests match this view."/> : filtered.map((r) => { const open = expanded.includes(r.uid); return <div key={r.uid} id={`row-${r.uid}`} className={`request-item${open ? ' open' : ''}`}>
            <RequestRow request={r} open={open} pack={packs.find((p) => p.id === r.pack)?.name || r.pack} onToggle={() => toggle(r.uid)} onCopy={() => notifyCopy(r.id)}/>
            {open && <div className="row-detail"><RequestDetail request={r} pack={packs.find((p) => p.id === r.pack)} tools={packs.flatMap((p) => p.tools || [])} flash={flash?.requestUid === r.uid ? flash : undefined} onClose={() => toggle(r.uid)} notify={notify} here={{ machine: health.machine, allowedFolders: health.allowedFolders, openFolders: () => setSettings('folders'), host: health.host, sync: health.sync }}/></div>}
          </div>; })}</div>
        </div>
      </section>
    </main>
    {creating && <NewRequest packs={packs} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void refresh(); }}/>} {settings && <SettingsPanel machine={health.machine} initial={settings} onClose={() => { setSettings(undefined); void refresh(); }} notify={notify}/>} {toast && <div className="toast"><Check size={17}/>{toast}</div>}
  </div>;
}

function Stat({ icon, value, label, tone }: { icon: React.ReactNode; value: number; label: string; tone: string }) { return <div className={`stat ${tone}`}><div className="stat-icon">{icon}</div><div><b>{value}</b><span>{label}</span></div></div>; }
function Empty({ text }: { text: string }) { return <div className="empty"><Sparkles size={24}/><p>{text}</p></div>; }
function ScopeTag({ value }: { value?: string }) { return value ? <span className="scope-tag" title="Scope unit">{value}</span> : null; }
const pillIcon = { answered: CircleCheck, open: Clock3, closed: Lock, archived: Archive } as const;
/** One line per request: chevron, id (copy), state pill, source / waiting chips, scope and question. Click to open it in place. */
function RequestRow({ request, open, pack, onToggle, onCopy }: { request: Request; open: boolean; pack: string; onToggle: () => void; onCopy: () => void }) {
  const pill = rowPill(request); const Icon = pillIcon[pill.kind]; const source = sourceChip(request.source); const waiting = waitingChip(request); const scope = scopeOf(request);
  const replies = request.replies.length;
  const info = [stateMeta[request.state]?.label, pack, request.machine, relative(request.createdAt), replies && `${replies} repl${replies === 1 ? 'y' : 'ies'}`].filter(Boolean).join(' · ');
  return <div className="request-row" onClick={onToggle} title={info}>
    <button type="button" className="row-chevron" aria-expanded={open} aria-label={open ? `Collapse ${request.id}` : `Expand ${request.id}`} onClick={(e) => { e.stopPropagation(); onToggle(); }}>{open ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</button>
    <span className="row-id-pill"><code>{request.id}</code><button type="button" title={`Copy ${request.id}`} aria-label={`Copy ${request.id}`} onClick={(e) => { e.stopPropagation(); onCopy(); }}><Copy size={12}/></button></span>
    <span className={`row-pill ${pill.tone}`}><Icon size={13}/>{pill.label}</span>
    {source && <span className="row-chip">{source}</span>}
    {waiting && <span className="row-chip waiting-chip" title={request.waitingReason}>{waiting}</span>}
    <span className="row-question">{scope && <>{scope} — </>}{request.question}</span>
  </div>;
}

/** Copies text; falls back to a hidden text box where the Clipboard API is not allowed (plain http on another machine). */
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const box = document.createElement('textarea'); box.value = text; box.style.position = 'fixed'; box.style.opacity = '0'; document.body.appendChild(box); box.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { box.remove(); }
}

function RequestDetail({ request, pack, tools, flash, onClose, notify, here }: { request: Request; pack?: Pack; tools: Tool[]; flash?: Flash; onClose: () => void; notify: (s: string) => void; here: Here }) {
  const latest = request.replies.filter((r) => r.via !== 'person').at(-1); const [flashing, setFlashing] = useState<string>();
  const awaitingAi = request.state === 'waiting-ai' && request.replies.at(-1)?.via === 'person';
  const scrollToReply = useCallback((uid: string) => { requestAnimationFrame(() => { document.getElementById(`reply-${uid}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); setFlashing(uid); setTimeout(() => setFlashing(undefined), 1800); }); }, []);
  useEffect(() => { if (flash) scrollToReply(flash.replyUid); }, [flash, scrollToReply]);
  const open = request.state !== 'closed';
  return <article className="detail">
    <div className="detail-head"><button className="back" onClick={onClose}><ChevronLeft size={18}/></button><div><div className="eyebrow"><code>{request.id}</code><ScopeTag value={scopeOf(request)}/><span>·</span><span>{pack?.name}</span></div><h2 title={request.question}>{request.question}</h2></div>
      <div className="head-side"><span className={`badge ${stateMeta[request.state]?.tone}`}><i/>{request.archived ? 'Archived' : stateMeta[request.state]?.label}</span>{open && latest && <button className="last-reply" onClick={() => scrollToReply(latest.uid)}><CornerDownRight size={13}/> Last reply</button>}</div></div>
    <RequestControls request={request} notify={notify}/>
    <div className="detail-scroll"><section className="context-card"><div className="section-title"><Layers3 size={17}/><h3>Captured context</h3><span>{categoryOf(request) === 'gis' ? `GIS data · ${request.source.replace('-', ' ')}` : 'General'}</span></div><div className="context-grid"><KeyValue label="Workspace" value={String(request.snapshot.workspace || 'Not supplied')}/><KeyValue label="Version" value={String(request.snapshot.version || 'Not supplied')}/><KeyValue label="Dataset" value={String(request.snapshot.dataset || 'General request')}/><KeyValue label="Requested by" value={`${request.createdBy} · ${request.machine}`}/></div></section>
      <div className="timeline"><div className="timeline-item user"><div className="timeline-dot">{request.createdBy.slice(0,1)}</div><div className="message"><div className="message-meta"><b>{request.createdBy}</b><span>{formatDate(request.createdAt)}</span></div><p>{request.question}</p><SentPictures names={request.screenshots}/></div></div>
        {request.replies.map((reply) => reply.via === 'person'
          ? <div id={`reply-${reply.uid}`} className="timeline-item user" key={reply.uid}><div className="timeline-dot">{reply.by.slice(0,1)}</div><div className="message follow-up"><div className="message-meta"><b>{reply.by}</b><span>{formatDate(reply.at)} · follow-up</span></div>{(reply.message || !reply.screenshots?.length) && <p>{reply.message || reply.sections.conclusion}</p>}<SentPictures names={reply.screenshots}/></div></div>
          : <div id={`reply-${reply.uid}`} className={`timeline-item ai ${flashing === reply.uid ? 'flash' : ''}`} key={reply.uid}><div className="timeline-dot"><Bot size={17}/></div><div className="message ai-message"><div className="message-meta"><b>AI Assist</b><span>{formatDate(reply.at)} · v{reply.version}{reply.format === 'legacy' ? ' · earlier format' : ''}</span></div><ReplyView reply={reply}/>{reply.actions.map((action) => <ActionCard key={action.aid} request={request} action={action} tool={tools.find((t) => t.name === action.tool)} notify={notify} here={here}/>)}</div></div>)}
        {open && (!latest || awaitingAi) && <div className="thinking"><span className="thinking-orb"><Bot size={17}/></span><div><b>{hostLine(here.host, here.sync).title}</b><p>{hostLine(here.host, here.sync).detail}</p></div><span className="dots"><i/><i/><i/></span></div>}</div></div>
    {open && <FollowUp request={request} notify={notify}/>}
    <footer className="detail-footer"><span><ShieldCheck size={15}/> Append-only audit trail</span><span>Created {formatDate(request.createdAt)}</span></footer>
  </article>;
}

/**
 * Close / Reopen and Archive / Restore, under the request title. Closing asks for an optional note; archiving asks
 * to confirm. Nothing is deleted: each change is recorded, so the thread stays readable and can be brought back.
 */
function RequestControls({ request, notify }: { request: Request; notify: (s: string) => void }) {
  const [closing, setClosing] = useState(false); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const run = async (verb: 'close' | 'reopen' | 'archive' | 'restore', done: string, text = '') => {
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
function FollowUp({ request, notify }: { request: Request; notify: (s: string) => void }) {
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const pictures = usePictures(); const ready = !!text.trim() || pictures.pictures.length > 0;
  const send = async () => {
    if (!ready || busy) return; setBusy(true); setError('');
    try { const names = await pictures.upload(); await api.followUp(request.uid, text.trim(), names); setText(''); pictures.clear(); notify(names.length ? `Follow-up with ${names.length} picture${names.length === 1 ? '' : 's'} sent to AI` : 'Follow-up sent to AI'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not send the follow-up'); } finally { setBusy(false); }
  };
  return <div className="follow-up-box" onDrop={pictures.onDrop} onDragOver={pictures.onDragOver}>
    <PictureTray pictures={pictures.pictures} onRemove={pictures.remove} disabled={busy}/>
    <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={10000} disabled={busy} onPaste={pictures.onPaste}
      placeholder={`Reply to the AI about ${request.id}… Paste a screenshot with Ctrl+V. (Ctrl+Enter to send)`}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }}/>
    <div className="follow-up-buttons"><AttachButton onFiles={pictures.add} disabled={busy} full={pictures.pictures.length >= MAX_PICTURES}/>
      <button className="send" disabled={busy || !ready} onClick={() => void send()}><Send size={15}/>{busy ? 'Sending…' : 'Send'}</button></div>
    {(error || pictures.problem) && <p className="form-error"><CircleAlert size={15}/>{error || pictures.problem}</p>}
  </div>;
}

function Section({ title, tone, children }: { title: string; tone?: string; children: React.ReactNode }) { return <section className={`reply-section ${tone || ''}`}><h4>{title}</h4>{children}</section>; }
function ReplyView({ reply }: { reply: Reply }) {
  const s = reply.sections;
  return <div className="reply-body">
    <Section title="Conclusion"><p>{s.conclusion}</p></Section>
    {s.failedConnection && <Section title="Failed connection"><p>{s.failedConnection}</p></Section>}
    {s.rootCause && <Section title="Root cause"><p>{s.rootCause.classification} <span className={`confidence ${s.rootCause.confidence}`}>{s.rootCause.confidence} confidence</span></p></Section>}
    {s.evidence.length > 0 && <Section title="Evidence"><ul className="evidence">{s.evidence.map((e, i) => <li key={i}><span className={`etag ${e.tag.toLowerCase()}`}>[{e.tag}]</span><span>{e.text}</span></li>)}</ul></Section>}
    {s.expectedResult && <Section title="Expected result"><p>{s.expectedResult}</p></Section>}
    {s.recommendation && <Section title="Recommendation"><p>{s.recommendation}</p></Section>}
    {s.alternative && <Section title="Alternative"><p>{s.alternative}</p></Section>}
    {s.decisionRequired && <Section title="Decision required" tone="decision"><p>{s.decisionRequired}</p></Section>}
    <div className="status-grid"><KeyValue label="Code updated" value={reply.codeUpdated}/><KeyValue label="Config updated" value={reply.configUpdated}/><KeyValue label="Next action" value={reply.nextAction}/><KeyValue label="Version" value={`v${reply.version}`}/></div>
  </div>;
}

function ActionCard({ request, action, tool, notify, here }: { request: Request; action: Action; tool?: Tool; notify: (s: string) => void; here: Here }) {
  const records = request.actionRecords; const record = records.filter((r) => r.actionAid === action.aid).at(-1);
  const dep = action.dependsOn ? records.filter((r) => r.actionAid === action.dependsOn).at(-1) : undefined;
  const waitingOn = action.dependsOn && dep?.state !== 'done' ? `Waits for ${action.dependsOn}${dep ? ` (${dep.state})` : ' (not started)'}` : '';
  const retry = record?.state === 'failed' && record.transient; const canAct = !request.closed && (!record || retry);
  const lastTarget = [...records].reverse().find((r) => r.workspace && r.version && r.workspace !== '-');
  const [form, setForm] = useState<{ workspace: string; version: string; confirmation: string; confirmEnterprise: boolean }>();
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  // A GIS action may name the workspace (and version) it is meant for: pre-fill it so the person confirms or changes it.
  const named = action.type === 'run' && action.workspace ? action.workspace : '';
  const sameWs = (a?: string) => !!a && a.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === named.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const namedVersion = named ? (action.version || [...records].reverse().find((r) => sameWs(r.workspace) && r.version)?.version || (sameWs(String(request.snapshot.workspace || '')) ? String(request.snapshot.version || '') : '')) : '';
  const startApprove = () => setForm(named && !record?.workspace
    ? { workspace: named, version: namedVersion, confirmation: '', confirmEnterprise: false }
    : { workspace: record?.workspace || String(request.snapshot.workspace || lastTarget?.workspace || ''), version: record?.version || String(request.snapshot.version || lastTarget?.version || ''), confirmation: '', confirmEnterprise: false });
  const approve = async () => { if (!form) return; setBusy(true); setError(''); try { await api.approve(request.uid, action.aid, { workspace: form.workspace, version: form.version }, form.confirmation, enterpriseEdit && form.confirmEnterprise); setForm(undefined); notify(action.type === 'update' ? `Installed ${action.version}. The app is restarting…` : 'Action completed and result sent to AI'); } catch (e) { setError(e instanceof Error ? e.message : 'Could not run action'); } finally { setBusy(false); } };
  const reject = async () => { const reason = prompt('Why are you rejecting this action?') || ''; if (!reason) return; setBusy(true); try { await api.reject(request.uid, action.aid, reason); notify('Action rejected'); } catch (e) { setError(e instanceof Error ? e.message : 'Could not reject action'); } finally { setBusy(false); } };
  const verdict = request.evidence.filter((v) => v.actionAid === action.aid).at(-1);
  const needsTarget = action.type === 'run' && (tool?.target ?? 'gis') === 'gis';
  // File and GIS actions use only the allowed folders. Known only for this machine, so warn only for actions that run here.
  const noFolders = action.type === 'run' && (tool?.target === 'files' || !!action.tool?.startsWith('gis.')) && action.targetMachine === here.machine && here.allowedFolders === 0;
  const confirmWord = action.type === 'update' ? 'UPDATE' : '';
  const fileGdb = !!form && /\.gdb[\\/]?$/i.test(form.workspace.trim()); const versionMissing = needsTarget && !!form && !form.version.trim() && !fileGdb;
  // Only an edit to enterprise (.sde) data asks for more than a click: one ticked box.
  const enterpriseEdit = needsTarget && action.mode === 'write' && !!form && !!form.workspace.trim() && !fileGdb;
  return <div className={`action-card ${action.mode}`}>
    <div className="action-head"><div className="action-icon"><Activity size={18}/></div><div><small>{action.aid} · PROPOSED {action.mode.toUpperCase()} ACTION</small><b>{action.type === 'run' ? action.tool : `Update to ${action.version}`}</b></div>{record && <span className={`record-state ${record.state}`}>{retry ? 'transient error' : record.state}</span>}</div>
    <p>{action.scope}</p>
    {action.type === 'run' && <ActionParameters action={action} tool={tool}/>}
    <div className="action-meta"><span>Target <b>{action.targetMachine}</b></span><span>Requires <b>v{action.requiresVersion}</b></span>{action.dependsOn && <span>Depends on <b>{action.dependsOn}</b></span>}{named && <span>For <b>{named}{action.version ? ` @ ${action.version}` : ''}</b></span>}</div>
    {record && <RecordDetail record={record} scopeTag={scopeOf(request)}/>}
    {verdict && <div className={`verdict ${verdict.isEvidence ? 'ok' : 'bad'}`}><b>{verdict.isEvidence ? 'Usable as evidence' : 'Not evidence'}</b>{verdict.checks.map((c) => <span key={c.name} className={c.ok ? 'ok' : 'bad'} title={c.detail}>{c.ok ? '✓' : '✗'} {c.name}{c.ok ? '' : `: ${c.detail}`}</span>)}</div>}
    {canAct && noFolders && <div className="folder-warning"><CircleAlert size={15}/><p><b>No folders are allowed on {here.machine} yet,</b> so this action will be refused. Approving does not allow a folder. Add the drive or folder it needs first.</p><button type="button" onClick={here.openFolders}><FolderOpen size={14}/> Settings › Allowed folders</button></div>}
    {canAct && waitingOn && <p className="waits"><Clock3 size={13}/> {waitingOn}. It cannot start until that action is Done.</p>}
    {canAct && !waitingOn && !form && <div className="action-buttons">{!retry && <button className="reject" disabled={busy} onClick={reject}><X size={16}/> Reject</button>}<button className="approve" disabled={busy} onClick={startApprove}>{retry ? <><RotateCcw size={16}/> Retry</> : <><Check size={16}/>{action.type === 'update' ? 'Install update' : action.mode === 'write' ? 'Approve repair' : 'Approve & run'}</>}</button></div>}
    {canAct && !waitingOn && form && <div className="approve-form">
      {needsTarget && <div className="form-grid"><label>Workspace<input value={form.workspace} onChange={(e) => setForm({ ...form, workspace: e.target.value })} placeholder="Connection / geodatabase" required/></label><label>Version{fileGdb && <span> not needed for a file geodatabase</span>}<input value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} placeholder={fileGdb ? 'File geodatabase: leave empty' : 'Your editing version'} required={!fileGdb}/></label></div>}
      {needsTarget && form.version && request.snapshot.version && form.version !== request.snapshot.version && <p className="form-warn"><CircleAlert size={13}/> The requester is on {String(request.snapshot.version)}; a run on another version will not count as evidence.</p>}
      {confirmWord && <label>{`Type UPDATE to install ${action.version} and restart the app`}<input value={form.confirmation} onChange={(e) => setForm({ ...form, confirmation: e.target.value })}/></label>}
      {enterpriseEdit && <label className="confirm-tick"><input type="checkbox" checked={form.confirmEnterprise} onChange={(e) => setForm({ ...form, confirmEnterprise: e.target.checked })}/><span>I have checked this edit to enterprise data on <b>{form.version || '…'}</b></span></label>}
      <div className="action-buttons"><button className="reject" disabled={busy} onClick={() => setForm(undefined)}>Cancel</button><button className="approve" disabled={busy || (needsTarget && (!form.workspace.trim() || versionMissing)) || (!!confirmWord && form.confirmation !== confirmWord) || (enterpriseEdit && !form.confirmEnterprise)} onClick={() => void approve()}><Check size={16}/>{busy ? (action.type === 'update' ? 'Installing…' : 'Running…') : action.type === 'update' ? 'Install and restart' : !needsTarget ? `Run on ${action.targetMachine}` : `Run on ${form.version || (fileGdb ? 'file geodatabase' : '…')}`}</button></div>
    </div>}
    {error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}
  </div>;
}

function RecordDetail({ record, scopeTag }: { record: ActionRecord; scopeTag?: string }) {
  const name = record.runName || (record.runTag ? (scopeTag ? `${record.runTag} · ${scopeTag}` : record.runTag) : undefined);
  return <div className="record-detail">
    {name && <span>Run <b>{name}</b></span>}
    {record.workspace && record.workspace !== '-' && <span>On <b>{record.workspace} @ {record.version}</b></span>}
    {record.approval && <span>{record.approval === 'auto' ? 'Auto-approved' : 'Approved by hand'}</span>}
    {record.loadedCounts && <span className="counts">Loaded {Object.entries(record.loadedCounts).map(([e, n]) => <b key={e} className={n === 0 ? 'zero' : ''}>{e} {n}</b>)}</span>}
    {record.note && <p>{record.note}</p>}
    {record.result?.data !== undefined && <details className="run-result"><summary>Result sent to AI</summary><pre>{JSON.stringify(record.result.data, null, 2)}</pre></details>}
  </div>;
}

/** What an action will do, shown in full before anyone approves it. A script is shown as code. */
function ActionParameters({ action, tool }: { action: Action; tool?: Tool }) {
  const { script, ...rest } = (action.parameters || {}) as Record<string, unknown>;
  return <details className="action-params" open={action.mode === 'write'}>
    <summary>{tool?.label || action.tool} · {action.mode === 'write' ? 'review exactly what will change' : 'parameters'}</summary>
    {Object.keys(rest).length > 0 && <pre>{JSON.stringify(rest, null, 2)}</pre>}
    {typeof script === 'string' && <><small>Script (runs with ArcGIS Pro's Python on {action.targetMachine})</small><pre className="script">{script}</pre></>}
  </details>;
}

/** A newer release exists: install it here after typing UPDATE. The app restarts on the new version. */
function UpdateBanner({ release, current, notify }: { release: Release; current: string; notify: (s: string) => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const install = async () => {
    const word = prompt(`Install version ${release.version} on this machine? The app restarts in about a minute.

${release.summary}

Type UPDATE to install.`); if (word === null) return;
    setBusy(true); setError('');
    try { await api.install(release.version, word.trim()); notify(`Installed ${release.version}. The app is restarting…`); } catch (e) { setError(e instanceof Error ? e.message : 'Could not install the update'); setBusy(false); }
  };
  return <div className="update-banner"><Sparkles size={16}/><div><b>Version {release.version} is available</b> <small>(this machine: {current}{release.requestId ? ` · built for ${release.requestId}` : ''})</small><p>{release.summary}</p>{error && <p className="form-error"><CircleAlert size={13}/>{error}</p>}</div><button disabled={busy} onClick={() => void install()}>{busy ? 'Installing…' : 'Install update'}</button></div>;
}

function KeyValue({ label, value }: { label: string; value: string }) { return <div className="key-value"><small>{label}</small><span>{value}</span></div>; }
function NewRequest({ packs, onClose, onCreated }: { packs: Pack[]; onClose: () => void; onCreated: () => void }) { const [form, setForm] = useState({ question: '', category: 'general' as 'general' | 'gis', pack: packs[0]?.id || 'data-qc', source: 'feature', dataset: '', workspace: '', version: '', scopeTag: '' }); const gis = form.category === 'gis'; const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const pictures = usePictures(); const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setError(''); try { const screenshots = await pictures.upload(); await api.create({ question: form.question, category: form.category, pack: form.pack, source: gis ? form.source : 'manual', scopeTag: form.scopeTag || undefined, screenshots, snapshot: { category: form.category, ...(gis ? { dataset: form.dataset || undefined, workspace: form.workspace || undefined, version: form.version || undefined } : {}), objectIds: [], globalIds: [], attributes: [], geometry: {} } }); onCreated(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not create request'); } finally { setBusy(false); } }; const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: e.target.value }); return <div className="modal-backdrop" onMouseDown={(e) => { if (e.currentTarget === e.target) onClose(); }}><form className="modal" onSubmit={submit}><div className="modal-head"><div><span className="kicker">NEW AI REQUEST</span><h2>What should AI investigate?</h2><p>{gis ? 'The GIS context you give is captured with the question.' : 'Ask anything; choose GIS data to add a dataset, workspace and version.'}</p></div><button type="button" onClick={onClose}><X/></button></div><label>Question <span>paste a screenshot with Ctrl+V</span><textarea autoFocus rows={4} value={form.question} onChange={set('question')} onPaste={pictures.onPaste} onDrop={pictures.onDrop} onDragOver={pictures.onDragOver} placeholder="Describe the issue, unexpected result, or decision you need help with…" required minLength={3}/></label><div className="new-pictures"><PictureTray pictures={pictures.pictures} onRemove={pictures.remove} disabled={busy}/><AttachButton onFiles={pictures.add} disabled={busy} full={pictures.pictures.length >= MAX_PICTURES}/><small>{pictures.pictures.length ? `${pictures.pictures.length} picture${pictures.pictures.length === 1 ? '' : 's'} attached` : 'Attach a picture'}</small></div>{pictures.problem && <p className="form-error"><CircleAlert size={15}/>{pictures.problem}</p>}<div className="category-field"><small>Category</small><div className="segmented" role="radiogroup" aria-label="Category">{([['general', 'General'], ['gis', 'GIS data']] as const).map(([value, label]) => <button type="button" role="radio" aria-checked={form.category === value} className={form.category === value ? 'on' : ''} key={value} onClick={() => setForm({ ...form, category: value })}>{label}</button>)}</div></div><div className="form-grid"><label>Domain pack<select value={form.pack} onChange={set('pack')}>{packs.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}</select></label><label>Scope <span>one thread per scope</span><input value={form.scopeTag} onChange={set('scopeTag')} placeholder="e.g. SM + BIV" maxLength={80}/></label></div>{gis && <><div className="form-grid"><label>Source<select value={form.source} onChange={set('source')}><option value="feature">Feature</option><option value="selection">Selection</option><option value="layer">Layer / dataset</option><option value="report-row">Report row</option><option value="run">Job / run</option><option value="map">Map view</option></select></label><label>Dataset or layer <span>optional</span><input value={form.dataset} onChange={set('dataset')} placeholder="e.g. Utilities.WaterMains"/></label></div><div className="form-grid"><label>Workspace <span>optional</span><input value={form.workspace} onChange={set('workspace')} placeholder="Connection / geodatabase"/></label><label>Version <span>optional</span><input value={form.version} onChange={set('version')} placeholder="Your editing version"/></label></div></>}{error && <p className="form-error"><CircleAlert size={15}/>{error}</p>}<div className="privacy"><ShieldCheck size={18}/><p><b>Context is filtered before it leaves this machine.</b><span>Pack deny-lists and secret scanning are always enforced on text. Pictures are shared as they are, so crop out anything private.</span></p></div><div className="modal-actions"><button type="button" className="cancel" onClick={onClose}>Cancel</button><button className="send" disabled={busy}><Send size={17}/>{busy ? 'Sending…' : 'Send to AI'}</button></div></form></div>; }

const relative = (date: string) => { const mins = Math.floor((Date.now() - new Date(date).getTime()) / 60000); return mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`; };
const formatDate = (date: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(date));
