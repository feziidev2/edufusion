/**
 * Exam Management > Exam Timetable (PRD module 25) - shared rules.
 *
 * Safe to import from both the screen and the API route.
 *
 * THE RULES THIS MODULE ENFORCES
 *
 * The PRD gives the job in one line:
 *
 *   exam / class / subject*, date*, start/end*, room*, invigilator* enter
 *     > student / room / invigilator collision check
 *       > Draft > Publish > notify
 *
 * with two extra gates: room capacity is validated, and special
 * accommodations are managed through restricted notes.
 *
 * "Save Draft" is always allowed. A draft conflicts nobody.
 *
 * "Publish" is refused while:
 *
 *   1. the same class's students sit two exams at once (student clash),
 *   2. the room is booked by another exam slot at the same time (room clash),
 *   3. the invigilator is on duty somewhere else at the same time,
 *   4. the room seats fewer students than will actually sit the exam,
 *   5. special accommodations are flagged but the restricted notes are
 *      empty - a restriction nobody wrote down cannot be honoured.
 *
 * COLLISIONS NEED A DATE AND A CLOCK. Every test compares exam_date and
 * the start/end window; back-to-back sittings do not clash.
 */
import { minutesOf, text, timesOverlap } from "@/lib/timetable";

export type ExamOption = {
  id: number;
  examNo: string;
  name: string;
  campus: string;
  classId: number | null;
  className: string;
  sectionNames: string;
  sectionIds?: number[];
  sessionName?: string;
  subjectId: number | null;
  subjectName: string;
  assessmentDate: string;
  status: string;
};

export type SectionOption = {
  id: number;
  className: string;
  name: string;
  roomNumber: string;
  studentCapacity: number;
  students: number;
  campus?: string;
  sessionName?: string;
};

export type SubjectOption = { id: number; name: string; code: string };

export type StaffOption = {
  id: number;
  employeeId: string;
  name: string;
  campus: string;
  designation: string;
};

export type RoomOption = { room: string; capacity: number; className: string; campus?: string };

export type Options = {
  campuses: string[];
  sessions: string[];
  exams: ExamOption[];
  classes: { id: number; name: string }[];
  sections: SectionOption[];
  subjects: SubjectOption[];
  staff: StaffOption[];
  rooms: RoomOption[];
};

export type SlotDraft = {
  id?: number;
  campus: string;
  sessionName: string;
  examId: number | null;
  examNo: string;
  examLabel: string;
  classId: number | null;
  className: string;
  sectionIds: number[];
  sectionNames: string[];
  subjectId: number | null;
  subjectName: string;
  examDate: string;
  startTime: string;
  endTime: string;
  room: string;
  invigilatorId: number | null;
  invigilatorName: string;
  accommodationsRestricted: boolean;
  restrictedNotes: string;
  notifyParents: boolean;
  notifyStaff: boolean;
};

export type SlotRecord = Omit<SlotDraft, "id"> & {
  id: number;
  status: "Draft" | "Published";
  roomCapacity: number;
  studentCount: number;
  publishedAt: string;
  publishedBy: string;
  createdBy: string;
  label: string;
  /** Bumped every time a published sitting is rescheduled or its invigilator is substituted. */
  revision: number;
  /** Admit-card issuance: when the timetable moves past the issued revision, cards are outdated. */
  admitCardsIssuedAt: string;
  admitCardsRevision: number;
  cardsOutdated: boolean;
};

export type SlotConflict = {
  kind: "student" | "room" | "invigilator" | "exam";
  severity: "error" | "warning";
  message: string;
  detail: string;
};

export type CapacityResult = {
  status: "ok" | "over" | "unknown";
  studentCount: number;
  roomCapacity: number;
  message: string;
};

export type SlotReview = {
  errors: string[];
  conflicts: SlotConflict[];
  capacity: CapacityResult;
};

export const RESTRICTED_MASK = "\u2022\u2022\u2022 restricted \u2013 admin only \u2022\u2022\u2022";

