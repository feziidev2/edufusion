import { NextResponse } from "next/server";
import { getSessionUserFrom } from "@/lib/auth";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { removeStoredFile } from "@/lib/campus-storage";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { verifyLiveTicket } from "@/lib/live-ticket";

/**
 * Live classes for the LMS course studio.
 *
 * A class is scheduled against a course, a class and a teacher, with a start
 * time, a duration and a meeting link. Status moves Scheduled → Live →
 * Completed, and a class can be cancelled — the history is kept so the studio
 * can show what happened, never silently dropped.
 */

const STATUSES = ["Scheduled", "Live", "Completed", "Cancelled"] as const;
type Status = typeof STATUSES[number];

type Row = Record<string, unknown>;

const oneOf = (value: unknown, list: readonly string[], fallback: string) =>
  list.includes(String(value)) ? String(value) : fallback;
const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const clock = new Intl.DateTimeFormat("sv-SE", { timeStyle: "short", timeZone: "Asia/Karachi" });
const full = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Karachi" });

const formatDay = (value: unknown) => (value instanceof Date ? day.format(value) : String(value || "").slice(0, 10));
const formatTime = (value: unknown) => (value instanceof Date ? clock.format(value) : String(value || "").slice(11, 16));
const formatFull = (value: unknown) => (value instanceof Date ? full.format(value) : String(value || ""));

/** Short, human-typeable room code — no ambiguous characters. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
async function freeRoomCode(): Promise<string> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let code = "";
    for (let i = 0; i < 6; i += 1) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    const [rows] = await db.query("SELECT id FROM live_classes WHERE room_code = ? LIMIT 1", [code]);
    if (!(rows as Row[]).length) return code;
  }
  return `${CODE_ALPHABET[0]}${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

/** "2026-12-04T09:30" → MySQL datetime. */
function toDateTime(value: unknown): string | null {
  const raw = clean(value);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) return `${raw.replace("T", " ")}:00`;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(raw)) return `${raw}:00`;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return raw;
  return null;
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

class LiveClassError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

type ClassRow = {
  kind: "class" | "call";
  id: number;
  roomCode: string;
  title: string;
  courseId: number | null;
  courseTitle: string;
  className: string;
  subject: string;
  teacherName: string;
  campus: string;
  startsAt: string;
  startsDay: string;
  startsTime: string;
  durationMinutes: number;
  meetingLink: string;
  status: Status;
  notes: string;
  createdBy: string;
  participants: number;
  pendingRequests: number;
  latestRecording: number | null;
  recordings: number;
};

function toClass(row: Row): ClassRow {
  return {
    id: Number(row.id),
    kind: String(row.kind || "class") as "class" | "call",
    roomCode: String(row.room_code || ""),
    title: String(row.title || ""),
    courseId: row.course_id === null || row.course_id === undefined ? null : Number(row.course_id),
    courseTitle: String(row.course_title || ""),
    className: String(row.class_name || "All Classes"),
    subject: String(row.subject || ""),
    teacherName: String(row.teacher_name || ""),
    campus: String(row.campus || ""),
    startsAt: formatFull(row.starts_at),
    startsDay: formatDay(row.starts_at),
    startsTime: formatTime(row.starts_at),
    durationMinutes: Number(row.duration_minutes || 0),
    meetingLink: String(row.meeting_link || ""),
    status: String(row.status || "Scheduled") as Status,
    notes: String(row.notes || ""),
    createdBy: String(row.created_by || ""),
    participants: Number(row.participants || 0),
    pendingRequests: Number(row.pending_requests || 0),
    latestRecording: row.latest_recording === null || row.latest_recording === undefined ? null : Number(row.latest_recording),
    recordings: Number(row.recordings || 0),
  };
}

