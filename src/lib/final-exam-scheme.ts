export const finalRules = {
  missingResultRule: ["Skip weight (redistribute)", "Treat as zero", "Exclude student"],
  passPolicy: ["Subject pass minimum", "Combined scale bands"],
  roundingPolicy: ["2 decimals", "1 decimal", "Nearest integer"],
  promotionEligibilityPolicy: ["Pass all subjects", "Pass final result"],
} as const;

export const defaultFinalRules = {
  missingResultRule: finalRules.missingResultRule[0],
  passPolicy: finalRules.passPolicy[0],
  roundingPolicy: finalRules.roundingPolicy[0],
  promotionEligibilityPolicy: finalRules.promotionEligibilityPolicy[0],
  combinedScaleId: null,
};

export type FinalRules = {
  missingResultRule: string; passPolicy: string; roundingPolicy: string;
  promotionEligibilityPolicy: string; combinedScaleId: number | null;
};

export type FinalScheme = {
  id: number; schemeNo: string; name: string; academicYearId: number | null; academicYearName: string;
  term: string; classId: number | null; className: string; campus: string;
  status: string; version: number; approvedBy: string;
};
export type FinalItem = { id: number; sourceType: string; sourceId: number | null; sourceName: string; weight: number };
export type AssessmentType = "Exam" | "Test";
export type FinalSource = {
  type: AssessmentType; id: number; reference: string; name: string; status: string; term: string; subjectName: string;
  academicYearId: number; classId: number; campus: string;
};
export type FinalCatalog = {
  years: { id: number; name: string; status: string }[];
  classes: { id: number; name: string }[];
  campuses: string[]; sources: FinalSource[];
  scales: { id: number; name: string; version: string }[];
  defaultTerm: string;
};
export type FinalStudent = {
  studentId: number; admissionNo: string; fullName: string; section: string; rollNumber: string;
  guardianName: string; guardianMobile: string;
  enteredCount: number; countedCount: number; examCount: number;
  finalPercentage: number | null; grade: string; result: string; promotionEligible: boolean | null;
  exceptions: string[];
  detail: { examName: string; sourceType: string; subject: string; weight: number; maxMarks: number; passMarks: number;
    obtained: number | null; pct: number | null; status: string; pass: boolean | null }[];
};
export type FinalPreview = {
  rows: Omit<FinalStudent, "guardianName" | "guardianMobile">[];
  total: number; entered: number; passCount: number; failCount: number; promotionCount: number; scale: string;
};

export function weightUnits(value: unknown) {
  const weight = String(value ?? "").trim();
  return /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(weight) && Number(weight) <= 100
    ? Math.round(Number(weight) * 100) : null;
}

export function sourceKey(type: string, id: number) {
  return type + ":" + id;
}
