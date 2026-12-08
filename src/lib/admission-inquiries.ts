/**
 * Admission Inquiries (PRD module 03) — shared constants and helpers.
 * Safe to import from both client components and API routes (no server deps).
 */

/**
 * Stage machine, in the order the PRD defines it:
 * New > Contacted > Visit Scheduled > Assessment > Application Started > Converted.
 * "Not Interested" and "Closed" are the two terminal exits.
 */
export const INQUIRY_STAGES = [
  "New",
  "Contacted",
  "Visit Scheduled",
  "Assessment",
  "Application Started",
  "Converted",
] as const;
export type InquiryStage = (typeof INQUIRY_STAGES)[number];

export const EXIT_STAGES = ["Not Interested", "Closed"] as const;
export type ExitStage = (typeof EXIT_STAGES)[number];

export type InquiryStatus = InquiryStage | ExitStage;

export const ALL_INQUIRY_STATUSES: InquiryStatus[] = [...INQUIRY_STAGES, ...EXIT_STAGES];

/** Stages still being worked — drive the dynamic menu badge and dashboard. */
export const OPEN_INQUIRY_STATUSES: InquiryStatus[] = [
  "New",
  "Contacted",
  "Visit Scheduled",
  "Assessment",
  "Application Started",
];

/** No further action is possible once an inquiry reaches one of these. */
export const TERMINAL_INQUIRY_STATUSES: InquiryStatus[] = ["Converted", "Not Interested", "Closed"];

/**
 * PRD 03.3: "Converted ka matlab student active hona ho; sirf application
 * create karne par converted na count karein."
 *
 * So an officer can never set Converted directly — creating an application
 * only reaches 'Application Started'. Converted is applied later by
 * syncConvertedInquiries() once the linked application is actually Active.
 */
export const OFFICER_SETTABLE_STAGES: InquiryStatus[] = [
  "New",
  "Contacted",
  "Visit Scheduled",
  "Assessment",
  "Not Interested",
  "Closed",
];

export const INQUIRY_SOURCES = [
  "Walk-In",
  "Phone Call",
  "Website Form",
  "Referral",
  "Social Media",
  "Advertisement",
  "Open House",
  "Other",
];

export const CONTACT_CHANNELS = ["Call", "SMS", "WhatsApp", "Email"];

export const CONTACT_METHODS = ["Call", "Visit", "Meeting"];

export const isInquiryStatus = (value: unknown): value is InquiryStatus =>
  typeof value === "string" && (ALL_INQUIRY_STATUSES as readonly string[]).includes(value);

export const isTerminal = (status: string) =>
  TERMINAL_INQUIRY_STATUSES.includes(status as InquiryStatus);

/** Trimmed string coercion with a length cap. */
export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** yyyy-mm-dd or null — rejects partial/garbage dates before they reach MySQL. */
export const isoDate = (value: unknown): string | null => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null;
};

/** yyyy-mm-ddTHH:mm (from datetime-local) or yyyy-mm-dd HH:mm, normalized to a DATETIME string. */
export const isoDateTime = (value: unknown): string | null => {
  const clean = text(value, 19);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(clean)) return clean.replace("T", " ");
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(clean)) return clean;
  return null;
};

/**
 * Mobile normalization used for de-duplication and opt-out matching.
 * Keeps digits only, so "+92 300-1234567", "03001234567" and "923001234567"
 * all collapse onto the same key.
 */
export const mobileKey = (value: unknown) => text(value, 30).replace(/\D/g, "");

/** True when a value looks like a dialable number rather than a stub. */
export const isDialable = (value: unknown) => mobileKey(value).length >= 7;

export const presentInquiry = (row: Record<string, unknown>) => ({
  id: Number(row.id),
  inquiryNo: String(row.inquiryNo ?? ""),
  contactName: String(row.contactName ?? ""),
  mobile: String(row.mobile ?? ""),
  studentName: String(row.studentName ?? ""),
  desiredClass: String(row.desiredClass ?? ""),
  campus: String(row.campus ?? ""),
  source: String(row.source ?? "Walk-In"),
  email: String(row.email ?? ""),
  preferredChannel: String(row.preferredChannel ?? "Call"),
  assignedOfficer: String(row.assignedOfficer ?? ""),
  status: String(row.status ?? "New"),
  nextFollowUpAt: row.nextFollowUpAt ? String(row.nextFollowUpAt).slice(0, 16).replace(" ", "T") : "",
  notes: String(row.notes ?? ""),
  smsConsent: Boolean(Number(row.smsConsent ?? 1)),
  smsOptOut: Boolean(Number(row.smsOptOut ?? 0)),
  applicationId: row.applicationId ? Number(row.applicationId) : null,
  applicationNo: String(row.applicationNo ?? ""),
  convertedAt: row.convertedAt ? String(row.convertedAt) : "",
  closedReason: String(row.closedReason ?? ""),
  createdBy: String(row.createdBy ?? ""),
  createdAt: String(row.createdAt ?? ""),
});

export type PresentedInquiry = ReturnType<typeof presentInquiry>;

export const INQUIRY_SELECT_COLUMNS = `
  id,
  inquiry_no AS inquiryNo,
  contact_name AS contactName,
  mobile,
  student_name AS studentName,
  desired_class AS desiredClass,
  campus,
  source,
  email,
  preferred_channel AS preferredChannel,
  assigned_officer AS assignedOfficer,
  status,
  DATE_FORMAT(next_follow_up_at, '%Y-%m-%dT%H:%i') AS nextFollowUpAt,
  notes,
  sms_consent AS smsConsent,
  sms_opt_out AS smsOptOut,
  application_id AS applicationId,
  application_no AS applicationNo,
  DATE_FORMAT(converted_at, '%Y-%m-%d %H:%i') AS convertedAt,
  closed_reason AS closedReason,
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

/** GSM-7 vs Unicode alphabet, so segment counts (and cost) are honest. */
const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€";

export const isGsm7 = (body: string) => [...body].every((ch) => GSM7_BASIC.includes(ch) || GSM7_EXT.includes(ch));

/**
 * SMS segment count per the GSM spec: a single GSM-7 segment holds 160
 * characters, 151 once the message is split into multiple parts (the extended
 * escape table costs a character per segment). Unicode falls back to 70 / 67
 * UCS-2 code units.
 */
export function smsSegments(body: string): number {
  if (!body.length) return 0;
  if (isGsm7(body)) {
    if (body.length <= 160) return 1;
    return Math.ceil(body.length / 151);
  }
  // A code point above the BMP takes two UTF-16 code units (surrogate pair).
  const units = [...body].reduce(
    (total, ch) => total + ((ch.codePointAt(0) ?? 0) > 0xffff ? 2 : 1),
    0,
  );
  if (units <= 70) return 1;
  return Math.ceil(units / 67);
}

/** Fills {placeholder} tokens from the school/campus/contact context (PRD 03.2). */
export function fillTemplate(body: string, context: Record<string, string>): string {
  return body.replace(/\{(\w+)\}/g, (match, key: string) => context[key] ?? match);
}
