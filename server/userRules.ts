import crypto from "node:crypto";
import { INVITE_ALPHABET } from "./inviteCodes";

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A temporary password such as "K7QP-MW3Z-RD8H" (60 bits), easy to read out or type. */
export function generateTempPassword(): string {
  const bytes = crypto.randomBytes(12);
  let text = "";
  // 256 is a multiple of 32, so `b % 32` picks every character equally often.
  for (const b of bytes) text += INVITE_ALPHABET[b % INVITE_ALPHABET.length];
  return `${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8)}`;
}

/** Returns an Indonesian message when a password is not acceptable, or null when it is. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Kata sandi minimal ${MIN_PASSWORD_LENGTH} karakter.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return "Kata sandi terlalu panjang.";
  return null;
}

export interface NewUser {
  name: string;
  email: string;
  role: "user" | "admin";
}

export type NewUserResult = { ok: true; value: NewUser } | { ok: false; error: string };

/** Validates the administrator's "new account" form. */
export function parseNewUser(body: unknown): NewUserResult {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 100) : "";
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!name) return { ok: false, error: "Masukkan nama pengguna." };
  if (!EMAIL_RE.test(email) || email.length > 200) return { ok: false, error: "Masukkan alamat email yang benar." };
  if (b.role !== undefined && b.role !== "user" && b.role !== "admin") {
    return { ok: false, error: "Peran harus pengguna atau administrator." };
  }
  return { ok: true, value: { name, email, role: b.role === "admin" ? "admin" : "user" } };
}

export interface UserChange {
  isActive?: boolean;
  role?: "user" | "admin";
}

export type UserChangeResult = { ok: true; value: UserChange } | { ok: false; error: string };

export function parseUserChange(body: unknown): UserChangeResult {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const change: UserChange = {};
  if (b.isActive !== undefined) {
    if (typeof b.isActive !== "boolean") return { ok: false, error: "Status akun tidak sah." };
    change.isActive = b.isActive;
  }
  if (b.role !== undefined) {
    if (b.role !== "user" && b.role !== "admin") return { ok: false, error: "Peran harus pengguna atau administrator." };
    change.role = b.role;
  }
  if (change.isActive === undefined && change.role === undefined) return { ok: false, error: "Tidak ada yang diubah." };
  return { ok: true, value: change };
}

export interface Target {
  id: number;
  role: "user" | "admin";
  isActive: boolean;
}

/**
 * Rules that keep the site manageable: an administrator cannot lock themselves out, and there is
 * always at least one active administrator. `activeAdmins` counts active administrator accounts,
 * the target included. Returns an Indonesian message when the action is not allowed.
 */
export function changeProblem(
  actorId: number,
  target: Target,
  action: UserChange | "delete" | "reset-password",
  activeAdmins: number
): string | null {
  const isSelf = actorId === target.id;
  if (action === "reset-password") {
    return isSelf ? "Untuk akun sendiri, pakai menu Ganti kata sandi." : null;
  }
  const removesAdmin =
    target.role === "admin" &&
    target.isActive &&
    (action === "delete" || action.isActive === false || action.role === "user");

  if (isSelf && action === "delete") return "Anda tidak bisa menghapus akun sendiri.";
  if (isSelf && action !== "delete" && action.isActive === false) return "Anda tidak bisa menonaktifkan akun sendiri.";
  if (isSelf && action !== "delete" && action.role === "user") return "Anda tidak bisa mencabut peran administrator dari akun sendiri.";
  if (removesAdmin && activeAdmins <= 1) return "Harus ada setidaknya satu administrator yang aktif.";
  return null;
}
