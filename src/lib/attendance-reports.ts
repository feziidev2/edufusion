/**
 * Attendance Reports (PRD module 13, reporting half) - shared rules.
 *
 * Safe to import from both the screen and the API route.
 *
 * WHY A SHARED MODULE
 *
 * The instruction behind this screen is short but precise:
 *
 *   "Attendance percentage = policycounted attended units / scheduled
 *    eligible units; leave/half-day treatment report par stated ho.
 *    Raw punches aur finalized attendance alag views hon."
 *
 * Three rules follow from it, and all three have to be true in the API and
 * on the screen at the same time, so they live here once:
 *
 *   1. The percentage is COUNTED UNITS over ELIGIBLE UNITS. A unit that was
 *      never marked is not an absence, so by default it leaves the
 *      denominator instead of dragging the number down.
 *   2. Leave, half day, field duty and unmarked each have a stated
 *      treatment. The report prints the treatment, so the number can be
 *      defended instead of merely believed.
 *   3. Raw punches and finalized attendance are different things. A punch is
 *      evidence that something happened; a finalized record is the settled
 *      attendance. They are read from different tables and shown in
 *      different views. A punch is never counted as attendance on its own.
 *
 * `creditFor` is the single place where a status becomes a number. The API
 * uses it to build the percentage; the screen uses it to explain the
 * percentage. If the two ever disagree, the report would be lying.
 */

export const REPORT_TYPES = [
  { key: "register", label: "Daily Register", hint: "Every unit of one day with its settled status." },
  { key: "percentage", label: "Monthly Percentage", hint: "Counted units over eligible units, per person and per month." },
  { key: "late", label: "Late Arrivals", hint: "Arrivals after the policy grace window." },
  { key: "missing", label: "Missing Punches", hint: "A punch gap. Not an absence." },
  { key: "staff-hours", label: "Staff Hours", hint: "Worked hours, late minutes and overtime per staff member." },
  { key: "conflicts", label: "Source Conflicts", hint: "Where two sources disagree about the same unit." },
  { key: "finalized", label: "Finalized Attendance", hint: "Settled attendance records only." },
  { key: "punches", label: "Raw Punches", hint: "Raw device events. Evidence, not attendance." },
] as const;

export type ReportKey = (typeof REPORT_TYPES)[number]["key"];

export const RECORD_STATUSES = [
  "Present",
  "Absent",
  "Late",
  "Approved Leave",
  "Half Day",
  "Field Duty",
  "Unmarked",
] as const;

export type RecordStatus = (typeof RECORD_STATUSES)[number];

export const RECORD_SOURCES = ["Manual", "Barcode", "Biometric", "Facial", "Import", "Correction"] as const;
export type RecordSource = (typeof RECORD_SOURCES)[number];

export const PUNCH_QUALITIES = ["Accepted", "Duplicate", "Out Of Order", "Unmatched", "Rejected"] as const;

export type PersonType = "Student" | "Staff";

/** How an approved leave changes the denominator. */
export type LeaveTreatment = "ExcludeFromDenominator" | "CountAsAttended" | "CountAsAbsent";

/** What a half day is worth. */
export type HalfDayTreatment = "CountAsAttended" | "CountAsHalf" | "CountAsAbsent" | "ExcludeFromDenominator";

/** What an unmarked unit means. Unmarked is NOT absent by default. */
export type UnmarkedTreatment = "ExcludeFromDenominator" | "CountAsAbsent";

/** How field duty is treated. */
export type FieldDutyTreatment = "CountAsAttended" | "CountAsHalf" | "ExcludeFromDenominator";

export type Policy = {
  id: number;
  name: string;
  personType: PersonType;
  scopeKind: string;
  scopeValue: string;
  lateGraceMinutes: number;
  fullDayMinutes: number;
  halfDayThresholdMinutes: number;
  breakMinutes: number;
  leaveTreatment: LeaveTreatment;
  halfDayTreatment: HalfDayTreatment;
  unmarkedTreatment: UnmarkedTreatment;
  fieldDutyTreatment: FieldDutyTreatment;
};

/**
 * The treatment statements, written the way they are printed on the report.
 *
 * A reader must be able to reconstruct the percentage from this text and the
 * numbers in the table. Anything that cannot be stated in a sentence is not a
 * treatment, it is a hidden rule.
 */
