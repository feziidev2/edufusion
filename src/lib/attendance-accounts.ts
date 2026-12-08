/**
 * Attendance Accounts (PRD module 13) — shared rules.
 *
 * Safe to import from both the screen and the API routes.
 *
 * The module exists because attendance is the one part of the school that
 * genuinely has to be touched by something other than a teacher at a desk:
 *
 *   Operator     — a person, e.g. the gate clerk marking the bus roster.
 *   Device       — a scanner, kiosk or biometric terminal.
 *   Integration  — another system posting punches over the network.
 *
 * All three hold a secret, so all three are restricted the same way:
 *
 *   - The secret is generated here, shown exactly once, and stored only as a
 *     SHA-256 hash. There is no "reveal credential" path, because a stored
 *     plain-text secret is a secret that leaks.
 *   - Scope is explicit. No campus/class/department rows means the account can
 *     mark nobody — an empty scope is never read as "all".
 *   - The permission set is exactly three attendance capabilities. Fee
 *     invoices, exam results and student personal records are not grantable,
 *     so they are not columns on the table and there is nothing to tick by
 *     mistake. DENIED_CAPABILITIES is the on-screen statement of that.
 *   - Ending access is a status change with a reason, never a delete, so the
 *     log that explains a revoked credential outlives the account.
 */

import { createHash, randomBytes } from "node:crypto";

