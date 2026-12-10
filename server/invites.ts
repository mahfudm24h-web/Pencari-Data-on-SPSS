import type { Pool, PoolClient } from "pg";
import { formatInviteCode, generateInviteCode, InviteOptions, inviteStatus, InviteStatus } from "./inviteCodes";

type Db = Pick<Pool, "query"> | PoolClient;

export interface InviteCode {
  id: number;
  code: string;
  note: string;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdBy: string | null;
  status: InviteStatus;
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

function toInvite(row: any): InviteCode {
  return {
    id: row.id,
    code: formatInviteCode(row.code),
    note: row.note,
    maxUses: row.max_uses,
    usedCount: row.used_count,
    expiresAt: iso(row.expires_at),
    revokedAt: iso(row.revoked_at),
    createdAt: iso(row.created_at)!,
    createdBy: row.created_by_name ?? null,
    status: inviteStatus(row),
  };
}

const SELECT = `SELECT i.*, u.name AS created_by_name
                  FROM invite_codes i LEFT JOIN users u ON u.id = i.created_by`;

/**
 * Uses one place on a code and returns its id, or null when the code is unknown, used up,
 * expired or revoked. Run it inside the registration transaction: if creating the account then
 * fails, rolling back gives the place back. The single UPDATE also stops two people from taking
 * the last place at the same moment.
 */
export async function claimInvite(db: Db, code: string): Promise<number | null> {
  if (!code) return null;
  const { rows } = await db.query(
    `UPDATE invite_codes SET used_count = used_count + 1
      WHERE code = $1 AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())
        AND used_count < max_uses
      RETURNING id`,
    [code]
  );
  return rows[0]?.id ?? null;
}

export async function createInvite(db: Db, options: InviteOptions, createdBy: number): Promise<InviteCode> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { rows } = await db.query(
        `INSERT INTO invite_codes (code, note, max_uses, expires_at, created_by)
         VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(days => $4::int) END, $5)
         RETURNING id`,
        [generateInviteCode(), options.note, options.maxUses, options.expiresInDays, createdBy]
      );
      const { rows: full } = await db.query(`${SELECT} WHERE i.id = $1`, [rows[0].id]);
      return toInvite(full[0]);
    } catch (err) {
      // A clash between two random codes is very unlikely; just draw another one.
      if ((err as { code?: string }).code === "23505" && attempt < 5) continue;
      throw err;
    }
  }
}

export async function listInvites(db: Db, limit = 200): Promise<InviteCode[]> {
  const { rows } = await db.query(`${SELECT} ORDER BY i.created_at DESC, i.id DESC LIMIT $1`, [limit]);
  return rows.map(toInvite);
}

/** Stops a code from being used again. Accounts already made with it keep working. */
export async function revokeInvite(db: Db, id: number): Promise<InviteCode | null> {
  await db.query("UPDATE invite_codes SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [id]);
  const { rows } = await db.query(`${SELECT} WHERE i.id = $1`, [id]);
  return rows[0] ? toInvite(rows[0]) : null;
}
