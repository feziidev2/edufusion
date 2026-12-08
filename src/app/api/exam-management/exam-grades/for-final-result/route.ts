import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { examError, examRows, examScopeError, type ExamRow } from "@/lib/exam-workflow";
import { text } from "@/lib/fee-rules";
import { calculateFinalResults, findFinalSources, matchesFinalScope, parseFinalRules, readyToPublish } from "@/lib/final-exam-results";
import { defaultFinalRules, finalRules, sourceKey, weightUnits, type AssessmentType, type FinalCatalog, type FinalRules } from "@/lib/final-exam-scheme";
import type { SessionUser } from "@/lib/session";
import { bandCoverage } from "@/lib/test-grading";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as ExamRow[]);
const validId = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
type Selection = { sourceType: AssessmentType; sourceId: number; weight: number };
type Result<T> = { value: T } | { error: string };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);

  const { searchParams } = new URL(request.url);
  const schemeId = Number(searchParams.get("schemeId"));
  const campus = campusFromCookie(request);
  if (searchParams.has("schemeId") && !validId(schemeId)) return examError("Choose a valid final-result scheme.");

  try {
    if (schemeId) {
      const [scheme] = await query("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId]);
      const error = examScopeError(scheme, user, campus);
      if (error) return error;
      const [items, results] = await Promise.all([
        query("SELECT * FROM exam_final_scheme_items WHERE scheme_id = ? ORDER BY sort_order, id", [schemeId]),
        calculateFinalResults(query, scheme),
      ]);
      return NextResponse.json({
        scheme: mapScheme(scheme), items: items.map(mapItem), rules: results.rules, userRole: user.role,
        preview: {
          rows: results.rows.map(({ studentId, admissionNo, fullName, section, rollNumber, enteredCount, countedCount, examCount, finalPercentage, grade, result, promotionEligible, exceptions, detail }) =>
            ({ studentId, admissionNo, fullName, section, rollNumber, enteredCount, countedCount, examCount, finalPercentage, grade, result, promotionEligible, exceptions, detail })),
          scale: results.scaleName, total: results.rows.length,
          entered: results.rows.filter((row) => row.finalPercentage !== null).length,
          passCount: results.rows.filter((row) => row.result === "Pass").length,
          failCount: results.rows.filter((row) => row.result === "Fail").length,
          promotionCount: results.rows.filter((row) => row.promotionEligible).length,
        },
      });
    }

    const scope = (campus ? " AND campus = ?" : "") + (user.role === "admin" ? "" : " AND created_by_id = ?");
    const params = [...(campus ? [campus] : []), ...(user.role === "admin" ? [] : [user.id])];
    const [schemes, catalog] = await Promise.all([
      query("SELECT * FROM exam_final_schemes WHERE 1=1" + scope + " ORDER BY updated_at DESC, id DESC", params),
      getCatalog(scope, params, campus),
    ]);
    return NextResponse.json({ schemes: schemes.map(mapScheme), catalog, userRole: user.role });
  } catch (error) {
    console.error("Final-result schemes GET failed", error);
    return examError("Final-result schemes could not be loaded.", 500);
  }
}

