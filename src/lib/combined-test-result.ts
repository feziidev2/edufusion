export const combinedOptions = {
  missingTestRule: ["Skip weight (redistribute)", "Treat as zero", "Exclude student"],
  absentRule: ["Treat as zero", "Exclude from combined", "Mark absent"],
  exemptRule: ["Exclude weight", "Treat as zero"],
  withheldRule: ["Withhold combined result", "Show partial"],
  roundingPolicy: ["2 decimals", "1 decimal", "0 decimals", "Nearest integer"],
} as const;

export const combinedStatuses = ["Entered", "Missing", "Absent", "Exempt", "Withheld"] as const;

type Row = Record<string, unknown>;
type Component = { weight: number; marks: number | null; maxMarks: number; status: string };

export function combinedRules(row?: Row) {
  return {
    missingTestRule: String(row?.missing_test_rule || combinedOptions.missingTestRule[0]),
    absentRule: String(row?.absent_rule || combinedOptions.absentRule[0]),
    exemptRule: String(row?.exempt_rule || combinedOptions.exemptRule[0]),
    withheldRule: String(row?.withheld_rule || combinedOptions.withheldRule[0]),
    roundingPolicy: String(row?.rounding_policy || combinedOptions.roundingPolicy[0]),
  };
}

export function calculateCombined(items: Component[], rules: ReturnType<typeof combinedRules>) {
  const resolve = (item: Component) => {
    if (item.status === "Withheld") return { percentage: null, stop: rules.withheldRule === "Show partial" ? "" : "Withheld" };
    if (item.status === "Absent") return {
      percentage: rules.absentRule === "Treat as zero" ? 0 : null,
      stop: rules.absentRule === "Mark absent" ? "Absent" : "",
    };
    if (item.status === "Exempt") return { percentage: rules.exemptRule === "Treat as zero" ? 0 : null, stop: "" };
    if (item.marks !== null && Number.isFinite(item.marks) && item.maxMarks > 0) {
      return { percentage: item.marks / item.maxMarks * 100, stop: "" };
    }
    return {
      percentage: rules.missingTestRule === "Treat as zero" ? 0 : null,
      stop: rules.missingTestRule === "Exclude student" ? "Excluded" : "",
    };
  };
  const resolved = items.map((item) => ({ ...item, ...resolve(item) }));
  const effectiveWeight = resolved.reduce((total, row) => total + (row.percentage === null ? 0 : row.weight), 0);
  const blockers = new Set(resolved.map((row) => row.stop));
  const status = ["Withheld", "Absent", "Excluded"].find((item) => blockers.has(item)) || (effectiveWeight > 0 ? "Computed" : "Not Entered");
  const factor = rules.roundingPolicy === "1 decimal" ? 10 : ["0 decimals", "Nearest integer"].includes(rules.roundingPolicy) ? 1 : 100;
  const percentage = status === "Computed"
    ? Math.round(resolved.reduce((sum, row) => sum + (row.percentage ?? 0) * row.weight, 0) / effectiveWeight * factor) / factor
    : null;

  return {
    status, percentage, effectiveWeight,
    components: resolved.map(({ percentage, weight }) => ({
      percentage,
      weighted: percentage === null || !effectiveWeight ? null : percentage * weight / effectiveWeight,
    })),
  };
}

export function combineRecordedTests(tests: Row[], marks: Row[], studentId: number, rules?: Row) {
  const items = tests.map((test) => {
    const testId = Number(test.test_id);
    const mark = marks.find((row) => Number(row.test_id) === testId && Number(row.student_id) === studentId);
    const obtained = mark?.obtained == null ? null : Number(mark.obtained);
    return { testId, testName: String(test.test_name), subjectName: String(test.subject_name || ""),
      maxMarks: Number(test.max_marks) || 0, weight: Number(test.weight), obtained, marks: obtained,
      status: String(mark?.entry_status || (obtained === null ? "NotEntered" : "Entered")) };
  });
  const result = calculateCombined(items, combinedRules(rules));
  return { ...result, detail: items.map((item, index) => ({ ...item, pct: result.components[index].percentage })) };
}
