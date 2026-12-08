/**
 * Parent Info Reports (PRD module 05, Parent Info Reports) — shared catalog.
 * Safe to import from both client components and API routes (no server deps).
 *
 * The unit of this module is the GUARDIAN ACCOUNT, not the student. That one
 * decision is what the whole file is built around:
 *
 *   1. An account and a student are different things and must never be summed
 *      together. One guardian can hold several children; one child can be under
 *      several guardians (father + mother). Counting "rows" and calling it
 *      "students" double-counts every child whose parents both have a login,
 *      and calling it "accounts" undercounts the family. So the report carries
 *      an `accountCount` AND a `studentCount` separately, and the student total
 *      is always COUNT(DISTINCT admission_no).
 *
 *   2. `linkCount` (account↔child pairs) is reported next to them. When it is
 *      bigger than `studentCount`, the gap is exactly the shared-children case
 *      above — it is shown, never silently netted off.
 *
 *   3. Sensitive contact fields carry a `sensitive` flag and are masked by the
 *      server on every response, so a hidden field cannot leak by being added
 *      back into the request.
 */

import { EXPORT_ROLES, MASK_LEVELS, type MaskLevel } from "@/lib/student-info-reports";

// The permission vocabulary (roles, mask levels) is shared with the student
// reports module on purpose: there is one definition of "who may export" and
// "how hard do we mask", so the two report families can never drift apart.
export { EXPORT_ROLES, MASK_LEVELS };
export type { MaskLevel };

