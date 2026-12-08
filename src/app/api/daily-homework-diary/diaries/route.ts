import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import type { ExamRow } from "@/lib/exam-workflow";
import type { SessionUser } from "@/lib/session";
import type { DiaryRecord } from "@/lib/diary-sms";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, values = []) => db.query(sql, values).then(([rows]) => rows as ExamRow[]);

const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const clock = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Karachi" });
const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const date = (value: unknown) => (value instanceof Date ? day.format(value) : String(value || "").slice(0, 10));
const stamp = (value: unknown) => (value instanceof Date ? clock.format(value) : String(value || ""));
const admin = (user: SessionUser) => user.role === "admin";

class DiaryError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
  if (error instanceof DiaryError) return json({ error: error.message }, error.status);
  console.error("Homework diary operation failed", error instanceof Error ? error.name : "Unknown error");
  return json({ error: "The diary operation could not be completed." }, 500);
}

type Draft = {
  diaryDate: string;
  className: string;
  sectionName: string;
  subjectName: string;
  topic: string;
  classwork: string;
  homework: string;
  dueDate: string;
  instructions: string;
  attachmentName: string;
};

function readDraft(body: Record<string, unknown>): Draft {
  const draft: Draft = {
    diaryDate: clean(body.diaryDate),
    className: clean(body.className),
    sectionName: clean(body.sectionName),
    subjectName: clean(body.subjectName),
    topic: clean(body.topic),
    classwork: clean(body.classwork),
    homework: clean(body.homework),
    dueDate: clean(body.dueDate),
    instructions: clean(body.instructions),
    attachmentName: clean(body.attachmentName),
  };
  const parsed = new Date(draft.diaryDate + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.diaryDate) || !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== draft.diaryDate) throw new DiaryError("Enter a valid diary date.");
  if (!draft.className || !draft.sectionName || !draft.subjectName) throw new DiaryError("Choose the class, section and subject.");
  if (!draft.topic || draft.topic.length > 160) throw new DiaryError("Enter the topic (up to 160 characters).");
  if (!draft.homework || draft.homework.length > 2000) throw new DiaryError("Enter the homework (up to 2000 characters).");
  if (draft.classwork.length > 2000 || draft.instructions.length > 2000) throw new DiaryError("Classwork and instructions are limited to 2000 characters.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.dueDate)) throw new DiaryError("Enter a due date for the homework.");
  if (draft.dueDate < draft.diaryDate) throw new DiaryError("The due date cannot be earlier than the diary date.");
  if (draft.attachmentName.length > 160) throw new DiaryError("Attachment name is limited to 160 characters.");
  return draft;
}

function record(row: ExamRow): DiaryRecord {
  return {
    id: Number(row.id),
    diaryNo: String(row.diary_no),
    diaryDate: date(row.diary_date),
    className: String(row.class_name),
    sectionName: String(row.section_name),
    subjectName: String(row.subject_name),
    topic: String(row.topic),
    classwork: String(row.classwork || ""),
    homework: String(row.homework || ""),
    dueDate: date(row.due_date),
    instructions: String(row.instructions || ""),
    attachmentName: String(row.attachment_name || ""),
    status: row.status as DiaryRecord["status"],
    publishedAt: stamp(row.published_at),
    revisedAt: stamp(row.revised_at),
    revision: Number(row.revision),
    createdBy: String(row.created_by || ""),
  };
}

async function staffFor(user: SessionUser) {
  if (admin(user)) return null;
  const [row] = await query("SELECT id FROM staff WHERE email = ? LIMIT 1", [user.email]);
  return row ? Number(row.id) : -1;
}

/** Class / section / subject the signed-in teacher is allowed to write for. */
async function catalog(user: SessionUser) {
  const staffId = await staffFor(user);
  const assignments = staffId && staffId > 0
    ? await query("SELECT class_name, section_name, subject_name FROM staff_teaching_assignments WHERE staff_id = ? AND active = 1", [staffId])
    : [];
  const classes = await query("SELECT name FROM classes WHERE status = 'Active' ORDER BY id");
  const sections = await query("SELECT c.name AS class_name, s.name AS section_name FROM sections s JOIN classes c ON c.id = s.class_id WHERE s.status = 'Active' ORDER BY c.id, s.name");
  const subjects = await query("SELECT name FROM subjects WHERE status = 'Active' ORDER BY id");
  return {
    classes: classes.map((row) => String(row.name)),
    sections: sections.map((row) => ({ className: String(row.class_name), sectionName: String(row.section_name) })),
    subjects: subjects.map((row) => String(row.name)),
    assignments: assignments.map((row) => ({
      className: String(row.class_name), sectionName: String(row.section_name || ""), subjectName: String(row.subject_name),
    })),
    staffId,
  };
}

async function assertMayWrite(user: SessionUser, draft: Draft) {
  const staffId = await staffFor(user);
  if (!staffId || staffId < 0) return; // administrators may cover every class
  const [row] = await query(
    "SELECT id FROM staff_teaching_assignments WHERE staff_id = ? AND active = 1 AND class_name = ? AND subject_name = ?" +
    " AND (section_name = '' OR section_name = ?) LIMIT 1",
    [staffId, draft.className, draft.subjectName, draft.sectionName]);
  if (!row) throw new DiaryError("You can only write a diary for your assigned class and subject.", 403);
}

