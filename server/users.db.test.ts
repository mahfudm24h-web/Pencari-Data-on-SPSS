// End-to-end checks of account management against a real PostgreSQL database.
// They run only when TEST_DATABASE_URL points at an EMPTY database that may be wiped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const TEST_DB = process.env.TEST_DATABASE_URL;

describe("account management", { skip: !TEST_DB && "TEST_DATABASE_URL is not set" }, () => {
  let server: Server;
  let base = "";
  let pool: import("pg").Pool;
  let adminCookie = "";
  let adminId = 0;

  let requestNo = 0;
  async function call(method: string, path: string, body?: unknown, cookie = "") {
    // A different client address per request keeps the sign-in rate limit out of the way.
    const ip = `10.1.${Math.floor(++requestNo / 250)}.${requestNo % 250}`;
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie") ?? "";
    return { status: res.status, body: (await res.json()) as any, cookie: setCookie.split(";")[0] };
  }
  const login = (email: string, password: string) => call("POST", "/api/auth/login", { email, password });
  const admin = (method: string, path: string, body?: unknown) => call(method, `/api/admin${path}`, body, adminCookie);

  async function newUser(email: string, role?: string) {
    const res = await admin("POST", "/users", { name: email.split("@")[0], email, role });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body as { user: any; tempPassword: string };
  }

  before(async () => {
    process.env.DATABASE_URL = TEST_DB;
    delete process.env.ALLOW_REGISTRATION;
    delete process.env.INVITE_REQUIRED;
    const express = (await import("express")).default;
    const db = await import("./db");
    const { authRouter, loadUser, requireAdmin, requirePasswordChanged, requireUser } = await import("./auth");
    const { adminRouter } = await import("./admin");
    pool = db.pool;
    await pool.query("DROP TABLE IF EXISTS search_logs, datasets, sessions, users, invite_codes CASCADE");
    await db.migrate(1);

    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use("/api", loadUser);
    app.use("/api/auth", authRouter);
    app.use("/api", requirePasswordChanged);
    app.use("/api/admin", requireUser, requireAdmin, adminRouter);
    app.get("/api/ping", requireUser, (_req, res) => res.json({ ok: true }));
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const first = await call("POST", "/api/auth/register", { name: "Admin", email: "admin@example.org", password: "kata-sandi-admin" });
    assert.equal(first.body.user.role, "admin");
    adminCookie = first.cookie;
    adminId = first.body.user.id;
  });

  after(async () => {
    server?.close();
    await pool?.end();
  });

  test("only the administrator can manage accounts", async () => {
    assert.equal((await call("GET", "/api/admin/users")).status, 401);
    const { tempPassword } = await newUser("biasa@example.org");
    const session = await login("biasa@example.org", tempPassword);
    await call("POST", "/api/auth/password", { currentPassword: tempPassword, newPassword: "sandi-baru-biasa" }, session.cookie);
    assert.equal((await call("GET", "/api/admin/users", undefined, session.cookie)).status, 403);
    assert.equal((await call("POST", "/api/admin/users", { name: "x", email: "x@example.org" }, session.cookie)).status, 403);
  });

  test("a new account gets a temporary password that must be changed first", async () => {
    const { user, tempPassword } = await newUser("baru@example.org");
    assert.equal(user.role, "user");
    assert.equal(user.mustChangePassword, true);
    assert.equal(user.isActive, true);
    const { rows } = await pool.query("SELECT password_hash FROM users WHERE id = $1", [user.id]);
    assert.ok(!rows[0].password_hash.includes(tempPassword), "the password is stored hashed");

    const session = await login("baru@example.org", tempPassword);
    assert.equal(session.status, 200);
    assert.equal(session.body.user.mustChangePassword, true);
    // Everything but the account routes is blocked until the password is changed.
    const blocked = await call("GET", "/api/ping", undefined, session.cookie);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "must_change_password");
    assert.equal((await call("GET", "/api/auth/me", undefined, session.cookie)).body.user.email, "baru@example.org");

    const wrong = await call("POST", "/api/auth/password", { currentPassword: "salah-sekali", newPassword: "sandi-baru-123" }, session.cookie);
    assert.equal(wrong.status, 400);
    const short = await call("POST", "/api/auth/password", { currentPassword: tempPassword, newPassword: "pendek" }, session.cookie);
    assert.equal(short.status, 400);
    const same = await call("POST", "/api/auth/password", { currentPassword: tempPassword, newPassword: tempPassword }, session.cookie);
    assert.equal(same.status, 400);

    const changed = await call("POST", "/api/auth/password", { currentPassword: tempPassword, newPassword: "sandi-baru-123" }, session.cookie);
    assert.equal(changed.status, 200);
    assert.equal(changed.body.user.mustChangePassword, false);
    assert.equal((await call("GET", "/api/ping", undefined, session.cookie)).status, 200);
    assert.equal((await login("baru@example.org", tempPassword)).status, 401);
    assert.equal((await login("baru@example.org", "sandi-baru-123")).status, 200);
  });

  test("changing a password signs out the other devices only", async () => {
    const { tempPassword } = await newUser("dua@example.org");
    const a = await login("dua@example.org", tempPassword);
    const b = await login("dua@example.org", tempPassword);
    await call("POST", "/api/auth/password", { currentPassword: tempPassword, newPassword: "sandi-perangkat-a" }, a.cookie);
    assert.equal((await call("GET", "/api/ping", undefined, a.cookie)).status, 200);
    assert.equal((await call("GET", "/api/auth/me", undefined, b.cookie)).body.user, null);
  });

  test("an email can be used for one account only", async () => {
    await newUser("ganda@example.org");
    const again = await admin("POST", "/users", { name: "Lagi", email: "GANDA@example.org" });
    assert.equal(again.status, 409);
    assert.equal((await admin("POST", "/users", { name: "", email: "a@example.org" })).status, 400);
  });

  test("resetting a password signs the account out and requires a change again", async () => {
    const { user, tempPassword } = await newUser("lupa@example.org");
    const session = await login("lupa@example.org", tempPassword);
    await call("POST", "/api/auth/password", { currentPassword: tempPassword, newPassword: "sandi-yang-dilupa" }, session.cookie);

    const reset = await admin("POST", `/users/${user.id}/reset-password`);
    assert.equal(reset.status, 200);
    assert.notEqual(reset.body.tempPassword, tempPassword);
    assert.equal(reset.body.user.mustChangePassword, true);
    assert.equal((await call("GET", "/api/auth/me", undefined, session.cookie)).body.user, null);
    assert.equal((await login("lupa@example.org", "sandi-yang-dilupa")).status, 401);
    assert.equal((await login("lupa@example.org", reset.body.tempPassword)).body.user.mustChangePassword, true);
  });

  test("a deactivated account is signed out, cannot sign in, and can be reactivated", async () => {
    const { user, tempPassword } = await newUser("nonaktif@example.org");
    const session = await login("nonaktif@example.org", tempPassword);

    const off = await admin("PATCH", `/users/${user.id}`, { isActive: false });
    assert.equal(off.status, 200);
    assert.equal(off.body.user.isActive, false);
    assert.equal((await call("GET", "/api/auth/me", undefined, session.cookie)).body.user, null);
    const refused = await login("nonaktif@example.org", tempPassword);
    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /dinonaktifkan/);
    // A wrong password still gets the ordinary answer, so the account's state is not revealed.
    assert.equal((await login("nonaktif@example.org", "tebakan-salah")).status, 401);

    await admin("PATCH", `/users/${user.id}`, { isActive: true });
    assert.equal((await login("nonaktif@example.org", tempPassword)).status, 200);
  });

  test("the administrator cannot lock themselves out, and one administrator always remains", async () => {
    assert.equal((await admin("DELETE", `/users/${adminId}`)).status, 400);
    assert.equal((await admin("PATCH", `/users/${adminId}`, { isActive: false })).status, 400);
    assert.equal((await admin("PATCH", `/users/${adminId}`, { role: "user" })).status, 400);
    assert.equal((await admin("POST", `/users/${adminId}/reset-password`)).status, 400);

    const second = await newUser("admin2@example.org", "admin");
    assert.equal(second.user.role, "admin");
    const s2 = await login("admin2@example.org", second.tempPassword);
    await call("POST", "/api/auth/password", { currentPassword: second.tempPassword, newPassword: "sandi-admin-kedua" }, s2.cookie);
    // The second administrator may demote the first, but then cannot remove the last one (itself).
    assert.equal((await call("PATCH", `/api/admin/users/${adminId}`, { role: "user" }, s2.cookie)).status, 200);
    assert.equal((await admin("GET", "/users")).status, 403);
    assert.equal((await call("PATCH", `/api/admin/users/${second.user.id}`, { role: "user" }, s2.cookie)).status, 400);
    assert.equal((await call("PATCH", `/api/admin/users/${adminId}`, { role: "admin" }, s2.cookie)).status, 200);
    assert.equal((await admin("DELETE", `/users/${second.user.id}`)).status, 200);
  });

  test("the list shows usage, and deleting an account removes its data", async () => {
    const { user, tempPassword } = await newUser("pakai@example.org");
    await pool.query(
      `INSERT INTO search_logs (user_id, provider, model, mode, query, status, created_at) VALUES
         ($1, 'gemini', 'm', 'fast', 'q1', 'ok', now()),
         ($1, 'gemini', 'm', 'deep', 'q2', 'ok', now() - interval '3 days'),
         ($1, 'claude', 'm', 'chat', 'q3', 'ok', now()),
         ($1, 'bps', '', 'bps', 'q4', 'ok', now())`,
      [user.id]
    );
    await pool.query("INSERT INTO datasets (user_id, title, payload) VALUES ($1, 'Data', '{}')", [user.id]);

    const list = await admin("GET", "/users");
    assert.equal(list.status, 200);
    assert.ok(list.body.limits.searches > 0);
    const row = list.body.users.find((u: any) => u.id === user.id);
    assert.deepEqual(
      [row.searchesToday, row.searchesTotal, row.chatsToday, row.chatsTotal, row.datasets],
      [1, 2, 1, 1, 1]
    );
    assert.ok(row.lastActiveAt);
    assert.equal(list.body.users[0].email, "admin@example.org");
    assert.equal(list.body.users.find((u: any) => u.email === "baru@example.org").lastActiveAt, null);

    const session = await login("pakai@example.org", tempPassword);
    assert.equal((await admin("DELETE", `/users/${user.id}`)).status, 200);
    assert.equal((await call("GET", "/api/auth/me", undefined, session.cookie)).body.user, null);
    assert.equal((await login("pakai@example.org", tempPassword)).status, 401);
    for (const table of ["search_logs", "datasets", "sessions"]) {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [user.id]);
      assert.equal(rows[0].n, 0, table);
    }
    assert.equal((await admin("DELETE", `/users/${user.id}`)).status, 404);
    assert.equal((await admin("DELETE", "/users/abc")).status, 400);
  });
});
