import { hashSync } from "bcryptjs";
import { db } from "@/lib/db";
import { normaliseModuleKeys } from "@/lib/access-modules";
import { saveUserAccess } from "@/lib/user-access-store";
import {
  ALL_CAMPUSES,
  FULL_ACCESS_ROLE_NAME,
  type CreatedUser,
  type UserAccountValue,
} from "@/lib/user-account";

/**
 * Writing a staff account.
 *
 * The password is hashed before it touches the database. A full-access
 * administrator is also attached to the admin-role registry, so the Admin
 * Roles screen lists them with every permission switch on.
 */

/** The role record that carries every permission switch for full-access admins. */
async function fullAccessRoleId() {
  const [existing] = await db.query("SELECT id FROM admin_roles WHERE name = ? LIMIT 1", [FULL_ACCESS_ROLE_NAME]);
  const found = (existing as { id: number }[])[0];
  if (found) return Number(found.id);

  const [created] = await db.query(
    `INSERT INTO admin_roles
       (name, description, campus_scope, cross_campus_reporting,
        perm_view, perm_create, perm_edit, perm_approve, perm_publish, perm_export, perm_reverse, perm_delete,
        status, created_by)
     VALUES (?, ?, ?, 1, 1, 1, 1, 1, 1, 1, 1, 1, 'Active', ?)`,
    [
      FULL_ACCESS_ROLE_NAME,
      "Every module and every permission switch: admissions, students, fees, finance, accounting, reports and settings.",
      ALL_CAMPUSES,
      "Add User",
    ],
  );
  return Number((created as { insertId: number }).insertId);
}

/**
 * Set a new password for an account. The password is hashed, the change is
 * stamped, and a locked account is unlocked again.
 */
export async function updateUserPassword(userId: number, password: string) {
  const passwordHash = hashSync(password, 10);
  await db.query(
    `UPDATE users
        SET password_hash = ?, password_changed_at = NOW(), failed_login_attempts = 0, locked_until = NULL
      WHERE id = ?`,
    [passwordHash, userId],
  );
}

/**
 * Create the account. Throws when the email address is already registered.
 */
export async function createUserAccount(
  input: UserAccountValue & { password: string },
): Promise<CreatedUser> {
  const [existing] = await db.query("SELECT id FROM users WHERE email = ? LIMIT 1", [input.email]);
  if ((existing as unknown[]).length) {
    throw new Error("That email address is already registered.");
  }

  const passwordHash = hashSync(input.password, 10);
  const [created] = await db.query(
    "INSERT INTO users (name, email, password_hash, role, password_changed_at) VALUES (?, ?, ?, ?, NOW())",
    [input.name, input.email, passwordHash, input.role],
  );
  const userId = Number((created as { insertId: number }).insertId);

  if (input.role === "admin") {
    const roleId = await fullAccessRoleId();
    await db.query("INSERT IGNORE INTO admin_role_users (role_id, user_id) VALUES (?, ?)", [roleId, userId]);
  }

  // The ticked access groups are stored for this account. No list means the
  // account keeps the whole application.
  if (input.modules) {
    await saveUserAccess(userId, normaliseModuleKeys(input.modules));
  }

  if (input.campusScope !== ALL_CAMPUSES) {
    const [campuses] = await db.query("SELECT id FROM campuses WHERE name = ? AND status = 'Active' LIMIT 1", [input.campusScope]);
    const campus = (campuses as { id: number }[])[0];
    if (campus) {
      await db.query("INSERT IGNORE INTO campus_users (campus_id, user_id) VALUES (?, ?)", [Number(campus.id), userId]);
    }
  }

  return {
    id: userId,
    name: input.name,
    email: input.email,
    role: input.role,
    campusScope: input.campusScope,
  };
}
