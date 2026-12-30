import "server-only";
import { randomInt } from "node:crypto";
import { hashSync } from "bcryptjs";

/**
 * Campus principal accounts.
 *
 * When a campus is registered the main administrator gets a ready-to-use login
 * for that campus's principal. The account is a regular admin-capable user
 * bound to exactly one campus through users.campus_id; the main administrator
 * stays the only admin with campus_id NULL.
 */

type Queryable = { query(sql: string, values?: unknown[]): Promise<[unknown, unknown?]> };

const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export type GeneratedPrincipal = {
  userId: number;
  name: string;
  email: string;
  password: string;
};

export function generatePrincipalPassword(length = 12): string {
  let value = "";
  for (let index = 0; index < length; index += 1) {
    value += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  }
  return value;
}

/** principal.<campuscode>@<school domain>; the domain can be set with SCHOOL_EMAIL_DOMAIN. */
export function principalEmailBase(campusCode: string): string {
  const slug = campusCode.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 16) || "campus";
  const domain = (process.env.SCHOOL_EMAIL_DOMAIN || "edufusion.edu").trim().replace(/^@+/, "") || "edufusion.edu";
  return `principal.${slug}@${domain}`;
}

async function uniquePrincipalEmail(connection: Queryable, campusCode: string): Promise<string> {
  const base = principalEmailBase(campusCode);
  const at = base.lastIndexOf("@");
  const local = base.slice(0, at);
  const domain = base.slice(at + 1);
  for (let suffix = 0; suffix < 100; suffix += 1) {
    const candidate = suffix === 0 ? base : `${local}${suffix + 1}@${domain}`;
    const [rows] = await connection.query("SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1", [candidate.toLowerCase()]);
    if (!(rows as unknown[]).length) return candidate;
  }
  return `${local}.${Date.now().toString(36)}@${domain}`;
}

/**
 * Create the principal's login, grant it access to the campus, and store the
 * generated email on the campus row. Runs inside the caller's transaction so a
 * failed campus insert never leaves a stranded account behind.
 */
export async function createCampusPrincipal(
  connection: Queryable,
  input: { campusId: number; campusCode: string; campusName: string; principalName?: string },
): Promise<GeneratedPrincipal> {
  const email = await uniquePrincipalEmail(connection, input.campusCode);
  const password = generatePrincipalPassword();
  const name = (input.principalName || "").trim().slice(0, 100) || `${input.campusName} Principal`.slice(0, 100);

  const [created] = await connection.query(
    "INSERT INTO users (name, email, password_hash, role, campus_id) VALUES (?, ?, ?, 'admin', ?)",
    [name, email, hashSync(password, 10), input.campusId],
  );
  const userId = Number((created as { insertId?: number }).insertId ?? 0);
  if (!userId) throw new Error("The principal account could not be created.");

  await connection.query("INSERT IGNORE INTO campus_users (campus_id, user_id) VALUES (?, ?)", [input.campusId, userId]);
  await connection.query(
    "UPDATE campuses SET principal_email = ?, principal_user_id = ?, principal = COALESCE(NULLIF(principal, ''), ?) WHERE id = ?",
    [email, userId, name, input.campusId],
  );

  return { userId, name, email, password };
}