/** Field-level validation. Same list on the screen and in the API. */
export function validateSlot(draft: SlotDraft): string[] {
  const errors: string[] = [];
  if (!draft.campus.trim()) errors.push("Campus is required.");
  if (!draft.sessionName.trim()) errors.push("Academic session is required.");
  if (!draft.examLabel.trim()) errors.push("Exam is required.");
  if (!draft.className.trim()) errors.push("Class is required.");
  if (!draft.sectionNames.length) errors.push("At least one section is required.");
  if (!draft.subjectName.trim()) errors.push("Subject is required.");
  const windowError = validateSittingWindow(draft.examDate, draft.startTime, draft.endTime);
  if (windowError) errors.push(windowError);
  if (!draft.room.trim()) errors.push("Room is required.");
  if (!draft.invigilatorName.trim()) errors.push("Invigilator is required.");
  if (draft.accommodationsRestricted && !draft.restrictedNotes.trim()) {
    errors.push("Special accommodations are flagged - write the restricted notes that describe them.");
  }
  return errors;
}

export function validateSittingWindow(date: string, start: string, end: string) {
  const day = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1000-01-01" || !Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date) return "Enter a valid exam date.";
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!validTime.test(start) || !validTime.test(end)) return "Enter valid start and end times.";
  return minutesOf(start) >= minutesOf(end) ? "End time must be after the start time." : "";
}

/** Two slots share students when the same class sits them at the same time. */
function sectionsOverlap(a: string[], b: string[]): boolean {
  return a.some((name) => b.some((other) => normalized(name) === normalized(other)));
}

const normalized = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

function windowsClash(
  a: { examDate: string; startTime: string; endTime: string },
  b: { examDate: string; startTime: string; endTime: string },
): boolean {
  if (!a.examDate || a.examDate !== b.examDate) return false;
  return timesOverlap(a.startTime, a.endTime, b.startTime, b.endTime);
}

/**
 * Collision detection against other published sittings.
 *
 *   student    : the same class (or overlapping sections) sits two exams at once
 *   room       : the same room hosts two sittings at the same time
 *   invigilator: the same staff member is on duty twice
 *   exam       : the same exam is timetabled twice at once
 */
export function detectSlotConflicts(draft: SlotDraft, others: SlotRecord[]): SlotConflict[] {
  const conflicts: SlotConflict[] = [];
  const mySections = draft.sectionNames ?? [];

  for (const other of others) {
    if (other.status !== "Published") continue;
    if (draft.id && other.id === draft.id) continue;
    if (!windowsClash(draft, other)) continue;

    const when = `${other.examDate} ${other.startTime}-${other.endTime}`;
    const where = `${other.className}${other.sectionNames.length ? ` (${other.sectionNames})` : ""}`;

    const sameCampus = !draft.campus || !other.campus || normalized(draft.campus) === normalized(other.campus);
    const sameSession = !draft.sessionName || !other.sessionName || normalized(draft.sessionName) === normalized(other.sessionName);
    if (sameCampus && sameSession && draft.className && normalized(other.className) === normalized(draft.className) &&
      (!mySections.length || !other.sectionNames.length || sectionsOverlap(mySections, other.sectionNames))) {
      conflicts.push({
        kind: "student",
        severity: "error",
        message: `Students of ${draft.className} are already in an exam at this time`,
        detail: `${other.examLabel || other.subjectName} sits ${when} for ${where}. These students cannot sit two papers at once.`,
      });
    }

    if (sameCampus && draft.room && other.room && normalized(draft.room) === normalized(other.room)) {
      conflicts.push({
        kind: "room",
        severity: "error",
        message: `Room ${draft.room} is already booked for ${other.examLabel || other.subjectName}`,
        detail: `The other sitting runs ${when} in the same room (${where}).`,
      });
    }

    const sameInvigilator = draft.invigilatorId && other.invigilatorId ? draft.invigilatorId === other.invigilatorId :
      sameCampus && draft.invigilatorName && other.invigilatorName && normalized(draft.invigilatorName) === normalized(other.invigilatorName);
    if (sameInvigilator) {
      conflicts.push({
        kind: "invigilator",
        severity: "error",
        message: `${draft.invigilatorName} is already on invigilation duty at this time`,
        detail: `${draft.invigilatorName} invigilates ${other.examLabel || other.subjectName} ${when} (${where}).`,
      });
    }

    if (draft.examId && other.examId && draft.examId === other.examId) {
      conflicts.push({
        kind: "exam",
        severity: "error",
        message: `${draft.examLabel || "This exam"} is timetabled twice at once`,
        detail: `Another slot already runs ${when} (${where}). An exam cannot sit in two rooms simultaneously.`,
      });
    }
  }

  return conflicts;
}

