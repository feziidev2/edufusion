export const positionTiePolicies = ["Equal rank (1-1-3)", "Tie-breaker: roll number"] as const;

export const positionRules = {
  eligibilityRule: ["All entered students", "Passing students only"],
  tiePolicy: positionTiePolicies,
  specialTreatment: ["Exclude absent & exempt", "Absent shown last (no rank)"],
} as const;

export const defaultPositionRules = {
  eligibilityRule: positionRules.eligibilityRule[0],
  tiePolicy: positionRules.tiePolicy[0],
  specialTreatment: positionRules.specialTreatment[0],
  topCount: 3,
};

export const combinedPositionEligibility = ["All computed students", "Passing results only"] as const;
export const defaultCombinedPositionRules = {
  eligibilityRule: combinedPositionEligibility[0],
  tiePolicy: positionTiePolicies[0],
  topCount: 3,
};

const rollOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function compareRolls(a: string, b: string) {
  return a && b ? rollOrder.compare(a, b) : Number(!a) - Number(!b);
}

export function assignPositions<T extends { studentId: number; rollNumber: string; positionNo: number; tieNote: string }>(
  rows: T[], score: (row: T) => number, tiePolicy: string, equalScoreLabel: string,
) {
  const equalRank = tiePolicy === positionTiePolicies[0];
  rows.sort((a, b) => score(b) - score(a) || compareRolls(a.rollNumber, b.rollNumber) || a.studentId - b.studentId);
  rows.forEach((row, index) => {
    const previous = rows[index - 1];
    const next = rows[index + 1];
    const matchesPrevious = previous !== undefined && score(previous) === score(row);
    const matchesNext = next !== undefined && score(next) === score(row);
    const sharesRank = matchesPrevious && (equalRank || compareRolls(previous.rollNumber, row.rollNumber) === 0);
    const nextSharesRank = matchesNext && (equalRank || compareRolls(next.rollNumber, row.rollNumber) === 0);
    row.positionNo = sharesRank ? previous.positionNo : index + 1;
    let tieNote = "";
    if (sharesRank || nextSharesRank) {
      tieNote = equalRank ? `Equal rank ${row.positionNo} · ${equalScoreLabel}` : `Equal rank ${row.positionNo} · matching or missing roll numbers`;
    } else if (!equalRank && (matchesPrevious || matchesNext)) {
      tieNote = row.rollNumber ? `Roll number ${row.rollNumber}` : "Missing roll number · placed after numbered rolls";
    }
    if (tieNote) row.tieNote = [tieNote, row.tieNote].filter(Boolean).join(" · ");
  });
}
