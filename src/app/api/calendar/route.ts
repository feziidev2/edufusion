import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { EVENT_TYPES, isoDate } from "@/lib/events";

/**
 * View Calendar (PRD module 16, reading half).
 *
 * One endpoint serves the month, the week and the list, because they are
 * the same data read three ways.
 *
 * FOUR RULES THE PRD SETS, AND HOW EACH IS HELD HERE
 *
 * 1. "Parents sirf published relevant events dekhein."
 *
 *    A parent session sees only events that are PUBLISHED, that are
 *    PUBLIC, and that concern one of their own children. The check is in
 *    SQL, not in the screen: a hidden row is a row the server never
 *    returns.
 *
 * 2. "Date click se authorized staff event add kare."
 *
 *    canAdd is decided here, from the session role. A parent never gets
 *    it, and the day cell simply does not offer it.
 *
 * 3. "Calendar export mein private staff events include na hon."
 *
 *    Staff-only events are left out of BOTH exports, always - the CSV and
 *    the calendar file. A private staff event must not be able to leave
 *    through a download, whoever downloads it.
 *
 * 4. "Related timetable/exam open."
 *
 *    Every event carries the live timetable of the class it touches, so
 *    the screen can open the week that applies to that day, and the exam
 *    schedule of the same scope.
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
  status: string;
  location: string;
  description: string;
  publishedAt: string;
};

const EVENT_SELECT = `
  e.id, e.title, e.event_type AS eventType,
  DATE_FORMAT(e.starts_on, '%Y-%m-%d') AS startsOn,
  DATE_FORMAT(e.ends_on, '%Y-%m-%d') AS endsOn,
  e.all_day AS allDay,
  COALESCE(TIME_FORMAT(e.start_time, '%H:%i'), '') AS startTime,
  COALESCE(TIME_FORMAT(e.end_time, '%H:%i'), '') AS endTime,
  e.campus, e.audience, COALESCE(e.audience_value, '') AS audienceValue,
  e.visibility, e.status, COALESCE(e.location, '') AS location,
  COALESCE(e.description, '') AS description,
  COALESCE(DATE_FORMAT(e.published_at, '%Y-%m-%d %H:%i'), '') AS publishedAt`;

function todayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00`);
  date.setDate(date.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function monthStart(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function monthEnd(iso: string): string {
  const [year, month] = iso.split("-").map(Number);
  const last = new Date(year, month, 0).getDate();
  return `${iso.slice(0, 7)}-${String(last).padStart(2, "0")}`;
}

/** The classes a parent actually has children in. */
async function parentClasses(parentId: number): Promise<{ className: string; sectionName: string }[]> {
  const [rows] = await db.query(
    `SELECT s.grade AS className, s.section AS sectionName
       FROM parent_student_links l
       JOIN students s ON s.admission_no = l.admission_no
      WHERE l.parent_id = ?
      GROUP BY s.grade, s.section`,
    [parentId],
  );
  return rows as { className: string; sectionName: string }[];
}

/** The live timetable of every class, so an event can point at the week that applies. */
async function loadTimetables() {
  const [rows] = await db.query(
    `SELECT v.id, v.class_name AS className, v.section_name AS sectionName, v.shift,
            v.session_name AS sessionName,
            DATE_FORMAT(v.effective_from, '%Y-%m-%d') AS effectiveFrom,
            COALESCE(DATE_FORMAT(v.effective_to, '%Y-%m-%d'), '') AS effectiveTo,
            v.version_no AS versionNo
       FROM timetable_versions v
      WHERE v.status = 'Published'
      ORDER BY v.class_name, v.section_name`,
  );
  return rows as {
    id: number;
    className: string;
    sectionName: string;
    shift: string;
    sessionName: string;
    effectiveFrom: string;
    effectiveTo: string;
    versionNo: number;
  }[];
}

function csvCell(value: string | number) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