/**
 * Room capacity against the students who will sit the paper.
 * "unknown" is a warning, not a refusal: the room exists in the timetable
 * only as free text, so its seats are not known.
 */
export function capacityOf(studentCount: number, roomCapacity: number): CapacityResult {
  if (!roomCapacity) {
    return {
      status: "unknown",
      studentCount,
      roomCapacity: 0,
      message: `Room capacity is not recorded - ${studentCount} student(s) expected. Confirm the room seats everyone before publishing.`,
    };
  }
  if (studentCount > roomCapacity) {
    return {
      status: "over",
      studentCount,
      roomCapacity,
      message: `${studentCount} student(s) expected but Room seats only ${roomCapacity}. Publishing is refused.`,
    };
  }
  return {
    status: "ok",
    studentCount,
    roomCapacity,
    message: `${studentCount} student(s) expected, room seats ${roomCapacity}.`,
  };
}

/** "EXM-2026-000001 - Mathematics - Grade 6 (A, B)" */
export function slotLabel(slot: {
  examNo?: string;
  examLabel?: string;
  subjectName?: string;
  className?: string;
  sectionNames?: string[];
}): string {
  const head = slot.examLabel || slot.subjectName || "Exam";
  const scope = [slot.className, (slot.sectionNames ?? []).join(", ")].filter(Boolean).join(" - ");
  return `${slot.examNo ? `${slot.examNo} - ` : ""}${head}${scope ? ` - ${scope}` : ""}`;
}

/** One exam sitting, announced in words. Used for the notify preview. */
export function slotAnnouncement(slot: SlotDraft): string {
  const when = `${slot.examDate} ${slot.startTime}-${slot.endTime}`;
  return `${slot.examLabel || slot.subjectName} for ${slot.className} (${slot.sectionNames.join(", ")}) on ${when} at ${slot.room}. ${slot.invigilatorName} will invigilate.`;
}

/** Canonical body the screen sends; the API trusts nothing and re-cleans it. */
export function slotBody(body: Record<string, unknown>, draft?: SlotDraft): SlotDraft {
  const source = (draft ?? {}) as Partial<SlotDraft>;
  const sectionIds = Array.isArray(body.sectionIds)
    ? (body.sectionIds as (string | number)[]).map(Number).filter((id) => Number.isFinite(id) && id > 0)
    : (source.sectionIds ?? []);
  const sectionNames = Array.isArray(body.sectionNames)
    ? (body.sectionNames as unknown[]).map((name) => text(name, 32)).filter(Boolean)
    : (source.sectionNames ?? []);
  const resolved: SlotDraft = {
    campus: text(body.campus, 100) || source.campus || "",
    sessionName: text(body.sessionName, 60) || source.sessionName || "",
    examId: Number(body.examId) || null,
    examNo: text(body.examNo, 24) || source.examNo || "",
    examLabel: text(body.examLabel, 150) || source.examLabel || "",
    classId: Number(body.classId) || null,
    className: text(body.className, 60) || source.className || "",
    sectionIds,
    sectionNames,
    subjectId: Number(body.subjectId) || null,
    subjectName: text(body.subjectName, 120) || source.subjectName || "",
    examDate: text(body.examDate, 32) || source.examDate || "",
    startTime: text(body.startTime, 16) || source.startTime || "",
    endTime: text(body.endTime, 16) || source.endTime || "",
    room: text(body.room, 60) || source.room || "",
    invigilatorId: Number(body.invigilatorId) || null,
    invigilatorName: text(body.invigilatorName, 120) || source.invigilatorName || "",
    accommodationsRestricted: Boolean(body.accommodationsRestricted ?? source.accommodationsRestricted ?? false),
    restrictedNotes: text(body.restrictedNotes, 2000) || source.restrictedNotes || "",
    notifyParents: Boolean(body.notifyParents ?? source.notifyParents ?? true),
    notifyStaff: Boolean(body.notifyStaff ?? source.notifyStaff ?? true),
  };
  const id = Number(body.id) || Number(source.id) || 0;
  return id ? { ...resolved, id } : resolved;
}
