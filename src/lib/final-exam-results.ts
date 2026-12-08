import "server-only";

import { defaultFinalRules, sourceKey, type FinalRules, type FinalStudent } from "@/lib/final-exam-scheme";
import { markPercentage } from "@/lib/test-grading";
import { recordedMark } from "@/lib/exam-grades";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<unknown[]>;
const assessmentTables = [
  { type: "Exam", records: "exams", numbers: "exam_no", marks: "exam_marks", foreignKey: "exam_id" },
  { type: "Test", records: "tests", numbers: "test_no", marks: "test_marks", foreignKey: "test_id" },
] as const;
export const readyToPublish = (status: unknown) => status === "Published" || status === "Locked";

export function parseFinalRules(row?: Row): FinalRules {
  return {
    missingResultRule: String(row?.missing_result_rule || defaultFinalRules.missingResultRule),
    passPolicy: String(row?.pass_policy || defaultFinalRules.passPolicy),
    roundingPolicy: String(row?.rounding_policy || defaultFinalRules.roundingPolicy),
    promotionEligibilityPolicy: String(row?.promotion_eligibility_policy || defaultFinalRules.promotionEligibilityPolicy),
    combinedScaleId: Number(row?.combined_scale_id) || null,
  };
}

export function matchesFinalScope(source: Row, scheme: Row) {
  const classMatches = scheme.class_id ? Number(source.class_id) === Number(scheme.class_id) : source.class_name === scheme.class_name;
  const yearMatches = scheme.academic_year_id ? Number(source.academic_year_id) === Number(scheme.academic_year_id) : source.academic_year_name === scheme.academic_year_name;
  return classMatches && yearMatches && (!scheme.campus || source.campus === scheme.campus);
}

export async function findFinalSources(select: Query, items: Row[], lock = false) {
  const entries = await Promise.all(assessmentTables.map(async (table) => {
    const ids = [...new Set(items.filter((item) => item.source_type === table.type).map((item) => Number(item.source_id)).filter((id) => id > 0))];
    const rows = ids.length ? await select(`SELECT *, ${table.numbers} AS reference FROM ${table.records} WHERE id IN (?)${lock ? " FOR UPDATE" : ""}`, [ids]) as Row[] : [];
    return rows.map((row) => [sourceKey(table.type, Number(row.id)), row] as const);
  }));
  return new Map(entries.flat());
}

export function loadFinalRoster(select: Query, scheme: Row, studentIds?: number[]): Promise<Row[]> {
  if (studentIds?.length === 0) return Promise.resolve([]);
  return select(`SELECT s.id, s.admission_no, s.full_name, COALESCE(e.roll_number, s.roll_number) AS roll_number,
      COALESCE(e.section_name, s.section) AS section, s.guardian_name, s.guardian_mobile
      FROM students s LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.session_name = ?
      WHERE ((e.id IS NOT NULL AND e.class_name = ?)
         OR (e.id IS NULL AND s.status = 'Active' AND s.grade = ? AND (? = '' OR EXISTS (
           SELECT 1 FROM academic_years a WHERE a.name = ? AND a.status = 'Active'))))
      ${scheme.campus ? "AND COALESCE(NULLIF(e.campus, ''), s.campus) = ?" : ""}
      ${studentIds ? "AND s.id IN (?)" : ""}
      ORDER BY COALESCE(NULLIF(COALESCE(e.roll_number, s.roll_number), ''), 'zz'), s.full_name, s.id`, [
      scheme.academic_year_name || "", scheme.class_name, scheme.class_name, scheme.academic_year_name || "", scheme.academic_year_name || "",
      ...(scheme.campus ? [scheme.campus] : []), ...(studentIds ? [studentIds] : []),
    ]) as Promise<Row[]>;
}

