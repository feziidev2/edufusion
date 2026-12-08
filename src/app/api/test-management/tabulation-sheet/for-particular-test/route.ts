import { NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { markPercentage, testGradeLookup } from "@/lib/test-grading";
import { specialMarkStatuses } from "@/lib/test-marks-entry";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
type SheetRow = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  obtained: number | null; entryStatus: string | null; percentage: number | null; grade: string; result: string; missing: boolean;
};
type Snapshot = { rows: SheetRow[]; total: number; entered: number; missing: number; passCount: number; failCount: number; specialCount: number; scale: string; generatedAt: string };

const readyStatuses = ["Marks Open", "Under Review", "Approved", "Published", "Locked"];
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
const sheetSource = "tabulation_sheets s LEFT JOIN tests t ON t.id = s.test_id";
const unavailable = (error: string) => NextResponse.json({ error }, { status: 404 });
const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const inCampus = (testCampus: unknown, campus: string) => !campus || testCampus === campus;

function snapshotOf(row: Row) {
  if (!row.data_snapshot) return null;
  return (typeof row.data_snapshot === "string" ? JSON.parse(row.data_snapshot) : row.data_snapshot) as Snapshot;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  try {
    const url = new URL(request.url);
    const testId = Number(url.searchParams.get("testId"));
    const sheetId = Number(url.searchParams.get("sheetId"));
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    const creatorParams = isAdmin ? [] : [user.id];

    if (sheetId) {
      const [sheet] = await query(`SELECT s.*, t.campus FROM ${sheetSource} WHERE s.id = ?`, [sheetId]);
      if (!sheet || !inCampus(sheet.campus, campus)) return unavailable("That sheet is unavailable for this campus.");
      if (!isAdmin && Number(sheet.created_by_id) !== user.id) return forbidden("This sheet belongs to another staff member.");
      return NextResponse.json({ sheet: mapSheet(sheet), snapshot: snapshotOf(sheet), canExport: isAdmin });
    }

    if (testId) {
      const [test] = await query("SELECT * FROM tests WHERE id = ? AND is_archived = 0 AND status IN (?)", [testId, readyStatuses]);
      if (!test || !inCampus(test.campus, campus)) return unavailable("That test is unavailable for tabulation.");
      if (!isAdmin && Number(test.created_by_id) !== user.id) return forbidden("This test belongs to another teacher.");
      const [preview, sheets] = await Promise.all([
        computeSheet(query, test),
        query(`SELECT * FROM tabulation_sheets WHERE test_id = ? ${isAdmin ? "" : "AND created_by_id = ?"} ORDER BY version DESC, id DESC`, [testId, ...creatorParams]),
      ]);
      return NextResponse.json({
        test: { ...mapTest(test), sectionNames: String(test.section_names || ""), maxMarks: Number(test.max_marks), passMarks: Number(test.pass_marks) },
        preview,
        scaleName: preview.scale,
        sheets: sheets.map(mapSheet),
      });
    }

    const campusParams = campus ? [campus] : [];
    const creator = isAdmin ? "" : "AND t.created_by_id = ?";
    const testScope = campus ? "AND t.campus = ?" : "";
    const sheetCreator = isAdmin ? "" : "AND s.created_by_id = ?";
    const [tests, sheets, [summary]] = await Promise.all([
      query(`SELECT t.id, t.test_no, t.name, t.class_name, t.subject_name, t.assessment_date, t.status FROM tests t
        WHERE t.is_archived = 0 AND t.status IN (?) ${creator} ${testScope}
        ORDER BY t.assessment_date DESC, t.id DESC LIMIT 300`, [readyStatuses, ...creatorParams, ...campusParams]),
      query(`SELECT s.id, s.sheet_no, s.test_name, s.class_name, s.subject_name, s.max_marks, s.row_count, s.entered_count, s.missing_count,
        s.status, s.version, s.approved_by, s.approved_at, (s.data_snapshot IS NOT NULL AND s.data_snapshot <> '') AS has_snapshot
        FROM ${sheetSource} WHERE 1=1 ${sheetCreator} ${testScope} ORDER BY s.id DESC LIMIT 100`, [...creatorParams, ...campusParams]),
      query(`SELECT COUNT(*) AS total, SUM(s.status = 'Draft') AS drafts, SUM(s.status = 'Official') AS official,
        SUM(s.status = 'Draft' AND s.missing_count > 0) AS missingPending
        FROM ${sheetSource} WHERE 1=1 ${sheetCreator} ${testScope}`, [...creatorParams, ...campusParams]),
    ]);
    return NextResponse.json({
      tests: tests.map(mapTest),
      sheets: sheets.map(mapSheet),
      summary: { total: Number(summary.total), drafts: Number(summary.drafts), official: Number(summary.official), missingPending: Number(summary.missingPending) },
      userRole: user.role,
    });
  } catch (error) {
    console.error("Tabulation GET failed", error);
    return NextResponse.json({ error: "Tabulation data could not be loaded." }, { status: 500 });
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
  const id = Number(generate ? body.testId : body.sheetId);
  if (!Number.isSafeInteger(id) || id < 1) return bad(generate ? "Choose a test." : "Choose a sheet.");
  const campus = campusFromCookie(request);
  const actor = user.name || user.email || "office";

  try {
    if (kind === "export") {
      const [sheet] = await query(`SELECT s.*, t.campus FROM ${sheetSource} WHERE s.id = ?`, [id]);
      if (!sheet || !inCampus(sheet.campus, campus)) return unavailable("That sheet is unavailable for this campus.");
      const snapshot = snapshotOf(sheet);
      if (!snapshot) return bad("This sheet has no saved rows.");
      const header = "Sheet,Test,Class,Subject,AdmissionNo,Name,Section,Roll,Obtained,Max,Percent,Grade,Status,Missing";
      const csv = [header, ...snapshot.rows.map((row) => [
        String(sheet.sheet_no), String(sheet.test_name), String(sheet.class_name), String(sheet.subject_name),
        row.admissionNo, row.fullName, row.section, row.rollNumber,
        row.obtained ?? "", Number(sheet.max_marks), row.percentage ?? "", row.grade,
        row.entryStatus ?? (row.obtained === null ? "NotEntered" : "Entered"), row.missing ? "YES" : "NO",
      ].map(csvCell).join(","))].join("\r\n");
      return NextResponse.json({ filename: `${sheet.sheet_no}.csv`, csv });
    }

    const connection = await db.getConnection();
    const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Row[]);
    const lockName = `${process.env.DB_NAME?.slice(0, 42)}:test-tabulation`;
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
      let message: string;
      let sheetId = id;
      if (generate) {
        const [test] = await select("SELECT * FROM tests WHERE id = ? AND is_archived = 0 AND status IN (?) FOR UPDATE", [id, readyStatuses]);
        if (!test || !inCampus(test.campus, campus)) return unavailable("That test is unavailable for tabulation.");
        if (!isAdmin && Number(test.created_by_id) !== user.id) return forbidden("This test belongs to another teacher.");
        const [latest] = await select("SELECT * FROM tabulation_sheets WHERE test_id = ? ORDER BY version DESC, id DESC LIMIT 1 FOR UPDATE", [id]);
        const draft = latest?.status === "Draft" ? latest : null;
        if (draft && !isAdmin && Number(draft.created_by_id) !== user.id) return forbidden("Ask the draft owner or an administrator to refresh this draft.");

        const preview = await computeSheet(select, test);
        if (!preview.total) return bad("This test has no students on its roster.");
        let sheetNo = String(draft?.sheet_no ?? "");
        if (draft) {
          sheetId = Number(draft.id);
          await connection.query(
            `UPDATE tabulation_sheets SET test_name = ?, class_name = ?, section_names = ?, subject_name = ?, max_marks = ?, pass_marks = ?,
              row_count = ?, entered_count = ?, missing_count = ?, data_snapshot = ?, updated_at = NOW() WHERE id = ?`,
            [test.name, test.class_name, test.section_names, test.subject_name, test.max_marks, test.pass_marks,
              preview.total, preview.entered, preview.missing, JSON.stringify(preview), sheetId],
          );
        } else {
          const year = schoolDateTime().slice(0, 4);
          const [last] = await select("SELECT sheet_no FROM tabulation_sheets WHERE sheet_no LIKE ? ORDER BY id DESC LIMIT 1", [`TBS-${year}-%`]);
          const sequence = Number(String(last?.sheet_no ?? "").match(/(\d+)$/)?.[1] ?? 0) + 1;
          sheetNo = `TBS-${year}-${String(sequence).padStart(6, "0")}`;
          const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO tabulation_sheets (sheet_no, test_id, test_name, class_name, section_names, subject_name, max_marks, pass_marks,
              row_count, entered_count, missing_count, status, version, parent_sheet_id, data_snapshot, created_by, created_by_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?)`,
            [sheetNo, id, test.name, test.class_name, test.section_names, test.subject_name, test.max_marks, test.pass_marks,
              preview.total, preview.entered, preview.missing, Number(latest?.version ?? 0) + 1, latest?.id ?? null, JSON.stringify(preview), actor, user.id],
          );
          sheetId = result.insertId;
        }
        await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [id, draft ? "Tabulation draft refreshed" : "Tabulation draft generated", actor, `${sheetNo} · ${preview.entered} entered, ${preview.missing} missing`]);
        message = draft ? "Draft sheet refreshed with the latest marks." : `${sheetNo} saved as a draft.`;
      } else {
        const [sheet] = await select("SELECT * FROM tabulation_sheets WHERE id = ? FOR UPDATE", [id]);
        if (!sheet) return unavailable("That sheet is unavailable.");
        const [test] = await select("SELECT campus FROM tests WHERE id = ?", [sheet.test_id]);
        if (!inCampus(test?.campus, campus)) return unavailable("That sheet is unavailable for this campus.");
        if (sheet.status !== "Draft" || !snapshotOf(sheet)) return bad("Choose a draft with saved rows to approve.");
        await connection.query("UPDATE tabulation_sheets SET status = 'Official', approved_by = ?, approved_at = ?, updated_at = NOW() WHERE id = ?",
          [actor, schoolDateTime(), id]);
        await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [sheet.test_id, "Tabulation sheet approved (official)", actor, `${sheet.sheet_no} froze official rows v${sheet.version}`]);
        message = `${sheet.sheet_no} is now official. Its saved rows are locked.`;
      }
      await connection.commit();
      transactionOpen = false;
      return NextResponse.json({ message, sheetId });
    } finally {
      try {
        if (transactionOpen) await connection.rollback();
        if (sequenceLocked) await select("SELECT RELEASE_LOCK(?)", [lockName]);
        connection.release();
      } catch (error) {
        connection.destroy();
        console.error("Tabulation connection cleanup failed", error);
      }
    }
  } catch (error) {
    console.error("Tabulation POST failed", error);
    return NextResponse.json({ error: "The sheet action could not be completed." }, { status: 500 });
  }
}

async function computeSheet(select: Query, test: Row): Promise<Snapshot> {
  const sections = String(test.section_names || "").split(",").map((section) => section.trim()).filter(Boolean);
  const campus = String(test.campus || "");
  const id = Number(test.id);
  const [roster, marks, { gradeOf, scaleName }] = await Promise.all([
    sections.length ? select(
      `SELECT id, admission_no, full_name, roll_number, section FROM students
       WHERE status = 'Active' AND grade = ? AND section IN (?) AND (? = '' OR campus = ?)
       ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name, id`,
      [String(test.class_name), sections, campus, campus],
    ) : [],
    select("SELECT student_id, obtained, entry_status FROM test_marks WHERE test_id = ?", [id]),
    testGradeLookup(select, id),
  ]);
  const byStudent = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
  const max = Number(test.max_marks);
  const rows: SheetRow[] = roster.map((student) => {
    const studentId = Number(student.id);
    const mark = byStudent.get(studentId);
    const entryStatus = specialMarkStatuses.find((status) => status === mark?.entry_status) ?? null;
    const obtained = entryStatus || mark?.obtained == null ? null : Number(mark.obtained);
    const percentage = obtained !== null && max > 0 ? markPercentage(obtained, max) : null;
    return {
      studentId, admissionNo: String(student.admission_no || ""), fullName: String(student.full_name || ""),
      rollNumber: String(student.roll_number || ""), section: String(student.section || ""), obtained, entryStatus, percentage,
      grade: gradeOf(percentage, studentId), missing: obtained === null && !entryStatus,
      result: entryStatus ?? (obtained === null ? "Not Entered" : obtained >= Number(test.pass_marks) ? "Pass" : "Fail"),
    };
  });
  return {
    rows, total: rows.length, entered: rows.filter((row) => row.obtained !== null).length,
    missing: rows.filter((row) => row.missing).length, passCount: rows.filter((row) => row.result === "Pass").length,
    failCount: rows.filter((row) => row.result === "Fail").length, specialCount: rows.filter((row) => row.entryStatus).length,
    scale: scaleName, generatedAt: schoolDateTime(),
  };
}

const schoolClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

function schoolDateTime() {
  return schoolClock.format(new Date());
}

function sqlDate(value: unknown) {
  if (!value) return "";
  if (!(value instanceof Date)) return String(value);
  const part = (number: number) => String(number).padStart(2, "0");
  return `${value.getFullYear()}-${part(value.getMonth() + 1)}-${part(value.getDate())} ${part(value.getHours())}:${part(value.getMinutes())}:${part(value.getSeconds())}`;
}

function mapTest(row: Row) {
  return {
    id: Number(row.id), testNo: String(row.test_no), name: String(row.name), className: String(row.class_name),
    subjectName: String(row.subject_name), assessmentDate: sqlDate(row.assessment_date).slice(0, 10), status: String(row.status),
  };
}

function mapSheet(row: Row) {
  return {
    id: Number(row.id), sheetNo: String(row.sheet_no || ""), testName: String(row.test_name || ""),
    className: String(row.class_name || ""), subjectName: String(row.subject_name || ""), maxMarks: Number(row.max_marks || 0),
    rowCount: Number(row.row_count || 0), enteredCount: Number(row.entered_count || 0), missingCount: Number(row.missing_count || 0),
    status: String(row.status), version: Number(row.version || 1), approvedBy: String(row.approved_by || ""),
    approvedAt: sqlDate(row.approved_at), hasSnapshot: Boolean(row.has_snapshot ?? row.data_snapshot),
  };
}

function csvCell(value: string | number) {
  if (typeof value === "number") return String(value);
  const safe = /^(?:\s*[=+@-]|[\t\r\n])/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}
