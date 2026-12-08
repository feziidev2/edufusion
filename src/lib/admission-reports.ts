/**
 * Admission Reports (PRD module 03, part 3) — shared types and helpers.
 * Safe to import from both client components and API routes (no server deps).
 *
 * The single most important rule encoded here (PRD): the conversion rate uses
 * the INQUIRY COHORT as its denominator. Applications and active admissions are
 * counted in their own views and are never mixed into that denominator, so an
 * application created outside the inquiry funnel can never inflate or deflate
 * the reported conversion rate.
 */
import { ALL_INQUIRY_STATUSES } from "./admission-inquiries";

/**
 * Mirrors ADMISSION_STATUSES in lib/admissions.ts. That module is marked
 * "server-only", so the list is restated here for the client bundle — keep the
 * two in sync when a status is added.
 */
export const ADMISSION_STATUSES = [
  "Draft", "Submitted", "Under Review", "Pending Documents",
  "Changes Requested", "Approved Awaiting Payment", "Active", "Rejected", "Withdrawn",
] as const;

export type ReportFilters = {
  /** Application receipt window (admissions.created_at). */
  applicationFrom: string;
  applicationTo: string;
  /** Admission date window (admissions.admission_date). */
  admissionFrom: string;
  admissionTo: string;
  campus: string;
  session: string;
  className: string;
  source: string;
  officer: string;
  status: string;
};

export const EMPTY_FILTERS: ReportFilters = {
  applicationFrom: "",
  applicationTo: "",
  admissionFrom: "",
  admissionTo: "",
  campus: "",
  session: "",
  className: "",
  source: "",
  officer: "",
  status: "",
};

export const REPORT_VIEWS = [
  "inquiries-funnel",
  "pending-documents",
  "admitted-students",
  "closed-applications",
  "source-wise",
  "conversion-time",
] as const;
export type ReportView = (typeof REPORT_VIEWS)[number];

export const REPORT_VIEW_LABELS: Record<ReportView, string> = {
  "inquiries-funnel": "Inquiries Funnel",
  "pending-documents": "Pending Documents",
  "admitted-students": "Admitted Students",
  "closed-applications": "Rejected / Withdrawn",
  "source-wise": "Source-wise Admissions",
  "conversion-time": "Conversion Time",
};

export const isReportView = (value: unknown): value is ReportView =>
  typeof value === "string" && (REPORT_VIEWS as readonly string[]).includes(value);

/** Statuses that count as "the student actually joined". */
export const ADMITTED_STATUSES = ["Active"] as const;

/** Applications an officer still has to clear before approval. */
export const PENDING_APPLICATION_STATUSES = ["Draft", "Submitted", "Under Review", "Pending Documents", "Changes Requested"] as const;

/** Applications that ended without a student. */
export const CLOSED_APPLICATION_STATUSES = ["Rejected", "Withdrawn"] as const;

export const INQUIRY_STATUS_OPTIONS = ALL_INQUIRY_STATUSES;
export const ADMISSION_STATUS_OPTIONS = ADMISSION_STATUSES;

/** yyyy-mm-dd or "" — rejects partial/garbage dates before they reach MySQL. */
export const isoDate = (value: unknown): string => {
  const clean = typeof value === "string" ? value.trim().slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** Normalizes the incoming filter payload into exactly the known keys. */
export function sanitizeFilters(body: Record<string, unknown>): ReportFilters {
  const pick = (key: keyof ReportFilters, max: number) => text(body[key], max);
  return {
    applicationFrom: isoDate(body.applicationFrom),
    applicationTo: isoDate(body.applicationTo),
    admissionFrom: isoDate(body.admissionFrom),
    admissionTo: isoDate(body.admissionTo),
    campus: pick("campus", 100),
    session: pick("session", 60),
    className: pick("className", 60),
    source: pick("source", 60),
    officer: pick("officer", 100),
    status: pick("status", 40),
  };
}

/** Any filter set? — drives the "generate" affordance. */
export const hasAnyFilter = (filters: ReportFilters) =>
  Object.entries(filters).some(([, value]) => Boolean(value));

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