export async function calculateFinalResults(select: Query, scheme: Row, { releasedOnly = false } = {}) {
  const [items, [rule], roster] = await Promise.all([
    select("SELECT * FROM exam_final_scheme_items WHERE scheme_id = ? ORDER BY sort_order, id", [scheme.id]) as Promise<Row[]>,
    select("SELECT * FROM exam_final_scheme_rules WHERE scheme_id = ?", [scheme.id]) as Promise<Row[]>,
    loadFinalRoster(select, scheme),
  ]);
  const rules = parseFinalRules(rule);
  const sources = await findFinalSources(select, items);
  const components = items.map((item) => {
    const type = String(item.source_type);
    const id = Number(item.source_id);
    const key = sourceKey(type, id);
    const found = sources.get(key);
    const source = found && matchesFinalScope(found, scheme) && (!releasedOnly || readyToPublish(found.status)) ? found : undefined;
    return {
      type, id, key, source, name: String(item.source_name || source?.name || "Unlinked component"),
      weight: Number(item.weight), max: Number(source?.max_marks || 0), pass: Number(source?.pass_marks || 0),
      sections: new Set(String(source?.section_names || "").split(",").map((section) => section.trim().toLowerCase()).filter(Boolean)),
    };
  });
  const [ [scale], bands, marksByType ] = await Promise.all([
    rules.combinedScaleId ? select("SELECT name, version FROM grading_scales WHERE id = ?", [rules.combinedScaleId]) as Promise<Row[]> : [],
    rules.combinedScaleId ? select("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct, id", [rules.combinedScaleId]) as Promise<Row[]> : [],
    Promise.all(assessmentTables.map(async (table) => {
      const ids = [...new Set(components.filter((component) => component.type === table.type && component.source).map((component) => component.id))];
      const marks = ids.length && roster.length ? await select(
        `SELECT ${table.foreignKey} AS source_id, student_id, obtained, entry_status FROM ${table.marks} WHERE ${table.foreignKey} IN (?) AND student_id IN (?)`,
        [ids, roster.map((student) => Number(student.id))],
      ) as Row[] : [];
      return [table.type, marks] as const;
    })),
  ]);
  const marks = new Map<string, Row>();
  for (const [type, records] of marksByType) {
    for (const record of records) marks.set(keyForMark(type, Number(record.source_id), Number(record.student_id)), record);
  }
  const excludeMissing = rules.missingResultRule.startsWith("Exclude");
  const zeroMissing = !excludeMissing && !rules.missingResultRule.startsWith("Skip weight");
  const factor = rules.roundingPolicy === "1 decimal" ? 10 : /(?:Nearest integer|0 decimals)/i.test(rules.roundingPolicy) ? 1 : 100;
  const rows: FinalStudent[] = roster.map((student) => {
    const id = Number(student.id);
    const exceptions: string[] = [];
    let withheld = false;
    let excluded = false;
    let entered = 0;
    let missing = false;
    const detail = components.map((component) => {
      const base = { examName: component.name, sourceType: component.type, subject: String(component.source?.subject_name || ""),
        weight: component.weight, maxMarks: component.max, passMarks: component.pass, obtained: null as number | null };
      if (component.sections.size && !component.sections.has(String(student.section || "").trim().toLowerCase())) {
        return { ...base, pct: null, status: "Not applicable", pass: null };
      }
      const mark = marks.get(keyForMark(component.type, component.id, id));
      const recorded = recordedMark(mark);
      if (recorded.status === "Withheld") withheld = true;
      if (recorded.marks !== null && component.max > 0) {
        entered++;
        return { ...base, obtained: recorded.marks, pct: markPercentage(recorded.marks, component.max), status: recorded.status, pass: recorded.marks >= component.pass };
      }
      if (recorded.status === "Absent" || recorded.status === "Withheld" || recorded.status === "Exempt") {
        exceptions.push(component.name + ": " + recorded.status);
        return { ...base, pct: recorded.status === "Absent" ? 0 : null, status: recorded.status, pass: recorded.status === "Absent" ? false : null };
      }
      missing = true;
      if (excludeMissing || !component.source) excluded = true;
      const status = component.source ? "Not entered" : "Source unavailable";
      exceptions.push(component.name + (component.source ? ": marks not entered" : ": source unavailable"));
      return { ...base, pct: zeroMissing ? 0 : null, status, pass: zeroMissing ? Boolean(component.source && component.pass === 0) : null };
    });
    const counted = detail.filter((component) => component.pct !== null && component.weight > 0);
    const weight = counted.reduce((total, component) => total + component.weight, 0);
    const finalPercentage = withheld || excluded || weight === 0 ? null :
      Math.round((counted.reduce((total, component) => total + (component.pct ?? 0) * component.weight, 0) / weight) * factor) / factor;
    const band = finalPercentage === null ? undefined : bands.find((item) =>
      finalPercentage >= Number(item.min_pct) && finalPercentage <= Number(item.max_pct),
    );
    const passed = rules.passPolicy === "Combined scale bands" || (rules.passPolicy !== "Subject pass minimum" && Boolean(scale))
      ? Number(band?.is_pass) === 1 : counted.every((component) => component.pass === true);
    const result = withheld ? "Withheld" : excluded ? "Excluded" : finalPercentage === null ? "Not Entered" : passed ? "Pass" : "Fail";
    const promotionEligible = finalPercentage === null ? null : rules.promotionEligibilityPolicy === "Pass final result" ? passed :
      !missing && counted.every((component) => component.pass === true);
    return {
      studentId: id, admissionNo: String(student.admission_no || ""), fullName: String(student.full_name || ""),
      rollNumber: String(student.roll_number || ""), section: String(student.section || ""),
      guardianName: String(student.guardian_name || ""), guardianMobile: String(student.guardian_mobile || "").trim(),
      enteredCount: entered, examCount: detail.length, countedCount: counted.length, finalPercentage,
      grade: String(band?.grade || "—"), result, promotionEligible, exceptions,
      detail,
    };
  });

  return {
    rows, rules, scaleName: scale ? `${scale.name} ${scale.version}` : "",
    components: components.map((component, index) => ({
      examName: component.name, weight: component.weight, maxMarks: component.max,
      enteredCount: rows.filter((student) => student.detail[index].status === "Entered").length,
    })),
  };
}

function keyForMark(type: string, id: number, studentId: number) {
  return sourceKey(type, id) + ":" + studentId;
}
