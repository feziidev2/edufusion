import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

const str = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const positiveId = (value: unknown) => { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; };
type Row = { id: number; name: string; code: string; classId: number | null; className: string | null; sectionId: number | null; sectionName: string | null; yearId: number | null; session: string | null; teacherId: number | null; teacher: string | null; requirement: "Compulsory" | "Elective"; weeklyPeriods: number; theory: number; practical: number; total: number; pass: number; status: "Active" | "Inactive"; effectiveDate: string | null; hasHistory: number };

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const selectedCampus = campusFromCookie(request);
  try {
    // Subjects themselves are a shared catalog; the class, section and teacher
    // pickers follow the selected campus (shared classes stay available).
    const [subjects, classes, sections, years, teachers] = await Promise.all([
      db.query(`SELECT s.id,s.name,s.code,m.class_id AS classId,c.name AS className,m.section_id AS sectionId,sec.name AS sectionName,m.academic_year_id AS yearId,y.name AS session,m.teacher_staff_id AS teacherId,
        TRIM(CONCAT(st.first_name,' ',COALESCE(st.last_name,''))) AS teacher,s.requirement,s.weekly_periods AS weeklyPeriods,s.theory_marks AS theory,s.practical_marks AS practical,s.total_marks AS total,s.passing_marks AS pass,s.status,DATE_FORMAT(m.effective_date,'%Y-%m-%d') AS effectiveDate,
        (SELECT COUNT(*) FROM class_subjects cs WHERE cs.subject_id=s.id) AS hasHistory
        FROM subjects s LEFT JOIN subject_catalog_mappings m ON m.subject_id=s.id LEFT JOIN classes c ON c.id=m.class_id LEFT JOIN sections sec ON sec.id=m.section_id LEFT JOIN academic_years y ON y.id=m.academic_year_id LEFT JOIN staff st ON st.id=m.teacher_staff_id ORDER BY s.name,s.id`),
      db.query(`SELECT id,name FROM classes WHERE status='Active' AND archived_at IS NULL
        ${selectedCampus ? "AND (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')),'') IN ('','All Campuses') OR JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')) = ?)" : ""}
        ORDER BY id`, selectedCampus ? [selectedCampus] : []),
      db.query(`SELECT s.id,s.class_id AS classId,s.name,s.code FROM sections s LEFT JOIN section_management m ON m.section_id=s.id
        WHERE s.status='Active' ${selectedCampus ? "AND COALESCE(m.campus,'Main Campus') = ?" : ""}
        ORDER BY s.class_id,s.name`, selectedCampus ? [selectedCampus] : []),
      db.query("SELECT id,name,status FROM academic_years ORDER BY status='Active' DESC,name DESC"),
      db.query(`SELECT s.id,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,s.campus FROM staff s LEFT JOIN departments d ON d.id=s.department_id WHERE s.status NOT IN ('Resigned','Terminated') AND (s.designation REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty' OR d.name REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty')
        ${selectedCampus ? "AND COALESCE(s.campus,'Main Campus') = ?" : ""}
        ORDER BY s.first_name,s.last_name`, selectedCampus ? [selectedCampus] : []),
    ]);
    return NextResponse.json({ selectedCampus, subjects: (subjects[0] as Row[]).map((s) => ({ ...s, id: Number(s.id), classId: s.classId ? Number(s.classId) : null, sectionId: s.sectionId ? Number(s.sectionId) : null, yearId: s.yearId ? Number(s.yearId) : null, teacherId: s.teacherId ? Number(s.teacherId) : null, weeklyPeriods: Number(s.weeklyPeriods), theory: Number(s.theory), practical: Number(s.practical), total: Number(s.total), pass: Number(s.pass), status: s.status === "Active" ? "Active" : "Archived", hasHistory: Number(s.hasHistory) > 0 })), classes: classes[0], sections: sections[0], years: years[0], teachers: teachers[0] });
  } catch (error) {
    console.error("Subject catalog load failed:", error);
    return NextResponse.json({ error: "Subject catalog could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can change subjects." }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid subject data." }, { status: 400 });
  const action = str(body.action, 16) || "save";
  const id = positiveId(body.id);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [oldRows] = id ? await connection.query("SELECT s.*,m.class_id,m.section_id,m.academic_year_id,m.teacher_staff_id,m.effective_date FROM subjects s LEFT JOIN subject_catalog_mappings m ON m.subject_id=s.id WHERE s.id=? FOR UPDATE", [id]) : [[]];
    const previous = (oldRows as Record<string, unknown>[])[0];
    if (id && !previous) throw new Error("Subject not found.");
    if (action === "archive" || action === "restore") {
      if (!id) throw new Error("Subject not found.");
      const status = action === "restore" ? "Active" : "Inactive";
      await connection.query("UPDATE subjects SET status=? WHERE id=?", [status, id]);
      if (previous?.academic_year_id && previous.class_id) {
        const [mapped] = await connection.query("SELECT c.name AS grade,COALESCE(sec.name,'All Sections') AS section FROM classes c LEFT JOIN sections sec ON sec.id=? WHERE c.id=?", [previous.section_id, previous.class_id]);
        const map = (mapped as { grade: string; section: string }[])[0];
        if (map) await connection.query("UPDATE class_subjects SET status=? WHERE subject_id=? AND academic_year_id=? AND grade=? AND section=?", [status, id, previous.academic_year_id, map.grade, map.section]);
      }
      await connection.query("INSERT INTO subject_catalog_changes(subject_id,actor_user_id,action,before_json,after_json,reason) VALUES(?,?,?,?,?,?)", [id, user.id, action, JSON.stringify(previous), JSON.stringify({ status }), action === "archive" ? "Archived from subject catalog" : "Restored to subject catalog"]);
      await connection.commit();
      return NextResponse.json({ id });
    }
    if (action !== "save") throw new Error("Invalid action.");
    const name = str(body.name, 120);
    const code = str(body.code, 32).toUpperCase();
    const classId = positiveId(body.classId);
    const sectionId = body.sectionId ? positiveId(body.sectionId) : null;
    const yearId = positiveId(body.yearId);
    const teacherId = body.teacherId ? positiveId(body.teacherId) : null;
    const requirement = body.requirement === "Elective" ? "Elective" : "Compulsory";
    const nums = [body.weeklyPeriods, body.theory, body.practical, body.total, body.pass].map(Number);
    const [weeklyPeriods, theory, practical, total, pass] = nums;
    const effectiveDate = str(body.effectiveDate, 10);
    if (!name || !/^[A-Z0-9_-]+$/.test(code) || !classId || !yearId || nums.some((n) => !Number.isInteger(n) || n < 0) || weeklyPeriods > 30 || total < 1 || total > 1000 || theory + practical !== total || pass > total || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) throw new Error("Complete the required fields and check that theory plus practical equals total marks.");
    const [[classRows], [yearRows]] = await Promise.all([connection.query("SELECT id FROM classes WHERE id=? AND status='Active' AND archived_at IS NULL", [classId]), connection.query("SELECT id FROM academic_years WHERE id=?", [yearId])]);
    if (!(classRows as unknown[]).length || !(yearRows as unknown[]).length) throw new Error("Choose a valid class and session.");
    if (sectionId) { const [rows] = await connection.query("SELECT id FROM sections WHERE id=? AND class_id=? AND status='Active'", [sectionId, classId]); if (!(rows as unknown[]).length) throw new Error("Choose an active section in the selected class."); }
    if (teacherId) { const [rows] = await connection.query("SELECT s.id FROM staff s LEFT JOIN departments d ON d.id=s.department_id WHERE s.id=? AND s.status NOT IN ('Resigned','Terminated') AND (s.designation REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty' OR d.name REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty')", [teacherId]); if (!(rows as unknown[]).length) throw new Error("Choose an active teacher."); }
    const [duplicates] = await connection.query("SELECT id FROM subjects WHERE code=? AND id<>?", [code, id || 0]);
    if ((duplicates as unknown[]).length) throw new Error("Subject code already exists. Use a unique code.");
    if (previous && (previous.requirement !== requirement || Number(previous.class_id) !== classId || Number(previous.academic_year_id) !== yearId) && !effectiveDate) throw new Error("An effective date is required for mapping or requirement changes.");
    let subjectId = id;
    const subjectType = theory && practical ? "Theory + Practical" : practical ? "Practical" : "Theory";
    if (id) await connection.query("UPDATE subjects SET name=?,code=?,subject_type=?,requirement=?,theory_marks=?,practical_marks=?,total_marks=?,passing_marks=?,weekly_periods=? WHERE id=?", [name, code, subjectType, requirement, theory, practical, total, pass, weeklyPeriods, id]);
    else { const [result] = await connection.query("INSERT INTO subjects(name,code,subject_type,requirement,theory_marks,practical_marks,total_marks,passing_marks,weekly_periods,status) VALUES(?,?,?,?,?,?,?,?,?,'Active')", [name, code, subjectType, requirement, theory, practical, total, pass, weeklyPeriods]); subjectId = (result as { insertId: number }).insertId; }
    if (previous?.academic_year_id && previous.class_id) {
      const [oldMapped] = await connection.query("SELECT c.name AS grade,COALESCE(sec.name,'All Sections') AS section FROM classes c LEFT JOIN sections sec ON sec.id=? WHERE c.id=?", [previous.section_id, previous.class_id]);
      const oldMap = (oldMapped as { grade: string; section: string }[])[0];
      if (oldMap) await connection.query("UPDATE class_subjects SET status='Inactive' WHERE subject_id=? AND academic_year_id=? AND grade=? AND section=?", [subjectId, previous.academic_year_id, oldMap.grade, oldMap.section]);
    }
    const [mappingRows] = await connection.query("SELECT c.name AS grade,COALESCE(sec.name,'All Sections') AS section FROM classes c LEFT JOIN sections sec ON sec.id=? WHERE c.id=?", [sectionId, classId]);
    const mapping = (mappingRows as { grade: string; section: string }[])[0];
    await connection.query("INSERT INTO class_subjects(academic_year_id,grade,section,subject_id,teacher_id,weekly_periods,theory_marks,practical_marks,total_marks,passing_marks,requirement,status) VALUES(?,?,?,?,NULL,?,?,?,?,?,?,'Active') ON DUPLICATE KEY UPDATE weekly_periods=VALUES(weekly_periods),theory_marks=VALUES(theory_marks),practical_marks=VALUES(practical_marks),total_marks=VALUES(total_marks),passing_marks=VALUES(passing_marks),requirement=VALUES(requirement),status='Active'", [yearId, mapping.grade, mapping.section, subjectId, weeklyPeriods, theory, practical, total, pass, requirement]);
    await connection.query("INSERT INTO subject_catalog_mappings(subject_id,class_id,section_id,academic_year_id,teacher_staff_id,effective_date) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE class_id=VALUES(class_id),section_id=VALUES(section_id),academic_year_id=VALUES(academic_year_id),teacher_staff_id=VALUES(teacher_staff_id),effective_date=VALUES(effective_date)", [subjectId, classId, sectionId, yearId, teacherId, effectiveDate]);
    await connection.query("INSERT INTO subject_catalog_changes(subject_id,actor_user_id,action,before_json,after_json,reason) VALUES(?,?,?,?,?,?)", [subjectId, user.id, id ? "update" : "create", previous ? JSON.stringify(previous) : null, JSON.stringify({ name,code,classId,sectionId,yearId,teacherId,requirement,weeklyPeriods,theory,practical,total,pass,effectiveDate }), str(body.reason, 255) || null]);
    await connection.commit();
    return NextResponse.json({ id: subjectId });
  } catch (error) {
    await connection.rollback();
    console.error("Subject catalog save failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Subject could not be saved." }, { status: 400 });
  } finally { connection.release(); }
}
