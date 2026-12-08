/**
 * Staff certificates — Certification module 27 (staff side).
 *
 * The student side lives in `student-certificates.ts`; this file mirrors its
 * contract for staff records but keeps the payroll side separate: salary
 * figures may only ever be frozen into a certificate snapshot for an
 * authorized certificate type, never for every type by accident.
 */

export const staffCertificateTypes = ["Employment", "Experience", "Service"] as const;
export const staffCertificateTemplates = ["Classic", "Formal"] as const;

export type StaffCertificateType = typeof staffCertificateTypes[number];
export type StaffCertificateTemplate = typeof staffCertificateTemplates[number];
export type StaffCertificateStatus = "Draft" | "Verified" | "Approved" | "Issued" | "Revoked";

/** Certificate types whose text may quote the salary structure. */
export const salaryAuthorizedTypes: StaffCertificateType[] = ["Employment"];

export const staffCertificateTitles: Record<StaffCertificateType, string> = {
  Employment: "Certificate of Employment",
  Experience: "Certificate of Experience",
  Service: "Certificate of Service",
};

export const staffCertificateStatusLabels: Record<StaffCertificateStatus, string> = {
  Draft: "Draft",
  Verified: "HR verified",
  Approved: "Approved for signing",
  Issued: "Issued",
  Revoked: "Revoked",
};

export type StaffMember = {
  id: number;
  employeeId: string;
  name: string;
  designation: string;
  department: string;
  campus: string;
  joiningDate: string;
  status: string;
  employmentType: string;
  experience: string;
};

export type StaffSignatory = { key: string; name: string; title: string };

export type StaffSalary = {
  base: string;
  allowances: string;
  total: string;
  currency: string;
};

export type StaffCertificateDraft = {
  staffId: number;
  type: StaffCertificateType;
  template: StaffCertificateTemplate;
  issueDate: string;
  purpose: string;
  remarks: string;
  signatory: string;
  includeSalary: boolean;
};

export type StaffCertificateSnapshot = {
  staff: StaffMember;
  school: { name: string; logo: string };
  signatory: StaffSignatory;
  salary: StaffSalary | null;
};

export type StaffCertificateRow = {
  id: number;
  name: string;
  employeeId: string;
  campus: string;
  type: StaffCertificateType;
  issueDate: string;
  status: StaffCertificateStatus;
  number: string;
  replacesId: number | null;
  replacementId: number | null;
};

export type StaffCertificateRecord = StaffCertificateRow & {
  form: StaffCertificateDraft;
  revision: number;
  code: string;
  snapshot: StaffCertificateSnapshot | null;
  history: { id: number; event: string; actor: string; note: string; occurred: string }[];
};

export type StaffCertificateDirectory = {
  records: StaffCertificateRow[];
  canIssue: boolean;
  canQuoteSalary: boolean;
  today: string;
};

export type StaffCertificatePublicResult = {
  status: "Issued" | "Revoked";
  number: string;
  title: string;
  school: string;
  issueDate: string;
  holderMatches: boolean | null;
};

/** Human service length, e.g. "3 years 2 months". */
export function serviceTenure(joiningDate: string, until: string): string {
  const start = new Date(joiningDate + "T00:00:00Z");
  const end = new Date(until + "T00:00:00Z");
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end < start) return "—";
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth());
  if (end.getUTCDate() < start.getUTCDate()) months -= 1;
  months = Math.max(0, months);
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (!years && !rest) {
    const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000));
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  if (!years) return `${rest} month${rest === 1 ? "" : "s"}`;
  if (!rest) return `${years} year${years === 1 ? "" : "s"}`;
  return `${years} year${years === 1 ? "" : "s"} ${rest} month${rest === 1 ? "" : "s"}`;
}

export const money = (value: number | string): string =>
  Number(value || 0).toLocaleString("en-PK", { maximumFractionDigits: 2 });
