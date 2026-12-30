import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/session";

/**
 * Who may see which campuses.
 *
 *   Main administrator   users.role = 'admin' and users.campus_id IS NULL
 *                        -> every campus, can manage the registry.
 *   Campus principal     users.role = 'admin' and users.campus_id IS NOT NULL
 *                        -> only the campus they belong to, read-only in the
 *                           campus registry and never able to manage accounts.
 *   Staff                campuses granted in campus_users; when no grant exists
 *                        the legacy "all campuses" behaviour is kept.
 *
 * The database is the source of truth, so a stale session token can never turn
 * a principal into a main administrator.
 */

export type CampusAccess = {
  isMainAdmin: boolean;
  /** True when the account is a campus principal bound to one campus. */
  restricted: boolean;
  campusId: number | null;
  campusName: string | null;
  /** null means no campus filter; otherwise only these campus names are visible. */
  allowedCampusNames: string[] | null;
};

export async function getCampusAccess(user: SessionUser | null): Promise<CampusAccess> {
  const open: CampusAccess = {
    isMainAdmin: false,
    restricted: false,
    campusId: null,
    campusName: null,
    allowedCampusNames: null,
  };
  if (!user) return open;

  try {
    const [rows] = await db.query(
      "SELECT role, campus_id FROM users WHERE id = ? LIMIT 1",
      [user.id],
    );
    const row = (rows as RowDataPacket[])[0];
    // Guardians and students do not live in users; leave their routes alone.
    if (!row) return open;

    const role = String(row.role);
    const campusId = row.campus_id == null ? null : Number(row.campus_id) || null;

    if (role === "admin") {
      if (!campusId) {
        return { isMainAdmin: true, restricted: false, campusId: null, campusName: null, allowedCampusNames: null };
      }
      const [campuses] = await db.query(
        "SELECT name FROM campuses WHERE id = ? LIMIT 1",
        [campusId],
      );
      const name = (campuses as RowDataPacket[])[0]?.name ? String((campuses as RowDataPacket[])[0].name) : null;
      return {
        isMainAdmin: false,
        restricted: true,
        campusId,
        campusName: name,
        allowedCampusNames: name ? [name] : [],
      };
    }

    const [grants] = await db.query(
      `SELECT c.name FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id
        WHERE cu.user_id = ? ORDER BY c.sort_order, c.name`,
      [user.id],
    );
    const names = (grants as RowDataPacket[]).map((grant) => String(grant.name)).filter(Boolean);
    return {
      ...open,
      allowedCampusNames: names.length ? names : null,
    };
  } catch (error) {
    console.error("Campus access lookup failed:", error);
    // Fail closed for admin sessions on a lookup error.
    if (user.role === "admin") {
      return { ...open, restricted: true, allowedCampusNames: [] };
    }
    return open;
  }
}

export async function isMainAdmin(user: SessionUser | null): Promise<boolean> {
  const access = await getCampusAccess(user);
  return access.isMainAdmin;
}
