import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { pickQuery, rawQuery } from "@/lib/query-params";
import {
  SHIFTS,
  WEEKDAYS,
  coverageFor,
  detectConflicts,
  isoDate,
  requiredPeriods,
  scopeLabel,
  text,
  type Conflict,
  type Coverage,
  type Entry,
  type Period,
} from "@/lib/timetable";

/**
 * Add Timetable (PRD module 15).
 *
 * The flow the PRD describes, in the order it describes it:
 *
 *   scope      campus / session / class / section / shift
 *   structure  weekdays, periods and breaks
 *   entries    subject, teacher, room, effective dates
 *   check      teacher, room and section overlaps
 *   lifecycle  Save Draft, then Publish
 *
 * Two rules carry the weight here:
 *
 *   - A DRAFT is always savable. Nothing about a work in progress stops
 *     the person doing the work.
 *   - A PUBLISH is refused while a teacher, a room or a section is booked
 *     twice, and refused when the version has no start date. A short
 *     subject is a WARNING: the school may know something the software
 *     does not, so the warning is recorded and published anyway.
 *
 * Everything is read with the same care as elsewhere in this codebase:
 * dates through DATE_FORMAT, and lists through a second keyed query
 * instead of GROUP_CONCAT.
 */

type VersionRow = {
  id: number;
  campus: string;
  sessionName: string;
  className: string;
  sectionName: string;
  shift: string;
  versionNo: number;
  status: "Draft" | "Published" | "Archived";
  effectiveFrom: string;
  effectiveTo: string;
  notes: string;
  createdBy: string;
  publishedAt: string;
  publishedBy: string;
};

type PeriodRow = {
  id: number;
  versionId: number;
  weekday: number;
  periodNo: number;
  periodLabel: string;
  kind: "Teaching" | "Break";
  startTime: string;
  endTime: string;
};

type EntryRow = {
  id: number;
  versionId: number;
  weekday: number;
  periodNo: number;
  subjectId: number | null;
  subjectName: string;
  teacherId: number | null;
  teacherName: string;
  room: string;
  effectiveFrom: string;
  effectiveTo: string;
  startTime: string;
  endTime: string;
  notes: string;
};

const VERSION_SELECT = `
  v.id, v.campus, v.session_name AS sessionName, v.class_name AS className,
  v.section_name AS sectionName, v.shift, v.version_no AS versionNo, v.status,
  COALESCE(DATE_FORMAT(v.effective_from, '%Y-%m-%d'), '') AS effectiveFrom,
  COALESCE(DATE_FORMAT(v.effective_to, '%Y-%m-%d'), '') AS effectiveTo,
  COALESCE(v.notes, '') AS notes, COALESCE(v.created_by, '') AS createdBy,
  COALESCE(DATE_FORMAT(v.published_at, '%Y-%m-%d %H:%i'), '') AS publishedAt,
  COALESCE(v.published_by, '') AS publishedBy`;

const PERIOD_SELECT = `
  p.id, p.version_id AS versionId, p.weekday, p.period_no AS periodNo,
  p.period_label AS periodLabel, p.kind, TIME_FORMAT(p.start_time, '%H:%i') AS startTime,
  TIME_FORMAT(p.end_time, '%H:%i') AS endTime`;

const ENTRY_SELECT = `
  e.id, e.version_id AS versionId, e.weekday, e.period_no AS periodNo, e.subject_id AS subjectId,
  e.subject_name AS subjectName, e.teacher_id AS teacherId, e.teacher_name AS teacherName,
  COALESCE(e.room, '') AS room,
  COALESCE(DATE_FORMAT(e.effective_from, '%Y-%m-%d'), '') AS effectiveFrom,
  COALESCE(DATE_FORMAT(e.effective_to, '%Y-%m-%d'), '') AS effectiveTo,
  TIME_FORMAT(e.start_time, '%H:%i') AS startTime, TIME_FORMAT(e.end_time, '%H:%i') AS endTime,
  COALESCE(e.notes, '') AS notes`;

function actorOf(user: { name?: string; email?: string } | null): string {
  return text(user?.name, 120) || text(user?.email, 120) || "unknown";
}

async function loadVersions(): Promise<VersionRow[]> {
  const [rows] = await db.query(`SELECT ${VERSION_SELECT} FROM timetable_versions v ORDER BY v.id DESC`);
  return rows as unknown as VersionRow[];
}

async function loadPeriods(versionIds: number[]): Promise<Map<number, PeriodRow[]>> {
  const map = new Map<number, PeriodRow[]>();
  if (!versionIds.length) return map;
  const [rows] = await db.query(
    `SELECT ${PERIOD_SELECT} FROM timetable_periods p WHERE p.version_id IN (${versionIds.map(() => "?").join(",")}) ORDER BY p.weekday, p.sort_order, p.period_no`,
    versionIds,
  );
  for (const row of rows as unknown as PeriodRow[]) {
    const list = map.get(Number(row.versionId)) ?? [];
    list.push(row);
    map.set(Number(row.versionId), list);
  }
  return map;
}

