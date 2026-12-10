import { test } from "node:test";
import assert from "node:assert/strict";
import { dropRootPrivileges, type ProcessIds } from "./privileges";

function fakeProcess(uid: number, fail?: string): ProcessIds & { calls: string[] } {
  const calls: string[] = [];
  let current = uid;
  return {
    calls,
    getuid: () => current,
    initgroups: (u) => calls.push(`initgroups:${u}`),
    setgid: (g) => calls.push(`setgid:${g}`),
    setuid: (u) => {
      calls.push(`setuid:${u}`);
      if (fail) throw new Error(fail);
      current = 1000;
    },
  };
}

test("does nothing when not running as root", () => {
  const proc = fakeProcess(1000);
  assert.deepEqual(dropRootPrivileges("node", proc), { status: "not-root" });
  assert.deepEqual(proc.calls, []);
});

test("does nothing on platforms without user ids", () => {
  assert.deepEqual(dropRootPrivileges("node", {}), { status: "not-root" });
});

test("switches root to the given user, groups first", () => {
  const proc = fakeProcess(0);
  assert.deepEqual(dropRootPrivileges("node", proc), { status: "dropped", user: "node" });
  assert.deepEqual(proc.calls, ["initgroups:node", "setgid:node", "setuid:node"]);
});

test("reports a failure instead of throwing", () => {
  const proc = fakeProcess(0, "unknown user");
  assert.deepEqual(dropRootPrivileges("node", proc), { status: "failed", user: "node", error: "unknown user" });
});

test("reports a failure when the switch did not take", () => {
  const proc: ProcessIds = { getuid: () => 0, initgroups: () => {}, setgid: () => {}, setuid: () => {} };
  assert.equal(dropRootPrivileges("node", proc).status, "failed");
});
