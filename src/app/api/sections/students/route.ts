import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type SectionRow = { id: number; classId: number; className: string; name: string; code: string; campus: string; capacity: number };
type StudentRow = { admissionNo: string; name: string; section: string; enrollmentId: number | null; session: string | null };
const idOf = (value: unknown) => { const id = Number(value); return Number.isInteger(id) && id > 0 ? id : 0; };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can manage student sections." }, { status: 403 });
  const sectionId = idOf(new URL(request.url).searchParams.get("sectionId"));
  if (!sectionId) return NextResponse.json({ error: "Choose a section." }, { status: 400 });
  try {
    const [sourceRows] = await db.query(`SELECT s.id,s.class_id AS classId,c.name AS className,s.name,s.code,
      COALESCE(m.campus,'Main Campus') AS campus,s.student_capacity AS capacity
      FROM sections s JOIN classes c ON c.id=s.class_id LEFT JOIN section_management m ON m.section_id=s.id
      WHERE s.id=? AND s.status='Active'`, [sectionId]);
    const source = (sourceRows as SectionRow[])[0];
    if (!source) return NextResponse.json({ error: "Section not found." }, { status: 404 });
    const [studentRows, sectionRows] = await Promise.all([
      db.query(`SELECT st.admission_no AS admissionNo,st.full_name AS name,
        COALESCE(e.section_name,st.section) AS section,e.id AS enrollmentId,e.session_name AS session
        FROM students st LEFT JOIN student_enrollments e ON e.id=(
          SELECT MAX(current_e.id) FROM student_enrollments current_e
          WHERE current_e.admission_no=st.admission_no AND current_e.status='Active')
        WHERE st.status IN ('Active','On Leave') AND st.campus=?
          AND COALESCE(e.class_name,st.grade)=?
        ORDER BY st.full_name,st.admission_no`, [source.campus, source.className]),
      db.query(`SELECT s.id,s.name,s.code FROM sections s
        LEFT JOIN section_management m ON m.section_id=s.id
        WHERE s.class_id=? AND s.status='Active' AND COALESCE(m.campus,'Main Campus')=?
        ORDER BY s.name,s.id`, [source.classId, source.campus]),
    ]);
    return NextResponse.json({ source, students: studentRows[0] as StudentRow[], sections: sectionRows[0] });
  } catch (error) {
    console.error("Section student list failed:", error);
    return NextResponse.json({ error: "Student assignments could not be loaded." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can manage student sections." }, { status: 403 });
  const body = await request.json().catch(() => null) as { admissionNo?: unknown; sectionId?: unknown } | null;
  const admissionNo = typeof body?.admissionNo === "string" ? body.admissionNo.trim().slice(0, 32) : "";
  const sectionId = idOf(body?.sectionId);
  if (!admissionNo || !sectionId) return NextResponse.json({ error: "Choose a student and destination section." }, { status: 400 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [targetRows] = await connection.query(`SELECT s.id,s.class_id AS classId,c.name AS className,s.name,s.code,
      COALESCE(m.campus,'Main Campus') AS campus,s.student_capacity AS capacity
      FROM sections s JOIN classes c ON c.id=s.class_id LEFT JOIN section_management m ON m.section_id=s.id
      WHERE s.id=? AND s.status='Active' AND c.status='Active' FOR UPDATE`, [sectionId]);
    const target = (targetRows as SectionRow[])[0];
    if (!target) throw new Error("Destination section not found.");
    const [studentRows] = await connection.query("SELECT admission_no,grade,section,campus,status FROM students WHERE admission_no=? FOR UPDATE", [admissionNo]);
    const student = (studentRows as { admission_no: string; grade: string; section: string; campus: string; status: string }[])[0];
    if (!student || !["Active", "On Leave"].includes(student.status)) throw new Error("Choose an active student.");
    const [enrollmentRows] = await connection.query(`SELECT id,class_name AS className,section_name AS section,section_id AS sectionId,session_name AS session
      FROM student_enrollments WHERE admission_no=? AND status='Active' ORDER BY id DESC LIMIT 1 FOR UPDATE`, [admissionNo]);
    const enrollment = (enrollmentRows as { id: number; className: string; section: string; sectionId: number | null; session: string }[])[0];
    const currentClass = enrollment?.className || student.grade;
    const oldSection = enrollment?.section || student.section;
    if (currentClass !== target.className || student.campus !== target.campus) throw new Error("Choose a section in the student's current class and campus.");
    if (oldSection === target.name && student.section === target.name && (!enrollment || Number(enrollment.sectionId) === target.id)) { await connection.commit(); return NextResponse.json({ ok: true, unchanged: true }); }
    if (oldSection !== target.name) {
      const [countRows] = await connection.query(`SELECT COUNT(DISTINCT st.admission_no) AS students
        FROM students st LEFT JOIN student_enrollments e ON e.id=(
          SELECT MAX(current_e.id) FROM student_enrollments current_e
          WHERE current_e.admission_no=st.admission_no AND current_e.status='Active')
        WHERE st.status IN ('Active','On Leave') AND st.campus=?
          AND COALESCE(e.class_name,st.grade)=? AND COALESCE(e.section_name,st.section)=?`,
        [target.campus, target.className, target.name]);
      if (Number((countRows as { students: number }[])[0]?.students || 0) >= Number(target.capacity)) throw new Error("Destination section is at capacity.");
    }
    await connection.query("UPDATE students SET grade=?,section=? WHERE admission_no=?", [target.className, target.name, admissionNo]);
    if (enrollment) await connection.query("UPDATE student_enrollments SET class_name=?,section_name=?,section_id=?,campus=? WHERE id=?", [target.className, target.name, target.id, target.campus, enrollment.id]);
    await connection.query(`INSERT INTO section_student_changes (admission_no,class_name,old_section,new_section,session_name,actor)
      VALUES (?,?,?,?,?,?)`, [admissionNo, target.className, oldSection, target.name, enrollment?.session || null, user.name]);
    await connection.commit();
    return NextResponse.json({ ok: true });
  } catch (error) {
    await connection.rollback();
    const message = error instanceof Error ? error.message : "Student section could not be updated.";
    if (/^(Choose|Destination)/.test(message)) return NextResponse.json({ error: message }, { status: 400 });
    console.error("Student section update failed:", error);
    return NextResponse.json({ error: "Student section could not be updated." }, { status: 500 });
  } finally { connection.release(); }
}
