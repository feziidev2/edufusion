import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { pickQuery, rawQuery } from "@/lib/query-params";
import {
  AUDIENCES,
  EVENT_TYPES,
  affectedClasses,
  attendanceImpact,
  findOverlaps,
  isoDate,
  notificationPreview,
  text,
  validateEvent,
  type EventDraft,
  type EventType,
  type Audience,
  type EventVisibility,
} from "@/lib/events";

/**
 * Academic / Holiday Calendar events (PRD module 16).
 *
 * The lifecycle, in the order the PRD gives it:
 *
 *   create -> date overlap + affected classes preview -> approve -> publish
 *          -> notify the audience
 *
 * and the rule that has to be honoured on the way:
 *
 *   publishing a holiday updates the SCHEDULED attendance days, and an
 *   already finalized attendance record is never silently overwritten.
 *   Those units are counted as "kept" and written to the impact log, so
 *   the change is visible rather than silent.
 */

type EventRow = {
  id: number;
  title: string;
  eventType: string;
  startsOn: string;
  endsOn: string;
  allDay: number;
  startTime: string;
  endTime: string;
  campus: string;
  audience: string;
  audienceValue: string;
  visibility: string;
  classScopeSet: number;
  workingDayOverride: number;
  location: string;
  description: string;
  status: string;
  notifyAudience: number;
  notificationTitle: string;
  notificationBody: string;
  approvedAt: string;
  approvedBy: string;
  publishedAt: string;
  publishedBy: string;
  cancelledAt: string;
  cancelledBy: string;
  cancelReason: string;
  createdBy: string;
  createdAt: string;
};

const EVENT_SELECT = `
  e.id, e.title, e.event_type AS eventType,
  DATE_FORMAT(e.starts_on, '%Y-%m-%d') AS startsOn,
  DATE_FORMAT(e.ends_on, '%Y-%m-%d') AS endsOn,
  e.all_day AS allDay,
  COALESCE(TIME_FORMAT(e.start_time, '%H:%i'), '') AS startTime,
  COALESCE(TIME_FORMAT(e.end_time, '%H:%i'), '') AS endTime,
  e.campus, e.audience, COALESCE(e.audience_value, '') AS audienceValue, e.visibility,
  e.class_scope_set AS classScopeSet,
  e.working_day_override AS workingDayOverride,
  COALESCE(e.location, '') AS location, COALESCE(e.description, '') AS description,
  e.status, e.notify_audience AS notifyAudience,
  COALESCE(e.notification_title, '') AS notificationTitle,
  COALESCE(e.notification_body, '') AS notificationBody,
  COALESCE(DATE_FORMAT(e.approved_at, '%Y-%m-%d %H:%i'), '') AS approvedAt,
  COALESCE(e.approved_by, '') AS approvedBy,
  COALESCE(DATE_FORMAT(e.published_at, '%Y-%m-%d %H:%i'), '') AS publishedAt,
  COALESCE(e.published_by, '') AS publishedBy,
  COALESCE(DATE_FORMAT(e.cancelled_at, '%Y-%m-%d %H:%i'), '') AS cancelledAt,
  COALESCE(e.cancelled_by, '') AS cancelledBy,
  COALESCE(e.cancel_reason, '') AS cancelReason,
  COALESCE(e.created_by, '') AS createdBy,
  DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i') AS createdAt`;

function actorOf(user: { name?: string; email?: string } | null): string {
  return text(user?.name, 120) || text(user?.email, 120) || "unknown";
}

function readDraft(body: Record<string, unknown>): EventDraft {
  const eventType = EVENT_TYPES.includes(body.eventType as never) ? (body.eventType as EventType) : "Holiday";
  const audience = AUDIENCES.includes(body.audience as never) ? (body.audience as Audience) : "All";
  return {
    id: body.id ? Number(body.id) : undefined,
    title: text(body.title, 160),
    eventType,
    startsOn: isoDate(body.startsOn),
    endsOn: isoDate(body.endsOn),
    allDay: body.allDay === false ? false : true,
    startTime: text(body.startTime, 5),
    endTime: text(body.endTime, 5),
    campus: text(body.campus, 100),
    audience,
    audienceValue: text(body.audienceValue, 120),
    visibility: body.visibility === 'Staff Only' ? 'Staff Only' : 'Public',
    affectedScopes: readScopes(body),
    workingDayOverride: body.workingDayOverride === true,
    location: text(body.location, 160),
    description: text(body.description, 500),
    notifyAudience: body.notifyAudience === false ? false : true,
    notificationTitle: text(body.notificationTitle, 160),
    notificationBody: text(body.notificationBody, 500),
  };
}

