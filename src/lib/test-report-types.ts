export type TestReportFilters = {
  test: string;
  term: string;
  className: string;
  subjectName: string;
  status: string;
};

export type TestReportRow = {
  id: number; testNo: string; name: string; className: string; subjectName: string; term: string; campus: string;
  assessmentDate: string; status: string; rosterCount: number; enteredCount: number; missingCount: number;
  absentCount: number; exemptCount: number; withheldCount: number; passCount: number; failCount: number;
  passRate: number | null; avgPercentage: number | null; gradeDistribution: Record<string, number>;
};

export type TestReportSubject = {
  subject: string; tests: number; entered: number; pass: number; passRate: number | null; avgPercentage: number | null;
};

export type TestReportStudent = {
  id: number; name: string; admissionNo: string; rollNumber: string; section: string;
  result: "Pass" | "Fail" | "Missing" | "Absent" | "Exempt" | "Withheld";
  marks: number | null; percentage: number | null; grade: string;
};

export type TestReport = {
  filters: { terms: string[]; classes: string[]; subjects: string[]; statuses: string[] };
  applied: TestReportFilters;
  summary: {
    totalTests: number; publishedTests: number; missingMarks: number; evaluatedStudents: number;
    passCount: number; overallPassRate: number | null; gradeDistribution: Record<string, number>;
  };
  perTest: TestReportRow[];
  subjectPerformance: TestReportSubject[];
  truncated: boolean;
};

export type TestReportDetail = { test: TestReportRow; students: TestReportStudent[] };
