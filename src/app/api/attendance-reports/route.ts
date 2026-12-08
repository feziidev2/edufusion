import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { loadPolicies, policyFor } from "@/lib/attendance-policy";
import {
  RECORD_SOURCES,
  RECORD_STATUSES,
  REPORT_TYPES,
  creditFor,
  formatHours,
  isoDate,
  monthKey,
  monthLabel,
  percentage,
  text,
  treatmentStatements,
  type Policy,
  type ReportKey,
} from "@/lib/attendance-reports";

/**
 * Attendance Reports (PRD module 13, reporting half).
 *
 * ONE endpoint, eight reports, and the separation the instruction asks for:
 *
 *   Raw punches and finalized attendance are read from DIFFERENT tables and
 *   are never mixed. A punch is evidence that a device reported something; a
 *   finalized record is the settled attendance. The percentage is calculated
 *   from finalized records against scheduled units - never from punches.
 *
 * The percentage is
 *
 *     counted attended units / scheduled eligible units
 *
 * where "counted" and "eligible" both come out of the policy in force, and
 * that policy is returned with the data so the report can state how the
 * number was produced.
 *
 * Scopes read a second time by key rather than through GROUP_CONCAT: a
 * separator inside a real class name would otherwise split one value into
 * two, and a grouped SELECT would fight ONLY_FULL_GROUP_BY.
 */

type Unit = {
  id: number;
  personType: string;
  personId: number;
  personName: string;
  personCode: string;
  campus: string;
  className: string;
  sectionName: string;
  departmentName: string;
  unitDate: string;
  unitNo: number;
  unitLabel: string;
  startTime: string;
  endTime: string;
  plannedMinutes: number;
  isWorkingDay: number;
  isDemo: number;
};

type RecordRow = {
  id: number;
  unitId: number;
  personType: string;
  personId: number;
  personName: string;
  personCode: string;
  campus: string;
  className: string;
  sectionName: string;
  departmentName: string;
  unitDate: string;
  unitNo: number;
  unitLabel: string;
  status: string;
  source: string;
  sourceDetail: string;
  lateMinutes: number;
  workedMinutes: number;
  remark: string;
  isFinalized: number;
  finalizedAt: string;
  finalizedBy: string;
};

type PunchRow = {
  id: number;
  personType: string;
  personId: number;
  personName: string;
  personCode: string;
  campus: string;
  className: string;
  sectionName: string;
  departmentName: string;
  punchAt: string;
  punchDate: string;
  direction: string;
  source: string;
  deviceCode: string;
  accountCode: string;
  quality: string;
  matchedUnitId: number | null;
  rawPayload: string;
};

type LeaveRow = {
  id: number;
  personType: string;
  personId: number;
  personName: string;
  campus: string;
  leaveType: string;
  fromDate: string;
  toDate: string;
  totalDays: number;
  status: string;
  reference: string;
  approvedBy: string;
};

type ConflictRow = {
  id: number;
  unitId: number;
  recordId: number | null;
  personId: number;
  personName: string;
  campus: string;
  className: string;
  unitDate: string;
  unitLabel: string;
  finalSource: string;
  finalStatus: string;
  conflictSource: string;
  conflictStatus: string;
  detail: string;
  resolution: string;
  resolvedBy: string;
  resolvedAt: string;
  resolutionNote: string;
};

const DEFAULT_WINDOW_DAYS = 30;

/** `IN (?,?,?)` with the right number of placeholders. */
function placeholders(count: number): string {
  return new Array(count).fill("?").join(",");
}

/** Chunks a long id list so the IN clause never grows past MySQL's limit. */
function chunk<T>(items: T[], size = 400): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

function todayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function daysAgoIso(days: number): string {
  const now = new Date();
  now.setDate(now.getDate() - days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/* ------------------------------------------------------------------ *
 * Policies - now shared via @/lib/attendance-policy
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * Loading the data behind the filters
 * ------------------------------------------------------------------ */

type Scope = {
  from: string;
  to: string;
  campus: string;
  personType: string;
  className: string;
  department: string;
  person: string;
  status: string;
  source: string;
  report: ReportKey;
  date: string;
};

function readScope(request: Request): Scope {
  const query = rawQuery(request);
  const to = isoDate(pickQuery(query, "to")) || todayIso();
  const from = isoDate(pickQuery(query, "from")) || daysAgoIso(DEFAULT_WINDOW_DAYS);
  const reportRaw = pickQuery(query, "report") as ReportKey;
  const report = REPORT_TYPES.some((r) => r.key === reportRaw) ? reportRaw : "register";
  const date = isoDate(pickQuery(query, "date")) || from;
  return {
    from: from <= to ? from : to,
    to,
    campus: pickQuery(query, "campus"),
    personType: pickQuery(query, "personType"),
    className: pickQuery(query, "className"),
    department: pickQuery(query, "department"),
    person: pickQuery(query, "person"),
    status: pickQuery(query, "status"),
    source: pickQuery(query, "source"),
    report,
    date,
  };
}

/** WHERE for the scheduled units, shared by every report. */
function unitWhere(scope: Scope, campusFilter: { sql: string; values: string[] }) {
  const where = ["u.unit_date BETWEEN ? AND ?", "u.is_working_day = 1"];
  const values: (string | number)[] = [scope.from, scope.to];

  if (campusFilter.sql) {
    where.push(campusFilter.sql);
    values.push(...campusFilter.values);
  }
  if (scope.personType === "Student" || scope.personType === "Staff") {
    where.push("u.person_type = ?");
    values.push(scope.personType);
  }
  if (scope.className) {
    where.push("u.class_name = ?");
    values.push(scope.className);
  }
  if (scope.department) {
    where.push("u.department_name = ?");
    values.push(scope.department);
  }
  if (scope.person) {
    where.push("(u.person_name LIKE ? OR u.person_code LIKE ?)");
    const like = `%${scope.person}%`;
    values.push(like, like);
  }
  return { sql: where.join(" AND "), values };
}

const UNIT_SELECT = `
  u.id, u.person_type AS personType, u.person_id AS personId, u.person_name AS personName,
  COALESCE(u.person_code, '') AS personCode, COALESCE(u.campus, '') AS campus,
  COALESCE(u.class_name, '') AS className, COALESCE(u.section_name, '') AS sectionName,
  COALESCE(u.department_name, '') AS departmentName,
  DATE_FORMAT(u.unit_date, '%Y-%m-%d') AS unitDate, u.unit_no AS unitNo, u.unit_label AS unitLabel,
  TIME_FORMAT(u.start_time, '%H:%i') AS startTime, TIME_FORMAT(u.end_time, '%H:%i') AS endTime,
  u.planned_minutes AS plannedMinutes, u.is_working_day AS isWorkingDay, u.is_demo AS isDemo`;

const RECORD_SELECT = `
  r.id, r.unit_id AS unitId, r.person_type AS personType, r.person_id AS personId, r.person_name AS personName,
  COALESCE(r.person_code, '') AS personCode, COALESCE(r.campus, '') AS campus,
  COALESCE(r.class_name, '') AS className, COALESCE(r.section_name, '') AS sectionName,
  COALESCE(r.department_name, '') AS departmentName,
  DATE_FORMAT(r.unit_date, '%Y-%m-%d') AS unitDate, r.unit_no AS unitNo, r.unit_label AS unitLabel,
  r.status, r.source, COALESCE(r.source_detail, '') AS sourceDetail,
  r.late_minutes AS lateMinutes, r.worked_minutes AS workedMinutes, COALESCE(r.remark, '') AS remark,
  r.is_finalized AS isFinalized,
  COALESCE(DATE_FORMAT(r.finalized_at, '%Y-%m-%d %H:%i'), '') AS finalizedAt,
  COALESCE(r.finalized_by, '') AS finalizedBy`;

const PUNCH_SELECT = `
  p.id, p.person_type AS personType, p.person_id AS personId, p.person_name AS personName,
  COALESCE(p.person_code, '') AS personCode, COALESCE(p.campus, '') AS campus,
  COALESCE(p.class_name, '') AS className, COALESCE(p.section_name, '') AS sectionName,
  COALESCE(p.department_name, '') AS departmentName,
  DATE_FORMAT(p.punch_at, '%Y-%m-%d %H:%i') AS punchAt,
  DATE_FORMAT(p.punch_date, '%Y-%m-%d') AS punchDate, p.direction, p.source,
  COALESCE(p.device_code, '') AS deviceCode, COALESCE(p.account_code, '') AS accountCode,
  p.quality, p.matched_unit_id AS matchedUnitId, COALESCE(p.raw_payload, '') AS rawPayload`;

async function loadUnits(scope: Scope, campusFilter: { sql: string; values: string[] }): Promise<Unit[]> {
  const where = unitWhere(scope, campusFilter);
  const [rows] = await db.query(
    `SELECT ${UNIT_SELECT} FROM attendance_units u WHERE ${where.sql} ORDER BY u.unit_date, u.person_name, u.unit_no`,
    where.values,
  );
  return rows as unknown as Unit[];
}

async function loadRecords(unitIds: number[]): Promise<RecordRow[]> {
  if (!unitIds.length) return [];
  const out: RecordRow[] = [];
  for (const group of chunk(unitIds)) {
    const [rows] = await db.query(
      `SELECT ${RECORD_SELECT} FROM attendance_records r WHERE r.unit_id IN (${placeholders(group.length)}) ORDER BY r.unit_date, r.person_name`,
      group,
    );
    out.push(...(rows as unknown as RecordRow[]));
  }
  return out;
}

async function loadPunches(scope: Scope, campusFilter: { sql: string; values: string[] }): Promise<PunchRow[]> {
  const where = ["p.punch_date BETWEEN ? AND ?"];
  const values: (string | number)[] = [scope.from, scope.to];
  if (campusFilter.sql) {
    where.push(campusFilter.sql);
    values.push(...campusFilter.values);
  }
  if (scope.personType === "Student" || scope.personType === "Staff") {
    where.push("p.person_type = ?");
    values.push(scope.personType);
  }
  if (scope.className) {
    where.push("p.class_name = ?");
    values.push(scope.className);
  }
  if (scope.department) {
    where.push("p.department_name = ?");
    values.push(scope.department);
  }
  if (scope.person) {
    where.push("(p.person_name LIKE ? OR p.person_code LIKE ?)");
    const like = `%${scope.person}%`;
    values.push(like, like);
  }
  const [rows] = await db.query(
    `SELECT ${PUNCH_SELECT} FROM attendance_punches p WHERE ${where.join(" AND ")} ORDER BY p.punch_at`,
    values,
  );
  return rows as unknown as PunchRow[];
}

async function loadLeaves(scope: Scope, campusFilter: { sql: string; values: string[] }): Promise<LeaveRow[]> {
  const where = ["l.status = 'Approved'", "l.from_date <= ?", "l.to_date >= ?"];
  const values: (string | number)[] = [scope.to, scope.from];
  if (campusFilter.sql) {
    where.push(campusFilter.sql);
    values.push(...campusFilter.values);
  }
  if (scope.personType === "Student" || scope.personType === "Staff") {
    where.push("l.person_type = ?");
    values.push(scope.personType);
  }
  if (scope.className) {
    where.push("(l.person_name IN (SELECT person_name FROM attendance_units WHERE class_name = ?))");
    values.push(scope.className);
  }
  if (scope.department) {
    where.push("(l.person_name IN (SELECT person_name FROM attendance_units WHERE department_name = ?))");
    values.push(scope.department);
  }
  const [rows] = await db.query(
    `SELECT l.id, l.person_type AS personType, l.person_id AS personId, l.person_name AS personName,
            COALESCE(l.campus, '') AS campus, l.leave_type AS leaveType,
            DATE_FORMAT(l.from_date, '%Y-%m-%d') AS fromDate, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS toDate,
            l.total_days AS totalDays, l.status, COALESCE(l.reference, '') AS reference,
            COALESCE(l.approved_by, '') AS approvedBy
       FROM attendance_leaves l WHERE ${where.join(" AND ")} ORDER BY l.from_date`,
    values,
  );
  return rows as unknown as LeaveRow[];
}

async function loadConflictStates(): Promise<Map<string, ConflictRow>> {
  const [rows] = await db.query(
    `SELECT id, unit_id AS unitId, record_id AS recordId, person_id AS personId, person_name AS personName,
            COALESCE(campus, '') AS campus, COALESCE(class_name, '') AS className,
            DATE_FORMAT(unit_date, '%Y-%m-%d') AS unitDate, COALESCE(unit_label, '') AS unitLabel,
            final_source AS finalSource, final_status AS finalStatus,
            conflict_source AS conflictSource, conflict_status AS conflictStatus,
            COALESCE(detail, '') AS detail, resolution,
            COALESCE(resolved_by, '') AS resolvedBy,
            COALESCE(DATE_FORMAT(resolved_at, '%Y-%m-%d %H:%i'), '') AS resolvedAt,
            COALESCE(resolution_note, '') AS resolutionNote
       FROM attendance_conflicts`,
  );
  const map = new Map<string, ConflictRow>();
  for (const row of rows as unknown as ConflictRow[]) {
    map.set(`${row.unitId}::${row.conflictSource}`, row);
  }
  return map;
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function scopeLabel(unit: { personType: string; className: string; sectionName: string; departmentName: string }): string {
  if (unit.personType === "Staff") return unit.departmentName || "No department";
  if (unit.className && unit.sectionName) return `${unit.className} - ${unit.sectionName}`;
  return unit.className || "No class";
}

function personKey(row: { personType: string; personId: number }): string {
  return `${row.personType}:${row.personId}`;
}

/** Minutes between two HH:MM strings. */
function minutesBetween(start: string, end: string): number {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return 0;
  return Math.max(0, eh * 60 + em - (sh * 60 + sm));
}

/**
 * Applies the status and source filters to the settled records.
 *
 * A unit with no record is Unmarked and has no source at all. So:
 *
 *   status = "Unmarked"  -> keep units with no record, plus records whose
 *                           status really is Unmarked.
 *   status = anything else-> keep only units whose settled status matches.
 *   source = something   -> keep only units whose settled record came from
 *                           that source. An unmarked unit has no source and
 *                           therefore cannot satisfy a source filter.
 */
function applyRecordFilter(
  units: Unit[],
  records: RecordRow[],
  scope: Scope,
): { units: Unit[]; records: RecordRow[] } {
  if (!scope.status && !scope.source) return { units, records };

  const byUnit = new Map<number, RecordRow>();
  for (const record of records) byUnit.set(Number(record.unitId), record);

  const keptRecords: RecordRow[] = [];
  const keptUnits: Unit[] = [];

  for (const unit of units) {
    const record = byUnit.get(Number(unit.id));
    const status = record?.status ?? "Unmarked";
    const source = record?.source ?? "";

    if (scope.status && status !== scope.status) continue;
    if (scope.source && source !== scope.source) continue;

    keptUnits.push(unit);
    if (record) keptRecords.push(record);
  }

  return { units: keptUnits, records: keptRecords };
}

/* ------------------------------------------------------------------ *
 * GET
 * ------------------------------------------------------------------ */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const scope = readScope(request);

    // Two ways a campus can narrow the view: the topbar switcher (a cookie)
    // and the filter bar (an explicit choice). When the user picks a campus
    // on the screen, that choice wins - otherwise the filter would look
    // broken whenever the switcher was set to a different campus.
    const campusFilter = scope.campus
      ? { sql: "u.campus = ?", values: [scope.campus] }
      : campusScope(request, "u.campus");
    const punchCampus = scope.campus
      ? { sql: "p.campus = ?", values: [scope.campus] }
      : campusScope(request, "p.campus");
    const leaveCampus = scope.campus
      ? { sql: "l.campus = ?", values: [scope.campus] }
      : campusScope(request, "l.campus");

    const policies = await loadPolicies();
    const allUnits = await loadUnits(scope, campusFilter);
    const unitIds = allUnits.map((unit) => Number(unit.id));
    const allRecords = await loadRecords(unitIds);
    const punches = await loadPunches(scope, punchCampus);
    const leaves = await loadLeaves(scope, leaveCampus);
    const conflictStates = await loadConflictStates();

    // The status and source filters apply to the SETTLED record, and a unit
    // that was never marked has no status of its own: it is Unmarked and it
    // has no source. Filtering here rather than in SQL keeps those two cases
    // honest - a "Absent" filter must not quietly include unmarked units.
    const filtered = applyRecordFilter(allUnits, allRecords, scope);
    const units = filtered.units;
    const records = filtered.records;

    const recordByUnit = new Map<number, RecordRow>();
    for (const record of records) recordByUnit.set(Number(record.unitId), record);
    const unitById = new Map<number, Unit>();
    for (const unit of units) unitById.set(Number(unit.id), unit);

    const punchesByUnit = new Map<number, PunchRow[]>();
    for (const punch of punches) {
      if (punch.matchedUnitId === null) continue;
      const list = punchesByUnit.get(Number(punch.matchedUnitId)) ?? [];
      list.push(punch);
      punchesByUnit.set(Number(punch.matchedUnitId), list);
    }

    const punchesByPersonDay = new Map<string, PunchRow[]>();
    for (const punch of punches) {
      const key = `${punch.personType}:${punch.personId}:${punch.punchDate}`;
      const list = punchesByPersonDay.get(key) ?? [];
      list.push(punch);
      punchesByPersonDay.set(key, list);
    }

    // Approved leave, so a register row can say WHICH leave was applied
    // instead of only "Approved Leave".
    const leaveByPerson = new Map<string, LeaveRow[]>();
    for (const leave of leaves) {
      const key = `${leave.personType}:${leave.personId}`;
      const list = leaveByPerson.get(key) ?? [];
      list.push(leave);
      leaveByPerson.set(key, list);
    }
    const leaveOn = (personType: string, personId: number, date: string): LeaveRow | null => {
      const list = leaveByPerson.get(`${personType}:${personId}`) ?? [];
      return list.find((leave) => leave.fromDate <= date && leave.toDate >= date) ?? null;
    };

    // Policy per person, resolved from the person's own campus/class/department.
    const policyCache = new Map<string, Policy>();
    const policyForUnit = (unit: Unit): Policy => {
      const key = `${unit.personType}:${unit.campus}:${unit.className}:${unit.departmentName}`;
      const cached = policyCache.get(key);
      if (cached) return cached;
      const policy = policyFor(policies, unit.personType, {
        campus: unit.campus,
        className: unit.className,
        department: unit.departmentName,
      }, scope.from, scope.to);
      policyCache.set(key, policy);
      return policy;
    };

    const statusOf = (unit: Unit): string => recordByUnit.get(Number(unit.id))?.status ?? "Unmarked";

    /**
     * Every response carries the policies that were actually in force, one per
     * person type in the window. A report that mixes students and staff has
     * two sets of rules, and saying so is the point.
     */
    const respond = (data: Record<string, unknown>) => {
      const inForce = new Map<string, Policy>();
      for (const unit of units) {
        if (inForce.has(unit.personType)) continue;
        inForce.set(unit.personType, policyForUnit(unit));
      }
      data.policies = [...inForce.values()].map((policy) => policySummary(policy, scope));
      return NextResponse.json(data);
    };

    const summary = {
      from: scope.from,
      to: scope.to,
      scheduledUnits: units.length,
      people: new Set(units.map((unit) => personKey(unit))).size,
      records: records.length,
      punches: punches.length,
      demoRows: units.filter((unit) => Number(unit.isDemo) === 1).length,
    };

    const payload: Record<string, unknown> = {
      report: scope.report,
      filters: {
        from: scope.from,
        to: scope.to,
        date: scope.date,
        campus: scope.campus,
        personType: scope.personType,
        className: scope.className,
        department: scope.department,
        person: scope.person,
        status: scope.status,
        source: scope.source,
      },
      options: await loadOptions(),
      generatedAt: new Date().toISOString().slice(0, 16).replace("T", " "),
      actor: text(user.name, 120) || text(user.email, 120) || "unknown",
    };

    /* ---------------- daily register ---------------- */
    if (scope.report === "register") {
      const date = scope.date;
      const dayUnits = units.filter((unit) => unit.unitDate === date);
      const rows = dayUnits.map((unit) => {
        const record = recordByUnit.get(Number(unit.id));
        const policy = policyForUnit(unit);
        const unitPunches = punchesByUnit.get(Number(unit.id)) ?? [];
        const inPunch = unitPunches.find((punch) => punch.direction === "In");
        const outPunch = unitPunches.find((punch) => punch.direction === "Out");
        const leave = statusOf(unit) === "Approved Leave" ? leaveOn(unit.personType, Number(unit.personId), unit.unitDate) : null;
        return {
          unitId: Number(unit.id),
          date: unit.unitDate,
          person: unit.personName,
          code: unit.personCode,
          personType: unit.personType,
          scope: scopeLabel(unit),
          campus: unit.campus,
          unit: unit.unitLabel,
          scheduled: `${unit.startTime} - ${unit.endTime}`,
          status: record?.status ?? "Unmarked",
          source: record?.source ?? "-",
          sourceDetail: record?.sourceDetail ?? "",
          lateMinutes: Number(record?.lateMinutes ?? 0),
          workedMinutes: Number(record?.workedMinutes ?? 0),
          punchIn: inPunch ? inPunch.punchAt.slice(11) : "",
          punchOut: outPunch ? outPunch.punchAt.slice(11) : "",
          leaveType: leave?.leaveType ?? "",
          leaveReference: leave?.reference ?? "",
          remark: record?.remark ?? "",
          finalisedAt: record?.finalizedAt ?? "",
          finalisedBy: record?.finalizedBy ?? "",
          graceMinutes: policy.lateGraceMinutes,
        };
      });

      const counts: Record<string, number> = {};
      for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;

      payload.rows = rows;
      payload.summary = {
        ...summary,
        date,
        dayUnits: dayUnits.length,
        counts,
        present: counts.Present ?? 0,
        absent: counts.Absent ?? 0,
        late: counts.Late ?? 0,
        leave: counts["Approved Leave"] ?? 0,
        halfDay: counts["Half Day"] ?? 0,
        unmarked: counts.Unmarked ?? 0,
        fieldDuty: counts["Field Duty"] ?? 0,
      };
      payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
      return respond(payload);
    }

    /* ---------------- monthly percentage ---------------- */
    if (scope.report === "percentage") {
      type Bucket = { scheduled: number; eligible: number; counted: number; statuses: Record<string, number> };
      const people = new Map<string, {
        person: string;
        code: string;
        personType: string;
        scope: string;
        campus: string;
        scheduled: number;
        eligible: number;
        counted: number;
        statuses: Record<string, number>;
        months: Map<string, Bucket>;
      }>();

      for (const unit of units) {
        const key = personKey(unit);
        const entry = people.get(key) ?? {
          person: unit.personName,
          code: unit.personCode,
          personType: unit.personType,
          scope: scopeLabel(unit),
          campus: unit.campus,
          scheduled: 0,
          eligible: 0,
          counted: 0,
          statuses: {},
          months: new Map<string, Bucket>(),
        };
        const policy = policyForUnit(unit);
        const status = statusOf(unit);
        const credit = creditFor(status, policy);

        entry.scheduled += 1;
        entry.statuses[status] = (entry.statuses[status] ?? 0) + 1;
        if (credit.inDenominator) entry.eligible += 1;
        entry.counted += credit.counted;

        const month = monthKey(unit.unitDate);
        const bucket = entry.months.get(month) ?? { scheduled: 0, eligible: 0, counted: 0, statuses: {} };
        bucket.scheduled += 1;
        bucket.statuses[status] = (bucket.statuses[status] ?? 0) + 1;
        if (credit.inDenominator) bucket.eligible += 1;
        bucket.counted += credit.counted;
        entry.months.set(month, bucket);

        people.set(key, entry);
      }

      const rows = [...people.values()]
        .map((entry) => ({
          person: entry.person,
          code: entry.code,
          personType: entry.personType,
          scope: entry.scope,
          campus: entry.campus,
          scheduled: entry.scheduled,
          eligible: entry.eligible,
          counted: Math.round(entry.counted * 100) / 100,
          percentage: percentage(entry.counted, entry.eligible),
          statuses: entry.statuses,
          months: [...entry.months.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([month, bucket]) => ({
              month,
              label: monthLabel(month),
              scheduled: bucket.scheduled,
              eligible: bucket.eligible,
              counted: Math.round(bucket.counted * 100) / 100,
              percentage: percentage(bucket.counted, bucket.eligible),
            })),
        }))
        .sort((a, b) => (a.percentage ?? 101) - (b.percentage ?? 101));

      const totalEligible = rows.reduce((sum, row) => sum + row.eligible, 0);
      const totalCounted = rows.reduce((sum, row) => sum + row.counted, 0);

      payload.rows = rows;
      payload.summary = {
        ...summary,
        eligibleUnits: totalEligible,
        countedUnits: Math.round(totalCounted * 100) / 100,
        overall: percentage(totalCounted, totalEligible),
        belowThreshold: rows.filter((row) => row.percentage !== null && row.percentage < 75).length,
        perfect: rows.filter((row) => row.percentage === 100).length,
      };
      payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
      return respond(payload);
    }

    /* ---------------- late arrivals ---------------- */
    if (scope.report === "late") {
      const rows: Record<string, unknown>[] = [];
      for (const unit of units) {
        const record = recordByUnit.get(Number(unit.id));
        const policy = policyForUnit(unit);
        const unitPunches = punchesByUnit.get(Number(unit.id)) ?? [];
        const inPunch = unitPunches.find((punch) => punch.direction === "In" && punch.quality === "Accepted");
        const lateMinutes = Number(record?.lateMinutes ?? 0);
        if (!record) continue;
        const isLate = record.status === "Late" || lateMinutes > 0;
        if (!isLate) continue;
        rows.push({
          date: unit.unitDate,
          person: unit.personName,
          code: unit.personCode,
          personType: unit.personType,
          scope: scopeLabel(unit),
          unit: unit.unitLabel,
          scheduledStart: unit.startTime,
          punchIn: inPunch ? inPunch.punchAt.slice(11) : "",
          lateMinutes: lateMinutes || Math.max(0, minutesBetween(unit.startTime, inPunch ? inPunch.punchAt.slice(11) : unit.startTime) - policy.lateGraceMinutes),
          graceMinutes: policy.lateGraceMinutes,
          status: record.status,
          source: record.source,
          sourceDetail: record.sourceDetail,
          remark: record.remark,
        });
      }
      payload.rows = rows;
      payload.summary = {
        ...summary,
        lateArrivals: rows.length,
        totalLateMinutes: rows.reduce((sum, row) => sum + Number(row.lateMinutes ?? 0), 0),
        averageLateMinutes: rows.length
          ? Math.round((rows.reduce((sum, row) => sum + Number(row.lateMinutes ?? 0), 0) / rows.length) * 10) / 10
          : 0,
        people: new Set(rows.map((row) => `${row.personType}:${row.code}`)).size,
      };
      payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
      return respond(payload);
    }

    /* ---------------- missing punches ---------------- */
    if (scope.report === "missing") {
      const rows: Record<string, unknown>[] = [];
      for (const [key, list] of punchesByPersonDay.entries()) {
        const accepted = list.filter((punch) => punch.quality === "Accepted");
        if (!accepted.length) continue;
        const inCount = accepted.filter((punch) => punch.direction === "In").length;
        const outCount = accepted.filter((punch) => punch.direction === "Out").length;
        const missing: string[] = [];
        // A student has four units in a day, so a missing checkout is one
        // missing OUT among several, not the absence of every out punch.
        if (outCount < inCount) missing.push("Checkout");
        if (inCount < outCount) missing.push("Check-in");
        if (!missing.length) continue;
        const first = accepted[0];
        const last = accepted[accepted.length - 1];
        const [, personId, date] = key.split(":");
        rows.push({
          date,
          person: first.personName,
          code: first.personCode,
          personType: first.personType,
          scope: scopeLabel(first),
          missing: missing.join(" + "),
          firstPunch: first.punchAt.slice(11),
          lastPunch: last.punchAt.slice(11),
          punches: accepted.length,
          source: first.source,
          device: first.deviceCode,
          note: "Missing punch is not an absence. The unit stays unresolved until it is marked.",
        });
        void personId;
      }
      payload.rows = rows;
      payload.summary = {
        ...summary,
        missingPunches: rows.length,
        people: new Set(rows.map((row) => `${row.personType}:${row.code}`)).size,
        checkouts: rows.filter((row) => String(row.missing).includes("Checkout")).length,
        checkins: rows.filter((row) => String(row.missing).includes("Check-in")).length,
      };
      payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
      return respond(payload);
    }

    /* ---------------- staff hours ---------------- */
    if (scope.report === "staff-hours") {
      const staffUnits = units.filter((unit) => unit.personType === "Staff");
      const staffIds = new Set(staffUnits.map((unit) => Number(unit.personId)));
      const rows = [...staffIds].map((id) => {
        const unit = staffUnits.find((entry) => Number(entry.personId) === id)!;
        const policy = policyForUnit(unit);
        const ownUnits = staffUnits.filter((entry) => Number(entry.personId) === id);
        const ownPunches = punches.filter((punch) => punch.personType === "Staff" && Number(punch.personId) === id);
        const days = new Set(ownUnits.map((entry) => entry.unitDate));

        let workedMinutes = 0;
        let lateMinutes = 0;
        let overtimeMinutes = 0;
        let missingPunches = 0;
        let presentDays = 0;
        let leaveDays = 0;

        for (const day of days) {
          const dayPunches = ownPunches.filter((punch) => punch.punchDate === day && punch.quality === "Accepted");
          const inPunch = dayPunches.find((punch) => punch.direction === "In");
          const outPunch = [...dayPunches].reverse().find((punch) => punch.direction === "Out");
          const dayUnits = ownUnits.filter((entry) => entry.unitDate === day);
          const status = statusOf(dayUnits[0]);
          if (status === "Approved Leave") leaveDays += 1;
          if (!inPunch || !outPunch) {
            if (inPunch || outPunch) missingPunches += 1;
            continue;
          }
          const worked = Math.max(0, minutesBetween(inPunch.punchAt.slice(11), outPunch.punchAt.slice(11)) - policy.breakMinutes);
          workedMinutes += worked;
          presentDays += 1;
          if (worked > policy.fullDayMinutes) overtimeMinutes += worked - policy.fullDayMinutes;
          const scheduledStart = dayUnits[0]?.startTime ?? "08:00";
          const late = Math.max(0, minutesBetween(scheduledStart, inPunch.punchAt.slice(11)) - policy.lateGraceMinutes);
          lateMinutes += late;
        }

        const scheduledUnits = ownUnits.length;
        let eligible = 0;
        let counted = 0;
        for (const entry of ownUnits) {
          const policy2 = policyForUnit(entry);
          const credit = creditFor(statusOf(entry), policy2);
          if (credit.inDenominator) eligible += 1;
          counted += credit.counted;
        }

        return {
          person: unit.personName,
          code: unit.personCode,
          department: unit.departmentName || "No department",
          campus: unit.campus,
          scheduledDays: days.size,
          scheduledUnits,
          presentDays,
          leaveDays,
          missingPunches,
          workedMinutes,
          worked: formatHours(workedMinutes),
          lateMinutes,
          overtimeMinutes,
          overtime: formatHours(overtimeMinutes),
          averagePerDay: presentDays ? Math.round((workedMinutes / presentDays) * 10) / 10 : 0,
          eligibleUnits: eligible,
          countedUnits: Math.round(counted * 100) / 100,
          percentage: percentage(counted, eligible),
        };
      });

      payload.rows = rows;
      payload.summary = {
        ...summary,
        staff: rows.length,
        totalWorkedMinutes: rows.reduce((sum, row) => sum + row.workedMinutes, 0),
        totalOvertimeMinutes: rows.reduce((sum, row) => sum + row.overtimeMinutes, 0),
        totalLateMinutes: rows.reduce((sum, row) => sum + row.lateMinutes, 0),
        missingPunches: rows.reduce((sum, row) => sum + row.missingPunches, 0),
        overall: percentage(
          rows.reduce((sum, row) => sum + row.countedUnits, 0),
          rows.reduce((sum, row) => sum + row.eligibleUnits, 0),
        ),
      };
      payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
      return respond(payload);
    }

    /* ---------------- source conflicts ---------------- */
    if (scope.report === "conflicts") {
      const rows: Record<string, unknown>[] = [];
      for (const unit of units) {
        const record = recordByUnit.get(Number(unit.id));
        if (!record) continue;
        const unitPunches = (punchesByUnit.get(Number(unit.id)) ?? []).filter(
          (punch) => punch.quality === "Accepted",
        );
        if (!unitPunches.length) continue;
        const inPunch = unitPunches.find((punch) => punch.direction === "In");
        if (!inPunch) continue;
        const policy = policyForUnit(unit);
        const impliedLate = minutesBetween(unit.startTime, inPunch.punchAt.slice(11)) > policy.lateGraceMinutes;
        const implied = impliedLate ? "Late" : "Present";
        const finalStatus = record.status;

        // What counts as a SOURCE conflict:
        //
        //  - the finalized record says the person was absent while a device
        //    reported a punch: a straight contradiction, whatever the source;
        //  - or two DIFFERENT sources settle the unit differently in a way
        //    that changes the counted weight (a half day against a full
        //    attendance is worth a different amount).
        //
        // A record that simply says "present" against a device that says
        // "late" is NOT a conflict: both count as one attended unit, and
        // flagging it would bury the conflicts that matter.
        const claimsAbsence = finalStatus === "Absent" || finalStatus === "Unmarked";
        const differentSource = inPunch.source !== record.source;
        const weightFinal = creditFor(finalStatus, policy).counted;
        const weightImplied = creditFor(implied, policy).counted;
        if (!claimsAbsence && !(differentSource && weightFinal !== weightImplied)) continue;
        const state = conflictStates.get(`${unit.id}::${inPunch.source}`);
        rows.push({
          unitId: Number(unit.id),
          date: unit.unitDate,
          person: unit.personName,
          code: unit.personCode,
          personType: unit.personType,
          scope: scopeLabel(unit),
          unit: unit.unitLabel,
          finalSource: record.source,
          finalStatus,
          conflictSource: inPunch.source,
          conflictStatus: implied,
          punchAt: inPunch.punchAt.slice(11),
          detail: `${inPunch.source} recorded a punch at ${inPunch.punchAt.slice(11)}, but the finalized record says ${finalStatus}.`,
          resolution: state?.resolution ?? "Open",
          resolvedBy: state?.resolvedBy ?? "",
          resolvedAt: state?.resolvedAt ?? "",
          resolutionNote: state?.resolutionNote ?? "",
        });
      }
      payload.rows = rows;
      payload.summary = {
        ...summary,
        conflicts: rows.length,
        open: rows.filter((row) => row.resolution === "Open").length,
        resolved: rows.filter((row) => row.resolution === "Resolved").length,
        people: new Set(rows.map((row) => `${row.personType}:${row.code}`)).size,
      };
      payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
      return respond(payload);
    }

    /* ---------------- finalized attendance ---------------- */
    if (scope.report === "finalized") {
      const rows = records.map((record) => {
        const unit = unitById.get(Number(record.unitId));
        const policy = policyForUnit(unit ?? ({} as Unit));
        const credit = creditFor(record.status, policy);
        return {
          unitId: Number(record.unitId),
          date: record.unitDate,
          person: record.personName,
          code: record.personCode,
          personType: record.personType,
          scope: scopeLabel(record),
          campus: record.campus,
          unit: record.unitLabel,
          status: record.status,
          source: record.source,
          sourceDetail: record.sourceDetail,
          lateMinutes: record.lateMinutes,
          workedMinutes: record.workedMinutes,
          counted: credit.counted,
          inDenominator: credit.inDenominator,
          remark: record.remark,
          finalisedAt: record.finalizedAt,
          finalisedBy: record.finalizedBy,
        };
      });
      const byStatus: Record<string, number> = {};
      const bySource: Record<string, number> = {};
      for (const row of rows) {
        byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
        bySource[row.source] = (bySource[row.source] ?? 0) + 1;
      }
      payload.rows = rows;
      payload.summary = { ...summary, byStatus, bySource, finalised: rows.length };
      payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
      return respond(payload);
    }

    /* ---------------- raw punches ---------------- */
    const rows = punches.map((punch) => {
      const unit = punch.matchedUnitId ? unitById.get(Number(punch.matchedUnitId)) : undefined;
      return {
        id: Number(punch.id),
        punchAt: punch.punchAt,
        person: punch.personName,
        code: punch.personCode,
        personType: punch.personType,
        scope: scopeLabel(punch),
        campus: punch.campus,
        direction: punch.direction,
        source: punch.source,
        device: punch.deviceCode,
        account: punch.accountCode,
        quality: punch.quality,
        matchedUnit: unit ? unit.unitLabel : "Unmatched",
        unitId: punch.matchedUnitId,
        rawPayload: punch.rawPayload,
      };
    });
    const byQuality: Record<string, number> = {};
    const bySource: Record<string, number> = {};
    for (const row of rows) {
      byQuality[row.quality] = (byQuality[row.quality] ?? 0) + 1;
      bySource[row.source] = (bySource[row.source] ?? 0) + 1;
    }
    payload.rows = rows;
    payload.summary = { ...summary, byQuality, bySource, unmatched: rows.filter((row) => !row.unitId).length };
    payload.note = "Raw punches are evidence of a device event. They are not attendance and are never counted in a percentage.";
    payload.policy = policySummary(policyForUnit(units[0] ?? ({} as Unit)), scope);
    return respond(payload);
  } catch (error) {
    console.error("Attendance reports failed:", error);
    return NextResponse.json({ error: "Attendance reports could not be loaded." }, { status: 500 });
  }
}

/** The policy block printed on the report, with the treatment in words. */
function policySummary(policy: Policy, scope: Scope) {
  return {
    id: policy.id,
    name: policy.name,
    personType: policy.personType,
    scopeKind: policy.scopeKind,
    scopeValue: policy.scopeValue,
    lateGraceMinutes: policy.lateGraceMinutes,
    fullDayMinutes: policy.fullDayMinutes,
    halfDayThresholdMinutes: policy.halfDayThresholdMinutes,
    breakMinutes: policy.breakMinutes,
    leaveTreatment: policy.leaveTreatment,
    halfDayTreatment: policy.halfDayTreatment,
    unmarkedTreatment: policy.unmarkedTreatment,
    fieldDutyTreatment: policy.fieldDutyTreatment,
    statements: treatmentStatements(policy),
    window: `${scope.from} to ${scope.to}`,
  };
}

/** Filter options, read from the live school data. */
async function loadOptions() {
  const [campuses, classes, departments, people, statuses, sources] = await Promise.all([
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((row) => row.name)),
    db.query("SELECT name FROM classes WHERE status = 'Active' ORDER BY id").then(([r]) => (r as { name: string }[]).map((row) => row.name)),
    db.query("SELECT name FROM departments WHERE status = 'Active' ORDER BY name").then(([r]) => (r as { name: string }[]).map((row) => row.name)),
    db
      .query(
        `SELECT person_name AS name, person_code AS code, person_type AS personType
           FROM attendance_units GROUP BY person_type, person_id, person_name, person_code
           ORDER BY person_type, person_name`,
      )
      .then(([r]) => r as { name: string; code: string; personType: string }[]),
    Promise.resolve(RECORD_STATUSES),
    Promise.resolve(RECORD_SOURCES),
  ]);

  return { campuses, classes, departments, people, statuses, sources, reports: REPORT_TYPES };
}

