// End-to-end checks of registration with invite codes against a real PostgreSQL database.
// They run only when TEST_DATABASE_URL points at an EMPTY database that may be wiped, e.g.
//   TEST_DATABASE_URL=postgres://localhost:5432/datascout_test npm test
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const TEST_DB = process.env.TEST_DATABASE_URL;

describe("registration with invite codes", { skip: !TEST_DB && "TEST_DATABASE_URL is not set" }, () => {
  let server: Server;
  let base = "";
  let pool: import("pg").Pool;
  let adminCookie = "";

  let requestNo = 0;
  async function call(path: string, body?: unknown, cookie = "") {
    // A different client address per request keeps the sign-up rate limit out of the way.
    const ip = `10.0.${Math.floor(++requestNo / 250)}.${requestNo % 250}`;
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie") ?? "";
    return { status: res.status, body: (await res.json()) as any, cookie: setCookie.split(";")[0] };
  }

  const register = (email: string, inviteCode?: string) =>
    call("/api/auth/register", { name: email.split("@")[0], email, password: "kata-sandi-uji", inviteCode });

  async function newInvite(options: Record<string, unknown> = {}) {
    const res = await call("/api/admin/invites", options, adminCookie);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.invite;
  }

  before(async () => {
    process.env.DATABASE_URL = TEST_DB;
    delete process.env.ALLOW_REGISTRATION;
    delete process.env.INVITE_REQUIRED;
    const express = (await import("express")).default;
    const db = await import("./db");
    const { authRouter, loadUser, requireAdmin, requireUser } = await import("./auth");
    const { adminRouter } = await import("./admin");
    pool = db.pool;
    await pool.query("DROP TABLE IF EXISTS search_logs, datasets, sessions, users, invite_codes CASCADE");
    await db.migrate(1);

    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use("/api", loadUser);
    app.use("/api/auth", authRouter);
    app.use("/api/admin", requireUser, requireAdmin, adminRouter);
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    await pool?.end();
  });

  test("the first account needs no code and becomes the administrator", async () => {
    assert.equal((await call("/api/auth/me")).body.inviteRequired, false);
    const res = await register("admin@example.org");
    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, "admin");
    adminCookie = res.cookie;
    assert.equal((await call("/api/auth/me")).body.inviteRequired, true);
  });

  test("later accounts are refused without a valid code", async () => {
    assert.equal((await register("a@example.org")).status, 403);
    assert.equal((await register("a@example.org", "ZZZZZ-ZZZZZ")).status, 403);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM users");
    assert.equal(rows[0].n, 1);
  });

  test("only the administrator can manage codes", async () => {
    assert.equal((await call("/api/admin/invites")).status, 401);
    const invite = await newInvite();
    const user = await register("member@example.org", invite.code);
    assert.equal(user.status, 201);
    assert.equal(user.body.user.role, "user");
    assert.equal((await call("/api/admin/invites", undefined, user.cookie)).status, 403);
    assert.equal((await call("/api/admin/invites", {}, user.cookie)).status, 403);
  });

  test("a single-use code works once, in any case and spacing", async () => {
    const invite = await newInvite();
    assert.match(invite.code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    assert.equal(invite.maxUses, 1);
    assert.equal(invite.status, "active");
    assert.ok(invite.expiresAt, "defaults to an expiry date");

    const typed = ` ${invite.code.toLowerCase().replace("-", " ")} `;
    assert.equal((await register("b@example.org", typed)).status, 201);
    assert.equal((await register("c@example.org", invite.code)).status, 403);

    const list = await call("/api/admin/invites", undefined, adminCookie);
    const row = list.body.invites.find((i: any) => i.id === invite.id);
    assert.equal(row.usedCount, 1);
    assert.equal(row.status, "used");
    assert.equal(row.createdBy, "admin");
  });

  test("a failed sign-up gives the code's place back", async () => {
    const invite = await newInvite();
    // This email is already registered, so the account is not created.
    assert.equal((await register("b@example.org", invite.code)).status, 409);
    const { rows } = await pool.query("SELECT used_count FROM invite_codes WHERE id = $1", [invite.id]);
    assert.equal(rows[0].used_count, 0);
    assert.equal((await register("d@example.org", invite.code)).status, 201);
  });

  test("a multi-use code cannot be used more often than allowed, even at once", async () => {
    const invite = await newInvite({ maxUses: 3, expiresInDays: 0, note: "kelas A" });
    assert.equal(invite.expiresAt, null);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => register(`multi${i}@example.org`, invite.code))
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 201, 201, 403, 403, 403]);
    const { rows } = await pool.query("SELECT used_count FROM invite_codes WHERE id = $1", [invite.id]);
    assert.equal(rows[0].used_count, 3);
    const { rows: users } = await pool.query("SELECT count(*)::int AS n FROM users WHERE invite_code_id = $1", [invite.id]);
    assert.equal(users[0].n, 3);
  });

  test("expired and revoked codes are refused, and existing accounts keep working", async () => {
    const expired = await newInvite({ maxUses: 5 });
    await pool.query("UPDATE invite_codes SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.id]);
    assert.equal((await register("e@example.org", expired.code)).status, 403);

    const invite = await newInvite({ maxUses: 5 });
    assert.equal((await register("f@example.org", invite.code)).status, 201);
    const revoked = await call(`/api/admin/invites/${invite.id}/revoke`, {}, adminCookie);
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.invite.status, "revoked");
    assert.equal((await register("g@example.org", invite.code)).status, 403);

    const login = await call("/api/auth/login", { email: "f@example.org", password: "kata-sandi-uji" });
    assert.equal(login.status, 200);
    assert.equal((await call("/api/admin/invites/999999/revoke", {}, adminCookie)).status, 404);
  });

  test("bad options are refused with a message", async () => {
    const res = await call("/api/admin/invites", { maxUses: 0 }, adminCookie);
    assert.equal(res.status, 400);
    assert.match(res.body.error, /pemakaian/);
  });
});