export function treatmentStatements(policy: Policy): string[] {
  const leave: Record<LeaveTreatment, string> = {
    ExcludeFromDenominator: "Approved leave is removed from the eligible units and is never counted as an absence.",
    CountAsAttended: "Approved leave counts as attended units.",
    CountAsAbsent: "Approved leave counts as absent units.",
  };
  const half: Record<HalfDayTreatment, string> = {
    CountAsAttended: "A half day counts as a full attended unit.",
    CountAsHalf: "A half day counts as 0.5 attended unit.",
    CountAsAbsent: "A half day counts as absent.",
    ExcludeFromDenominator: "A half day is removed from the eligible units.",
  };
  const unmarked: Record<UnmarkedTreatment, string> = {
    ExcludeFromDenominator: "An unmarked unit is not an absence: it is removed from the eligible units until it is marked.",
    CountAsAbsent: "An unmarked unit counts as an absence.",
  };
  const fieldDuty: Record<FieldDutyTreatment, string> = {
    CountAsAttended: "Field duty counts as a full attended unit.",
    CountAsHalf: "Field duty counts as 0.5 attended unit.",
    ExcludeFromDenominator: "Field duty is removed from the eligible units.",
  };

  return [
    `Percentage = policy-counted attended units / scheduled eligible units.`,
    leave[policy.leaveTreatment],
    half[policy.halfDayTreatment],
    unmarked[policy.unmarkedTreatment],
    fieldDuty[policy.fieldDutyTreatment],
    `Late = arrival after the scheduled start plus ${policy.lateGraceMinutes} minute grace.`,
    `Policy in force: ${policy.name} (${policy.personType}, ${policy.scopeKind === "Global" ? "all campuses" : `${policy.scopeKind}: ${policy.scopeValue}`}).`,
  ];
}

/**
 * How a settled status turns into a number.
 *
 * `counted` is the attended weight the status contributes.
 * `inDenominator` says whether the unit still belongs to the eligible units.
 *
 * A unit that is neither counted nor in the denominator is simply not
 * evidence about this person, and a percentage should not pretend it is.
 */
export function creditFor(
  status: string,
  policy: Pick<
    Policy,
    "leaveTreatment" | "halfDayTreatment" | "unmarkedTreatment" | "fieldDutyTreatment"
  >,
): { counted: number; inDenominator: boolean } {
  switch (status) {
    case "Present":
    case "Late":
      return { counted: 1, inDenominator: true };
    case "Field Duty":
      if (policy.fieldDutyTreatment === "CountAsHalf") return { counted: 0.5, inDenominator: true };
      if (policy.fieldDutyTreatment === "ExcludeFromDenominator") return { counted: 0, inDenominator: false };
      return { counted: 1, inDenominator: true };
    case "Approved Leave":
      if (policy.leaveTreatment === "CountAsAttended") return { counted: 1, inDenominator: true };
      if (policy.leaveTreatment === "CountAsAbsent") return { counted: 0, inDenominator: true };
      return { counted: 0, inDenominator: false };
    case "Half Day":
      if (policy.halfDayTreatment === "CountAsAttended") return { counted: 1, inDenominator: true };
      if (policy.halfDayTreatment === "CountAsHalf") return { counted: 0.5, inDenominator: true };
      if (policy.halfDayTreatment === "CountAsAbsent") return { counted: 0, inDenominator: true };
      return { counted: 0, inDenominator: false };
    case "Absent":
      return { counted: 0, inDenominator: true };
    case "Unmarked":
    default:
      // The default is the one the PRD cares about: unmarked is not absent.
      if (policy.unmarkedTreatment === "CountAsAbsent") return { counted: 0, inDenominator: true };
      return { counted: 0, inDenominator: false };
  }
}

/** Percentage, rounded to one decimal. Zero eligible units means no percentage, not 0%. */
export function percentage(counted: number, eligible: number): number | null {
  if (!eligible) return null;
  return Math.round((counted / eligible) * 1000) / 10;
}

/** 92.5 -> "92.5%", null -> "-". */
export function formatPercentage(value: number | null): string {
  if (value === null || value === undefined) return "-";
  return `${value}%`;
}

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

/** "2026-10" for a YYYY-MM-DD string. */
export const monthKey = (value: string): string => (value.length >= 7 ? value.slice(0, 7) : value);

/** "Oct 2026" for a YYYY-MM-DD string. */
export function monthLabel(value: string): string {
  if (value.length < 7) return value;
  const [year, month] = value.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const index = Number(month) - 1;
  if (Number.isNaN(index) || index < 0 || index > 11) return value;
  return `${names[index]} ${year}`;
}

/** Minutes -> "7h 30m". */
export function formatMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${Math.floor(safe / 60)}h ${String(safe % 60).padStart(2, "0")}m`;
}

/** Minutes -> "1h 30m" without the zero minutes when the hour part is zero. */
export function formatHours(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const rest = safe % 60;
  if (!hours) return `${rest}m`;
  if (!rest) return `${hours}h`;
  return `${hours}h ${rest}m`;
}

/** Status chip colour, shared by the screen and the CSV legend. */
export const STATUS_TONE: Record<string, string> = {
  Present: "green",
  Late: "orange",
  Absent: "red",
  "Approved Leave": "purple",
  "Half Day": "blue",
  "Field Duty": "teal",
  Unmarked: "gray",
};

export const SOURCE_TONE: Record<string, string> = {
  Manual: "blue",
  Barcode: "teal",
  Biometric: "purple",
  Facial: "orange",
  Import: "gray",
  Correction: "red",
};

/** Wraps fetch so every caller surfaces the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
