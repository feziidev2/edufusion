import { combineRecordedTests, combinedRules } from "@/lib/combined-test-result";
import { NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

type Row = Record<string, unknown>;
type Rows = Row[];
type Query = (sql: string, params?: unknown[]) => Promise<Rows>;

type SheetRow = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  enteredCount: number; testCount: number; combinedPercentage: number | null; grade: string;
  result: string; missingTests: string[]; detail: { testName: string; weight: number; pct: number | null; status: string }[];
};
type Snapshot = { rows: SheetRow[]; total: number; entered: number; missing: number; passCount: number; failCount: number; specialCount: number; scale: string; generatedAt: string };

const tabulableStatuses = ["Approved", "Published"];
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Rows);
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });
const unavailable = (error: string) => NextResponse.json({ error }, { status: 404 });
const inCampus = (record: Row, campus: string) => !campus || record.campus === campus;

const sheetColumns = `id, sheet_no, scheme_id, scheme_no, scheme_name, class_name, term, scheme_version, row_count,
  entered_count, missing_count, status, version, parent_sheet_id, approved_by, approved_at, created_by,
  (data_snapshot IS NOT NULL AND data_snapshot <> '') AS has_snapshot`;

function snapshotOf(sheet: Row) {
  return sheet.data_snapshot
    ? (typeof sheet.data_snapshot === "string" ? JSON.parse(sheet.data_snapshot) : sheet.data_snapshot) as Snapshot
    : null;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  try {
    const url = new URL(request.url);
    const schemeId = Number(url.searchParams.get("schemeId"));
    const sheetId = Number(url.searchParams.get("sheetId"));
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const campusSql = campus ? " AND campus = ?" : "";
    const campusParams = campus ? [campus] : [];

    if (sheetId) {
      const [sheet] = await query("SELECT * FROM combined_tabulation_sheets WHERE id = ?", [sheetId]);
      if (!sheet || !inCampus(sheet, campus)) return unavailable("That sheet is unavailable for this campus.");
      if (!isAdmin && Number(sheet.created_by_id) !== user.id) return forbidden("This sheet belongs to another staff member.");
      return NextResponse.json({ sheet: mapSheet(sheet), snapshot: snapshotOf(sheet), canExport: isAdmin, userRole: user.role });
    }

    if (schemeId) {
      const [scheme] = await query("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId]);
      if (!scheme || !inCampus(scheme, campus)) return unavailable("That scheme is unavailable for this campus.");
      if (!isAdmin && Number(scheme.created_by_id) !== user.id) return forbidden("This scheme belongs to another teacher.");
      if (!tabulableStatuses.includes(String(scheme.status))) return bad("Approve or publish the scheme before tabulating it.");
      const [result, sheets, events] = await Promise.all([
        computeSheets(query, scheme),
        query(`SELECT ${sheetColumns} FROM combined_tabulation_sheets WHERE scheme_id = ?${mineSql}${campusSql} ORDER BY version DESC, id DESC`,
          [schemeId, ...mineParams, ...campusParams]),
        query("SELECT event, actor, note, created_at FROM combined_tabulation_events WHERE scheme_id = ? ORDER BY id DESC LIMIT 50", [schemeId]),
      ]);
      return NextResponse.json({
        scheme: mapScheme(scheme),
        rules: result.rules,
        tests: result.tests,
        preview: result.snapshot,
        scaleName: result.scaleName,
        sheets: sheets.map(mapSheet),
        events: events.map((event) => ({ event: String(event.event), actor: String(event.actor), note: String(event.note || ""), createdAt: fmtDateTime(event.created_at) })),
        userRole: user.role,
      });
    }

    const [schemes, sheets, [summary], [schemeCount]] = await Promise.all([
      query(`SELECT * FROM combined_result_schemes WHERE status IN (?)${mineSql}${campusSql}
        ORDER BY updated_at DESC, id DESC LIMIT 200`, [tabulableStatuses, ...mineParams, ...campusParams]),
      query(`SELECT ${sheetColumns} FROM combined_tabulation_sheets WHERE 1=1${mineSql}${campusSql} ORDER BY id DESC LIMIT 100`,
        [...mineParams, ...campusParams]),
      query(`SELECT COUNT(*) AS total, SUM(status = 'Draft') AS drafts, SUM(status = 'Official') AS official
        FROM combined_tabulation_sheets WHERE 1=1${mineSql}${campusSql}`, [...mineParams, ...campusParams]),
      query(`SELECT COUNT(*) AS total FROM combined_result_schemes WHERE status IN (?)${mineSql}${campusSql}`,
        [tabulableStatuses, ...mineParams, ...campusParams]),
    ]);
    return NextResponse.json({
      schemes: schemes.map(mapScheme),
      sheets: sheets.map(mapSheet),
      summary: { drafts: Number(summary.drafts), official: Number(summary.official), total: Number(summary.total), schemes: Number(schemeCount.total) },
      userRole: user.role,
    });
  } catch (error) {
    console.error("Combined tabulation GET failed", error);
    return NextResponse.json({ error: "Combined tabulation data could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const isAdmin = user.role === "admin";
  if (!isAdmin && user.role !== "staff") return forbidden("Staff access required.");

  const body = await request.json().catch(() => null);
  const kind: unknown = body?.kind;
  const generate = kind === "generate-draft";
  if (!generate && kind !== "approve-sheet" && kind !== "export") return bad("Choose a valid sheet action.");
  if (!generate && !isAdmin) return forbidden("Only administrators can approve or export sheets.");
  const id = Number(generate ? body.schemeId : body.sheetId);
  if (!Number.isSafeInteger(id) || id < 1) return bad(generate ? "Choose a scheme." : "Choose a sheet.");
  const campus = campusFromCookie(request);
  const actor = user.name || user.email || "office";

  try {
    if (kind === "export") {
      const [sheet] = await query("SELECT * FROM combined_tabulation_sheets WHERE id = ?", [id]);
      if (!sheet || !inCampus(sheet, campus)) return unavailable("That sheet is unavailable for this campus.");
      const snapshot = snapshotOf(sheet);
      if (!snapshot) return bad("This sheet has no saved rows.");
      const header = "Sheet,Scheme,Class,Term,AdmissionNo,Name,Section,TestsEntered,CombinedPct,Grade,Result,MissingTests";
      const csv = [header, ...snapshot.rows.map((row) => [
        String(sheet.sheet_no), String(sheet.scheme_no), String(sheet.class_name), String(sheet.term),
        row.admissionNo, row.fullName, row.section, `${row.enteredCount}/${row.testCount}`,
        row.combinedPercentage ?? "", row.grade, row.result, row.missingTests.join("; "),
      ].map(csvCell).join(","))].join("\r\n");
      return NextResponse.json({ filename: `${sheet.sheet_no}.csv`, csv });
    }

    const connection = await db.getConnection();
    const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Rows);
    const lockName = `${process.env.DB_NAME?.slice(0, 42)}:combined-tabulation`;
    let sequenceLocked = false;
    let transactionOpen = false;
    try {
      if (generate) {
        const [lock] = await select("SELECT GET_LOCK(?, 5) AS acquired", [lockName]);
        sequenceLocked = Number(lock.acquired) === 1;
        if (!sequenceLocked) return NextResponse.json({ error: "Another draft is being saved. Try again shortly." }, { status: 409 });
      }
      await connection.beginTransaction();
      transactionOpen = true;
      let sheetId = id;
      let schemeId = id;
      let sheetNo: string;
      let event: string;
      let note: string;
      let message: string;

      if (generate) {
        const [scheme] = await select("SELECT * FROM combined_result_schemes WHERE id = ? FOR UPDATE", [id]);
        if (!scheme || !inCampus(scheme, campus)) return unavailable("That scheme is unavailable for this campus.");
        if (!isAdmin && Number(scheme.created_by_id) !== user.id) return forbidden("This scheme belongs to another teacher.");
        if (!tabulableStatuses.includes(String(scheme.status))) return bad("Approve or publish the scheme before tabulating it.");
        const [latest] = await select("SELECT * FROM combined_tabulation_sheets WHERE scheme_id = ? ORDER BY version DESC, id DESC LIMIT 1 FOR UPDATE", [id]);
        const draft = latest?.status === "Draft" ? latest : null;
        if (draft && !isAdmin && Number(draft.created_by_id) !== user.id) return forbidden("Ask the draft owner or an administrator to refresh this draft.");
        const { snapshot, tests } = await computeSheets(select, scheme);
        if (!tests.length || !snapshot.total) return bad("The scheme needs at least one test and one student on its roster.");
        const fields = [scheme.scheme_no, scheme.name, scheme.class_name, scheme.term, scheme.campus, scheme.version,
          snapshot.total, snapshot.entered, snapshot.missing, JSON.stringify(snapshot)];
        if (draft) {
          sheetId = Number(draft.id);
          sheetNo = String(draft.sheet_no);
          await connection.query(
            `UPDATE combined_tabulation_sheets SET scheme_no = ?, scheme_name = ?, class_name = ?, term = ?, campus = ?, scheme_version = ?,
              row_count = ?, entered_count = ?, missing_count = ?, data_snapshot = ?, updated_at = NOW() WHERE id = ?`, [...fields, sheetId],
          );
        } else {
          sheetNo = await nextSheetNo(select);
          const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO combined_tabulation_sheets (sheet_no, scheme_id, scheme_no, scheme_name, class_name, term, campus, scheme_version,
              row_count, entered_count, missing_count, data_snapshot, status, version, parent_sheet_id, created_by, created_by_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?)`,
            [sheetNo, id, ...fields, Number(latest?.version ?? 0) + 1, latest?.id ?? null, actor, user.id],
          );
          sheetId = result.insertId;
        }
        event = draft ? "Combined tabulation draft refreshed" : "Combined tabulation draft generated";
        note = `${sheetNo} · ${snapshot.entered} computed, ${snapshot.missing} with missing tests`;
        message = draft ? "Draft sheet refreshed with the latest marks." : `${sheetNo} saved as a draft.`;
      } else {
        const [sheet] = await select("SELECT * FROM combined_tabulation_sheets WHERE id = ? FOR UPDATE", [id]);
        if (!sheet || !inCampus(sheet, campus)) return unavailable("That sheet is unavailable for this campus.");
        if (sheet.status !== "Draft" || !snapshotOf(sheet)) return bad("Choose a draft with saved rows to approve.");
        schemeId = Number(sheet.scheme_id);
        sheetNo = String(sheet.sheet_no);
        await connection.query("UPDATE combined_tabulation_sheets SET status = 'Official', approved_by = ?, approved_at = ?, updated_at = NOW() WHERE id = ?",
          [actor, nowLocal(), id]);
        event = "Combined tabulation sheet approved (official)";
        note = `${sheetNo} froze official rows v${sheet.version}`;
        message = `${sheetNo} is now official. Its saved rows are locked.`;
      }

      await connection.query("INSERT INTO combined_tabulation_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [schemeId, event, actor, note]);
      await connection.commit();
      transactionOpen = false;
      return NextResponse.json({ message, sheetId, sheetNo });
    } finally {
      try {
        if (transactionOpen) await connection.rollback();
        if (sequenceLocked) await select("SELECT RELEASE_LOCK(?)", [lockName]);
        connection.release();
      } catch (error) {
        connection.destroy();
        console.error("Combined tabulation connection cleanup failed", error);
      }
    }
  } catch (error) {
    console.error("Combined tabulation POST failed", error);
    return NextResponse.json({ error: "The sheet action could not be completed." }, { status: 500 });
  }
}

async function nextSheetNo(select: Query) {
  const year = nowLocal().slice(0, 4);
  const [last] = await select("SELECT sheet_no FROM combined_tabulation_sheets WHERE sheet_no LIKE ? ORDER BY id DESC LIMIT 1", [`CTB-${year}-%`]);
  const number = Number(String(last?.sheet_no ?? "").match(/(\d+)$/)?.[1] ?? 0) + 1;
  return `CTB-${year}-${String(number).padStart(6, "0")}`;
}

function csvCell(value: string | number) {
  if (typeof value === "number") return String(value);
  const safe = /^(?:\s*[=+@-]|[\t\r\n])/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

/* consolidated computation for one scheme (parity with teacher-remarks/for-combined-result) */
async function computeSheets(q: Query, sc: Row) {
  const rosterParams: unknown[] = [String(sc.class_name)];
  let campusSql = "";
  if (String(sc.campus || "")) {
    campusSql = " AND campus = ?";
    rosterParams.push(String(sc.campus));
  }
  const roster = (await q(
    `SELECT id, admission_no, full_name, roll_number, section FROM students
      WHERE status = 'Active' AND grade = ?${campusSql}
      ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name`,
    rosterParams,
  )) as Rows;
  const schemeTests = (await q(
    `SELECT st.test_id, st.test_name, st.weight, t.max_marks, t.subject_name
       FROM combined_result_scheme_tests st
       LEFT JOIN tests t ON t.id = st.test_id
      WHERE st.scheme_id = ? ORDER BY st.sort_order, st.id`,
    [Number(sc.id)],
  )) as Rows;
  const studentIds = (roster as Rows[number][]).map((r) => Number(r.id));
  const marks = (await q(
    `SELECT tm.* FROM test_marks tm
       JOIN combined_result_scheme_tests st ON st.test_id = tm.test_id AND st.scheme_id = ?
      WHERE tm.student_id IN (?)`,
    [Number(sc.id), studentIds.length ? studentIds : [0]],
  )) as Rows;
  const rulesRows = (await q("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [Number(sc.id)])) as Rows;
  const rules = rulesRows[0] as Record<string, unknown> | undefined;
  const scaleId = rules && rules.combined_scale_id ? Number(rules.combined_scale_id) : 0;
  const bands = scaleId ? ((await q("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order", [scaleId])) as Rows) : [];
  const gradeOf = (pct: number | null) => {
    if (pct === null) return "—";
    const band = (bands as Rows[number][]).find((b) => pct >= Number(b.min_pct) && pct <= Number(b.max_pct));
    return band ? String(band.grade) : "—";
  };
  const passOf = (pct: number | null) => {
    if (pct === null) return false;
    const band = (bands as Rows[number][]).find((b) => pct >= Number(b.min_pct) && pct <= Number(b.max_pct));
    return band ? Number(band.is_pass) === 1 : false;
  };

  const rows: SheetRow[] = (roster as Rows[number][]).map((r) => {
    const combined = combineRecordedTests(schemeTests, marks, Number(r.id), rules);
    const { detail, percentage: combinedPercentage } = combined;
    const enteredCount = detail.filter((item) => item.status === "Entered").length;
    const missingTests = detail.filter((item) => item.status === "NotEntered" || item.status === "Missing").map((item) => item.testName);
    const result = combined.status === "Computed" ? scaleId ? passOf(combinedPercentage) ? "Pass" : "Fail" : "Computed" : combined.status;
    return {
      studentId: Number(r.id),
      admissionNo: String(r.admission_no || ""),
      fullName: String(r.full_name || ""),
      rollNumber: String(r.roll_number || ""),
      section: String(r.section || ""),
      enteredCount,
      testCount: detail.length,
      combinedPercentage,
      grade: gradeOf(combinedPercentage),
      result,
      missingTests,
      detail,
    };
  });

  const scaleRows = scaleId ? ((await q("SELECT name, version FROM grading_scales WHERE id = ?", [scaleId])) as Rows) : [];
  const scaleName = scaleRows[0] ? `${String((scaleRows[0] as Record<string, unknown>).name)} ${String((scaleRows[0] as Record<string, unknown>).version)}` : "";
  return {
    snapshot: {
      rows,
      total: rows.length,
      entered: rows.filter((x) => x.combinedPercentage !== null).length,
      missing: rows.filter((x) => x.missingTests.length > 0).length,
      passCount: rows.filter((x) => x.result === "Pass").length,
      failCount: rows.filter((x) => x.result === "Fail").length,
      specialCount: rows.filter((x) => ["Absent", "Withheld", "Excluded"].includes(x.result)).length,
      scale: scaleName,
      generatedAt: nowLocal(),
    },
    scaleName,
    rules: combinedRules(rules),
    tests: schemeTests.map((test) => ({ id: Number(test.test_id), name: String(test.test_name), weight: Number(test.weight) })),
  };
}

const schoolClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

function nowLocal() {
  return schoolClock.format(new Date());
}

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function mapScheme(s: Record<string, unknown>) {
  return {
    id: Number(s.id),
    schemeNo: String(s.scheme_no || ""),
    name: String(s.name || ""),
    className: String(s.class_name || ""),
    term: String(s.term || ""),
    campus: String(s.campus || ""),
    academicYearName: String(s.academic_year_name || ""),
    status: String(s.status || ""),
    version: Number(s.version) || 1,
    approvedBy: String(s.approved_by || ""),
  };
}

function mapSheet(s: Row) {
  return {
    id: Number(s.id),
    sheetNo: String(s.sheet_no || ""),
    schemeId: s.scheme_id ? Number(s.scheme_id) : null,
    schemeNo: String(s.scheme_no || ""),
    schemeName: String(s.scheme_name || ""),
    className: String(s.class_name || ""),
    term: String(s.term || ""),
    schemeVersion: Number(s.scheme_version) || 1,
    rowCount: Number(s.row_count) || 0,
    enteredCount: Number(s.entered_count) || 0,
    missingCount: Number(s.missing_count) || 0,
    status: String(s.status || ""),
    version: Number(s.version) || 1,
    parentSheetId: s.parent_sheet_id ? Number(s.parent_sheet_id) : null,
    approvedBy: String(s.approved_by || ""),
    approvedAt: s.approved_at ? fmtDateTime(s.approved_at) : "",
    createdBy: String(s.created_by || ""),
    hasSnapshot: Boolean(s.has_snapshot ?? s.data_snapshot),
  };
}
