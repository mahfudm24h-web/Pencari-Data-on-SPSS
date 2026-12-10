import { Router } from "express";
import { config } from "./config";
import { pool } from "./db";
import { parseInviteOptions } from "./inviteCodes";
import { createInvite, listInvites, revokeInvite } from "./invites";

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
