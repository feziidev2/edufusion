import { db } from "@/lib/db";

/**
 * Admin roles (PRD module 50: "Admin Roles Management").
 *
 * A role names a set of users, the campus scope they work in, whether they may
 * report across campuses, and the per-action permission switches the PRD lists
 * (View, Create, Edit, Approve, Publish, Export, Reverse, Delete).
 *
 * Enforcement, stated honestly:
 *  - The campus scope is written into `campus_users`, which the screens that
 *    already enforce a campus check (behaviour, inventory, POS, the
 *    admission-date report) read today.
 *  - The per-action switches are stored and served, but each module checks its
 *    own authorisation; nothing outside this module reads them yet.
 */

export type RoleUser = { id: number; name: string; email: string; role: string };

export type AdminRole = {
  id: number;
  name: string;
  description: string;
  campusScope: string;
  crossCampusReporting: boolean;
  permissions: Record<PermissionKey, boolean>;
  status: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  users: RoleUser[];
  userIds: number[];
};

export type RoleInput = {
  name: string;
  description: string;
  campusScope: string;
  crossCampusReporting: boolean;
  permissions: Record<PermissionKey, boolean>;
  status: string;
  userIds: number[];
};

export type PermissionKey =
  | "view"
  | "create"
  | "edit"
  | "approve"
  | "publish"
  | "export"
  | "reverse"
  | "delete";

export const PERMISSION_KEYS: PermissionKey[] = [
  "view",
  "create",
  "edit",
  "approve",
  "publish",
  "export",
  "reverse",
  "delete",
];

const PERMISSION_LABELS: Record<PermissionKey, string> = {
  view: "View",
  create: "Create",
  edit: "Edit",
  approve: "Approve",
  publish: "Publish",
  export: "Export",
  reverse: "Reverse",
  delete: "Delete",
};

type Row = Record<string, unknown>;

type Queryable = { query<T = unknown>(sql: string, values?: unknown[]): Promise<T> };

export function permissionLabel(key: PermissionKey) {
  return PERMISSION_LABELS[key];
}

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function toNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function flag(value: unknown) {
  return value === true || value === 1 || value === "1";
}

/** All roles (active and archived) with their users. */
export async function roleRecords(): Promise<AdminRole[]> {
  const [rows] = await db.query(
    `SELECT id, name, description, campus_scope, cross_campus_reporting,
            perm_view, perm_create, perm_edit, perm_approve, perm_publish, perm_export, perm_reverse, perm_delete,
            status, created_by, DATE_FORMAT(created_at, '%d %b %Y, %H:%i') AS created_at,
            DATE_FORMAT(updated_at, '%d %b %Y, %H:%i') AS updated_at
     FROM admin_roles ORDER BY status, name`,
  );

  const [assigned] = await db.query(
    `SELECT ru.role_id, u.id, u.name, u.email, u.role
     FROM admin_role_users ru JOIN users u ON u.id = ru.user_id
     ORDER BY u.name`,
  );

  const byRole = new Map<number, RoleUser[]>();
  for (const row of assigned as Row[]) {
    const roleId = toNumber(row.role_id);
    const list = byRole.get(roleId) ?? [];
    list.push({ id: toNumber(row.id), name: String(row.name), email: String(row.email), role: String(row.role) });
    byRole.set(roleId, list);
  }

  return (rows as Row[]).map((row) => {
    const users = byRole.get(toNumber(row.id)) ?? [];
    const permissions = Object.fromEntries(
      PERMISSION_KEYS.map((key) => [key, flag(row[`perm_${key}`])]),
    ) as Record<PermissionKey, boolean>;
    return {
      id: toNumber(row.id),
      name: String(row.name),
      description: String(row.description ?? ""),
      campusScope: String(row.campus_scope ?? "All Campuses"),
      crossCampusReporting: flag(row.cross_campus_reporting),
      permissions,
      status: String(row.status ?? "Active"),
      createdBy: String(row.created_by ?? ""),
      createdAt: String(row.created_at ?? ""),
      updatedAt: String(row.updated_at ?? ""),
      users,
      userIds: users.map((user) => user.id),
    };
  });
}

/** Replace the users a role covers. */
export async function setRoleUsers(connection: Queryable, roleId: number, userIds: number[]) {
  await connection.query("DELETE FROM admin_role_users WHERE role_id = ?", [roleId]);
  if (!userIds.length) return;
  const values = userIds.map(() => "(?, ?)").join(", ");
  await connection.query(`INSERT INTO admin_role_users (role_id, user_id) VALUES ${values}`, userIds.flatMap((userId) => [roleId, userId]));
}

/**
 * Push the role's campus scope into `campus_users` for every user it covers, so
 * the screens that enforce a campus check pick the scope up today. Existing
 * rows from other roles or direct assignment on the campuses page are kept:
 * this grant is additive and never revokes.
 */
export async function syncCampusScope(connection: Queryable, roleId: number) {
  const [rows] = await connection.query<[Row[]]>(
    `SELECT r.campus_scope, ru.user_id FROM admin_roles r
     JOIN admin_role_users ru ON ru.role_id = r.id
     WHERE r.id = ? AND r.status = 'Active'`,
    [roleId],
  );
  const scope = rows[0];
  if (!scope || scope.campus_scope === "All Campuses") return 0;

  const [campus] = await connection.query<[Row[]]>("SELECT id FROM campuses WHERE name = ? AND status = 'Active'", [scope.campus_scope]);
  const campusId = campus[0]?.id;
  if (!campusId) return 0;

  const users = rows.map((row) => toNumber(row.user_id)).filter(Boolean);
  let granted = 0;
  for (const userId of users) {
    const [result] = await connection.query<[{ affectedRows?: number }]>(
      "INSERT IGNORE INTO campus_users (campus_id, user_id) VALUES (?, ?)",
      [campusId, userId],
    );
    granted += result.affectedRows ?? 0;
  }
  return granted;
}

/**
 * Validate a role payload. Returns the cleaned values, or a message that can be
 * shown to the admin as-is.
 */
export function validateRoleInput(raw: Row): { ok: true; value: RoleInput } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });

  const name = text(raw.name, 100);
  if (!name) return fail("Role name is required.");

  const campusScope = text(raw.campusScope, 120) || "All Campuses";

  const rawPermissions = (raw.permissions ?? {}) as Record<string, unknown>;
  const permissions = Object.fromEntries(
    PERMISSION_KEYS.map((key) => [key, flag(rawPermissions[key])]),
  ) as Record<PermissionKey, boolean>;

  const rawUserIds = Array.isArray(raw.userIds) ? raw.userIds : [];
  const userIds = [...new Set(rawUserIds.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0))];
  if (!userIds.length) return fail("Select at least one user for this role.");

  return {
    ok: true,
    value: {
      name,
      description: text(raw.description, 255),
      campusScope,
      crossCampusReporting: flag(raw.crossCampusReporting),
      permissions,
      status: raw.status === "Archived" ? "Archived" : "Active",
      userIds,
    },
  };
}
