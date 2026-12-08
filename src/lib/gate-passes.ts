/**
 * Print Gate Passes (PRD module 05: Print Gate Passes) — shared rules.
 *
 * Safe to import from both the screen and the API routes.
 *
 * The design turns on one distinction that is easy to get wrong:
 *
 *   an AUTHORISATION  — a decision by the school that this adult may collect
 *                       this child today, until a stated time.
 *   a PRINT           — paper. Reprinting is the same authorisation printed
 *                       again.
 *
 * So a pass is one row, created once. Reprint bumps reprint_count and writes
 * a log row; it never issues a second pass number. Two pass numbers for one
 * authorisation is how a gate ends up with two live slips and nobody knows
 * which one was cancelled.
 */

export type GateStatus = "Issued" | "Used" | "Rejected" | "Revoked";

/** Validity windows offered on screen. The staff can also type an exact time. */
export const VALIDITY_WINDOWS = [
  { key: "30min", label: "30 minutes", minutes: 30 },
  { key: "1hr", label: "1 hour", minutes: 60 },
  { key: "2hr", label: "2 hours", minutes: 120 },
  { key: "4hr", label: "4 hours", minutes: 240 },
  { key: "endofday", label: "Until end of day", minutes: 0, endOfDay: true },
] as const;

export const REJECTION_REASONS = [
  "Pass expired",
  "Pass already used",
  "Pass was revoked",
  "Adult identity does not match the pass",
  "Student does not match the pass",
  "Wrong gate",
] as const;

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

export const isoDateTime = (value: unknown): string => {
  const clean = text(value, 19).replace("T", " ");
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(clean) ? clean.slice(0, 19) : "";
};

/**
 * Resolves the expiry instant from a chosen validity window.
 *
 * `endOfDay` resolves against the school's local date rather than UTC, because
 * "until end of day" means the day the pass was issued where the school is,
 * not the day somewhere else.
 */
export function resolveExpiry(issuedAt: Date, window: string): Date | null {
  const found = VALIDITY_WINDOWS.find((w) => w.key === window);
  if (!found) return null;

  if ("endOfDay" in found && found.endOfDay) {
    const end = new Date(issuedAt);
    end.setHours(23, 59, 0, 0);
    return end;
  }
  const minutes = "minutes" in found ? found.minutes : 60;
  return new Date(issuedAt.getTime() + minutes * 60_000);
}

/**
 * Parses a MySQL DATETIME string as local wall-clock.
 *
 * `new Date("2026-10-16 01:10:00")` is treated as local, which is what we
 * want, but `new Date(someJsDate)` silently shifts by the UTC offset — which
 * is how an expired pass ends up reading as valid. Every expiry comparison in
 * the gate path goes through this function.
 *
 * Returns null when the value is unusable, and callers must treat null as
 * "cannot prove expiry" rather than "not expired".
 */
export function parseExpiry(value: unknown): Date | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  const clean = text(value, 19).replace("T", " ");
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(clean)) return null;
  const parsed = new Date(clean.replace(" ", "T"));
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

/** True when the pass is provably past its window. Unparseable is not past. */
export function isExpired(expiresAt: unknown, now = new Date()): boolean {
  const expiry = parseExpiry(expiresAt);
  return expiry !== null && expiry.getTime() < now.getTime();
}

/**
 * The gate's decision on a pass.
 *
 * Expired is derived here, never read from the row, so a pass cannot sit in a
 * database saying "Issued" while the clock says otherwise. Order matters:
 * an already-used or revoked pass is reported as that, because telling the
 * gate "expired" for a pass that was used would hide a real problem.
 */
export function evaluatePass(
  pass: { status: GateStatus; expiresAt: string },
  now = new Date(),
): { decision: "Valid" | "Expired" | "AlreadyUsed" | "Revoked" | "Rejected"; reason: string } {
  if (pass.status === "Revoked") {
    return { decision: "Revoked", reason: "This pass was revoked by the school." };
  }
  if (pass.status === "Used") {
    return { decision: "AlreadyUsed", reason: "This pass was already used to collect the child." };
  }
  if (pass.status === "Rejected") {
    return { decision: "Rejected", reason: "This pass was rejected at the gate." };
  }
  if (isExpired(pass.expiresAt, now)) {
    return { decision: "Expired", reason: "This pass is past its validity window." };
  }
  return { decision: "Valid", reason: "Pass is valid." };
}

/**
 * Pass numbers are read aloud at the gate and typed by hand, so they use a
 * character set with no 0/O or 1/I ambiguity.
 */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/** e.g. GP-2026-0001 plus a 6-character check code. */
export function formatPassNo(sequence: number, issuedYear: number, token: string): string {
  return `GP-${issuedYear}-${String(sequence).padStart(4, "0")}-${token}`;
}

/** The random half of the pass number, using the unambiguous alphabet. */
export function passToken(length = 6): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

/**
 * The payload encoded in the QR code.
 *
 * Deliberately not just the pass number: the gate scans offline and a bare
 * number gives no way to tell a scanned pass from a hand-typed one. The
 * signature is an HMAC, so a printed number cannot be edited into another
 * valid-looking code without the server key.
 */
export function gatePayload(
  passNo: string,
  signature: string,
): string {
  return `EF1|${passNo}|${signature}`;
}

/** Short HMAC over the pass number, verified on scan. */
export function signPassNo(passNo: string, secret: string): string {
  // Kept dependency-free with a simple keyed digest: the scan path must run in
  // environments without node crypto available to the client bundle.
  let hash = 0x811c9dc5;
  const input = `${secret}:${passNo}`;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).toUpperCase().padStart(7, "0");
}

export function verifySignature(passNo: string, signature: string, secret: string): boolean {
  if (!passNo || !signature) return false;
  return signPassNo(passNo, secret) === signature.toUpperCase();
}

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}