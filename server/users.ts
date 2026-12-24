import bcrypt from "bcryptjs";
import type { Pool, PoolClient } from "pg";
import { generateTempPassword, NewUser, Target, UserChange } from "./userRules";

type Db = Pick<Pool, "query"> | PoolClient;

export interface ManagedUser {
  id: number;
  email: string;
  name: string;
  role: "user" | "admin";
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  /** Last search or assistant question; null when the account has not been used. */
  lastActiveAt: string | null;
  searchesToday: number;
  chatsToday: number;
  searchesTotal: number;
  chatsTotal: number;
  datasets: number;
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

function toManagedUser(row: any): ManagedUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    isActive: row.is_active,
    mustChangePassword: row.must_change_password,
    createdAt: iso(row.created_at)!,
    lastActiveAt: iso(row.last_active_at),
    searchesToday: row.searches_today,
    chatsToday: row.chats_today,
    searchesTotal: row.searches_total,
    chatsTotal: row.chats_total,
    datasets: row.datasets,
  };
}

// "Today" means the last 24 hours, the same window the daily limits use.
const SELECT = `
  SELECT u.id, u.email, u.name, u.role, u.is_active, u.must_change_password, u.created_at,
         l.last_active_at,
         COALESCE(l.searches_today, 0)::int AS searches_today,
         COALESCE(l.chats_today, 0)::int    AS chats_today,
         COALESCE(l.searches_total, 0)::int AS searches_total,
         COALESCE(l.chats_total, 0)::int    AS chats_total,
         (SELECT count(*) FROM datasets d WHERE d.user_id = u.id)::int AS datasets
    FROM users u
    LEFT JOIN LATERAL (
      SELECT max(created_at) AS last_active_at,
             count(*) FILTER (WHERE mode IN ('fast', 'deep') AND created_at > now() - interval '24 hours') AS searches_today,
             count(*) FILTER (WHERE mode = 'chat' AND created_at > now() - interval '24 hours')            AS chats_today,
             count(*) FILTER (WHERE mode IN ('fast', 'deep')) AS searches_total,
             count(*) FILTER (WHERE mode = 'chat')            AS chats_total
        FROM search_logs s WHERE s.user_id = u.id
    ) l ON true`;

export async function listUsers(db: Db): Promise<ManagedUser[]> {
  const { rows } = await db.query(`${SELECT} ORDER BY u.created_at, u.id`);
  return rows.map(toManagedUser);
}

export async function getUser(db: Db, id: number): Promise<ManagedUser | null> {
  const { rows } = await db.query(`${SELECT} WHERE u.id = $1`, [id]);
  return rows[0] ? toManagedUser(rows[0]) : null;
}

export async function getTarget(db: Db, id: number): Promise<Target | null> {
  const { rows } = await db.query(`SELECT id, role, is_active AS "isActive" FROM users WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function countActiveAdmins(db: Db): Promise<number> {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND is_active");
  return rows[0].n;
}

/**
 * Creates an account with a temporary password that must be changed at first sign-in.
 * The password is returned once and is not stored in readable form.
 */
export async function createUser(db: Db, input: NewUser): Promise<{ user: ManagedUser; tempPassword: string }> {
  const tempPassword = generateTempPassword();
  const { rows } = await db.query(
    `INSERT INTO users (email, name, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, $4, true) RETURNING id`,
    [input.email, input.name, await bcrypt.hash(tempPassword, 12), input.role]
  );
  return { user: (await getUser(db, rows[0].id))!, tempPassword };
}

/** Sets a new temporary password and signs the account out everywhere. */
export async function resetPassword(db: Db, id: number): Promise<string> {
  const tempPassword = generateTempPassword();
  await db.query("UPDATE users SET password_hash = $2, must_change_password = true WHERE id = $1", [
    id,
    await bcrypt.hash(tempPassword, 12),
  ]);
  await db.query("DELETE FROM sessions WHERE user_id = $1", [id]);
  return tempPassword;
}

export async function updateUser(db: Db, id: number, change: UserChange): Promise<void> {
  if (change.role !== undefined) await db.query("UPDATE users SET role = $2 WHERE id = $1", [id, change.role]);
  if (change.isActive !== undefined) {
    await db.query("UPDATE users SET is_active = $2 WHERE id = $1", [id, change.isActive]);
    // A deactivated account is signed out at once.
    if (!change.isActive) await db.query("DELETE FROM sessions WHERE user_id = $1", [id]);
  }
}

/** Removes the account with its saved datasets, sessions and usage log. */
export async function deleteUser(db: Db, id: number): Promise<void> {
  await db.query("DELETE FROM users WHERE id = $1", [id]);
}
