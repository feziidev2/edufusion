export type ExamPrintSource = {
  id: number;
  examNo: string;
  name: string;
  className: string;
  subjectName: string;
  sectionNames: string;
  academicYear: string;
  term: string;
  campus: string;
  date: string;
  status: string;
  official: boolean;
  maxMarks: number;
  passMarks: number;
};

export type ExamPrintStudent = {
  id: number;
  name: string;
  admissionNo: string;
  rollNumber: string;
  section: string;
  obtained: number | null;
  percentage: number | null;
  grade: string;
  result: string;
  position: number | null;
  remarks: { label: string; value: string }[];
  eligible: boolean;
};

export type ExamPrintDetail = {
  exam: ExamPrintSource;
  version: number;
  template: "standard" | "detailed" | "compact";
  school: { name: string; logo: string };
  students: ExamPrintStudent[];
};

