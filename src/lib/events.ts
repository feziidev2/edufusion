/**
 * Academic / Holiday Calendar events (PRD module 16) - shared rules.
 *
 * Safe to import from both the screen and the API route.
 *
 * THE LIFECYCLE THE PRD DESCRIBES
 *
 *   create -> preview -> approve -> publish -> notify
 *
 * and three rules that shape everything here:
 *
 *   1. A DATE OVERLAP and the AFFECTED CLASSES are shown before anything
 *      is approved. An overlap is not a refusal - two exams on one day
 *      may be exactly what the school wants - but it has to be seen and
 *      acknowledged first.
 *
 *   2. PUBLISHING A HOLIDAY CHANGES THE ATTENDANCE SCHEDULE, and only
 *      the schedule. A unit that already carries a finalized attendance
 *      record is never rewritten: a teacher marked that day, and a
 *      holiday arriving afterwards does not un-mark it. Those units are
 *      reported as "kept" instead.
 *
 *   3. THE AUDIENCE IS NOTIFIED LAST, and the message is previewed
 *      before it is queued. A cancellation and an update can notify too,
 *      and they follow the same rule: preview first, then send.
 */

export const EVENT_TYPES = ["Holiday", "Exam", "Meeting", "Activity"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const AUDIENCES = ["All", "Students", "Staff", "Parents", "Class", "Section"] as const;
export type Audience = (typeof AUDIENCES)[number];

export const EVENT_STATUSES = ["Draft", "Approved", "Published", "Cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/**
 * Who may see an event.
 *
 * "Staff Only" is for the staff: a briefing, an exam committee, a duty
 * roster. Such an event never reaches the parent view and is left out of
 * every parent-facing export, so a private staff event cannot leak
 * through a downloaded calendar file.
 */
export const EVENT_VISIBILITIES = ["Public", "Staff Only"] as const;
export type EventVisibility = (typeof EVENT_VISIBILITIES)[number];

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

export type AffectedScope = { className: string; sections: string[] };

export type EventDraft = {
  id?: number;
  title: string;
  eventType: EventType;
  startsOn: string;
  endsOn: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  campus: string;
  audience: Audience;
  audienceValue: string;
  visibility: EventVisibility;
  /**
   * The classes this event touches, chosen by dragging them on the
   * screen. When this is empty the audience decides, so an event is
   * never scoped narrower than the form says.
   */
  affectedScopes: AffectedScope[];
  workingDayOverride: boolean;
  location: string;
  description: string;
  notifyAudience: boolean;
  notificationTitle: string;
  notificationBody: string;
};

export const emptyEvent = (): EventDraft => ({
  title: "",
  eventType: "Holiday",
  startsOn: "",
  endsOn: "",
  allDay: true,
  startTime: "08:00",
  endTime: "16:00",
  campus: "",
  audience: "All",
  audienceValue: "",
  visibility: "Public",
  affectedScopes: [],
  workingDayOverride: false,
  location: "",
  description: "",
  notifyAudience: true,
  notificationTitle: "",
  notificationBody: "",
});

/**
 * The required fields, checked the way the PRD lists them.
 *
 * Returns the field names that are missing so the screen can point at the
 * right input instead of saying "something is wrong".
 */
export function validateEvent(draft: EventDraft): string[] {
  const errors: string[] = [];
  if (!draft.title.trim()) errors.push("A title is required.");
  if (!EVENT_TYPES.includes(draft.eventType)) errors.push("Choose an event type.");
  if (!draft.startsOn) errors.push("A start date is required.");
  if (!draft.endsOn) errors.push("An end date is required.");
  if (draft.startsOn && draft.endsOn && draft.endsOn < draft.startsOn) {
    errors.push("The end date cannot be before the start date.");
  }
  if (!draft.allDay) {
    if (!draft.startTime) errors.push("A start time is required for a timed event.");
    if (!draft.endTime) errors.push("An end time is required for a timed event.");
    if (draft.startTime && draft.endTime && draft.endTime <= draft.startTime) {
      errors.push("The end time must be after the start time.");
    }
  }
  if (!draft.campus) errors.push("A campus is required.");
  if ((draft.audience === "Class" || draft.audience === "Section") && !draft.audienceValue) {
    errors.push(draft.audience === "Class" ? "Choose the class for this audience." : "Choose the section for this audience.");
  }
  return errors;
}

export type Overlap = {
  eventId: number;
  title: string;
  eventType: string;
  status: string;
  startsOn: string;
  endsOn: string;
  campus: string;
  audience: string;
  kind: string;
  acknowledged: boolean;
};

/**
 * Two events overlap when their dates touch AND they speak to the same
 * audience. Two exams in the same week for different classes are not an
 * overlap; a holiday and an exam on the same day for the same campus are.
 */
export function findOverlaps(
  draft: EventDraft,
  others: {
    id: number;
    title: string;
    eventType: string;
    status: string;
    startsOn: string;
    endsOn: string;
    campus: string;
    audience: string;
    audienceValue: string;
  }[],
  acknowledgedIds: number[] = [],
): Overlap[] {
  const rows: Overlap[] = [];
  for (const other of others) {
    if (draft.id && other.id === draft.id) continue;
    if (other.status === "Cancelled") continue;
    if (!(draft.startsOn <= other.endsOn && other.startsOn <= draft.endsOn)) continue;

    const sameCampus = !draft.campus || !other.campus || draft.campus === other.campus;
    const sameAudience =
      draft.audience === "All" ||
      other.audience === "All" ||
      (draft.audience === other.audience && draft.audienceValue === other.audienceValue);

    if (!sameCampus || !sameAudience) continue;

    const kinds: string[] = ["Same dates"];
    if (!sameAudience) kinds.push("Different audience");
    if (draft.campus && other.campus && draft.campus !== other.campus) kinds.push("Different campus");
    if (draft.audience === other.audience && draft.audienceValue && draft.audienceValue === other.audienceValue) {
      kinds.push("Same audience");
    }

    rows.push({
      eventId: other.id,
      title: other.title,
      eventType: other.eventType,
      status: other.status,
      startsOn: other.startsOn,
      endsOn: other.endsOn,
      campus: other.campus,
      audience: other.audience,
      kind: kinds.join(" · "),
      acknowledged: acknowledgedIds.includes(other.id),
    });
  }
  return rows;
}

/**
 * The classes an event speaks to.
 *
 * This is what the PRD calls the "affected classes preview": the sections
 * whose week this event changes.
 */
export function affectedClasses(
  draft: EventDraft,
  classes: { className: string; sections: string[] }[],
): { className: string; sections: string[]; direct: boolean }[] {
  // The EXPLICIT scope wins when there is one - that is the list the
  // screen built by dragging classes into the affected column. Without it
  // the audience decides, so an event is never scoped narrower than the
  // form says.
  if (draft.affectedScopes?.length) {
    return draft.affectedScopes.map((entry) => {
      // An empty section list means the WHOLE class is affected.
      if (entry.sections?.length) {
        return { className: entry.className, sections: entry.sections, direct: true };
      }
      const found = classes.find((row) => row.className === entry.className);
      return { className: entry.className, sections: found?.sections ?? [], direct: true };
    });
  }

  const rows: { className: string; sections: string[]; direct: boolean }[] = [];
  for (const entry of classes) {
    if (draft.audience === "Class") {
      if (entry.className !== draft.audienceValue) continue;
      rows.push({ className: entry.className, sections: entry.sections, direct: true });
      continue;
    }
    if (draft.audience === "Section") {
      const sections = entry.sections.filter((section) => section === draft.audienceValue);
      if (!sections.length) continue;
      rows.push({ className: entry.className, sections, direct: true });
      continue;
    }
    if (draft.audience === "Staff" || draft.audience === "Parents") continue;
    rows.push({ className: entry.className, sections: entry.sections, direct: false });
  }
  return rows;
}

/**
 * The attendance units an event touches, and what happens to each.
 *
 * `finalized` is the list of units that already carry a settled
 * attendance record. Those are KEPT - never overwritten. The rest follow
 * the working-day override: a holiday takes them out of the schedule, an
 * override puts them back in.
 */
export function attendanceImpact(
  draft: EventDraft,
  units: {
    id: number;
    personType: string;
    personName: string;
    className: string;
    sectionName: string;
    departmentName: string;
    unitDate: string;
    isWorkingDay: number;
    finalized: boolean;
  }[],
  affected: { className: string; sections: string[] }[],
) {
  const classNames = new Set(affected.map((entry) => entry.className));
  const sectionMap = new Map<string, Set<string>>();
  for (const entry of affected) {
    for (const section of entry.sections) {
      const key = `${entry.className}::${section}`;
      const set = sectionMap.get(key) ?? new Set<string>();
      set.add(section);
      sectionMap.set(key, set);
    }
  }

  const rows: {
    id: number;
    personType: string;
    personName: string;
    className: string;
    sectionName: string;
    unitDate: string;
    action: "Marked Holiday" | "Kept Working Day" | "Kept Finalized";
    note: string;
  }[] = [];

  for (const unit of units) {
    if (unit.unitDate < draft.startsOn || unit.unitDate > draft.endsOn) continue;
    if (draft.campus && unit.personType === "Student" && !classNames.has(unit.className)) continue;
    if (draft.audience === "Staff" && unit.personType !== "Staff") continue;
    if (draft.audience !== "Staff" && unit.personType !== "Student") continue;
    if (draft.audience === "Class" || draft.audience === "Section") {
      const key = `${unit.className}::${unit.sectionName}`;
      if (!sectionMap.has(key)) continue;
    }

    if (unit.finalized) {
      rows.push({
        id: unit.id,
        personType: unit.personType,
        personName: unit.personName,
        className: unit.className,
        sectionName: unit.sectionName,
        unitDate: unit.unitDate,
        action: "Kept Finalized",
        note: "Attendance was already finalized for this unit. It was not changed.",
      });
      continue;
    }

    if (draft.workingDayOverride) {
      rows.push({
        id: unit.id,
        personType: unit.personType,
        personName: unit.personName,
        className: unit.className,
        sectionName: unit.sectionName,
        unitDate: unit.unitDate,
        action: "Kept Working Day",
        note: "The working-day override keeps this unit in the schedule.",
      });
      continue;
    }

    rows.push({
      id: unit.id,
      personType: unit.personType,
      personName: unit.personName,
      className: unit.className,
      sectionName: unit.sectionName,
      unitDate: unit.unitDate,
      action: "Marked Holiday",
      note: "Removed from the scheduled days.",
    });
  }

  const summary = {
    total: rows.length,
    markedHoliday: rows.filter((row) => row.action === "Marked Holiday").length,
    keptWorkingDay: rows.filter((row) => row.action === "Kept Working Day").length,
    keptFinalized: rows.filter((row) => row.action === "Kept Finalized").length,
  };

  return { rows, summary };
}

/**
 * Who hears about this event.
 *
 * The counts come from the live school data, so the preview is a real
 * number and not an estimate.
 */
export function notificationPreview(
  draft: EventDraft,
  people: { students: number; parents: number; staff: number; classes: number; sections: number },
) {
  const title = draft.notificationTitle.trim() || draft.title.trim();
  const body =
    draft.notificationBody.trim() ||
    (draft.allDay
      ? `${draft.title} - ${draft.startsOn}${draft.endsOn !== draft.startsOn ? ` to ${draft.endsOn}` : ""}`
      : `${draft.title} - ${draft.startsOn} ${draft.startTime}`);

  let recipients = 0;
  const channels: string[] = ["App"];
  if (draft.audience === "All" || draft.audience === "Students") recipients += people.students;
  if (draft.audience === "All" || draft.audience === "Parents") recipients += people.parents;
  if (draft.audience === "All" || draft.audience === "Staff") recipients += people.staff;
  if (draft.audience === "Class" || draft.audience === "Section") recipients = people.students;

  if (recipients > 0 && people.parents > 0) channels.push("SMS");

  return { title, body, recipients, channels, audience: draft.audience };
}

/** "Holiday" reads better as a chip colour than as a raw string. */
export const EVENT_TYPE_TONE: Record<string, string> = {
  Holiday: "red",
  Exam: "purple",
  Meeting: "blue",
  Activity: "green",
};

export const STATUS_TONE: Record<string, string> = {
  Draft: "gray",
  Approved: "orange",
  Published: "green",
  Cancelled: "red",
};

/** Wraps fetch so every caller surfaces the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
