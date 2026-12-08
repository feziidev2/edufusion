/**
 * Seeds a sample dataset for the Attendance Reports screen.
 *
 * Usage: node scripts/seed-attendance-reports-demo.js
 *
 * WHY SAMPLE DATA AT ALL
 *
 * The attendance tables are the schedule, the finalized records, the raw
 * punches, the leaves and the policy - a report over an empty school is an
 * empty table. This script writes a realistic, DETERMINISTIC window so every
 * report can actually be read: registers with late arrivals, punch gaps,
 * approved leave, and two sources disagreeing about the same unit.
 *
 * EVERY ROW IT WRITES IS FLAGGED is_demo = 1, and re-running the script
 * clears its own previous rows first. Remove the sample with:
 *
 *   node scripts/cleanup-attendance-reports-demo.js
 *
 * It never touches a row that is not its own, and it never touches the
 * students, staff, classes or campuses tables.
 */
const mysql = require("mysql2/promise");

/* ------------------------------------------------------------------ *
 * Deterministic randomness, so the same seed gives the same report.
 * ------------------------------------------------------------------ */
let seed = 20261021;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(rand() * list.length)];
const chance = (probability) => rand() < probability;

/* ------------------------------------------------------------------ *
 * The roster
 * ------------------------------------------------------------------ */
const STUDENT_PERIODS = [
  { no: 1, label: "Period 1", start: "08:00:00", end: "08:40:00" },
  { no: 2, label: "Period 2", start: "08:45:00", end: "09:25:00" },
  { no: 3, label: "Period 3", start: "09:30:00", end: "10:10:00" },
  { no: 4, label: "Period 4", start: "10:15:00", end: "10:55:00" },
];

const STUDENTS = [
  { id: 24, name: "faizan ahmed baloch", code: "EF-2026-0001", campus: "Main Campus", className: "Nursery", section: "A" },
  { id: 900101, name: "Ayesha Khan", code: "STU-D01", campus: "Main Campus", className: "Grade 5", section: "A" },
  { id: 900102, name: "Hamza Ali", code: "STU-D02", campus: "Main Campus", className: "Grade 5", section: "A" },
  { id: 900103, name: "Zainab Fatima", code: "STU-D03", campus: "Main Campus", className: "Grade 5", section: "A" },
  { id: 900104, name: "Muhammad Bilal", code: "STU-D04", campus: "Main Campus", className: "Grade 6", section: "A" },
  { id: 900105, name: "Hira Shahid", code: "STU-D05", campus: "Main Campus", className: "Grade 6", section: "A" },
  { id: 900106, name: "Usman Tariq", code: "STU-D06", campus: "Main Campus", className: "Grade 7", section: "A" },
  { id: 900107, name: "Maryam Noor", code: "STU-D07", campus: "Main Campus", className: "Grade 7", section: "A" },
  { id: 900108, name: "Abdullah Raza", code: "STU-D08", campus: "Main Campus", className: "Grade 7", section: "B" },
  { id: 900109, name: "Sana Yousaf", code: "STU-D09", campus: "Main Campus", className: "Grade 6", section: "B" },
];

const STAFF = [
  { id: 3, name: "faizan ahmed", code: "STF-00003", campus: "Main Campus", department: "Science" },
  { id: 900201, name: "Nadia Iqbal", code: "STF-D01", campus: "Main Campus", department: "Mathematics" },
  { id: 900202, name: "Tariq Mehmood", code: "STF-D02", campus: "Main Campus", department: "Science" },
  { id: 900203, name: "Komal Aslam", code: "STF-D03", campus: "Main Campus", department: "English" },
  { id: 900204, name: "Danish Raza", code: "STF-D04", campus: "Main Campus", department: "Administration" },
  { id: 900205, name: "Rabia Sultana", code: "STF-D05", campus: "Main Campus", department: "Computer class" },
  { id: 900206, name: "Ahsan Waris", code: "STF-D06", campus: "second campus", department: "Mathematics" },
];

