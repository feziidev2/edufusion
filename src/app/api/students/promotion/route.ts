import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { nextGrade, text } from "@/lib/students";

/**
 * Student Promotion (PRD module 04).
 *
 * GET  — latest promotion per student, so the sheet still marks "Promoted"
 *        after a refresh instead of losing the decision in component state.
 * POST — moves the enrollment into the destination session inside one
 *        transaction: the old enrollment is completed, a new one is opened for
 *        the target year, the student's class follows, and the from -> to
 *        decision is written to student_promotions as the audit trail.
 *        The permanent admission number never changes.
 */

type EnrolledRow = {
  admission_no: string;
  grade: string | null;
  section: string | null;
  status: string;
  enrollment_id: number | null;
  class_name: string | null;
  section_name: string | null;
  section_id: number | null;
  campus: string | null;
  shift: string | null;
};

const MODES = ["Next Class", "Same Class", "Alumni"];
const SESSION_PATTERN = /^\d{4} - \d{4}$/;

export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const rows = await db.query(
      `SELECT p.admission_no AS admissionNo,
              p.from_session AS fromSession,
              p.to_session AS toSession,
              p.from_class AS fromClass,
              p.to_class AS toClass,
              p.mode,
              DATE_FORMAT(p.promoted_at, '%Y-%m-%d %H:%i') AS promotedAt
         FROM student_promotions p
         JOIN (SELECT admission_no, MAX(id) AS id FROM student_promotions GROUP BY admission_no) latest
           ON latest.id = p.id
        ORDER BY p.id DESC
        LIMIT 500`,
    );
    return NextResponse.json(rows[0] ?? []);
  } catch (error) {
    console.error("Promotion history load failed:", error);
    return NextResponse.json({ error: "Promotion history could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const studentIds = Array.isArray(body?.studentIds)
    ? body.studentIds.map((id) => text(id, 32)).filter(Boolean).slice(0, 100)
    : [];
  const fromSession = text(body?.fromSession, 32);
  const toSession = text(body?.toSession, 32);
  const mode = MODES.includes(text(body?.mode, 20)) ? text(body?.mode, 20) : "";

  if (!studentIds.length) return NextResponse.json({ error: "Select at least one student." }, { status: 400 });
  if (!SESSION_PATTERN.test(fromSession) || !SESSION_PATTERN.test(toSession)) {
    return NextResponse.json({ error: "Source and destination sessions are required." }, { status: 400 });
  }
  if (fromSession === toSession) {
    return NextResponse.json({ error: "Destination session must be different from the current session." }, { status: 400 });
  }
  if (!mode) return NextResponse.json({ error: "Choose what to promote to." }, { status: 400 });

  const user = await getSessionUser();
  const actor = user?.name ?? null;

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    // Lock the roster once: eligibility, current class and the live enrollment
    // all come from this read, so two concurrent promotions cannot both pass.
    const rows = (
      await connection.query(
        `SELECT s.admission_no, s.grade, s.section, s.status,
                e.id AS enrollment_id, e.class_name, e.section_name, e.section_id, e.campus, e.shift
           FROM students s
           LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
          WHERE s.admission_no IN (?)
          FOR UPDATE`,
        [studentIds],
      )
    )[0] as EnrolledRow[];

    const alreadyPromoted = (
      await connection.query(
        `SELECT admission_no FROM student_enrollments WHERE admission_no IN (?) AND session_name = ?`,
        [studentIds, toSession],
      )
    )[0] as { admission_no: string }[];
    const promotedElsewhere = new Set(alreadyPromoted.map((row) => row.admission_no));

    let promoted = 0;
    let skipped = 0;
    let graduated = 0;

    for (const row of rows) {
      const fromClass = String(row.class_name ?? row.grade ?? "").trim();
      const fromSection = String(row.section_name ?? row.section ?? "").trim();

      // Eligibility: an active student who is not already in the target session.
      if (row.status !== "Active" || promotedElsewhere.has(row.admission_no) || !fromClass) {
        skipped += 1;
        continue;
      }

      const toClass =
        mode === "Same Class" ? fromClass : mode === "Alumni" ? "Alumni" : nextGrade(fromClass);
      if (!toClass || toClass === "—") {
        skipped += 1;
        continue;
      }

      let destinationSectionId: number | null = null;
      if (toClass !== "Alumni") {
        const [destinations] = await connection.query(
          `SELECT sec.id FROM sections sec JOIN classes c ON c.id=sec.class_id
           WHERE c.name=? AND sec.name=? AND c.status='Active' AND sec.status='Active'
           LIMIT 1`,
          [toClass, fromSection],
        );
        destinationSectionId = Number((destinations as { id: number }[])[0]?.id) || null;
        if (!destinationSectionId) { skipped += 1; continue; }
      }

      if (row.enrollment_id) {
        await connection.query(`UPDATE student_enrollments SET status = 'Completed' WHERE id = ?`, [row.enrollment_id]);
      }

      if (toClass === "Alumni") {
        // Passing out ends the enrollment — no destination row is opened.
        await connection.query(`UPDATE students SET status = 'Alumni' WHERE admission_no = ?`, [row.admission_no]);
        graduated += 1;
      } else {
        await connection.query(
          `INSERT INTO student_enrollments
             (admission_no, session_name, class_name, section_name, section_id, roll_number, campus, shift, status)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'Active')`,
          [
            row.admission_no,
            toSession,
            toClass,
            fromSection,
            destinationSectionId,
            row.campus,
            row.shift,
          ],
        );
        // Roll numbers belong to a session/class, so a class change clears the
        // old one; the new session's rolls are assigned by the school later.
        await connection.query(`UPDATE students SET grade = ?, section = ?, roll_number = NULL WHERE admission_no = ?`, [
          toClass,
          fromSection,
          row.admission_no,
        ]);
        promoted += 1;
      }

      await connection.query(
        `INSERT INTO student_promotions
           (admission_no, from_session, to_session, from_class, to_class, from_section, to_section, mode, promoted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.admission_no, fromSession, toSession, fromClass, toClass, fromSection, fromSection, mode, actor],
      );
    }

    await connection.commit();
    return NextResponse.json({ promoted, skipped, graduated, requested: studentIds.length });
  } catch (error) {
    console.error("Promotion failed:", error);
    await connection.rollback();
    return NextResponse.json({ error: "Promotion could not be saved." }, { status: 500 });
  } finally {
    connection.release();
  }
}
