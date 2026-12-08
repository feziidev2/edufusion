import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { loadPolicies, policyFor } from "@/lib/attendance-policy";
import {
  RECORD_STATUSES,
  creditFor,
  isoDate,
  percentage,
  text,
  treatmentStatements,
  type Policy,
} from "@/lib/attendance-reports";

/**
 * Attendance & Analytics (PRD: parent/student/teacher analytics portal).
 *
 *   "Parent/student: child + date range > records, calendar, analytics,
 *    trends, day detail, correction/leave requests. Teacher: assigned
 *    classes only. CRITICAL: Manage Attendance is the single source of
 *    truth - this module consumes attendance_units / attendance_records
 *    / attendance_punches / attendance_leaves and never creates a second
 *    register or recomputes percentages by different rules."
 *
 * Contract:
 *  - Percentage = policy-counted attended units / scheduled eligible units,
 *    computed with the SAME creditFor/policyFor/policy treatments the
 *    Attendance Reports module uses. Holidays and non-school days are
 *    excluded through attendance_units.is_working_day (maintained by the
 *    academic calendar publishing workflow).
 *  - Parents see only linked children with can_view_attendance; teachers
 *    only their staff_teaching_assignments classes; admins both views.
 *  - Requests (correction/leave) are submitted here but never mutate
 *    official records directly: an administrator's approval applies the
 *    correction through attendance_records with source='Correction' (the
 *    schema's own correction channel) and approved leaves flow back into
 *    the reports workflow exactly like seeded leaves.
 */

type Rows = Record<string, unknown>[];

type UnitRow = {
  id: number;
  personId: number;
  personName: string;
  personCode: string;
  campus: string;
  className: string;
  sectionName: string;
  unitDate: string;
  unitNo: number;
  unitLabel: string;
  startTime: string;
  endTime: string;
  isWorkingDay: number;
};

type RecordRow = {
  unitId: number;
  status: string;
  source: string;
  sourceDetail: string;
  lateMinutes: number;
  workedMinutes: number;
  remark: string;
  isFinalized: number;
  finalizedBy: string;
  markedBy: string;
};

type PunchRow = { matchedUnitId: number | null; direction: string; punchAt: string };

type LeaveRow = {
  id: number;
  personId: number;
  personName: string;
  leaveType: string;
  fromDate: string;
  toDate: string;
  totalDays: number;
  status: string;
  reference: string;
  approvedBy: string;
  decisionNote: string;
};

const UNITS_SELECT = `
  u.id, u.person_id AS personId, u.person_name AS personName, COALESCE(u.person_code, '') AS personCode,
  COALESCE(u.campus, '') AS campus, COALESCE(u.class_name, '') AS className, COALESCE(u.section_name, '') AS sectionName,
  DATE_FORMAT(u.unit_date, '%Y-%m-%d') AS unitDate, u.unit_no AS unitNo, u.unit_label AS unitLabel,
  TIME_FORMAT(u.start_time, '%H:%i') AS startTime, TIME_FORMAT(u.end_time, '%H:%i') AS endTime,
  u.is_working_day AS isWorkingDay`;

const RECORDS_SELECT = `
  r.unit_id AS unitId, r.status, r.source, COALESCE(r.source_detail, '') AS sourceDetail,
  r.late_minutes AS lateMinutes, r.worked_minutes AS workedMinutes, COALESCE(r.remark, '') AS remark,
  r.is_finalized AS isFinalized, COALESCE(r.finalized_by, '') AS finalizedBy, COALESCE(r.marked_by, '') AS markedBy`;

const q = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([r]) => r as Rows);

function placeholders(count: number) {
  return new Array(count).fill("?").join(",");
}

function chunk<T>(items: T[], size = 400): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function isoOf(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function todayIso() {
  return isoOf(new Date());
}

function monthBounds(month: string) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return { start: `${month}-01`, end: `${month}-${pad(last)}` };
}

function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  const [y, m, d] = from.split("-").map(Number);
  const cur = new Date(y, m - 1, d);
  const stop = new Date(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  while (cur <= stop) {
    out.push(isoOf(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function weekdayOf(date: string) {
  return WEEKDAYS[new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))).getDay()];
}

/** Monday of the week containing `date`, as YYYY-MM-DD (weekly trend bucket). */
function weekStartOf(date: string) {
  const d = new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  const shift = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - shift);
  return isoOf(d);
}

/** Roll a set of settled statuses up to one visible day status. */
function dayStatusOf(statuses: string[]): string {
  if (!statuses.length) return "";
  if (statuses.includes("Absent")) return "Absent";
  if (statuses.includes("Approved Leave")) return "Approved Leave";
  if (statuses.includes("Late")) return "Late";
  if (statuses.includes("Half Day")) return "Half Day";
  if (statuses.includes("Field Duty")) return "Field Duty";
  if (statuses.includes("Present")) return "Present";
  return "Unmarked";
}

type Pair = { unit: UnitRow; record: RecordRow | null };

