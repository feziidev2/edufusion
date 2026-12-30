import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

type Row = Record<string, unknown>;
const str = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const positiveId = (value: unknown) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

class InputError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** Lists the selected campus's curricula with their topics, plus the pickers for the editor. */
export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const selectedCampus = campusFromCookie(request);
  try {
    const classParams: string[] = selectedCampus ? [selectedCampus] : [];
    const curriculumParams: string[] = selectedCampus ? [selectedCampus] : [];
    const topicParams: string[] = selectedCampus ? [selectedCampus] : [];
    const [campuses, years, classes, subjects, curricula, topics] = await Promise.all([
      db.query("SELECT name FROM campuses WHERE status='Active' ORDER BY sort_order, name"),
      db.query("SELECT id,name,status FROM academic_years ORDER BY status='Active' DESC, id DESC"),
      db.query(
        `SELECT id,name,code FROM classes WHERE status='Active' AND archived_at IS NULL
          ${selectedCampus ? "AND (JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')) IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')) IN ('','All Campuses') OR JSON_UNQUOTE(JSON_EXTRACT(management_details,'$.campus')) = ?)" : ""}
          ORDER BY id`,
        classParams,
      ),
      db.query("SELECT id,name,code FROM subjects WHERE status='Active' ORDER BY name"),
      db.query(
        `SELECT c.id, c.campus, c.academic_session_id AS yearId, y.name AS session, c.class_id AS classId, cl.name AS className,
          c.subject_id AS subjectId, s.name AS subjectName, s.code AS subjectCode, c.curriculum_title AS title, c.description, c.status,
          (SELECT COUNT(*) FROM curriculum_topics t WHERE t.curriculum_id = c.id) AS topicCount,
          (SELECT COUNT(*) FROM curriculum_topics t WHERE t.curriculum_id = c.id AND t.status = 'Active') AS activeTopicCount
        FROM curriculum c
        JOIN academic_years y ON y.id = c.academic_session_id
        JOIN classes cl ON cl.id = c.class_id
        JOIN subjects s ON s.id = c.subject_id
        ${selectedCampus ? "WHERE c.campus = ?" : ""}
        ORDER BY c.campus, y.id DESC, cl.id, s.name`,
        curriculumParams,
      ),
      db.query(
        `SELECT t.id, t.curriculum_id AS curriculumId, t.chapter_number AS chapterNumber, t.chapter_title AS chapterTitle,
          t.topic_title AS topicTitle, t.description, t.learning_objectives AS objectives, t.estimated_classes AS estimatedClasses, t.status
        FROM curriculum_topics t
        JOIN curriculum c ON c.id = t.curriculum_id
        ${selectedCampus ? "WHERE c.campus = ?" : ""}
        ORDER BY t.curriculum_id, t.chapter_number, t.id`,
        topicParams,
      ),
    ]);
    return NextResponse.json({
      selectedCampus,
      campuses: (campuses[0] as Row[]).map((row) => String(row.name)),
      years: (years[0] as Row[]).map((row) => ({ id: Number(row.id), name: String(row.name), status: String(row.status) })),
      classes: (classes[0] as Row[]).map((row) => ({ id: Number(row.id), name: String(row.name), code: String(row.code ?? "") })),
      subjects: (subjects[0] as Row[]).map((row) => ({ id: Number(row.id), name: String(row.name), code: String(row.code ?? "") })),
      curricula: (curricula[0] as Row[]).map((row) => ({
        id: Number(row.id),
        campus: String(row.campus ?? "Main Campus"),
        yearId: Number(row.yearId),
        session: String(row.session),
        classId: Number(row.classId),
        className: String(row.className),
        subjectId: Number(row.subjectId),
        subjectName: String(row.subjectName),
        subjectCode: String(row.subjectCode ?? ""),
        title: String(row.title),
        description: String(row.description ?? ""),
        status: row.status === "Active" ? "Active" : "Inactive",
        topicCount: Number(row.topicCount),
        activeTopicCount: Number(row.activeTopicCount),
      })),
      topics: (topics[0] as Row[]).map((row) => ({
        id: Number(row.id),
        curriculumId: Number(row.curriculumId),
        chapterNumber: Number(row.chapterNumber),
        chapterTitle: String(row.chapterTitle),
        topicTitle: String(row.topicTitle),
        description: String(row.description ?? ""),
        objectives: String(row.objectives ?? ""),
        estimatedClasses: Number(row.estimatedClasses ?? 1),
        status: row.status === "Active" ? "Active" : "Inactive",
      })),
    });
  } catch (error) {
    console.error("Curriculum load failed:", error);
    return NextResponse.json({ error: "The syllabus could not be loaded." }, { status: 500 });
  }
}

