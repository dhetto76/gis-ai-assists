import type { Health } from './types.js';

/**
 * The data sync has failed at least twice in a row (once is usually a network blip): replies from the AI host cannot
 * arrive here, whatever the relay says. Returns the cause in plain words, or nothing when sync works.
 */
export function syncProblem(sync?: Health['sync']): { since?: string; cause: string; detail: string } | undefined {
  if (!sync?.enabled || (sync.failures ?? 0) < 2 || !sync.warnings.length) return undefined;
  const detail = sync.warnings[0].replace(/^WARNING:\s*/, '');
  const cause = /\.lock\b|cannot lock ref|local ref|reference broken|unable to resolve reference|file exists/i.test(detail) ? 'a Git lock in the data folder (left by a second copy of the app or a Git command that was cut off)'
    : /fetch failed|could not resolve host|unable to access|timed out|connection/i.test(detail) ? 'the shared data on GitHub cannot be reached from this machine'
    : /push failed/i.test(detail) ? 'this machine cannot send its changes to the shared data'
    : /rebase/i.test(detail) ? 'a conflict in the data folder that needs a person'
    : 'a Git error in the data folder';
  return { since: sync.failingSince, cause, detail };
}
