import { mkdir, open, appendFile, writeFile, unlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { config } from './config.js';
import { store } from './store.js';
import { subscribe, publish } from './relay.js';
import { syncData } from './git-sync.js';

const logDir = path.resolve('logs'); const rawDir = path.join(logDir, 'raw'); const lockPath = path.resolve('server/.ai-host.lock');
await mkdir(rawDir, { recursive: true });
let lock; try { lock = await open(lockPath, 'wx'); await lock.write(`${process.pid}\n${new Date().toISOString()}`); } catch { console.error('AI Host is already running.'); process.exit(1); }
const dayLog = () => path.join(logDir, `AI Host ${new Date().toISOString().slice(0, 10)}.log`);
const log = async (text: string) => { const line = `${new Date().toLocaleTimeString()}  ${text}\n`; process.stdout.write(line); await appendFile(dayLog(), line); };
let running = false, pending = false;

/** Two-way sync of the shared data: pull before reading the inbox, push replies after a round. Never skips silently. */
async function sync(message: string) {
  if (!config.gitSync.enabled) { await log('Sync: Git sync is off (GIS_AI_GIT_SYNC=false); using local data only.'); return; }
  const result = await syncData(config.dataDir, { message, machine: config.machine });
  for (const note of result.notes) await log(`Sync: ${note}`);
  for (const warning of result.warnings) await log(warning);
}

async function waitingCount() { return (await store.view()).filter((r) => r.state === 'waiting-ai').length; }
async function round(trigger: string) {
  if (running) { pending = true; return; } running = true;
  try {
    await sync(`AI host sync (${config.machine})`);
    const count = await waitingCount(); await log(`${trigger}: inbox contains ${count} request${count === 1 ? '' : 's'} waiting for AI.`); if (!count) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-'); const rawPath = path.join(rawDir, `${stamp}.jsonl`); const started = Date.now();
    await log('Starting unattended AI round. The AI may not run GIS tools or ask blocking questions.');
    const child = spawn(config.host.command, config.host.args, { cwd: process.cwd(), shell: false, windowsHide: true, env: { ...process.env, GIS_AI_UNATTENDED: '1' } }); let raw = '';
    child.stdout.on('data', (chunk) => { raw += chunk; void writeFile(rawPath, raw); }); child.stderr.on('data', (chunk) => { raw += chunk; void writeFile(rawPath, raw); });
    const result = await new Promise<{ code: number | null; timedOut: boolean }>((resolve) => { let timedOut = false; const timer = setTimeout(() => { timedOut = true; child.kill(); }, config.host.timeout); child.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut }); }); child.on('error', (error) => { clearTimeout(timer); void log(`Could not start AI command: ${error.message}`); resolve({ code: -1, timedOut: false }); }); });
    await log(result.timedOut ? `Round stopped at the ${Math.round(config.host.timeout / 60000)} minute limit.` : `Round finished in ${Math.round((Date.now() - started) / 1000)}s with exit code ${result.code}.`);
    await sync(`AI replies (${config.machine})`); // push the replies before signalling, so the signal never arrives first
    if (result.code === 0) { await publish('ai-reply'); await log('Reply signal sent.'); }
  } catch (error) { await log(`Round failed: ${error instanceof Error ? error.message : error}`); }
  finally { running = false; if (pending) { pending = false; setTimeout(() => void round('Queued signal'), 500); } }
}

const abort = new AbortController(); const shutdown = async () => { abort.abort(); await lock.close(); await unlink(lockPath).catch(() => {}); process.exit(0); };
process.on('SIGINT', () => void shutdown()); process.on('SIGTERM', () => void shutdown());
await log('AI Host listening. Running start-up catch-up check.'); void round('Start-up');
setInterval(() => void round('Periodic sync'), config.syncInterval);
void subscribe((signal) => { if (signal === 'ai-request') { void log('Request signal received.'); void round('Signal'); } }, abort.signal);
