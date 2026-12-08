/**
 * Student Information (PRD module 04) — shared constants and edit rules.
 * Safe to import from both client components and API routes (no server deps).
 *
 * This file encodes the PRD's edit policy in one place so the UI cannot offer
 * an edit the API would refuse:
 *   - routine fields can be edited inline;
 *   - identity fields (DOB, B-Form, admission number) need a reason + approval;
 *   - class / section / roll live on the enrollment and must go through the
 *     dedicated promotion or transfer flow, never a profile edit;
 *   - the fee plan is owned by admissions and is not editable here at all;
 *   - deactivation needs an effective date and a reason, and never deletes the
 *     student, so fees/attendance/results history survives.
 */

/** students.status enum, plus the friendly label the list shows. */
export const STUDENT_STATUSES = ["Active", "Inactive", "On Leave", "Transferred", "Dropped", "Alumni"] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

export const STATUS_LABELS: Record<StudentStatus, string> = {
  Active: "Active",
  Inactive: "Inactive",
  "On Leave": "On Leave",
  Transferred: "Left",
  Dropped: "Left",
  Alumni: "Alumni",
};

/** The three buckets the list groups by (PRD: Active / Inactive / Left). */
export const STATUS_GROUPS = ["Active", "Inactive", "Left"] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

/** Statuses that count as still enrolled. */
export const ENROLLED_STATUSES: StudentStatus[] = ["Active", "On Leave"];

export const groupForStatus = (status: string): StatusGroup => {
  if (status === "Active" || status === "On Leave") return "Active";
  if (status === "Inactive") return "Inactive";
  return "Left";
};

/**
 * Routine profile fields. Each entry is `column: label`; the API writes only
 * these columns for `action: "update"`, ignoring anything else in the payload.
 */
export const EDITABLE_FIELDS: Record<string, string> = {
  guardian_name: "Guardian name",
  guardian_mobile: "Guardian mobile",
  address: "Address",
  city: "City",
  blood_group: "Blood group",
  nationality: "Nationality",
  religion: "Religion",
  previous_school: "Previous school",
  medical_conditions: "Medical conditions",
  assistance_notes: "Assistance notes",
};

/**
 * Identity fields: changing one of these alters who the student is, so the API
 * refuses them unless a reason is supplied, and records old + new + actor.
 */
export const SENSITIVE_FIELDS: Record<string, string> = {
  date_of_birth: "Date of birth",
  birth_certificate_no: "Birth certificate / B-Form number",
  admission_no: "Admission number",
};

/**
 * Columns deliberately NOT editable from the profile screen. Class and section
 * belong to the enrollment row and change only via promotion / transfer.
 */
export const LOCKED_FIELDS: Record<string, string> = {
  grade: "Class",
  section: "Section",
  roll_number: "Roll number",
  campus: "Campus",
  family_code: "Family code",
  full_name: "Student name",
};

export const LOCKED_REASON =
  "Class, section and roll number belong to the enrollment record — use Student Promotion or Student Transfer so the history stays intact.";

export const LOCKED_NAME_REASON =
  "The student name is set at admission. Correcting a spelling goes through the admission record so the original stays auditable.";

export const FEE_PLAN_NOTE =
  "The fee plan belongs to the admission application — change it from the admission record so invoices and ledgers stay reconciled.";

/** Profile tabs, in the order the PRD lists them. */
export const PROFILE_TABS = [
  { id: "personal", label: "Personal" },
  { id: "family", label: "Family" },
  { id: "enrollments", label: "Enrollment History" },
  { id: "documents", label: "Documents" },
  { id: "fees", label: "Fees" },
  { id: "attendance", label: "Attendance" },
  { id: "results", label: "Results" },
  { id: "lms", label: "Homework / LMS" },
  { id: "behavior", label: "Behavior" },
  { id: "transport", label: "Transport" },
  { id: "activity", label: "Activity Log" },
] as const;

export type ProfileTab = (typeof PROFILE_TABS)[number]["id"];

/**
 * Tabs whose backing module does not exist yet. The screen says so plainly
 * instead of showing invented rows — an empty Attendance tab must not be
 * mistaken for "this student was never marked".
 */
export const PENDING_TABS: Record<string, string> = {
  attendance: "Attendance records appear here once the Attendance module is connected.",
  results: "Exam results appear here once the Test & Exam module is connected.",
  lms: "Homework and study material appear here once the LMS module is connected.",
  behavior: "Behaviour incidents appear here once the behaviour module is connected.",
  transport: "Vehicle and route assignments appear here once the Transport module is connected.",
};

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** yyyy-mm-dd or null — rejects partial/garbage dates before they reach MySQL. */
export const isoDate = (value: unknown): string | null => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null;
};

/** A mobile is only accepted when it could actually be dialled. */
export const isDialable = (value: unknown) => text(value, 30).replace(/\D/g, "").length >= 7;

export const isStudentStatus = (value: unknown): value is StudentStatus =>
  typeof value === "string" && (STUDENT_STATUSES as readonly string[]).includes(value);

/**
 * Class ladder used by Student Promotion (PRD module 04). The early years have
 * no number, so they are listed explicitly — without this "Nursery" would
 * promote to "Nursery" because there is no digit to increment.
 */
export const CLASS_LADDER = [
  "Playgroup", "Nursery", "Kindergarten",
  "Grade 1", "Grade 2", "Grade 3", "Grade 4", "Grade 5", "Grade 6",
  "Grade 7", "Grade 8", "Grade 9", "Grade 10", "Grade 11", "Grade 12",
];

/** "Grade 3" -> "Grade 4", "Nursery" -> "Kindergarten", "Grade 12" -> "Alumni". */
export function nextGrade(grade: string | undefined | null): string {
  const clean = String(grade ?? "").trim();
  if (!clean) return "—";

  const at = CLASS_LADDER.findIndex((name) => name.toLowerCase() === clean.toLowerCase());
  if (at >= 0) return at === CLASS_LADDER.length - 1 ? "Alumni" : CLASS_LADDER[at + 1];

  // Unlisted label (e.g. a custom class): fall back to the number in the name.
  const number = Number(clean.match(/\d+/)?.[0] ?? 0);
  if (!number) return clean;
  return number >= 12 ? "Alumni" : `Grade ${number + 1}`;
}

export type PresentedStudent = {
  admissionNo: string;
  name: string;
  photo: string;
  className: string;
  section: string;
  campus: string;
  rollNumber: string;
  session: string;
  status: StudentStatus;
  statusLabel: string;
  statusGroup: StatusGroup;
  primaryContact: string;
  guardianMobile: string;
  dateOfBirth: string;
  gender: string;
};

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
