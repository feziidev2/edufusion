export const examTypes = ["Term", "Final", "Supplementary"] as const;
export const examStatuses = ["Draft", "Scheduled", "Marks Open", "Under Review", "Approved", "Published", "Locked"] as const;
export const examSteps = {
  schedule: { from: "Draft", to: "Scheduled", label: "Schedule", event: "Scheduled" },
  "open-marks": { from: "Scheduled", to: "Marks Open", label: "Open marks", event: "Marks Open" },
  "send-review": { from: "Marks Open", to: "Under Review", label: "Send for review", event: "Marks submitted for review" },
  approve: { from: "Under Review", to: "Approved", label: "Approve marks", event: "Marks approved" },
  publish: { from: "Approved", to: "Published", label: "Publish", event: "Published" },
  lock: { from: "Published", to: "Locked", label: "Lock", event: "Locked" },
} as const;
export type ExamStep = keyof typeof examSteps;
export const adminExamSteps: ReadonlySet<string> = new Set(["approve", "publish", "lock", "return-marks"]);

export type Exam = {
  id: number; examNo: string; name: string; examType: string; academicYearId: number | null; academicYearName: string;
  term: string; campus: string; classId: number | null; className: string; sectionIds: string; sectionNames: string;
  subjectId: number | null; subjectName: string; maxMarks: number; passMarks: number; assessmentDate: string;
  weight: number; gradingScale: string; status: string; isArchived: boolean; createdBy: string; coordinator: string; createdAt: string;
};

export type ExamOptions = {
  years: { id: number; name: string; status: string }[];
  campuses: string[];
  classes: { id: number; name: string }[];
  sections: { id: number; classId: number; name: string; campus: string; session: string }[];
  subjects: { id: number; name: string; maxMarks: number; passMarks: number }[];
  coordinators: { name: string; campus: string }[];
  defaults: { term: string; maxMarks: number; passMarks: number; date: string };
};

export type ExamHistory = { exam: Exam; events: { event: string; actor: string; note: string; happenedAt: string }[] };
