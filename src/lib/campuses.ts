import { db } from "@/lib/db";

/**
 * Campus registry helpers (PRD module 38).
 *
 * The `campuses` table is the authoritative list of campus *names*. Most other
 * tables store the campus as free text (`campus VARCHAR(100)`), so the counts
 * below join on the name. A campus record therefore always carries the real
 * coverage numbers for its campus.
 */

export type CampusUser = { id: number; name: string; email: string; role: string };

export type CampusRecord = {
  id: number;
  code: string;
  name: string;
  address: string;
  timezone: string;
  contactPhone: string;
  contactEmail: string;
  principal: string;
  principalEmail: string;
  principalUserId: number | null;
  status: string;
  sortOrder: number;
  createdAt: string;
  staffCount: number;
  studentCount: number;
  openInvoices: number;
  allowedUsers: CampusUser[];
  allowedUserIds: number[];
};

export type CampusInput = {
  name: string;
  code: string;
  address: string;
  timezone: string;
  contactPhone: string;
  contactEmail: string;
  principal: string;
  status: string;
  sortOrder: number;
  allowedUserIds: number[];
};

export type CampusChecklist = { staff: number; students: number; openInvoices: number };

const ACTIVE_STAFF = "('Probation', 'Active', 'On Leave')";
const OPEN_INVOICES = "('Issued', 'Partially Paid', 'Overdue')";

type Row = Record<string, unknown>;

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function toNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function mapRecord(row: Row, users: CampusUser[]): CampusRecord {
  return {
    id: toNumber(row.id),
    code: String(row.code ?? ""),
    name: String(row.name ?? ""),
    address: String(row.address ?? ""),
    timezone: String(row.timezone ?? "Asia/Karachi"),
    contactPhone: String(row.contact_phone ?? ""),
    contactEmail: String(row.contact_email ?? ""),
    principal: String(row.principal ?? ""),
    principalEmail: String(row.principal_email ?? ""),
    principalUserId: row.principal_user_id == null ? null : toNumber(row.principal_user_id) || null,
    status: String(row.status ?? "Active"),
    sortOrder: toNumber(row.sort_order),
    createdAt: String(row.created_at ?? ""),
    staffCount: toNumber(row.staff_count),
    studentCount: toNumber(row.student_count),
    openInvoices: toNumber(row.open_invoices),
    allowedUsers: users,
    allowedUserIds: users.map((user) => user.id),
  };
}

/** All campuses (active and archived) with their live coverage numbers. */
export async function campusRecords(): Promise<CampusRecord[]> {
  const [rows] = await db.query(
    `SELECT c.id, c.code, c.name, c.address, c.timezone, c.contact_phone, c.contact_email, c.principal,
            c.principal_email, c.principal_user_id,
            c.status, c.sort_order, DATE_FORMAT(c.created_at, '%d %b %Y') AS created_at,
            (SELECT COUNT(*) FROM staff s WHERE s.campus = c.name AND s.status IN ${ACTIVE_STAFF}) AS staff_count,
            (SELECT COUNT(*) FROM student_enrollments e WHERE e.campus = c.name AND e.status = 'Active') AS student_count,
            (SELECT COUNT(*) FROM fee_invoices f WHERE f.campus = c.name AND f.status IN ${OPEN_INVOICES}) AS open_invoices
     FROM campuses c
     ORDER BY c.sort_order, c.name`,
  );

  const [allowed] = await db.query(
    `SELECT cu.campus_id, u.id, u.name, u.email, u.role
     FROM campus_users cu JOIN users u ON u.id = cu.user_id
     ORDER BY u.name`,
  );

  const byCampus = new Map<number, CampusUser[]>();
  for (const row of allowed as Row[]) {
    const list = byCampus.get(toNumber(row.campus_id)) ?? [];
    list.push({ id: toNumber(row.id), name: String(row.name), email: String(row.email), role: String(row.role) });
    byCampus.set(toNumber(row.campus_id), list);
  }

  return (rows as Row[]).map((row) => mapRecord(row, byCampus.get(toNumber(row.id)) ?? []));
}

/** One campus with its coverage numbers, or null when it does not exist. */
export async function campusById(id: number): Promise<CampusRecord | null> {
  const records = await campusRecords();
  return records.find((record) => record.id === id) ?? null;
}

