import type { FinalStudent } from "./final-exam-scheme";

export type FinalPrintScheme = {
  id: number;
  schemeNo: string;
  name: string;
  className: string;
  campus: string;
  academicYear: string;
  term: string;
  version: number;
  publishedDate: string;
};

export type FinalPrintResult = {
  percentage: number;
  grade: string;
  outcome: string;
  promotionEligible: boolean | null;
  promotionRecommendation: string;
  position: { number: number; scope: string } | null;
  components: FinalStudent["detail"];
  remarks: { label: string; value: string }[];
};

export type FinalPrintStudent = {
  id: number;
  name: string;
  admissionNo: string;
  rollNumber: string;
  section: string;
  outcome: string;
  result: FinalPrintResult | null;
  issue: { number: string; date: string } | null;
};

export type FinalPrintDetail = {
  scheme: FinalPrintScheme;
  students: FinalPrintStudent[];
  school: { name: string; logo: string };
  template: "standard" | "detailed" | "compact";
  revision: string;
  canIssue: boolean;
};

