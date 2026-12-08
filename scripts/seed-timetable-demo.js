/**
 * Seeds a sample dataset for the Add Timetable screen.
 *
 * Usage: node scripts/seed-timetable-demo.js
 *
 * It writes three timetables for the current academic session:
 *
 *   Grade 5 - A  Published   a full week, live from the start of the term
 *   Grade 6 - A  Published   another week, different teachers and rooms
 *   Grade 5 - B  Draft       an unfinished week to continue
 *
 * The published Grade 5 - A is what makes the conflict check meaningful:
 * booking the same teacher or the same room in the same slot for another
 * section has to be refused, and that refusal can only be shown against a
 * timetable that is already live.
 *
 * EVERY version it writes is flagged is_demo = 1, and re-running the script
 * clears its own previous rows first. Remove the sample with:
 *
 *   node scripts/cleanup-timetable-demo.js
 *
 * It never touches the students, staff, classes, subjects or campuses
 * tables, and it never touches a timetable that is not its own.
 */
const mysql = require("mysql2/promise");

const CAMPUS = "Main Campus";
const SESSION = "2026 - 2027";
const OPERATOR = "attendance.admin";
// The running term starts before today, so that version is CURRENT.
const CURRENT_FROM = "2026-09-01";
const CURRENT_TO = "2026-10-31";
// The next term starts later, so that version is FUTURE.
const FUTURE_FROM = "2026-11-01";
const FUTURE_TO = "2027-01-31";

const SLOTS = [
  { no: 1, label: "Period 1", kind: "Teaching", start: "08:00", end: "08:45" },
  { no: 2, label: "Period 2", kind: "Teaching", start: "08:45", end: "09:30" },
  { no: 3, label: "Break", kind: "Break", start: "09:30", end: "09:45" },
  { no: 4, label: "Period 3", kind: "Teaching", start: "09:45", end: "10:30" },
  { no: 5, label: "Period 4", kind: "Teaching", start: "10:30", end: "11:15" },
  { no: 6, label: "Lunch", kind: "Break", start: "11:15", end: "11:45" },
  { no: 7, label: "Period 5", kind: "Teaching", start: "11:45", end: "12:30" },
];

const WEEK = [1, 2, 3, 4, 5];

/** subject id in the DB -> the demo name used in the entries */
const SUBJECTS = {
  1: "Mathematics",
  2: "Physics",
  3: "English Language",
  4: "Computer Science",
  5: "History",
};

const GRADE_5 = {
  className: "Grade 5",
  sectionName: "A",
  shift: "Morning",
  status: "Published", from: CURRENT_FROM, to: CURRENT_TO,
  // weekday -> [ [periodNo, subjectId, teacher, room] ]
  plan: {
    1: [
      [1, 1, "faizan ahmed", "Room 101"],
      [2, 3, "Nadia Iqbal", "Room 102"],
      [4, 4, "Tariq Mehmood", "Lab 1"],
      [5, 3, "Nadia Iqbal", "Room 102"],
      [7, 1, "faizan ahmed", "Room 101"],
    ],
    2: [
      [1, 3, "Nadia Iqbal", "Room 102"],
      [2, 1, "faizan ahmed", "Room 101"],
      [4, 5, "Maryam Noor", "Room 103"],
      [5, 4, "Tariq Mehmood", "Lab 1"],
      [7, 1, "faizan ahmed", "Room 101"],
    ],
    3: [
      [1, 1, "faizan ahmed", "Room 101"],
      [2, 4, "Tariq Mehmood", "Lab 1"],
      [4, 3, "Nadia Iqbal", "Room 102"],
      [5, 1, "faizan ahmed", "Room 101"],
      [7, 5, "Maryam Noor", "Room 103"],
    ],
    4: [
      [1, 3, "Nadia Iqbal", "Room 102"],
      [2, 1, "faizan ahmed", "Room 101"],
      [4, 4, "Tariq Mehmood", "Lab 1"],
      [5, 5, "Maryam Noor", "Room 103"],
      [7, 1, "faizan ahmed", "Room 101"],
    ],
    5: [
      [1, 1, "faizan ahmed", "Room 101"],
      [2, 3, "Nadia Iqbal", "Room 102"],
      [4, 5, "Maryam Noor", "Room 103"],
      [5, 4, "Tariq Mehmood", "Lab 1"],
      [7, 1, "faizan ahmed", "Room 101"],
    ],
  },
};