async function getCatalog(scope: string, params: unknown[], campus: string): Promise<FinalCatalog> {
  const [years, classes, campuses, exams, tests, scales, [settings]] = await Promise.all([
    query("SELECT id, name, status FROM academic_years ORDER BY (status = 'Active') DESC, id DESC"),
    query("SELECT id, name FROM classes WHERE status = 'Active' ORDER BY name, id"),
    query("SELECT name FROM campuses WHERE status = 'Active'" + (campus ? " AND name = ?" : "") + " ORDER BY sort_order, name", campus ? [campus] : []),
    query("SELECT *, exam_no AS reference FROM exams WHERE is_archived = 0 AND max_marks > 0" + scope + " ORDER BY assessment_date DESC, id DESC", params),
    query("SELECT *, test_no AS reference FROM tests WHERE is_archived = 0 AND max_marks > 0" + scope + " ORDER BY assessment_date DESC, id DESC", params),
    query("SELECT id, name, version FROM grading_scales WHERE is_active = 1 ORDER BY name, version"),
    query("SELECT term_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
  ]);
  const mapSource = (row: ExamRow, type: AssessmentType) => ({
    type, id: Number(row.id), reference: String(row.reference || ""), name: String(row.name || ""),
    status: String(row.status || ""), term: String(row.term || ""), subjectName: String(row.subject_name || ""),
    academicYearId: Number(row.academic_year_id), classId: Number(row.class_id), campus: String(row.campus || ""),
  });
  return {
    years: years.map((row) => ({ id: Number(row.id), name: String(row.name), status: String(row.status) })),
    classes: classes.map((row) => ({ id: Number(row.id), name: String(row.name) })),
    campuses: campuses.map((row) => String(row.name)),
    sources: [...exams.map((row) => mapSource(row, "Exam")), ...tests.map((row) => mapSource(row, "Test"))],
    scales: scales.map((row) => ({ id: Number(row.id), name: String(row.name), version: String(row.version) })),
    defaultTerm: String(settings?.term_name || ""),
  };
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return examError("Enter valid final-result details.");
  const action = text(body.kind, 20);
  const campus = campusFromCookie(request);
  const id = body.schemeId == null ? 0 : Number(body.schemeId);
  if (!Number.isSafeInteger(id) || id < 0) return examError("Choose a valid final-result scheme.");

  try {
    if (action === "save-scheme") return await saveScheme(body, id, user, campus);
    if (action !== "approve" && action !== "publish") return examError("Unknown final-result action.");
    if (!id) return examError("Choose a final-result scheme.");
    if (user.role !== "admin") return examError("Only an administrator can approve or publish a final-result scheme.", 403);
    return await updateStatus(action, id, user, campus);
  } catch (error) {
    console.error("Final-result schemes POST failed", error);
    return examError("The final-result action could not be completed.", 500);
  }
}

function validateItems(raw: unknown): Result<Selection[]> {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30) return { error: "Add between one and 30 assessment components." };
  const seen = new Set<string>();
  const items: Selection[] = [];
  let total = 0;
  for (const item of raw) {
    const type = item?.sourceType;
    const id = Number(item?.sourceId);
    const weight = weightUnits(item?.weight);
    if (type !== "Exam" && type !== "Test") return { error: "Choose an exam or test. Coursework has no connected marks source." };
    if (!validId(id)) return { error: "Choose a saved assessment for each component." };
    const key = sourceKey(type, id);
    if (seen.has(key)) return { error: "Each assessment can appear only once in a scheme." };
    if (weight === null || weight <= 0) return { error: "Use positive weights up to 100%, with up to two decimal places." };
    seen.add(key);
    items.push({ sourceType: type, sourceId: id, weight: weight / 100 });
    total += weight;
  }
  if (total !== 10000) return { error: `Weights must total 100% (currently ${(total / 100).toFixed(2)}%).` };
  return { value: items };
}

function validateRules(value: unknown): Result<FinalRules> {
  const raw = (value || {}) as Record<string, unknown>;
  const rules: FinalRules = { ...defaultFinalRules };
  for (const key of Object.keys(finalRules) as (keyof typeof finalRules)[]) {
    if (raw[key] === undefined) continue;
    const option = finalRules[key].find((item) => item === raw[key]);
    if (!option) return { error: "Choose a supported missing-result, pass, rounding, and promotion policy." };
    rules[key] = option;
  }
  if (raw.combinedScaleId != null && raw.combinedScaleId !== "" && raw.combinedScaleId !== 0) {
    if (!validId(raw.combinedScaleId)) return { error: "Choose a valid grading scale." };
    rules.combinedScaleId = Number(raw.combinedScaleId);
  }
  if (rules.passPolicy === "Combined scale bands" && !rules.combinedScaleId) return { error: "Choose a grading scale for the combined-scale pass policy." };
  return { value: rules };
}

async function validateSources(
  select: Query, items: Selection[], scheme: ExamRow, user: SessionUser, publishing: boolean,
): Promise<{ sources: Map<string, ExamRow> } | { error: string }> {
  const sources = await findFinalSources(select, items.map((item) => ({ source_type: item.sourceType, source_id: item.sourceId })), publishing);
  for (const item of items) {
    const source = sources.get(sourceKey(item.sourceType, item.sourceId));
    if (!source || Number(source.is_archived) === 1 || !matchesFinalScope(source, scheme) ||
        Number(source.max_marks) <= 0 || (user.role !== "admin" && Number(source.created_by_id) !== user.id)) {
      return { error: "Every component must be an available assessment for the selected session, class, and campus." };
    }
    if (publishing && !readyToPublish(source.status)) return { error: `Publish or lock “${source.name}” before publishing this final-result scheme.` };
  }
  return { sources };
}

