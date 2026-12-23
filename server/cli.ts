/**
 * Tools for the unattended AI round (no GIS access):
 *   npm run cli -- inbox                 requests waiting for AI, with replies, action records and evidence checks
 *   npm run cli -- evidence <AI0001>     evidence checks for every completed run on a request
 *   npm run cli -- reply <file.json>     validate and append a reply (sections format)
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { screenshotPath } from './screenshots.js';
import { attachmentPath, countLines, type Attachment } from './attachments.js';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { store } from './store.js';
import { publish } from './relay.js';
import { ReplySchema, requestCategory } from './model.js';
import { lintNewReply } from './reply-format.js';
import { findTool } from './packs.js';
import { versionAtLeast } from './actions.js';

const [command, arg] = process.argv.slice(2);
const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

async function main() {
  if (command === 'inbox') {
    // Pictures and text files the asker attached, as files the round may open with Read (only files that exist; old SS ids have none).
    const file = async (name: string, locate: (name: string) => string) => { try { const p = locate(name); const rel = path.relative(process.cwd(), p); return (await stat(p)).isFile() ? (rel.startsWith('..') || path.isAbsolute(rel) ? p : rel).split(path.sep).join('/') : undefined; } catch { return undefined; } };
    const waiting = (await store.view()).filter((r) => r.state === 'waiting-ai');
    print(await Promise.all(waiting.map(async (r) => {
      const attached = [...r.screenshots.map((name) => ({ name, from: 'question' })), ...r.replies.filter((x) => x.via === 'person').flatMap((x) => x.screenshots.map((name) => ({ name, from: `follow-up ${x.at}` })))];
      const pictures = (await Promise.all(attached.map(async (p) => ({ ...p, file: await file(p.name, screenshotPath) })))).filter((p) => p.file);
      const sent: (Attachment & { from: string })[] = [...r.files.map((f) => ({ ...f, from: 'question' })), ...r.replies.filter((x) => x.via === 'person').flatMap((x) => x.files.map((f) => ({ ...f, from: `follow-up ${x.at}` })))];
      const attachments = (await Promise.all(sent.map(async ({ name, original, size, from }) => { const found = await file(name, attachmentPath); return found ? [{ name: original, from, size, lines: await countLines(attachmentPath(name)), file: found }] : []; }))).flat();
      // 'general' or 'gis', worked out for old requests that were stored without one.
      const withCategory = { ...r, category: requestCategory(r) };
      return { ...withCategory, ...(pictures.length ? { pictures } : {}), ...(attachments.length ? { attachments } : {}) };
    })));
    return;
  }
  if (command === 'evidence') {
    const request = (await store.view()).find((r) => r.id === arg || r.uid === arg); if (!request) throw new Error(`Request ${arg} not found`);
    print({ id: request.id, requester: { workspace: request.snapshot.workspace, version: request.snapshot.version }, evidence: request.evidence }); return;
  }
  if (command === 'reply') {
    if (!arg) throw new Error('Usage: npm run cli -- reply <file.json>');
    const input = JSON.parse(await readFile(arg, 'utf8'));
    if (!input.sections) throw new Error('New replies must use { sections: { conclusion, ... } }; free-text replies are no longer accepted.');
    const view = await store.view(); const request = view.find((r) => r.uid === input.to || r.id === input.to); if (!request) throw new Error(`Request ${input.to} not found`);
    const reply = ReplySchema.parse({ uid: randomUUID(), via: 'ai', by: 'AI Assist', at: new Date().toISOString(), machine: config.machine, version: config.version, ...input, to: request.uid });
    const { errors, warnings } = lintNewReply(reply.sections, { askerConfirmedFix: input.askerConfirmedFix === true });
    const known = new Set([...request.replies.flatMap((r) => r.actions.map((a) => a.aid)), ...reply.actions.map((a) => a.aid)]);
    const existing = new Set(request.replies.flatMap((r) => r.actions.map((a) => a.aid)));
    for (const action of reply.actions) {
      if (action.type === 'run') {
        const tool = findTool(action.tool);
        if (!tool) errors.push(`Action ${action.aid}: ${action.tool} is not in the catalogue.`);
        else {
          if (tool.mode !== action.mode) errors.push(`Action ${action.aid}: ${action.tool} is a ${tool.mode} tool, so mode must be "${tool.mode}".`);
          const parsed = tool.parameters.safeParse(action.parameters);
          if (!parsed.success) errors.push(`Action ${action.aid}: parameters for ${action.tool}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}.`);
          if (!versionAtLeast(action.requiresVersion, tool.minVersion)) errors.push(`Action ${action.aid}: ${action.tool} needs requiresVersion ${tool.minVersion} or later.`);
        }
        if (action.targetMachine !== request.machine) warnings.push(`Action ${action.aid} targets ${action.targetMachine}, but the request came from ${request.machine}.`);
      }
      if (existing.has(action.aid)) errors.push(`Action id ${action.aid} is already used on this request.`);
      if (action.dependsOn && !known.has(action.dependsOn)) errors.push(`Action ${action.aid} depends on unknown action ${action.dependsOn}.`);
      if (action.dependsOn && reply.actions.some((a) => a.aid === action.dependsOn)) warnings.push(`Action ${action.aid} depends on ${action.dependsOn} in the same reply; attach only the first action and add the next when its result returns.`);
    }
    for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
    if (errors.length) { for (const e of errors) process.stderr.write(`error: ${e}\n`); process.exit(2); }
    const { askerConfirmedFix: _ignored, ...record } = reply as typeof reply & { askerConfirmedFix?: boolean };
    await store.append('replies', record); await publish('ai-reply'); print({ written: record.uid, to: request.id }); return;
  }
  throw new Error('Usage: npm run cli -- inbox | evidence <id> | reply <file.json>');
}
main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : error}\n`); process.exit(1); });
