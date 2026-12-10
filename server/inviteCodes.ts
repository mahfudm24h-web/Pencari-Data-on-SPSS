import crypto from "node:crypto";

/** 32 letters and digits without the look-alikes 0/O and 1/I, so codes are easy to read out. */
export const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const INVITE_LENGTH = 10;
export const MAX_INVITE_USES = 1000;
export const MAX_INVITE_DAYS = 365;
export const DEFAULT_INVITE_USES = 1;
export const DEFAULT_INVITE_DAYS = 30;

/** A new random code such as "K7QPMW3ZRD" (about 50 bits). */
export function generateInviteCode(): string {
  const bytes = crypto.randomBytes(INVITE_LENGTH);
  let code = "";
  // 256 is a multiple of 32, so `b % 32` picks every character equally often.
  for (const b of bytes) code += INVITE_ALPHABET[b % INVITE_ALPHABET.length];
  return code;
}

/** Accepts what people type or paste ("k7qpm-w3zrd ") and returns the stored form, or "" if invalid. */
export function normalizeInviteCode(input: unknown): string {
  if (typeof input !== "string") return "";
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z0-9]{4,40}$/.test(code) ? code : "";
}

/** Shows a code in two groups ("K7QPM-W3ZRD") so it is easier to copy by hand. */
export function formatInviteCode(code: string): string {
  return code.length === INVITE_LENGTH ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}

export interface InviteOptions {
  maxUses: number;
  /** null means the code never expires. */
  expiresInDays: number | null;
  note: string;
}

export type ParseResult = { ok: true; value: InviteOptions } | { ok: false; error: string };

function wholeNumber(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
}

/** Validates the admin's form. Missing fields get the defaults: one use, valid for 30 days. */
export function parseInviteOptions(body: unknown): ParseResult {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  let maxUses = DEFAULT_INVITE_USES;
  if (b.maxUses !== undefined && b.maxUses !== null && b.maxUses !== "") {
    const n = wholeNumber(b.maxUses);
    if (n === null || n < 1 || n > MAX_INVITE_USES) {
      return { ok: false, error: `Jumlah pemakaian harus 1 sampai ${MAX_INVITE_USES}.` };
    }
    maxUses = n;
  }

  let expiresInDays: number | null = DEFAULT_INVITE_DAYS;
  if (b.expiresInDays === null || b.expiresInDays === 0 || b.expiresInDays === "0") {
    expiresInDays = null;
  } else if (b.expiresInDays !== undefined && b.expiresInDays !== "") {
    const n = wholeNumber(b.expiresInDays);
    if (n === null || n < 0 || n > MAX_INVITE_DAYS) {
      return { ok: false, error: `Masa berlaku harus 0 (tanpa batas) sampai ${MAX_INVITE_DAYS} hari.` };
    }
    expiresInDays = n;
  }

  const note = typeof b.note === "string" ? b.note.trim().slice(0, 200) : "";
  return { ok: true, value: { maxUses, expiresInDays, note } };
}

export type InviteStatus = "active" | "used" | "expired" | "revoked";

export function inviteStatus(
  row: { max_uses: number; used_count: number; expires_at: Date | string | null; revoked_at: Date | string | null },
  now: Date = new Date()
): InviteStatus {
  if (row.revoked_at) return "revoked";
  if (row.used_count >= row.max_uses) return "used";
  if (row.expires_at && new Date(row.expires_at).getTime() <= now.getTime()) return "expired";
  return "active";
}
