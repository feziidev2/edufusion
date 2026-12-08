import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { combineRecordedTests } from "@/lib/combined-test-result";
import { db } from "@/lib/db";
import { specialMarkStatuses } from "@/lib/test-marks-entry";
import { summarizeTestRemarks } from "@/lib/test-remarks";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
const printableStatuses = ["Approved", "Published"];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const schemeId = Number(searchParams.get("schemeId"));
  const studentId = Number(searchParams.get("studentId"));
  const versionMode = searchParams.get("version") ?? "latest";
  if ((searchParams.has("schemeId") && (!Number.isSafeInteger(schemeId) || schemeId < 1)) ||
      (searchParams.has("studentId") && (!schemeId || !Number.isSafeInteger(studentId) || studentId < 1)) ||
      !["latest", "original"].includes(versionMode)) {
    return NextResponse.json({ error: "Choose a valid scheme, version, and student." }, { status: 400 });
  }

  const campus = campusFromCookie(request);
  const isAdmin = user.role === "admin";
  const scope = (campus ? " AND campus = ?" : "") + (isAdmin ? "" : " AND created_by_id = ?");
  const scopeParams = [...(campus ? [campus] : []), ...(isAdmin ? [] : [user.id])];
  const scoped: Query = (condition, params = []) =>
    query("SELECT * FROM combined_result_schemes WHERE " + condition + scope, [...params, ...scopeParams]);

  try {
    if (!schemeId) {
      const schemes = await query(
        "SELECT * FROM combined_result_schemes WHERE status IN (?)" + scope + " ORDER BY updated_at DESC, id DESC LIMIT 200",
        [printableStatuses, ...scopeParams],
      );
      return NextResponse.json({ schemes: schemes.map(mapScheme), userRole: user.role });
    }

    const [selected] = await query("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId]);
    if (!selected || (campus && selected.campus !== campus) || !printableStatuses.includes(String(selected.status))) {
      return NextResponse.json({ error: "That scheme is unavailable for printing in the selected campus." }, { status: 404 });
    }
    if (!isAdmin && Number(selected.created_by_id) !== user.id) {
      return NextResponse.json({ error: "This scheme belongs to another teacher." }, { status: 403 });
    }

    const root = await findRoot(scoped, selected);
    const originalAvailable = Boolean(root && printableStatuses.includes(String(root.status)));
    if (versionMode === "original" && (!root || !originalAvailable)) {
      return NextResponse.json({ error: "The original version is unavailable in this campus or for your account." }, { status: 404 });
    }
    const record = versionMode === "original" && root ? root : await findLatest(scoped, root ?? selected, selected);
    const scheme = mapScheme(record);
    const isOfficial = scheme.status === "Published";
    const [tests, [rules], roster, remarks, positions, [profile]] = await Promise.all([
      query(`SELECT st.test_id, st.test_name, st.weight, t.max_marks, t.subject_name
        FROM combined_result_scheme_tests st LEFT JOIN tests t ON t.id = st.test_id
        WHERE st.scheme_id = ? ORDER BY st.sort_order, st.id`, [scheme.id]),
      query("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [scheme.id]),
      query(`SELECT id, admission_no, full_name, roll_number, section, guardian_name, gender, date_of_birth FROM students
        WHERE status = 'Active' AND grade = ? AND (? = '' OR campus = ?)${studentId ? " AND id = ?" : ""}
        ORDER BY COALESCE(NULLIF(roll_number, ''), 'zz'), full_name, id`,
        [scheme.className, scheme.campus, scheme.campus, ...(studentId ? [studentId] : [])]),
      query("SELECT * FROM combined_result_remarks WHERE scheme_id = ? AND status = 'Approved' ORDER BY id", [scheme.id]),
      isOfficial ? query(
        `SELECT student_id, position_no, tie_note FROM combined_position_holders
          WHERE scheme_id = ? AND status = 'Published' AND position_no IS NOT NULL
            AND version = (SELECT ${versionMode === "original" ? "MIN" : "MAX"}(version) FROM combined_position_holders
              WHERE scheme_id = ? AND status = 'Published')`, [scheme.id, scheme.id],
      ) : [],
      query("SELECT school_name, logo FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    ]);
    if (studentId && !roster.length) return NextResponse.json({ error: "That student is outside this scheme roster." }, { status: 404 });

    const [marks, bands] = await Promise.all([
      roster.length ? query(
        `SELECT tm.test_id, tm.student_id, tm.obtained, tm.entry_status FROM test_marks tm
          JOIN combined_result_scheme_tests st ON st.test_id = tm.test_id AND st.scheme_id = ?
          WHERE tm.student_id IN (?)`, [scheme.id, roster.map((row) => Number(row.id))],
      ) : [],
      rules?.combined_scale_id ? query(
        "SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order", [rules.combined_scale_id],
      ) : [],
    ]);
    const marksByStudent = groupByStudent(marks);
    const remarksByStudent = groupByStudent(remarks);
    const positionByStudent = new Map(positions.map((row) => [Number(row.student_id), row]));
    const students = roster.map((row) => {
      const id = Number(row.id);
      const combined = combineRecordedTests(tests, marksByStudent.get(id) ?? [], id, rules);
      const { percentage, status } = combined;
      const band = percentage === null ? undefined : bands.find((item) => percentage >= Number(item.min_pct) && percentage <= Number(item.max_pct));
      const position = percentage === null ? undefined : positionByStudent.get(id);
      return {
        studentId: id, admissionNo: String(row.admission_no || ""), fullName: String(row.full_name || ""),
        rollNumber: String(row.roll_number || ""), section: String(row.section || ""), gender: String(row.gender || ""),
        dateOfBirth: fmtDate(row.date_of_birth), guardianName: String(row.guardian_name || ""),
        detail: combined.detail.map(({ testId, testName, subjectName, weight, maxMarks, obtained, status, pct }, index) => ({
          testId, testName, subjectName, weight, maxMarks, status, pct,
          obtained: specialMarkStatuses.some((value) => value === status) ? null : obtained,
          weighted: percentage === null ? null : combined.components[index].weighted,
        })),
        combinedPercentage: percentage, grade: String(band?.grade || "—"),
        result: status === "Computed" && band ? Number(band.is_pass) === 1 ? "Pass" : "Fail" : status,
        position: position ? Number(position.position_no) : null, tieNote: String(position?.tie_note || ""),
        ...summarizeTestRemarks(status === "Withheld" ? [] : remarksByStudent.get(id) ?? []),
        isOfficial,
      };
    });

    const logo = String(profile?.logo || "");
    return NextResponse.json({
      scheme, versionMode, version: scheme.version, originalAvailable, latestAvailable: true, students, isOfficial, userRole: user.role,
      school: { name: String(profile?.school_name || "EduFusion School"), logo: /^data:image\/[\w.+-]+(?:;[^,]*)?,/i.test(logo) ? logo : "" },
    });
  } catch (error) {
    console.error("Combined marksheets GET failed", error);
    return NextResponse.json({ error: "Marksheets could not be loaded." }, { status: 500 });
  }
}

async function findRoot(scoped: Query, selected: Row) {
  let version = selected;
  const visited = new Set([Number(version.id)]);
  while (version.parent_scheme_id) {
    const parentId = Number(version.parent_scheme_id);
    if (visited.has(parentId)) return null;
    const [parent] = await scoped("id = ?", [parentId]);
    if (!parent) return null;
    visited.add(parentId);
    version = parent;
  }
  return version;
}

async function findLatest(scoped: Query, root: Row, selected: Row) {
  let latest = selected;
  let parents = [Number(root.id)];
  const visited = new Set(parents);
  while (parents.length) {
    const children = await scoped("parent_scheme_id IN (?)", [parents]);
    parents = [];
    for (const child of children) {
      const id = Number(child.id);
      if (visited.has(id)) continue;
      visited.add(id);
      parents.push(id);
      const version = Number(child.version);
      if (printableStatuses.includes(String(child.status)) &&
          (version > Number(latest.version) || (version === Number(latest.version) && id > Number(latest.id)))) {
        latest = child;
      }
    }
  }
  return latest;
}

function groupByStudent(rows: Row[]) {
  const groups = new Map<number, Row[]>();
  for (const row of rows) {
    const id = Number(row.student_id);
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  return groups;
}

function mapScheme(s: Row) {
  return {
    id: Number(s.id),
    schemeNo: String(s.scheme_no || ""),
    name: String(s.name || ""),
    className: String(s.class_name || ""),
    term: String(s.term || ""),
    academicYear: String(s.academic_year_name || ""),
    campus: String(s.campus || ""),
    status: String(s.status || ""),
    version: Number(s.version) || 1,
    parentSchemeId: s.parent_scheme_id ? Number(s.parent_scheme_id) : null,
  };
}

function fmtDate(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