/** The classes the screen put in the affected column. */
function readScopes(body: Record<string, unknown>): { className: string; sections: string[] }[] {
  const raw = Array.isArray(body.affectedScopes) ? (body.affectedScopes as unknown[]) : [];
  const out: { className: string; sections: string[] }[] = [];
  for (const item of raw) {
    const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const className = text(row.className, 60);
    if (!className) continue;
    const sections = Array.isArray(row.sections)
      ? (row.sections as unknown[]).map((section) => text(section, 32)).filter(Boolean)
      : [];
    out.push({ className, sections });
  }
  return out;
}

/** Stores the class scope of an event. A class with no section row means the whole class. */
async function saveScopes(eventId: number, scopes: { className: string; sections: string[] }[]) {
  await db.query(`DELETE FROM academic_event_classes WHERE event_id = ?`, [eventId]);
  for (const scope of scopes) {
    if (!scope.sections.length) {
      await db.query(`INSERT INTO academic_event_classes (event_id, class_name) VALUES (?, ?)`, [eventId, scope.className]);
      continue;
    }
    for (const section of scope.sections) {
      await db.query(`INSERT INTO academic_event_classes (event_id, class_name, section_name) VALUES (?, ?, ?)`, [
        eventId,
        scope.className,
        section,
      ]);
    }
  }
}

/** Reads the class scope of an event back. */
async function loadScopes(eventId: number): Promise<{ className: string; sections: string[] }[]> {
  const [rows] = await db.query(
    `SELECT class_name AS className, COALESCE(section_name, '') AS sectionName
       FROM academic_event_classes WHERE event_id = ? ORDER BY class_name, section_name`,
    [eventId],
  );
  const map = new Map<string, { className: string; sections: string[] }>();
  for (const row of rows as { className: string; sectionName: string }[]) {
    const entry = map.get(row.className) ?? { className: row.className, sections: [] };
    if (row.sectionName) entry.sections.push(row.sectionName);
    map.set(row.className, entry);
  }
  return [...map.values()];
}

/** The classes and sections the school actually has. */
async function loadClassTree() {
  const [rows] = await db.query(
    `SELECT c.name AS className, s.name AS sectionName
       FROM classes c LEFT JOIN sections s ON s.class_id = c.id AND s.status = 'Active'
      WHERE c.status = 'Active'
      ORDER BY c.id, s.name`,
  );
  const tree = new Map<string, string[]>();
  for (const row of rows as { className: string; sectionName: string | null }[]) {
    const list = tree.get(row.className) ?? [];
    if (row.sectionName) list.push(row.sectionName);
    tree.set(row.className, list);
  }
  return [...tree.entries()].map(([className, sections]) => ({ className, sections }));
}

/** How many people each audience reaches. */
async function loadAudienceCounts(draft: EventDraft) {
  const classRows = await loadClassTree();
  const affected = affectedClasses(draft, classRows);
  const classNames = affected.map((entry) => entry.className);

  // Students are filtered by class, staff are not: a staff member belongs
  // to a department, not to a grade, and the staff table has no grade.
  const studentWhere = ["1 = 1"];
  const studentValues: string[] = [];
  const staffWhere = ["1 = 1"];
  const staffValues: string[] = [];

  if (draft.campus) {
    studentWhere.push("campus = ?");
    studentValues.push(draft.campus);
    staffWhere.push("campus = ?");
    staffValues.push(draft.campus);
  }
  if (classNames.length) {
    studentWhere.push(`grade IN (${classNames.map(() => "?").join(",")})`);
    studentValues.push(...classNames);
  }

  const [students] = await db.query(`SELECT COUNT(*) AS n FROM students WHERE ${studentWhere.join(" AND ")}`, studentValues);
  const [staff] = await db.query(`SELECT COUNT(*) AS n FROM staff WHERE ${staffWhere.join(" AND ")}`, staffValues);

  const studentIds = classNames.length
    ? await db
        .query(`SELECT admission_no FROM students WHERE ${studentWhere.join(" AND ")}`, studentValues)
        .then(([r]) => (r as { admission_no: string }[]).map((row) => row.admission_no))
    : [];
  const parents = studentIds.length
    ? await db
        .query(
          `SELECT COUNT(DISTINCT l.parent_id) AS n FROM parent_student_links l
             JOIN parent_accounts p ON p.id = l.parent_id
            WHERE l.admission_no IN (${studentIds.map(() => "?").join(",")})`,
          studentIds,
        )
        .then(([r]) => Number((r as { n: number }[])[0]?.n ?? 0))
    : 0;

  return {
    students: Number((students as { n: number }[])[0]?.n ?? 0),
    parents,
    staff: Number((staff as { n: number }[])[0]?.n ?? 0),
    classes: classNames.length,
    sections: affected.reduce((sum, entry) => sum + entry.sections.length, 0),
  };
}