/** Policy-driven totals for a set of unit/record pairs. */
function aggregate(pairs: Pair[], policy: Policy) {
  let scheduled = 0;
  let eligible = 0;
  let counted = 0;
  const counts: Record<string, number> = {};
  for (const { unit, record } of pairs) {
    scheduled += 1;
    const status = record?.status ?? "Unmarked";
    counts[status] = (counts[status] ?? 0) + 1;
    const credit = creditFor(status, policy);
    if (unit.isWorkingDay) {
      if (credit.inDenominator) eligible += 1;
      counted += credit.counted;
    }
  }
  return { scheduled, eligible, counted, counts, percent: percentage(counted, eligible) };
}

/**
 * PRD: "correction/leave request **if allowed**."
 *
 * Decided here, not in the client, and it repeats exactly what
 * `resolveChildAccess` enforces on POST — so the screen never offers a
 * submit button that would come back as a 403.
 */
function requestGate(role: string, mode: string, hasChild: boolean): { allowed: boolean; reason: string } {
  if (mode === "teacher") return { allowed: false, reason: "Class trends are read-only — pick a student to raise a correction or leave request." };
  if (role !== "parent" && role !== "admin") return { allowed: false, reason: "Correction and leave requests are submitted by guardians or administrators." };
  if (!hasChild) return { allowed: false, reason: "No student selected — requests are raised against one student record." };
  return { allowed: true, reason: "" };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const role = user.role;
    if (role !== "admin" && role !== "staff" && role !== "parent") {
      return NextResponse.json(
        { error: "Student self-service login is not provisioned; guardians can view attendance from a parent account." },
        { status: 403 },
      );
    }

    const mode = pickQuery(query, "mode") || (role === "staff" ? "teacher" : "child");
    const month = /^\d{4}-\d{2}$/.test(pickQuery(query, "month")) ? pickQuery(query, "month") : todayIso().slice(0, 7);
    const bounds = monthBounds(month);
    const to = isoDate(pickQuery(query, "to")) || (bounds.end < todayIso() ? bounds.end : todayIso());
    const from = isoDate(pickQuery(query, "from")) || bounds.start;
    const range = { from: from <= to ? from : to, to };
    const detailDate = isoDate(pickQuery(query, "date"));

    const policies = await loadPolicies();

    /* ================= teacher / class mode ================= */
    if (mode === "teacher") {
      const assignments =
        role === "admin"
          ? await adminClassOptions()
          : await teacherAssignments(user.email);
      /* no scheduled class anywhere (fresh install, or no teaching load) —
         return the empty shape instead of dereferencing an undefined class */
      if (!assignments.length) {
        return NextResponse.json({
          role, mode, assignments: [], activeAssignment: null, classStats: null, trends: emptyTrends(), students: [],
          policy: null, policyStatements: [], requests: requestGate(role, mode, false), range,
        });
      }
      const wantedClass = text(pickQuery(query, "class"), 60);
      const wantedSection = text(pickQuery(query, "section"), 32);
      const chosen = assignments.find((a) => a.className === wantedClass && a.sectionName === wantedSection) ?? assignments[0];
      const campusFilter = role === "admin" ? campusScope(request, "u.campus") : { sql: "", values: [] };

      const where = [
        "u.person_type = 'Student'",
        "u.is_working_day = 1",
        "u.unit_date BETWEEN ? AND ?",
        "u.class_name = ?",
        "u.section_name = ?",
      ];
      const values: (string | number)[] = [range.from, range.to, chosen.className, chosen.sectionName];
      if (campusFilter.sql) {
        where.push(campusFilter.sql);
        values.push(...campusFilter.values);
      }
      const unitRows = (await q(
        `SELECT ${UNITS_SELECT} FROM attendance_units u WHERE ${where.join(" AND ")} ORDER BY u.unit_date, u.person_name, u.unit_no`,
        values,
      )) as unknown as UnitRow[];
      const recordMap = await recordMapFor(unitRows.map((u) => u.id));
      const pairs: Pair[] = unitRows.map((unit) => ({ unit, record: recordMap.get(unit.id) ?? null }));

      const policy = policyFor(policies, "Student", { campus: chosen.campus || "", className: chosen.className, department: "" }, range.from, range.to);
      const classStats = aggregate(pairs, policy);

      const perStudent = new Map<string, { name: string; admissionNo: string; className: string; sectionName: string; pairs: Pair[] }>();
      for (const pair of pairs) {
        const key = pair.unit.personCode || pair.unit.personName;
        const entry = perStudent.get(key) ?? {
          name: pair.unit.personName,
          admissionNo: pair.unit.personCode,
          className: pair.unit.className,
          sectionName: pair.unit.sectionName,
          pairs: [],
        };
        entry.pairs.push(pair);
        perStudent.set(key, entry);
      }
      const students = [...perStudent.values()].map((s) => {
        const stat = aggregate(s.pairs, policy);
        return {
          admissionNo: s.admissionNo,
          fullName: s.name,
          className: s.className,
          sectionName: s.sectionName,
          scheduled: stat.scheduled,
          eligible: stat.eligible,
          present: (stat.counts["Present"] ?? 0) + (stat.counts["Late"] ?? 0),
          absent: stat.counts["Absent"] ?? 0,
          late: stat.counts["Late"] ?? 0,
          leave: stat.counts["Approved Leave"] ?? 0,
          unmarked: stat.counts["Unmarked"] ?? 0,
          percentage: stat.percent,
        };
      });

      return NextResponse.json({
        role,
        mode,
        assignments,
        activeAssignment: chosen,
        classStats,
        trends: buildTrends(pairs, range, policy),
        students,
        policy: policySummary(policy),
        policyStatements: treatmentStatements(policy),
        requests: requestGate(role, mode, false),
        range,
      });
    }

    /* ================= child mode (parent / admin) ================= */
    const children = role === "parent" ? await permittedChildren(user.id) : await adminStudentOptions();
    if (!children.length) {
      return NextResponse.json({
        role, mode, children: [], activeChild: null, calendar: [], events: [], stats: null,
        trends: emptyTrends(), dayDetail: null, corrections: [], leaves: [], pending: null,
        policy: null, policyStatements: [], requests: requestGate(role, mode, false), month, range,
      });
    }
    const wanted = text(pickQuery(query, "child"), 32);
    const found = children.find((c) => c.admissionNo === wanted);
    const child = found ?? children[0];
    if (wanted && !found) return NextResponse.json({ error: "That student is not linked to your account." }, { status: 403 });

    /* units cover month ∪ range so calendar and stats share one load */
    const loadFrom = [bounds.start, range.from].sort()[0];
    const loadTo = [bounds.end, range.to].sort()[1];
    const unitRows = (await q(
      `SELECT ${UNITS_SELECT} FROM attendance_units u
        WHERE u.person_type = 'Student' AND u.person_code = ?
          AND u.unit_date BETWEEN ? AND ?
        ORDER BY u.unit_date, u.unit_no`,
      [child.admissionNo, loadFrom, loadTo],
    )) as unknown as UnitRow[];
    const recordMap = await recordMapFor(unitRows.map((u) => u.id));
    const pairs: Pair[] = unitRows.map((unit) => ({ unit, record: recordMap.get(unit.id) ?? null }));

    /* punches are evidence only (check-in/out display, never percentage) */
    const punchRows = (await q(
      `SELECT p.matched_unit_id AS matchedUnitId, p.direction,
              DATE_FORMAT(p.punch_at, '%Y-%m-%d %H:%i') AS punchAt
         FROM attendance_punches p
        WHERE p.person_type = 'Student' AND p.person_code = ? AND p.punch_date BETWEEN ? AND ?
        ORDER BY p.punch_at`,
      [child.admissionNo, loadFrom, loadTo],
    )) as unknown as PunchRow[];

    /* approved leaves overlapping the load window */
    const leaveRows = (await q(
      `SELECT l.id, l.person_id AS personId, l.person_name AS personName, l.leave_type AS leaveType,
              DATE_FORMAT(l.from_date, '%Y-%m-%d') AS fromDate, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS toDate,
              l.total_days AS totalDays, l.status, COALESCE(l.reference, '') AS reference,
              COALESCE(l.approved_by, '') AS approvedBy, COALESCE(l.decision_note, '') AS decisionNote
         FROM attendance_leaves l
        WHERE l.person_type = 'Student' AND l.person_id = ? AND l.status = 'Approved'
          AND l.from_date <= ? AND l.to_date >= ?`,
      [child.studentId, loadTo, loadFrom],
    )) as unknown as LeaveRow[];

    const policy = policyFor(policies, "Student", { campus: child.campus, className: child.className, department: "" }, range.from, range.to);

    /* ---- calendar over the month ---- */
    const unitsByDate = new Map<string, Pair[]>();
    for (const pair of pairs) {
      const list = unitsByDate.get(pair.unit.unitDate) ?? [];
      list.push(pair);
      unitsByDate.set(pair.unit.unitDate, list);
    }
    const holidays = (await q(
      `SELECT title, DATE_FORMAT(starts_on, '%Y-%m-%d') AS startsOn, DATE_FORMAT(ends_on, '%Y-%m-%d') AS endsOn
         FROM academic_events
        WHERE event_type = 'Holiday' AND status = 'Published' AND starts_on <= ? AND ends_on >= ?`,
      [bounds.end, bounds.start],
    ).catch(() => [] as Rows)) as Rows;
    const holidayOf = (date: string) =>
      (holidays as Rows[number][]).find((h) => String(h.startsOn) <= date && date <= String(h.endsOn));

    const calendar = eachDay(bounds.start, bounds.end).map((date) => {
      const dayPairs = unitsByDate.get(date) ?? [];
      if (!dayPairs.length) {
        const holiday = holidayOf(date);
        return {
          date, weekday: weekdayOf(date), scheduled: 0, workingDay: false,
          counts: {}, dayStatus: holiday ? "Holiday" : "", holiday: holiday ? String(holiday.title) : "",
          percentage: null as number | null,
        };
      }
      const statuses = dayPairs.map((p) => p.record?.status ?? "Unmarked");
      const dayPolicyStats = aggregate(dayPairs, policy);
      const holiday = holidayOf(date);
      const allNonWorking = dayPairs.every((p) => !p.unit.isWorkingDay);
      return {
        date,
        weekday: weekdayOf(date),
        scheduled: dayPairs.length,
        workingDay: dayPairs.some((p) => p.unit.isWorkingDay),
        counts: dayPolicyStats.counts,
        dayStatus: allNonWorking ? "Holiday" : dayStatusOf(statuses),
        holiday: holiday ? String(holiday.title) : "",
        percentage: dayPolicyStats.percent,
      };
    });

    /* ---- stats + trends over the range ---- */
    const rangePairs = pairs.filter((p) => p.unit.unitDate >= range.from && p.unit.unitDate <= range.to && p.unit.isWorkingDay);
    const stats = aggregate(rangePairs, policy);

    /* ---- day detail ---- */
    let dayDetail: unknown = null;
    if (detailDate) {
      const dayPairs = unitsByDate.get(detailDate) ?? [];
      let dayPunches: PunchRow[] | null = null;
      if (detailDate < loadFrom || detailDate > loadTo) {
        dayPunches = (await q(
          `SELECT p.matched_unit_id AS matchedUnitId, p.direction,
                  DATE_FORMAT(p.punch_at, '%Y-%m-%d %H:%i') AS punchAt
             FROM attendance_punches p
            WHERE p.person_type = 'Student' AND p.person_code = ? AND p.punch_date = ?
            ORDER BY p.punch_at`,
          [child.admissionNo, detailDate],
        )) as unknown as PunchRow[];
      }
      const punches = dayPunches ?? punchRows;
      const periods = dayPairs.map((p) => {
        const unitPunches = punches.filter((x) => x.matchedUnitId === p.unit.id);
        const punchIn = (unitPunches.find((x) => x.direction === "In") ?? punches.find((x) => x.direction === "In"))?.punchAt ?? "";
        const punchOut = (unitPunches.find((x) => x.direction === "Out") ?? punches.find((x) => x.direction === "Out"))?.punchAt ?? "";
        const leave = leaveRows.find((l) => l.fromDate <= detailDate && detailDate <= l.toDate);
        return {
          unitNo: p.unit.unitNo,
          unitLabel: p.unit.unitLabel,
          startTime: p.unit.startTime,
          endTime: p.unit.endTime,
          status: p.record?.status ?? "Unmarked",
          source: p.record?.source ?? "",
          lateMinutes: p.record?.lateMinutes ?? 0,
          workedMinutes: p.record?.workedMinutes ?? 0,
          remark: p.record?.remark ?? "",
          finalizedBy: p.record?.finalizedBy || p.record?.markedBy || "",
          finalizedAt: p.record?.isFinalized ? "finalized" : "not finalized",
          punchIn,
          punchOut,
          leaveType: leave?.leaveType ?? "",
          leaveReference: leave?.reference ?? "",
        };
      });
      dayDetail = {
        date: detailDate,
        weekday: weekdayOf(detailDate),
        className: child.className,
        sectionName: child.sectionName,
        workingDay: dayPairs.some((p) => p.unit.isWorkingDay),
        dayStatus: dayPairs.length ? dayStatusOf(dayPairs.map((p) => p.record?.status ?? "Unmarked")) : holidayOf(detailDate) ? "Holiday" : "",
        holiday: holidayOf(detailDate)?.title ?? "",
        periods,
      };
    }

    /* ---- requests made through this portal ---- */
    const corrections = (await q(
      `SELECT id, request_date, unit_label, current_status, requested_status, reason, status,
              requested_by, created_at, decided_by, decision_note,
              DATE_FORMAT(request_date, '%Y-%m-%d') AS requestDate,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS requestedAt,
              DATE_FORMAT(decided_at, '%Y-%m-%d %H:%i') AS decidedAt
         FROM attendance_correction_requests WHERE admission_no = ? ORDER BY id DESC LIMIT 30`,
      [child.admissionNo],
    )) as Rows;
    const childLeaves = (await q(
      `SELECT id, leave_type, from_date, to_date, total_days, status, reference, approved_by,
              COALESCE(decision_note, '') AS decision_note,
              DATE_FORMAT(from_date, '%Y-%m-%d') AS fromDate, DATE_FORMAT(to_date, '%Y-%m-%d') AS toDate,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS requestedAt
         FROM attendance_leaves WHERE person_type = 'Student' AND person_id = ? ORDER BY id DESC LIMIT 30`,
      [child.studentId],
    )) as Rows;

    /* ---- administrator decision queue ---- */
    const pending = role === "admin"
      ? {
          corrections: ((await q(
            `SELECT id, admission_no, student_name, class_name, section_name, request_date, unit_label,
                    current_status, requested_status, reason, requested_by,
                    DATE_FORMAT(request_date, '%Y-%m-%d') AS requestDate
               FROM attendance_correction_requests WHERE status = 'Pending' ORDER BY id ASC LIMIT 30`,
          )) as Rows).map(mapCorrection),
          leaves: ((await q(
            `SELECT id, person_id, person_name, campus, leave_type, from_date, to_date, total_days, reference,
                    DATE_FORMAT(from_date, '%Y-%m-%d') AS fromDate, DATE_FORMAT(to_date, '%Y-%m-%d') AS toDate,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS requestedAt
               FROM attendance_leaves WHERE person_type = 'Student' AND status = 'Pending' ORDER BY id ASC LIMIT 30`,
          )) as Rows).map(mapLeaveRequest),
        }
      : null;

    return NextResponse.json({
      role,
      mode,
      children,
      activeChild: child,
      calendar,
      events: (holidays as Rows[number][]).map((h) => ({ title: String(h.title), startsOn: String(h.startsOn), endsOn: String(h.endsOn) })),
      stats,
      trends: buildTrends(rangePairs, range, policy),
      dayDetail,
      corrections: corrections.map(mapCorrection),
      leaves: childLeaves.map(mapLeaveRequest),
      pending,
      policy: policySummary(policy),
      policyStatements: treatmentStatements(policy),
      requests: requestGate(role, mode, true),
      month,
      range,
    });
  } catch (err) {
    console.error("attendance-analytics GET failed", err);
    return NextResponse.json({ error: "Attendance analytics could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);
    const actor = user.name || user.email || "office";

    /* ============ submit an attendance correction request ============ */
    if (kind === "request-correction") {
      const access = await resolveChildAccess(user, body);
      if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
      const child = access.child;

      const requestDate = isoDate(body.date);
      if (!requestDate) return bad("A valid date is required.");
      const requestedStatus = text(body.requestedStatus, 20);
      if (!RECORD_STATUSES.includes(requestedStatus as (typeof RECORD_STATUSES)[number]) || requestedStatus === "Unmarked") {
        return bad("Choose a valid requested status (Present, Absent, Late, Approved Leave, Half Day, Field Duty).");
      }
      const reason = text(body.reason, 500);
      if (!reason) return bad("A reason is required for a correction request.");
      const unitLabel = text(body.unitLabel, 60);
      const attachment = typeof body.attachment === "string" && body.attachment.startsWith("data:") && body.attachment.length <= 2_700_000 ? body.attachment : null;

      const existing = (await q(
        "SELECT id FROM attendance_correction_requests WHERE admission_no = ? AND request_date = ? AND unit_label = ? AND status = 'Pending'",
        [child.admissionNo, requestDate, unitLabel],
      )) as Rows;
      if (existing.length) return bad("A correction request for this date is already pending.");

      /* current status read from the official records, never invented */
      const dayUnits = (await q(
        `SELECT ${UNITS_SELECT} FROM attendance_units u
          WHERE u.person_type = 'Student' AND u.person_code = ? AND u.unit_date = ?${unitLabel ? " AND u.unit_label = ?" : ""}`,
        unitLabel ? [child.admissionNo, requestDate, unitLabel] : [child.admissionNo, requestDate],
      )) as unknown as UnitRow[];
      const recordMap = await recordMapFor(dayUnits.map((u) => u.id));
      const statuses = dayUnits.map((u) => recordMap.get(u.id)?.status ?? "Unmarked");
      const currentStatus = unitLabel ? statuses[0] ?? "" : dayStatusOf(statuses);

      await q(
        `INSERT INTO attendance_correction_requests
           (admission_no, student_name, class_name, section_name, campus, request_date, unit_label,
            current_status, requested_status, reason, attachment, status, requested_by, requested_by_role)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
        [child.admissionNo, child.fullName, child.className, child.sectionName, child.campus, requestDate, unitLabel,
         currentStatus, requestedStatus, reason, attachment, actor, user.role],
      );
      return NextResponse.json({ message: `Correction request submitted for ${requestDate} — status Pending until an administrator approves it.` });
    }

    /* ============ submit a leave request ============ */
    if (kind === "request-leave") {
      const access = await resolveChildAccess(user, body);
      if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
      const child = access.child;

      const fromDate = isoDate(body.fromDate);
      const toDate = isoDate(body.toDate);
      if (!fromDate || !toDate) return bad("Valid from/to dates are required.");
      if (fromDate > toDate) return bad("The leave start date must not be after the end date.");
      const leaveType = text(body.leaveType, 60) || "Medical";
      const reason = text(body.reason, 500);
      if (!reason) return bad("A reason is required for a leave request.");

      const overlap = (await q(
        `SELECT id FROM attendance_leaves
          WHERE person_type = 'Student' AND person_id = ? AND status IN ('Pending','Approved')
            AND from_date <= ? AND to_date >= ?`,
        [child.studentId, toDate, fromDate],
      )) as Rows;
      if (overlap.length) return bad("An overlapping leave request already exists for this student.");

      const totalDays = eachDay(fromDate, toDate).length;
      await q(
        `INSERT INTO attendance_leaves
           (person_type, person_id, person_name, campus, leave_type, from_date, to_date, total_days, status, reference)
         VALUES ('Student', ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)`,
        [child.studentId, child.fullName, child.campus, leaveType, fromDate, toDate, totalDays, reason],
      );
      return NextResponse.json({ message: `Leave request submitted (${fromDate} to ${toDate}, ${totalDays} day(s)) — status Pending until an administrator approves it.` });
    }

    /* ============ administrator: decide a correction request ============ */
    if (kind === "decide-correction") {
      if (user.role !== "admin") return NextResponse.json({ error: "Only an administrator can decide correction requests." }, { status: 403 });
      const id = Number(body.requestId) || 0;
      const decision = text(body.decision, 12);
      if (!["Approved", "Rejected"].includes(decision)) return bad("Decision must be Approved or Rejected.");
      const note = text(body.note, 255);
      const rows = (await q("SELECT * FROM attendance_correction_requests WHERE id = ?", [id])) as Rows;
      const req = rows[0];
      if (!req) return bad("That request no longer exists.");
      if (String(req.status) !== "Pending") return bad("That request has already been decided.");

      await q(
        "UPDATE attendance_correction_requests SET status = ?, decided_by = ?, decided_at = NOW(), decision_note = ? WHERE id = ?",
        [decision, actor, note, id],
      );

      if (decision === "Approved") {
        /* Apply through the EXISTING official records with source='Correction'
           — the schema's own correction channel; never a second register. */
        const units = (await q(
          `SELECT ${UNITS_SELECT} FROM attendance_units u
            WHERE u.person_type = 'Student' AND u.person_code = ? AND u.unit_date = ?${req.unit_label ? " AND u.unit_label = ?" : ""}`,
          req.unit_label ? [String(req.admission_no), req.request_date, String(req.unit_label)] : [String(req.admission_no), req.request_date],
        )) as unknown as UnitRow[];
        if (!units.length) return bad("No scheduled units exist on that date — nothing to correct.");
        for (const unit of units) {
          const existing = (await q("SELECT id FROM attendance_records WHERE unit_id = ?", [unit.id])) as Rows;
          if (existing.length) {
            await q(
              `UPDATE attendance_records SET status = ?, source = 'Correction', source_detail = ?, remark = ?,
                      marked_by = ?, updated_at = NOW() WHERE unit_id = ?`,
              [String(req.requested_status), `correction request #${id} approved by ${actor}`, note, actor, unit.id],
            );
          } else {
            await q(
              `INSERT INTO attendance_records
                 (unit_id, person_type, person_id, person_name, person_code, campus, class_name, section_name, department_name,
                  unit_date, unit_no, unit_label, status, source, source_detail, remark, marked_by, is_finalized)
               SELECT u.id, u.person_type, u.person_id, u.person_name, u.person_code, u.campus, u.class_name, u.section_name, u.department_name,
                      u.unit_date, u.unit_no, u.unit_label, ?, 'Correction', ?, ?, ?, 0
                 FROM attendance_units u WHERE u.id = ?`,
              [String(req.requested_status), `correction request #${id} approved by ${actor}`, note, actor, unit.id],
            );
          }
        }
        const reqDateStr = req.request_date instanceof Date
          ? `${req.request_date.getFullYear()}-${pad(req.request_date.getMonth() + 1)}-${pad(req.request_date.getDate())}`
          : String(req.request_date).slice(0, 10);
        return NextResponse.json({
          message: `Correction approved — official record for ${reqDateStr} updated (source: Correction, recorded).`,
        });
      }
      return NextResponse.json({ message: `Correction request rejected${note ? ` — ${note}` : ""}. Official records untouched.` });
    }

    /* ============ administrator: decide a leave request ============ */
    if (kind === "decide-leave") {
      if (user.role !== "admin") return NextResponse.json({ error: "Only an administrator can decide leave requests." }, { status: 403 });
      const id = Number(body.leaveId) || 0;
      const decision = text(body.decision, 12);
      if (!["Approved", "Rejected"].includes(decision)) return bad("Decision must be Approved or Rejected.");
      const note = text(body.note, 255);
      const rows = (await q("SELECT id, status FROM attendance_leaves WHERE id = ? AND person_type = 'Student'", [id])) as Rows;
      if (!rows[0]) return bad("That leave request no longer exists.");
      if (String(rows[0].status) !== "Pending") return bad("That leave request has already been decided.");
      await q(
        "UPDATE attendance_leaves SET status = ?, approved_by = ?, decision_note = ? WHERE id = ?",
        [decision, actor, note, id],
      );
      return NextResponse.json({
        message:
          decision === "Approved"
            ? `Leave approved by ${actor} — approved leave now flows into the existing attendance workflow (percentage treatment per policy).`
            : `Leave request rejected${note ? ` — ${note}` : ""}.`,
      });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("attendance-analytics POST failed", err);
    return NextResponse.json({ error: "The request could not be processed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/* ------------------------------------------------------------------ *
 * Access resolution
 * ------------------------------------------------------------------ */

type ChildOption = {
  studentId: number;
  admissionNo: string;
  fullName: string;
  className: string;
  sectionName: string;
  campus: string;
};

async function permittedChildren(parentId: number): Promise<ChildOption[]> {
  const rows = (await q(
    `SELECT s.id, s.admission_no, s.full_name, s.grade, s.section, COALESCE(s.campus, '') AS campus,
            p.can_view_attendance
       FROM parent_student_links l
       JOIN students s ON s.admission_no = l.admission_no
       LEFT JOIN parent_child_permissions p ON p.parent_id = l.parent_id AND p.admission_no = l.admission_no
      WHERE l.parent_id = ?
      ORDER BY s.full_name`,
    [parentId],
  )) as Rows;
  return (rows as Rows[number][])
    .filter((r) => r.can_view_attendance === null || Number(r.can_view_attendance) === 1)
    .map((r) => ({
      studentId: Number(r.id),
      admissionNo: String(r.admission_no),
      fullName: String(r.full_name),
      className: String(r.grade),
      sectionName: String(r.section || ""),
      campus: String(r.campus || ""),
    }));
}

async function adminStudentOptions(): Promise<ChildOption[]> {
  const rows = (await q(
    `SELECT id, admission_no, full_name, grade, section, COALESCE(campus, '') AS campus
       FROM students WHERE status = 'Active' ORDER BY full_name LIMIT 300`,
  )) as Rows;
  return (rows as Rows[number][]).map((r) => ({
    studentId: Number(r.id),
    admissionNo: String(r.admission_no),
    fullName: String(r.full_name),
    className: String(r.grade),
    sectionName: String(r.section || ""),
    campus: String(r.campus || ""),
  }));
}

/** Child access for submissions: parents only for their permitted children. */
async function resolveChildAccess(
  user: { id: number; role: string },
  body: Record<string, unknown>,
): Promise<{ child: ChildOption; status?: undefined; error?: undefined } | { child?: undefined; status: number; error: string }> {
  const admissionNo = text(body.admissionNo, 32);
  if (!admissionNo) return { status: 400, error: "Select the student." };
  if (user.role === "parent") {
    const children = await permittedChildren(user.id);
    const child = children.find((c) => c.admissionNo === admissionNo);
    if (!child) return { status: 403, error: "That student is not linked to your account." };
    return { child };
  }
  if (user.role === "admin") {
    const rows = (await q(
      "SELECT id, admission_no, full_name, grade, section, COALESCE(campus, '') AS campus FROM students WHERE admission_no = ?",
      [admissionNo],
    )) as Rows;
    const r = (rows as Rows[number][])[0];
    if (!r) return { status: 404, error: "That student no longer exists." };
    return {
      child: {
        studentId: Number(r.id), admissionNo: String(r.admission_no), fullName: String(r.full_name),
        className: String(r.grade), sectionName: String(r.section || ""), campus: String(r.campus || ""),
      },
    };
  }
  return { status: 403, error: "Correction and leave requests are submitted by guardians or administrators." };
}

type Assignment = { className: string; sectionName: string; subjectName: string; campus: string };

async function teacherAssignments(email: string): Promise<Assignment[]> {
  if (!email) return [];
  const staff = (await q("SELECT id, campus FROM staff WHERE email = ? LIMIT 1", [email])) as Rows;
  const staffId = Number((staff as Rows[number][])[0]?.id) || 0;
  if (!staffId) return [];
  const rows = (await q(
    `SELECT class_name, section_name, subject_name FROM staff_teaching_assignments
      WHERE staff_id = ? AND active = 1 ORDER BY class_name, section_name`,
    [staffId],
  )) as Rows;
  return (rows as Rows[number][]).map((r) => ({
    className: String(r.class_name || ""),
    sectionName: String(r.section_name || ""),
    subjectName: String(r.subject_name || ""),
    campus: String((staff as Rows[number][])[0].campus || ""),
  }));
}

/** Administrators may analyse any class that actually has scheduled units. */
async function adminClassOptions(): Promise<Assignment[]> {
  const rows = (await q(
    `SELECT DISTINCT class_name, section_name FROM attendance_units
      WHERE person_type = 'Student' AND COALESCE(class_name, '') <> ''
      ORDER BY class_name, section_name LIMIT 200`,
  )) as Rows;
  return (rows as Rows[number][]).map((r) => ({
    className: String(r.class_name || ""),
    sectionName: String(r.section_name || ""),
    subjectName: "",
    campus: "",
  }));
}

/* ------------------------------------------------------------------ *
 * Loading + shaping
 * ------------------------------------------------------------------ */

async function recordMapFor(unitIds: number[]): Promise<Map<number, RecordRow>> {
  const map = new Map<number, RecordRow>();
  for (const group of chunk(unitIds)) {
    if (!group.length) continue;
    const rows = (await q(
      `SELECT ${RECORDS_SELECT} FROM attendance_records r WHERE r.unit_id IN (${placeholders(group.length)})`,
      group,
    )) as unknown as RecordRow[];
    for (const row of rows) map.set(row.unitId, row);
  }
  return map;
}

type TrendPoint = { label: string; date: string; percentage: number | null; present: number; absent: number; late: number; leave: number };

function emptyTrends() {
  return { daily: [] as TrendPoint[], weekly: [] as TrendPoint[], monthly: [] as TrendPoint[] };
}

/** Daily / weekly / monthly trends, all from the same pairs (one truth). */
function buildTrends(pairs: Pair[], range: { from: string; to: string }, policy: Policy) {
  const byDay = new Map<string, Pair[]>();
  for (const pair of pairs) {
    if (pair.unit.unitDate < range.from || pair.unit.unitDate > range.to || !pair.unit.isWorkingDay) continue;
    const list = byDay.get(pair.unit.unitDate) ?? [];
    list.push(pair);
    byDay.set(pair.unit.unitDate, list);
  }

  const dayStats = new Map<string, { counted: number; eligible: number; present: number; absent: number; late: number; leave: number }>();
  for (const [date, dayPairs] of byDay) {
    let counted = 0;
    let eligible = 0;
    let present = 0;
    let absent = 0;
    let late = 0;
    let leave = 0;
    for (const { record } of dayPairs) {
      const status = record?.status ?? "Unmarked";
      const credit = creditFor(status, policy);
      if (credit.inDenominator) eligible += 1;
      counted += credit.counted;
      if (status === "Present") present += 1;
      else if (status === "Absent") absent += 1;
      else if (status === "Late") late += 1;
      else if (status === "Approved Leave") leave += 1;
    }
    dayStats.set(date, { counted, eligible, present, absent, late, leave });
  }

  const daily: TrendPoint[] = [...dayStats.entries()].map(([date, s]) => ({
    label: date.slice(5),
    date,
    percentage: percentage(s.counted, s.eligible),
    present: s.present,
    absent: s.absent,
    late: s.late,
    leave: s.leave,
  }));

  const weekly = new Map<string, TrendPoint & { counted: number; eligible: number }>();
  const monthly = new Map<string, TrendPoint & { counted: number; eligible: number }>();
  for (const point of daily) {
    const weekKey = weekStartOf(point.date);
    const monthKey = point.date.slice(0, 7);
    for (const [key, map] of [[weekKey, weekly] as const, [monthKey, monthly] as const]) {
      const bucket = map.get(key) ?? {
        label: key === weekKey ? `Wk ${key.slice(5)}` : `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`,
        date: key,
        percentage: null,
        present: 0, absent: 0, late: 0, leave: 0,
        counted: 0, eligible: 0,
      };
      bucket.present += point.present;
      bucket.absent += point.absent;
      bucket.late += point.late;
      bucket.leave += point.leave;
      const s = dayStats.get(point.date)!;
      bucket.counted += s.counted;
      bucket.eligible += s.eligible;
      map.set(key, bucket);
    }
  }
  const finalize = (bucket: TrendPoint & { counted: number; eligible: number }): TrendPoint => ({
    label: bucket.label, date: bucket.date, percentage: percentage(bucket.counted, bucket.eligible),
    present: bucket.present, absent: bucket.absent, late: bucket.late, leave: bucket.leave,
  });

  return {
    daily,
    weekly: [...weekly.values()].map(finalize),
    monthly: [...monthly.values()].map(finalize),
  };
}

function policySummary(policy: Policy) {
  return {
    name: policy.name,
    leaveTreatment: policy.leaveTreatment,
    halfDayTreatment: policy.halfDayTreatment,
    unmarkedTreatment: policy.unmarkedTreatment,
    fieldDutyTreatment: policy.fieldDutyTreatment,
    lateGraceMinutes: policy.lateGraceMinutes,
  };
}

function mapCorrection(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    admissionNo: String(r.admission_no ?? ""),
    studentName: String(r.student_name ?? ""),
    className: String(r.class_name ?? ""),
    sectionName: String(r.section_name ?? ""),
    requestDate: String(r.requestDate ?? ""),
    unitLabel: String(r.unit_label ?? ""),
    currentStatus: String(r.current_status ?? ""),
    requestedStatus: String(r.requested_status ?? ""),
    reason: String(r.reason ?? ""),
    status: String(r.status ?? ""),
    requestedBy: String(r.requested_by ?? ""),
    requestedAt: String(r.requestedAt ?? ""),
    decidedBy: String(r.decided_by ?? ""),
    decidedAt: String(r.decidedAt ?? ""),
    decisionNote: String(r.decision_note ?? ""),
  };
}

function mapLeaveRequest(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    personName: String(r.person_name ?? ""),
    leaveType: String(r.leave_type ?? ""),
    fromDate: String(r.fromDate ?? ""),
    toDate: String(r.toDate ?? ""),
    totalDays: Number(r.total_days) || 0,
    status: String(r.status ?? ""),
    reason: String(r.reference ?? ""),
    approvedBy: String(r.approved_by ?? ""),
    decisionNote: String(r.decision_note ?? ""),
    requestedAt: String(r.requestedAt ?? ""),
  };
}