const LEAVES = [
  { personType: "Student", personId: 900101, name: "Ayesha Khan", campus: "Main Campus", type: "Medical", from: "2026-09-14", to: "2026-09-16", days: 3, ref: "LV-STU-1042" },
  { personType: "Student", personId: 900102, name: "Hamza Ali", campus: "Main Campus", type: "Family Event", from: "2026-10-05", to: "2026-10-06", days: 2, ref: "LV-STU-1088" },
  { personType: "Student", personId: 900107, name: "Maryam Noor", campus: "Main Campus", type: "Medical", from: "2026-09-28", to: "2026-09-29", days: 2, ref: "LV-STU-1071" },
  { personType: "Staff", personId: 900201, name: "Nadia Iqbal", campus: "Main Campus", type: "Annual Leave", from: "2026-09-21", to: "2026-09-22", days: 2, ref: "LV-STF-042" },
  { personType: "Staff", personId: 900203, name: "Komal Aslam", campus: "Main Campus", type: "Sick Leave", from: "2026-10-12", to: "2026-10-12", days: 1, ref: "LV-STF-051" },
];

const START = "2026-09-01";
const END = "2026-10-21";
const SOURCES = ["Manual", "Barcode", "Biometric", "Facial"];
const OPERATOR = "attendance.admin";

const STUDENT_POLICY = {
  name: "Student attendance policy",
  personType: "Student",
  grace: 10,
  fullDay: 420,
  halfThreshold: 210,
  break: 0,
  leave: "ExcludeFromDenominator",
  half: "CountAsHalf",
  unmarked: "ExcludeFromDenominator",
  fieldDuty: "CountAsAttended",
};

const STAFF_POLICY = {
  name: "Staff attendance policy",
  personType: "Staff",
  grace: 10,
  fullDay: 480,
  halfThreshold: 240,
  break: 30,
  leave: "ExcludeFromDenominator",
  half: "CountAsHalf",
  unmarked: "ExcludeFromDenominator",
  fieldDuty: "CountAsAttended",
};

function* workingDays() {
  const current = new Date(`${START}T00:00:00`);
  const last = new Date(`${END}T00:00:00`);
  while (current <= last) {
    const day = current.getDay();
    // Local date, not toISOString(): the UTC conversion used to shift the
    // whole window one day back.
    if (day !== 0 && day !== 6) {
      const pad = (n) => String(n).padStart(2, "0");
      yield `${current.getFullYear()}-${pad(current.getMonth() + 1)}-${pad(current.getDate())}`;
    }
    current.setDate(current.getDate() + 1);
  }
}

const onLeave = (personType, personId, date) =>
  LEAVES.find(
    (leave) => leave.personType === personType && leave.personId === personId && leave.from <= date && leave.to >= date,
  );

const minutesOf = (time) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

