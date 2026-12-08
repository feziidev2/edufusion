export type TabulationRow = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  obtained: number | null; entryStatus: string | null; percentage: number | null; grade: string; result: string; missing: boolean;
};
export type TabulationSnapshot = {
  rows: TabulationRow[]; total: number; entered: number; missing: number; passCount: number; failCount: number; specialCount: number;
  scale: string; scaleApproved: boolean; examType: string; component: string; generatedAt: string;
};
export type TabulationExam = {
  id: number; examNo: string; name: string; examType: string; className: string; sectionNames: string; subjectName: string;
  assessmentDate: string; status: string; coordinator: string; campus: string; maxMarks: number; passMarks: number;
};
export type TabulationSheet = {
  id: number; sheetNo: string; examId: number; examNo: string; examName: string; examType: string; className: string; sectionNames: string;
  subjectName: string; campus: string; maxMarks: number; passMarks: number; coordinator: string; rowCount: number; enteredCount: number;
  missingCount: number; passCount: number; failCount: number; status: "Official" | "Draft"; version: number; parentSheetId: number | null;
  approvedBy: string; approvedAt: string; createdBy: string; hasSnapshot: boolean;
};
export type TabulationDetail = {
  exam: TabulationExam; preview: TabulationSnapshot; sheets: TabulationSheet[]; canApprove: boolean; canGenerate: boolean;
  scaleName: string; scaleApproved: boolean;
};
export type TabulationRecord = { sheet: TabulationSheet; snapshot: TabulationSnapshot | null; canExport: boolean; canApprove: boolean; canRefresh: boolean };
export type TabulationDirectory = {
  exams: TabulationExam[]; sheets: TabulationSheet[]; userRole: string;
  summary: { drafts: number; official: number; missingPending: number; supplementary: number; total: number };
};
