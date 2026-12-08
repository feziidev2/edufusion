export const specialMarkStatuses = ["Absent", "Exempt", "Withheld"] as const;
export type MarkDraft = { marks: string; status: string };

export function validMark(marks: string, maximum: number) {
  return /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(marks) && Number(marks) <= maximum;
}

export function parseMarksCsv(csv: string, roster: ReadonlyMap<string, number>, maximum: number) {
  const drafts: Record<number, MarkDraft> = {};
  const errors: string[] = [];
  const seen = new Set<number>();
  const rows = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  const first = rows.findIndex((row) => row.trim() !== "");
  for (let index = 0; index < rows.length; index++) {
    const line = rows[index].trim();
    if (!line) continue;
    const cells = /^\s*(?:"([^"]*)"|([^",]*))\s*,\s*(?:"([^"]*)"|([^",]*))\s*$/.exec(line);
    if (!cells) { errors.push(`Line ${index + 1}: expected admission number and marks or status.`); continue; }
    const admission = (cells[1] ?? cells[2]).trim();
    const value = (cells[3] ?? cells[4]).trim();
    if (index === first && /^(?:admission[ _-]?(?:no|number))$/i.test(admission) && /^(?:marks|status|obtained|marks\/status)$/i.test(value)) continue;
    const id = roster.get(admission.toUpperCase());
    if (id === undefined) { errors.push(`Line ${index + 1}: admission number is outside this roster.`); continue; }
    if (seen.has(id)) { errors.push(`Line ${index + 1}: duplicate admission number.`); continue; }
    seen.add(id);
    const status = specialMarkStatuses.find((item) => item.toLowerCase() === value.toLowerCase());
    if (status) drafts[id] = { marks: "", status };
    else if (validMark(value, maximum)) drafts[id] = { marks: String(Number(value)), status: "" };
    else errors.push(`Line ${index + 1}: enter a score from 0 to ${maximum} or a valid status.`);
  }
  return { drafts, errors };
}
