import { Router } from "express";
import { config } from "./config";
import { pool } from "./db";
import { parseInviteOptions } from "./inviteCodes";
import { createInvite, listInvites, revokeInvite } from "./invites";
import { changeProblem, parseNewUser, parseUserChange } from "./userRules";
import {
  countActiveAdmins, createUser, deleteUser, getTarget, getUser, listUsers, resetPassword, updateUser,
} from "./users";

/** Administrator-only routes. Mount behind requireUser and requireAdmin. */
export const adminRouter = Router();

adminRouter.get("/invites", async (_req, res) => {
  res.json({
    invites: await listInvites(pool),
    inviteRequired: config.allowRegistration && config.inviteRequired,
    allowRegistration: config.allowRegistration,
  });
});

adminRouter.post("/invites", async (req, res) => {
  const parsed = parseInviteOptions(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const invite = await createInvite(pool, parsed.value, req.user!.id);
  return res.status(201).json({ invite });
});

adminRouter.post("/invites/:id/revoke", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Kode undangan tidak dikenal." });
  const invite = await revokeInvite(pool, id);
  if (!invite) return res.status(404).json({ error: "Kode undangan tidak ditemukan." });
  return res.json({ invite });
});

// --- Accounts ---

adminRouter.get("/users", async (_req, res) => {
  res.json({
    users: await listUsers(pool),
    limits: { searches: config.dailySearchLimit, chats: config.dailyChatLimit },
  });
});

adminRouter.post("/users", async (req, res) => {
  const parsed = parseNewUser(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  try {
    const created = await createUser(pool, parsed.value);
    return res.status(201).json(created);
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return res.status(409).json({ error: "Email ini sudah terdaftar." });
    }
    throw err;
  }
});

/** Loads the account a route acts on, or answers 400/404 and returns null. */
async function targetOf(req: { params: { id?: string } }, res: { status: (n: number) => { json: (b: unknown) => unknown } }) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Akun tidak dikenal." });
    return null;
  }
  const target = await getTarget(pool, id);
  if (!target) res.status(404).json({ error: "Akun tidak ditemukan." });
  return target;
}

adminRouter.patch("/users/:id", async (req, res) => {
  const parsed = parseUserChange(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const target = await targetOf(req, res);
  if (!target) return;
  const problem = changeProblem(req.user!.id, target, parsed.value, await countActiveAdmins(pool));
  if (problem) return res.status(400).json({ error: problem });
  await updateUser(pool, target.id, parsed.value);
  return res.json({ user: await getUser(pool, target.id) });
});

adminRouter.post("/users/:id/reset-password", async (req, res) => {
  const target = await targetOf(req, res);
  if (!target) return;
  const problem = changeProblem(req.user!.id, target, "reset-password", await countActiveAdmins(pool));
  if (problem) return res.status(400).json({ error: problem });
  const tempPassword = await resetPassword(pool, target.id);
  return res.json({ user: await getUser(pool, target.id), tempPassword });
});

adminRouter.delete("/users/:id", async (req, res) => {
  const target = await targetOf(req, res);
  if (!target) return;
  const problem = changeProblem(req.user!.id, target, "delete", await countActiveAdmins(pool));
  if (problem) return res.status(400).json({ error: problem });
  await deleteUser(pool, target.id);
  return res.json({ ok: true });
});
