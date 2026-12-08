import type { PoolConnection } from "mysql2/promise";

// Deliberately NOT "server-only": the Manage Accounts screen needs the same
// relationship list and permission keys as the API, and a second copy of those
// lists is exactly how a dropdown ends up offering a value the DB rejects.
// Every helper here takes its connection from the caller, so importing this
// file never opens a database connection on the client.

export type ParentRow = {
  id: number;
  familyId: string;
  fullName: string;
  email: string;
  phone: string;
  cnic: string;
  occupation: string;
  address: string;
  relationship: string;
  status: string;
  identityVerified: boolean;
  verifiedAt: string;
  invitedAt: string;
  lastLoginAt: string;
  createdAt: string;
};

export type ChildPermissions = {
  canViewFees: boolean;
  canViewResults: boolean;
  canViewAttendance: boolean;
  canViewDocuments: boolean;
  note: string;
};

export type ParentChild = {
  admissionNo: string;
  name: string;
  campus: string;
  grade: string;
  section: string;
  status: string;
  relation: string;
  isPrimary: boolean;
  profilePhoto: string;
  permissions: ChildPermissions;
};

export type ParentLogEntry = {
  id: number;
  action: string;
  admissionNo: string;
  detail: string;
  actor: string;
  createdAt: string;
};

export type ParentAccount = Omit<ParentRow, "identityVerified"> & {
  identityVerified: boolean;
  children: ParentChild[];
};

export const RELATIONSHIPS = ["Father", "Mother", "Guardian", "Other"];

/**
 * `Pending`    — invite sent, identity not confirmed, no password yet.
 * `Verified`   — identity and relationship confirmed, password not yet set.
 * `Active`     — password set, can sign in.
 * `Inactive`   — finished with the school; historical access only.
 * `Suspended`  — blocked. A suspended login is refused even with a password.
 */
export const PARENT_STATUSES = ["Pending", "Verified", "Active", "Inactive", "Suspended"];

/** Statuses that may sign in. Everything else is refused at login. */
export const LOGIN_ALLOWED = ["Active"];

/** What each module a guardian can see is called on screen. */
export const PERMISSION_MODULES = [
  { key: "canViewFees", label: "Fees & Invoices" },
  { key: "canViewAttendance", label: "Attendance" },
  { key: "canViewResults", label: "Results" },
  { key: "canViewDocuments", label: "Documents" },
] as const;

export type PermissionKey = (typeof PERMISSION_MODULES)[number]["key"];

/** Defaults for a freshly linked child: money and daily routine, not results. */
export const DEFAULT_PERMISSIONS: ChildPermissions = {
  canViewFees: true,
  canViewAttendance: true,
  canViewResults: false,
  canViewDocuments: false,
  note: "",
};

export const PARENT_ACTIONS = [
  "Created",
  "Contact Updated",
  "Identity Verified",
  "Invite Sent",
  "Invite Resent",
  "Password Set",
  "Child Linked",
  "Child Unlinked",
  "Permissions Updated",
  "Suspended",
  "Reactivated",
] as const;

// Emails are the login identity, so normalise to lowercase and enforce a
// minimal shape before it reaches the unique index.
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Normalises and caps an incoming list of admission numbers. */
export const admissionList = (value: unknown) =>
  (Array.isArray(value) ? value.map((item) => text(item, 32)).filter(Boolean).slice(0, 50) : []);

/** Reads one permission object out of a joined row, defaulting every flag. */
export function readPermissions(row: Record<string, unknown>): ChildPermissions {
  return {
    canViewFees: row.can_view_fees === null || row.can_view_fees === undefined ? DEFAULT_PERMISSIONS.canViewFees : Number(row.can_view_fees) === 1,
    canViewAttendance: row.can_view_attendance === null || row.can_view_attendance === undefined ? DEFAULT_PERMISSIONS.canViewAttendance : Number(row.can_view_attendance) === 1,
    canViewResults: Number(row.can_view_results ?? 0) === 1,
    canViewDocuments: Number(row.can_view_documents ?? 0) === 1,
    note: text(row.perm_note, 255),
  };
}

/** Builds the INSERT body for a permission row. */
export function permissionValues(parentId: number, admissionNo: string, permissions: ChildPermissions, actor: string) {
  return [
    parentId,
    admissionNo,
    permissions.canViewFees ? 1 : 0,
    permissions.canViewResults ? 1 : 0,
    permissions.canViewAttendance ? 1 : 0,
    permissions.canViewDocuments ? 1 : 0,
    text(permissions.note, 255) || null,
    text(actor, 100) || null,
  ];
}