async function getRow(q: Query, id: number, user: SessionUser) {
  const [row] = await q("SELECT * FROM homework_diaries WHERE id = ?", [id]);
  if (!row) throw new DiaryError("The diary is unavailable.", 404);
  const staffId = await staffFor(user);
  if (!admin(user) && staffId !== -1 && Number(row.created_by_id) !== user.id) {
    const [own] = await q("SELECT id FROM homework_diaries WHERE id = ? AND created_by_id = ?", [id, user.id]);
    if (!own) throw new DiaryError("The diary is unavailable in this scope.", 404);
  }
  return row;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  const campus = campusFromCookie(request);
  try {
    const params = new URL(request.url).searchParams;
    if (params.has("id")) {
      const id = Number(params.get("id"));
      if (!Number.isSafeInteger(id) || id <= 0) throw new DiaryError("Choose a diary.");
      const row = await getRow(query, id, user);
      const events = await query("SELECT id, event, actor, note, occurred_at FROM homework_diary_events WHERE diary_id = ? ORDER BY id DESC", [id]);
      return json({
        diary: record(row),
        history: events.map((event) => ({
          id: Number(event.id), event: String(event.event), actor: String(event.actor), note: String(event.note || ""),
          occurred: stamp(event.occurred_at),
        })),
      });
    }
    const where = admin(user) ? "" : " WHERE d.created_by_id = ?";
    const params2 = admin(user) ? [] : [user.id];
    const rows = await query("SELECT d.* FROM homework_diaries d" + where + " ORDER BY d.diary_date DESC, d.id DESC LIMIT 200", params2);
    const today = day.format(new Date());
    return json({ diaries: rows.map(record), catalog: await catalog(user), today, campus: campus || "All Campuses" });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Enter a valid diary action." }, 400);
  const action = clean(body.action);
  const id = Number(body.id || 0);
  if (!["save", "publish", "revise"].includes(action)) return json({ error: "Choose a valid diary action." }, 400);
  const actor = user.name || user.email;
  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const q: Query = (sql, values) => connection.query(sql, values).then(([rows]) => rows as ExamRow[]);
      const log = (diary: number, event: string, note = "") =>
        q("INSERT INTO homework_diary_events (diary_id, event, actor, note) VALUES (?, ?, ?, ?)", [diary, event, actor, note]);
      const draft = readDraft(body);
      await assertMayWrite(user, draft);
      let diaryId = id;
      if (action === "publish" || action === "revise") {
        if (!Number.isSafeInteger(id) || id <= 0) throw new DiaryError("Choose a diary to publish.");
        const row = await getRow(q, id, user);
        if (action === "publish" && row.status !== "Draft") throw new DiaryError("This diary is already published.", 409);
        if (action === "revise" && row.status !== "Published") throw new DiaryError("Only a published diary can be revised.", 409);
        const columns = "class_name=?, section_name=?, subject_name=?, topic=?, classwork=?, homework=?, due_date=?, instructions=?, attachment_name=?, revision=revision+1";
        const values = [draft.className, draft.sectionName, draft.subjectName, draft.topic, draft.classwork, draft.homework,
          draft.dueDate, draft.instructions, draft.attachmentName];
        if (action === "publish") {
          await q("UPDATE homework_diaries SET " + columns + ", status='Published', published_at=NOW() WHERE id=?", [...values, id]);
          await log(id, "Diary published to the student and parent feed");
        } else {
          await q("UPDATE homework_diaries SET " + columns + ", revised_at=NOW() WHERE id=?", [...values, id]);
          await log(id, "Published diary revised", "Revision keeps the original publish time");
        }
      } else {
        const existing = id ? await getRow(q, id, user) : undefined;
        if (existing && existing.status !== "Draft") throw new DiaryError("Reopen or revise a published diary instead of editing it.", 409);
        if (existing) {
          await q("UPDATE homework_diaries SET class_name=?, section_name=?, subject_name=?, topic=?, classwork=?, homework=?, due_date=?, instructions=?, attachment_name=?, revision=revision+1 WHERE id=?",
            [draft.className, draft.sectionName, draft.subjectName, draft.topic, draft.classwork, draft.homework, draft.dueDate,
              draft.instructions, draft.attachmentName, id]);
          diaryId = id;
          await log(id, "Draft updated");
        } else {
          const [slot] = await q("SELECT id FROM homework_diaries WHERE diary_date=? AND class_name=? AND section_name=? AND subject_name=?",
            [draft.diaryDate, draft.className, draft.sectionName, draft.subjectName]);
          if (slot) throw new DiaryError("A diary already exists for this class, section, subject and date.", 409);
          const year = draft.diaryDate.slice(0, 4);
          const diaryNo = `HD-${year}-${String(Date.now()).slice(-6)}`;
          const [result] = await connection.query(
            "INSERT INTO homework_diaries SET diary_no=?, diary_date=?, class_name=?, section_name=?, subject_name=?, topic=?, classwork=?, homework=?, due_date=?, instructions=?, attachment_name=?, status='Draft', created_by=?, created_by_id=?",
            [diaryNo, draft.diaryDate, draft.className, draft.sectionName, draft.subjectName, draft.topic, draft.classwork,
              draft.homework, draft.dueDate, draft.instructions, draft.attachmentName, actor, user.id]);
          diaryId = (result as { insertId: number }).insertId;
          await log(diaryId, "Draft created");
        }
      }
      const [saved] = await q("SELECT * FROM homework_diaries WHERE id = ?", [diaryId]);
      await connection.commit();
      return json({ diary: record(saved) });
    } finally {
      try { await connection.rollback(); connection.release(); } catch { connection.destroy(); }
    }
  } catch (error) { return failure(error); }
}
