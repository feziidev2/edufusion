/**
 * Student Info Reports (PRD module 04, Student Info Reports) — shared catalog.
 * Safe to import from both client components and API routes (no server deps).
 *
 * Three rules drive the whole design:
 *   1. Every report has a fixed column catalog so the column selector, the
 *      masking pass and the CSV export all read from ONE definition. A column
 *      can never be masked on screen but exported in clear.
 *   2. Sensitive identifiers (date of birth, guardian mobile, CNIC) carry a
 *      `sensitive` flag. Masking is applied by the server on every response,
 *      so a hidden column cannot leak by being added back to the selector.
 *   3. Export is a separate permission from viewing — a staff member can read
 *      a masked report but cannot write unmasked data to a file.
 */

export const REPORT_TYPES = [
  "class-roster",
  "guardian-contacts",
  "demographics",
  "enrollment-changes",
  "document-gaps",
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_LABELS: Record<ReportType, string> = {
  "class-roster": "Class Roster",
  "guardian-contacts": "Guardian Contact List",
  demographics: "Demographics",
  "enrollment-changes": "Enrollment Changes",
  "document-gaps": "Document Gaps",
};

export const isReportType = (value: unknown): value is ReportType =>
  typeof value === "string" && (REPORT_TYPES as readonly string[]).includes(value);

/** How aggressively an identifier is hidden. */
export type MaskLevel = "full" | "partial" | "none";

export type Column = {
  key: string;
  label: string;
  sensitive?: boolean;
  /** Grouping for the column picker. */
  group: "Identity" | "Academic" | "Guardian" | "Record";
};

export const COLUMNS: Record<ReportType, Column[]> = {
  "class-roster": [
    { key: "admissionNo", label: "Admission No", group: "Identity" },
    { key: "name", label: "Student Name", group: "Identity" },
    { key: "dateOfBirth", label: "Date of Birth", sensitive: true, group: "Identity" },
    { key: "gender", label: "Gender", group: "Identity" },
    { key: "campus", label: "Campus", group: "Academic" },
    { key: "sessionName", label: "Session", group: "Academic" },
    { key: "className", label: "Class", group: "Academic" },
    { key: "section", label: "Section", group: "Academic" },
    { key: "rollNumber", label: "Roll No", group: "Academic" },
    { key: "guardianName", label: "Guardian", group: "Guardian" },
    { key: "guardianMobile", label: "Guardian Mobile", sensitive: true, group: "Guardian" },
    { key: "status", label: "Status", group: "Record" },
  ],
  "guardian-contacts": [
    { key: "admissionNo", label: "Admission No", group: "Identity" },
    { key: "name", label: "Student Name", group: "Identity" },
    { key: "className", label: "Class", group: "Academic" },
    { key: "guardianName", label: "Guardian Name", group: "Guardian" },
    { key: "relation", label: "Relation", group: "Guardian" },
    { key: "guardianMobile", label: "Guardian Mobile", sensitive: true, group: "Guardian" },
    { key: "guardianEmail", label: "Guardian Email", sensitive: true, group: "Guardian" },
    { key: "parentAccountStatus", label: "Portal Access", group: "Guardian" },
    { key: "smsOptOut", label: "Opted Out", group: "Record" },
  ],
  demographics: [
    { key: "className", label: "Class", group: "Academic" },
    { key: "section", label: "Section", group: "Academic" },
    { key: "total", label: "Total", group: "Record" },
    { key: "male", label: "Male", group: "Record" },
    { key: "female", label: "Female", group: "Record" },
    { key: "other", label: "Other", group: "Record" },
    { key: "age0to5", label: "0-5", group: "Record" },
    { key: "age6to10", label: "6-10", group: "Record" },
    { key: "age11to15", label: "11-15", group: "Record" },
    { key: "age16plus", label: "16+", group: "Record" },
  ],
  "enrollment-changes": [
    { key: "admissionNo", label: "Admission No", group: "Identity" },
    { key: "name", label: "Student Name", group: "Identity" },
    { key: "sessionName", label: "Session", group: "Academic" },
    { key: "className", label: "Class", group: "Academic" },
    { key: "section", label: "Section", group: "Academic" },
    { key: "rollNumber", label: "Roll No", group: "Academic" },
    { key: "enrollmentStatus", label: "Enrollment Status", group: "Record" },
    { key: "createdAt", label: "Recorded On", group: "Record" },
  ],
  "document-gaps": [
    { key: "admissionNo", label: "Admission No", group: "Identity" },
    { key: "name", label: "Student Name", group: "Identity" },
    { key: "className", label: "Class", group: "Academic" },
    { key: "admissionStatus", label: "Admission Status", group: "Record" },
    { key: "documentsComplete", label: "Docs Complete", group: "Record" },
    { key: "missingDocs", label: "Missing / Pending", group: "Record" },
    { key: "admissionNoRef", label: "Application No", group: "Record" },
  ],
};

export const DEFAULT_COLUMNS: Record<ReportType, string[]> = {
  "class-roster": ["admissionNo", "name", "className", "section", "rollNumber", "guardianName", "status"],
  "guardian-contacts": ["admissionNo", "name", "className", "guardianName", "guardianMobile", "smsOptOut"],
  demographics: ["className", "section", "total", "male", "female", "other"],
  "enrollment-changes": ["admissionNo", "name", "sessionName", "className", "section", "enrollmentStatus"],
  "document-gaps": ["admissionNo", "name", "className", "admissionStatus", "missingDocs"],
};

export const SENSITIVE_COLUMNS = new Set(
  Object.values(COLUMNS).flat().filter((column) => column.sensitive).map((column) => column.key),
);

/** Setting keys that govern permissions and masking. */
export const SETTINGS = {
  exportPermission: "student_report_export_permission",
  maskLevel: "student_report_masking",
} as const;

/** Roles allowed to export. `all` lets everyone; otherwise a role name. */
export const EXPORT_ROLES = ["admin", "staff", "all"] as const;

export const MASK_LEVELS = ["full", "partial", "none"] as const;

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

/**
 * Masks one value for display. The server applies this to every sensitive
 * column it returns, so the mask cannot be bypassed from the client.
 */
export function maskValue(key: string, value: string, level: MaskLevel): string {
  if (level === "none") return value;
  if (!value) return "";

  if (key === "dateOfBirth") {
    if (level === "full") return "••••-••-••";
    // partial: keep the year, the year carries most of the identifying weight
    // but is far less precise than a full birth date.
    return value.slice(0, 4) + "-••-••";
  }

  if (key === "guardianEmail" || key === "parentAccountStatus") {
    if (level === "full") return "••••";
    const at = value.indexOf("@");
    if (at > 0) {
      const local = value.slice(0, at);
      const domain = value.slice(at + 1);
      const head = local.slice(0, 1);
      return `${head}${"•".repeat(Math.max(3, local.length - 1))}@${domain}`;
    }
    return "••••";
  }

  // Phone numbers.
  const digits = value.replace(/\D/g, "");
  if (level === "full") return digits.length > 2 ? `••• ••• ••${digits.slice(-2)}` : "•••";
  // partial: keep the last 4.
  return digits.length > 4 ? `••• •••${digits.slice(-4)}` : value;
}

/** Age on a reference date, or null when the DOB is unusable. */
export function ageOn(dateOfBirth: string, reference: Date): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOfBirth);
  if (!match) return null;
  const year = Number(match[1]);
  if (year < 1900 || year > reference.getFullYear()) return null;
  let age = reference.getFullYear() - year;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hadBirthday =
    month < reference.getMonth() + 1 ||
    (month === reference.getMonth() + 1 && day <= reference.getDate());
  if (!hadBirthday) age -= 1;
  return age >= 0 && age < 120 ? age : null;
}

/** Age buckets used by the demographics report. */
export const AGE_BUCKETS = [
  { key: "age0to5", label: "0-5", test: (age: number) => age <= 5 },
  { key: "age6to10", label: "6-10", test: (age: number) => age > 5 && age <= 10 },
  { key: "age11to15", label: "11-15", test: (age: number) => age > 10 && age <= 15 },
  { key: "age16plus", label: "16+", test: (age: number) => age > 15 },
] as const;

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