/** The scheduled units an event would touch. */
async function loadUnits(draft: EventDraft) {
  if (!draft.startsOn || !draft.endsOn) return [];
  const classRows = await loadClassTree();
  const affected = affectedClasses(draft, classRows);
  const classNames = affected.map((entry) => entry.className);

  const where = ["u.unit_date BETWEEN ? AND ?"];
  const values: (string | number)[] = [draft.startsOn, draft.endsOn];

  if (draft.campus) {
    where.push("u.campus = ?");
    values.push(draft.campus);
  }
  if (draft.audience === "Staff") {
    where.push("u.person_type = 'Staff'");
  } else {
    where.push("u.person_type = 'Student'");
    if (classNames.length) {
      where.push(`u.class_name IN (${classNames.map(() => "?").join(",")})`);
      values.push(...classNames);
    }
    if (draft.audience === "Section") {
      where.push("u.section_name = ?");
      values.push(draft.audienceValue);
    }
  }

  const [rows] = await db.query(
    `SELECT u.id, u.person_type AS personType, u.person_name AS personName,
            COALESCE(u.class_name, '') AS className, COALESCE(u.section_name, '') AS sectionName,
            COALESCE(u.department_name, '') AS departmentName,
            DATE_FORMAT(u.unit_date, '%Y-%m-%d') AS unitDate,
            u.is_working_day AS isWorkingDay,
            (SELECT COUNT(*) FROM attendance_records r WHERE r.unit_id = u.id) AS finalizedCount
       FROM attendance_units u
      WHERE ${where.join(" AND ")}`,
    values,
  );

  return (rows as unknown as {
    id: number;
    personType: string;
    personName: string;
    className: string;
    sectionName: string;
    departmentName: string;
    unitDate: string;
    isWorkingDay: number;
    finalizedCount: number;
  }[]).map((row) => ({ ...row, finalized: Number(row.finalizedCount) > 0 }));
}

/** Every event, for the overlap check. */
async function loadEvents(): Promise<EventRow[]> {
  const [rows] = await db.query(`SELECT ${EVENT_SELECT} FROM academic_events e ORDER BY e.starts_on DESC, e.id DESC`);
  return rows as unknown as EventRow[];
}

async function loadAcknowledged(eventId: number): Promise<number[]> {
  const [rows] = await db.query(
    `SELECT other_event_id AS otherId FROM academic_event_overlaps WHERE event_id = ? AND acknowledged = 1`,
    [eventId],
  );
  return (rows as { otherId: number }[]).map((row) => Number(row.otherId));
}

/** The full preview the PRD asks for before anything is approved. */
async function buildPreview(draft: EventDraft) {
  const events = await loadEvents();
  const acknowledged = draft.id ? await loadAcknowledged(draft.id) : [];
  const overlaps = findOverlaps(
    draft,
    events.map((event) => ({
      id: Number(event.id),
      title: event.title,
      eventType: event.eventType,
      status: event.status,
      startsOn: event.startsOn,
      endsOn: event.endsOn,
      campus: event.campus,
      audience: event.audience,
      audienceValue: event.audienceValue,
    visibility: event.visibility as EventVisibility,
    })),
    acknowledged,
  );

  const classTree = await loadClassTree();
  const affected = affectedClasses(draft, classTree);
  const units = await loadUnits(draft);
  const impact = attendanceImpact(draft, units, affected);
  const counts = await loadAudienceCounts(draft);
  const notification = notificationPreview(draft, counts);

  return {
    overlaps,
    affectedClasses: affected,
    attendance: impact.summary,
    // The FULL list, because publishing applies to every row of it. The
    // responses that only display it slice this down.
    attendanceRows: impact.rows,
    notification,
    audienceCounts: counts,
  };
}

