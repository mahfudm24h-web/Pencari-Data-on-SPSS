import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { config } from "./config";
import { pool } from "./db";
import { normalizeInviteCode } from "./inviteCodes";
import { claimInvite } from "./invites";
import { passwordProblem } from "./userRules";

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: "user" | "admin";
  /** True while the account still has the temporary password an administrator gave it. */
  mustChangePassword: boolean;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}

const COOKIE = "sid";
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i !== -1 && part.slice(0, i).trim() === name) {
      return decodeURIComponent(part.slice(i + 1).trim());
    }
  }
  return undefined;
}

async function startSession(res: Response, userId: number): Promise<void> {
  const token = crypto.randomBytes(32).toString("hex");
  const maxAgeMs = config.sessionDays * 24 * 60 * 60 * 1000;
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
    hashToken(token),
    userId,
    new Date(Date.now() + maxAgeMs),
  ]);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProduction,
    maxAge: maxAgeMs,
    path: "/",
  });
}

/** Attaches req.user when the request carries a valid session cookie. */
export async function loadUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = readCookie(req, COOKIE);
    if (token) {
      const { rows } = await pool.query(
        `SELECT u.id, u.email, u.name, u.role, u.must_change_password AS "mustChangePassword"
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active`,
        [hashToken(token)]
      );
      if (rows[0]) req.user = rows[0];
    }
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role !== "admin") {
    res.status(403).json({ error: "Hanya administrator yang bisa membuka halaman ini." });
    return;
  }
  next();
}

/** Blocks everything except the account routes until a temporary password has been replaced. */
export function requirePasswordChanged(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.mustChangePassword) {
    res.status(403).json({ error: "Ganti kata sandi sementara Anda terlebih dahulu.", code: "must_change_password" });
    return;
  }
  next();
}

export function requireUser(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: "Silakan masuk terlebih dahulu." });
    return;
  }
  next();
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi." },
});

export const authRouter = Router();

authRouter.get("/me", async (req, res) => {
  let inviteRequired = false;
  if (config.allowRegistration && config.inviteRequired) {
    // The very first account (the administrator) needs no code, so only ask once someone exists.
    const { rows } = await pool.query("SELECT EXISTS (SELECT 1 FROM users) AS any");
    inviteRequired = rows[0].any;
  }
  res.json({ user: req.user ?? null, allowRegistration: config.allowRegistration, inviteRequired });
});

authRouter.post("/register", authLimiter, async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 100) : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";

  if (!EMAIL_RE.test(email) || email.length > 200) {
    return res.status(400).json({ error: "Masukkan alamat email yang benar." });
  }
  if (!name) return res.status(400).json({ error: "Masukkan nama Anda." });
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });

  const inviteCode = normalizeInviteCode(req.body?.inviteCode);
  const passwordHash = await bcrypt.hash(password, 12);

  const client = await pool.connect();
  let user: AuthUser;
  try {
    await client.query("BEGIN");
    // Only one registration at a time decides who is the first account (the administrator).
    await client.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
    const { rows: countRows } = await client.query("SELECT count(*)::int AS n FROM users");
    const isFirstUser = countRows[0].n === 0;

    let inviteId: number | null = null;
    // The first account becomes the administrator and can always be created.
    if (!isFirstUser) {
      if (!config.allowRegistration) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "Pendaftaran ditutup. Minta akun kepada administrator." });
      }
      if (config.inviteRequired) {
        if (!inviteCode) {
          await client.query("ROLLBACK");
          return res.status(403).json({ error: "Masukkan kode undangan dari administrator." });
        }
        inviteId = await claimInvite(client, inviteCode);
        if (!inviteId) {
          await client.query("ROLLBACK");
          return res.status(403).json({
            error: "Kode undangan tidak berlaku. Mungkin salah ketik, sudah terpakai, kedaluwarsa, atau dicabut.",
          });
        }
      }
    }

    const { rows } = await client.query(
      `INSERT INTO users (email, name, password_hash, role, invite_code_id) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, name, role, must_change_password AS "mustChangePassword"`,
      [email, name, passwordHash, isFirstUser ? "admin" : "user", inviteId]
    );
    await client.query("COMMIT");
    user = rows[0];
  } catch (err) {
    // Rolling back also returns the invite's place if the account could not be created.
    await client.query("ROLLBACK").catch(() => undefined);
    if ((err as { code?: string }).code === "23505") {
      return res.status(409).json({ error: "Email ini sudah terdaftar." });
    }
    throw err;
  } finally {
    client.release();
  }

  await startSession(res, user.id);
  return res.status(201).json({ user });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";

  const { rows } = await pool.query(
    `SELECT id, email, name, role, password_hash, is_active, must_change_password AS "mustChangePassword"
       FROM users WHERE email = $1`,
    [email]
  );
  const user = rows[0];
  // Compare against a dummy hash when the user is unknown so timing does not reveal it.
  const ok = (await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH)) && Boolean(user);
  if (!ok) return res.status(401).json({ error: "Email atau kata sandi salah." });
  // Said only after the password was right, so it does not reveal which emails have accounts.
  if (!user.is_active) {
    return res.status(403).json({ error: "Akun ini dinonaktifkan. Hubungi administrator." });
  }

  await startSession(res, user.id);
  return res.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role, mustChangePassword: user.mustChangePassword },
  });
});

authRouter.post("/logout", async (req, res) => {
  const token = readCookie(req, COOKIE);
  if (token) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});

authRouter.post("/password", requireUser, authLimiter, async (req, res) => {
  const current = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  const next = req.body?.newPassword;
  const problem = passwordProblem(next);
  if (problem) return res.status(400).json({ error: problem });
  if (next === current) return res.status(400).json({ error: "Kata sandi baru harus berbeda dari yang lama." });

  const { rows } = await pool.query("SELECT password_hash FROM users WHERE id = $1", [req.user!.id]);
  if (!rows[0] || !(await bcrypt.compare(current, rows[0].password_hash))) {
    return res.status(400).json({ error: "Kata sandi saat ini salah." });
  }

  await pool.query("UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1", [
    req.user!.id,
    await bcrypt.hash(next, 12),
  ]);
  // Sign out every other device; this one keeps working.
  const token = readCookie(req, COOKIE);
  await pool.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [
    req.user!.id,
    token ? hashToken(token) : "",
  ]);
  return res.json({ user: { ...req.user!, mustChangePassword: false } });
});