async function loadEntries(versionIds: number[]): Promise<Map<number, EntryRow[]>> {
  const map = new Map<number, EntryRow[]>();
  if (!versionIds.length) return map;
  const [rows] = await db.query(
    `SELECT ${ENTRY_SELECT} FROM timetable_entries e WHERE e.version_id IN (${versionIds.map(() => "?").join(",")}) ORDER BY e.weekday, e.period_no`,
    versionIds,
  );
  for (const row of rows as unknown as EntryRow[]) {
    const list = map.get(Number(row.versionId)) ?? [];
    list.push(row);
    map.set(Number(row.versionId), list);
  }
  return map;
}

async function logAction(versionId: number, action: string, detail: string, actor: string) {
  await db.query(`INSERT INTO timetable_logs (version_id, action, detail, actor) VALUES (?, ?, ?, ?)`, [
    versionId,
    action,
    detail,
    actor,
  ]);
}

/** Options the screen needs: everything picked from the live school data. */
async function loadOptions() {
  const [campuses, sessions, classes, sections, subjects, staff, assignments, rooms] = await Promise.all([
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db.query("SELECT name FROM academic_years ORDER BY id DESC").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db.query("SELECT name FROM classes WHERE status = 'Active' ORDER BY id").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db
      .query(
        `SELECT c.name AS className, s.name AS sectionName, s.room_number AS roomNumber
           FROM sections s JOIN classes c ON c.id = s.class_id
          WHERE s.status = 'Active' ORDER BY c.id, s.name`,
      )
      .then(([r]) => r as { className: string; sectionName: string; roomNumber: string }[]),
    db
      .query(
        `SELECT id, name, code, weekly_periods AS weeklyPeriods, requirement, subject_type AS subjectType
           FROM subjects WHERE status = 'Active' ORDER BY name`,
      )
      .then(([r]) => r as { id: number; name: string; code: string; weeklyPeriods: number; requirement: string; subjectType: string }[]),
    db
      .query("SELECT id, employee_id AS employeeId, CONCAT(first_name, ' ', last_name) AS name, campus, department_id AS departmentId FROM staff WHERE status = 'Active' ORDER BY name")
      .then(([r]) => r as { id: number; employeeId: string; name: string; campus: string; departmentId: number }[]),
    db
      .query("SELECT staff_id AS staffId, class_name AS className, section_name AS sectionName, subject_name AS subjectName FROM staff_teaching_assignments WHERE active = 1")
      .then(([r]) => r as { staffId: number; className: string; sectionName: string; subjectName: string }[]),
    db.query("SELECT DISTINCT room_number AS room FROM sections WHERE room_number IS NOT NULL AND room_number <> ''").then(([r]) => (r as { room: string }[]).map((x) => x.room)),
  ]);

  // Teachers who have already been scheduled also belong in the picker, even
  // when they are not staff records: a timetable that names "Nadia Iqbal" is
  // still that teacher's timetable.
  const [usedTeachers] = await db.query(
    `SELECT DISTINCT teacher_name AS name FROM timetable_entries WHERE teacher_name <> '' ORDER BY teacher_name`,
  );
  const teacherNames = new Set(staff.map((member) => member.name));
  for (const row of usedTeachers as { name: string }[]) teacherNames.add(row.name);

  return {
    campuses,
    sessions,
    classes,
    sections,
    subjects,
    shifts: SHIFTS,
    weekdays: WEEKDAYS,
    rooms,
    teachers: [...teacherNames].sort(),
    staff,
    assignments,
  };
}

/** The required weekly periods for the subjects of one class. */
async function loadRequired(className: string, subjectIds: number[]) {
  const required = new Map<string, { periods: number; compulsory: boolean }>();
  if (!subjectIds.length) return required;

  const [rows] = await db.query(
    `SELECT s.name AS subjectName, s.weekly_periods AS weeklyPeriods, s.requirement,
            cs.weekly_periods AS classPeriods
       FROM subjects s
       LEFT JOIN class_subjects cs
              ON cs.subject_id = s.id AND cs.grade = ? AND cs.status = 'Active'
      WHERE s.id IN (${subjectIds.map(() => "?").join(",")})`,
    [className, ...subjectIds],
  );

  for (const row of rows as unknown as { subjectName: string; weeklyPeriods: number; requirement: string; classPeriods: number | null }[]) {
    const periods = requiredPeriods(
      { name: row.subjectName, weeklyPeriods: Number(row.weeklyPeriods) || 0, requirement: row.requirement },
      row.classPeriods === null ? null : Number(row.classPeriods),
    );
    required.set(row.subjectName, { periods, compulsory: row.requirement === "Compulsory" });
  }

  return required;
}

