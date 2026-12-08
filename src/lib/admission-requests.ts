/**
 * Admission Requests (PRD module 03) — shared constants and small helpers.
 * Safe to import from both client components and API routes (no server deps).
 */

/** Status machine. Approved and Rejected are terminal. */
export const REQUEST_STATUSES = [
  "New",
  "Under Review",
  "Assessment Scheduled",
  "Changes Requested",
  "Approved",
  "Rejected",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** Statuses still waiting on an officer decision — drives the dynamic menu badge. */
export const PENDING_STATUSES: RequestStatus[] = ["New", "Under Review", "Assessment Scheduled", "Changes Requested"];

/** Terminal statuses can no longer be acted on. */
export const TERMINAL_STATUSES: RequestStatus[] = ["Approved", "Rejected"];

export const REQUEST_SOURCES = ["Public Form", "Parent Portal", "Walk-In", "Referral", "Phone", "Other"];

export const GUARDIAN_RELATIONS = ["Father", "Mother", "Guardian", "Other"];

/** Document types an officer verifies during request review (PRD step 2). */
export const REQUEST_DOC_TYPES = [
  "Birth Certificate / B-Form",
  "Student Photo",
  "Parent / Guardian ID",
  "Previous Result Card",
  "Leaving Certificate",
  "Other Attachment",
];

export type RequestDocument = {
  id: number;
  docType: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  verification: string;
  reviewedBy: string | null;
  reviewNote: string | null;
  uploadedAt: string;
};

export const isRequestStatus = (value: unknown): value is RequestStatus =>
  typeof value === "string" && (REQUEST_STATUSES as readonly string[]).includes(value);

export const isTerminal = (status: string) => TERMINAL_STATUSES.includes(status as RequestStatus);

/** Trimmed string coercion with a length cap. */
export const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** yyyy-mm-dd or null — rejects partial/garbage dates before they reach MySQL. */
export const isoDate = (value: unknown): string | null => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null;
};

/** yyyy-mm-dd or null, with time (for the assessment date-time input). */
export const isoDateTime = (value: unknown): string | null => {
  const clean = text(value, 16);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(clean) ? clean.replace("T", " ") : null;
};

/** The API aliases columns to camelCase in SQL; this normalizes the row. */
export const presentRequest = (row: Record<string, unknown>) => ({
  id: Number(row.id),
  requestNo: String(row.requestNo ?? ""),
  status: String(row.status ?? "New"),
  studentName: String(row.studentName ?? ""),
  dateOfBirth: row.dateOfBirth ? String(row.dateOfBirth).slice(0, 10) : "",
  gender: String(row.gender ?? ""),
  desiredClass: String(row.desiredClass ?? ""),
  campus: String(row.campus ?? ""),
  previousSchool: String(row.previousSchool ?? ""),
  guardianName: String(row.guardianName ?? ""),
  guardianRelation: String(row.guardianRelation ?? "Guardian"),
  guardianMobile: String(row.guardianMobile ?? ""),
  guardianEmail: String(row.guardianEmail ?? ""),
  address: String(row.address ?? ""),
  source: String(row.source ?? "Walk-In"),
  reviewer: String(row.reviewer ?? ""),
  assessmentDate: row.assessmentDate ? String(row.assessmentDate).slice(0, 16).replace(" ", "T") : "",
  internalNote: String(row.internalNote ?? ""),
  parentNote: String(row.parentNote ?? ""),
  decisionReason: String(row.decisionReason ?? ""),
  applicationId: row.applicationId ? Number(row.applicationId) : null,
  applicationNo: String(row.applicationNo ?? ""),
  createdBy: String(row.createdBy ?? ""),
  createdAt: String(row.createdAt ?? ""),
});

export type PresentedRequest = ReturnType<typeof presentRequest>;

export const REQUEST_SELECT_COLUMNS = `
  id,
  request_no AS requestNo,
  status,
  student_name AS studentName,
  DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS dateOfBirth,
  gender,
  desired_class AS desiredClass,
  campus,
  previous_school AS previousSchool,
  guardian_name AS guardianName,
  guardian_relation AS guardianRelation,
  guardian_mobile AS guardianMobile,
  guardian_email AS guardianEmail,
  address,
  source,
  reviewer,
  DATE_FORMAT(assessment_date, '%Y-%m-%dT%H:%i') AS assessmentDate,
  internal_note AS internalNote,
  parent_note AS parentNote,
  decision_reason AS decisionReason,
  application_id AS applicationId,
  application_no AS applicationNo,
  created_by AS createdBy,
  DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
`;

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
