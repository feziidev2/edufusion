import "server-only";
import { db } from "@/lib/db";

export const resultLinkHeaders = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

export async function readSentCombinedResult(token: string) {
  if (!/^[0-9a-f]{32}$/i.test(token)) return null;
  const [rows] = await db.query(
    `SELECT m.full_name, m.scheme_id, m.scheme_name, m.combined_percentage, m.grade
       FROM combined_result_sms_messages m
       JOIN combined_result_schemes s ON s.id = m.scheme_id AND s.status = 'Published'
      WHERE m.result_token = ? AND m.status = 'Sent' LIMIT 1`, [token],
  );
  const [row] = rows as Record<string, unknown>[];
  return row ? {
    studentName: String(row.full_name), scheme: String(row.scheme_name), schemeId: Number(row.scheme_id),
    percentage: row.combined_percentage == null ? null : Number(row.combined_percentage), grade: String(row.grade || ""),
  } : null;
}

export async function readSentTestResult(token: string) {
  if (!/^[0-9a-f]{32}$/i.test(token)) return null;
  const [rows] = await db.query(
    `SELECT m.full_name, m.test_id, m.test_name, m.obtained, m.max_marks, m.percentage, m.grade
       FROM test_mark_sms_messages m
       JOIN tests t ON t.id = m.test_id AND t.is_archived = 0 AND t.status IN ('Published', 'Locked')
       JOIN test_marks tm ON tm.test_id = m.test_id AND tm.student_id = m.student_id
      WHERE m.result_token = ? AND m.status = 'Sent' AND tm.obtained IS NOT NULL
        AND COALESCE(tm.entry_status, '') NOT IN ('Withheld', 'Absent', 'Exempt') LIMIT 1`,
    [token],
  );
  const [row] = rows as Record<string, unknown>[];
  return row ? {
    studentName: String(row.full_name), test: String(row.test_name), testId: Number(row.test_id),
    obtained: row.obtained == null ? null : Number(row.obtained), maxMarks: Number(row.max_marks),
    percentage: row.percentage == null ? null : Number(row.percentage), grade: String(row.grade || ""),
  } : null;
}