/** Every other version that could clash with the draft being edited. */
async function loadComparable(sessionName: string, excludeId: number) {
  const [rows] = await db.query(
    `SELECT ${VERSION_SELECT} FROM timetable_versions v
      WHERE v.session_name = ? AND v.status IN ('Published', 'Draft') AND v.id <> ?
      ORDER BY v.id DESC`,
    [sessionName, excludeId],
  );
  const versions = rows as unknown as VersionRow[];
  const ids = versions.map((version) => Number(version.id));
  const entryMap = await loadEntries(ids);
  return versions.map((version) => ({
    versionId: Number(version.id),
    label: `${version.className} - ${version.sectionName} (${version.shift})`,
    status: version.status,
    className: version.className,
    sectionName: version.sectionName,
    campus: version.campus,
    sessionName: version.sessionName,
    shift: version.shift,
    effectiveFrom: version.effectiveFrom,
    effectiveTo: version.effectiveTo,
    entries: (entryMap.get(Number(version.id)) ?? []).map((entry) => toEntry(entry)),
  }));
}

function toEntry(row: EntryRow): Entry {
  return {
    id: Number(row.id),
    weekday: Number(row.weekday),
    periodNo: Number(row.periodNo),
    subjectId: row.subjectId === null ? null : Number(row.subjectId),
    subjectName: row.subjectName,
    teacherId: row.teacherId === null ? null : Number(row.teacherId),
    teacherName: row.teacherName,
    room: row.room,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    startTime: row.startTime,
    endTime: row.endTime,
    notes: row.notes,
  };
}

/**
 * The attendance that already exists inside a version's window.
 *
 * A published timetable is changed by publishing a NEW version, never by
 * rewriting the old one. So the attendance that was already recorded
 * against the earlier version has to stay exactly where it is - it is read
 * here so the screen can say so out loud, and it is never written to.
 */
async function loadAttendanceLink(version: VersionRow) {
  if (!version.effectiveFrom) return { units: 0, from: "", to: "", note: "This version has no start date yet." };
  const to = version.effectiveTo || todayIso();
  try {
    const [rows] = await db.query(
      `SELECT COUNT(*) AS n FROM attendance_units
        WHERE unit_date BETWEEN ? AND ?
          AND (class_name = ? OR (class_name IS NULL AND ? = ''))
          AND (section_name = ? OR (section_name IS NULL AND ? = ''))`,
      [version.effectiveFrom, to, version.className, version.className, version.sectionName, version.sectionName],
    );
    const units = Number((rows as { n: number }[])[0]?.n ?? 0);
    return {
      units,
      from: version.effectiveFrom,
      to,
      note: `${units} attendance unit(s) already recorded in this window. Publishing a new version does not change them.`,
    };
  } catch {
    // The attendance module may not be deployed yet. That is not a reason to
    // hide the timetable.
    return {
      units: 0,
      from: version.effectiveFrom,
      to,
      note: "Attendance is recorded by date, so it is unaffected by a timetable change.",
    };
  }
}

function todayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function toPeriod(row: PeriodRow): Period {
  return {
    id: Number(row.id),
    weekday: Number(row.weekday),
    periodNo: Number(row.periodNo),
    periodLabel: row.periodLabel,
    kind: row.kind,
    startTime: row.startTime,
    endTime: row.endTime,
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
    const view = pickQuery(query, "view");

    // ---- class wise, teacher wise, room wise ----
    if (view) {
      const [versionRows] = await db.query(
        `SELECT ${VERSION_SELECT} FROM timetable_versions v
          WHERE v.status IN ('Published', 'Draft')
          ORDER BY v.class_name, v.section_name, v.id DESC`,
      );
      const versions = versionRows as unknown as VersionRow[];
      const ids = versions.map((version) => Number(version.id));
      const entryMap = await loadEntries(ids);
      const today = todayIso();

      const live = versions.filter(
        (version) => version.status === "Published" && version.effectiveFrom && version.effectiveFrom <= today,
      );

      if (view === "class-wise") {
        const rows = live.map((version) => {
          const own = entryMap.get(Number(version.id)) ?? [];
          const weekdays = new Set(own.map((entry) => entry.weekday));
          return {
            id: Number(version.id),
            campus: version.campus,
            sessionName: version.sessionName,
            className: version.className,
            sectionName: version.sectionName,
            shift: version.shift,
            label: scopeLabel(version),
            status: version.status,
            effectiveFrom: version.effectiveFrom,
            effectiveTo: version.effectiveTo,
            startsOn: version.effectiveFrom,
            days: weekdays.size,
            periods: own.length,
            subjects: [...new Set(own.map((entry) => entry.subjectName).filter(Boolean))],
            teachers: [...new Set(own.map((entry) => entry.teacherName).filter(Boolean))],
            rooms: [...new Set(own.map((entry) => entry.room).filter(Boolean))],
          };
        });
        return NextResponse.json({ view, rows });
      }

      if (view === "teacher-wise") {
        const buckets = new Map<
          string,
          { teacher: string; periods: number; classes: Set<string>; days: Set<number>; subjects: Set<string>; versions: Set<string> }
        >();
        for (const version of versions) {
          const own = entryMap.get(Number(version.id)) ?? [];
          for (const entry of own) {
            if (!entry.teacherName) continue;
            const key = entry.teacherName;
            const bucket = buckets.get(key) ?? {
              teacher: key,
              periods: 0,
              classes: new Set<string>(),
              days: new Set<number>(),
              subjects: new Set<string>(),
              versions: new Set<string>(),
            };
            bucket.periods += 1;
            bucket.classes.add(`${version.className} - ${version.sectionName}`);
            bucket.days.add(entry.weekday);
            bucket.subjects.add(entry.subjectName);
            bucket.versions.add(`${version.className} - ${version.sectionName}`);
            buckets.set(key, bucket);
          }
        }
        const rows = [...buckets.values()]
          .map((bucket) => ({
            teacher: bucket.teacher,
            periods: bucket.periods,
            classes: [...bucket.classes].sort(),
            days: bucket.days.size,
            subjects: [...bucket.subjects].filter(Boolean).sort(),
            versions: bucket.versions.size,
          }))
          .sort((a, b) => b.periods - a.periods);
        return NextResponse.json({ view, rows });
      }

      if (view === "room-wise") {
        const buckets = new Map<string, { room: string; periods: number; classes: Set<string>; days: Set<number> }>();
        for (const version of versions) {
          const own = entryMap.get(Number(version.id)) ?? [];
          for (const entry of own) {
            if (!entry.room) continue;
            const bucket = buckets.get(entry.room) ?? { room: entry.room, periods: 0, classes: new Set<string>(), days: new Set<number>() };
            bucket.periods += 1;
            bucket.classes.add(`${version.className} - ${version.sectionName}`);
            bucket.days.add(entry.weekday);
            buckets.set(entry.room, bucket);
          }
        }
        const rows = [...buckets.values()]
          .map((bucket) => ({
            room: bucket.room,
            periods: bucket.periods,
            classes: [...bucket.classes].sort(),
            days: bucket.days.size,
          }))
          .sort((a, b) => b.periods - a.periods);
        return NextResponse.json({ view, rows });
      }

      return NextResponse.json({ error: "Unknown view." }, { status: 400 });
    }

    if (id) {
      const [rows] = await db.query(`SELECT ${VERSION_SELECT} FROM timetable_versions v WHERE v.id = ? LIMIT 1`, [Number(id)]);
      const version = (rows as unknown as VersionRow[])[0];
      if (!version) return NextResponse.json({ error: "Timetable not found." }, { status: 404 });

      const [periods, entries, logRows] = await Promise.all([
        loadPeriods([Number(version.id)]),
        loadEntries([Number(version.id)]),
        db.query(
          `SELECT action, COALESCE(detail, '') AS detail, COALESCE(actor, '') AS actor,
                  DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS at
             FROM timetable_logs WHERE version_id = ? ORDER BY id DESC LIMIT 40`,
          [Number(version.id)],
        ).then(([r]) => r),
      ]);

      const versionEntries = (entries.get(Number(version.id)) ?? []).map((entry) => toEntry(entry));
      const comparables = await loadComparable(version.sessionName, Number(version.id));
      const conflicts = detectConflicts(versionEntries, comparables, {
        campus: version.campus,
        sessionName: version.sessionName,
        className: version.className,
        sectionName: version.sectionName,
        shift: version.shift,
        effectiveFrom: version.effectiveFrom,
        effectiveTo: version.effectiveTo,
      });
      const subjectIds = versionEntries.map((entry) => entry.subjectId).filter((value): value is number => value !== null);
      const required = await loadRequired(version.className, subjectIds);

      return NextResponse.json({
        version: { ...version, label: scopeLabel(version) },
        periods: (periods.get(Number(version.id)) ?? []).map((period) => toPeriod(period)),
        entries: versionEntries,
        conflicts,
        coverage: coverageFor(versionEntries, required),
        attendance: await loadAttendanceLink(version),
        log: logRows,
      });
    }

    const versions = await loadVersions();
    const ids = versions.map((version) => Number(version.id));
    const [periodMap, entryMap] = await Promise.all([loadPeriods(ids), loadEntries(ids)]);
    const campusFilter = campusScope(request, "v.campus");

    const list = versions
      .filter((version) => !campusFilter.sql || version.campus === campusFilter.values[0])
      .map((version) => {
        const own = entryMap.get(Number(version.id)) ?? [];
        const teaching = own.filter((entry) => entry.subjectName).length;
        return {
          ...version,
          label: scopeLabel(version),
          teachingSlots: teaching,
          subjectCount: new Set(own.map((entry) => entry.subjectName).filter(Boolean)).size,
          periodCount: (periodMap.get(Number(version.id)) ?? []).filter((period) => period.kind === "Teaching").length,
        };
      });

    return NextResponse.json({
      options: await loadOptions(),
      versions: list,
      canManage: user.role === "admin",
    });
  } catch (error) {
    console.error("Timetable load failed:", error);
    return NextResponse.json({ error: "Timetable data could not be loaded." }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ *
 * POST - save a draft, publish it, or archive it.
 * ------------------------------------------------------------------ */

type Body = Record<string, unknown>;

function readPeriods(body: Body): Period[] {
  const raw = Array.isArray(body.periods) ? (body.periods as unknown[]) : [];
  const periods: Period[] = [];
  for (const item of raw) {
    const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const weekday = Number(row.weekday);
    const periodNo = Number(row.periodNo);
    const startTime = text(row.startTime, 5);
    const endTime = text(row.endTime, 5);
    if (!weekday || !periodNo || !startTime || !endTime) continue;
    periods.push({
      weekday,
      periodNo,
      periodLabel: text(row.periodLabel, 40) || `Period ${periodNo}`,
      kind: row.kind === "Break" ? "Break" : "Teaching",
      startTime,
      endTime,
    });
  }
  return periods;
}

function readEntries(body: Body, periods: Period[]): Entry[] {
  const raw = Array.isArray(body.entries) ? (body.entries as unknown[]) : [];
  const slot = new Map(periods.map((period) => [`${period.weekday}:${period.periodNo}`, period]));
  const entries: Entry[] = [];
  for (const item of raw) {
    const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const weekday = Number(row.weekday);
    const periodNo = Number(row.periodNo);
    const subjectName = text(row.subjectName, 120);
    if (!weekday || !periodNo || !subjectName) continue;
    const period = slot.get(`${weekday}:${periodNo}`);
    const subjectId = row.subjectId === null || row.subjectId === undefined || row.subjectId === "" ? null : Number(row.subjectId);
    const teacherId = row.teacherId === null || row.teacherId === undefined || row.teacherId === "" ? null : Number(row.teacherId);
    entries.push({
      weekday,
      periodNo,
      subjectId: subjectId !== null && Number.isFinite(subjectId) ? subjectId : null,
      subjectName,
      teacherId: teacherId !== null && Number.isFinite(teacherId) ? teacherId : null,
      teacherName: text(row.teacherName, 120),
      room: text(row.room, 60),
      effectiveFrom: isoDate(row.effectiveFrom),
      effectiveTo: isoDate(row.effectiveTo),
      startTime: period?.startTime ?? text(row.startTime, 5),
      endTime: period?.endTime ?? text(row.endTime, 5),
      notes: text(row.notes, 255),
    });
  }
  return entries;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const action = text(body.action, 40);
    const actor = actorOf(user);

    if (action === "save-draft") {
      const campus = text(body.campus, 100);
      const sessionName = text(body.sessionName, 32);
      const className = text(body.className, 60);
      const sectionName = text(body.sectionName, 32);
      if (!campus || !sessionName || !className || !sectionName) {
        return NextResponse.json({ error: "Campus, session, class and section are required." }, { status: 400 });
      }

      const shift = SHIFTS.includes(body.shift as never) ? String(body.shift) : "Morning";
      const effectiveFrom = isoDate(body.effectiveFrom);
      const effectiveTo = isoDate(body.effectiveTo);
      const periods = readPeriods(body);
      const entries = readEntries(body, periods);

      const connection = await db.getConnection();
      // Declared out here so the response below can read it after the
      // transaction closes.
      let versionId = body.id ? Number(body.id) : 0;
      try {
        await connection.beginTransaction();

        if (versionId) {
          const [existing] = await connection.query(
            `SELECT id, status FROM timetable_versions WHERE id = ? FOR UPDATE`,
            [versionId],
          );
          const row = (existing as { id: number; status: string }[])[0];
          if (!row) {
            await connection.rollback();
            return NextResponse.json({ error: "That draft no longer exists." }, { status: 404 });
          }
          if (row.status !== "Draft") {
            await connection.rollback();
            return NextResponse.json(
              { error: "Only a draft can be edited. Create a new version instead." },
              { status: 409 },
            );
          }
          await connection.query(
            `UPDATE timetable_versions
                SET campus = ?, session_name = ?, class_name = ?, section_name = ?, shift = ?,
                    effective_from = ?, effective_to = ?, notes = ?, updated_at = NOW()
              WHERE id = ?`,
            [
              campus,
              sessionName,
              className,
              sectionName,
              shift,
              effectiveFrom || null,
              effectiveTo || null,
              text(body.notes, 255) || null,
              versionId,
            ],
          );
        } else {
          // The next version number is read first: MySQL refuses to read the
          // table it is inserting into from the same statement.
          const [versionRows] = await connection.query(
            `SELECT COALESCE(MAX(version_no), 0) + 1 AS nextNo
               FROM timetable_versions
              WHERE campus = ? AND session_name = ? AND class_name = ? AND section_name = ?`,
            [campus, sessionName, className, sectionName],
          );
          const nextNo = Number((versionRows as { nextNo: number }[])[0]?.nextNo ?? 1);

          const [created] = await connection.query(
            `INSERT INTO timetable_versions
               (campus, session_name, class_name, section_name, shift, version_no, status,
                effective_from, effective_to, notes, created_by)
             VALUES (?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?)`,
            [
              campus,
              sessionName,
              className,
              sectionName,
              shift,
              nextNo,
              effectiveFrom || null,
              effectiveTo || null,
              text(body.notes, 255) || null,
              actor,
            ],
          );
          versionId = Number((created as { insertId: number }).insertId);
          await connection.query(
            `INSERT INTO timetable_logs (version_id, action, detail, actor) VALUES (?, 'created', ?, ?)`,
            [versionId, `${campus} - ${className} ${sectionName} (${shift})`, actor],
          );
        }

        await connection.query(`DELETE FROM timetable_periods WHERE version_id = ?`, [versionId]);
        await connection.query(`DELETE FROM timetable_entries WHERE version_id = ?`, [versionId]);

        for (const period of periods) {
          await connection.query(
            `INSERT INTO timetable_periods
               (version_id, weekday, period_no, period_label, kind, start_time, end_time, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              versionId,
              period.weekday,
              period.periodNo,
              period.periodLabel,
              period.kind,
              period.startTime,
              period.endTime,
              period.periodNo,
            ],
          );
        }

        for (const entry of entries) {
          await connection.query(
            `INSERT INTO timetable_entries
               (version_id, weekday, period_no, subject_id, subject_name, teacher_id, teacher_name, room,
                effective_from, effective_to, start_time, end_time, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              versionId,
              entry.weekday,
              entry.periodNo,
              entry.subjectId,
              entry.subjectName,
              entry.teacherId,
              entry.teacherName,
              entry.room || null,
              entry.effectiveFrom || null,
              entry.effectiveTo || null,
              entry.startTime,
              entry.endTime,
              entry.notes || null,
            ],
          );
        }

        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }

      const saved = await readVersion(versionId);
      const comparables = await loadComparable(saved.version.sessionName, versionId);
      const conflicts = detectConflicts(saved.entries, comparables, {
        campus: saved.version.campus,
        sessionName: saved.version.sessionName,
        className: saved.version.className,
        sectionName: saved.version.sectionName,
        shift: saved.version.shift,
        effectiveFrom: saved.version.effectiveFrom,
        effectiveTo: saved.version.effectiveTo,
      });
      const subjectIds = saved.entries.map((entry) => entry.subjectId).filter((value): value is number => value !== null);
      const required = await loadRequired(saved.version.className, subjectIds);
      const coverage = coverageFor(saved.entries, required);

      return NextResponse.json({
        version: saved.version,
        periods: saved.periods,
        entries: saved.entries,
        conflicts,
        coverage,
        warnings: warningsFrom(coverage),
        message: "Draft saved.",
      });
    }

    if (action === "publish") {
      const versionId = Number(body.id);
      if (!versionId) return NextResponse.json({ error: "Save the draft before publishing." }, { status: 400 });

      const [rows] = await db.query(`SELECT ${VERSION_SELECT} FROM timetable_versions v WHERE v.id = ? LIMIT 1`, [versionId]);
      const version = (rows as unknown as VersionRow[])[0];
      if (!version) return NextResponse.json({ error: "That timetable no longer exists." }, { status: 404 });
      if (version.status === "Published") {
        return NextResponse.json({ error: "This version is already published." }, { status: 409 });
      }
      if (version.status === "Archived") {
        return NextResponse.json({ error: "An archived version cannot be published." }, { status: 409 });
      }

      const effectiveFrom = isoDate(body.effectiveFrom) || version.effectiveFrom;
      if (!effectiveFrom) {
        return NextResponse.json(
          { error: "A start date is required before publishing. A published version must say when it begins." },
          { status: 400 },
        );
      }
      const effectiveTo = isoDate(body.effectiveTo) || version.effectiveTo;

      const entries = (await loadEntries([versionId])).get(versionId) ?? [];
      const versionEntries = entries.map((entry) => toEntry(entry));
      if (!versionEntries.length) {
        return NextResponse.json({ error: "Add at least one entry before publishing." }, { status: 400 });
      }

      const comparables = await loadComparable(version.sessionName, versionId);
      const conflicts = detectConflicts(versionEntries, comparables, {
        campus: version.campus,
        sessionName: version.sessionName,
        className: version.className,
        sectionName: version.sectionName,
        shift: version.shift,
        effectiveFrom,
        effectiveTo,
      });

      const hardConflicts = conflicts.filter((conflict) => conflict.kind !== "section");
      if (hardConflicts.length) {
        return NextResponse.json(
          {
            error: `Publishing refused: ${hardConflicts.length} booking conflict(s) must be resolved first.`,
            conflicts,
          },
          { status: 409 },
        );
      }

      const sectionConflicts = conflicts.filter((conflict) => conflict.kind === "section");
      if (sectionConflicts.length && !body.replaceExisting) {
        return NextResponse.json(
          {
            error:
              "Publishing refused: this section already has a live timetable over these dates. Publish again to supersede it.",
            conflicts,
            needsReplace: true,
          },
          { status: 409 },
        );
      }

      const subjectIds = versionEntries.map((entry) => entry.subjectId).filter((value): value is number => value !== null);
      const required = await loadRequired(version.className, subjectIds);
      const coverage = coverageFor(versionEntries, required);
      const warnings = warningsFrom(coverage);

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          `UPDATE timetable_versions
              SET status = 'Published', effective_from = ?, effective_to = ?, published_at = NOW(),
                  published_by = ?, notes = ?
            WHERE id = ?`,
          [effectiveFrom, effectiveTo || null, actor, text(body.notes, 255) || version.notes || null, versionId],
        );

        // A new published version supersedes the old one for the same scope.
        // The old one is archived, never deleted: its dates stay readable.
        await connection.query(
          `UPDATE timetable_versions
              SET status = 'Archived', archived_at = NOW()
            WHERE id <> ? AND status = 'Published'
              AND campus = ? AND session_name = ? AND class_name = ? AND section_name = ? AND shift = ?`,
          [
            versionId,
            version.campus,
            version.sessionName,
            version.className,
            version.sectionName,
            version.shift,
          ],
        );

        await connection.query(
          `INSERT INTO timetable_logs (version_id, action, detail, actor) VALUES (?, 'published', ?, ?)`,
          [
            versionId,
            `Live from ${effectiveFrom}${effectiveTo ? ` to ${effectiveTo}` : ""}${
              warnings.length ? ` - ${warnings.length} subject warning(s)` : ""
            }`,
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

      const published = await readVersion(versionId);
      return NextResponse.json({
        version: published.version,
        conflicts: [],
        coverage,
        warnings,
        message: `Timetable published. Live from ${effectiveFrom}.`,
      });
    }

    if (action === "clone" || action === "substitute-teacher") {
      const sourceId = Number(body.id);
      if (!sourceId) return NextResponse.json({ error: "No timetable selected." }, { status: 400 });

      const [rows] = await db.query(`SELECT ${VERSION_SELECT} FROM timetable_versions v WHERE v.id = ? LIMIT 1`, [sourceId]);
      const source = (rows as unknown as VersionRow[])[0];
      if (!source) return NextResponse.json({ error: "That timetable no longer exists." }, { status: 404 });

      const teacherFrom = text(body.teacherFrom, 120);
      const teacherTo = text(body.teacherTo, 120);
      const fromDate = isoDate(body.effectiveFrom) || source.effectiveFrom;
      const toDate = isoDate(body.effectiveTo) || source.effectiveTo;

      if (action === "substitute-teacher") {
        if (!teacherFrom || !teacherTo) {
          return NextResponse.json({ error: "Both the teacher being replaced and the replacement are required." }, { status: 400 });
        }
        if (teacherFrom === teacherTo) {
          return NextResponse.json({ error: "The replacement teacher is the same person." }, { status: 400 });
        }
        if (!fromDate) {
          return NextResponse.json({ error: "A substitution needs a start date." }, { status: 400 });
        }
      }

      const sourcePeriods = (await loadPeriods([sourceId])).get(sourceId) ?? [];
      const sourceEntries = (await loadEntries([sourceId])).get(sourceId) ?? [];

      const connection = await db.getConnection();
      let newId = 0;
      try {
        await connection.beginTransaction();

        const [versionRows] = await connection.query(
          `SELECT COALESCE(MAX(version_no), 0) + 1 AS nextNo
             FROM timetable_versions
            WHERE campus = ? AND session_name = ? AND class_name = ? AND section_name = ?`,
          [source.campus, source.sessionName, source.className, source.sectionName],
        );
        const nextNo = Number((versionRows as { nextNo: number }[])[0]?.nextNo ?? 1);

        const [created] = await connection.query(
          `INSERT INTO timetable_versions
             (campus, session_name, class_name, section_name, shift, version_no, status,
              effective_from, effective_to, notes, created_by)
           VALUES (?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?)`,
          [
            source.campus,
            source.sessionName,
            source.className,
            source.sectionName,
            source.shift,
            nextNo,
            fromDate || null,
            toDate || null,
            text(body.notes, 255) ||
              (action === "substitute-teacher"
                ? `Substitution: ${teacherFrom} replaced by ${teacherTo} from ${fromDate}`
                : `Cloned from version ${source.versionNo}`),
            actor,
          ],
        );
        newId = Number((created as { insertId: number }).insertId);

        for (const period of sourcePeriods) {
          await connection.query(
            `INSERT INTO timetable_periods
               (version_id, weekday, period_no, period_label, kind, start_time, end_time, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [newId, period.weekday, period.periodNo, period.periodLabel, period.kind, period.startTime, period.endTime, period.periodNo],
          );
        }

        let replaced = 0;
        for (const entry of sourceEntries) {
          const isSubstitution = action === "substitute-teacher" && entry.teacherName === teacherFrom;
          if (isSubstitution) replaced += 1;
          await connection.query(
            `INSERT INTO timetable_entries
               (version_id, weekday, period_no, subject_id, subject_name, teacher_id, teacher_name, room,
                effective_from, effective_to, start_time, end_time, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              newId,
              entry.weekday,
              entry.periodNo,
              entry.subjectId,
              entry.subjectName,
              isSubstitution ? null : entry.teacherId,
              isSubstitution ? teacherTo : entry.teacherName,
              entry.room,
              isSubstitution ? fromDate : entry.effectiveFrom || null,
              isSubstitution ? toDate || null : entry.effectiveTo || null,
              entry.startTime,
              entry.endTime,
              isSubstitution ? `Replaces ${teacherFrom} from ${fromDate}` : entry.notes || null,
            ],
          );
        }

        if (action === "substitute-teacher" && !replaced) {
          await connection.rollback();
          return NextResponse.json(
            { error: `${teacherFrom} does not teach in this timetable, so there is nothing to substitute.` },
            { status: 400 },
          );
        }

        await connection.query(
          `INSERT INTO timetable_logs (version_id, action, detail, actor) VALUES (?, ?, ?, ?)`,
          [
            newId,
            action,
            action === "substitute-teacher"
              ? `${teacherFrom} replaced by ${teacherTo} from ${fromDate} (${replaced} slot(s))`
              : `Cloned from version ${source.versionNo}`,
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

      const created = await readVersion(newId);
      const comparables = await loadComparable(created.version.sessionName, newId);
      const conflicts = detectConflicts(created.entries, comparables, {
        campus: created.version.campus,
        sessionName: created.version.sessionName,
        className: created.version.className,
        sectionName: created.version.sectionName,
        shift: created.version.shift,
        effectiveFrom: created.version.effectiveFrom,
        effectiveTo: created.version.effectiveTo,
      });
      const subjectIds = created.entries.map((entry) => entry.subjectId).filter((value): value is number => value !== null);
      const required = await loadRequired(created.version.className, subjectIds);
      const coverage = coverageFor(created.entries, required);

      return NextResponse.json({
        version: created.version,
        periods: created.periods,
        entries: created.entries,
        conflicts,
        coverage,
        warnings: warningsFrom(coverage),
        message:
          action === "substitute-teacher"
            ? `Substitution saved as draft v${created.version.versionNo}. Review it, then publish with its own start date.`
            : `Cloned as draft v${created.version.versionNo}.`,
      });
    }

    if (action === "archive") {
      const versionId = Number(body.id);
      if (!versionId) return NextResponse.json({ error: "No timetable selected." }, { status: 400 });
      await db.query(`UPDATE timetable_versions SET status = 'Archived', archived_at = NOW() WHERE id = ? AND status <> 'Archived'`, [versionId]);
      await logAction(versionId, "archived", text(body.reason, 255) || "Archived by admin", actor);
      return NextResponse.json({ message: "Timetable archived." });
    }

    if (action === "check") {
      const periods = readPeriods(body);
      const entries = readEntries(body, periods);
      const scope = {
        campus: text(body.campus, 100),
        sessionName: text(body.sessionName, 32),
        className: text(body.className, 60),
        sectionName: text(body.sectionName, 32),
        shift: text(body.shift, 20),
        effectiveFrom: isoDate(body.effectiveFrom),
        effectiveTo: isoDate(body.effectiveTo),
      };
      const comparables = await loadComparable(scope.sessionName, body.id ? Number(body.id) : 0);
      const conflicts = detectConflicts(entries, comparables, scope);
      const subjectIds = entries.map((entry) => entry.subjectId).filter((value): value is number => value !== null);
      const required = await loadRequired(scope.className, subjectIds);
      const coverage = coverageFor(entries, required);
      return NextResponse.json({ conflicts, coverage, warnings: warningsFrom(coverage) });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("Timetable action failed:", error);
    return NextResponse.json({ error: "The timetable could not be saved." }, { status: 500 });
  }
}

/** The subject warnings a reviewer must see before publishing. */
function warningsFrom(coverage: Coverage[]): { subjectName: string; required: number; scheduled: number; short: number; missing: boolean }[] {
  return coverage
    .filter((row) => row.required > 0 && row.scheduled < row.required)
    .map((row) => ({
      subjectName: row.subjectName,
      required: row.required,
      scheduled: row.scheduled,
      short: row.short,
      missing: row.missing,
    }));
}

/** Reads one version back with its periods and entries. */
async function readVersion(versionId: number) {
  const [rows] = await db.query(`SELECT ${VERSION_SELECT} FROM timetable_versions v WHERE v.id = ? LIMIT 1`, [versionId]);
  const version = (rows as unknown as VersionRow[])[0];
  const [periodMap, entryMap] = await Promise.all([loadPeriods([versionId]), loadEntries([versionId])]);
  return {
    version: { ...version, label: scopeLabel(version) },
    periods: (periodMap.get(versionId) ?? []).map((period) => toPeriod(period)),
    entries: (entryMap.get(versionId) ?? []).map((entry) => toEntry(entry)),
  };
}

export type { Conflict };
