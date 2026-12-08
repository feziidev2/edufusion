import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { db, query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { schoolReportDates } from "@/lib/report-format";
import { statementCampuses } from "@/lib/balance-statement-access";

type Row = RowDataPacket & {
  id: number; statementNo: string; entityType: string; entityRef: string; entityName: string | null; campus: string | null;
  fromDate: string | null; toDate: string; opening: string; charges: string; adjustments: string; payments: string;
  advancesApplied: string; closing: string; printedBy: string | null; printedAt: string | null; reprintCount: number;
  lastReprintedAt: string | null; lastReprintedBy: string | null; isDemo: number; snapshot?: unknown;
};

const FIELDS = `id, statement_no AS statementNo, entity_type AS entityType, entity_ref AS entityRef,
  entity_name AS entityName, campus, DATE_FORMAT(from_date, '%Y-%m-%d') AS fromDate,
  DATE_FORMAT(to_date, '%Y-%m-%d') AS toDate, opening, charges, adjustments, payments,
  advances_applied AS advancesApplied, closing, printed_by AS printedBy, DATE_FORMAT(printed_at, '%Y-%m-%d %H:%i') AS printedAt,
  reprint_count AS reprintCount, DATE_FORMAT(last_reprinted_at, '%Y-%m-%d %H:%i') AS lastReprintedAt,
  last_reprinted_by AS lastReprintedBy, is_demo AS isDemo`;

function mapRow(row: Row) {
  const snapshot = typeof row.snapshot === "string" ? JSON.parse(row.snapshot) as unknown : row.snapshot;
  return {
    ...row, snapshot: snapshot ?? undefined, entityName: row.entityName || "", campus: row.campus || "",
    fromDate: row.fromDate || "", printedBy: row.printedBy || "", printedAt: row.printedAt || "",
    lastReprintedAt: row.lastReprintedAt || "", lastReprintedBy: row.lastReprintedBy || "",
    opening: Number(row.opening), charges: Number(row.charges), adjustments: Number(row.adjustments),
    payments: Number(row.payments), advancesApplied: Number(row.advancesApplied), closing: Number(row.closing),
    reprintCount: Number(row.reprintCount), isDemo: Boolean(row.isDemo),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff") {
    return NextResponse.json({ error: "Statement archive access is restricted." }, { status: 403 });
  }
  const params = new URL(request.url).searchParams;
  const directoryType = params.get("directoryType") === "Student" ? "Student" : "Family";
  const requestedPage = Number(params.get("directoryPage") || 1);
  const pageSize = 10;
  if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) {
    return NextResponse.json({ error: "Choose a valid directory page." }, { status: 400 });
  }
  const filters = {
    statementNo: text(params.get("statementNo"), 32), admissionNo: text(params.get("admissionNo"), 32),
    familyCode: text(params.get("familyCode"), 32), generatedDate: params.get("generatedDate") ?? "",
    campus: text(params.get("campus"), 100),
  };
  if (filters.generatedDate && !schoolReportDates(filters.generatedDate, filters.generatedDate)) {
    return NextResponse.json({ error: "Choose a valid generated date." }, { status: 400 });
  }
  if (filters.admissionNo && filters.familyCode) {
    return NextResponse.json({ error: "Search using either an admission ID or a family ID." }, { status: 400 });
  }

  try {
    const allowed = await statementCampuses(user);
    if (allowed && (!allowed.length || (filters.campus && !allowed.includes(filters.campus)))) {
      return NextResponse.json({ error: "You need a campus assignment to view statements for this campus." }, { status: 403 });
    }
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (allowed) { where.push(`campus IN (${allowed.map(() => "?").join(", ")})`); values.push(...allowed); }
    if (filters.campus) { where.push("campus = ?"); values.push(filters.campus); }
    if (params.has("detail")) {
      const id = Number(params.get("detail"));
      if (!Number.isSafeInteger(id) || id < 1) return NextResponse.json({ error: "Choose a valid statement." }, { status: 400 });
      const [row] = await query<Row>(
        `SELECT ${FIELDS}, snapshot_json AS snapshot FROM balance_statements WHERE ${[...where, "id = ?"].join(" AND ")}`,
        [...values, id],
      );
      return row ? NextResponse.json({ statement: mapRow(row) }) : NextResponse.json({ error: "That statement is no longer available." }, { status: 404 });
    }

    const directoryWhere = [...where, "admission_no <> ''"];
    const directoryValues = [...values];
    if (filters.admissionNo) { directoryWhere.push("admission_no = ?"); directoryValues.push(filters.admissionNo); }
    if (filters.familyCode) { directoryWhere.push("family_code = ?"); directoryValues.push(filters.familyCode); }
    const directoryScope = directoryWhere.join(" AND ");

    if (filters.statementNo) { where.push("statement_no = ?"); values.push(filters.statementNo); }
    if (filters.admissionNo) { where.push("entity_ref = ? AND entity_type = 'Student'"); values.push(filters.admissionNo); }
    if (filters.familyCode) { where.push("entity_ref = ? AND entity_type = 'Family'"); values.push(filters.familyCode); }
    if (filters.generatedDate) { where.push("DATE(printed_at) = ?"); values.push(filters.generatedDate); }
    const [rows, campuses, [counts]] = await Promise.all([
      query<Row>(`SELECT ${FIELDS} FROM balance_statements ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY printed_at DESC, id DESC LIMIT 101`, values),
      allowed ? Promise.resolve(allowed) : query<{ name: string }>(
        "SELECT name FROM campuses WHERE status = 'Active' UNION SELECT campus FROM balance_statements WHERE campus <> '' UNION SELECT campus FROM students WHERE campus <> '' ORDER BY name",
      ).then((options) => options.map(({ name }) => name)),
      query<{ students: number; families: number }>(
        `SELECT COUNT(*) AS students, COUNT(DISTINCT NULLIF(family_code, '')) AS families FROM students WHERE ${directoryScope}`,
        directoryValues,
      ),
    ]);
    const count = Number(directoryType === "Student" ? counts.students : counts.families);
    const directoryPage = Math.min(requestedPage, Math.max(1, Math.ceil(count / pageSize)));
    const directoryRows = count === 0 ? [] : await query<{ ref: string; name: string; campus: string | null }>(
      directoryType === "Student"
        ? `SELECT admission_no AS ref, full_name AS name, campus FROM students
           WHERE ${directoryScope} ORDER BY full_name, admission_no LIMIT ? OFFSET ?`
        : `SELECT family_code AS ref,
                  COALESCE(MIN(NULLIF(guardian_name, '')), MIN(NULLIF(father_name, '')), MIN(full_name)) AS name,
                  GROUP_CONCAT(DISTINCT NULLIF(campus, '') ORDER BY campus SEPARATOR ', ') AS campus
             FROM students WHERE ${directoryScope} AND family_code <> ''
            GROUP BY family_code ORDER BY name, ref LIMIT ? OFFSET ?`,
      [...directoryValues, pageSize, (directoryPage - 1) * pageSize],
    );
    return NextResponse.json({
      rows: rows.slice(0, 100).map(mapRow), hasMore: rows.length > 100, campuses, filters, userRole: user.role,
      directory: { rows: directoryRows, type: directoryType, page: directoryPage, pageSize, count, students: Number(counts.students), families: Number(counts.families) },
    });
  } catch (err) {
    console.error("find balance sheet GET failed", err);
    return NextResponse.json({ error: "The balance sheet search could not be run." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Reprinting needs admin permission." }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const statementNo = text(body?.statementNo, 32);
  if (body?.kind !== "reprint" || !statementNo) {
    return NextResponse.json({ error: "Choose a saved statement to reprint." }, { status: 400 });
  }

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [update] = await connection.execute<ResultSetHeader>(
        "UPDATE balance_statements SET reprint_count = reprint_count + 1, last_reprinted_at = NOW(), last_reprinted_by = ? WHERE statement_no = ?",
        [user.name || user.email || "office", statementNo],
      );
      if (!update.affectedRows) {
        await connection.rollback();
        return NextResponse.json({ error: "That statement no longer exists." }, { status: 404 });
      }
      const [[row]] = await connection.execute<Row[]>(
        `SELECT ${FIELDS}, snapshot_json AS snapshot FROM balance_statements WHERE statement_no = ?`, [statementNo],
      );
      const statement = mapRow(row);
      await connection.commit();
      return NextResponse.json({ statement });
    } catch (err) {
      await connection.rollback().catch(() => undefined);
      throw err;
    } finally {
      connection.release();
    }
  } catch (err) {
    console.error("find balance sheet POST failed", err);
    return NextResponse.json({ error: "The reprint could not be prepared." }, { status: 500 });
  }
}