export const ACCOUNT_TYPES = ["Operator", "Device", "Integration"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ACCOUNT_STATUSES = ["Draft", "Active", "Suspended", "Revoked"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** The complete permission set. Nothing outside this list is grantable. */
export const PERMISSIONS = [
  { key: "canMark", column: "can_mark", label: "Manual marking", detail: "Mark a roster for students in scope." },
  { key: "canImport", column: "can_import", label: "Import", detail: "Upload punches from a file, scanner or device." },
  { key: "canCorrect", column: "can_correct", label: "Corrections", detail: "Amend attendance after it has been marked." },
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number]["key"];

/**
 * Printed on the screen next to the permission picker.
 *
 * These are the things an attendance account can never do. Naming them beats
 * leaving a gap, because "the operator asked for fee access and we said no"
 * should be a visible rule rather than a support ticket.
 */
export const DENIED_CAPABILITIES = [
  { label: "Fee ledger & invoices", detail: "No billing, payments or dues visibility." },
  { label: "Exam results & marks", detail: "No marks, grades or report cards." },
  { label: "Student personal records", detail: "Attendance stops at present/absent, never CNIC or address." },
] as const;

/** Validity presets offered on screen. Blank means "no expiry". */
export const EXPIRY_WINDOWS = [
  { key: "30d", label: "30 days", days: 30 },
  { key: "90d", label: "90 days", days: 90 },
  { key: "180d", label: "6 months", days: 180 },
  { key: "365d", label: "1 year", days: 365 },
] as const;

export const SCOPE_KINDS = [
  { key: "campus", label: "Campus" },
  { key: "class", label: "Class" },
  { key: "department", label: "Department" },
] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number]["key"];

export const REVOKE_REASONS = [
  "Device replaced or retired",
  "Staff left the school",
  "Suspicious or unexplained use",
  "Scope no longer required",
  "Issued to the wrong person",
  "Expired — issuing a new one instead",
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

/** True when the instant is already past. Blank expiry never expires. */
export function hasExpired(expiresAt: string): boolean {
  if (!expiresAt) return false;
  return new Date(expiresAt.replace(" ", "T")).getTime() <= Date.now();
}

/** Whole days until expiry. Null when the account never expires. */
export function daysUntilExpiry(expiresAt: string): number | null {
  if (!expiresAt) return null;
  const target = new Date(expiresAt.replace(" ", "T")).getTime();
  return Math.ceil((target - Date.now()) / 86_400_000);
}

export const EXPIRING_SOON_DAYS = 14;

export function isExpiringSoon(expiresAt: string): boolean {
  const days = daysUntilExpiry(expiresAt);
  return days !== null && days >= 0 && days <= EXPIRING_SOON_DAYS;
}

/**
 * The status the screen should print.
 *
 * `Expired` is derived, never stored: a row that lapsed by the clock is
 * reported as expired and refused at use time, and nobody has to run a nightly
 * job to make that true.
 */
export function effectiveStatus(row: { status: string; expiresAt: string }): string {
  if (row.status === "Active" && hasExpired(row.expiresAt)) return "Expired";
  return row.status;
}

export type AccountRow = {
  id: number;
  code: string;
  name: string;
  accountType: string;
  contact: string;
  notes: string;
  credentialHint: string;
  credentialIssuedAt: string;
  canMark: number;
  canImport: number;
  canCorrect: number;
  status: string;
  expiresAt: string;
  activatedAt: string;
  lastUsedAt: string;
  lastUsedFrom: string;
  useCount: number;
  revokedAt: string;
  revokeReason: string;
  createdBy: string;
  createdAt: string;
};

/**
 * Builds the secret. Human-readable enough to be dictated over the phone,
 * long enough not to be guessed.
 *
 * The alphabet drops I/O/0/1 so a secret read aloud or copied off a screen
 * cannot be mistyped into a plausible second secret.
 */
export function generateCredential(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no I/O/0/1
  const block = (length: number) => {
    let out = "";
    const bytes = randomBytes(length);
    for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
    return out;
  };
  return `EF-${block(4)}-${block(4)}-${block(4)}-${block(4)}`;
}

/** SHA-256, hex. Only the digest is ever stored. */
export function hashCredential(credential: string): string {
  return createHash("sha256").update(credential.trim()).digest("hex");
}

/** The last four characters, shown in the list as proof of which secret is live. */
export function credentialHint(credential: string): string {
  const clean = credential.trim();
  return clean.length <= 4 ? clean : clean.slice(-4);
}

/**
 * Can this account be used right now?
 *
 * One place decides it, so a device and the screen can never disagree — an
 * account that the screen still shows as usable but the gate refuses is the
 * bug this avoids.
 */
export function usability(row: AccountRow, scopeCount: number): { usable: boolean; reason: string } {
  const status = effectiveStatus(row);
  if (status === "Revoked") return { usable: false, reason: "Credential revoked." };
  if (status === "Suspended") return { usable: false, reason: "Account suspended." };
  if (status === "Draft") return { usable: false, reason: "Account not activated yet." };
  if (status === "Expired") return { usable: false, reason: "Credential expired." };
  if (!scopeCount) return { usable: false, reason: "No campus, class or department assigned." };
  return { usable: true, reason: "Ready to use." };
}

export function permissionList(row: AccountRow): PermissionKey[] {
  const granted: PermissionKey[] = [];
  if (Number(row.canMark) === 1) granted.push("canMark");
  if (Number(row.canImport) === 1) granted.push("canImport");
  if (Number(row.canCorrect) === 1) granted.push("canCorrect");
  return granted;
}

export type Scopes = { campus: string[]; class: string[]; department: string[] };

export function emptyScopes(): Scopes {
  return { campus: [], class: [], department: [] };
}

export function scopeCount(scopes: Scopes): number {
  return scopes.campus.length + scopes.class.length + scopes.department.length;
}

/** "Main Campus · Nursery, Play" — the widest scope first, never "All". */
export function scopeSummary(scopes: Scopes): string {
  const parts: string[] = [];
  if (scopes.campus.length) parts.push(scopes.campus.join(", "));
  if (scopes.class.length) parts.push(scopes.class.join(", "));
  if (scopes.department.length) parts.push(`Dept: ${scopes.department.join(", ")}`);
  return parts.join(" · ") || "No scope assigned";
}

/** Reason a scope entry was picked, for the detail drawer and the log. */
export function scopeNote(scopes: Scopes, kind: ScopeKind): string {
  if (kind === "campus") return scopes.campus.length ? `Campus: ${scopes.campus.join(", ")}` : "Campus cleared";
  if (kind === "class") return scopes.class.length ? `Classes: ${scopes.class.join(", ")}` : "Classes cleared";
  return scopes.department.length ? `Departments: ${scopes.department.join(", ")}` : "Departments cleared";
}

export function resolveExpiry(windowKey: string, base = new Date()): string {
  const found = EXPIRY_WINDOWS.find((w) => w.key === windowKey);
  if (!found) return "";
  const date = new Date(base.getTime() + found.days * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Wraps fetch so every caller surfaces the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}