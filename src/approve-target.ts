/**
 * The workspace and version the approval form starts with. Both always come from the same place, so a workspace is
 * never paired with another one's version.
 */
export type Target = { workspace: string; version: string };
type Partly = { workspace?: string; version?: string };
const norm = (p = '') => p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export function startTarget({ own, named, snapshot, records, fallback }: {
  /** This action's own earlier run (a retry). */ own?: Partly;
  /** The workspace the action says it is for. */ named?: Partly;
  /** What the requester captured. */ snapshot?: Partly;
  /** This request's action records, oldest first. */ records: Partly[];
  /** Settings › Default connection on this machine. */ fallback?: Target;
}): Target {
  const used = records.filter((r) => r.workspace && r.version && r.workspace !== '-').reverse();
  /** The version that goes with a workspace when it was given without one. */
  const versionFor = (workspace: string) => [...used, snapshot, fallback].find((t) => t?.version && norm(t.workspace) === norm(workspace))?.version ?? '';
  const pick = [own, named, snapshot, used[0], fallback].find((t) => t?.workspace?.trim() && t.workspace !== '-');
  if (!pick?.workspace) return { workspace: '', version: snapshot?.version ?? '' };
  return { workspace: pick.workspace, version: pick.version || versionFor(pick.workspace) };
}
