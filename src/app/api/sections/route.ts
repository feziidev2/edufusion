import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

type SectionRow = { id: number; classId: number; className: string; code: string; session: string | null; campus: string | null; capacity: number; teacherId: number | null; teacher: string | null; room: string | null; shift: string | null; students: number; pastStudents: number; linkedEnrollments: number };
type ClassRow = { id: number; name: string; campus: string };
type TeacherRow = { id: number; firstName: string; lastName: string; designation: string; departmentName: string; campus: string };
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const idOf = (value: unknown) => { const id = Number(value); return Number.isInteger(id) && id > 0 ? id : 0; };
const activeSessionSql = "(SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1)";
// Match Student Information: current active enrollment wins over the legacy
// students.grade/section fields. Promotion can leave section_id pointing to
// an old section, so occupancy must use the displayed class and section names.
const currentRosterSql = `(SELECT COUNT(DISTINCT st.admission_no)
  FROM students st LEFT JOIN student_enrollments e
    ON e.admission_no=st.admission_no AND e.status='Active'
  WHERE st.status IN ('Active','On Leave')
    AND COALESCE(e.class_name,st.grade)=c.name
    AND COALESCE(e.section_name,st.section)=s.name
    AND COALESCE(st.campus,'Main Campus')=COALESCE(m.campus,'Main Campus'))`;
