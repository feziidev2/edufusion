/**
 * Student Birthdays (PRD module 04, Student Birthdays) — shared helpers.
 * Safe to import from both client components and API routes (no server deps).
 *
 * Encodes the PRD rules in one place so the UI cannot offer something the API
 * would refuse:
 *   - birthdays come from the DOB, matched on month/day across every year;
 *   - a DOB with a missing or impossible year is an ERROR, not a birthday;
 *   - age and guardian contact are restricted views, off by default for
 *     non-admin roles;
 *   - one greeting per student per birthday year, enforced in the database;
 *   - automated messages never send unless the school opted in.
 */
export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

export type Channel = "SMS" | "WhatsApp" | "Card";
export const CHANNELS: Channel[] = ["SMS", "WhatsApp", "Card"];

/** The whole month is a valid selection; a missing month means "the whole year". */
export const ALL_MONTHS = "All";

/** Why a student could not be listed as a birthday. */
export const DOB_ERROR_REASONS = [
  "Date of birth is not recorded",
  "Year is missing or outside 1900-current year",
  "Month or day is invalid",
] as const;

/** Setting keys read from school_settings — automated sends follow these. */
export const BIRTHDAY_SETTINGS = {
  autoGreeting: "birthday_auto_greeting",
  template: "birthday_greeting_template",
  leadDays: "birthday_greeting_lead_days",
  showGuardianContact: "birthday_show_guardian_contact",
  showAge: "birthday_show_age",
} as const;

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

export const pad2 = (value: number) => String(value).padStart(2, "0");

/** yyyy-mm-dd for the nth day of a month. */
export const dateFor = (year: number, month: number, day: number) =>
  `${year}-${pad2(month)}-${pad2(day)}`;

export type BirthdayRow = {
  admissionNo: string;
  name: string;
  /** yyyy-mm-dd, or "" when the stored DOB is unusable. */
  dateOfBirth: string;
  /** "14 October" style label for the card / print. */
  birthdayLabel: string;
  /** null when the age cannot be trusted. */
  age: number | null;
  className: string;
  section: string;
  campus: string;
  guardianName: string;
  /** "" when masked by the restricted view. */
  guardianMobile: string;
  guardianMobileMasked: boolean;
  guardianOptOut: boolean;
  /** Already greeted this birthday year? */
  greeted: boolean;
  greetingStatus: string;
};

export type DobError = {
  admissionNo: string;
  name: string;
  className: string;
  campus: string;
  storedDob: string;
  reason: string;
};

/**
 * Age on the birthday. Uses the birthday's own year, so a list for "October"
 * always reports the age the student turns this year — never next year's.
 */
export function computeAge(dateOfBirth: string, onYear: number): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOfBirth);
  if (!match) return null;
  const year = Number(match[1]);
  const age = onYear - year;
  if (!Number.isFinite(age) || age < 0 || age > 120) return null;
  return age;
}

/** True when the stored DOB can be trusted to build a birthday list from. */
export function dobProblem(dateOfBirth: unknown, now = new Date()): string | null {
  const raw = text(dateOfBirth, 10);
  if (!raw) return DOB_ERROR_REASONS[0];
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return DOB_ERROR_REASONS[2];
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || year < 1900 || year > now.getFullYear()) return DOB_ERROR_REASONS[1];
  if (month < 1 || month > 12 || day < 1 || day > 31) return DOB_ERROR_REASONS[2];
  return null;
}

/** Masks a mobile so a restricted viewer sees only the last two digits. */
export function maskMobile(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (!digits) return "";
  return `••• ••• ${digits.slice(-2)}`;
}

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
