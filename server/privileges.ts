/** The parts of `process` this module uses, so tests can pass a stand-in. */
export interface ProcessIds {
  getuid?: () => number;
  initgroups?: (user: string | number, extraGroup: string | number) => void;
  setgid?: (id: string | number) => void;
  setuid?: (id: string | number) => void;
}

export type DropResult =
  | { status: "not-root" }
  | { status: "dropped"; user: string }
  | { status: "failed"; user: string; error: string };

/**
 * If the server was started as root, switches the process to an unprivileged user (default `node`,
 * which the official Node images have). The server never needs root: it listens on a high port and
 * writes nothing to disk. On failure it keeps running and reports it, so a missing user cannot take
 * the site down.
 */
export function dropRootPrivileges(user = "node", proc: ProcessIds = process): DropResult {
  if (typeof proc.getuid !== "function" || proc.getuid() !== 0) return { status: "not-root" };
  try {
    if (!proc.initgroups || !proc.setgid || !proc.setuid) throw new Error("this platform cannot change users");
    // Order matters: supplementary groups and group first, while the process may still change them.
    proc.initgroups(user, user);
    proc.setgid(user);
    proc.setuid(user);
    if (proc.getuid() === 0) throw new Error("still running as root");
    return { status: "dropped", user };
  } catch (err) {
    return { status: "failed", user, error: err instanceof Error ? err.message : String(err) };
  }
}