export type CampusDeleteBlocker = { table: string; count: number };

/**
 * Every record outside the registry that still points at a campus by name.
 * A permanent delete is only allowed when this list is empty — otherwise the
 * history would be stranded, so the campus has to be archived instead.
 */
export async function campusDeleteBlockers(name: string): Promise<CampusDeleteBlocker[]> {
  const [columns] = await db.query(
    `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND COLUMN_NAME IN ('campus', 'campus_scope', 'campus_name')
        AND TABLE_NAME NOT IN ('campuses', 'campus_users')
      ORDER BY TABLE_NAME`,
  );
  const blockers: CampusDeleteBlocker[] = [];
  for (const row of columns as { tableName: string; columnName: string }[]) {
    const table = String(row.tableName);
    const column = String(row.columnName);
    if (!/^[A-Za-z0-9_]+$/.test(table) || !/^[A-Za-z0-9_]+$/.test(column)) continue;
    const [countRows] = await db.query(
      `SELECT COUNT(*) AS total FROM \`${table}\` WHERE \`${column}\` = ?`,
      [name],
    );
    const count = toNumber((countRows as Row[])[0]?.total);
    if (count > 0) blockers.push({ table, count });
  }
  return blockers;
}

/** What still points at a campus by name. Used before archiving or renaming. */
export async function campusDependencies(name: string): Promise<CampusChecklist> {
  const [rows] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM staff s WHERE s.campus = ? AND s.status IN ${ACTIVE_STAFF}) AS staff,
       (SELECT COUNT(*) FROM student_enrollments e WHERE e.campus = ? AND e.status = 'Active') AS students,
       (SELECT COUNT(*) FROM fee_invoices f WHERE f.campus = ? AND f.status IN ${OPEN_INVOICES}) AS open_invoices`,
    [name, name, name],
  );
  const row = (rows as Row[])[0] ?? {};
  return {
    staff: toNumber(row.staff),
    students: toNumber(row.students),
    openInvoices: toNumber(row.open_invoices),
  };
}

/** Either the pool or a transaction connection can run these statements. */
type Queryable = { query(sql: string, values?: unknown[]): Promise<unknown> };

/** Replace the users allowed to work against a campus. */
export async function setCampusUsers(connection: Queryable, campusId: number, userIds: number[]) {
  await connection.query("DELETE FROM campus_users WHERE campus_id = ?", [campusId]);
  if (!userIds.length) return;
  const values = userIds.map(() => "(?, ?)").join(", ");
  const params = userIds.flatMap((userId) => [campusId, userId]);
  await connection.query(`INSERT INTO campus_users (campus_id, user_id) VALUES ${values}`, params);
}

/**
 * Validate a campus payload. Returns the cleaned values, or a message that can
 * be shown to the admin as-is.
 */
export function validateCampusInput(raw: Row): { ok: true; value: CampusInput } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });

  const name = text(raw.name, 100);
  if (!name) return fail("Campus name is required.");

  const code = text(raw.code, 20).toUpperCase();
  if (!code) return fail("Campus code is required.");
  if (!/^[A-Z0-9_-]+$/.test(code)) return fail("Campus code may only contain letters, numbers, dashes and underscores.");

  const address = text(raw.address, 255);
  if (!address) return fail("Campus address is required.");

  const timezone = text(raw.timezone, 60);
  if (!timezone) return fail("Campus timezone is required.");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    return fail("Choose a valid timezone, for example Asia/Karachi.");
  }

  const contactPhone = text(raw.contactPhone, 30);
  const contactEmail = text(raw.contactEmail, 150);
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return fail("Contact email must be a valid email address.");
  }

  const status = raw.status === "Archived" ? "Archived" : "Active";
  const sortOrder = Math.max(0, Math.trunc(Number(raw.sortOrder) || 0));

  const allowedUserIds = Array.isArray(raw.allowedUserIds)
    ? [...new Set(raw.allowedUserIds.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0))]
    : [];

  return {
    ok: true,
    value: {
      name,
      code,
      address,
      timezone,
      contactPhone,
      contactEmail,
      principal: text(raw.principal, 120),
      status,
      sortOrder,
      allowedUserIds,
    },
  };
}