/* ------------------------------------------------------------------ *
 * POST - resolve a source conflict, and log a report run.
 * ------------------------------------------------------------------ */

type Body = Record<string, unknown>;

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const action = text(body.action, 40);
    const actor = text(user.name, 120) || text(user.email, 120) || "unknown";

    if (action === "resolve-conflict") {
      const unitId = Number(body.unitId);
      const conflictSource = text(body.conflictSource, 20);
      const note = text(body.note, 255);
      if (!unitId || !conflictSource) {
        return NextResponse.json({ error: "The conflict could not be identified." }, { status: 400 });
      }
      if (!note) {
        return NextResponse.json({ error: "A note is required so the resolution can be explained later." }, { status: 400 });
      }

      const [unitRows] = await db.query(
        `SELECT u.id, u.person_id AS personId, u.person_name AS personName, COALESCE(u.campus, '') AS campus,
                COALESCE(u.class_name, '') AS className, DATE_FORMAT(u.unit_date, '%Y-%m-%d') AS unitDate,
                COALESCE(u.unit_label, '') AS unitLabel
           FROM attendance_units u WHERE u.id = ? LIMIT 1`,
        [unitId],
      );
      const unit = (unitRows as unknown as { id: number; personId: number; personName: string; campus: string; className: string; unitDate: string; unitLabel: string }[])[0];
      if (!unit) return NextResponse.json({ error: "The unit could not be found." }, { status: 404 });

      const [recordRows] = await db.query(
        `SELECT id, status, source FROM attendance_records WHERE unit_id = ? LIMIT 1`,
        [unitId],
      );
      const record = (recordRows as unknown as { id: number; status: string; source: string }[])[0];

      await db.query(
        `INSERT INTO attendance_conflicts
           (unit_id, record_id, person_id, person_name, campus, class_name, unit_date, unit_label,
            final_source, final_status, conflict_source, conflict_status, detail,
            resolution, resolved_by, resolved_at, resolution_note, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Resolved', ?, NOW(), ?, ?)
         ON DUPLICATE KEY UPDATE
           resolution = 'Resolved', resolved_by = VALUES(resolved_by), resolved_at = NOW(),
           resolution_note = VALUES(resolution_note), detail = VALUES(detail)`,
        [
          unitId,
          record?.id ?? null,
          unit.personId,
          unit.personName,
          unit.campus,
          unit.className,
          unit.unitDate,
          unit.unitLabel,
          record?.source ?? "Manual",
          record?.status ?? "Unmarked",
          conflictSource,
          text(body.conflictStatus, 20) || "Present",
          text(body.detail, 255),
          actor,
          note,
          Number(body.isDemo ?? 0) ? 1 : 0,
        ],
      );

      return NextResponse.json({ message: "Conflict resolved and recorded in the audit trail." });
    }

    if (action === "log-report") {
      const report = text(body.report, 40) || "unknown";
      const from = isoDate(body.from) || null;
      const to = isoDate(body.to) || null;
      const rowCount = Number(body.rowCount ?? 0) || 0;
      const filters = text(body.filters, 255);
      await db.query(
        `INSERT INTO attendance_report_log (report, from_date, to_date, filters, row_count, actor)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [report, from, to, filters, rowCount, actor],
      );
      return NextResponse.json({ message: "Report run logged." });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("Attendance reports action failed:", error);
    return NextResponse.json({ error: "The action could not be completed." }, { status: 500 });
  }
}

/** Demo rows are flagged in the source tables; the screen shows a badge for them. */
