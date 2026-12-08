import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { text } from "@/lib/fee-rules";
import { calculateFinalResults } from "@/lib/final-exam-results";

/**
 * Exam Management > Tabulation Sheet (For Final Result) (PRD).
 *
 *   "Final scheme/class > included exam totals/weights and final grade >
 *    exceptions inspect > principal approval > publish. Approved result
 *    snapshot preserve, future grading setting past sheet na badle."
 *
 * Contract:
 *  - Scheme must be Approved or Published (a Draft scheme is not a stable
 *    basis for a final sheet -> 400, like the combined-result module).
 *  - Final % uses the scheme's own weights and missing-result rule (same
 *    source data as Assign Grades For Final Result). Included exam
 *    totals/weights ride along in the snapshot; exceptions (missing marks,
 *    absent/exempt/withheld, deleted exam) are inspected per row.
 *  - Sheets: Draft (refreshable) -> Official (principal/admin approval,
 *    frozen data_snapshot) -> Published. The frozen snapshot preserves the
 *    approved result: future grading settings can never rewrite a past
 *    sheet. Regeneration creates a new version; no deletes.
 *  - Export = internal CSV (admin only). Audit in
 *    exam_final_tabulation_events.
 */

type Rows = Record<string, unknown>[];

type ExamDetail = { examName: string; weight: number; maxMarks: number; pct: number | null; status: string };
type SheetRow = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  enteredCount: number; examCount: number; finalPercentage: number | null; grade: string;
  result: string; promotionEligible?: boolean | null; exceptions: string[]; detail: ExamDetail[];
};
type Component = { examName: string; weight: number; maxMarks: number; enteredCount: number };
type Snapshot = {
  rows: SheetRow[]; total: number; entered: number; missing: number; passCount: number; failCount: number; specialCount: number;
  scale: string; components: Component[]; rules: { missingResultRule: string; passPolicy: string; roundingPolicy: string; promotionEligibilityPolicy: string };
  generatedAt: string;
};