/* ------------------------------------------------------------------ *
 * GET
 * ------------------------------------------------------------------ */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const id = pickQuery(query, "id");

    if (id) {
      const [rows] = await db.query(`SELECT ${EVENT_SELECT} FROM academic_events e WHERE e.id = ? LIMIT 1`, [Number(id)]);
      const event = (rows as unknown as EventRow[])[0];
      if (!event) return NextResponse.json({ error: "Event not found." }, { status: 404 });

      const [logs, impacts, notifications] = await Promise.all([
        db.query(
          `SELECT action, COALESCE(detail, '') AS detail, COALESCE(actor, '') AS actor,
                  DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS at
             FROM academic_event_logs WHERE event_id = ? ORDER BY id DESC LIMIT 40`,
          [Number(id)],
        ),
        db.query(
          `SELECT person_type AS personType, person_name AS personName,
                  COALESCE(class_name, '') AS className, COALESCE(section_name, '') AS sectionName,
                  DATE_FORMAT(unit_date, '%Y-%m-%d') AS unitDate, action, COALESCE(note, '') AS note
             FROM academic_event_attendance_impact WHERE event_id = ?
            ORDER BY unit_date, person_name LIMIT 300`,
          [Number(id)],
        ),
        db.query(
          `SELECT channel, audience, recipients, COALESCE(title, '') AS title, COALESCE(body, '') AS body,
                  status, COALESCE(actor, '') AS actor, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS at
             FROM academic_event_notifications WHERE event_id = ? ORDER BY id DESC`,
          [Number(id)],
        ),
      ]);

      const draft = await toDraft(event);
      const preview = await buildPreview(draft);

      return NextResponse.json({
        event: { ...event, label: `${event.title} - ${event.startsOn}` },
        scopes: draft.affectedScopes,
        preview: { ...preview, attendanceRows: preview.attendanceRows.slice(0, 200) },
        log: logs,
        impacts,
        notifications,
      });
    }

    const events = await loadEvents();
    const [campuses, classTree] = await Promise.all([
      db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((row) => row.name)),
      loadClassTree(),
    ]);

    const summary = {
      total: events.length,
      draft: events.filter((event) => event.status === "Draft").length,
      approved: events.filter((event) => event.status === "Approved").length,
      published: events.filter((event) => event.status === "Published").length,
      cancelled: events.filter((event) => event.status === "Cancelled").length,
      holidays: events.filter((event) => event.eventType === "Holiday" && event.status === "Published").length,
    };

    return NextResponse.json({
      events,
      summary,
      options: {
        campuses,
        eventTypes: EVENT_TYPES,
        audiences: AUDIENCES,
        classes: classTree,
      },
      canManage: user.role === "admin",
    });
  } catch (error) {
    console.error("Academic events load failed:", error);
    return NextResponse.json({ error: "Calendar events could not be loaded." }, { status: 500 });
  }
}

async function toDraft(event: EventRow): Promise<EventDraft> {
  const stored = await loadScopes(Number(event.id));
  // class_scope_set separates "the scope was decided on the screen" from
  // "the scope was never touched, so the audience decides". An event whose
  // scope was set to nothing on purpose stays empty; an older event falls
  // back to its audience.
  const affectedScopes = Number(event.classScopeSet) === 1 ? stored : [];
  return {
    id: Number(event.id),
    title: event.title,
    eventType: event.eventType as EventType,
    startsOn: event.startsOn,
    endsOn: event.endsOn,
    allDay: Number(event.allDay) === 1,
    startTime: event.startTime,
    endTime: event.endTime,
    campus: event.campus,
    audience: event.audience as Audience,
    audienceValue: event.audienceValue,
    visibility: event.visibility as EventVisibility,
    affectedScopes,
    workingDayOverride: Number(event.workingDayOverride) === 1,
    location: event.location,
    description: event.description,
    notifyAudience: Number(event.notifyAudience) === 1,
    notificationTitle: event.notificationTitle,
    notificationBody: event.notificationBody,
  };
}

