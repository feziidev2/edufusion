/**
 * Add Timetable (PRD module 15) - shared rules.
 *
 * Safe to import from both the screen and the API route.
 *
 * THE RULES THIS MODULE ENFORCES
 *
 * "Save Draft" is always allowed. A draft is a draft: it is a place to
 * think, not a promise.
 *
 * "Publish" is not. A published timetable is read by teachers, students and
 * parents, so publishing is refused while:
 *
 *   1. a teacher is booked in two places at once,
 *   2. a room is booked in two places at once,
 *   3. the same section has two live timetables at once,
 *
 * and refused when the version has no start date, because a published
 * version whose start date is unclear cannot be told apart from the
 * version it replaced.
 *
 * A SHORT SUBJECT is a warning, not a refusal. If a subject that should
 * run six periods a week is only given four, the school may have decided
 * something the software does not know about - so the report says so
 * loudly, and publishing still goes ahead. The warning travels with the
 * published version instead of blocking it.
 *
 * CONFLICTS NEED DATES
 *
 * Two timetables only clash if both are live at the same time, so every
 * conflict test compares the effective date ranges as well as the slot.
 * A teacher who is relieved in Term 2 is not a double booking.
 */

export const WEEKDAYS = [
  { value: 1, short: "Mon", label: "Monday" },
  { value: 2, short: "Tue", label: "Tuesday" },
  { value: 3, short: "Wed", label: "Wednesday" },
  { value: 4, short: "Thu", label: "Thursday" },
  { value: 5, short: "Fri", label: "Friday" },
  { value: 6, short: "Sat", label: "Saturday" },
  { value: 7, short: "Sun", label: "Sunday" },
] as const;

export const SHIFTS = ["Morning", "Evening", "Night"] as const;

export const PERIOD_KINDS = ["Teaching", "Break"] as const;

export type PeriodKind = (typeof PERIOD_KINDS)[number];

export type Period = {
  id?: number;
  weekday: number;
  periodNo: number;
  periodLabel: string;
  kind: PeriodKind;
  startTime: string;
  endTime: string;
};

export type Entry = {
  id?: number;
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

export type Version = {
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
  teachingSlots: number;
  subjectCount: number;
};

export type Conflict = {
  kind: "teacher" | "room" | "section";
  severity: "error";
  message: string;
  detail: string;
  entry: { weekday: number; periodNo: number; subjectName: string; teacherName: string; room: string };
  other: { versionId: number; label: string; status: string; teacherName: string; room: string };
};

export type Coverage = {
  subjectName: string;
  required: number;
  scheduled: number;
  short: number;
  missing: boolean;
  compulsory: boolean;
};

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

/** "Mon" for a weekday number. */
export function weekdayShort(value: number): string {
  return WEEKDAYS.find((day) => day.value === value)?.short ?? "";
}

/** "Monday" for a weekday number. */
export function weekdayLabel(value: number): string {
  return WEEKDAYS.find((day) => day.value === value)?.label ?? "";
}

/**
 * Do two date ranges overlap?
 *
 * A missing end date means "open ended", so it overlaps anything that
 * starts later. A missing start date means "since the beginning of time".
 */
export function rangesOverlap(
  aFrom: string,
  aTo: string,
  bFrom: string,
  bTo: string,
): boolean {
  const startA = aFrom || "0000-01-01";
  const endA = aTo || "9999-12-31";
  const startB = bFrom || "0000-01-01";
  const endB = bTo || "9999-12-31";
  return startA <= endB && startB <= endA;
}

/** "HH:MM" to minutes. */
export function minutesOf(time: string): number {
  if (!time) return 0;
  const [h, m] = time.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

/** Do two time ranges overlap? End is exclusive, so back-to-back periods do not clash. */
export function timesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  if (!aStart || !aEnd || !bStart || !bEnd) return false;
  return minutesOf(aStart) < minutesOf(bEnd) && minutesOf(bStart) < minutesOf(aEnd);
}

/** Slots that clash: same weekday and overlapping time. */
export function slotsClash(
  a: { weekday: number; startTime: string; endTime: string },
  b: { weekday: number; startTime: string; endTime: string },
): boolean {
  if (a.weekday !== b.weekday) return false;
  return timesOverlap(a.startTime, a.endTime, b.startTime, b.endTime);
}

/**
 * The required weekly periods for a subject in a class.
 *
 * A class specific row wins over the subject default, because a school can
 * give more periods of a subject in one class than in another.
 */
export function requiredPeriods(
  subject: { name: string; weeklyPeriods: number; requirement: string },
  classOverride?: number | null,
): number {
  if (classOverride !== null && classOverride !== undefined && classOverride > 0) return classOverride;
  return subject.weeklyPeriods ?? 0;
}

/**
 * How much of the required weekly periods each subject actually got.
 *
 * A subject that was never placed is "missing" - the strongest form of
 * short - and a subject placed fewer times than required is "short".
 */
export function coverageFor(entries: Entry[], required: Map<string, { periods: number; compulsory: boolean }>): Coverage[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.subjectName) continue;
    counts.set(entry.subjectName, (counts.get(entry.subjectName) ?? 0) + 1);
  }

  const rows: Coverage[] = [];
  for (const [name, rule] of required.entries()) {
    const scheduled = counts.get(name) ?? 0;
    rows.push({
      subjectName: name,
      required: rule.periods,
      scheduled,
      short: Math.max(0, rule.periods - scheduled),
      missing: scheduled === 0,
      compulsory: rule.compulsory,
    });
  }

  // Subjects that are in the timetable but carry no required count still
  // deserve a line, so the reviewer sees everything that was scheduled.
  for (const [name, scheduled] of counts.entries()) {
    if (required.has(name)) continue;
    rows.push({ subjectName: name, required: 0, scheduled, short: 0, missing: false, compulsory: false });
  }

  return rows.sort((a, b) => b.short - a.short || a.subjectName.localeCompare(b.subjectName));
}