async function validateScale(select: Query, id: number | null, lock = false) {
  if (!id) return "";
  const [scale] = await select("SELECT id FROM grading_scales WHERE id = ? AND is_active = 1" + (lock ? " FOR UPDATE" : ""), [id]);
  if (!scale) return "Choose an active grading scale.";
  if (!lock) return "";
  const bands = await select("SELECT grade, min_pct, max_pct FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct, id", [id]);
  return bandCoverage(bands.map((row) => ({ grade: String(row.grade), minPct: Number(row.min_pct), maxPct: Number(row.max_pct) })), true) || "";
}

async function saveScheme(body: Record<string, unknown>, id: number, user: SessionUser, scope: string) {
  const name = text(body.name, 150).trim();
  const term = text(body.term, 40).trim();
  const campus = text(body.campus, 100).trim();
  const academicYearId = Number(body.academicYearId);
  const classId = Number(body.classId);
  if (!name || !term) return examError("Enter a scheme name and term.");
  if (!campus || (scope && scope !== campus)) return examError("Choose a campus within the current campus selection.");
  if (!validId(academicYearId) || !validId(classId)) return examError("Choose an academic session and class.");
  const items = validateItems(body.items);
  if ("error" in items) return examError(items.error);
  const parsed = validateRules(body.rules);
  if ("error" in parsed) return examError(parsed.error);
  const rules = parsed.value;
  const actor = user.name || user.email || "office";
  const connection = await db.getConnection();
  const select: Query = (sql, params) => examRows(connection, sql, params);
  const lock = "final-scheme-sequence:" + String(process.env.DB_NAME || "").slice(0, 42);
  let acquired = false;

  try {
    if (!id) {
      const [row] = await select("SELECT GET_LOCK(?, 5) AS acquired", [lock]);
      acquired = Number(row.acquired) === 1;
      if (!acquired) return examError("Another scheme is being created. Try again shortly.", 409);
    }
    await connection.beginTransaction();
    if (id) {
      const [existing] = await select("SELECT * FROM exam_final_schemes WHERE id = ? FOR UPDATE", [id]);
      const issue = examScopeError(existing, user, scope);
      if (issue) return issue;
      if (existing.status !== "Draft") return examError("Only draft schemes can be edited.", 409);
    }

    const [[year], [schoolClass], [schoolCampus]] = await Promise.all([
      select("SELECT name FROM academic_years WHERE id = ?", [academicYearId]),
      select("SELECT name FROM classes WHERE id = ? AND status = 'Active'", [classId]),
      select("SELECT name FROM campuses WHERE name = ? AND status = 'Active'", [campus]),
    ]);
    if (!year || !schoolClass || !schoolCampus) return examError("One or more catalog choices are unavailable. Refresh and try again.", 409);

    const sources = await validateSources(select, items.value, { academic_year_id: academicYearId, class_id: classId, campus: schoolCampus.name }, user, false);
    if ("error" in sources) return examError(sources.error);
    const scaleError = await validateScale(select, rules.combinedScaleId);
    if (scaleError) return examError(scaleError);

    const fields = [name, academicYearId, year.name, term, classId, schoolClass.name, schoolCampus.name];
    let schemeId = id;
    if (id) {
      await connection.query(`UPDATE exam_final_schemes SET name=?, academic_year_id=?, academic_year_name=?, term=?,
        class_id=?, class_name=?, campus=?, updated_at=NOW() WHERE id=?`, [...fields, id]);
      await connection.query("DELETE FROM exam_final_scheme_items WHERE scheme_id = ?", [id]);
      await connection.query("DELETE FROM exam_final_scheme_rules WHERE scheme_id = ?", [id]);
    } else {
      const year = new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Asia/Karachi" }).format(new Date());
      const prefix = `EFR-${year}-`;
      const [previous] = await select("SELECT exam_final_schemes.scheme_no FROM exam_final_schemes WHERE scheme_no LIKE ? ORDER BY id DESC LIMIT 1", [prefix + "%"]);
      const sequence = Number(String(previous?.scheme_no || "").match(/(\d+)$/)?.[1] || 0) + 1;
      const schemeNo = prefix + String(sequence).padStart(6, "0");
      const [insert] = await connection.query(`INSERT INTO exam_final_schemes
        (scheme_no,name,academic_year_id,academic_year_name,term,class_id,class_name,campus,version,created_by,created_by_id)
        VALUES (?,?,?,?,?,?,?,?,1,?,?)`, [schemeNo, ...fields, actor, user.id]);
      schemeId = (insert as { insertId: number }).insertId;
    }
    const rows = items.value.map((item, index) => {
      const source = sources.sources.get(sourceKey(item.sourceType, item.sourceId));
      return [schemeId, item.sourceType, item.sourceId, String(source?.name || ""), item.weight, index];
    });
    await connection.query("INSERT INTO exam_final_scheme_items (scheme_id,source_type,source_id,source_name,weight,sort_order) VALUES ?", [rows]);
    await connection.query(`INSERT INTO exam_final_scheme_rules (scheme_id,missing_result_rule,pass_policy,rounding_policy,combined_scale_id,promotion_eligibility_policy)
      VALUES (?,?,?,?,?,?)`, [schemeId, rules.missingResultRule, rules.passPolicy, rules.roundingPolicy, rules.combinedScaleId, rules.promotionEligibilityPolicy]);
    await connection.commit();
    return NextResponse.json({ message: "Final-result draft saved.", schemeId });
  } finally {
    try {
      await connection.rollback();
      if (acquired) await connection.query("SELECT RELEASE_LOCK(?)", [lock]);
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

async function updateStatus(action: "approve" | "publish", id: number, user: SessionUser, campus: string) {
  const connection = await db.getConnection();
  const select: Query = (sql, params) => examRows(connection, sql, params);
  try {
    await connection.beginTransaction();
    const [scheme] = await select("SELECT * FROM exam_final_schemes WHERE id = ? FOR UPDATE", [id]);
    const scope = examScopeError(scheme, user, campus);
    if (scope) return scope;
    const publishing = action === "publish";
    const required = publishing ? "Approved" : "Draft";
    if (scheme.status !== required) return examError(`Only ${required.toLowerCase()} schemes can be ${publishing ? "published" : "approved"}.`, 409);
    const [raw, [rule]] = await Promise.all([
      select("SELECT * FROM exam_final_scheme_items WHERE scheme_id = ? ORDER BY sort_order, id", [id]),
      select("SELECT * FROM exam_final_scheme_rules WHERE scheme_id = ?", [id]),
    ]);
    const items = validateItems(raw.map(mapItem));
    if ("error" in items) return examError(items.error);
    const rules = validateRules(parseFinalRules(rule));
    if ("error" in rules) return examError(rules.error);
    const sources = await validateSources(select, items.value, scheme, user, publishing);
    if ("error" in sources) return examError(sources.error, 409);
    const scaleError = await validateScale(select, rules.value.combinedScaleId, true);
    if (scaleError) return examError(scaleError, 409);

    if (publishing) await connection.query("UPDATE exam_final_schemes SET status = 'Published', published_at = NOW(), updated_at = NOW() WHERE id = ?", [id]);
    else await connection.query("UPDATE exam_final_schemes SET status = 'Approved', approved_by = ?, approved_at = NOW(), updated_at = NOW() WHERE id = ?", [user.name || user.email || "office", id]);

    await connection.commit();
    return NextResponse.json({ message: `Final-result scheme ${publishing ? "published" : "approved"}.` });
  } finally {
    try {
      await connection.rollback();
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

function mapScheme(row: ExamRow) {
  return {
    id: Number(row.id), schemeNo: String(row.scheme_no || ""), name: String(row.name || ""),
    academicYearId: Number(row.academic_year_id) || null, academicYearName: String(row.academic_year_name || ""),
    term: String(row.term || ""), classId: Number(row.class_id) || null, className: String(row.class_name || ""),
    campus: String(row.campus || ""), status: String(row.status || ""), version: Number(row.version) || 1, approvedBy: String(row.approved_by || ""),
  };
}

function mapItem(row: ExamRow) {
  return {
    id: Number(row.id), sourceType: String(row.source_type || ""), sourceId: Number(row.source_id) || null,
    sourceName: String(row.source_name || ""), weight: Number(row.weight) || 0,
  };
}
