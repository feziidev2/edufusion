import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { calculateCombined, combinedOptions, combinedRules, combinedStatuses } from "@/lib/combined-test-result";

/**
 * Test Management > Assign Grades (For Combined Result) (PRD).
 *
 *   "Class/term select > included tests and weights choose >
 *    missing/absent/exempt rules choose > combined scale apply >
 *    preview sample results > approve version. Published combined
 *    scheme edit se pehle new version aur reapproval required."
 *
 * Contract:
 *  - One scheme per (class, term, version). Weights must total 100%.
 *  - Missing/absent/exempt/withheld rules are explicit per scheme.
 *  - Combined scale applies the final grade band on the weighted
 *    percentage: weighted % = sum(included test % * weight).
 *  - Preview computes combined % + grade for sample marks (no persist).
 *  - Published scheme cannot be edited in place: "new-version" copies
 *    it into a fresh Draft (version+1) that needs reapproval.
 */

type Rows = Record<string, unknown>[];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    const schemeId = Number(url.searchParams.get("schemeId")) || 0;
    const classId = Number(url.searchParams.get("classId")) || 0;
    const term = text(url.searchParams.get("term") || "", 40);
    const archived = url.searchParams.get("archived") === "1";

    /* ---- detail ---- */
    if (schemeId) {
      const sRows = (await q("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId])) as Rows;
      const s = sRows[0];
      if (!s) return NextResponse.json({ error: "That scheme no longer exists." }, { status: 404 });
      const schemeTests = (await q(
        `SELECT st.*, t.max_marks, t.is_archived FROM combined_result_scheme_tests st
           LEFT JOIN tests t ON t.id = st.test_id WHERE st.scheme_id = ? ORDER BY st.sort_order, st.id`,
        [schemeId],
      )) as Rows;
      const rulesRows = (await q("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [schemeId])) as Rows;
      const rules = rulesRows[0] ?? null;
      return NextResponse.json({
        scheme: {
          id: Number(s.id),
          schemeNo: String(s.scheme_no),
          name: String(s.name),
          academicYearId: s.academic_year_id ? Number(s.academic_year_id) : null,
          academicYearName: String(s.academic_year_name || ""),
          term: String(s.term || ""),
          classId: s.class_id ? Number(s.class_id) : null,
          className: String(s.class_name || ""),
          campus: String(s.campus || ""),
          status: String(s.status),
          version: Number(s.version) || 1,
          parentSchemeId: s.parent_scheme_id ? Number(s.parent_scheme_id) : null,
          createdBy: String(s.created_by || ""),
          createdAt: String(s.created_at).slice(0, 19).replace("T", " "),
          approvedBy: String(s.approved_by || ""),
          approvedAt: s.approved_at ? String(s.approved_at).slice(0, 19).replace("T", " ") : "",
          publishedAt: s.published_at ? String(s.published_at).slice(0, 19).replace("T", " ") : "",
        },
        schemeTests: schemeTests.map((st) => ({
          id: Number(st.id),
          testId: Number(st.test_id),
          testName: String(st.test_name || ""),
          weight: Number(st.weight) || 0,
          maxMarks: Number(st.max_marks) || 0,
          unavailable: st.max_marks === null || Number(st.is_archived) === 1,
          sortOrder: Number(st.sort_order) || 0,
        })),
        rules: rules
          ? {
              missingTestRule: String(rules.missing_test_rule),
              absentRule: String(rules.absent_rule),
              exemptRule: String(rules.exempt_rule),
              withheldRule: String(rules.withheld_rule),
              roundingPolicy: String(rules.rounding_policy),
              combinedScaleId: rules.combined_scale_id ? Number(rules.combined_scale_id) : null,
            }
          : null,
        userRole: user.role,
      });
    }

    /* ---- list ---- */
    const [years, classes, tests, scales, campuses] = await Promise.all([
      q("SELECT id, name FROM academic_years ORDER BY id"),
      q("SELECT id, name, code FROM classes WHERE status = 'Active' ORDER BY name"),
      q(`SELECT id, test_no, name, class_id, class_name, academic_year_id, campus, term, subject_name, max_marks, status
           FROM tests WHERE is_archived = 0 ORDER BY assessment_date DESC, id DESC`),
      q("SELECT id, name, version FROM grading_scales WHERE is_active = 1 ORDER BY name, version"),
      q("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name"),
    ]);
    const where: string[] = [];
    const params: unknown[] = [];
    if (!archived) where.push("status <> 'Archived'");
    if (classId) {
      where.push("class_id = ?");
      params.push(classId);
    }
    if (term) {
      where.push("term = ?");
      params.push(term);
    }
    const schemes = (await q(
      `SELECT s.*,
              COALESCE(t.test_count, 0) AS test_count, COALESCE(t.weight_total, 0) AS weight_total
         FROM combined_result_schemes s
         LEFT JOIN (SELECT scheme_id, COUNT(*) AS test_count, SUM(weight) AS weight_total FROM combined_result_scheme_tests GROUP BY scheme_id) t ON t.scheme_id = s.id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY s.created_at DESC
        LIMIT 200`,
      params,
    )) as Rows;

    return NextResponse.json({
      schemes: schemes.map((s) => ({
        id: Number(s.id),
        schemeNo: String(s.scheme_no),
        name: String(s.name),
        academicYearId: s.academic_year_id ? Number(s.academic_year_id) : null,
        academicYearName: String(s.academic_year_name || ""),
        term: String(s.term || ""),
        classId: s.class_id ? Number(s.class_id) : null,
        className: String(s.class_name || ""),
        campus: String(s.campus || ""),
        status: String(s.status),
        version: Number(s.version) || 1,
        parentSchemeId: s.parent_scheme_id ? Number(s.parent_scheme_id) : null,
        createdBy: String(s.created_by || ""),
        createdAt: String(s.created_at).slice(0, 19).replace("T", " "),
        testCount: Number(s.test_count) || 0,
        weightTotal: Number(s.weight_total) || 0,
      })),
      options: {
        academicYears: (years as { id: number | string; name: string }[]).map((y) => ({ id: Number(y.id), name: String(y.name) })),
        classes: (classes as { id: number | string; name: string; code: string }[]).map((c) => ({ id: Number(c.id), name: String(c.name), code: String(c.code || "") })),
        tests: tests.map((t) => ({
          id: Number(t.id),
          testNo: String(t.test_no),
          name: String(t.name),
          classId: Number(t.class_id) || 0,
          className: String(t.class_name || ""),
          academicYearId: Number(t.academic_year_id) || 0,
          campus: String(t.campus || ""),
          term: String(t.term || ""),
          subjectName: String(t.subject_name || ""),
          maxMarks: Number(t.max_marks) || 0,
          status: String(t.status),
        })),
        scales: (scales as { id: number | string; name: string; version: string }[]).map((s) => ({ id: Number(s.id), name: String(s.name), version: String(s.version) })),
        campuses: campuses.map((row) => String(row.name)),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("combined-result GET failed", err);
    return NextResponse.json({ error: "Schemes could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    if (kind !== "preview" && user.role !== "admin") return NextResponse.json({ error: "Administrator access is required to manage schemes." }, { status: 403 });
    const actor = user.name || user.email || "office";
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ============ save-scheme (create or update draft) ============ */
    if (kind === "save-scheme") {
      const name = text(body.name, 150).trim();
      const academicYearId = Number(body.academicYearId) || 0;
      const term = text(body.term, 40).trim();
      const classId = Number(body.classId) || 0;
      const campus = text(body.campus, 100).trim();
      const schemeId = Number(body.schemeId) || 0;
      const input = Array.isArray(body.includedTests) ? body.includedTests : [];
      const includedTests = input.map((entry) => ({ testId: Number(entry?.testId), weight: Number(entry?.weight) }));
      const rules = (body.rules as Record<string, unknown> | undefined) ?? {};

      if (!name) return bad("Scheme name is required.");
      if (!academicYearId) return bad("Academic session is required.");
      if (!term) return bad("Term is required.");
      if (!classId) return bad("Class is required.");
      if (!includedTests.length) return bad("At least one test must be included.");

      const ids = new Set<number>();
      for (const t of includedTests) {
        if (!Number.isSafeInteger(t.testId) || t.testId < 1 || ids.has(t.testId)) return bad("Choose each valid test once.");
        if (!Number.isFinite(t.weight) || t.weight < 0.01 || t.weight > 100 || Math.abs(t.weight * 100 - Math.round(t.weight * 100)) > 0.000001) return bad("Every test weight must be from 0.01% to 100%, with up to two decimals.");
        ids.add(t.testId);
      }
      const totalWeight = includedTests.reduce((acc, t) => acc + Math.round(t.weight * 100), 0);
      if (totalWeight !== 10000) return bad(`Included test weights must total 100% (currently ${(totalWeight / 100).toFixed(2)}%).`);

      const missingTestRule = text(rules.missingTestRule, 40) || "Skip weight (redistribute)";
      const absentRule = text(rules.absentRule, 40) || "Treat as zero";
      const exemptRule = text(rules.exemptRule, 40) || "Exclude weight";
      const withheldRule = text(rules.withheldRule, 40) || "Withhold combined result";
      const roundingPolicy = text(rules.roundingPolicy, 40) || "2 decimals";
      const combinedScaleId = Number(rules.combinedScaleId) || 0;
      if (![[missingTestRule, combinedOptions.missingTestRule], [absentRule, combinedOptions.absentRule], [exemptRule, combinedOptions.exemptRule],
        [withheldRule, combinedOptions.withheldRule], [roundingPolicy, combinedOptions.roundingPolicy]].every(([value, options]) => (options as readonly string[]).includes(value as string))) return bad("Choose valid grading rules.");
      const [years, classes, campuses, scales, tests] = await Promise.all([
        q("SELECT name FROM academic_years WHERE id = ?", [academicYearId]),
        q("SELECT name FROM classes WHERE id = ? AND status = 'Active'", [classId]),
        campus ? q("SELECT name FROM campuses WHERE name = ? AND status = 'Active'", [campus]) : Promise.resolve([]),
        combinedScaleId ? q("SELECT id FROM grading_scales WHERE id = ? AND is_active = 1", [combinedScaleId]) : Promise.resolve([]),
        q("SELECT id, name, campus FROM tests WHERE id IN (?) AND academic_year_id = ? AND class_id = ? AND term = ? AND is_archived = 0 AND max_marks > 0",
          [[...ids], academicYearId, classId, term]),
      ]);
      if (!years.length || !classes.length || (campus && !campuses.length) || (combinedScaleId && !scales.length)) return bad("Choose an available session, class, campus and scale.");
      if (tests.length !== ids.size || (campus && tests.some((test) => test.campus !== campus))) return bad("Every test must match the selected session, term, class and campus.");
      const academicYearName = String(years[0].name);
      const className = String(classes[0].name);

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        if (schemeId) {
          const [exRows] = (await connection.query("SELECT status, version FROM combined_result_schemes WHERE id = ? FOR UPDATE", [schemeId])) as unknown as [Rows];
          const existing = exRows[0];
          if (!existing) {
            await connection.rollback();
            return bad("That scheme no longer exists.");
          }
          if (String(existing.status) !== "Draft") {
            await connection.rollback();
            return NextResponse.json({ error: `Only Draft schemes can be edited (current: ${String(existing.status)}). Create a new version instead.` }, { status: 409 });
          }
          await connection.query(
            `UPDATE combined_result_schemes SET name = ?, academic_year_id = ?, academic_year_name = ?, term = ?, class_id = ?, class_name = ?, campus = ?, updated_at = NOW() WHERE id = ?`,
            [name, academicYearId, academicYearName, term, classId, className, campus, schemeId],
          );
          await connection.query("DELETE FROM combined_result_scheme_tests WHERE scheme_id = ?", [schemeId]);
          await connection.query("DELETE FROM combined_result_scheme_rules WHERE scheme_id = ?", [schemeId]);
          await insertSchemeChildren(connection, schemeId, includedTests, tests, combinedScaleId, missingTestRule, absentRule, exemptRule, withheldRule, roundingPolicy);
          await connection.commit();
          return NextResponse.json({ message: `Scheme ${name} updated (v${Number(existing.version ?? 1)}).`, schemeId });
        }

        const [seqRows] = (await connection.query(
          "SELECT scheme_no FROM combined_result_schemes WHERE scheme_no LIKE ? ORDER BY id DESC LIMIT 1",
          [`CRS-${new Date().getFullYear()}-%`],
        )) as unknown as [Rows];
        const lastNo = String(seqRows[0]?.scheme_no ?? "").match(/(\d+)$/)?.[1];
        const schemeNo = `CRS-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;

        const [insResult] = (await connection.query(
          `INSERT INTO combined_result_schemes (scheme_no, name, academic_year_id, academic_year_name, term, class_id, class_name, campus, version, created_by, created_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [schemeNo, name, academicYearId, academicYearName, term, classId, className, campus, actor, user.id],
        )) as unknown as [{ insertId: number }];
        const newId = Number(insResult.insertId);
        await insertSchemeChildren(connection, newId, includedTests, tests, combinedScaleId, missingTestRule, absentRule, exemptRule, withheldRule, roundingPolicy);
        await connection.commit();
        return NextResponse.json({ message: `${schemeNo} saved as Draft.`, schemeId: newId, schemeNo });
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    }

    /* state changes */
    const schemeId = Number(body.schemeId) || 0;
    if (!schemeId) return bad("No scheme selected.");
    const schemeRows = (await q("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId])) as Rows;
    const s = schemeRows[0];
    if (!s) return bad("That scheme no longer exists.");

    /* ============ approve ============ */
    if (kind === "approve") {
      if (String(s.status) !== "Draft") return bad(`Only Draft schemes can be approved (current: ${String(s.status)}).`);
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        const [current] = await conn.query("SELECT status FROM combined_result_schemes WHERE id = ? FOR UPDATE", [schemeId]);
        if ((current as Rows)[0]?.status !== "Draft") return bad("This scheme has changed. Refresh and try again.");
        const [definitions] = await conn.query("SELECT combined_scale_id FROM combined_result_scheme_rules WHERE scheme_id = ?", [schemeId]);
        const definition = (definitions as Rows)[0];
        const [summary] = await conn.query(`SELECT COUNT(*) AS test_count, SUM(st.weight) AS weight_total, SUM(st.weight <= 0 OR t.id IS NULL OR t.is_archived = 1) AS unavailable
          FROM combined_result_scheme_tests st LEFT JOIN tests t ON t.id = st.test_id WHERE st.scheme_id = ?`, [schemeId]);
        const totals = (summary as Rows)[0];
        if (!definition || !Number(totals?.test_count) || Number(totals.weight_total) !== 100 || Number(totals.unavailable)) {
          return bad("Review the included tests and weights before approving this scheme.");
        }
        if (definition.combined_scale_id) {
          const [scales] = await conn.query("SELECT id FROM grading_scales WHERE id = ? AND is_active = 1 FOR UPDATE", [definition.combined_scale_id]);
          const [bands] = await conn.query("SELECT id FROM grading_scale_bands WHERE scale_id = ? LIMIT 1", [definition.combined_scale_id]);
          if (!(scales as Rows).length || !(bands as Rows).length) return bad("Select an active grading scale with bands before approval.");
        }
        await conn.query("UPDATE combined_result_schemes SET status = 'Approved', approved_by = ?, approved_at = NOW(), updated_at = NOW() WHERE id = ?", [actor, schemeId]);
        await conn.commit();
        return NextResponse.json({ message: `${String(s.name)} approved (v${Number(s.version)}).` });
      } finally {
        await conn.rollback().catch(() => undefined);
        conn.release();
      }
    }
    /* ============ publish ============ */
    if (kind === "publish") {
      if (String(s.status) !== "Approved") return bad(`Only Approved schemes can be published (current: ${String(s.status)}).`);
      const [result] = await db.query("UPDATE combined_result_schemes SET status = 'Published', published_at = NOW(), updated_at = NOW() WHERE id = ? AND status = 'Approved'", [schemeId]);
      if (!(result as { affectedRows: number }).affectedRows) return bad("This scheme has changed. Refresh and try again.");
      return NextResponse.json({ message: `${String(s.name)} published (v${Number(s.version)}).` });
    }
    /* ============ new-version (published -> new draft) ============ */
    if (kind === "new-version") {
      if (!["Published", "Approved"].includes(String(s.status))) {
        return bad("New version can only be created from an Approved or Published scheme.");
      }
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [sourceRows] = await connection.query("SELECT status FROM combined_result_schemes WHERE id = ? FOR UPDATE", [schemeId]);
        if (!["Published", "Approved"].includes(String((sourceRows as Rows)[0]?.status))) {
          await connection.rollback();
          return bad("The source scheme must be approved or published.");
        }
        const [children] = await connection.query("SELECT id, status FROM combined_result_schemes WHERE parent_scheme_id = ? ORDER BY id DESC LIMIT 1", [schemeId]);
        const child = (children as Rows)[0];
        if (child) {
          await connection.rollback();
          return child.status === "Draft"
            ? NextResponse.json({ message: "Opened the existing next draft version.", schemeId: Number(child.id) })
            : bad("Open the latest version before creating another draft.");
        }
        const [seqRows] = (await connection.query(
          "SELECT scheme_no FROM combined_result_schemes WHERE scheme_no LIKE ? ORDER BY id DESC LIMIT 1",
          [`CRS-${new Date().getFullYear()}-%`],
        )) as unknown as [Rows];
        const lastNo = String(seqRows[0]?.scheme_no ?? "").match(/(\d+)$/)?.[1];
        const schemeNo = `CRS-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
        const [ins] = (await connection.query(
          `INSERT INTO combined_result_schemes (scheme_no, name, academic_year_id, academic_year_name, term, class_id, class_name, campus, status, version, parent_scheme_id, created_by, created_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?)`,
          [schemeNo, String(s.name), s.academic_year_id, String(s.academic_year_name), String(s.term), s.class_id, String(s.class_name), String(s.campus), Number(s.version) + 1, Number(s.id), actor, user.id],
        )) as unknown as [{ insertId: number }];
        const newId = Number(ins.insertId);
        /* copy tests */
        const oldTests = (await connection.query("SELECT test_id, test_name, weight, sort_order FROM combined_result_scheme_tests WHERE scheme_id = ?", [schemeId])) as unknown as [Rows];
        for (const t of oldTests[0]) {
          await connection.query(
            "INSERT INTO combined_result_scheme_tests (scheme_id, test_id, test_name, weight, sort_order) VALUES (?, ?, ?, ?, ?)",
            [newId, t.test_id, t.test_name, t.weight, t.sort_order],
          );
        }
        /* copy rules */
        const oldRules = (await connection.query("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [schemeId])) as unknown as [Rows];
        const r = (oldRules[0] as Rows)[0] ?? null;
        if (r) {
          await connection.query(
            `INSERT INTO combined_result_scheme_rules (scheme_id, missing_test_rule, absent_rule, exempt_rule, withheld_rule, rounding_policy, combined_scale_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [newId, r.missing_test_rule, r.absent_rule, r.exempt_rule, r.withheld_rule, r.rounding_policy, r.combined_scale_id],
          );
        }
        await connection.commit();
        return NextResponse.json({ message: `New version v${Number(s.version) + 1} created as Draft (reapproval required).`, schemeId: newId, schemeNo });
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    }
    /* ============ archive / restore ============ */
    if (kind === "archive" || kind === "restore") {
      const isRestore = kind === "restore";
      const target = isRestore ? s.published_at ? "Published" : s.approved_at ? "Approved" : "Draft" : "Archived";
      if ((s.status === "Archived") !== isRestore) return bad("This scheme has already changed status.");
      const [result] = await db.query("UPDATE combined_result_schemes SET status = ?, updated_at = NOW() WHERE id = ? AND status = ?", [target, schemeId, s.status]);
      if (!(result as { affectedRows: number }).affectedRows) return bad("This scheme has changed. Refresh and try again.");
      return NextResponse.json({ message: `Scheme ${kind === "archive" ? "archived" : "restored"}.` });
    }
    /* ============ preview ============ */
    if (kind === "preview") {
      const schemeTests = await q(`SELECT st.*, t.max_marks FROM combined_result_scheme_tests st LEFT JOIN tests t ON t.id = st.test_id
        WHERE st.scheme_id = ? ORDER BY st.sort_order, st.id`, [schemeId]);
      const rulesRows = (await q("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [schemeId])) as Rows;
      const rules = rulesRows[0];
      const samples = Array.isArray(body.samples) ? body.samples : [];
      const sampleMap = new Map<number, { marks: number | null; status: string }>();
      for (const sample of samples) {
        const testId = Number(sample?.testId);
        const test = schemeTests.find((row) => Number(row.test_id) === testId);
        if (!test || sampleMap.has(testId)) return bad("Submit one sample per included test.");
        const hasMarks = sample.marks !== null && sample.marks !== undefined && String(sample.marks).trim() !== "";
        const status = String(sample.status || (hasMarks ? "Entered" : "Missing"));
        if (!(combinedStatuses as readonly string[]).includes(status)) return bad("Choose a valid sample status.");
        const marks = hasMarks ? Number(sample.marks) : null;
        if (status === "Entered" && (marks === null || !Number.isFinite(marks) || marks < 0 || Number(test.max_marks) <= 0 || marks > Number(test.max_marks))) {
          return bad(`Enter marks from 0 to ${Number(test.max_marks)} for ${String(test.test_name)}.`);
        }
        sampleMap.set(testId, { status, marks: status === "Entered" ? marks : null });
      }
      const weightTotal = schemeTests.reduce((acc, st) => acc + (Number(st.weight) || 0), 0);
      const included = schemeTests.map((st) => {
        const tid = Number(st.test_id);
        const smp = sampleMap.get(tid);
        return { testId: tid, testName: String(st.test_name || ""), weight: Number(st.weight), marks: smp?.marks ?? null,
          maxMarks: Number(st.max_marks) || 0, status: smp?.status || "Missing" };
      });
      const result = calculateCombined(included, combinedRules(rules));
      const scaleId = rules ? Number(rules.combined_scale_id) || 0 : 0;
      let grade = "—";
      if (scaleId) {
        const bands = (await q("SELECT * FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order, min_pct", [scaleId])) as Rows;
        const band = result.percentage === null ? undefined : bands.find((b) => result.percentage! >= Number(b.min_pct) && result.percentage! <= Number(b.max_pct));
        grade = band ? String(band.grade) : "—";
      }
      return NextResponse.json({
        weightTotal,
        included: included.map((item, index) => ({ ...item, ...result.components[index] })),
        combinedPercentage: result.percentage,
        status: result.status,
        effectiveWeight: result.effectiveWeight,
        combinedGrade: grade,
        rules: rules ? { missingTestRule: String(rules.missing_test_rule), absentRule: String(rules.absent_rule), exemptRule: String(rules.exempt_rule), withheldRule: String(rules.withheld_rule), roundingPolicy: String(rules.rounding_policy) } : null,
      });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("combined-result POST failed", err);
    return NextResponse.json({ error: "The scheme could not be saved." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

async function insertSchemeChildren(
  connection: { query: (sql: string, params?: unknown[]) => Promise<unknown[]> },
  schemeId: number,
  includedTests: { testId: number; weight: number }[],
  tests: Rows,
  combinedScaleId: number,
  missingTestRule: string,
  absentRule: string,
  exemptRule: string,
  withheldRule: string,
  roundingPolicy: string,
) {
  const nameMap = new Map(tests.map((t) => [Number(t.id), String(t.name)]));

  for (let i = 0; i < includedTests.length; i++) {
    const t = includedTests[i];
    await connection.query(
      "INSERT INTO combined_result_scheme_tests (scheme_id, test_id, test_name, weight, sort_order) VALUES (?, ?, ?, ?, ?)",
      [schemeId, t.testId, nameMap.get(t.testId) || `Test ${t.testId}`, t.weight, i],
    );
  }
  await connection.query(
    `INSERT INTO combined_result_scheme_rules (scheme_id, missing_test_rule, absent_rule, exempt_rule, withheld_rule, rounding_policy, combined_scale_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [schemeId, missingTestRule, absentRule, exemptRule, withheldRule, roundingPolicy, combinedScaleId || null],
  );
}
