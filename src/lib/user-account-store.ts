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
async function fullAccessRoleId(connection: Pick<typeof db, "query"> = db) {
  const [existing] = await connection.query("SELECT id FROM admin_roles WHERE name = ? LIMIT 1", [FULL_ACCESS_ROLE_NAME]);
  const found = (existing as { id: number }[])[0];
  if (found) return Number(found.id);

  const [created] = await connection.query(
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
  const connection = await db.getConnection();
  try {
  await connection.beginTransaction();
  let staffId: number | null = null;
  let staffEmail = "";
  if (input.accountType === "staff") {
    const [rows] = await connection.query(`SELECT s.id,s.email,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name
      FROM staff s WHERE s.id=? AND s.status IN ('Active','Probation','On Leave')
      AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='staff' AND r.record_id=s.id AND r.restored_at IS NULL) FOR UPDATE`, [input.staffId]);
    const staff = (rows as {id:number;email:string|null;name:string}[])[0];
    if (!staff) throw new UserAccountError("Choose an active staff member.",400);
    staffId = staff.id;
    staffEmail = (staff.email || "").trim().toLowerCase();
    input = {...input,name:staff.name.slice(0,100),email:input.emailMode === "existing" ? staffEmail : input.email};
    if (!input.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new UserAccountError("This staff member has no valid existing email. Choose New Email.",400);
    const [linked] = await connection.query("SELECT id FROM users WHERE staff_id=? OR (?<>'' AND LOWER(email)=?) LIMIT 1",[staffId,staffEmail,staffEmail]);
    if ((linked as unknown[]).length) throw new UserAccountError("This staff member already has a login account. Use the existing account or edit it below.",409);
    const [conflicts] = await connection.query("SELECT id FROM staff WHERE LOWER(email)=? AND id<>? LIMIT 1",[input.email,staffId]);
    if ((conflicts as unknown[]).length) throw new UserAccountError("That email belongs to another staff member. Choose a different email.",409);
  } else if (input.accountType === "not_staff") {
    const [staff] = await connection.query("SELECT id FROM staff WHERE LOWER(email)=? LIMIT 1",[input.email]);
    if ((staff as unknown[]).length) throw new UserAccountError("This email belongs to a staff record. Choose Staff and select that person.",409);
  }
  const [existing] = await connection.query("SELECT id FROM users WHERE email = ? LIMIT 1", [input.email]);
  if ((existing as unknown[]).length) {
    throw new UserAccountError("That email address is already registered.",409);
  }

  const passwordHash = hashSync(input.password, 10);
  const [created] = await connection.query(
    "INSERT INTO users (name, email, password_hash, role, password_changed_at,staff_id) VALUES (?, ?, ?, ?, NOW(),?)",
    [input.name, input.email, passwordHash, input.role,staffId],
  );
  const userId = Number((created as { insertId: number }).insertId);

  if (input.role === "admin") {
    const roleId = await fullAccessRoleId(connection);
    await connection.query("INSERT IGNORE INTO admin_role_users (role_id, user_id) VALUES (?, ?)", [roleId, userId]);
  }

  // The ticked access groups are stored for this account. No list means the
  // account keeps the whole application.
  if (input.modules) {
    await saveUserAccess(userId, normaliseModuleKeys(input.modules),connection);
  }

  if (input.campusScope !== ALL_CAMPUSES) {
    const [campuses] = await connection.query("SELECT id FROM campuses WHERE name = ? AND status = 'Active' LIMIT 1", [input.campusScope]);
    const campus = (campuses as { id: number }[])[0];
    if (campus) {
      await connection.query("INSERT IGNORE INTO campus_users (campus_id, user_id) VALUES (?, ?)", [Number(campus.id), userId]);
    }
  }

  // Normalize both addresses together, including existing emails entered in uppercase.
  if (staffId) await connection.query("UPDATE staff SET email=? WHERE id=?",[input.email,staffId]);
  await connection.commit();
  return {
    id: userId,
    name: input.name,
    email: input.email,
    role: input.role,
    campusScope: input.campusScope,
    staffId,
  };
  } catch(error) {
    await connection.rollback();
    if ((error as {code?:string}).code === "ER_DUP_ENTRY") throw new UserAccountError("That email or staff member already has an account.",409);
    throw error;
  } finally { connection.release(); }
}

export class UserAccountError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

/** Keep the email-based staff services consistent when a linked login is edited. */
export async function updateLinkedUserEmail(userId: number, email: string) {
  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const [accounts]=await connection.query("SELECT staff_id AS staffId FROM users WHERE id=? FOR UPDATE",[userId]);
    const staffId=(accounts as {staffId:number|null}[])[0]?.staffId;
    if (staffId) {
      if(email.length>120) throw new UserAccountError("Staff email must be at most 120 characters.",400);
      const [conflicts]=await connection.query("SELECT id FROM staff WHERE LOWER(email)=? AND id<>? LIMIT 1",[email,staffId]);
      if((conflicts as unknown[]).length) throw new UserAccountError("That email belongs to another staff member.",409);
      await connection.query("UPDATE staff SET email=? WHERE id=?",[email,staffId]);
    }
    await connection.query("UPDATE users SET email=? WHERE id=?",[email,userId]);
    await connection.commit();
  }catch(error){
    await connection.rollback();
    if((error as {code?:string}).code==="ER_DUP_ENTRY") throw new UserAccountError("That email address is already registered.",409);
    throw error;
  }finally{connection.release();}
}
