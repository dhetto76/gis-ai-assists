import { mkdir, appendFile, writeFile } from 'node:fs/promises';
import { lockHolder as holderOf, takeLock } from './instance-lock.js';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { store } from './store.js';
import { heartbeatDue, subscribe, publish } from './relay.js';
import { syncData } from './git-sync.js';
import { resolveHostCommand, killTree } from './host-command.js';
import { pullOwnCode, restartApp } from './self-update.js';
import { runDevelopTasks, developTasksWaiting } from './develop.js';
import { nameOf, parseStreamLine, plain, roundOutcome, splitLines, type RoundResult } from './host-activity.js';
import { RoundGate, requestMark, spentOn, waitingOnPeople, type RoundRecord } from './host-rounds.js';

const logDir = path.resolve('logs'); const rawDir = path.join(logDir, 'raw'); const lockPath = path.resolve('server/.ai-host.lock');
const dayLog = () => path.join(logDir, `AI Host ${new Date().toISOString().slice(0, 10)}.log`);

const lockHolder = () => holderOf(lockPath);
const todaysCost = async () => spentOn(await store.rounds().catch(() => []), config.machine);
const money = (n: number) => `$${n.toFixed(2)}`;
const limits = () => `${config.host.roundBudget ? `${money(config.host.roundBudget)} per round` : 'no round cost limit'} (GIS_AI_ROUND_BUDGET_USD), ${config.host.dailyBudget ? `${money(config.host.dailyBudget)} per day` : 'no daily limit'} (GIS_AI_DAILY_BUDGET_USD), ${Math.round(config.host.timeout / 60000)} min per round`;

/**
 * `npm run ai-host:status` (BRD FR-32): is the AI host listening here, and what did today's rounds cost. A chat session
 * on this machine runs it before working the inbox by hand: two would race on Git and answer twice.
 */
if (process.argv.includes('--status')) {
  const holder = await lockHolder();
  console.log(holder ? `AI Host RUNNING on ${config.machine} (process ${holder.pid}, since ${holder.since}). Do not work the inbox from a chat session: the host does it. Read its log first: ${dayLog()}`
    : `AI Host not running on ${config.machine}: a chat session may work the inbox.`);
  console.log(`Today's AI rounds on ${config.machine}: ${money(await todaysCost())}. Limits: ${limits()}.`);
  process.exit(holder ? 0 : 3);
}