/** Creates and edits curricula and topics. Only administrators may write. */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can change the syllabus." }, { status: 403 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid syllabus data." }, { status: 400 });

  const selectedCampus = campusFromCookie(request);
  const action = str(body.action, 24);
  const id = positiveId(body.id);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const rows = async (sql: string, params: unknown[] = []) => {
      const [result] = await connection.query<RowDataPacket[]>(sql, params);
      return result as unknown as Row[];
    };
    const exec = async (sql: string, params: unknown[] = []) => {
      const [result] = await connection.query<ResultSetHeader>(sql, params);
      return result;
    };

    if (action === "save-curriculum") {
      const yearId = positiveId(body.yearId);
      const classId = positiveId(body.classId);
      const subjectId = positiveId(body.subjectId);
      const title = str(body.title, 160);
      const description = str(body.description, 500);
      if (!yearId || !classId || !subjectId) throw new InputError("Choose session, class and subject.");
      if (!title) throw new InputError("Enter a curriculum title.");
      const [year] = await rows("SELECT id FROM academic_years WHERE id = ? LIMIT 1", [yearId]);
      const [klass] = await rows("SELECT id FROM classes WHERE id = ? AND status = 'Active' AND archived_at IS NULL LIMIT 1", [classId]);
      const [subject] = await rows("SELECT id FROM subjects WHERE id = ? LIMIT 1", [subjectId]);
      if (!year) throw new InputError("Choose a valid academic session.");
      if (!klass) throw new InputError("Choose an active class.");
      if (!subject) throw new InputError("Choose a valid subject.");

      const [existing] = id ? await rows("SELECT id, campus FROM curriculum WHERE id = ? LIMIT 1 FOR UPDATE", [id]) : [];
      if (id && !existing) throw new InputError("That syllabus no longer exists.");
      const existingCampus = existing ? String(existing.campus ?? "Main Campus") : "";
      if (id && selectedCampus && existingCampus !== selectedCampus) {
        throw new InputError(`Switch to the ${existingCampus} campus to edit this syllabus.`);
      }
      const campus = selectedCampus || str(body.campus, 100) || existingCampus || "Main Campus";
      if (!existing || campus !== existingCampus) {
        const [campusRow] = await rows("SELECT name FROM campuses WHERE name = ? AND status = 'Active' LIMIT 1", [campus]);
        if (!campusRow) throw new InputError("Choose an active campus for this syllabus.");
      }
      const [duplicate] = await rows(
        "SELECT id FROM curriculum WHERE academic_session_id = ? AND class_id = ? AND subject_id = ? AND campus = ? AND id <> ? LIMIT 1",
        [yearId, classId, subjectId, campus, id ?? 0],
      );
      if (duplicate) throw new InputError(`This class and subject already have a syllabus in ${campus} for that session.`);
      let curriculumId: number;
      if (id) {
        const result = await exec(
          "UPDATE curriculum SET academic_session_id = ?, class_id = ?, subject_id = ?, campus = ?, curriculum_title = ?, description = ? WHERE id = ?",
          [yearId, classId, subjectId, campus, title, description || null, id],
        );
        if (!result.affectedRows) throw new InputError("That syllabus no longer exists.");
        curriculumId = id;
      } else {
        const result = await exec(
          "INSERT INTO curriculum (academic_session_id, class_id, subject_id, campus, curriculum_title, description, status) VALUES (?,?,?,?,?,?,'Active')",
          [yearId, classId, subjectId, campus, title, description || null],
        );
        curriculumId = Number(result.insertId);
      }
      await connection.commit();
      return NextResponse.json({ id: curriculumId, campus });
    }

    if (action === "save-topic") {
      const curriculumId = positiveId(body.curriculumId);
      const chapterNumber = Number(body.chapterNumber);
      const chapterTitle = str(body.chapterTitle, 160);
      const topicTitle = str(body.topicTitle, 160);
      const description = str(body.description, 500);
      const objectives = str(body.objectives, 2000);
      const estimatedClasses = Math.min(200, Math.max(1, Math.round(Number(body.estimatedClasses) || 1)));
      if (!curriculumId) throw new InputError("Choose the syllabus this topic belongs to.");
      if (!Number.isInteger(chapterNumber) || chapterNumber < 1 || chapterNumber > 999) throw new InputError("Chapter number must be between 1 and 999.");
      if (!chapterTitle) throw new InputError("Enter a chapter title.");
      if (!topicTitle) throw new InputError("Enter a topic title.");
      const [curriculum] = await rows("SELECT id, campus FROM curriculum WHERE id = ? LIMIT 1", [curriculumId]);
      if (!curriculum) throw new InputError("That syllabus no longer exists.");
      if (selectedCampus && String(curriculum.campus ?? "Main Campus") !== selectedCampus) {
        throw new InputError(`Switch to the ${String(curriculum.campus ?? "Main Campus")} campus to change this syllabus.`);
      }
      const [duplicate] = await rows(
        "SELECT id FROM curriculum_topics WHERE curriculum_id = ? AND chapter_number = ? AND topic_title = ? AND id <> ? LIMIT 1",
        [curriculumId, chapterNumber, topicTitle, id ?? 0],
      );
      if (duplicate) throw new InputError("This chapter already has a topic with that title.");
      let topicId: number;
      if (id) {
        const result = await exec(
          "UPDATE curriculum_topics SET curriculum_id = ?, chapter_number = ?, chapter_title = ?, topic_title = ?, description = ?, learning_objectives = ?, estimated_classes = ? WHERE id = ?",
          [curriculumId, chapterNumber, chapterTitle, topicTitle, description || null, objectives || null, estimatedClasses, id],
        );
        if (!result.affectedRows) throw new InputError("That topic no longer exists.");
        topicId = id;
      } else {
        const result = await exec(
          "INSERT INTO curriculum_topics (curriculum_id, chapter_number, chapter_title, topic_title, description, learning_objectives, estimated_classes, status) VALUES (?,?,?,?,?,?,?,'Active')",
          [curriculumId, chapterNumber, chapterTitle, topicTitle, description || null, objectives || null, estimatedClasses],
        );
        topicId = Number(result.insertId);
      }
      await connection.commit();
      return NextResponse.json({ id: topicId });
    }

    if (action === "toggle-curriculum" || action === "toggle-topic") {
      if (!id) throw new InputError("Choose a record first.");
      let current: Row | undefined;
      if (action === "toggle-curriculum") {
        [current] = await rows("SELECT id, status, campus FROM curriculum WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
      } else {
        [current] = await rows("SELECT t.id, t.status, c.campus FROM curriculum_topics t JOIN curriculum c ON c.id = t.curriculum_id WHERE t.id = ? LIMIT 1 FOR UPDATE", [id]);
      }
      if (!current) throw new InputError("That record no longer exists.");
      if (selectedCampus && String(current.campus ?? "Main Campus") !== selectedCampus) {
        throw new InputError(`Switch to the ${String(current.campus ?? "Main Campus")} campus to change this syllabus.`);
      }
      const table = action === "toggle-curriculum" ? "curriculum" : "curriculum_topics";
      const nextStatus = current.status === "Active" ? "Inactive" : "Active";
      await exec(`UPDATE ${table} SET status = ? WHERE id = ?`, [nextStatus, id]);
      await connection.commit();
      return NextResponse.json({ id, status: nextStatus });
    }

    if (action === "delete-topic" || action === "delete-curriculum") {
      if (!id) throw new InputError("Choose a record first.");
      let current: Row | undefined;
      if (action === "delete-curriculum") {
        [current] = await rows("SELECT id, campus FROM curriculum WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
      } else {
        [current] = await rows("SELECT t.id, c.campus FROM curriculum_topics t JOIN curriculum c ON c.id = t.curriculum_id WHERE t.id = ? LIMIT 1 FOR UPDATE", [id]);
      }
      if (!current) throw new InputError("That record no longer exists.");
      if (selectedCampus && String(current.campus ?? "Main Campus") !== selectedCampus) {
        throw new InputError(`Switch to the ${String(current.campus ?? "Main Campus")} campus to delete this syllabus.`);
      }
      const table = action === "delete-curriculum" ? "curriculum" : "curriculum_topics";
      const result = await exec(`DELETE FROM ${table} WHERE id = ?`, [id]);
      if (!result.affectedRows) throw new InputError("That record no longer exists.");
      await connection.commit();
      return NextResponse.json({ id });
    }

    throw new InputError("Unknown action.");
  } catch (error) {
    await connection.rollback();
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Curriculum save failed:", error);
    return NextResponse.json({ error: "The syllabus could not be saved." }, { status: 500 });
  } finally {
    connection.release();
  }
}