export const REPORT_TYPES = ["parent-directory", "sibling-families", "unlinked-accounts"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_LABELS: Record<ReportType, string> = {
  "parent-directory": "Parent Directory",
  "sibling-families": "Sibling / Family Report",
  "unlinked-accounts": "Unlinked Accounts",
};

/** One-line explanation shown under the report name on screen. */
export const REPORT_HINTS: Record<ReportType, string> = {
  "parent-directory": "One row per guardian login, with the children linked to it.",
  "sibling-families": "One row per family. A family is listed when any of its guardians matches the filter, and every guardian in that family is then shown.",
  "unlinked-accounts": "Guardian logins with no child linked yet. Campus and class filters still apply here: they are read through the account's family, whose other guardians are linked to the children.",
};

export const isReportType = (value: unknown): value is ReportType =>
  typeof value === "string" && (REPORT_TYPES as readonly string[]).includes(value);

export const ACCOUNT_STATUSES = ["Pending", "Verified", "Active", "Inactive", "Suspended"] as const;

/**
 * Invite state, derived from the account and never stored separately:
 *   Accepted    — the guardian used the link (or the account is Active).
 *   Pending     — a link was issued and has not been used yet.
 *   Not Invited — no link was ever generated.
 */
export const INVITE_STATUSES = ["Not Invited", "Pending", "Accepted"] as const;
export type InviteStatus = (typeof INVITE_STATUSES)[number];

export type ColumnGroup = "Identity" | "Access" | "Contact" | "Children";

export type Column = {
  key: string;
  label: string;
  sensitive?: boolean;
  group: ColumnGroup;
};

export const COLUMNS: Record<ReportType, Column[]> = {
  "parent-directory": [
    { key: "familyId", label: "Family ID", group: "Identity" },
    { key: "fullName", label: "Account Holder", group: "Identity" },
    { key: "relationship", label: "Relation", group: "Identity" },
    { key: "accountStatus", label: "Account Status", group: "Access" },
    { key: "identityVerified", label: "Identity Verified", group: "Access" },
    { key: "inviteStatus", label: "Invite", group: "Access" },
    { key: "invitedAt", label: "Invited On", group: "Access" },
    { key: "lastLoginAt", label: "Last Login", group: "Access" },
    { key: "createdAt", label: "Created On", group: "Access" },
    { key: "email", label: "Email", sensitive: true, group: "Contact" },
    { key: "phone", label: "Mobile", sensitive: true, group: "Contact" },
    { key: "cnic", label: "CNIC", sensitive: true, group: "Contact" },
    { key: "address", label: "Address", sensitive: true, group: "Contact" },
    { key: "contactIssue", label: "Contact Issue", group: "Contact" },
    { key: "accountCount", label: "Accounts", group: "Children" },
    { key: "childCount", label: "Students", group: "Children" },
    { key: "children", label: "Student Names", group: "Children" },
    { key: "classes", label: "Classes", group: "Children" },
    { key: "campuses", label: "Campus", group: "Children" },
  ],
  "sibling-families": [
    { key: "familyId", label: "Family ID", group: "Identity" },
    { key: "guardianCount", label: "Accounts", group: "Identity" },
    { key: "studentCount", label: "Students", group: "Identity" },
    { key: "linkCount", label: "Links", group: "Identity" },
    { key: "hasSiblings", label: "Siblings", group: "Identity" },
    { key: "guardians", label: "Guardian Names", group: "Access" },
    { key: "relationships", label: "Relations", group: "Access" },
    { key: "accountStatuses", label: "Account Statuses", group: "Access" },
    { key: "contactGaps", label: "Contact Gaps", group: "Contact" },
    { key: "children", label: "Child Names", group: "Children" },
    { key: "classes", label: "Classes", group: "Children" },
    { key: "campuses", label: "Campus", group: "Children" },
  ],
  "unlinked-accounts": [
    { key: "familyId", label: "Family ID", group: "Identity" },
    { key: "fullName", label: "Account Holder", group: "Identity" },
    { key: "relationship", label: "Relation", group: "Identity" },
    { key: "accountStatus", label: "Account Status", group: "Access" },
    { key: "identityVerified", label: "Identity Verified", group: "Access" },
    { key: "inviteStatus", label: "Invite", group: "Access" },
    { key: "invitedAt", label: "Invited On", group: "Access" },
    { key: "createdAt", label: "Created On", group: "Access" },
    { key: "email", label: "Email", sensitive: true, group: "Contact" },
    { key: "phone", label: "Mobile", sensitive: true, group: "Contact" },
    { key: "cnic", label: "CNIC", sensitive: true, group: "Contact" },
    { key: "contactIssue", label: "Contact Issue", group: "Contact" },
  ],
};

export const DEFAULT_COLUMNS: Record<ReportType, string[]> = {
  "parent-directory": ["familyId", "fullName", "relationship", "accountStatus", "inviteStatus", "phone", "accountCount", "childCount"],
  "sibling-families": ["familyId", "guardianCount", "studentCount", "linkCount", "guardians", "children", "accountStatuses"],
  "unlinked-accounts": ["familyId", "fullName", "relationship", "accountStatus", "inviteStatus", "phone", "contactIssue"],
};

export const SENSITIVE_COLUMNS = new Set(
  Object.values(COLUMNS)
    .flat()
    .filter((column) => column.sensitive)
    .map((column) => column.key),
);

/** Setting keys that govern the export permission and the mask level. */
export const SETTINGS = {
  exportPermission: "parent_report_export_permission",
  maskLevel: "parent_report_masking",
} as const;

/**
 * Where to fall back to when the parent-specific key was never set. Both report
 * families are the same data class, so an admin who tightened the student
 * report export gets the same tightening here for free.
 */
export const SETTINGS_FALLBACK = {
  exportPermission: "student_report_export_permission",
  maskLevel: "student_report_masking",
} as const;

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/**
 * Masks one value for display. The server applies this to every sensitive
 * column it returns, so the mask cannot be bypassed from the client.
 *
 * The split is deliberate: a staff member can confirm a phone number (last 4)
 * or a CNIC (final check digit) against the family, but cannot lift a full
 * address or email out of the screen.
 */
export function maskValue(key: string, value: string, level: MaskLevel): string {
  if (level === "none" || !value) return value;

  if (key === "email") {
    if (level === "full") return "••••";
    const at = value.indexOf("@");
    if (at <= 0) return "••••";
    return `${value[0]}${"•".repeat(Math.max(3, at - 1))}@${value.slice(at + 1)}`;
  }

  if (key === "address") {
    if (level === "full") return "••••";
    return value.length > 12 ? `${value.slice(0, 12)}…` : "••••";
  }

  if (key === "cnic") {
    const digits = value.replace(/\D/g, "");
    // CNIC is <5>-<7>-<1>. Only the final check digit is kept when partial.
    if (level === "full") return "•••••-•••••••-•";
    return digits.length >= 2 ? `•••••-•••••••-${digits.slice(-1)}` : "•••••-•••••••-•";
  }

  // Phone numbers.
  const digits = value.replace(/\D/g, "");
  if (level === "full") return digits.length > 2 ? `••• ••• ••${digits.slice(-2)}` : "•••";
  return digits.length > 4 ? `••• •••${digits.slice(-4)}` : "•••";
}

/**
 * Why an account's contact details are unusable, in plain words.
 *
 * Lives in the shared catalog rather than the route so the "missing / invalid
 * contact" filter and the badge printed on the row are computed from ONE rule.
 * When the two disagree, a row reads "OK" while the filter that produced it
 * says otherwise.
 */
export function contactIssues(row: { email?: string; phone?: string }): string[] {
  const email = text(row.email ?? "", 200);
  const phone = text(row.phone ?? "", 64);
  const issues: string[] = [];
  if (!email) issues.push("Email missing");
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) issues.push("Email invalid");
  if (!phone) issues.push("Mobile missing");
  else if (phone.replace(/\D/g, "").length < 7) issues.push("Mobile invalid");
  return issues;
}

/**
 * Derives the invite state from the account rather than storing a second copy
 * of it. The rule and the label it produces live together so the filter and the
 * chip on the row can never disagree.
 *
 *   Active account                 -> Accepted (they can sign in; any dangling
 *                                     token is irrelevant and is not surfaced)
 *   token still present            -> Pending (link issued, not used yet)
 *   invited before, token gone     -> Accepted (the token is cleared on use)
 *   never invited                  -> Not Invited
 *
 * `hasInviteToken` is a boolean flag — the token value itself is never read
 * out of the database, because it is enough to set the guardian's password.
 */
export function inviteStatusOf(row: {
  accountStatus?: string;
  invitedAt?: string;
  hasInviteToken?: boolean | number | string;
}): InviteStatus {
  if (text(row.accountStatus) === "Active") return "Accepted";
  if (Number(row.hasInviteToken) === 1 || row.hasInviteToken === true) return "Pending";
  if (text(row.invitedAt)) return "Accepted";
  return "Not Invited";
}

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
