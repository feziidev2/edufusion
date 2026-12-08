const keys = ["class_remarks", "strengths", "improvements"] as const;

export function summarizeTestRemarks(rows: Record<string, unknown>[]) {
  const [classRemarks, strengths, improvements] = keys.map((key) => {
    const lines = rows.filter((row) => String(row[key] || "").trim());
    return lines.map((row) => {
      const remark = String(row[key]);
      const teacher = String(row.entered_by || "");
      return lines.length > 1 && teacher ? teacher + " · " + remark : remark;
    }).join("\n");
  });
  return { classRemarks, strengths, improvements };
}
