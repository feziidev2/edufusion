import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const versions = await q("SELECT * FROM exam_settings_versions ORDER BY created_at DESC, id DESC");
    return NextResponse.json({ options: { gradingDefaults: ["percentage", "grade", "marks"], tieRules: ["equal-rank", "roll-number", "alphabetical"], resultReleaseApprovals: ["principal", "admin", "coordinator"], marksheetTemplates: ["standard", "detailed", "compact"] }, versions: (versions as Rows[number][]).map(mapVersion), userRole: user.role });
  } catch (err) {
    console.error("exam settings GET failed", err);
    return NextResponse.json({ error: "The exam settings could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "save") {
      const gradingDefault = text(body.gradingDefault, 40) || "percentage";
      /* finite-check so a legitimate 0 is never swallowed by a || default */
      const maxRaw = Number(body.maxMarksDefault);
      const passRaw = Number(body.passMarksDefault);
      const recheckRaw = Number(body.recheckWindowDays);
      const maxMarksDefault = Number.isFinite(maxRaw) ? Math.min(10000, Math.max(1, Math.floor(maxRaw))) : 100;
      const passMarksDefault = Number.isFinite(passRaw) ? Math.min(10000, Math.max(0, Math.floor(passRaw))) : 40;
      const recheckWindowDays = Number.isFinite(recheckRaw) ? Math.min(365, Math.max(0, Math.floor(recheckRaw))) : 7;
      if (passMarksDefault > maxMarksDefault) return bad("Pass marks default cannot exceed max marks default.");
      const weightRounding = text(body.weightRounding, 40) || "2 decimals";
      const absentHandling = text(body.absentHandling, 40) || "exclude";
      const exemptHandling = text(body.exemptHandling, 40) || "exclude";
      const tieRule = text(body.tieRule, 40) || "equal-rank";
      const resultReleaseApproval = text(body.resultReleaseApproval, 40) || "principal";
      const marksheetTemplate = text(body.marksheetTemplate, 60) || "standard";
      const sampleResult = JSON.stringify(body.sampleResult || {});
      const [last] = (await q("SELECT version_no FROM exam_settings_versions ORDER BY id DESC LIMIT 1", [])) as Rows[number][];
      const lastNo = (last as Rows[number])?.version_no || "EX-2026-0000";
      const num = parseInt(String(lastNo).split("-").pop() || "0", 10) + 1;
      const versionNo = `EX-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;
      const [result] = await db.execute(
        `INSERT INTO exam_settings_versions (version_no, grading_default, max_marks_default, pass_marks_default, weight_rounding, absent_handling, exempt_handling, tie_rule, result_release_approval, recheck_window_days, marksheet_template, sample_result, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, gradingDefault, maxMarksDefault, passMarksDefault, weightRounding, absentHandling, exemptHandling, tieRule, resultReleaseApproval, recheckWindowDays, marksheetTemplate, sampleResult, actor],
      );
      await audit(actor, "exam version saved", versionNo);
      return NextResponse.json({ message: `Exam settings version ${versionNo} saved as DRAFT.`, id: Number((result as { insertId: number }).insertId), versionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no FROM exam_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE exam_settings_versions SET is_active = 0");
        await connection.query("UPDATE exam_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        await audit(actor, "exam version activated", String(v.version_no));
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "preview") {
      /* finite-checks: obtained 0 and pass 0 are legitimate inputs (blank marks ≠ zero, zero is a real score) */
      const maxMarks = Math.max(1, Number.isFinite(Number(body.maxMarks)) ? Math.floor(Number(body.maxMarks)) : 100);
      const passMarks = Math.max(0, Number.isFinite(Number(body.passMarks)) ? Math.floor(Number(body.passMarks)) : 40);
      const obtained = Math.max(0, Math.min(maxMarks, Number.isFinite(Number(body.obtained)) ? Math.floor(Number(body.obtained)) : 72));
      if (passMarks > maxMarks) return bad("Pass marks cannot exceed max marks.");
      const pct = Math.round((obtained / maxMarks) * 1000) / 10;
      const tieRule = text(body.tieRule, 40) || "equal-rank";
      return NextResponse.json({ preview: { maxMarks, passMarks, obtained, percentage: pct, passed: obtained >= passMarks, tieRule, note: "Already published results keep their original version (no recompute)." } });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("exam settings POST failed", err);
    return NextResponse.json({ error: "The exam settings action could not be completed." }, { status: 500 });
  }
}

function mapVersion(v: Rows[number]) {
  let sampleResult: unknown = null;
  try { sampleResult = v.sample_result ? JSON.parse(String(v.sample_result)) : null; } catch { /* */ }
  return {
    id: Number(v.id),
    versionNo: String(v.version_no),
    gradingDefault: String(v.grading_default || ""),
    maxMarksDefault: Number(v.max_marks_default) || 100,
    passMarksDefault: Number(v.pass_marks_default) || 40,
    weightRounding: String(v.weight_rounding || ""),
    absentHandling: String(v.absent_handling || ""),
    exemptHandling: String(v.exempt_handling || ""),
    tieRule: String(v.tie_rule || ""),
    resultReleaseApproval: String(v.result_release_approval || ""),
    recheckWindowDays: Number(v.recheck_window_days) || 0,
    marksheetTemplate: String(v.marksheet_template || ""),
    sampleResult,
    isActive: Number(v.is_active) === 1,
    activatedBy: v.activated_by ? String(v.activated_by) : "",
    activatedAt: v.activated_at ? String(v.activated_at).slice(0, 19) : "",
    createdBy: String(v.created_by || ""),
    createdAt: String(v.created_at || ""),
  };
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