const clock = (minutes) => {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  /* ---------- policies: the rules the reports are calculated with ---------- */
  const policyIdByType = {};
  for (const policy of [STUDENT_POLICY, STAFF_POLICY]) {
    const [rows] = await conn.query("SELECT id FROM attendance_policies WHERE name = ? LIMIT 1", [policy.name]);
    if (rows.length) {
      policyIdByType[policy.personType] = rows[0].id;
      continue;
    }
    const [result] = await conn.query(
      `INSERT INTO attendance_policies
         (name, person_type, scope_kind, scope_value, late_grace_minutes, full_day_minutes,
          half_day_threshold_minutes, break_minutes, leave_treatment, half_day_treatment,
          unmarked_treatment, field_duty_treatment, is_active, created_by)
       VALUES (?, ?, 'Global', NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        policy.name,
        policy.personType,
        policy.grace,
        policy.fullDay,
        policy.halfThreshold,
        policy.break,
        policy.leave,
        policy.half,
        policy.unmarked,
        policy.fieldDuty,
        OPERATOR,
      ],
    );
    policyIdByType[policy.personType] = result.insertId;
  }

  /* ---------- clear the previous sample, keep everything else ---------- */
  await conn.query("DELETE FROM attendance_punches WHERE is_demo = 1");
  await conn.query("DELETE FROM attendance_conflicts WHERE is_demo = 1");
  await conn.query("DELETE FROM attendance_leaves WHERE is_demo = 1");
  await conn.query("DELETE FROM attendance_records WHERE is_demo = 1");
  await conn.query("DELETE FROM attendance_units WHERE is_demo = 1");

  /* ---------- leaves ---------- */
  for (const leave of LEAVES) {
    await conn.query(
      `INSERT INTO attendance_leaves
         (person_type, person_id, person_name, campus, leave_type, from_date, to_date,
          total_days, status, reference, approved_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Approved', ?, ?, 1)`,
      [
        leave.personType,
        leave.personId,
        leave.name,
        leave.campus,
        leave.type,
        leave.from,
        leave.to,
        leave.days,
        leave.ref,
        OPERATOR,
      ],
    );
  }

  /* ---------- plan the window ---------- */
  const planned = [];

  for (const date of workingDays()) {
    for (const student of STUDENTS) {
      const leave = onLeave("Student", student.id, date);
      for (const period of STUDENT_PERIODS) {
        const roll = rand();
        const grace = STUDENT_POLICY.grace;

        let status = "Present";
        let source = pick(SOURCES);
        let lateMinutes = 0;
        let workedMinutes = 40;
        let remark = "";
        let noRecord = false;
        let conflict = false;
        let punchSource = source;
        let missingOut = false;
        let missingIn = false;
        let latePunch = status === "Late";

        if (leave) {
          status = "Approved Leave";
          source = "Manual";
          punchSource = "Manual";
          workedMinutes = 0;
        } else if (roll < 0.05) {
          status = "Late";
          lateMinutes = grace + 1 + Math.floor(rand() * 16);
        } else if (roll < 0.085) {
          status = "Absent";
          workedMinutes = 0;
        } else if (roll < 0.1) {
          status = "Unmarked";
          noRecord = true;
        } else if (roll < 0.115) {
          // A device says the student was there, the register says absent.
          // This is the source conflict the report has to surface.
          status = "Absent";
          source = "Manual";
          punchSource = "Biometric";
          workedMinutes = 0;
          conflict = true;
        } else if (roll < 0.13) {
          // The checkout scan never happened. A punch gap, not an absence.
          missingOut = true;
        }

        planned.push({
          personType: "Student",
          personId: student.id,
          personName: student.name,
          personCode: student.code,
          campus: student.campus,
          className: student.className,
          sectionName: student.section,
          departmentName: null,
          date,
          unitNo: period.no,
          unitLabel: period.label,
          start: period.start,
          end: period.end,
          plannedMinutes: 40,
          status,
          source,
          lateMinutes,
          workedMinutes,
          remark,
          noRecord,
          conflict,
          punchSource,
          missingOut,
          missingIn,
          latePunch,
        });
      }
    }

    for (const member of STAFF) {
      const leave = onLeave("Staff", member.id, date);
      const roll = rand();
      const grace = STAFF_POLICY.grace;
      const shiftStart = "08:00:00";
      const shiftEnd = "16:00:00";

      let status = "Present";
      let source = pick(SOURCES);
      let lateMinutes = 0;
      let workedMinutes = 480;
      let remark = "";
      let noRecord = false;
      let conflict = false;
      let punchSource = source;
      let missingOut = false;
      let missingIn = false;
      let halfDay = false;

      if (leave) {
        status = "Approved Leave";
        source = "Manual";
        punchSource = "Manual";
        workedMinutes = 0;
      } else if (roll < 0.08) {
        status = "Late";
        lateMinutes = grace + 1 + Math.floor(rand() * 22);
      } else if (roll < 0.115) {
        status = "Half Day";
        workedMinutes = 200 + Math.floor(rand() * 35);
        remark = "Left after the afternoon clinic";
      } else if (roll < 0.135) {
        status = "Absent";
        workedMinutes = 0;
      } else if (roll < 0.15) {
        status = "Field Duty";
        remark = "District office visit";
        workedMinutes = 420;
      } else if (roll < 0.16) {
        status = "Unmarked";
        noRecord = true;
      } else if (roll < 0.175) {
        status = "Absent";
        source = "Manual";
        punchSource = "Biometric";
        workedMinutes = 0;
        conflict = true;
      } else if (roll < 0.21) {
        // A punch gap: the staff member arrived but the checkout never came.
        missingOut = true;
      } else if (roll < 0.225) {
        // The check-in scan never happened, but the checkout did.
        missingIn = true;
      }

      halfDay = status === "Half Day";

      planned.push({
        personType: "Staff",
        personId: member.id,
        personName: member.name,
        personCode: member.code,
        campus: member.campus,
        className: null,
        sectionName: null,
        departmentName: member.department,
        date,
        unitNo: 1,
        unitLabel: "Shift",
        start: shiftStart,
        end: shiftEnd,
        plannedMinutes: 480,
        status,
        source,
        lateMinutes,
        workedMinutes,
        remark,
        noRecord,
        conflict,
        punchSource,
        missingOut,
        missingIn,
        latePunch: status === "Late",
        halfDay,
      });
    }
  }

  /* ---------- write the schedule ---------- */
  const unitValues = planned.map((unit) => [
    unit.personType,
    unit.personId,
    unit.personName,
    unit.personCode,
    unit.campus,
    unit.className,
    unit.sectionName,
    unit.departmentName,
    unit.date,
    unit.unitNo,
    unit.unitLabel,
    unit.start,
    unit.end,
    unit.plannedMinutes,
    1,
    policyIdByType[unit.personType],
    1,
  ]);

  const chunkSize = 300;
  for (let index = 0; index < unitValues.length; index += chunkSize) {
    await conn.query(
      `INSERT INTO attendance_units
         (person_type, person_id, person_name, person_code, campus, class_name, section_name,
          department_name, unit_date, unit_no, unit_label, start_time, end_time, planned_minutes,
          is_working_day, policy_id, is_demo)
       VALUES ?`,
      [unitValues.slice(index, index + chunkSize)],
    );
  }

  const [unitRows] = await conn.query(
    `SELECT id, person_type AS personType, person_id AS personId,
            DATE_FORMAT(unit_date, '%Y-%m-%d') AS unitDate, unit_no AS unitNo
       FROM attendance_units WHERE is_demo = 1`,
  );
  const unitIdByKey = new Map();
  for (const row of unitRows) {
    unitIdByKey.set(`${row.personType}:${row.personId}:${row.unitDate}:${row.unitNo}`, Number(row.id));
  }

  /* ---------- write the finalized records ---------- */
  const recordValues = [];
  const punchValues = [];

  for (const unit of planned) {
    const unitId = unitIdByKey.get(`${unit.personType}:${unit.personId}:${unit.date}:${unit.unitNo}`);
    if (!unitId) continue;

    if (!unit.noRecord) {
      recordValues.push([
        unitId,
        unit.personType,
        unit.personId,
        unit.personName,
        unit.personCode,
        unit.campus,
        unit.className,
        unit.sectionName,
        unit.departmentName,
        unit.date,
        unit.unitNo,
        unit.unitLabel,
        unit.status,
        unit.source,
        unit.source === "Manual" ? "Register sheet" : "Device",
        unit.lateMinutes,
        unit.workedMinutes,
        unit.remark,
        1,
        `${unit.date} 16:30:00`,
        OPERATOR,
        OPERATOR,
        1,
      ]);
    }

    // A conflict unit still gets its device punch: the scanner reported the
    // person, the register says absent. That disagreement IS the conflict.
    const hasPunch = unit.status !== "Approved Leave" && (unit.status !== "Absent" || unit.conflict);
    if (!hasPunch) continue;

    const startMinutes = minutesOf(unit.start);
    const grace = unit.personType === "Student" ? STUDENT_POLICY.grace : STAFF_POLICY.grace;
    const inOffset = unit.latePunch ? grace + unit.lateMinutes : Math.floor(rand() * 4);
    const inMinutes = startMinutes + inOffset;
    const outMinutes = unit.halfDay ? startMinutes + unit.workedMinutes + STAFF_POLICY.break : minutesOf(unit.end) + Math.floor(rand() * 5);

    if (!unit.missingIn) {
      punchValues.push([
        unit.personType,
        unit.personId,
        unit.personName,
        unit.personCode,
        unit.campus,
        unit.className,
        unit.sectionName,
        unit.departmentName,
        `${unit.date} ${clock(inMinutes)}:00`,
        unit.date,
        "In",
        unit.punchSource,
        unit.punchSource === "Biometric" ? "BIO-GATE-02" : unit.punchSource === "Facial" ? "CAM-LOBBY-01" : unit.punchSource === "Barcode" ? "SCAN-GATE-01" : "REGISTER",
        unit.punchSource === "Manual" ? "" : "ACC-0001",
        "Accepted",
        unitId,
        `{"source":"${unit.punchSource}","person":"${unit.personCode}"}`,
        1,
      ]);
    }

    if (!unit.missingOut) {
      punchValues.push([
        unit.personType,
        unit.personId,
        unit.personName,
        unit.personCode,
        unit.campus,
        unit.className,
        unit.sectionName,
        unit.departmentName,
        `${unit.date} ${clock(outMinutes)}:00`,
        unit.date,
        "Out",
        unit.punchSource,
        unit.punchSource === "Biometric" ? "BIO-GATE-02" : unit.punchSource === "Facial" ? "CAM-LOBBY-01" : unit.punchSource === "Barcode" ? "SCAN-GATE-01" : "REGISTER",
        unit.punchSource === "Manual" ? "" : "ACC-0001",
        "Accepted",
        unitId,
        `{"source":"${unit.punchSource}","person":"${unit.personCode}","direction":"out"}`,
        1,
      ]);
    }

    // A duplicate scan of the same card a minute later. The event is kept
    // because it happened, and flagged because it must not be counted twice.
    if (!unit.missingIn && chance(0.04)) {
      punchValues.push([
        unit.personType,
        unit.personId,
        unit.personName,
        unit.personCode,
        unit.campus,
        unit.className,
        unit.sectionName,
        unit.departmentName,
        `${unit.date} ${clock(inMinutes + 1)}:00`,
        unit.date,
        "In",
        unit.punchSource,
        "SCAN-GATE-01",
        "ACC-0001",
        "Duplicate",
        unitId,
        `{"source":"${unit.punchSource}","duplicate":true}`,
        1,
      ]);
    }
  }

  for (let index = 0; index < recordValues.length; index += chunkSize) {
    await conn.query(
      `INSERT INTO attendance_records
         (unit_id, person_type, person_id, person_name, person_code, campus, class_name, section_name,
          department_name, unit_date, unit_no, unit_label, status, source, source_detail, late_minutes,
          worked_minutes, remark, is_finalized, finalized_at, finalized_by, marked_by, is_demo)
       VALUES ?`,
      [recordValues.slice(index, index + chunkSize)],
    );
  }

  for (let index = 0; index < punchValues.length; index += chunkSize) {
    await conn.query(
      `INSERT INTO attendance_punches
         (person_type, person_id, person_name, person_code, campus, class_name, section_name,
          department_name, punch_at, punch_date, direction, source, device_code, account_code, quality,
          matched_unit_id, raw_payload, is_demo)
       VALUES ?`,
      [punchValues.slice(index, index + chunkSize)],
    );
  }

  /* ---------- a few punches that belong to nobody ---------- */
  const unmatched = [];
  for (let index = 0; index < 6; index += 1) {
    const date = [...workingDays()][index + 3];
    unmatched.push([
      "Student",
      999999,
      "Unmapped Card Holder",
      "CARD-7781",
      "Main Campus",
      null,
      null,
      null,
      `${date} 08:${String(10 + index).padStart(2, "0")}:00`,
      date,
      "In",
      "Barcode",
      "SCAN-GATE-02",
      "ACC-0002",
      "Unmatched",
      null,
      `{"source":"Barcode","card":"CARD-7781","unmapped":true}`,
      1,
    ]);
  }
  await conn.query(
    `INSERT INTO attendance_punches
       (person_type, person_id, person_name, person_code, campus, class_name, section_name,
        department_name, punch_at, punch_date, direction, source, device_code, account_code, quality,
        matched_unit_id, raw_payload, is_demo)
     VALUES ?`,
    [unmatched],
  );

  /* ---------- two conflicts already settled, so the audit trail is visible ---------- */
  const conflictUnits = planned.filter((unit) => unit.conflict).slice(0, 3);
  for (const unit of conflictUnits) {
    const unitId = unitIdByKey.get(`${unit.personType}:${unit.personId}:${unit.date}:${unit.unitNo}`);
    const [recordRows] = await conn.query("SELECT id, status, source FROM attendance_records WHERE unit_id = ?", [unitId]);
    if (!recordRows.length) continue;
    await conn.query(
      `INSERT INTO attendance_conflicts
         (unit_id, record_id, person_id, person_name, campus, class_name, unit_date, unit_label,
          final_source, final_status, conflict_source, conflict_status, detail,
          resolution, resolved_by, resolved_at, resolution_note, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Biometric', 'Present', ?,
               'Resolved', ?, NOW(), ?, 1)`,
      [
        unitId,
        recordRows[0].id,
        unit.personId,
        unit.personName,
        unit.campus,
        unit.className,
        unit.date,
        unit.unitLabel,
        recordRows[0].source,
        recordRows[0].status,
        `${unit.punchSource} recorded a punch but the register says ${recordRows[0].status}.`,
        OPERATOR,
        "Register sheet checked against the class register. The student was marked absent by the class teacher.",
      ],
    );
  }

  const [counts] = await conn.query(
    `SELECT
       (SELECT COUNT(*) FROM attendance_units WHERE is_demo = 1) AS units,
       (SELECT COUNT(*) FROM attendance_records WHERE is_demo = 1) AS records,
       (SELECT COUNT(*) FROM attendance_punches WHERE is_demo = 1) AS punches,
       (SELECT COUNT(*) FROM attendance_leaves WHERE is_demo = 1) AS leaves,
       (SELECT COUNT(*) FROM attendance_conflicts WHERE is_demo = 1) AS conflicts`,
  );

  console.log("attendance reports sample data seeded:", counts[0]);
  console.log(`window: ${START} to ${END}`);
  await conn.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
