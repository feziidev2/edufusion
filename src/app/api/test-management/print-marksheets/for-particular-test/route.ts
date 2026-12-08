import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { markPercentage, testGradeLookup } from "@/lib/test-grading";
import { specialMarkStatuses } from "@/lib/test-marks-entry";
import { summarizeTestRemarks } from "@/lib/test-remarks";

type Row = Record<string, unknown>;
const query = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
const officialStatuses = ["Published", "Locked"];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const testId = Number(searchParams.get("testId"));
  const studentId = Number(searchParams.get("studentId"));
  if ((searchParams.has("testId") && (!Number.isSafeInteger(testId) || testId < 1)) ||
      (searchParams.has("studentId") && (!testId || !Number.isSafeInteger(studentId) || studentId < 1))) {
    return NextResponse.json({ error: "Choose a valid test and student." }, { status: 400 });
  }

  const campus = campusFromCookie(request);
  const isAdmin = user.role === "admin";
  try {
    if (!testId) {
      const campusClause = campus ? " AND campus = ?" : "";
      const ownerClause = isAdmin ? "" : " AND created_by_id = ?";
      const tests = await query(
        "SELECT * FROM tests WHERE is_archived = 0" + campusClause + ownerClause + " ORDER BY assessment_date DESC, id DESC LIMIT 200",
        [...(campus ? [campus] : []), ...(isAdmin ? [] : [user.id])],
      );
      return NextResponse.json({ tests: tests.map(mapTest), userRole: user.role });
    }

    const [record] = await query("SELECT * FROM tests WHERE id = ? AND is_archived = 0", [testId]);
    if (!record || (campus && record.campus !== campus)) {
      return NextResponse.json({ error: "That test is unavailable in the selected campus." }, { status: 404 });
    }
    if (!isAdmin && Number(record.created_by_id) !== user.id) {
      return NextResponse.json({ error: "This test belongs to another teacher." }, { status: 403 });
    }

    const test = mapTest(record);
    const isOfficial = officialStatuses.includes(test.status);
    const sections = test.sectionNames.split(",").map((section) => section.trim()).filter(Boolean);
    const [roster, marks, remarks, { gradeOf }, [profile]] = await Promise.all([
      sections.length ? query(
        `SELECT id, admission_no, full_name, roll_number, section, gender, date_of_birth, guardian_name
           FROM students WHERE status = 'Active' AND grade = ? AND section IN (?) AND (? = '' OR campus = ?)
           ORDER BY COALESCE(NULLIF(roll_number, ''), 'zz'), full_name, id`,
        [test.className, sections, test.campus, test.campus],
      ) : [],
      query("SELECT student_id, obtained, entry_status FROM test_marks WHERE test_id = ?", [testId]),
      isOfficial ? query("SELECT * FROM test_remarks WHERE test_id = ? AND status = 'Approved' ORDER BY id", [testId]) : [],
      testGradeLookup(query, testId),
      query("SELECT school_name, logo FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    ]);
    const markByStudent = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
    const remarksByStudent = new Map<number, Row[]>();
    for (const remark of remarks) {
      const id = Number(remark.student_id);
      const studentRemarks = remarksByStudent.get(id) ?? [];
      studentRemarks.push(remark);
      remarksByStudent.set(id, studentRemarks);
    }

    const students = roster.filter((student) => !studentId || Number(student.id) === studentId).map((student) => {
      const id = Number(student.id);
      const mark = markByStudent.get(id);
      const special = specialMarkStatuses.find((status) => status === mark?.entry_status);
      const obtained = special || mark?.obtained == null ? null : Number(mark.obtained);
      const percentage = obtained !== null && test.maxMarks > 0 ? markPercentage(obtained, test.maxMarks) : null;
      const entryStatus = special ?? (obtained === null ? "Not Entered" : "Entered");
      const visibleRemarks = entryStatus === "Withheld" ? [] : remarksByStudent.get(id) ?? [];
      return {
        studentId: id,
        admissionNo: String(student.admission_no || ""),
        fullName: String(student.full_name || ""),
        rollNumber: String(student.roll_number || ""),
        section: String(student.section || ""),
        gender: String(student.gender || ""),
        dateOfBirth: fmtDate(student.date_of_birth),
        guardianName: String(student.guardian_name || ""),
        obtained, maxMarks: test.maxMarks, percentage, grade: gradeOf(percentage, id), entryStatus,
        ...summarizeTestRemarks(visibleRemarks),
      };
    });
    if (studentId && !students.length) {
      return NextResponse.json({ error: "That student is outside this test roster." }, { status: 404 });
    }

    const logo = String(profile?.logo || "");
    return NextResponse.json({
      test, isOfficial, isDraft: !isOfficial, students,
      school: { name: String(profile?.school_name || "EduFusion School"), logo: /^data:image\/[\w.+-]+(?:;[^,]*)?,/i.test(logo) ? logo : "" },
      verificationCode: isOfficial ? test.testNo + "-V" + test.id + "-" + test.assessmentDate.replaceAll("-", "") : "",
      userRole: user.role,
    });
  } catch (error) {
    console.error("Particular test marksheets GET failed", error);
    return NextResponse.json({ error: "Marksheets could not be loaded." }, { status: 500 });
  }
}

function mapTest(t: Record<string, unknown>) {
  return {
    id: Number(t.id),
    testNo: String(t.test_no || ""),
    name: String(t.name || ""),
    className: String(t.class_name || ""),
    sectionNames: String(t.section_names || ""),
    subjectName: String(t.subject_name || ""),
    maxMarks: Number(t.max_marks) || 0,
    passMarks: Number(t.pass_marks) || 0,
    assessmentDate: fmtDate(t.assessment_date),
    status: String(t.status || ""),
    academicYearName: String(t.academic_year_name || ""),
    term: String(t.term || ""),
    campus: String(t.campus || ""),
  };
}

function fmtDate(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