/** An .ics calendar file. Staff-only events are never written into it. */
function buildIcs(events: EventRow[], stamp: string): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//EduFusion//Academic Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:Academic Calendar`,
  ];
  for (const event of events) {
    const start = event.allDay ? event.startsOn.replaceAll("-", "") : `${event.startsOn.replaceAll("-", "")}T${(event.startTime || "00:00").replace(":", "")}00`;
    const end = event.allDay ? addDays(event.endsOn, 1).replaceAll("-", "") : `${event.endsOn.replaceAll("-", "")}T${(event.endTime || "23:59").replace(":", "")}00`;
    lines.push(
      "BEGIN:VEVENT",
      `UID:edu-${event.id}@edufusion`,
      `DTSTAMP:${stamp.replace(/[-: ]/g, "").slice(0, 15)}Z`,
      `DTSTART;VALUE=DATE:${start}` + (event.allDay ? "" : ""),
      `DTEND;VALUE=DATE:${end}` + (event.allDay ? "" : ""),
      `SUMMARY:${event.title.replace(/,/g, "\\,")}`,
      `DESCRIPTION:${(event.description || "").replace(/,/g, "\\,").replace(/\n/g, "\\n")}`,
      `LOCATION:${event.location || event.campus}`,
      `CATEGORIES:${event.eventType}`,
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const view = pickQuery(query, "view") || "month";
    const anchor = isoDate(pickQuery(query, "anchor")) || todayIso();
    const campus = pickQuery(query, "campus");
    const className = pickQuery(query, "className");
    const eventType = pickQuery(query, "eventType");
    const search = pickQuery(query, "search").toLowerCase();
    const exportAs = pickQuery(query, "export");

    // The audience of the view. A parent session is always a parent view.
    // Staff can preview what a parent would see, which is the only way to
    // check that rule without being one.
    const isParentSession = user.role === "parent";
    const parentPreview = pickQuery(query, "audience") === "parent" && !isParentSession;
    const parentView = isParentSession || parentPreview;

    const parentId = isParentSession ? user.id : Number(pickQuery(query, "parentId")) || 0;
    const childClasses = parentView && parentId ? await parentClasses(parentId) : [];
    const childClassNames = new Set(childClasses.map((row) => row.className));

    // The window depends on the view: a month needs its whole grid, a week
    // needs seven days, a list needs whatever the visitor asked for.
    const from = isoDate(pickQuery(query, "from")) || (view === "week" ? anchor : view === "list" ? monthStart(anchor) : monthStart(anchor));
    const to = isoDate(pickQuery(query, "to")) || (view === "week" ? addDays(anchor, 6) : monthEnd(anchor));
    const windowFrom = view === "month" ? addDays(from, -7) : from;
    const windowTo = view === "month" ? addDays(to, 7) : to;

    const where = ["e.starts_on <= ?", "e.ends_on >= ?", "e.status <> 'Cancelled'"];
    const values: (string | number)[] = [windowTo, windowFrom];

    if (campus) {
      where.push("e.campus = ?");
      values.push(campus);
    }
    if (eventType) {
      where.push("e.event_type = ?");
      values.push(eventType);
    }
    if (className) {
      where.push("(e.audience_value = ? OR EXISTS (SELECT 1 FROM academic_event_classes c WHERE c.event_id = e.id AND c.class_name = ?))");
      values.push(className, className);
    }

    if (parentView) {
      // The three rules a parent is held to, in the query itself.
      where.push("e.status = 'Published'");
      where.push("e.visibility = 'Public'");
      if (childClassNames.size) {
        const placeholders = [...childClassNames].map(() => "?").join(",");
        where.push(
          `(e.audience IN ('All', 'Students') OR EXISTS (SELECT 1 FROM academic_event_classes c WHERE c.event_id = e.id AND c.class_name IN (${placeholders})))`,
        );
        values.push(...childClassNames);
      } else {
        // A parent with no linked child sees the school-wide announcements
        // and nothing class specific.
        where.push("e.audience IN ('All', 'Students')");
      }
    }

    const [rows] = await db.query(
      `SELECT ${EVENT_SELECT} FROM academic_events e WHERE ${where.join(" AND ")} ORDER BY e.starts_on, e.id`,
      values,
    );
    let events = rows as unknown as EventRow[];

    if (search) {
      events = events.filter((event) =>
        `${event.title} ${event.eventType} ${event.campus} ${event.audience} ${event.location} ${event.description}`
          .toLowerCase()
          .includes(search),
      );
    }

    // The classes each event touches, so a filter and the details panel
    // agree with the drag and drop the admin did.
    const [scopeRows] = await db.query(
      `SELECT event_id AS eventId, class_name AS className, COALESCE(section_name, '') AS sectionName
         FROM academic_event_classes WHERE event_id IN (${events.length ? events.map(() => "?").join(",") : "0"})`,
      events.map((event) => Number(event.id)),
    );
    const scopesByEvent = new Map<number, { className: string; sections: string[] }[]>();
    for (const row of scopeRows as { eventId: number; className: string; sectionName: string }[]) {
      const list = scopesByEvent.get(Number(row.eventId)) ?? [];
      const entry = list.find((item) => item.className === row.className) ?? { className: row.className, sections: [] };
      if (row.sectionName) entry.sections.push(row.sectionName);
      else entry.sections = [];
      list.push(entry);
      scopesByEvent.set(Number(row.eventId), list);
    }

    const timetables = await loadTimetables();

    /* ---------------- exports ---------------- */
    if (exportAs === "csv" || exportAs === "ics") {
      // Private staff events NEVER leave through an export.
      const exportable = events.filter((event) => event.visibility !== "Staff Only");

      if (exportAs === "csv") {
        const header = ["Date", "End", "Title", "Type", "Campus", "Audience", "Time", "Location", "Description", "Status"];
        const body = exportable.map((event) => [
          event.startsOn,
          event.endsOn,
          event.title,
          event.eventType,
          event.campus,
          event.audience,
          event.allDay ? "All day" : `${event.startTime} - ${event.endTime}`,
          event.location,
          event.description,
          event.status,
        ]);
        const csv = [header, ...body].map((line) => line.map(csvCell).join(",")).join("\r\n");
        return new NextResponse(csv, {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="academic-calendar-${from}-to-${to}.csv"`,
          },
        });
      }

      const ics = buildIcs(exportable, todayIso());
      return new NextResponse(ics, {
        headers: {
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition": `attachment; filename="academic-calendar-${from}-to-${to}.ics"`,
        },
      });
    }

    /* ---------------- the view payload ---------------- */
    const [campusRows, classRows, parentRows] = await Promise.all([
      db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((row) => row.name)),
      db
        .query("SELECT name FROM classes WHERE status = 'Active' ORDER BY id")
        .then(([r]) => (r as { name: string }[]).map((row) => row.name)),
      // Staff can preview any guardian's calendar, so the list is offered
      // with the children each one has.
      isParentSession
        ? Promise.resolve([] as { id: number; name: string; status: string; children: number }[])
        : db
            .query(
              `SELECT p.id, p.full_name AS name, p.status,
                      (SELECT COUNT(*) FROM parent_student_links l WHERE l.parent_id = p.id) AS children
                 FROM parent_accounts p ORDER BY p.full_name`,
            )
            .then(([r]) => r as { id: number; name: string; status: string; children: number }[]),
    ]);

    const days: Record<string, number[]> = {};
    for (const event of events) {
      let cursor = event.startsOn;
      let guard = 0;
      while (cursor <= event.endsOn && guard < 400) {
        (days[cursor] ??= []).push(Number(event.id));
        cursor = addDays(cursor, 1);
        guard += 1;
      }
    }

    return NextResponse.json({
      view,
      anchor,
      from,
      to,
      windowFrom,
      windowTo,
      role: user.role,
      parentView,
      canAdd: !parentView && (user.role === "admin" || user.role === "staff"),
      events: events.map((event) => ({
        ...event,
        classes: scopesByEvent.get(Number(event.id)) ?? [],
      })),
      days,
      options: { campuses: campusRows, classes: classRows, types: EVENT_TYPES },
      parents: parentRows,
      timetables,
      counts: {
        total: events.length,
        holidays: events.filter((event) => event.eventType === "Holiday").length,
        exams: events.filter((event) => event.eventType === "Exam").length,
        private: events.filter((event) => event.visibility === "Staff Only").length,
        published: events.filter((event) => event.status === "Published").length,
      },
      childClasses,
    });
  } catch (error) {
    console.error("Calendar load failed:", error);
    return NextResponse.json({ error: "The calendar could not be loaded." }, { status: 500 });
  }
}
