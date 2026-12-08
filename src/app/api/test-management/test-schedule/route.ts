import type { ResultSetHeader } from "mysql2/promise";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { text } from "@/lib/fee-rules";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
type Sitting = { date: string; start: string; end: string; room: string; invigilator: string; invigilatorId: number | null };
const schedulable = "'Scheduled','Marks Open','Under Review','Approved','Published','Locked'";
const scheduleSource = "test_schedules s JOIN tests t ON t.id = s.test_id";
const scheduleColumns = "s.*, t.campus, t.academic_year_name";

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return fail("Unauthorized.", 401);
  if (!["admin", "staff"].includes(user.role)) return fail("Schedule management is for school staff.", 403);

  const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
  const campus = campusFromCookie(request);
  const { searchParams } = new URL(request.url);
  const scheduleId = Number(searchParams.get("scheduleId")) || 0;
  const testId = Number(searchParams.get("testId")) || 0;
  const owner = user.role === "admin" ? "" : " AND s.created_by_id = ?";
  const ownerArgs = user.role === "admin" ? [] : [user.id];
  const scope = campus ? " AND t.campus = ?" : "";
  const scopeArgs = campus ? [campus] : [];

  try {
    if (scheduleId) {
      const [schedule] = await query(
        `SELECT ${scheduleColumns} FROM ${scheduleSource} WHERE s.id = ?${scope}${owner}`,
        [scheduleId, ...scopeArgs, ...ownerArgs],
      );
      if (!schedule) return fail("That schedule could not be found in this view.", 404);

      const [history, roster, events] = await Promise.all([
        query(
          `SELECT ${scheduleColumns} FROM ${scheduleSource} WHERE s.test_id = ?${owner} ORDER BY s.version, s.id`,
          [schedule.test_id, ...ownerArgs],
        ),
        query(`SELECT COUNT(*) AS n FROM students st WHERE ${rosterWhere}`, rosterParams(schedule)),
        query(
          "SELECT event, actor, note, created_at FROM test_events WHERE test_id = ? AND event LIKE 'Schedule%' ORDER BY id DESC LIMIT 50",
          [schedule.test_id],
        ),
      ]);

      return NextResponse.json({
        schedule: mapSchedule(schedule),
        history: history.map(mapSchedule),
        rosterCount: Number(roster[0]?.n ?? 0),
        events: events.map((e) => ({ event: String(e.event), actor: String(e.actor), note: String(e.note || ""), createdAt: dateTime(e.created_at) })),
        userRole: user.role,
      });
    }

    const [schedules, tests, staff] = await Promise.all([
      query(
        `SELECT ${scheduleColumns} FROM ${scheduleSource} WHERE 1 = 1${scope}${owner}${testId ? " AND s.test_id = ?" : ""}
         ORDER BY s.schedule_date DESC, s.start_time DESC, s.id DESC LIMIT 300`,
        [...scopeArgs, ...ownerArgs, ...(testId ? [testId] : [])],
      ),
      query(
        `SELECT t.id, t.test_no, t.name, t.class_name, t.section_names, t.subject_name, t.campus, t.assessment_date, t.status
         FROM tests t WHERE t.is_archived = 0 AND t.status IN (${schedulable})${scope}
         ${owner ? "AND t.created_by_id = ?" : ""} ORDER BY t.assessment_date ASC, t.id ASC LIMIT 300`,
        [...scopeArgs, ...ownerArgs],
      ),
      query(
        `SELECT id, CONCAT_WS(' ', first_name, last_name) AS name, campus FROM staff
         WHERE status = 'Active'${campus ? " AND campus = ?" : ""} ORDER BY name LIMIT 300`,
        scopeArgs,
      ),
    ]);
    const mapped = schedules.map(mapSchedule);

    return NextResponse.json({
      schedules: mapped,
      summary: {
        drafts: mapped.filter((s) => s.status === "Draft").length,
        published: mapped.filter((s) => s.status === "Published").length,
        rescheduled: mapped.filter((s) => s.status === "Rescheduled").length,
        cancelled: mapped.filter((s) => s.status === "Cancelled").length,
      },
      options: {
        tests: tests.map((t) => ({
          id: Number(t.id), testNo: String(t.test_no), name: String(t.name), className: String(t.class_name),
          sectionNames: String(t.section_names), subjectName: String(t.subject_name), campus: String(t.campus),
          assessmentDate: dateOnly(t.assessment_date), status: String(t.status),
        })),
        invigilators: staff.map((s) => ({ id: Number(s.id), name: String(s.name), campus: String(s.campus) })),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("test-schedule GET failed", err);
    return fail("Schedules could not be loaded.", 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return fail("Unauthorized.", 401);
  if (!["admin", "staff"].includes(user.role)) return fail("Schedule management is for school staff.", 403);

  const body = await request.json().catch(() => null) as Row | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Invalid schedule request.");
  const kind = body.kind;
  if (!["save-schedule", "publish-schedule", "reschedule", "cancel-schedule"].includes(String(kind))) {
    return fail("Unknown schedule action.");
  }

  const campus = campusFromCookie(request);
  const actor = text(user.name || user.email || "Office", 120);
  const isAdmin = user.role === "admin";
  const scheduleId = Number(body.scheduleId) || 0;
  try {
    const connection = await db.getConnection();
    const query: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Row[]);
    // Serializes schedule numbers, overlap checks and state changes across request handlers.
    const lockName = "edufusion:test-schedule:" + process.env.DB_NAME?.slice(0, 38);
    let locked = false;
    try {
      const [lock] = await query("SELECT GET_LOCK(?, 5) AS acquired", [lockName]);
      locked = Number(lock.acquired) === 1;
      if (!locked) return fail("The schedule is busy. Try again in a moment.", 503);
      await connection.beginTransaction();

      const [schedule] = scheduleId ? await query(
        `SELECT ${scheduleColumns}, t.is_archived FROM ${scheduleSource} WHERE s.id = ?`,
        [scheduleId],
      ) : [];
      if (scheduleId && (!schedule || (campus && schedule.campus !== campus))) return fail("That schedule could not be found in this view.", 404);
      if (schedule && !isAdmin && Number(schedule.created_by_id) !== user.id) return fail("Only the creator or an administrator may change this schedule.", 403);
      if (!schedule && kind !== "save-schedule") return fail("Select a schedule first.");

      const event = (testId: unknown, name: string, note: string) => query(
        "INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [testId, name, actor, note.slice(0, 255)],
      );
      const save = async (message: string, extra: Row = {}) => {
        await connection.commit();
        return NextResponse.json({ message, ...extra });
      };

      if (kind === "save-schedule" || kind === "reschedule") {
        const sitting = readSitting(body);
        if (typeof sitting === "string") return fail(sitting);
        const { date, start, end, room, invigilator } = sitting;
        const testId = Number(body.testId) || Number(schedule?.test_id);
        const [test] = await query(
          `SELECT *, status IN (${schedulable}) AS schedulable FROM tests WHERE id = ? AND is_archived = 0`,
          [testId || 0],
        );
        if (!test || (campus && test.campus !== campus)) return fail("Select an available test in this campus.");
        if (schedule && Number(schedule.test_id) !== testId) return fail("A draft cannot be moved to a different test.");
        if (!schedule && !isAdmin && Number(test.created_by_id) !== user.id) return fail("Only the test creator or an administrator may schedule it.", 403);
        if (!schedule && !Number(test.schedulable)) return fail("Schedule the test in Test List first.");

        if (kind === "save-schedule" && !schedule?.parent_schedule_id && date !== dateOnly(test.assessment_date)) {
          return fail(`The initial sitting uses the test assessment date (${dateOnly(test.assessment_date)}).`);
        }

        const [staff] = await query(
          "SELECT id FROM staff WHERE status = 'Active' AND campus = ? AND TRIM(CONCAT_WS(' ', first_name, last_name)) = ? ORDER BY id LIMIT 1",
          [test.campus, invigilator],
        );
        sitting.invigilatorId = staff ? Number(staff.id) : null;
        const fields = [date, start, end, room, invigilator, sitting.invigilatorId];

        if (schedule && kind === "save-schedule") {
          if (schedule.status !== "Draft") return fail("Only drafts can be edited.", 409);
          await query(
            "UPDATE test_schedules SET schedule_date = ?, start_time = ?, end_time = ?, room = ?, invigilator = ?, invigilator_id = ?, updated_at = NOW() WHERE id = ?",
            [...fields, scheduleId],
          );
          await event(testId, "Schedule draft updated", `${schedule.schedule_no} · ${room} · ${start}–${end}`);
          return await save("Schedule draft updated.", { scheduleId });
        }

        const revising = kind === "reschedule";
        const reason = text(body.reason, 255).trim();
        if (revising) {
          if (schedule.status !== "Published") return fail("Only the current published sitting can be rescheduled.", 409);
          if (reason.length < 10) return fail("Enter a reason of at least 10 characters.");
          const conflicts = await findClashes(query, schedule, sitting, scheduleId);
          if (conflicts.length) return fail(`Scheduling conflict: ${conflicts.join(", ")}.`, 409);
        }

        const year = new Intl.DateTimeFormat("en", { timeZone: "Asia/Karachi", year: "numeric" }).format(new Date());
        const [sequence] = await query(
          "SELECT MAX(CAST(SUBSTRING_INDEX(schedule_no, '-', -1) AS UNSIGNED)) AS lastNumber FROM test_schedules WHERE schedule_no LIKE ?",
          [`TS-${year}-%`],
        );
        const scheduleNo = `TS-${year}-${String(Number(sequence.lastNumber ?? 0) + 1).padStart(6, "0")}`;
        const version = revising ? Number(schedule.version) + 1 : 1;
        const snapshot = revising ? schedule : test;
        const [insert] = await connection.query<ResultSetHeader>(
          `INSERT INTO test_schedules
           (schedule_no, test_id, test_name, class_name, section_names, subject_name, schedule_date, start_time, end_time,
            room, invigilator, invigilator_id, version, parent_schedule_id, reschedule_reason, created_by, created_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [scheduleNo, testId, revising ? snapshot.test_name : snapshot.name, snapshot.class_name, snapshot.section_names,
            snapshot.subject_name, ...fields, version, revising ? scheduleId : null, revising ? reason : "", actor, user.id],
        );

        if (revising) {
          await query("UPDATE test_schedules SET status = 'Rescheduled', updated_at = NOW() WHERE id = ?", [scheduleId]);
          await event(testId, "Schedule rescheduled", `${schedule.schedule_no} → ${scheduleNo} · ${reason}`);
        } else {
          await event(testId, "Schedule draft created", `${scheduleNo} · ${room} · ${start}–${end}`);
        }
        return await save(revising ? `Revision ${version} saved as a draft.` : `${scheduleNo} saved as a draft.`, { scheduleId: insert.insertId, scheduleNo });
      }

      if (kind === "publish-schedule") {
        if (schedule.status !== "Draft" || Number(schedule.is_archived)) return fail("Only drafts for active tests can be published.", 409);
        const sitting = {
          date: dateOnly(schedule.schedule_date), start: fmtTime(schedule.start_time), end: fmtTime(schedule.end_time),
          room: String(schedule.room), invigilator: String(schedule.invigilator), invigilatorId: Number(schedule.invigilator_id) || null,
        };
        const conflicts = await findClashes(query, schedule, sitting, scheduleId);
        if (conflicts.length) return fail(`Scheduling conflict: ${conflicts.join(", ")}.`, 409);
        await query("UPDATE test_schedules SET status = 'Published', published_at = NOW(), updated_at = NOW() WHERE id = ?", [scheduleId]);
        const count = await notifyGuardians(connection, schedule, "Test schedule published");
        await event(schedule.test_id, "Schedule published", `${schedule.schedule_no} · ${count} guardian inbox notifications`);
        return await save(`${schedule.schedule_no} published. ${count} guardian inbox ${count === 1 ? "notification" : "notifications"} sent.`, { scheduleId });
      }

      if (!["Draft", "Published"].includes(String(schedule.status))) return fail("Only drafts and published sittings can be cancelled.", 409);
      await query("UPDATE test_schedules SET status = 'Cancelled', updated_at = NOW() WHERE id = ?", [scheduleId]);
      const count = schedule.status === "Published" ? await notifyGuardians(connection, schedule, "Test schedule cancelled") : 0;
      await event(schedule.test_id, "Schedule cancelled", `${schedule.schedule_no} · ${count} guardian inbox notifications`);
      return await save(`${schedule.schedule_no} cancelled.`, { scheduleId });
    } finally {
      try {
        if (locked) {
          await connection.rollback();
          await query("SELECT RELEASE_LOCK(?)", [lockName]);
        }
      } catch (err) {
        connection.destroy();
        throw err;
      } finally {
        connection.release();
      }
    }
  } catch (err) {
    console.error("test-schedule POST failed", err);
    return fail("The schedule could not be saved.", 500);
  }
}

function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function readSitting(body: Row): Sitting | string {
  const date = String(body.scheduleDate ?? "");
  const start = String(body.startTime ?? "");
  const end = String(body.endTime ?? "");
  const room = text(body.room, 60).trim();
  const invigilator = text(body.invigilator, 160).trim();
  const dateValue = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+dateValue) || dateValue.toISOString().slice(0, 10) !== date || date < "1000-01-01") {
    return "Enter a valid sitting date.";
  }
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!timePattern.test(start) || !timePattern.test(end)) return "Enter valid start and end times.";
  if (start >= end) return "End time must be after the start time.";
  if (!room || !invigilator) return "Enter a room and an invigilator.";
  return { date, start, end, room, invigilator, invigilatorId: null };
}

const normalized = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const sectionsOf = (value: unknown) => String(value ?? "").split(",").map((section) => section.trim()).filter(Boolean);
const rosterWhere = "st.status = 'Active' AND st.grade = ? AND st.campus = ? AND (? = 0 OR st.section IN (?))";
function rosterParams(schedule: Row) {
  const sections = sectionsOf(schedule.section_names);
  return [schedule.class_name, schedule.campus, sections.length, sections.length ? sections : [""]];
}

async function notifyGuardians(connection: Awaited<ReturnType<typeof db.getConnection>>, schedule: Row, title: string) {
  const description = `${schedule.test_name} (${schedule.class_name}${schedule.section_names ? ` · ${schedule.section_names}` : ""}) · ${dateOnly(schedule.schedule_date)}, ${fmtTime(schedule.start_time)}–${fmtTime(schedule.end_time)} · ${schedule.room} · ${schedule.campus} · ${schedule.schedule_no}`;
  const [result] = await connection.query<ResultSetHeader>(
    `INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body)
     SELECT DISTINCT 'parent', p.id, 'Test Schedule', ?, ?
     FROM students st JOIN parent_student_links link ON link.admission_no = st.admission_no
     JOIN parent_accounts p ON p.id = link.parent_id AND p.status = 'Active'
     WHERE ${rosterWhere}`,
    [title, description, ...rosterParams(schedule)],
  );
  return result.affectedRows;
}

async function findClashes(query: Query, schedule: Row, sitting: Sitting, excludeId: number) {
  const { date, start, end, room, invigilator, invigilatorId } = sitting;
  const weekday = new Date(date + "T00:00:00Z").getUTCDay() || 7;
  const [tests, timetable] = await Promise.all([
    query(
      `SELECT s.schedule_no AS label, s.class_name, s.section_names, s.room,
              s.invigilator AS teacher_name, s.invigilator_id AS teacher_id, t.academic_year_name AS session_name
       FROM ${scheduleSource}
       WHERE s.id <> ? AND t.campus = ? AND s.schedule_date = ? AND s.status = 'Published'
         AND s.start_time < ? AND s.end_time > ?`,
      [excludeId, schedule.campus, date, end, start],
    ),
    query(
      `SELECT CONCAT(v.class_name, ' ', v.section_name, ' timetable, period ', e.period_no) AS label,
              v.class_name, v.section_name AS section_names, e.room, e.teacher_name, e.teacher_id, v.session_name
       FROM timetable_entries e JOIN timetable_versions v ON v.id = e.version_id
       WHERE v.campus = ? AND v.status = 'Published' AND e.weekday = ?
         AND (v.effective_from IS NULL OR v.effective_from <= ?) AND (v.effective_to IS NULL OR v.effective_to >= ?)
         AND (e.effective_from IS NULL OR e.effective_from <= ?) AND (e.effective_to IS NULL OR e.effective_to >= ?)
         AND e.start_time < ? AND e.end_time > ?`,
      [schedule.campus, weekday, date, date, date, date, end, start],
    ),
  ]);
  const sections = sectionsOf(schedule.section_names).map(normalized);
  const conflicts = new Set<string>();
  for (const entry of [...tests, ...timetable]) {
    if (normalized(entry.room) === normalized(room)) conflicts.add(`room booked in ${entry.label}`);
    if ((invigilatorId && Number(entry.teacher_id) === invigilatorId) || normalized(entry.teacher_name) === normalized(invigilator)) {
      conflicts.add(`invigilator booked in ${entry.label}`);
    }
    const otherSections = sectionsOf(entry.section_names).map(normalized);
    if (normalized(entry.class_name) === normalized(schedule.class_name) && normalized(entry.session_name) === normalized(schedule.academic_year_name)
      && (!sections.length || !otherSections.length || otherSections.some((section) => sections.includes(section)))) {
      conflicts.add(`class booked in ${entry.label}`);
    }
  }
  return [...conflicts].slice(0, 6);
}

function mapSchedule(s: Row) {
  return {
    id: Number(s.id), scheduleNo: String(s.schedule_no || ""), testId: s.test_id ? Number(s.test_id) : null,
    testName: String(s.test_name || ""), className: String(s.class_name || ""), sectionNames: String(s.section_names || ""),
    subjectName: String(s.subject_name || ""), campus: String(s.campus || ""), session: String(s.academic_year_name || ""),
    scheduleDate: dateOnly(s.schedule_date), startTime: fmtTime(s.start_time), endTime: fmtTime(s.end_time),
    room: String(s.room || ""), invigilator: String(s.invigilator || ""), status: String(s.status || ""),
    version: Number(s.version) || 1, parentScheduleId: s.parent_schedule_id ? Number(s.parent_schedule_id) : null,
    rescheduleReason: String(s.reschedule_reason || ""), publishedAt: dateTime(s.published_at), createdBy: String(s.created_by || ""),
  };
}

const pad = (value: number) => String(value).padStart(2, "0");
function dateOnly(value: unknown) {
  if (!(value instanceof Date)) return String(value ?? "").slice(0, 10);
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function fmtTime(value: unknown) {
  return String(value ?? "").slice(0, 5);
}

function dateTime(value: unknown) {
  if (!(value instanceof Date)) return String(value ?? "");
  return `${dateOnly(value)} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
}
