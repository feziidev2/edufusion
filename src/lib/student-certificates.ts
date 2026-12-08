export const certificateTypes = ["Bonafide", "Character", "Leaving", "Achievement"] as const;
export const certificateTemplates = ["Classic", "Formal"] as const;
export type CertificateType = typeof certificateTypes[number];
export type CertificateTemplate = typeof certificateTemplates[number];
export type CertificateStatus = "Draft" | "Verified" | "Approved" | "Issued" | "Revoked";
export const certificateTitles: Record<CertificateType, string> = {
  Bonafide: "Bonafide Certificate", Character: "Character Certificate",
  Leaving: "School Leaving Certificate", Achievement: "Certificate of Achievement",
};
export type CertificateStudent = { id: number; name: string; admission: string; campus: string; className: string; section: string; status: string };
export type CertificateSignatory = { key: string; name: string; title: string };
export type CertificateDraft = {
  studentId: number; type: CertificateType; issueDate: string; purpose: string; remarks: string;
  template: CertificateTemplate; signatory: string;
};
export type CertificateSnapshot = {
  student: CertificateStudent; signatory: CertificateSignatory; school: { name: string; logo: string };
  leaving: { id: number; date: string; type: "TC" | "Transfer" } | null;
};
export type CertificateRow = {
  id: number; name: string; admission: string; campus: string; type: CertificateType; issueDate: string;
  status: CertificateStatus; number: string; replacesId: number | null; replacementId: number | null;
};
export type CertificateRecord = CertificateRow & {
  form: CertificateDraft; revision: number; code: string; snapshot: CertificateSnapshot | null;
  history: { id: number; event: string; actor: string; note: string; occurred: string }[];
};
export type CertificateDirectory = { records: CertificateRow[]; canIssue: boolean; today: string };
export type CertificatePublicResult = {
  status: "Issued" | "Revoked"; number: string; title: string; school: string; issueDate: string; holderMatches: boolean | null;
};