const pastRosterSql = `(SELECT COUNT(DISTINCT e.admission_no)
  FROM student_enrollments e JOIN students st ON st.admission_no=e.admission_no
  WHERE e.status='Completed' AND st.status IN ('Active','On Leave')
    AND e.class_name=c.name AND e.section_name=s.name
    AND e.session_name=COALESCE(m.session_name,${activeSessionSql})
    AND COALESCE(e.campus,st.campus,'Main Campus')=COALESCE(m.campus,'Main Campus'))`;

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const selectedCampus = campusFromCookie(request);
  try {
    // Sections without a campus in section_management are legacy records that
    // belong to Main Campus. With a campus selected only that campus's
    // sections, classes, and teachers are listed.
    const [sectionRows, classRows, teacherRows, campusRows, sessionRows] = await Promise.all([
      db.query(`SELECT s.id,s.class_id AS classId,c.name AS className,s.code,
                       m.session_name AS session,m.campus,s.student_capacity AS capacity,
                       m.teacher_staff_id AS teacherId,TRIM(CONCAT(t.first_name,' ',COALESCE(t.last_name,''))) AS teacher,
                       s.room_number AS room,m.shift_name AS shift,
                       ${currentRosterSql} AS students,
                       ${pastRosterSql} AS pastStudents,
                       (SELECT COUNT(*) FROM student_enrollments ref WHERE ref.section_id=s.id) AS linkedEnrollments
                FROM sections s JOIN classes c ON c.id=s.class_id
                LEFT JOIN section_management m ON m.section_id=s.id
                LEFT JOIN staff t ON t.id=m.teacher_staff_id
                WHERE s.status='Active' AND c.status='Active' AND c.archived_at IS NULL
                  ${selectedCampus ? "AND COALESCE(m.campus,'Main Campus') = ?" : ""}
                ORDER BY c.id,s.name,s.id`, selectedCampus ? [selectedCampus] : []),
      db.query(`SELECT id,name,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')),'All Campuses') AS campus FROM classes WHERE status='Active' AND archived_at IS NULL
                ${selectedCampus ? "AND (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')),'') IN ('','All Campuses') OR JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')) = ?)" : ""}
                ORDER BY id`, selectedCampus ? [selectedCampus] : []),
      db.query(`SELECT s.id,s.first_name AS firstName,COALESCE(s.last_name,'') AS lastName,s.designation,COALESCE(d.name,'') AS departmentName,s.campus
                FROM staff s LEFT JOIN departments d ON d.id=s.department_id
                WHERE s.status NOT IN ('Resigned','Terminated')
                  AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='staff' AND r.record_id=s.id AND r.restored_at IS NULL)
                  ${selectedCampus ? "AND COALESCE(s.campus,'Main Campus') = ?" : ""}
                ORDER BY s.first_name,s.last_name`, selectedCampus ? [selectedCampus] : []),
      db.query("SELECT name FROM campuses WHERE status='Active' ORDER BY sort_order,name"),
      db.query("SELECT name,status FROM academic_years ORDER BY status='Active' DESC,name DESC"),
    ]);
    const sessions = sessionRows[0] as { name: string; status: string }[];
    const activeSession = sessions.find((row) => row.status === "Active")?.name || sessions[0]?.name || "";
    const sections = (sectionRows[0] as SectionRow[]).map((row) => ({
      ...row, id: Number(row.id), classId: Number(row.classId), capacity: Number(row.capacity),
      teacherId: row.teacherId ? Number(row.teacherId) : null,
      students: Number(row.students), pastStudents: Number(row.pastStudents), linkedEnrollments: Number(row.linkedEnrollments), session: row.session || activeSession,
      campus: row.campus || "Main Campus", teacher: row.teacher || "", room: row.room || "", shift: row.shift || "Morning",
    }));
    const teachers = (teacherRows[0] as TeacherRow[]).filter((row) => /teacher|instructor|lecturer|professor|faculty/i.test(`${row.designation} ${row.departmentName}`));
    return NextResponse.json({ selectedCampus, sections, classes: classRows[0] as ClassRow[], teachers, campuses: (campusRows[0] as { name: string }[]).map((row) => row.name), sessions: sessions.map((row) => row.name), activeSession });
  } catch (error) {
    console.error("Sections load failed:", error);
    return NextResponse.json({ error: "Sections could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can change sections." }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const id = body?.id ? idOf(body.id) : 0;
  const classId = idOf(body?.classId);
  const code = clean(body?.code, 32).toUpperCase();
  const name = code.split("-").at(-1) || "";
  const session = clean(body?.session, 32);
  const selectedCampus = campusFromCookie(request);
  const requestedCampus = clean(body?.campus, 100);
  if (selectedCampus && requestedCampus && requestedCampus !== selectedCampus)
    return NextResponse.json({ error: `Switch to the ${requestedCampus} campus to change this section.` }, { status: 400 });
  const campus = selectedCampus || requestedCampus;
  const shift = clean(body?.shift, 20);
  const room = clean(body?.room, 32);
  const capacity = Number(body?.capacity);
  const teacherId = body?.teacherId === null || body?.teacherId === "" ? null : idOf(body?.teacherId);
  if (!body || (body.id && !id) || !classId || !/^[A-Z0-9_-]+$/.test(code) || !name || !session || !campus || !["Morning", "Afternoon", "Evening"].includes(shift) || !Number.isInteger(capacity) || capacity < 1 || capacity > 9999 || teacherId === 0)
    return NextResponse.json({ error: "Choose a class, section code, session, campus, and valid capacity." }, { status: 400 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [classes] = await connection.query("SELECT id FROM classes WHERE id=? AND status='Active' AND archived_at IS NULL", [classId]);
    if (!(classes as { id: number }[]).length) throw new Error("Choose an active class.");
    const [years] = await connection.query("SELECT name FROM academic_years WHERE name=?", [session]);
    const [campuses] = await connection.query("SELECT name FROM campuses WHERE name=? AND status='Active'", [campus]);
    if (!(years as { name: string }[]).length || !(campuses as { name: string }[]).length) throw new Error("Choose a valid session and campus.");
    if (teacherId) {
      const [teachers] = await connection.query("SELECT s.id,s.designation,s.campus,COALESCE(d.name,'') AS departmentName FROM staff s LEFT JOIN departments d ON d.id=s.department_id WHERE s.id=? AND s.status NOT IN ('Resigned','Terminated')", [teacherId]);
      const teacher = (teachers as { id: number; designation: string; campus: string; departmentName: string }[])[0];
      if (!teacher || !/teacher|instructor|lecturer|professor|faculty/i.test(`${teacher.designation} ${teacher.departmentName}`) || teacher.campus !== campus) throw new Error("Choose an active teacher from this campus.");
    }
    let sectionId = id;
    if (id) {
      const [existing] = await connection.query(`SELECT s.id,s.name,s.class_id AS classId,m.session_name AS session,m.campus,
        ${currentRosterSql} AS students,
        (SELECT COUNT(*) FROM student_enrollments ref WHERE ref.section_id=s.id) AS linkedEnrollments
        FROM sections s JOIN classes c ON c.id=s.class_id LEFT JOIN section_management m ON m.section_id=s.id
        WHERE s.id=? AND s.status='Active' FOR UPDATE`, [id]);
      const row = (existing as { id: number; name: string; classId: number; session: string | null; campus: string | null; students: number; linkedEnrollments: number }[])[0];
      if (!row) throw new Error("Section not found.");
      if (selectedCampus && (row.campus || "Main Campus") !== selectedCampus) throw new Error(`Switch to the ${row.campus || "Main Campus"} campus to change this section.`);
      if (Number(row.students) > capacity) throw new Error("Capacity cannot be below the active roster.");
      if ((Number(row.linkedEnrollments) > 0 || Number(row.students) > 0) && (Number(row.classId) !== classId || row.name !== name || (row.session && row.session !== session) || (row.campus && row.campus !== campus))) throw new Error("Move current students and review enrollment history before changing class, section name, session, or campus.");
      await connection.query("UPDATE sections SET class_id=?,name=?,code=?,room_number=?,student_capacity=? WHERE id=?", [classId, name, code, room || null, capacity, id]);
    } else {
      const [result] = await connection.query("INSERT INTO sections (class_id,name,code,room_number,student_capacity) VALUES (?,?,?,?,?)", [classId, name, code, room || null, capacity]);
      sectionId = Number((result as { insertId: number }).insertId);
    }
    await connection.query(`INSERT INTO section_management (section_id,session_name,campus,shift_name,teacher_staff_id) VALUES (?,?,?,?,?)
      ON DUPLICATE KEY UPDATE session_name=VALUES(session_name),campus=VALUES(campus),shift_name=VALUES(shift_name),teacher_staff_id=VALUES(teacher_staff_id)`, [sectionId, session, campus, shift, teacherId]);
    await connection.commit();
    return NextResponse.json({ id: sectionId });
  } catch (error) {
    await connection.rollback();
    const code = (error as { code?: string }).code;
    const message = error instanceof Error ? error.message : "Section could not be saved.";
    if (code === "ER_DUP_ENTRY") return NextResponse.json({ error: "This section code or name already exists for the class." }, { status: 409 });
    if (/^(Choose|Section not found|Capacity|Move enrolled|Switch to)/.test(message)) return NextResponse.json({ error: message }, { status: 400 });
    console.error("Section save failed:", error);
    return NextResponse.json({ error: "Section could not be saved." }, { status: 500 });
  } finally { connection.release(); }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can delete sections." }, { status: 403 });
  const body = await request.json().catch(() => null) as { id?: unknown } | null;
  const id = idOf(body?.id);
  if (!id) return NextResponse.json({ error: "Choose a valid section." }, { status: 400 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const selectedCampus = campusFromCookie(request);
    const [rows] = await connection.query(`SELECT s.id,m.campus,${currentRosterSql} AS students,
      (SELECT COUNT(*) FROM student_enrollments ref WHERE ref.section_id=s.id) AS linkedEnrollments
      FROM sections s JOIN classes c ON c.id=s.class_id LEFT JOIN section_management m ON m.section_id=s.id
      WHERE s.id=? AND s.status='Active' FOR UPDATE`, [id]);
    const section = (rows as { id: number; students: number; linkedEnrollments: number; campus: string | null }[])[0];
    if (!section) { await connection.rollback(); return NextResponse.json({ error: "Section not found." }, { status: 404 }); }
    if (selectedCampus && (section.campus || "Main Campus") !== selectedCampus) { await connection.rollback(); return NextResponse.json({ error: `Switch to the ${section.campus || "Main Campus"} campus to delete this section.` }, { status: 400 }); }
    if (Number(section.students) > 0) { await connection.rollback(); return NextResponse.json({ error: "Move current students to another section before deleting this one." }, { status: 409 }); }
    await connection.query("UPDATE sections SET status='Inactive' WHERE id=?", [id]);
    await connection.commit();
    return NextResponse.json({ id });
  } catch (error) {
    await connection.rollback();
    console.error("Section delete failed:", error);
    return NextResponse.json({ error: "Section could not be deleted." }, { status: 500 });
  } finally { connection.release(); }
}
