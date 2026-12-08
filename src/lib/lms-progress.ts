/**
 * Lesson progress.
 *
 * The teacher studio and the student surface both write progress, so the
 * rule lives in one place: a lesson counts when it is marked completed, and
 * the enrolment percentage follows the published lessons of the course. A
 * lesson that is only opened never completes anything on its own.
 */

export type LessonProgressState = "Started" | "Completed";

type Connection = {
  query: (sql: string, values?: unknown[]) => Promise<unknown>;
};

export type LessonProgressResult = {
  done: number;
  total: number;
  pct: number;
  completed: boolean;
};

export async function recordLessonProgress(
  connection: Connection,
  input: { enrollmentId: number; courseId: number; lessonId: number; status: LessonProgressState },
): Promise<LessonProgressResult> {
  const { enrollmentId, courseId, lessonId, status } = input;
  await connection.query(
    `INSERT INTO lms_lesson_progress (enrollment_id, lesson_id, status, completed_at)
      VALUES (?, ?, ?, IF(? = 'Completed', NOW(), NULL))
      ON DUPLICATE KEY UPDATE status = VALUES(status), completed_at = VALUES(completed_at)`,
    [enrollmentId, lessonId, status, status],
  );

  const [rows] = (await connection.query(
    `SELECT
        (SELECT COUNT(*) FROM lms_lessons WHERE course_id = ? AND status = 'Published') AS total,
        (SELECT COUNT(*) FROM lms_lesson_progress p
           JOIN lms_lessons l ON l.id = p.lesson_id
          WHERE p.enrollment_id = ? AND p.status = 'Completed' AND l.status = 'Published') AS done`,
    [courseId, enrollmentId],
  )) as [Record<string, unknown>[]];

  const total = Number(rows?.[0]?.total || 0);
  const done = Number(rows?.[0]?.done || 0);
  const pct = total ? Math.round((done / total) * 100) : 0;
  const completed = total > 0 && done >= total;

  await connection.query(
    "UPDATE lms_enrollments SET progress_pct = ?, status = ?, completed_at = IF(? = 1, COALESCE(completed_at, NOW()), NULL) WHERE id = ?",
    [pct, completed ? "Completed" : "Active", completed ? 1 : 0, enrollmentId],
  );

  return { done, total, pct, completed };
}

/**
 * Recalculate the progress of every learner in a course.
 *
 * Publishing or withdrawing a lesson changes the denominator, so the
 * percentages that were stored earlier go stale. The teacher studio calls
 * this after a lesson changes; the student surface keeps writing its own
 * progress through recordLessonProgress.
 */
export async function recomputeCourseProgress(connection: Connection, courseId: number) {
  const [rows] = (await connection.query(
    `SELECT e.id AS enrollment_id,
            (SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = ? AND l.status = 'Published') AS total,
            (SELECT COUNT(*) FROM lms_lesson_progress p
               JOIN lms_lessons l ON l.id = p.lesson_id
              WHERE p.enrollment_id = e.id AND p.status = 'Completed' AND l.status = 'Published') AS done
       FROM lms_enrollments e
      WHERE e.course_id = ? AND e.status <> 'Withdrawn'`,
    [courseId, courseId],
  )) as [Record<string, unknown>[]];

  for (const row of rows) {
    const total = Number(row.total || 0);
    const done = Number(row.done || 0);
    const pct = total ? Math.round((done / total) * 100) : 0;
    const completed = total > 0 && done >= total;
    await connection.query(
      "UPDATE lms_enrollments SET progress_pct = ?, status = ?, completed_at = IF(? = 1, COALESCE(completed_at, NOW()), NULL) WHERE id = ?",
      [pct, completed ? "Completed" : "Active", completed ? 1 : 0, Number(row.enrollment_id)],
    );
  }

  return rows.length;
}