const GRADE_6 = {
  className: "Grade 6",
  sectionName: "A",
  shift: "Morning",
  status: "Published", from: FUTURE_FROM, to: FUTURE_TO,
  plan: {
    1: [
      [1, 4, "Komal Aslam", "Lab 2"],
      [2, 2, "Hira Shahid", "Lab 1"],
      [4, 1, "Sana Yousaf", "Room 201"],
      [7, 2, "Hira Shahid", "Lab 1"],
    ],
    2: [
      [1, 1, "Sana Yousaf", "Room 201"],
      [2, 3, "Komal Aslam", "Room 202"],
      [4, 4, "Komal Aslam", "Lab 2"],
      [7, 1, "Sana Yousaf", "Room 201"],
    ],
    3: [
      [1, 2, "Hira Shahid", "Lab 1"],
      [2, 1, "Sana Yousaf", "Room 201"],
      [4, 3, "Komal Aslam", "Room 202"],
      [7, 4, "Komal Aslam", "Lab 2"],
    ],
    4: [
      [1, 1, "Sana Yousaf", "Room 201"],
      [2, 4, "Komal Aslam", "Lab 2"],
      [4, 2, "Hira Shahid", "Lab 1"],
      [7, 3, "Komal Aslam", "Room 202"],
    ],
    5: [
      [1, 3, "Komal Aslam", "Room 202"],
      [2, 2, "Hira Shahid", "Lab 1"],
      [4, 1, "Sana Yousaf", "Room 201"],
      [7, 4, "Komal Aslam", "Lab 2"],
    ],
  },
};

const GRADE_5_B = {
  className: "Grade 5",
  sectionName: "B",
  shift: "Morning",
  status: "Draft", from: FUTURE_FROM, to: FUTURE_TO,
  plan: {
    1: [
      [1, 1, "Usman Tariq", "Room 104"],
      [2, 3, "Zainab Fatima", "Room 105"],
    ],
    2: [[1, 4, "Usman Tariq", "Lab 1"]],
  },
};

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  // Clear the previous sample. Only demo versions are touched, and the
  // children go first because the version is their parent.
  await conn.query(`DELETE p FROM timetable_periods p JOIN timetable_versions v ON v.id = p.version_id WHERE v.is_demo = 1`);
  await conn.query(`DELETE e FROM timetable_entries e JOIN timetable_versions v ON v.id = e.version_id WHERE v.is_demo = 1`);
  await conn.query(`DELETE l FROM timetable_logs l JOIN timetable_versions v ON v.id = l.version_id WHERE v.is_demo = 1`);
  await conn.query(`DELETE FROM timetable_versions WHERE is_demo = 1`);

  const [sessionRows] = await conn.query(`SELECT name FROM academic_years ORDER BY id DESC LIMIT 1`);
  const session = sessionRows.length ? sessionRows[0].name : SESSION;

  const built = [];

  for (const spec of [GRADE_5, GRADE_6, GRADE_5_B]) {
    const [versionResult] = await conn.query(
      `INSERT INTO timetable_versions
         (campus, session_name, class_name, section_name, shift, version_no, status,
          effective_from, effective_to, notes, created_by, published_at, published_by, is_demo)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        CAMPUS,
        session,
        spec.className,
        spec.sectionName,
        spec.shift,
        spec.status,
        spec.from,
        spec.to,
        spec.status === "Draft" ? "Started, not finished yet." : "Term timetable.",
        OPERATOR,
        spec.status === "Published" ? `${spec.from} 08:00:00` : null,
        spec.status === "Published" ? OPERATOR : null,
      ],
    );
    const versionId = Number(versionResult.insertId);

    for (const weekday of WEEK) {
      for (const slot of SLOTS) {
        await conn.query(
          `INSERT INTO timetable_periods
             (version_id, weekday, period_no, period_label, kind, start_time, end_time, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [versionId, weekday, slot.no, slot.label, slot.kind, `${slot.start}:00`, `${slot.end}:00`, slot.no],
        );
      }
    }

    for (const [day, rows] of Object.entries(spec.plan)) {
      for (const [periodNo, subjectId, teacher, room] of rows) {
        const slot = SLOTS.find((item) => item.no === periodNo);
        if (!slot) continue;
        await conn.query(
          `INSERT INTO timetable_entries
             (version_id, weekday, period_no, subject_id, subject_name, teacher_name, room,
              start_time, end_time)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            versionId,
            Number(day),
            periodNo,
            subjectId,
            SUBJECTS[subjectId] ?? "Subject",
            teacher,
            room,
            `${slot.start}:00`,
            `${slot.end}:00`,
          ],
        );
      }
    }

    await conn.query(
      `INSERT INTO timetable_logs (version_id, action, detail, actor) VALUES (?, 'created', ?, ?)`,
      [versionId, `${CAMPUS} - ${spec.className} ${spec.sectionName} (${spec.shift})`, OPERATOR],
    );
    if (spec.status === "Published") {
      await conn.query(
        `INSERT INTO timetable_logs (version_id, action, detail, actor) VALUES (?, 'published', ?, ?)`,
        [versionId, `Live from ${spec.from} to ${spec.to}`, OPERATOR],
      );
    }

    built.push({ versionId, scope: `${spec.className} - ${spec.sectionName}`, status: spec.status });
  }

  console.log("timetable sample data seeded:", built);
  await conn.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