/**
 * Conflict detection.
 *
 * `entries` are the draft's entries, `others` are the entries of every
 * other version that could clash (published ones, and other drafts of the
 * same scope). `scope` describes the draft itself.
 */
export function detectConflicts(
  entries: Entry[],
  others: {
    versionId: number;
    label: string;
    status: string;
    className: string;
    sectionName: string;
    campus: string;
    sessionName: string;
    shift: string;
    effectiveFrom: string;
    effectiveTo: string;
    entries: Entry[];
  }[],
  scope: { campus: string; sessionName: string; className: string; sectionName: string; shift: string; effectiveFrom: string; effectiveTo: string },
): Conflict[] {
  const conflicts: Conflict[] = [];

  // --- inside the draft: the same slot cannot hold two teachers ---
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i];
      const b = entries[j];
      if (!slotsClash(a, b)) continue;
      if (a.teacherName && b.teacherName && a.teacherName === b.teacherName) {
        conflicts.push({
          kind: "teacher",
          severity: "error",
          message: `${a.teacherName} is booked twice in the same slot`,
          detail: `${weekdayLabel(a.weekday)} ${a.startTime}-${a.endTime}: ${a.subjectName} and ${b.subjectName}.`,
          entry: entrySummary(a),
          other: { versionId: 0, label: "This draft", status: "Draft", teacherName: a.teacherName, room: "" },
        });
      }
      if (a.room && b.room && a.room === b.room) {
        conflicts.push({
          kind: "room",
          severity: "error",
          message: `Room ${a.room} is booked twice in the same slot`,
          detail: `${weekdayLabel(a.weekday)} ${a.startTime}-${a.endTime}: ${a.subjectName} and ${b.subjectName}.`,
          entry: entrySummary(a),
          other: { versionId: 0, label: "This draft", status: "Draft", teacherName: "", room: a.room },
        });
      }
    }
  }

  // --- against every other live version ---
  for (const other of others) {
    const sameScope =
      other.campus === scope.campus &&
      other.sessionName === scope.sessionName &&
      other.className === scope.className &&
      other.sectionName === scope.sectionName &&
      other.shift === scope.shift;

    for (const mine of entries) {
      for (const theirs of other.entries) {
        if (!slotsClash(mine, theirs)) continue;

        const datesClash = rangesOverlap(
          mine.effectiveFrom || scope.effectiveFrom,
          mine.effectiveTo || scope.effectiveTo,
          theirs.effectiveFrom || other.effectiveFrom,
          theirs.effectiveTo || other.effectiveTo,
        );
        if (!datesClash) continue;

        // A SUCCESSOR of the same week is not a double booking. When the
        // same section's week is revised, the new version carries the same
        // teachers and rooms on purpose - that is what a revision IS. Only
        // a different section's live timetable can clash with this one.
        if (sameScope) continue;

        if (mine.teacherName && theirs.teacherName && mine.teacherName === theirs.teacherName) {
          conflicts.push({
            kind: "teacher",
            severity: "error",
            message: `${mine.teacherName} is already booked in ${other.label}`,
            detail: `${weekdayLabel(mine.weekday)} ${mine.startTime}-${mine.endTime} clashes with ${theirs.subjectName}.`,
            entry: entrySummary(mine),
            other: {
              versionId: other.versionId,
              label: other.label,
              status: other.status,
              teacherName: theirs.teacherName,
              room: theirs.room,
            },
          });
        }

        if (mine.room && theirs.room && mine.room === theirs.room) {
          conflicts.push({
            kind: "room",
            severity: "error",
            message: `${roomLabel(mine.room)} is already booked in ${other.label}`,
            detail: `${weekdayLabel(mine.weekday)} ${mine.startTime}-${mine.endTime} clashes with ${theirs.subjectName}.`,
            entry: entrySummary(mine),
            other: {
              versionId: other.versionId,
              label: other.label,
              status: other.status,
              teacherName: theirs.teacherName,
              room: theirs.room,
            },
          });
        }
      }
    }

    // The same section cannot have two live timetables for the same shift.
    if (sameScope && other.status === "Published") {
      const datesClash = rangesOverlap(
        scope.effectiveFrom,
        scope.effectiveTo,
        other.effectiveFrom,
        other.effectiveTo,
      );
      if (datesClash) {
        conflicts.push({
          kind: "section",
          severity: "error",
          message: `${scope.className} - ${scope.sectionName} already has a published timetable`,
          detail: `${other.label} is live from ${other.effectiveFrom || "an unknown date"}. Publishing this one would leave two live timetables for the same section.`,
          entry: { weekday: 0, periodNo: 0, subjectName: "", teacherName: "", room: "" },
          other: {
            versionId: other.versionId,
            label: other.label,
            status: other.status,
            teacherName: "",
            room: "",
          },
        });
      }
    }
  }

  return conflicts;
}

/** "Room 101" or "101" - a room is named once, not twice. */
export function roomLabel(room: string): string {
  const clean = room.trim();
  if (!clean) return "";
  return /^room\s/i.test(clean) ? clean : `Room ${clean}`;
}

function entrySummary(entry: Entry) {  return {
    weekday: entry.weekday,
    periodNo: entry.periodNo,
    subjectName: entry.subjectName,
    teacherName: entry.teacherName,
    room: entry.room,
  };
}

/** "Grade 5 - A" for a scope. */
export function scopeLabel(scope: { className: string; sectionName: string; shift: string }): string {
  return `${scope.className} - ${scope.sectionName} (${scope.shift})`;
}

/** Wraps fetch so every caller surfaces the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
