/**
 * The AI host's readable activity log (BRD FR-35 – FR-38). Claude runs with --output-format stream-json; each line it
 * prints is turned here into one plain sentence: what it is doing, and where that information comes from. The raw
 * stream is kept separately for debugging. Pure functions only, so the wording is tested without a real round.
 */
import path from 'node:path';

/** Claude's final result for a round: its last words, cost, turns, and whether it ended in an error or at the budget. */
export type RoundResult = { text: string; cost: number; turns: number; error: boolean; budget: boolean };
export type StreamEvent =
  | { kind: 'text'; text: string }
  | { kind: 'step'; text: string }
  | { kind: 'step-failed'; text: string }
  | { kind: 'result'; result: RoundResult }
  | { kind: 'raw'; text: string };

/** Claude writes Markdown; the log is plain text. Drops code fences, **bold**, `code` and # headings; keeps - bullets. */
export function plain(text: string): string {
  return String(text ?? '').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('```')).map((line) => line
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^(\s*)#+\s+/, '$1').replace(/^(\s*)[*-]\s+/, '$1- ').trimEnd()).join('\n');
}

export const short = (text: unknown, n = 160) => { const t = String(text ?? '').split(/\s+/).filter(Boolean).join(' '); return t.length <= n ? t : `${t.slice(0, n - 1)}…`; };

/** A path as the log shows it: relative to the app folder when inside it, forward slashes. */
export function nameOf(file: unknown, cwd = process.cwd()): string {
  const p = String(file ?? ''); if (!p) return '';
  const rel = path.relative(cwd, path.resolve(cwd, p));
  return (rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p).split(path.sep).join('/');
}

const fields = (input: Record<string, unknown>) => ['command', 'file_path', 'path', 'pattern', 'glob'].map((k) => String(input[k] ?? '')).join(' ').replace(/\\/g, '/').toLowerCase();

/**
 * Where a step's information comes from (FR-36). The AI host never reads GIS data itself: everything it knows came
 * from the requester's machine through the data store, or is the app's own code.
 */
export function sourceOf(input: Record<string, unknown>): string {
  const text = fields(input);
  if (/screenshots\//.test(text)) return 'picture from the asker (via data store)';
  if (/attachments\//.test(text)) return 'file from the asker (via data store)';
  if (/npm run cli -- (inbox|evidence)/.test(text)) return 'requests and results from the GIS machines (via data store)';
  if (/npm run cli -- reply|logs\/replies\//.test(text)) return 'reply to the asker';
  if (/logs\/develop\//.test(text)) return 'request for a new version';
  if (/(^|[\s/])(server|src)\/|\.(ts|tsx)\b/.test(text)) return 'app code';
  if (/\.claude\//.test(text)) return 'AI instructions';
  return '';
}

/** One plain sentence for a tool call, without its source. */
export function describeTool(name: string, input: Record<string, unknown> = {}): string {
  const file = nameOf(input.file_path);
  switch (name) {
    case 'Read': return /screenshots\//.test(file) ? `Looking at picture ${path.basename(file)}` : /attachments\//.test(file) ? `Reading attached file ${path.basename(file)}` : `Reading ${file}`;
    case 'Edit': case 'MultiEdit': return `Editing ${file}`;
    case 'Write': return /logs\/replies\//.test(file) ? `Writing the reply ${path.basename(file)}` : /logs\/develop\//.test(file) ? `Asking for a new version: ${file}` : `Writing ${file}`;
    case 'Grep': return `Searching for “${short(input.pattern, 80)}”${input.path ? ` in ${nameOf(input.path)}` : ''}`;
    case 'Glob': return `Looking for files ${String(input.pattern ?? '')}`;
    case 'Bash': case 'PowerShell': {
      const command = String(input.command ?? '');
      if (/npm run cli -- inbox/.test(command)) return 'Reading the inbox';
      const evidence = /npm run cli -- evidence\s+(\S+)/.exec(command); if (evidence) return `Checking the evidence for ${evidence[1]}`;
      const reply = /npm run cli -- reply\s+(\S+)/.exec(command); if (reply) return `Posting the reply ${path.basename(reply[1].replace(/["']/g, ''))}`;
      return `Running: ${short(input.description || command, 120)}`;
    }
    case 'Agent': case 'Task': return `Asking the ${String(input.subagent_type || 'helper')} agent: ${short(input.description || input.prompt, 100)}`;
    case 'TodoWrite': return 'Updating its to-do list';
    case 'Skill': return `Using skill ${String(input.skill ?? '')}`;
    default: return name;
  }
}

export function describeStep(name: string, input: Record<string, unknown> = {}): string {
  const source = sourceOf(input); const line = describeTool(name, input);
  return source ? `${line}   <- ${source}` : line;
}

/** Turns one line of Claude's stream-json output into events for the log. Lines that are not JSON are kept as raw text. */
export function parseStreamLine(line: string): StreamEvent[] {
  if (!line.trim()) return [];
  let event: Record<string, unknown>;
  try { event = JSON.parse(line) as Record<string, unknown>; } catch { return [{ kind: 'raw', text: line.trim() }]; }
  const content = ((event.message as { content?: unknown })?.content ?? []) as Array<Record<string, unknown>>;
  if (event.type === 'assistant' && Array.isArray(content)) {
    return content.flatMap((part): StreamEvent[] => {
      if (part.type === 'text' && String(part.text ?? '').trim()) return [{ kind: 'text', text: plain(String(part.text)) }];
      if (part.type === 'tool_use') return [{ kind: 'step', text: describeStep(String(part.name ?? ''), (part.input ?? {}) as Record<string, unknown>) }];
      return [];
    });
  }
  if (event.type === 'user' && Array.isArray(content)) {
    return content.flatMap((part): StreamEvent[] => {
      if (part?.type !== 'tool_result' || !part.is_error) return [];
      const body = Array.isArray(part.content) ? (part.content as Array<{ text?: string }>).map((b) => b?.text ?? '').join(' ') : part.content;
      return [{ kind: 'step-failed', text: short(body, 200) }];
    });
  }
  if (event.type === 'result') {
    const text = String(event.result ?? '') || (Array.isArray(event.errors) ? event.errors.map(String).join('; ') : '');
    const budget = /budget/i.test(String(event.subtype ?? ''));
    return [{ kind: 'result', result: { text, cost: Number(event.total_cost_usd) || 0, turns: Number(event.num_turns) || 0, budget,
      // An API error (expired certificate, network, overload) can end the round with exit code 0: it is still a failure.
      error: !budget && (event.is_error === true || /^API Error/i.test(text)) } }];
  }
  return [];
}

export type Outcome = 'done' | 'failed' | 'budget' | 'timeout';
/** How a round ended. A round that answered nothing because of an error is 'failed' even when the exit code is 0. */
export function roundOutcome(code: number | null, timedOut: boolean, result?: RoundResult): Outcome {
  if (timedOut) return 'timeout';
  if (result?.budget) return 'budget';
  if (result?.error) return 'failed';
  if (code !== 0) return 'failed';
  return 'done';
}

/** Splits a chunked stream into whole lines; returns the lines and the unfinished rest. */
export function splitLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split(/\r?\n/); const rest = parts.pop() ?? '';
  return { lines: parts, rest };
}
