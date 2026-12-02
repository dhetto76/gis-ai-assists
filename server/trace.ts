/**
 * Diagnosable trace/check logs. One step per line, fixed tags, tag first and OID second:
 *   [PASS] 1042 hop main→service: connected at junction 77
 *   [STOP] 1043 trace stopped — reason: open valve
 * Lines are never repeated, and a tag never appears inside the message.
 * Evaluation is strict by level (hop → path → branch → root): a parent passes only if none of its children fail.
 */

export const TRACE_TAGS = ['PASS', 'FAIL', 'WARN', 'SKIP', 'BRANCH', 'REACHED', 'STOP'] as const;
export type TraceTag = (typeof TRACE_TAGS)[number];
const tagToken = new RegExp(`\\[(?:${TRACE_TAGS.join('|')})\\]\\s*`, 'g');

export class TraceLog {
  readonly lines: string[] = []; private seen = new Set<string>();
  step(tag: TraceTag, oid: string | number, message: string, reason?: string): boolean {
    if (tag === 'STOP' && !reason?.trim()) throw new Error('[STOP] lines need a reason.');
    const text = message.replace(tagToken, '').replace(/\s+/g, ' ').trim();
    const line = `[${tag}] ${oid} ${text}${tag === 'STOP' ? ` — reason: ${reason!.trim()}` : ''}`;
    if (this.seen.has(line)) return false;
    this.seen.add(line); this.lines.push(line); return true;
  }
  toString() { return this.lines.join('\n'); }
}

// ---- Entity filters ----------------------------------------------------------------------------

export type Feature = { oid: string | number; attributes: Record<string, unknown> };
export type EntityDef = { name: string; filter: Record<string, unknown[]> };
export type Classification = { match: true; entity: string } | { match: false; entity: string; label: string; field: string; value: unknown };

/** A feature failing an entity's filter is only a "possible X, needs checking", never X. */
export function classifyFeature(feature: Feature, entity: EntityDef): Classification {
  for (const [field, allowed] of Object.entries(entity.filter)) {
    const value = feature.attributes[field];
    if (!allowed.some((a) => a === value || String(a).toLowerCase() === String(value).toLowerCase()))
      return { match: false, entity: entity.name, field, value, label: `possible ${entity.name}, needs checking: ${field} is ${value === undefined || value === null || value === '' ? '<empty>' : String(value)}` };
  }
  return { match: true, entity: entity.name };
}

// ---- Strict tree evaluation --------------------------------------------------------------------

export type Level = 'root' | 'branch' | 'path' | 'hop';
const childLevel: Record<Level, Level | undefined> = { root: 'branch', branch: 'path', path: 'hop', hop: undefined };

export type Hop = {
  level: 'hop'; oid: string | number; description: string; status: 'pass' | 'fail' | 'warn' | 'skip';
  /** Line passing through a junction that is not one of its ends. */
  passesThroughJunction?: string | number;
  /** Candidate target at the end of this hop, checked against the target entity filter. */
  target?: Feature;
  stopReason?: string;
};
export type TraceNode = { level: Exclude<Level, 'hop'>; oid: string | number; description?: string; children: (TraceNode | Hop)[] };
export type TraceSummary = { passed: boolean; pathsPassed: number; pathsFailed: number; targetsReached: (string | number)[]; possibleTargets: string[]; log: TraceLog };

export function evaluateTrace(root: TraceNode, targetEntity?: EntityDef, log = new TraceLog()): TraceSummary {
  const reached = new Set<string | number>(); const roles = new Map<string | number, string>(); const possible: string[] = [];
  let pathsPassed = 0, pathsFailed = 0;

  const visit = (node: TraceNode | Hop, expected: Level): boolean => {
    if (node.level !== expected) throw new Error(`Trace level ${node.level} found where ${expected} was expected (hop → path → branch → root).`);
    if (node.level === 'hop') {
      const via = node.passesThroughJunction != null ? ` passes through junction ${node.passesThroughJunction} without an end on it` : '';
      const tag: TraceTag = node.status === 'pass' ? 'PASS' : node.status === 'fail' ? 'FAIL' : node.status === 'warn' ? 'WARN' : 'SKIP';
      log.step(tag, node.oid, `${node.description}${via}`);
      if (node.stopReason) log.step('STOP', node.oid, 'trace stopped', node.stopReason);
      if (node.target && targetEntity && node.status !== 'fail') {
        const c = classifyFeature(node.target, targetEntity);
        if (c.match) {
          if (roles.has(node.target.oid) && roles.get(node.target.oid) !== targetEntity.name) log.step('WARN', node.target.oid, `already has role ${roles.get(node.target.oid)}; not also counted as ${targetEntity.name}`);
          else { roles.set(node.target.oid, targetEntity.name); if (!reached.has(node.target.oid)) { reached.add(node.target.oid); log.step('REACHED', node.target.oid, `${targetEntity.name} reached`); } }
        } else { log.step('WARN', node.target.oid, c.label); possible.push(`${node.target.oid}: ${c.label}`); }
      }
      return node.status !== 'fail';
    }
    if (node.level === 'branch') log.step('BRANCH', node.oid, node.description || 'branch');
    const results = node.children.map((child) => visit(child, childLevel[node.level]!));
    const passed = results.every(Boolean);
    if (node.level === 'path') { if (passed) pathsPassed++; else pathsFailed++; log.step(passed ? 'PASS' : 'FAIL', node.oid, `path ${node.description || ''} ${passed ? 'passed' : 'failed: a hop failed'}`); }
    else if (node.level === 'branch' && !passed) log.step('FAIL', node.oid, 'branch failed: a path failed');
    return passed;
  };

  const passed = visit(root, 'root');
  log.step(passed ? 'PASS' : 'FAIL', root.oid, `summary: ${pathsPassed} path${pathsPassed === 1 ? '' : 's'} passed, ${pathsFailed} failed, ${reached.size} target${reached.size === 1 ? '' : 's'} reached${possible.length ? `, ${possible.length} possible target${possible.length === 1 ? '' : 's'} need checking` : ''}`);
  return { passed, pathsPassed, pathsFailed, targetsReached: [...reached], possibleTargets: possible, log };
}
