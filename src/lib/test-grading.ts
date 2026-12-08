type Row = Record<string, unknown>;
type Query = (sql: string, params: number[]) => Promise<unknown[]>;

export const frozenTestGrades = (status: unknown, archived: unknown) =>
  Number(archived) === 1 || ["Published", "Locked"].includes(String(status));

export function markPercentage(marks: number, max: number) {
  return Math.round((marks / max) * 10000) / 100;
}

export async function testGradeLookup(query: Query, testId: number) {
  return (await testGradeLookups(query, [testId])).get(testId) ?? makeGradeLookup([], []);
}

export async function testGradeLookups(query: Query, testIds: number[]) {
  if (!testIds.length) return new Map<number, ReturnType<typeof makeGradeLookup>>();
  const placeholders = testIds.map(() => "?").join(", ");
  const [bands, overrides] = await Promise.all([
    query(`SELECT a.test_id, b.grade, b.min_pct, b.max_pct, s.name, s.version
             FROM test_grade_scales a JOIN grading_scales s ON s.id = a.scale_id
             JOIN grading_scale_bands b ON b.scale_id = a.scale_id
            WHERE a.test_id IN (${placeholders}) AND a.approved = 1 ORDER BY b.sort_order, b.min_pct`, testIds),
    query(`SELECT test_id, student_id, final_grade FROM test_student_grades WHERE test_id IN (${placeholders}) AND is_override = 1`, testIds),
  ]) as [Row[], Row[]];
  const byTest = (rows: Row[]) => {
    const groups = new Map<number, Row[]>();
    for (const row of rows) {
      const id = Number(row.test_id);
      const values = groups.get(id) ?? [];
      values.push(row);
      groups.set(id, values);
    }
    return groups;
  };
  const bandsByTest = byTest(bands);
  const overridesByTest = byTest(overrides);
  return new Map(testIds.map((id) => [id, makeGradeLookup(bandsByTest.get(id) ?? [], overridesByTest.get(id) ?? [])]));
}

function makeGradeLookup(bands: Row[], overrides: Row[]) {
  const finalGrades = new Map(overrides.map((row) => [Number(row.student_id), String(row.final_grade || "")]));
  return {
    scaleName: bands.length ? String(bands[0].name) + " " + String(bands[0].version) : "",
    gradeOf(pct: number | null, studentId: number) {
      if (pct === null || !bands.length) return "—";
      const calculated = bands.find((band) => pct >= Number(band.min_pct) && pct <= Number(band.max_pct));
      return finalGrades.get(studentId) || (calculated ? String(calculated.grade) : "—");
    },
  };
}

export function bandCoverage(bands: { grade: string; minPct: number; maxPct: number }[], allowLegacyBoundary = false) {
  if (!bands.length || bands[0].minPct !== 0) return "The first band must start at 0%.";
  if (bands[bands.length - 1].maxPct !== 100) return "The last band must end at 100%.";
  for (let index = 1; index < bands.length; index++) {
    const previous = bands[index - 1];
    const current = bands[index];
    const gap = Math.round(current.minPct * 100) - Math.round(previous.maxPct * 100);
    if (gap > 1) return `Gap between ${previous.grade} (${previous.maxPct}%) and ${current.grade} (${current.minPct}%).`;
    if (gap < (allowLegacyBoundary ? 0 : 1)) return `Overlap between ${previous.grade} and ${current.grade}. Use 59.99% then 60% for adjacent bands.`;
  }
}