const TABULABLE_SCHEME_STATUS = ["Approved", "Published"];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const schemeId = Number(url.searchParams.get("schemeId")) || 0;
    const sheetId = Number(url.searchParams.get("sheetId")) || 0;
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const campusSql = campus ? " AND campus = ?" : "";
    const campusParams = campus ? [campus] : [];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ================= sheet detail (frozen snapshot) ================= */
    if (sheetId) {
      const sRows = (await q("SELECT * FROM exam_final_tabulation_sheets WHERE id = ?", [sheetId])) as Rows;
      const s = sRows[0] as Record<string, unknown> | undefined;
      if (!s) return NextResponse.json({ error: "That sheet no longer exists." }, { status: 404 });
      if (campus && String(s.campus || "") !== campus) {
        return NextResponse.json({ error: "This sheet is unavailable in the selected campus." }, { status: 404 });
      }
      if (!isAdmin && Number(s.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This sheet belongs to another teacher." }, { status: 403 });
      }
      return NextResponse.json({
        sheet: mapSheet(s, user.id, isAdmin),
        snapshot: s.data_snapshot ? JSON.parse(String(s.data_snapshot)) as Snapshot : null,
        canExport: isAdmin,
        userRole: user.role,
      });
    }

    /* ================= live preview per scheme ================= */
    if (schemeId) {
      const scRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
      const sc = scRows[0] as Record<string, unknown> | undefined;
      if (!sc) return NextResponse.json({ error: "That scheme no longer exists." }, { status: 404 });
      if (campus && String(sc.campus || "") !== campus) {
        return NextResponse.json({ error: "This scheme is unavailable in the selected campus." }, { status: 404 });
      }
      if (!TABULABLE_SCHEME_STATUS.includes(String(sc.status))) {
        return NextResponse.json({ error: `Scheme is ${String(sc.status)} — only Approved or Published schemes can be tabulated.` }, { status: 400 });
      }
      if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This scheme belongs to another teacher." }, { status: 403 });
      }
      const preview = await computeSheet(q, sc);
      const rulesRows = (await q("SELECT * FROM exam_final_scheme_rules WHERE scheme_id = ?", [schemeId])) as Rows;
      const rules = rulesRows[0] as Record<string, unknown> | undefined;
      const sheets = (await q(
        `SELECT * FROM exam_final_tabulation_sheets WHERE scheme_id = ?${mineSql} ORDER BY version DESC, id DESC`,
        [schemeId, ...mineParams],
      )) as Rows;
      const events = (await q(
        "SELECT event, actor, note, created_at FROM exam_final_tabulation_events WHERE scheme_id = ? ORDER BY id DESC LIMIT 50",
        [schemeId],
      )) as Rows;
      return NextResponse.json({
        scheme: mapScheme(sc),
        rules: rules
          ? { missingResultRule: String(rules.missing_result_rule), passPolicy: String(rules.pass_policy), roundingPolicy: String(rules.rounding_policy), promotionEligibilityPolicy: String(rules.promotion_eligibility_policy) }
          : null,
        preview: preview.snapshot,
        scaleName: preview.scaleName,
        sheets: sheets.map((x) => mapSheet(x, user.id, isAdmin)),
        events: events.map((e) => ({ event: String(e.event), actor: String(e.actor), note: String(e.note || ""), createdAt: fmtDateTime(e.created_at) })),
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    const schemes = (await q(
      `SELECT * FROM exam_final_schemes WHERE status IN ('Approved','Published')${mineSql}${campusSql} ORDER BY updated_at DESC, id DESC LIMIT 200`,
      [...mineParams, ...campusParams],
    )) as Rows;
    const sheets = (await q(
      `SELECT * FROM exam_final_tabulation_sheets WHERE 1=1${mineSql}${campusSql} ORDER BY version DESC, id DESC LIMIT 100`,
      [...mineParams, ...campusParams],
    )) as Rows;
    const mappedSheets = sheets.map((x) => mapSheet(x, user.id, isAdmin));
    return NextResponse.json({
      schemes: schemes.map(mapScheme),
      sheets: mappedSheets,
      summary: {
        drafts: mappedSheets.filter((x) => x.status === "Draft").length,
        official: mappedSheets.filter((x) => x.status === "Official").length,
        published: mappedSheets.filter((x) => x.status === "Published").length,
        total: mappedSheets.length,
        schemes: schemes.length,
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("exam-final-tabulation GET failed", err);
    return NextResponse.json({ error: "Schemes could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    const outsideCampus = (row: Record<string, unknown> | undefined) => Boolean(campus && row && String(row.campus || "") !== campus);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const logEvent = (schemeId: number, event: string, note: string) =>
      q("INSERT INTO exam_final_tabulation_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)", [schemeId, event, actor, note]);

    /* ============ generate-draft (per scheme) ============ */
    if (kind === "generate-draft") {
      const schemeId = Number(body.schemeId) || 0;
      const scRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
      const sc = scRows[0] as Record<string, unknown> | undefined;
      if (!sc) return bad("That scheme no longer exists.");
      if (outsideCampus(sc)) return NextResponse.json({ error: "This scheme is unavailable in the selected campus." }, { status: 404 });
      if (!TABULABLE_SCHEME_STATUS.includes(String(sc.status))) {
        return bad(`Scheme is ${String(sc.status)} — approve/publish it first.`);
      }
      if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "Only the scheme owner or an administrator may generate its sheet." }, { status: 403 });
      }

      const preview = await computeSheet(q, sc);
      const existing = (await q("SELECT * FROM exam_final_tabulation_sheets WHERE scheme_id = ? ORDER BY version DESC, id DESC LIMIT 1", [schemeId])) as Rows;
      const last = existing[0] as Record<string, unknown> | undefined;

      /* Draft exists -> refresh in place; otherwise new version */
      if (last && String(last.status) === "Draft") {
        await q(
          `UPDATE exam_final_tabulation_sheets SET row_count = ?, entered_count = ?, missing_count = ?, data_snapshot = ?, updated_at = NOW() WHERE id = ?`,
          [preview.snapshot.total, preview.snapshot.entered, preview.snapshot.missing, JSON.stringify(preview.snapshot), Number(last.id)],
        );
        await logEvent(schemeId, "Final tabulation draft refreshed", `${String(last.sheet_no)} · ${preview.snapshot.entered} entered, ${preview.snapshot.missing} missing`);
        return NextResponse.json({ message: "Draft sheet refreshed with the latest exam marks.", sheetId: Number(last.id) });
      }

      const seqRows = (await q("SELECT sheet_no FROM exam_final_tabulation_sheets WHERE sheet_no LIKE ? ORDER BY id DESC LIMIT 1", [`EFB-${new Date().getFullYear()}-%`])) as Rows;
      const lastNo = String((seqRows as Rows[number][])[0]?.sheet_no ?? "").match(/(\d+)$/)?.[1];
      const sheetNo = `EFB-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
      const ins = (await q(
        `INSERT INTO exam_final_tabulation_sheets
           (sheet_no, scheme_id, scheme_no, scheme_name, class_name, term, campus, scheme_version,
            row_count, entered_count, missing_count, status, version, parent_sheet_id, data_snapshot, created_by, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?)`,
        [sheetNo, schemeId, String(sc.scheme_no), String(sc.name), String(sc.class_name), String(sc.term), String(sc.campus), Number(sc.version),
         preview.snapshot.total, preview.snapshot.entered, preview.snapshot.missing, last ? Number(last.version) + 1 : 1, last ? Number(last.id) : null, JSON.stringify(preview.snapshot), actor, user.id],
      )) as unknown as { insertId: number };
      await logEvent(schemeId, "Final tabulation draft generated", `${sheetNo} · ${preview.snapshot.entered} entered, ${preview.snapshot.missing} missing`);
      return NextResponse.json({ message: `${sheetNo} generated as DRAFT (not official until principal approval).`, sheetId: Number(ins.insertId), sheetNo });
    }

    /* ============ approve-sheet (Draft -> Official, frozen; principal/admin) ============ */
    if (kind === "approve-sheet") {
      if (!isAdmin) return NextResponse.json({ error: "Only the principal (administrator) can approve a final tabulation sheet." }, { status: 403 });
      const sheetId = Number(body.sheetId) || 0;
      const sRows = (await q("SELECT * FROM exam_final_tabulation_sheets WHERE id = ?", [sheetId])) as Rows;
      const s = sRows[0] as Record<string, unknown> | undefined;
      if (!s) return bad("That sheet no longer exists.");
      if (outsideCampus(s)) return NextResponse.json({ error: "This sheet is unavailable in the selected campus." }, { status: 404 });
      if (String(s.status) !== "Draft") return bad(`Only Draft sheets can be approved (current: ${String(s.status)}).`);
      await q("UPDATE exam_final_tabulation_sheets SET status = 'Official', approved_by = ?, approved_by_id = ?, approved_at = NOW(), updated_at = NOW() WHERE id = ?", [actor, user.id, sheetId]);
      await logEvent(Number(s.scheme_id), "Final tabulation sheet approved (official)", `${String(s.sheet_no)} froze approved rows v${Number(s.version)}`);
      return NextResponse.json({ message: `${String(s.sheet_no)} is now OFFICIAL (approved snapshot preserved).` });
    }

    /* ============ publish-sheet (Official -> Published) ============ */
    if (kind === "publish-sheet") {
      if (!isAdmin) return NextResponse.json({ error: "Only the principal (administrator) can publish a final tabulation sheet." }, { status: 403 });
      const sheetId = Number(body.sheetId) || 0;
      const sRows = (await q("SELECT * FROM exam_final_tabulation_sheets WHERE id = ?", [sheetId])) as Rows;
      const s = sRows[0] as Record<string, unknown> | undefined;
      if (!s) return bad("That sheet no longer exists.");
      if (outsideCampus(s)) return NextResponse.json({ error: "This sheet is unavailable in the selected campus." }, { status: 404 });
      if (String(s.status) !== "Official") return bad(`Only Official sheets can be published (current: ${String(s.status)}).`);
      await q("UPDATE exam_final_tabulation_sheets SET status = 'Published', published_at = NOW(), updated_at = NOW() WHERE id = ?", [sheetId]);
      await logEvent(Number(s.scheme_id), "Final tabulation sheet published", `${String(s.sheet_no)} published with frozen rows v${Number(s.version)}`);
      return NextResponse.json({ message: `${String(s.sheet_no)} is now PUBLISHED.` });
    }

    /* ============ export (internal CSV, admin only) ============ */
    if (kind === "export") {
      if (!isAdmin) return NextResponse.json({ error: "Export is limited to administrators (internal report)." }, { status: 403 });
      const sheetId = Number(body.sheetId) || 0;
      const sRows = (await q("SELECT * FROM exam_final_tabulation_sheets WHERE id = ?", [sheetId])) as Rows;
      const s = sRows[0] as Record<string, unknown> | undefined;
      if (!s) return bad("That sheet no longer exists.");
      if (outsideCampus(s)) return NextResponse.json({ error: "This sheet is unavailable in the selected campus." }, { status: 404 });
      const snapshot = s.data_snapshot ? JSON.parse(String(s.data_snapshot)) as Snapshot : null;
      if (!snapshot) return bad("No snapshot on this sheet yet.");

      const cell = (value: unknown) => {
        const raw = String(value ?? "");
        return /[",\r\n]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
      };
      const header = "Sheet,Scheme,Class,Term,AdmissionNo,Name,Section,ExamsEntered,FinalPercent,Grade,Result,Exceptions,PromotionEligible";
      const csv = [
        header,
        ...snapshot.rows.map((r) => [
          String(s.sheet_no), String(s.scheme_no), String(s.class_name), String(s.term),
          r.admissionNo, r.fullName, r.section, `${r.enteredCount}/${r.examCount}`,
          r.finalPercentage === null ? "" : r.finalPercentage, r.grade, r.result,
          r.exceptions.join("; "), r.promotionEligible == null ? "" : r.promotionEligible ? "Yes" : "No",
        ].map(cell).join(",")),
      ].join("\r\n");
      return NextResponse.json({ filename: `${String(s.sheet_no)}.csv`, csv });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("exam-final-tabulation POST failed", err);
    return NextResponse.json({ error: "The sheet could not be generated." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/* final computation for one scheme (parity with Assign Grades For Final Result source data) */
async function computeSheet(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, sc: Record<string, unknown>) {
  const result = await calculateFinalResults(q, sc);
  const rows = result.rows.map(({
    studentId, admissionNo, fullName, rollNumber, section, enteredCount, examCount, finalPercentage, grade, result, promotionEligible, exceptions, detail,
  }) => ({ studentId, admissionNo, fullName, rollNumber, section, enteredCount, examCount, finalPercentage, grade, result, promotionEligible, exceptions, detail }));
  return {
    snapshot: {
      rows,
      total: rows.length,
      entered: rows.filter((row) => row.finalPercentage !== null).length,
      missing: rows.filter((row) => row.detail.some((component) => ["Not entered", "Source unavailable"].includes(component.status))).length,
      passCount: rows.filter((row) => row.result === "Pass").length,
      failCount: rows.filter((row) => row.result === "Fail").length,
      specialCount: rows.filter((row) => row.result === "Withheld" || row.result === "Excluded").length,
      scale: result.scaleName,
      components: result.components,
      rules: result.rules,
      generatedAt: nowLocal(),
    } satisfies Snapshot,
    scaleName: result.scaleName,
  };
}

function nowLocal() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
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
    status: String(s.status || ""),
    version: Number(s.version) || 1,
  };
}

function mapSheet(s: Record<string, unknown>, viewerId: number, isAdmin: boolean) {
  /* a teacher's snapshot stays internal; the principal sees every sheet in campus */
  const visible = isAdmin || !s.created_by_id || Number(s.created_by_id) === viewerId;
  return {
    id: Number(s.id),
    sheetNo: String(s.sheet_no || ""),
    schemeId: s.scheme_id ? Number(s.scheme_id) : null,
    schemeNo: String(s.scheme_no || ""),
    schemeName: String(s.scheme_name || ""),
    className: String(s.class_name || ""),
    term: String(s.term || ""),
    campus: String(s.campus || ""),
    schemeVersion: Number(s.scheme_version) || 1,
    rowCount: Number(s.row_count) || 0,
    enteredCount: Number(s.entered_count) || 0,
    missingCount: Number(s.missing_count) || 0,
    status: String(s.status || ""),
    version: Number(s.version) || 1,
    parentSheetId: s.parent_sheet_id ? Number(s.parent_sheet_id) : null,
    approvedBy: String(s.approved_by || ""),
    approvedAt: s.approved_at ? fmtDateTime(s.approved_at) : "",
    publishedAt: s.published_at ? fmtDateTime(s.published_at) : "",
    createdBy: String(s.created_by || ""),
    hasSnapshot: visible && Boolean(s.data_snapshot),
  };
}