async function listLiveClasses(request: Request) {
  const user = await getSessionUserFrom(request);
  if (!user) return json({ error: "Unauthorized" }, 401);

  if (!["admin","staff","teacher"].includes(user.role)) return json({error:"Staff access required."},403);
  const campus = campusFromCookie(request);
  const params = new URL(request.url).searchParams;
  const status = params.get("status") ?? "";
  const search = (params.get("search") ?? "").trim();
  // "class" is a scheduled live session, "call" is an instant video call.
  // The default board stays class-only (the web console's own view); the
  // teacher app asks for kind=all so instant classes sit on the same board,
  // joinable, cancellable and deletable like any scheduled class.
  const kindParam = params.get("kind") ?? "";
  const where: string[] = [];
  const values: unknown[] = [];
  if (kindParam === "call" || kindParam === "class") {
    where.push("lc.kind = ?");
    values.push(kindParam);
  } else if (kindParam !== "all") {
    where.push("lc.kind = ?");
    values.push("class");
  }
  if (campus) {
    where.push("lc.campus = ?");
    values.push(campus);
  }
  if (STATUSES.includes(status as Status)) {
    where.push("lc.status = ?");
    values.push(status);
  }
  if (search) {
    where.push("(lc.title LIKE ? OR lc.teacher_name LIKE ? OR lc.class_name LIKE ? OR lc.subject LIKE ?)");
    const like = `%${search}%`;
    values.push(like, like, like, like);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [rows] = await db.query(
    `SELECT lc.*, c.title AS course_title,
        (SELECT COUNT(*) FROM live_class_participants p
          WHERE p.class_id = lc.id AND p.left_at IS NULL) AS participants,
        (SELECT COUNT(*) FROM live_class_requests r
          WHERE r.class_id = lc.id AND r.status = 'Pending') AS pending_requests,
        (SELECT r.id FROM live_class_recordings r
          WHERE r.class_id = lc.id ORDER BY r.id DESC LIMIT 1) AS latest_recording,
        (SELECT COUNT(*) FROM live_class_recordings r
          WHERE r.class_id = lc.id) AS recordings
       FROM live_classes lc
       LEFT JOIN lms_courses c ON c.id = lc.course_id
       ${clause}
      ORDER BY FIELD(lc.status,'Live','Scheduled','Completed','Cancelled'), lc.starts_at ASC, lc.id DESC`,
    values,
  );

  const classes = (rows as Row[]).map(toClass);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
  const summary = {
    total: classes.length,
    live: classes.filter((item) => item.status === "Live").length,
    scheduled: classes.filter((item) => item.status === "Scheduled").length,
    completed: classes.filter((item) => item.status === "Completed").length,
    today: classes.filter((item) => item.status !== "Cancelled" && item.startsDay === today).length,
  };

  const [courseRows] = await db.query(
    `SELECT c.id, c.title, c.course_code, c.class_name,
            (SELECT COUNT(*) FROM lms_enrollments e WHERE e.course_id = c.id AND e.status <> 'Withdrawn') AS enrolled
       FROM lms_courses c
      WHERE c.status <> 'Archived'
      ORDER BY c.class_name ASC, c.title ASC`,
  );
  const [classRows] = await db.query(
    `SELECT DISTINCT name FROM classes WHERE status = 'Active' AND archived_at IS NULL ORDER BY name ASC`,
  );
  const [teacherRows] = await db.query(
    `SELECT u.id AS user_id, u.name AS name, s.campus AS campus
       FROM users u LEFT JOIN staff s ON LOWER(u.email) = LOWER(s.email)
       WHERE u.role IN ('staff','teacher')
       UNION
       SELECT NULL AS user_id, CONCAT_WS(' ',s.first_name,s.last_name) AS name, s.campus AS campus
       FROM staff s LEFT JOIN users u ON LOWER(u.email) = LOWER(s.email)
       WHERE u.id IS NULL AND s.status IN ('Active','Probation','On Leave')
       ORDER BY name ASC`,
  );

  return json({
    viewer: { id:user.id,name:user.name,role:user.role },
    classes,
    calls: classes,
    summary,
    courses: (courseRows as Row[]).map((row) => ({
      id: Number(row.id),
      title: String(row.title),
      courseCode: String(row.course_code || ""),
      className: String(row.class_name || ""),
      enrolledCount: Number(row.enrolled || 0),
    })),
    classNames: (classRows as Row[]).map((row) => String(row.name)).filter(Boolean),
    teachers: (teacherRows as Row[]).map((row) => ({
      userId: row.user_id === null ? 0 : Number(row.user_id),
      name: String(row.name || ""),
      campus: String(row.campus || ""),
    })).filter((row) => row.name),
    campus,
  });
}

async function actOnLiveClasses(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "The request could not be read." }, 400);
  }

  const action = clean(body.action) || "create";
  const user = await getSessionUserFrom(request);
  // A student without a session may only ask to join, with the ticket they
  // received from the join route.
  const ticket = verifyLiveTicket(clean(body.ticket));
  if (!user && !(action === "request" && ticket)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const actor = user ?? { id: 0, name: ticket?.name || "Student", role: "student", email: "" };

  if (user && !["admin","staff","teacher"].includes(user.role)) return json({error:"Staff access required."},403);
  try {
    if (user && user.role !== "admin" && action !== "create") {
      const id=Number(body.classId || body.id || 0);
      const [owned] = await db.query(action === "allow" || action === "decline"
        ? "SELECT lc.id FROM live_classes lc JOIN live_class_requests r ON r.class_id=lc.id WHERE r.id=? AND (lc.teacher_user_id=? OR lc.created_by_id=? OR LOWER(lc.teacher_name)=LOWER(?))"
        : "SELECT id FROM live_classes WHERE id=? AND (teacher_user_id=? OR created_by_id=? OR LOWER(teacher_name)=LOWER(?))",
        [action === "allow" || action === "decline" ? Number(body.requestId):id,user.id,user.id,user.name]);
      if (!(owned as Row[]).length) return json({error:"You can manage only your own live classes."},403);
    }
    if (action === "create") {
      if (!user) return json({error:"Staff access required."},403);
      if (user.role !== "admin") { body.teacherName=user.name; body.teacherUserId=user.id; }
      // A video call starts right away; a live class is scheduled for a slot.
      const kind = clean(body.kind) === "call" ? "call" : "class";
      const title = clean(body.title);
      if (!title) throw new LiveClassError(kind === "call" ? "Give the call a topic." : "Give the live class a title.");
      if (title.length > 160) throw new LiveClassError("The title is limited to 160 characters.");

      const startsAt = toDateTime(body.startsAt);
      if (kind !== "call" && !startsAt) throw new LiveClassError("Pick a valid date and time for the class.");

      const teacherName = clean(body.teacherName);
      if (!teacherName) throw new LiveClassError("Name the teacher who takes the class.");

      const duration = Math.max(5, Math.min(600, Number(body.durationMinutes) || 45));
      const meetingLink = clean(body.meetingLink);
      if (meetingLink && !/^https?:\/\//i.test(meetingLink)) {
        throw new LiveClassError("The meeting link has to start with http:// or https://");
      }

      const courseId = Number(body.courseId || 0);
      let courseClass = "";
      if (Number.isInteger(courseId) && courseId > 0) {
        const [courseRows] = await db.query("SELECT id, class_name FROM lms_courses WHERE id = ?", [courseId]);
        if (!(courseRows as Row[]).length) throw new LiveClassError("The selected course no longer exists.");
        courseClass = String((courseRows as Row[])[0].class_name || "");
      }

      // A session that hangs off a course belongs to that course's class, so
      // the students who receive the invite are the ones in that class.
      const className = clean(body.className);
      if (courseClass && className && className !== "All Classes" && className !== courseClass) {
        throw new LiveClassError(`That course is for ${courseClass}. Pick ${courseClass} as the class, or clear the course.`);
      }
      const sessionClass = className && className !== "All Classes" ? className : courseClass || "All Classes";

      const campus = clean(body.campus) || campusFromCookie(request) || "Main Campus";
      const teacherUserId = Number(body.teacherUserId || 0);
      const code = await freeRoomCode();
      // A video call is started now — it does not wait for a slot.
      const status = kind === "call" ? "Live" : "Scheduled";
      const startsAtValue = kind === "call" ? new Date() : startsAt;
      const [result] = await db.query(
        `INSERT INTO live_classes
           (kind, title, course_id, class_name, subject, teacher_name, teacher_user_id, campus, starts_at, duration_minutes, meeting_link, status, notes, room_code, created_by, created_by_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          kind,
          title,
          Number.isInteger(courseId) && courseId > 0 ? courseId : null,
          sessionClass,
          clean(body.subject) || null,
          teacherName,
          Number.isInteger(teacherUserId) && teacherUserId > 0 ? teacherUserId : null,
          campus,
          startsAtValue,
          duration,
          meetingLink || null,
          status,
          clean(body.notes) || null,
          code,
          actor.name,
          actor.id,
        ],
      );

      // Students the teacher picked get a pending request straight away.
      const invitees = Array.isArray(body.studentIds)
        ? body.studentIds.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0)
        : [];
      if (invitees.length) {
        for (const studentId of invitees) {
          await db.query(
            `INSERT INTO live_class_requests (class_id, student_id, requested_by, requested_by_role, request_type, message, status)
             VALUES (?,?,?,?,'join',?,'Pending')`,
            [Number((result as { insertId: number }).insertId), studentId, actor.name, actor.role === "teacher" ? "teacher" : "admin", clean(body.notes) || "You are invited to this live class."],
          );
        }
      }

      return json({
        message: "Live class scheduled.",
        id: Number((result as { insertId: number }).insertId),
        roomCode: code,
      });
    }

    if (action === "status") {
      const id = Number(body.id || 0);
      if (!Number.isInteger(id) || id <= 0) throw new LiveClassError("Choose a live class.");
      const status = oneOf(body.status, STATUSES, "") as Status | "";
      if (!status) throw new LiveClassError("Choose a valid status.");

      const [rows] = await db.query(`SELECT id FROM live_classes WHERE id = ?`, [id]);
      if (!(rows as Row[]).length) throw new LiveClassError("The live class no longer exists.", 404);

      await db.query(`UPDATE live_classes SET status = ?, updated_at = NOW() WHERE id = ?`, [status, id]);
      return json({ message: `Live class marked ${status.toLowerCase()}.` });
    }

    if (action === "invite" || action === "request") {
      const classId = Number(body.classId || 0);
      if (!Number.isInteger(classId) || classId <= 0) throw new LiveClassError("Choose a live class.");
      const [classes] = await db.query("SELECT id, title FROM live_classes WHERE id = ?", [classId]);
      if (!(classes as Row[]).length) throw new LiveClassError("The live class no longer exists.", 404);

      const studentId = Number(body.studentId || 0);
      const requestType = body.requestType === "answer" ? "answer" : "invite";
      let studentName = "";
      if (Number.isInteger(studentId) && studentId > 0) {
        const [students] = await db.query("SELECT id, full_name FROM students WHERE id = ?", [studentId]);
        if (!(students as Row[]).length) throw new LiveClassError("Choose a student of your class.");
        const student = (students as Row[])[0];
        studentName = String(student.full_name || "");
      }
      const [inserted] = await db.query(
        `INSERT INTO live_class_requests (class_id, student_id, requested_by, requested_by_role, request_type, message, status)
         VALUES (?,?,?,?,?,?,'Pending')`,
        [
          classId,
          Number.isInteger(studentId) && studentId > 0 ? studentId : null,
          actor.name,
          actor.role === "teacher" ? "teacher" : "admin",
          requestType,
          clean(body.message) || (requestType === "answer" ? "Please answer this question." : "You are invited to watch this live class."),
        ],
      );
      return json({
        message: requestType === "answer" ? "Question sent to the student." : "Invitation sent.",
        id: Number((inserted as { insertId: number }).insertId),
        studentName,
      });
    }

    if (action === "allow" || action === "decline") {
      const requestId = Number(body.requestId || 0);
      if (!Number.isInteger(requestId) || requestId <= 0) throw new LiveClassError("Choose a request.");
      const status = action === "allow" ? "Accepted" : "Declined";
      const [rows] = await db.query("SELECT id FROM live_class_requests WHERE id = ?", [requestId]);
      if (!(rows as Row[]).length) throw new LiveClassError("The request no longer exists.", 404);
      await db.query("UPDATE live_class_requests SET status = ? WHERE id = ?", [status, requestId]);

      return json({ message: action === "allow" ? "Request accepted." : "Request declined." });
    }

    if (action === "delete") {
      const id = Number(body.id || 0);
      if (!Number.isInteger(id) || id <= 0) throw new LiveClassError("Choose a live class.");
      const [rows] = await db.query(`SELECT id, campus FROM live_classes WHERE id = ?`, [id]);
      const liveRow = (rows as Row[])[0];
      if (!liveRow) throw new LiveClassError("The live class no longer exists.", 404);

      // The recordings of this class go with it — files first, then rows.
      const campus = String(liveRow.campus || "");
      const [recordings] = await db.query(
        "SELECT stored_name FROM live_class_recordings WHERE class_id = ?",
        [id],
      );
      await Promise.all(
        (recordings as Row[]).map((row) =>
          removeStoredFile(["live-recordings"], String(row.stored_name || ""), campus).catch(() => undefined),
        ),
      );
      await db.query("DELETE FROM live_class_recordings WHERE class_id = ?", [id]);
      await db.query("DELETE FROM live_class_messages WHERE class_id = ?", [id]);
      await db.query("DELETE FROM live_class_requests WHERE class_id = ?", [id]);
      await db.query("DELETE FROM live_class_participants WHERE class_id = ?", [id]);
      await db.query(`DELETE FROM live_classes WHERE id = ?`, [id]);
      return json({ message: "Live class removed." });
    }

    throw new LiveClassError("Unknown action.");
  } catch (error) {
    if (error instanceof LiveClassError) return json({ error: error.message }, error.status);
    console.error("Live class operation failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The live class could not be saved." }, 500);
  }
}

/* The teacher app drives this door from the phone (header session, cross-
   origin in the browser build), so the answers carry the mobile CORS rules
   like the teacher portal does. The web console is same-origin and is
   answered exactly as before. */
async function readLive(request: Request) {
  return corsResponse(request, await listLiveClasses(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function writeLive(request: Request) {
  return corsResponse(request, await actOnLiveClasses(request));
}

export async function GET(request: Request) { return corsResponse(request,await readLive(request)); }
export async function POST(request: Request) { return corsResponse(request,await writeLive(request)); }