/** `npm run ai-host:stop`: stops the AI host on this machine, also one whose window is gone. start-host.bat offers it. */
if (process.argv.includes('--stop')) {
  const holder = await lockHolder();
  if (!holder) { console.log(`AI Host not running on ${config.machine}.`); process.exit(0); }
  if (process.platform === 'win32') {
    // The number in the lock may belong to another program by now: stop it only if it really is the AI host.
    const command = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${holder.pid}').CommandLine`], { encoding: 'utf8', windowsHide: true });
    if (!/server[\\/]ai-host\.ts/.test(command)) { console.error(`Process ${holder.pid} is not the AI Host; nothing was stopped. Delete ${lockPath} and start the host again.`); process.exit(1); }
    execFileSync('taskkill', ['/pid', String(holder.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else process.kill(holder.pid, 'SIGTERM');
  for (let i = 0; i < 20 && await lockHolder(); i++) await new Promise((r) => setTimeout(r, 250));
  if (await lockHolder()) { console.error(`Could not stop the AI Host (process ${holder.pid}).`); process.exit(1); }
  console.log(`Stopped the AI Host (process ${holder.pid}).`); process.exit(0);
}

await mkdir(rawDir, { recursive: true });
// A lock left behind by a host that was killed (e.g. Ctrl+C on Windows skips the cleanup) is taken over.
const taken = await takeLock(lockPath);
if ('holder' in taken) { console.error(`AI Host is already running (process ${taken.holder.pid}).`); process.exit(1); }
if (taken.tookStale) console.log('Removed a stale lock left by an AI Host that is no longer running.');
const lock = taken.lock;

/**
 * The readable log (FR-35): one file per day, every line with the time and the machine doing the work, steps indented
 * under the round they belong to. Claude's full output goes to logs/raw/ (FR-38).
 */
const log = async (text: string, indent = 0) => {
  const lead = `${new Date().toLocaleTimeString()}  [${config.machine}]  `; const pad = '    '.repeat(indent);
  const lines = String(text).split('\n').filter((l, i) => i === 0 || l.trim());
  const out = lines.map((l, i) => `${i ? ' '.repeat(lead.length) : lead}${pad}${l}`).join('\n') + '\n';
  process.stdout.write(out); await appendFile(dayLog(), out);
};
/** The AI command of the round in progress, stopped together with the host. */
let working: ChildProcess | undefined;
let idleSentAt = 0, relayTrouble = '';
/** Tells the apps the host is idle: after work, and otherwise only as often as they need to keep showing it online. */
async function heartbeat() {
  if (!config.relay.enabled || !heartbeatDue(idleSentAt, Date.now(), config.syncInterval)) return;
  const sent = await publish('host-idle'); const trouble = sent.delivered ? '' : sent.reason ?? 'unknown';
  if (sent.delivered) idleSentAt = Date.now();
  if (trouble && trouble !== relayTrouble) await log(`!! The relay refused the "online" signal (${trouble}): the apps may show this host as offline, but requests are still answered.${trouble.includes('429') ? ' 429 means its free daily message limit is used up.' : ''}`);
  relayTrouble = trouble;
}
let running = false, pending = false, dailyNoticeFor = '', lastIdleNotice = '', syncOffSaid = false;
const every = () => config.syncInterval >= 60_000 ? `${Math.round(config.syncInterval / 60000)} min` : `${Math.round(config.syncInterval / 1000)} s`;
const gate = new RoundGate(config.host.retries);

/** Two-way sync of the shared data: pull before reading the inbox, push replies after a round. Never skips silently. */
async function sync(message: string) {
  if (!config.gitSync.enabled) { if (!syncOffSaid) await log('Sync: Git sync is off (GIS_AI_GIT_SYNC=false); using local data only.', 1); syncOffSaid = true; return; }
  const result = await syncData(config.dataDir, { message, machine: config.machine });
  for (const note of result.notes) await log(`Sync: ${note}`, 1);
  for (const warning of result.warnings) await log(warning, 1);
}

const waitingForAi = async () => (await store.view()).filter((r) => r.state === 'waiting-ai');

/** Claude's command line: the configured command and args, streamed JSON for the readable log, the cost limit, the permissions. */
function claudeArgs() {
  const args = [...config.host.args];
  if (!args.includes('--output-format')) args.push('--output-format', 'stream-json', '--verbose');
  if (config.host.roundBudget > 0 && !args.includes('--max-budget-usd')) args.push('--max-budget-usd', String(config.host.roundBudget));
  // FR-22: the unattended preamble. Plain words only: on Windows the command line may pass through cmd.exe.
  args.push('--append-system-prompt', 'You are running UNATTENDED from the AI Host and no one is watching. Do the whole round without asking questions; a decision that belongs to a person goes in the reply as DECISION REQUIRED. Skip the chat-session check in step 0.');
  if (config.host.allowedTools.length) args.push('--allowedTools', ...config.host.allowedTools);
  return args;
}

async function round(trigger: string) {
  if (running) { pending = true; return; } running = true;
  try {
    if (config.host.autoPull) {
      const own = await pullOwnCode(); if (own.note) await log(own.note);
      if (own.changed) { await lock.release(); await restartApp('AI Host code was updated.'); }
    }
    await sync(`AI host sync (${config.machine})`);
    const waiting = await waitingForAi(); const { todo, held } = gate.select(waiting);
    if (!todo.length) {
      // Periodic checks are logged only when what they see changes; signals and start-up always are.
      const notice = `nothing new is waiting for AI.${held.length ? ` ${held.length} request${held.length === 1 ? '' : 's'} held until something changes (${held.map((h) => `${h.id}: ${h.why}`).join('; ')}); a follow-up or a restart tries again.` : ''}`;
      if (trigger !== 'Periodic sync' || notice !== lastIdleNotice) await log(`${trigger}: ${notice}`);
      lastIdleNotice = notice;
      return;
    }
    lastIdleNotice = '';
    await log('');
    await log(`===== Round started on ${config.machine} (${trigger}) =====`);
    await log(`${todo.length} waiting for AI:`, 1);
    for (const r of todo) await log(`${r.id} from ${r.machine} (${r.waitingReason}): ${r.question.split('\n')[0].slice(0, 110)}`, 2);
    const spent = await todaysCost(); const today = new Date().toDateString();
    if (config.host.dailyBudget && spent >= config.host.dailyBudget) {
      // NFR-09: the daily limit pauses the rounds; the requests keep waiting. Said once a day, not at every check.
      if (dailyNoticeFor !== today) {
        dailyNoticeFor = today;
        await log(`!! Not starting the AI: today's rounds on ${config.machine} cost ${money(spent)}, the daily limit is ${money(config.host.dailyBudget)} (GIS_AI_DAILY_BUDGET_USD). The requests stay waiting until tomorrow, or raise the limit and restart the AI Host.`, 1);
        await record({ start: new Date().toISOString(), trigger, ids: todo.map((r) => r.id), seconds: 0, cost: 0, turns: 0, outcome: 'skipped-daily-limit' });
      }
      return;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-'); const rawPath = path.join(rawDir, `${stamp}.jsonl`); const started = Date.now(); const start = new Date().toISOString();
    await log(`The AI is working on it on ${config.machine} (step by step below). It may not run GIS tools or ask blocking questions.`, 1); idleSentAt = 0; void publish('host-answering', { ids: todo.map((r) => r.id) });
    const host = await resolveHostCommand(config.host.command, claudeArgs());
    const child = spawn(host.command, host.args, { cwd: process.cwd(), shell: host.shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIS_AI_UNATTENDED: '1' } });
    working = child;
    let raw = '', buffer = '', final: RoundResult | undefined, lastText = '';
    const show = async (line: string) => {
      for (const event of parseStreamLine(line)) {
        if (event.kind === 'text') { lastText = event.text; await log(`AI: ${event.text}`, 2); }
        else if (event.kind === 'step') await log(event.text, 2);
        else if (event.kind === 'step-failed') await log(`(that step failed: ${event.text})`, 3);
        else if (event.kind === 'raw') await log(event.text, 2);
        else final = event.result;
      }
    };
    let chain = Promise.resolve();
    child.stdout.on('data', (chunk) => { raw += chunk; void writeFile(rawPath, raw); const split = splitLines(buffer + chunk); buffer = split.rest; for (const line of split.lines) chain = chain.then(() => show(line)); });
    child.stderr.on('data', (chunk) => { raw += chunk; void writeFile(rawPath, raw); });
    const result = await new Promise<{ code: number | null; timedOut: boolean }>((resolve) => { let timedOut = false; const timer = setTimeout(() => { timedOut = true; killTree(child); }, config.host.timeout); child.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut }); }); child.on('error', (error) => { clearTimeout(timer); void log(`Could not start the AI command: ${error.message}`, 1); resolve({ code: -1, timedOut: false }); }); });
    working = undefined;
    if (buffer.trim()) chain = chain.then(() => show(buffer));
    await chain;

    const seconds = Math.round((Date.now() - started) / 1000); const took = `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
    const outcome = roundOutcome(result.code, result.timedOut, final); const cost = final?.cost ?? 0;
    await record({ start, trigger, ids: todo.map((r) => r.id), seconds, cost: Math.round(cost * 10000) / 10000, turns: final?.turns ?? 0, outcome, raw: nameOf(rawPath) });
    const day = ` Today on ${config.machine}: ${money(await todaysCost())}${config.host.dailyBudget ? ` of ${money(config.host.dailyBudget)}` : ''}.`;
    if (outcome === 'done') {
      await log(`The AI finished in ${took}${cost ? `, cost ${money(cost)}` : ''}.${day}`, 1);
      const summary = final?.text ? plain(final.text) : '';
      if (summary && summary !== lastText) { await log('Its summary:', 1); await log(summary, 2); }
    } else if (outcome === 'budget') await log(`!! The AI stopped at the round cost limit (${money(config.host.roundBudget)}, GIS_AI_ROUND_BUDGET_USD) after ${took}. What it finished is pushed; the rest is held until something changes.${day} Full output: ${nameOf(rawPath)}`, 1);
    else if (outcome === 'timeout') await log(`!! The round stopped at the ${Math.round(config.host.timeout / 60000)} minute limit.${day} Full output: ${nameOf(rawPath)}`, 1);
    else await log(`The AI could NOT answer after ${took}: ${final?.text ? final.text.slice(0, 200) : `exit code ${result.code}`}. Full output: ${nameOf(rawPath)}`, 1);

    // Push the replies before signalling, so the signal never arrives first, and before any development round,
    // which can take many minutes: the asker sees "a new version is being built" at once, not when it is done.
    await sync(`AI replies (${config.machine})`);
    if (outcome !== 'failed') {
      const sent = await publish('ai-reply');
      await log(sent.delivered ? 'Told the apps: the answer is in the shared data (they pull and show it now).' : `The apps were not signalled (${sent.reason}); they see the answer at their next sync.`, 1);
    }
    const after = await waitingForAi();
    for (const h of gate.after(todo.map((r) => ({ id: r.id, mark: requestMark(r) })), outcome, after)) await log(`${h.id} is held until something changes: ${h.why}.`, 1);
    if (outcome === 'failed') {
      const retrying = todo.filter((r) => gate.failureCount(r.id) > 0);
      if (retrying.length) await log(`Will try again at the next check (in up to ${every()}): ${retrying.map((r) => `${r.id} (failure ${gate.failureCount(r.id)} of ${config.host.retries + 1})`).join(', ')}.`, 1);
    }
    const people = waitingOnPeople(await store.view(), config.version);
    if (people.length) { await log('Waiting for a person on the GIS machines (nothing starts there until then):', 1); for (const w of people) await log(`- ${w}`, 2); }

    if (await developTasksWaiting()) { idleSentAt = 0; await publish('host-building'); }
    const built = await runDevelopTasks(log, { onStart: ({ requestId, version }) => publish('host-building', { ids: [requestId], version }) });
    if (built.length) {
      await log(`Development: ${built.map((o) => o.status === 'released' ? `released ${o.version}` : o.status).join(', ')}.`, 1);
      await sync(`AI development (${config.machine})`); await publish('ai-reply'); await log('Development reply signal sent.', 1);
    }
  } catch (error) { await log(`Round failed: ${error instanceof Error ? error.message : error}`, 1); }
  finally {
    running = false;
    if (pending) { pending = false; setTimeout(() => void round('Queued signal'), 500); }
    else void heartbeat(); // pages show the host as offline when it stops coming
  }
}

/** One record per round in the shared data (FR-99): cost, duration and outcome, for the daily limit and for reporting. */
async function record(fields: Omit<RoundRecord, 'uid' | 'host' | 'version'>) {
  const entry: RoundRecord = { uid: randomUUID(), host: config.machine, version: config.version, ...fields };
  await store.append('rounds', entry).catch((e) => log(`(Could not write the round record: ${e instanceof Error ? e.message : e})`, 1));
}

const abort = new AbortController(); const shutdown = async () => { abort.abort(); if (working) killTree(working); await log('AI Host stopped.'); await lock.release(); process.exit(0); };
process.on('SIGINT', () => void shutdown()); process.on('SIGTERM', () => void shutdown());
process.on('SIGHUP', () => void shutdown()); // Windows: the window was closed
await log('');
await log(`===== AI Host started on ${config.machine} (version ${config.version}) =====`);
await log(`Limits: ${limits()}. Today so far: ${money(await todaysCost())}.`);
await log(config.relay.enabled && config.relay.topic ? `Listening for requests on the relay (secret topic), and checking every ${every()}. Log: ${dayLog()}` : `The relay is off: checking for requests every ${every()} only. Log: ${dayLog()}`);
void round('Start-up');
setInterval(() => void round('Periodic sync'), config.syncInterval);
void subscribe((signal) => { if (signal === 'ai-request') { void log('Request signal received.'); void round('Signal'); } }, abort.signal);