/** Writes an audit row. Every staff action on a guardian account lands here. */
export async function logAction(
  connection: PoolConnection,
  parentId: number,
  action: string,
  actor: string,
  admissionNo = "",
  detail = "",
) {
  await connection.query(
    `INSERT INTO parent_account_log (parent_id, action, admission_no, detail, actor) VALUES (?, ?, ?, ?, ?)`,
    [parentId, action, text(admissionNo, 32) || null, text(detail, 1000) || null, text(actor, 100) || "system"],
  );
}

/**
 * Grants (or replaces) permissions for one child.
 *
 * Written as an upsert so re-saving the same child never creates a second row
 * and never has to delete the old one first.
 */
export async function setChildPermissions(
  connection: PoolConnection,
  parentId: number,
  admissionNo: string,
  permissions: ChildPermissions,
  actor: string,
) {
  const [parentId_, admissionNo_, fees, results, attendance, documents, note, grantedBy] =
    permissionValues(parentId, admissionNo, permissions, actor);
  await connection.query(
    `INSERT INTO parent_child_permissions
       (parent_id, admission_no, can_view_fees, can_view_results, can_view_attendance, can_view_documents, note, granted_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       can_view_fees = VALUES(can_view_fees),
       can_view_results = VALUES(can_view_results),
       can_view_attendance = VALUES(can_view_attendance),
       can_view_documents = VALUES(can_view_documents),
       note = VALUES(note),
       granted_by = VALUES(granted_by)`,
    [parentId_, admissionNo_, fees, results, attendance, documents, note, grantedBy],
  );
}

/**
 * Attaches students to a guardian.
 *
 * Two things this deliberately does NOT do, because both were called out in
 * the spec:
 *   - it never deletes a student. Unlinking removes the guardian's row in
 *     parent_student_links and nothing else.
 *   - it never overwrites an existing link's `is_primary`, so linking a second
 *     guardian does not demote the first one who was marked primary.
 */
export async function linkStudents(connection: PoolConnection, parentId: number, admissionNos: string[], relation = "Guardian") {
  if (!admissionNos.length) return [];

  // Ignore admission numbers that don't exist, so a stale selection can't fail
  // the whole save on the foreign key.
  const [valid] = await connection.query(`SELECT admission_no FROM students WHERE admission_no IN (?)`, [admissionNos]);
  const validNos = (valid as { admission_no: string }[]).map((row) => row.admission_no);
  if (!validNos.length) return [];

  await connection.query(
    `INSERT INTO parent_student_links (parent_id, admission_no, relation, is_primary)
     SELECT ?, admission_no, ?, 0 FROM students
      WHERE admission_no IN (?)
     ON DUPLICATE KEY UPDATE relation = ?`,
    [parentId, relation, validNos, relation],
  );
  return validNos;
}

/** Removes a guardian's link to a child. The student row itself is untouched. */
export async function unlinkStudent(connection: PoolConnection, parentId: number, admissionNo: string) {
  const [result] = await connection.query(`DELETE FROM parent_student_links WHERE parent_id = ? AND admission_no = ?`, [
    parentId,
    admissionNo,
  ]);
  await connection.query(`DELETE FROM parent_child_permissions WHERE parent_id = ? AND admission_no = ?`, [parentId, admissionNo]);
  return (result as { affectedRows?: number }).affectedRows ?? 0;
}

/**
 * Next family id, e.g. FAM-2026-0002.
 *
 * Derived from the current maximum rather than a count, so deleted families
 * never cause a collision with an id that is already in use.
 */
export async function nextFamilyId(connection: PoolConnection) {
  const [rows] = await connection.query(
    `SELECT family_code FROM parent_accounts WHERE family_code LIKE 'FAM-%' ORDER BY family_code DESC LIMIT 1`,
  );
  const latest = (rows as { family_code: string }[])[0];
  const year = new Date().getFullYear();
  let sequence = 1;
  if (latest?.family_code) {
    const match = /^FAM-(\d{4})-(\d+)$/.exec(latest.family_code);
    if (match) {
      // Restart at 1 in a new year instead of continuing last year's run.
      sequence = Number(match[1]) === year ? Number(match[2]) + 1 : 1;
    }
  }
  return `FAM-${year}-${String(sequence).padStart(4, "0")}`;
}

/** Opaque, single-purpose invite token. Never a password. */
export function inviteToken() {
  return `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.slice(0, 60);
}
