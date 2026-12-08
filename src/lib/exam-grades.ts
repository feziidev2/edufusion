import { markPercentage } from "@/lib/test-grading";
import { specialMarkStatuses } from "@/lib/test-marks-entry";

export type GradeBand = { grade: string; minPct: number; maxPct: number; label: string; isPass: boolean };
export type ExamScale = { id: number; name: string; version: string; description: string; isActive: boolean; bands: GradeBand[] };
export type GradeExam = {
  id: number; examNo: string; name: string; className: string; subjectName: string; campus: string;
  maxMarks: number; passMarks: number; status: string;
};
export type GradeStudent = {
  studentId: number; admissionNo: string; studentName: string; section: string; marks: number | null;
  status: string; percentage: number | null; calculatedGrade: string; finalGrade: string; overrideReason: string;
  saved: boolean; recorded: boolean;
};
export type GradeExamDetail = {
  exam: GradeExam; assignedScale: ExamScale | null; scaleApproved: boolean; approvedBy: string; approvedAt: string;
  students: GradeStudent[]; savedGrades: (GradeStudent & { maxMarks: number })[];
};
export type GradePreview = ReturnType<typeof evaluateExamMark>;

export const examGradesReadOnly = (status: string) => status === "Published" || status === "Locked";

export function recordedMark(mark?: Record<string, unknown>) {
  const status = specialMarkStatuses.find((item) => mark?.entry_status === item) ?? "";
  const obtained = status || mark?.obtained == null ? null : Number(mark.obtained);
  return { marks: obtained, status: status || (obtained === null ? "Not entered" : "Entered") };
}

export function evaluateExamMark(marks: number | null, maximum: number, passMarks: number | null, bands: GradeBand[]) {
  const percentage = marks === null || maximum <= 0 ? null : markPercentage(marks, maximum);
  const band = percentage === null ? undefined : bands.find((item) => percentage >= item.minPct && percentage <= item.maxPct);
  return {
    marks, percentage, grade: band?.grade ?? "—",
    isPass: band?.isPass ?? null,
    subjectPass: percentage !== null && marks !== null && passMarks !== null ? marks >= passMarks : null,
  };
}

export function activeExamOverride(saved: Record<string, unknown> | undefined, marks: number | null, maximum: number, bands: GradeBand[]) {
  if (!saved || !saved.override_reason || marks === null || saved.marks == null || Number(saved.marks) !== marks ||
      Number(saved.max_marks) !== maximum || !bands.some((band) => band.grade === saved.final_grade)) return "";
  return String(saved.final_grade);
}
