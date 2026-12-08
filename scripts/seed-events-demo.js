/**
 * Seeds a sample dataset for the Add / Manage Events screen.
 *
 * Usage: node scripts/seed-events-demo.js
 *
 * It writes a calendar with every kind of event the PRD names and every
 * status an event can be in:
 *
 *   Mid-Autumn Holiday    Holiday   Approved    (a holiday that is not live yet)
 *   Mid-Term Examination  Exam      Draft
 *   Science Fair          Activity  Draft       (overlaps the examination)
 *   Parent Teacher Meeting Meeting  Published   (an activity never touches attendance)
 *   Annual Sports Day     Activity  Published
 *
 * Nothing published here is a holiday, so the sample never disturbs the
 * attendance schedule. Publishing a holiday from the screen is the way to
 * see that effect.
 *
 * EVERY row it writes is flagged is_demo = 1, and re-running the script
 * clears its own previous rows first. Remove the sample with:
 *
 *   node scripts/cleanup-events-demo.js
 */
const mysql = require("mysql2/promise");

const OPERATOR = "attendance.admin";
const CAMPUS = "Main Campus";
const SESSION = "2026 - 2027";

const EVENTS = [
  {
    title: "Mid-Autumn Holiday",
    eventType: "Holiday",
    startsOn: "2026-10-05",
    endsOn: "2026-10-06",
    status: "Approved",
    audience: "All",
    audienceValue: "",
    workingDayOverride: false,
    location: "",
    description: "The school is closed for the Mid-Autumn break. Teachers report on the first working day.",
    notify: 1,
    notificationTitle: "Mid-Autumn Holiday",
    notificationBody: "The school is closed on 5 and 6 October. Classes resume on 7 October.",
  },
  {
    title: "Mid-Term Examination",
    eventType: "Exam",
    startsOn: "2026-11-10",
    endsOn: "2026-11-14",
    status: "Draft",
    audience: "Class",
    audienceValue: "Grade 5",
    workingDayOverride: false,
    location: "Examination hall",
    description: "Mid-term papers for Grade 5. The timetable runs on the examination slots.",
    notify: 1,
    notificationTitle: "Mid-Term Examination",
    notificationBody: "Grade 5 examinations start on 10 November. The revised timetable will be shared.",
  },
  {
    title: "Science Fair",
    eventType: "Activity",
    startsOn: "2026-11-12",
    endsOn: "2026-11-12",
    status: "Draft",
    audience: "Class",
    audienceValue: "Grade 5",
    workingDayOverride: false,
    location: "Main hall",
    description: "Projects on display during the examination week. It sits inside the examination dates, so it shows up as an overlap.",
    notify: 0,
    notificationTitle: "",
    notificationBody: "",
  },
  {
    title: "Parent Teacher Meeting",
    eventType: "Meeting",
    startsOn: "2026-11-21",
    endsOn: "2026-11-21",
    status: "Published",
    audience: "All",
    audienceValue: "",
    workingDayOverride: false,
    location: "Classrooms",
    description: "Ten minute slots with each class teacher. Appointments are booked at the front desk.",
    notify: 1,
    notificationTitle: "Parent Teacher Meeting",
    notificationBody: "The parent teacher meeting is on 21 November. Book your slot at the front desk.",
  },
  {
    title: "Annual Sports Day",
    eventType: "Activity",
    startsOn: "2026-12-05",
    endsOn: "2026-12-05",
    status: "Published",
    audience: "All",
    audienceValue: "",
    workingDayOverride: false,
    location: "Sports ground",
    description: "House competitions from 8 am. Parents are welcome from 10 am.",
    notify: 1,
    notificationTitle: "Annual Sports Day",
    notificationBody: "Annual Sports Day is on 5 December. House teams and the schedule are on the noticeboard.",
  },
  {
    title: "Staff Briefing",
    eventType: "Meeting",
    startsOn: "2026-10-27",
    endsOn: "2026-10-27",
    status: "Published",
    audience: "Staff",
    audienceValue: "",
    // Staff only: this one must never reach a parent, on screen or in an export.
    visibility: "Staff Only",
    workingDayOverride: false,
    location: "Staff room",
    description: "Internal briefing for the staff. Not for parents.",
    notify: 1,
    notificationTitle: "Staff Briefing",
    notificationBody: "Staff briefing on 27 October in the staff room.",
  },
];

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  // Clear the previous sample, children first, plus any hand-made test event.
  await conn.query(
    "DELETE FROM academic_event_classes WHERE event_id IN (SELECT id FROM academic_events WHERE title = 'Staff Briefing (private)')",
  );
  await conn.query("DELETE FROM academic_events WHERE title = 'Staff Briefing (private)'");
  await conn.query(
    `DELETE i FROM academic_event_attendance_impact i JOIN academic_events e ON e.id = i.event_id WHERE e.is_demo = 1`,
  );
  await conn.query(
    `DELETE n FROM academic_event_notifications n JOIN academic_events e ON e.id = n.event_id WHERE e.is_demo = 1`,
  );
  await conn.query(
    `DELETE l FROM academic_event_logs l JOIN academic_events e ON e.id = l.event_id WHERE e.is_demo = 1`,
  );
  await conn.query(
    `DELETE o FROM academic_event_overlaps o JOIN academic_events e ON e.id = o.event_id WHERE e.is_demo = 1`,
  );
  await conn.query(`DELETE FROM academic_events WHERE is_demo = 1`);

  const [sessionRows] = await conn.query(`SELECT name FROM academic_years ORDER BY id DESC LIMIT 1`);
  const session = sessionRows.length ? sessionRows[0].name : SESSION;

  const built = [];
  for (const event of EVENTS) {
    const [result] = await conn.query(
      `INSERT INTO academic_events
         (title, event_type, starts_on, ends_on, all_day, campus, audience, audience_value, visibility,
          working_day_override, location, description, status, notify_audience,
          notification_title, notification_body, created_by, approved_at, approved_by,
          published_at, published_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event.title,
        event.eventType,
        event.startsOn,
        event.endsOn,
        1,
        CAMPUS,
        event.audience,
        event.audienceValue || null,
        event.visibility || "Public",
        event.workingDayOverride ? 1 : 0,
        event.location || null,
        event.description || null,
        event.status,
        event.notify,
        event.notificationTitle || null,
        event.notificationBody || null,
        OPERATOR,
        event.status === "Draft" ? null : `${event.startsOn} 09:00:00`,
        event.status === "Draft" ? null : OPERATOR,
        event.status === "Published" ? `${event.startsOn} 09:05:00` : null,
        event.status === "Published" ? OPERATOR : null,
        1,
      ],
    );

    const eventId = Number(result.insertId);
    await conn.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'created', ?, ?)`, [
      eventId,
      `${event.title} - ${event.startsOn}`,
      OPERATOR,
    ]);
    if (event.status !== "Draft") {
      await conn.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'approved', ?, ?)`, [
        eventId,
        "Sample event, approved without an overlap check",
        OPERATOR,
      ]);
    }
    if (event.status === "Published") {
      await conn.query(`INSERT INTO academic_event_logs (event_id, action, detail, actor) VALUES (?, 'published', ?, ?)`, [
        eventId,
        `${event.eventType} published. No attendance schedule change.`,
        OPERATOR,
      ]);
    }

    built.push({ eventId, title: event.title, status: event.status });
  }

  console.log("calendar sample data seeded:", built);
  await conn.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
