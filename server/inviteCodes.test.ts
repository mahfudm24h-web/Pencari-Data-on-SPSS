import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatInviteCode,
  generateInviteCode,
  INVITE_ALPHABET,
  INVITE_LENGTH,
  inviteStatus,
  normalizeInviteCode,
  parseInviteOptions,
} from "./inviteCodes";

test("generateInviteCode makes readable, distinct codes", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const code = generateInviteCode();
    assert.equal(code.length, INVITE_LENGTH);
    for (const ch of code) assert.ok(INVITE_ALPHABET.includes(ch), `unexpected character ${ch}`);
    assert.doesNotMatch(code, /[01IO]/);
    seen.add(code);
  }
  assert.equal(seen.size, 500);
});

test("normalizeInviteCode accepts what people type and paste", () => {
  assert.equal(normalizeInviteCode("k7qpm-w3zrd"), "K7QPMW3ZRD");
  assert.equal(normalizeInviteCode("  K7QPM W3ZRD \n"), "K7QPMW3ZRD");
  assert.equal(normalizeInviteCode(formatInviteCode("K7QPMW3ZRD")), "K7QPMW3ZRD");
  assert.equal(normalizeInviteCode(""), "");
  assert.equal(normalizeInviteCode("abc"), "");
  assert.equal(normalizeInviteCode("K7QPM'; DROP TABLE users;--"), "");
  assert.equal(normalizeInviteCode("x".repeat(41)), "");
  assert.equal(normalizeInviteCode(12345), "");
  assert.equal(normalizeInviteCode(undefined), "");
});

test("formatInviteCode splits a code into two groups", () => {
  assert.equal(formatInviteCode("K7QPMW3ZRD"), "K7QPM-W3ZRD");
  assert.equal(formatInviteCode("OLDCODE"), "OLDCODE");
});

test("parseInviteOptions fills defaults and checks limits", () => {
  assert.deepEqual(parseInviteOptions({}), { ok: true, value: { maxUses: 1, expiresInDays: 30, note: "" } });
  assert.deepEqual(parseInviteOptions(undefined), { ok: true, value: { maxUses: 1, expiresInDays: 30, note: "" } });
  assert.deepEqual(parseInviteOptions({ maxUses: "25", expiresInDays: 0, note: "  Kelas A " }), {
    ok: true,
    value: { maxUses: 25, expiresInDays: null, note: "Kelas A" },
  });
  assert.deepEqual(parseInviteOptions({ expiresInDays: null }), {
    ok: true,
    value: { maxUses: 1, expiresInDays: null, note: "" },
  });
  const long = parseInviteOptions({ note: "n".repeat(500) });
  assert.ok(long.ok && long.value.note.length === 200);

  for (const maxUses of [0, -1, 1.5, 1001, "abc", true]) {
    assert.equal(parseInviteOptions({ maxUses }).ok, false, `maxUses ${String(maxUses)}`);
  }
  for (const expiresInDays of [-1, 366, 2.5, "soon"]) {
    assert.equal(parseInviteOptions({ expiresInDays }).ok, false, `expiresInDays ${String(expiresInDays)}`);
  }
});

test("inviteStatus reports why a code can no longer be used", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const base = { max_uses: 2, used_count: 0, expires_at: null, revoked_at: null };
  assert.equal(inviteStatus(base, now), "active");
  assert.equal(inviteStatus({ ...base, expires_at: "2026-12-11T00:00:00Z" }, now), "active");
  assert.equal(inviteStatus({ ...base, used_count: 2 }, now), "used");
  assert.equal(inviteStatus({ ...base, expires_at: "2026-12-10T11:59:59Z" }, now), "expired");
  assert.equal(inviteStatus({ ...base, used_count: 2, revoked_at: "2026-12-01T00:00:00Z" }, now), "revoked");
});
