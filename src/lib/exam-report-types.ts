export const emptyExamReportFilters = { session: "", className: "", subject: "", search: "", outcome: "all" } as const;
export type ExamReportFilters = { session: string; className: string; subject: string; search: string; outcome: "all" | "published" | "recheck" };
export type ExamReportStudent = {
  id: number; name: string; admission: string; section: string; roll: string;
  marks: number | null; percentage: number | null; grade: string; result: string;
};
export type ExamReportRow = {
  id: number; name: string; reference: string; date: string; status: string; version: number; released: boolean;
  session: string; className: string; subject: string; campus: string; maxMarks: number;
  roster: number; completed: number; missing: number; absent: number; exempt: number; withheld: number;
  entered: number; passed: number; failed: number; passRate: number | null; rechecks: number;
};
export type ExamReportSummary = {
  exams: number; published: number; roster: number; completed: number; missing: number; absent: number; exempt: number; withheld: number;
  evaluated: number; passed: number; failed: number; passRate: number | null; completion: number | null;
};
export type ExamReport = {
  options: { sessions: string[]; classes: string[]; subjects: string[] };
  rows: ExamReportRow[];
  summary: ExamReportSummary;
  subjects: { name: string; exams: number; evaluated: number; passed: number; passRate: number | null; average: number | null }[];
  grades: { name: string; count: number }[];
  canExport: boolean;
  capped: boolean;
};
export type ExamReportHistory = { id: number; kind: "event" | "change"; date: string; actor: string; title: string; note: string };
export type ExamReportDetail = { exam: ExamReportRow; students: ExamReportStudent[]; history: ExamReportHistory[]; historyCapped: boolean };