/* ------------------------------------------------------------------ *
 * POST
 * ------------------------------------------------------------------ */

type Body = Record<string, unknown>;

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const action = text(body.action, 40);
    const actor = actorOf(user);
    const draft = readDraft(body);

    if (action === "preview") {
      const errors = validateEvent(draft);
      if (errors.length) return NextResponse.json({ error: errors[0], errors }, { status: 400 });
      const built = await buildPreview(draft);
      return NextResponse.json({ preview: { ...built, attendanceRows: built.attendanceRows.slice(0, 200) } });
    }

    if (action === "create" || action === "update") {
      const errors = validateEvent(draft);
      if (errors.length) return NextResponse.json({ error: errors[0], errors }, { status: 400 });

      if (action === "update") {
        if (!draft.id) return NextResponse.json({ error: "No event selected." }, { status: 400 });
        const [rows] = await db.query(`SELECT status, starts_on AS startsOn, ends_on AS endsOn FROM academic_events WHERE id = ? LIMIT 1`, [draft.id]);
        const existing = (rows as { status: string; startsOn: string; endsOn: string }[])[0];
        if (!existing) return NextResponse.json({ error: "That event no longer exists." }, { status: 404 });
        if (existing.status === "Published") {
          const datesChanged = existing.startsOn !== draft.startsOn || existing.endsOn !== draft.endsOn;
          if (datesChanged) {
            return NextResponse.json(
              {
                error:
                  "The dates of a published event cannot be changed. Cancel it and create a new event, so the attendance schedule stays consistent.",
              },
              { status: 409 },
            );
          }
        }
        if (existing.status === "Cancelled") {
          return NextResponse.json({ error: "A cancelled event cannot be edited." }, { status: 409 });
        }

        await db.query(
          `UPDATE academic_events
              SET title = ?, event_type = ?, starts_on = ?, ends_on = ?, all_day = ?,
                  start_time = ?, end_time = ?, campus = ?, audience = ?, audience_value = ?, visibility = ?,
                  working_day_override = ?, class_scope_set = 1, location = ?, description = ?,
                  notify_audience = ?, notification_title = ?, notification_body = ?
            WHERE id = ?`,
          [
            draft.title,
            draft.eventType,
            draft.startsOn,
            draft.endsOn,
            draft.allDay ? 1 : 0,
            draft.allDay ? null : `${draft.startTime}:00`,
            draft.allDay ? null : `${draft.endTime}:00`,
            draft.campus,
            draft.audience,
            draft.audienceValue || null,
            draft.visibility,
            draft.workingDayOverride ? 1 : 0,
            draft.location || null,
            draft.description || null,
            draft.notifyAudience ? 1 : 0,
            draft.notificationTitle || null,
            draft.notificationBody || null,
            draft.id,
          ],
        );
        await saveScopes(draft.id, draft.affectedScopes);
        await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'updated', ?, ?)`, [
          draft.id,
          draft.title,
          actor,
        ]);
      } else {
        const [created] = await db.query(
          `INSERT INTO academic_events
             (title, event_type, starts_on, ends_on, all_day, start_time, end_time, campus, audience,
              audience_value, visibility, class_scope_set, working_day_override, location, description, status,
              notify_audience, notification_title, notification_body, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            draft.title,
            draft.eventType,
            draft.startsOn,
            draft.endsOn,
            draft.allDay ? 1 : 0,
            draft.allDay ? null : `${draft.startTime}:00`,
            draft.allDay ? null : `${draft.endTime}:00`,
            draft.campus,
            draft.audience,
            draft.audienceValue || null,
            draft.visibility,
            1,
            draft.workingDayOverride ? 1 : 0,
            draft.location || null,
            draft.description || null,
            "Draft",
            draft.notifyAudience ? 1 : 0,
            draft.notificationTitle || null,
            draft.notificationBody || null,
            actor,
          ],
        );
        draft.id = Number((created as { insertId: number }).insertId);
        await saveScopes(draft.id, draft.affectedScopes);
        await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'created', ?, ?)`, [
          draft.id,
          `${draft.title} - ${draft.startsOn}`,
          actor,
        ]);
      }

      return NextResponse.json({
        eventId: draft.id,
        preview: await buildPreview(draft),
        message: action === "create" ? "Event created as a draft." : "Event updated.",
      });
    }

    if (action === "approve") {
      const eventId = Number(body.id);
      if (!eventId) return NextResponse.json({ error: "No event selected." }, { status: 400 });

      const [rows] = await db.query(`SELECT ${EVENT_SELECT} FROM academic_events e WHERE e.id = ? LIMIT 1`, [eventId]);
      const event = (rows as unknown as EventRow[])[0];
      if (!event) return NextResponse.json({ error: "That event no longer exists." }, { status: 404 });
      if (event.status === "Cancelled") return NextResponse.json({ error: "A cancelled event cannot be approved." }, { status: 409 });
      if (event.status === "Published") return NextResponse.json({ error: "This event is already published." }, { status: 409 });

      const preview = await buildPreview(await toDraft(event));
      const unacknowledged = preview.overlaps.filter((overlap) => !overlap.acknowledged);
      const acknowledgedIds = Array.isArray(body.acknowledge) ? (body.acknowledge as unknown[]).map((value) => Number(value)) : [];

      if (unacknowledged.length && !acknowledgedIds.length) {
        return NextResponse.json(
          {
            error: `This event overlaps ${unacknowledged.length} other event(s). Acknowledge them before approving.`,
            overlaps: unacknowledged,
            preview,
          },
          { status: 409 },
        );
      }

      for (const overlap of unacknowledged) {
        await db.query(
          `INSERT INTO academic_event_overlaps (event_id, other_event_id, kind, acknowledged, acknowledged_by, acknowledged_at)
           VALUES (?, ?, ?, 1, ?, NOW())
           ON DUPLICATE KEY UPDATE acknowledged = 1, acknowledged_by = VALUES(acknowledged_by), acknowledged_at = NOW()`,
          [eventId, overlap.eventId, overlap.kind, actor],
        );
      }

      await db.query(`UPDATE academic_events SET status = 'Approved', approved_at = NOW(), approved_by = ? WHERE id = ?`, [actor, eventId]);
      await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'approved', ?, ?)`, [
        eventId,
        unacknowledged.length ? `${unacknowledged.length} overlap(s) acknowledged` : "No overlaps",
        actor,
      ]);

      return NextResponse.json({ message: "Event approved. Publish it to make it official.", preview: await buildPreview(await toDraft(event)) });
    }

    if (action === "publish") {
      const eventId = Number(body.id);
      if (!eventId) return NextResponse.json({ error: "No event selected." }, { status: 400 });

      const [rows] = await db.query(`SELECT ${EVENT_SELECT} FROM academic_events e WHERE e.id = ? LIMIT 1`, [eventId]);
      const event = (rows as unknown as EventRow[])[0];
      if (!event) return NextResponse.json({ error: "That event no longer exists." }, { status: 404 });
      if (event.status === "Published") return NextResponse.json({ error: "This event is already published." }, { status: 409 });
      if (event.status === "Cancelled") return NextResponse.json({ error: "A cancelled event cannot be published." }, { status: 409 });
      if (event.status !== "Approved") {
        return NextResponse.json({ error: "Approve the event before publishing it." }, { status: 409 });
      }

      const current = await toDraft(event);
      const preview = await buildPreview(current);
      const unacknowledged = preview.overlaps.filter((overlap) => !overlap.acknowledged);
      if (unacknowledged.length) {
        return NextResponse.json(
          {
            error: `This event overlaps ${unacknowledged.length} other event(s) that are not acknowledged yet.`,
            overlaps: unacknowledged,
          },
          { status: 409 },
        );
      }

      // ---- the attendance schedule ----
      // Only the schedule moves. A unit that already carries a finalized
      // record is left exactly as it is and reported as kept.
      let markedHoliday = 0;
      let keptWorkingDay = 0;
      let keptFinalized = 0;

      if (event.eventType === "Holiday") {
        const connection = await db.getConnection();
        try {
          await connection.beginTransaction();

          for (const row of preview.attendanceRows) {
            if (row.action === "Kept Finalized") {
              keptFinalized += 1;
              await connection.query(
                `INSERT INTO academic_event_attendance_impact
                   (event_id, unit_id, person_type, person_name, class_name, section_name, department_name, unit_date, action, note)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Kept Finalized', ?)`,
                [eventId, row.id, row.personType, row.personName, row.className, row.sectionName, "", row.unitDate, row.note],
              );
              continue;
            }

            if (row.action === "Kept Working Day") {
              keptWorkingDay += 1;
              await connection.query(`UPDATE attendance_units SET is_working_day = 1 WHERE id = ?`, [row.id]);
              await connection.query(
                `INSERT INTO academic_event_attendance_impact
                   (event_id, unit_id, person_type, person_name, class_name, section_name, department_name, unit_date, action, note)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Kept Working Day', ?)`,
                [eventId, row.id, row.personType, row.personName, row.className, row.sectionName, "", row.unitDate, row.note],
              );
              continue;
            }

            markedHoliday += 1;
            await connection.query(`UPDATE attendance_units SET is_working_day = 0 WHERE id = ?`, [row.id]);
            await connection.query(
              `INSERT INTO academic_event_attendance_impact
                 (event_id, unit_id, person_type, person_name, class_name, section_name, department_name, unit_date, action, note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Marked Holiday', ?)`,
              [eventId, row.id, row.personType, row.personName, row.className, row.sectionName, "", row.unitDate, row.note],
            );
          }

          await connection.query(
            `UPDATE academic_events SET status = 'Published', published_at = NOW(), published_by = ? WHERE id = ?`,
            [actor, eventId],
          );
          await connection.query(
            `INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'published', ?, ?)`,
            [
              eventId,
              `${markedHoliday} unit(s) taken out of the schedule, ${keptWorkingDay} kept as working day, ${keptFinalized} kept because attendance was already finalized`,
              actor,
            ],
          );

          await connection.commit();
        } catch (error) {
          await connection.rollback();
          throw error;
        } finally {
          connection.release();
        }
      } else {
        await db.query(`UPDATE academic_events SET status = 'Published', published_at = NOW(), published_by = ? WHERE id = ?`, [actor, eventId]);
        await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'published', ?, ?)`, [
          eventId,
          `${event.eventType} published. No attendance schedule change.`,
          actor,
        ]);
      }

      // ---- the audience is notified last ----
      let notified = 0;
      if (event.notifyAudience) {
        const message = notificationPreview(current, preview.audienceCounts);
        for (const channel of message.channels) {
          await db.query(
            `INSERT INTO academic_event_notifications
               (event_id, channel, audience, recipients, title, body, status, actor)
             VALUES (?, ?, ?, ?, ?, ?, 'Queued', ?)`,
            [eventId, channel, message.audience, message.recipients, message.title, message.body, actor],
          );
        }
        notified = message.recipients;
        await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'notified', ?, ?)`, [
          eventId,
          `${notified} recipient(s) queued`,
          actor,
        ]);
      }

      return NextResponse.json({
        message: `Event published.${markedHoliday ? ` ${markedHoliday} scheduled day(s) updated.` : ""}${
          keptFinalized ? ` ${keptFinalized} finalized attendance record(s) left untouched.` : ""
        }${notified ? ` ${notified} recipient(s) queued for notification.` : ""}`,
        impact: { markedHoliday, keptWorkingDay, keptFinalized, notified },
      });
    }

    if (action === "notify") {
      const eventId = Number(body.id);
      if (!eventId) return NextResponse.json({ error: "No event selected." }, { status: 400 });
      const [rows] = await db.query(`SELECT ${EVENT_SELECT} FROM academic_events e WHERE e.id = ? LIMIT 1`, [eventId]);
      const event = (rows as unknown as EventRow[])[0];
      if (!event) return NextResponse.json({ error: "That event no longer exists." }, { status: 404 });

      const current = readDraft({ ...body, ...(await toDraft(event)) });
      const preview = await buildPreview(current);
      const message = notificationPreview(current, preview.audienceCounts);

      if (body.previewOnly !== false) {
        return NextResponse.json({ message: message, preview });
      }

      for (const channel of message.channels) {
        await db.query(
          `INSERT INTO academic_event_notifications
             (event_id, channel, audience, recipients, title, body, status, actor)
           VALUES (?, ?, ?, ?, ?, ?, 'Queued', ?)`,
          [eventId, channel, message.audience, message.recipients, message.title, message.body, actor],
        );
      }
      await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'notified', ?, ?)`, [
        eventId,
        `${message.recipients} recipient(s) queued`,
        actor,
      ]);
      return NextResponse.json({ message: `${message.recipients} recipient(s) queued.` });
    }

    if (action === "cancel") {
      const eventId = Number(body.id);
      const reason = text(body.reason, 255);
      if (!eventId) return NextResponse.json({ error: "No event selected." }, { status: 400 });
      if (!reason) {
        return NextResponse.json({ error: "A reason is required so the cancellation can be explained." }, { status: 400 });
      }
      const [rows] = await db.query(`SELECT ${EVENT_SELECT} FROM academic_events e WHERE e.id = ? LIMIT 1`, [eventId]);
      const event = (rows as unknown as EventRow[])[0];
      if (!event) return NextResponse.json({ error: "That event no longer exists." }, { status: 404 });
      if (event.status === "Cancelled") return NextResponse.json({ error: "This event is already cancelled." }, { status: 409 });

      await db.query(
        `UPDATE academic_events SET status = 'Cancelled', cancelled_at = NOW(), cancelled_by = ?, cancel_reason = ? WHERE id = ?`,
        [actor, reason, eventId],
      );
      await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'cancelled', ?, ?)`, [
        eventId,
        reason,
        actor,
      ]);

      // The attendance schedule of a cancelled holiday is restored, but
      // never over a finalized record.
      let restored = 0;
      let keptFinalized = 0;
      if (event.eventType === "Holiday") {
        const [impacts] = await db.query(
          `SELECT unit_id AS unitId, action FROM academic_event_attendance_impact WHERE event_id = ?`,
          [eventId],
        );
        for (const impact of impacts as { unitId: number; action: string }[]) {
          if (impact.action === "Marked Holiday") {
            await db.query(`UPDATE attendance_units SET is_working_day = 1 WHERE id = ?`, [impact.unitId]);
            restored += 1;
          }
          if (impact.action === "Kept Finalized") keptFinalized += 1;
        }
      }

      let notified = 0;
      if (body.notify === true) {
        const current = await toDraft(event);
        const preview = await buildPreview(current);
        const message = notificationPreview(current, preview.audienceCounts);
        for (const channel of message.channels) {
          await db.query(
            `INSERT INTO academic_event_notifications
               (event_id, channel, audience, recipients, title, body, status, actor)
             VALUES (?, ?, ?, ?, ?, ?, 'Queued', ?)`,
            [eventId, channel, message.audience, message.recipients, `Cancelled: ${message.title}`, message.body, actor],
          );
        }
        notified = message.recipients;
      }

      return NextResponse.json({
        message: `Event cancelled.${restored ? ` ${restored} scheduled day(s) restored.` : ""}${
          keptFinalized ? ` ${keptFinalized} finalized attendance record(s) left untouched.` : ""
        }${notified ? ` ${notified} recipient(s) queued for notification.` : ""}`,
      });
    }

    if (action === "acknowledge-overlap") {
      const eventId = Number(body.id);
      const otherId = Number(body.otherId);
      if (!eventId || !otherId) return NextResponse.json({ error: "No overlap selected." }, { status: 400 });
      await db.query(
        `INSERT INTO academic_event_overlaps (event_id, other_event_id, kind, acknowledged, acknowledged_by, acknowledged_at)
         VALUES (?, ?, 'Acknowledged', 1, ?, NOW())
         ON DUPLICATE KEY UPDATE acknowledged = 1, acknowledged_by = VALUES(acknowledged_by), acknowledged_at = NOW()`,
        [eventId, otherId, actor],
      );
      await db.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'overlap acknowledged', ?, ?)`, [
        eventId,
        `Overlap with event ${otherId} acknowledged`,
        actor,
      ]);
      return NextResponse.json({ message: "Overlap acknowledged." });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("Academic event action failed:", error);
    return NextResponse.json({ error: "The event could not be saved." }, { status: 500 });
  }
}
