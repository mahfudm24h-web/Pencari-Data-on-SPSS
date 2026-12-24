import { test } from "node:test";
import assert from "node:assert/strict";
import { changeProblem, generateTempPassword, parseNewUser, parseUserChange, passwordProblem } from "./userRules";

test("temporary passwords are long, readable and different each time", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const p = generateTempPassword();
    assert.match(p, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(passwordProblem(p), null);
    seen.add(p);
  }
  assert.equal(seen.size, 200);
});

test("passwordProblem enforces the length limits", () => {
  assert.match(passwordProblem("pendek")!, /minimal 8/);
  assert.match(passwordProblem(undefined)!, /minimal 8/);
  assert.equal(passwordProblem("delapan8"), null);
  assert.match(passwordProblem("x".repeat(201))!, /terlalu panjang/);
});

test("parseNewUser cleans and validates the form", () => {
  assert.deepEqual(parseNewUser({ name: "  Andi  ", email: " Andi@Example.ORG " }), {
    ok: true,
    value: { name: "Andi", email: "andi@example.org", role: "user" },
  });
  assert.equal((parseNewUser({ name: "A", email: "a@b.co", role: "admin" }) as any).value.role, "admin");
  assert.equal(parseNewUser({ name: "", email: "a@b.co" }).ok, false);
  assert.equal(parseNewUser({ name: "A", email: "bukan-email" }).ok, false);
  assert.equal(parseNewUser({ name: "A", email: "a@b.co", role: "root" }).ok, false);
  assert.equal(parseNewUser(null).ok, false);
});

test("parseUserChange accepts only known fields", () => {
  assert.deepEqual(parseUserChange({ isActive: false }), { ok: true, value: { isActive: false } });
  assert.deepEqual(parseUserChange({ role: "admin", other: 1 }), { ok: true, value: { role: "admin" } });
  assert.equal(parseUserChange({}).ok, false);
  assert.equal(parseUserChange({ isActive: "no" }).ok, false);
  assert.equal(parseUserChange({ role: "owner" }).ok, false);
});

test("an administrator cannot lock themselves out", () => {
  const me = { id: 1, role: "admin" as const, isActive: true };
  assert.match(changeProblem(1, me, "delete", 3)!, /akun sendiri/);
  assert.match(changeProblem(1, me, { isActive: false }, 3)!, /akun sendiri/);
  assert.match(changeProblem(1, me, { role: "user" }, 3)!, /akun sendiri/);
  assert.match(changeProblem(1, me, "reset-password", 3)!, /Ganti kata sandi/);
  assert.equal(changeProblem(1, me, { role: "admin" }, 1), null);
});

test("the last active administrator cannot be removed", () => {
  const other = { id: 2, role: "admin" as const, isActive: true };
  for (const action of ["delete", { isActive: false }, { role: "user" as const }] as const) {
    assert.match(changeProblem(1, other, action, 1)!, /setidaknya satu administrator/);
    assert.equal(changeProblem(1, other, action, 2), null);
  }
});

test("ordinary and already inactive accounts can always be changed", () => {
  const member = { id: 5, role: "user" as const, isActive: true };
  assert.equal(changeProblem(1, member, "delete", 1), null);
  assert.equal(changeProblem(1, member, { isActive: false }, 1), null);
  assert.equal(changeProblem(1, member, { role: "admin" }, 1), null);
  assert.equal(changeProblem(1, member, "reset-password", 1), null);
  // An inactive administrator does not count as one, so removing it is fine.
  assert.equal(changeProblem(1, { id: 6, role: "admin", isActive: false }, "delete", 1), null);
});
