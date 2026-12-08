import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { examTimetableLockName, loadExamRoster } from "@/lib/exam-workflow";
import {
  RESTRICTED_MASK,
  capacityOf,
  detectSlotConflicts,
  slotAnnouncement,
  slotBody,
  slotLabel,
  validateSlot,
  validateSittingWindow,
  type ExamOption,
  type RoomOption,
  type SectionOption,
  type SlotDraft,
  type SlotRecord,
  type SlotReview,
} from "@/lib/exam-timetable";
import { text } from "@/lib/timetable";

/**
 * Exam Management > Exam Timetable (PRD module 25).
 *
 * Draft -> Publish -> notify. Collision checks (student / room / invigilator)
 * and room capacity are re-computed server-side on every save, check and
 * publish - the screen's own check is a preview, never the authority.
 * Special accommodations live in restricted notes; only admins read/write
 * them, everyone else sees a mask.
 */

type Rows = Record<string, unknown>[];
type Query = (sql: string, execParams?: unknown[]) => Promise<Rows>;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return bad("Staff access required.", 403);
  const campus = campusFromCookie(request);

  try {
    const url = new URL(request.url);
    const slotId = Number(url.searchParams.get("id")) || 0;
    const isAdmin = user.role === "admin";
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    if (slotId) {
      const rows = (await q("SELECT * FROM exam_timetable_slots WHERE id = ?", [slotId])) as Rows;
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row || (campus && row.campus !== campus)) return bad("That exam slot is unavailable in this campus.", 404);
      if (!isAdmin && Number(row.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam slot belongs to another teacher." }, { status: 403 });
      }
      const logs = (await q("SELECT action, detail, actor, happened_at FROM exam_timetable_logs WHERE slot_id = ? ORDER BY id DESC LIMIT 50", [slotId])) as Rows;
      return NextResponse.json({
        slot: mapSlot(row, isAdmin),
        logs: logs.map((log) => ({
          action: String(log.action),
          detail: String(log.detail || ""),
          actor: String(log.actor || ""),
          happenedAt: fmtDateTime(log.happened_at),
        })),
        userRole: user.role,
      });
    }

    const mineSql = (isAdmin ? "" : " AND created_by_id = ?") + (campus ? " AND campus = ?" : "");
    const mineParams = [...(isAdmin ? [] : [user.id]), ...(campus ? [campus] : [])];

    const [campuses, sessions, exams, classes, sections, subjects, staff, rooms, slots] = await Promise.all([
      db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
      db.query("SELECT name FROM academic_years ORDER BY (status = 'Active') DESC, id DESC").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
      db
        .query(
          `SELECT id, exam_no, name, campus, academic_year_name, class_id, class_name, section_ids, section_names, subject_id, subject_name,
                  assessment_date, status
             FROM exams WHERE is_archived = 0 AND status IN ('Draft', 'Scheduled')${mineSql}
            ORDER BY assessment_date DESC, id DESC LIMIT 200`,
          mineParams,
        )
        .then(([r]) =>
          (r as Rows).map<ExamOption>((row) => ({
            id: Number(row.id),
            examNo: String(row.exam_no || ""),
            name: String(row.name || ""),
            campus: String(row.campus || ""),
            classId: row.class_id ? Number(row.class_id) : null,
            className: String(row.class_name || ""),
            sectionNames: String(row.section_names || ""),
            sectionIds: String(row.section_ids || "").split(",").map(Number).filter(Boolean),
            sessionName: String(row.academic_year_name || ""),
            subjectId: row.subject_id ? Number(row.subject_id) : null,
            subjectName: String(row.subject_name || ""),
            assessmentDate: fmtDate(row.assessment_date),
            status: String(row.status || ""),
          })),
        ),
      db.query("SELECT id, name FROM classes WHERE status = 'Active' ORDER BY id").then(([r]) => (r as { id: number; name: string }[])),
      db
        .query(
          `SELECT s.id, s.name, s.room_number, s.student_capacity, c.name AS class_name, m.campus, m.session_name,
                  (SELECT COUNT(*) FROM students st
                    WHERE st.grade = c.name AND st.section = s.name AND st.status = 'Active'
                     AND (m.campus IS NULL OR m.campus = '' OR m.campus = st.campus)) AS students
             FROM sections s JOIN classes c ON c.id = s.class_id
             LEFT JOIN section_management m ON m.section_id = s.id
            WHERE s.status = 'Active' ORDER BY c.id, s.name`,
        )
        .then(([r]) =>
          (r as Rows).map<SectionOption>((row) => ({
            id: Number(row.id),
            className: String(row.class_name || ""),
            name: String(row.name || ""),
            roomNumber: String(row.room_number || ""),
            studentCapacity: Number(row.student_capacity) || 0,
            students: Number(row.students) || 0,
            campus: String(row.campus || ""), sessionName: String(row.session_name || ""),
          })),
        ),
      db.query("SELECT id, name, code FROM subjects WHERE status = 'Active' ORDER BY name").then(([r]) => (r as { id: number; name: string; code: string }[])),
      db
        .query(
          `SELECT id, employee_id, CONCAT(first_name, ' ', IFNULL(last_name, '')) AS name, campus, designation
             FROM staff WHERE status IN ('Active', 'Probation') ORDER BY name`,
        )
        .then(([r]) =>
          (r as Rows).map((row) => ({
            id: Number(row.id),
            employeeId: String(row.employee_id || ""),
            name: String(row.name || ""),
            campus: String(row.campus || ""),
            designation: String(row.designation || ""),
          })),
        ),
      db
        .query(
          `SELECT s.room_number AS room, COALESCE(m.campus, '') AS campus, MAX(s.student_capacity) AS capacity,
                  GROUP_CONCAT(DISTINCT c.name ORDER BY c.name) AS class_name
             FROM sections s JOIN classes c ON c.id = s.class_id
             LEFT JOIN section_management m ON m.section_id = s.id
            WHERE s.room_number IS NOT NULL AND s.room_number <> '' AND s.status = 'Active'
            GROUP BY s.room_number, COALESCE(m.campus, '') ORDER BY s.room_number`,
        )
        .then(([r]) =>
          (r as Rows).map<RoomOption>((row) => ({
            room: String(row.room || ""),
            capacity: Number(row.capacity) || 0,
            className: String(row.class_name || ""),
            campus: String(row.campus || ""),
          })),
        ),
      db
        .query(
          `SELECT * FROM exam_timetable_slots WHERE 1 = 1${mineSql}
           ORDER BY exam_date DESC, id DESC LIMIT 200`,
          mineParams,
        )
        .then(([r]) => (r as Rows).map((row) => mapSlot(row as Record<string, unknown>, isAdmin))),
    ]);

    const summary = {
      total: slots.length,
      drafts: slots.filter((slot) => slot.status === "Draft").length,
      published: slots.filter((slot) => slot.status === "Published").length,
      overCapacity: slots.filter((slot) => slot.roomCapacity > 0 && slot.studentCount > slot.roomCapacity).length,
      cardsOutdated: slots.filter((slot) => slot.cardsOutdated).length,
    };

    return NextResponse.json({ options: { campuses, sessions, exams, classes, sections, subjects, staff, rooms }, slots, summary, canManage: true, userRole: user.role });
  } catch (err) {
    console.error("exam-timetable GET failed", err);
    return NextResponse.json({ error: "Exam timetable could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return bad("Staff access required.", 403);
  const campus = campusFromCookie(request);
  const raw = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("Enter valid sitting details.");
  const kind = text(raw.kind, 30) || "check";
  const lock = examTimetableLockName();
  let connection: Awaited<ReturnType<typeof db.getConnection>> | undefined;
  let locked = false;

  try {
    const session = await db.getConnection();
    connection = session;
    const q: Query = (sql, params = []) => session.query(sql, params).then(([rows]) => rows as Rows);
    if (kind !== "check") {
      const [result] = await q("SELECT GET_LOCK(?, 5) AS acquired", [lock]);
      locked = Number(result.acquired) === 1;
      if (!locked) return bad("Another timetable change is in progress. Try again shortly.", 409);
    }
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const draft = slotBody(raw);
    if (draft.id) {
      const [existing] = await q("SELECT * FROM exam_timetable_slots WHERE id = ?", [draft.id]);
      if (!existing || (campus && existing.campus !== campus)) return bad("That exam slot is unavailable in this campus.", 404);
      if (!isAdmin && Number(existing.created_by_id) !== user.id) return bad("This exam slot belongs to another teacher.", 403);
      if (raw.expectedRevision !== undefined && Number(raw.expectedRevision) !== Number(existing.revision)) {
        return bad("This sitting changed while you were editing it. Refresh and review the current revision.", 409);
      }
      if (!isAdmin) {
        draft.accommodationsRestricted = Number(existing.accommodations_restricted) === 1;
        draft.restrictedNotes = String(existing.restricted_notes || "");
      }
    } else if (!isAdmin) {
      draft.accommodationsRestricted = false;
      draft.restrictedNotes = "";
    }

    if (!draft.accommodationsRestricted) draft.restrictedNotes = "";
    const errors = validateSlot(draft);

    /* ---- check: collisions + capacity, nothing written ---- */
    if (kind === "check" || kind === "save-draft") {
      if (!errors.length) errors.push(...await validateCatalog(q, draft, campus, isAdmin ? null : user.id));
      const review = await reviewFor(q, draft, errors);
      if (kind === "check") {
        return NextResponse.json(review as SlotReview & { ok: boolean });
      }
      if (review.errors.length) {
        return NextResponse.json({ error: review.errors[0], review }, { status: 400 });
      }
    }

    /* ---- save-draft ---- */
    if (kind === "save-draft") {
      const counts = await resolveCounts(q, draft);
      try {
        await session.beginTransaction();
        let slotId = Number(draft.id) || 0;
        if (slotId) {
          const [rows] = (await session.query("SELECT status, created_by_id FROM exam_timetable_slots WHERE id = ?", [slotId])) as unknown as [Rows];
          const existing = rows[0] as Record<string, unknown> | undefined;
          if (!existing) {
            await session.rollback();
            return bad("That exam slot no longer exists.");
          }
          if (!isAdmin && Number(existing.created_by_id) !== Number(user.id)) {
            await session.rollback();
            return NextResponse.json({ error: "This exam slot belongs to another teacher." }, { status: 403 });
          }
          if (String(existing.status) !== "Draft") {
            await session.rollback();
            return NextResponse.json({ error: "Only Draft slots can be edited. Publish a new version instead." }, { status: 409 });
          }
          await session.query(
            `UPDATE exam_timetable_slots SET
               campus = ?, session_name = ?, exam_id = ?, exam_no = ?, exam_label = ?,
               class_id = ?, class_name = ?, section_ids = ?, section_names = ?,
               subject_id = ?, subject_name = ?, exam_date = ?, start_time = ?, end_time = ?,
               room = ?, room_capacity = ?, invigilator_id = ?, invigilator_name = ?,
               student_count = ?, accommodations_restricted = ?, restricted_notes = ?,
               notify_parents = ?, notify_staff = ?, updated_at = NOW()
             WHERE id = ?`,
            [
              draft.campus, draft.sessionName, draft.examId, draft.examNo, draft.examLabel,
              draft.classId, draft.className, draft.sectionIds.join(","), draft.sectionNames.join(","),
              draft.subjectId, draft.subjectName, draft.examDate, draft.startTime, draft.endTime,
              draft.room, counts.roomCapacity, draft.invigilatorId, draft.invigilatorName,
              counts.studentCount, draft.accommodationsRestricted ? 1 : 0, draft.restrictedNotes,
              draft.notifyParents ? 1 : 0, draft.notifyStaff ? 1 : 0, slotId,
            ],
          );
          await session.query("INSERT INTO exam_timetable_logs (slot_id, action, detail, actor) VALUES (?, 'Draft updated', ?, ?)", [
            slotId,
            `${draft.examLabel} - ${slotLabel(draft)} - ${counts.studentCount} students, room ${draft.room}`,
            actor,
          ]);
        } else {
          const [insResult] = (await session.query(
            `INSERT INTO exam_timetable_slots
               (campus, session_name, exam_id, exam_no, exam_label, class_id, class_name,
                section_ids, section_names, subject_id, subject_name, exam_date, start_time, end_time,
                room, room_capacity, invigilator_id, invigilator_name, student_count,
                accommodations_restricted, restricted_notes, notify_parents, notify_staff,
                status, created_by, created_by_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?)`,
            [
              draft.campus, draft.sessionName, draft.examId, draft.examNo, draft.examLabel,
              draft.classId, draft.className, draft.sectionIds.join(","), draft.sectionNames.join(","),
              draft.subjectId, draft.subjectName, draft.examDate, draft.startTime, draft.endTime,
              draft.room, counts.roomCapacity, draft.invigilatorId, draft.invigilatorName,
              counts.studentCount, draft.accommodationsRestricted ? 1 : 0, draft.restrictedNotes,
              draft.notifyParents ? 1 : 0, draft.notifyStaff ? 1 : 0, actor, user.id,
            ],
          )) as unknown as [{ insertId: number }];
          slotId = Number(insResult.insertId);
          await session.query("INSERT INTO exam_timetable_logs (slot_id, action, detail, actor) VALUES (?, 'Draft created', ?, ?)", [
            slotId,
            `${draft.examLabel} - ${slotLabel(draft)} - ${counts.studentCount} students, room ${draft.room}`,
            actor,
          ]);
        }
        await session.commit();
        return NextResponse.json({ message: "Draft saved.", slotId, review: await reviewFor(q, { ...draft, id: slotId }, errors) });
      } catch (err) {
        await session.rollback();
        throw err;
      }
    }

    /* ---- publish ---- */
    if (kind === "publish") {
      const slotId = Number(draft.id) || 0;
      if (!slotId) return bad("Save the draft before publishing.");
      const rows = (await q("SELECT * FROM exam_timetable_slots WHERE id = ?", [slotId])) as Rows;
      const existing = rows[0] as Record<string, unknown> | undefined;
      if (!existing) return bad("That exam slot no longer exists.");
      if (!isAdmin && Number(existing.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam slot belongs to another teacher." }, { status: 403 });
      }
      if (String(existing.status) !== "Draft") {
        return NextResponse.json({ error: "Only Draft slots can be published." }, { status: 409 });
      }

      const saved = mapSlot(existing, true);
      const errors = validateSlot(saved);
      if (!errors.length) errors.push(...await validateCatalog(q, saved, campus, isAdmin ? null : user.id));
      const review = await reviewFor(q, saved, errors);
      if (review.errors.length) return NextResponse.json({ error: review.errors[0], review }, { status: 400 });
      const blocking = review.conflicts.filter((conflict) => conflict.severity === "error");
      if (blocking.length) {
        return NextResponse.json({ error: "Publishing is refused while a collision exists.", review }, { status: 409 });
      }
      if (review.capacity.status === "over") {
        return NextResponse.json({ error: review.capacity.message, review }, { status: 409 });
      }

      const announcement = slotAnnouncement(saved);
      const revision = await sittingRevision(q, { ...saved, status: "Published" });
      const [cardRun] = saved.examId ? await q("SELECT MAX(generated_at) AS issued, MIN(timetable_revision) AS revision FROM exam_admit_cards WHERE exam_id = ?", [saved.examId]) : [];
      try {
        await session.beginTransaction();
        await session.query(
          `UPDATE exam_timetable_slots SET status = 'Published', published_at = NOW(), published_by = ?, student_count = ?, room_capacity = ?,
           revision = ?, admit_cards_issued_at = ?, admit_cards_revision = ?, updated_at = NOW() WHERE id = ?`,
          [actor, review.capacity.studentCount, review.capacity.roomCapacity, revision, cardRun?.issued ?? null, Number(cardRun?.revision || 0), slotId],
        );
        const delivery = await notifySitting(session, q, saved, announcement);
        await session.query("INSERT INTO exam_timetable_logs (slot_id, action, detail, actor) VALUES (?, 'Published', ?, ?)", [
          slotId,
          `${announcement} ${delivery}`.slice(0, 255),
          actor,
        ]);
        await session.commit();
        return NextResponse.json({
          message: `Published for ${review.capacity.studentCount} student(s) at ${saved.room}. ${delivery}`,
          review,
        });
      } catch (err) {
        await session.rollback();
        throw err;
      }
    }

    /* ---- delete (drafts only) ---- */
    if (kind === "delete") {
      const slotId = Number(draft.id) || 0;
      if (!slotId) return bad("No exam slot selected.");
      const rows = (await q("SELECT status, created_by_id FROM exam_timetable_slots WHERE id = ?", [slotId])) as Rows;
      const existing = rows[0];
      if (!existing) return bad("That exam slot no longer exists.");
      if (!isAdmin && Number(existing.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam slot belongs to another teacher." }, { status: 403 });
      }
      if (String(existing.status) !== "Draft") {
        return NextResponse.json({ error: "Published slots are never deleted. Archive or supersede them instead." }, { status: 409 });
      }
      await q("DELETE FROM exam_timetable_slots WHERE id = ?", [slotId]);
      return NextResponse.json({ message: "Draft deleted." });
    }

    /* ---- reschedule (with reason) ----
       A published sitting is never silently moved: the change lands as a
       numbered revision, and issued admit cards become outdated. */
    if (kind === "reschedule") {
      const slotId = Number(draft.id) || 0;
      if (!slotId) return bad("No exam slot selected.");
      const examDate = text(raw.examDate, 32);
      const startTime = text(raw.startTime, 16);
      const endTime = text(raw.endTime, 16);
      const reason = text(raw.reason, 255).trim();
      const windowError = validateSittingWindow(examDate, startTime, endTime);
      if (windowError) return bad(windowError);
      if (reason.length < 3) return bad("A reason is required to reschedule a sitting.");
      const rows = (await q("SELECT * FROM exam_timetable_slots WHERE id = ?", [slotId])) as Rows;
      const existing = rows[0] as Record<string, unknown> | undefined;
      if (!existing) return bad("That exam slot no longer exists.");
      if (!isAdmin && Number(existing.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam slot belongs to another teacher." }, { status: 403 });
      }
      const saved = mapSlot(existing, isAdmin);
      if (saved.examDate === examDate && saved.startTime === startTime && saved.endTime === endTime) return bad("Choose a different date or time.");
      const modified = { ...saved, examDate, startTime, endTime };
      const errors = validateSlot(modified);
      if (errors.length) return bad(errors[0]);
      const others = await loadOthersOnDate(q, examDate, slotId);
      const conflicts = detectSlotConflicts(modified, others).filter((conflict) => conflict.severity === "error");
      if (conflicts.length) {
        return NextResponse.json(
          { error: "The new time collides with another sitting.", review: { errors: [], conflicts, capacity: capacityOf(saved.studentCount, saved.roomCapacity) } },
          { status: 409 },
        );
      }
      const isPublished = saved.status === "Published";
      const revision = await sittingRevision(q, saved);
      const delivery = await recordSittingChange(session, q, modified, revision, actor, "Draft rescheduled",
        `Moved from ${saved.examDate} ${saved.startTime}–${saved.endTime} to ${examDate} ${startTime}–${endTime}. ${reason}`,
        () => q("UPDATE exam_timetable_slots SET exam_date = ?, start_time = ?, end_time = ?, revision = ?, updated_at = NOW() WHERE id = ?",
          [examDate, startTime, endTime, revision, slotId]));
      return NextResponse.json({
        message: isPublished
          ? `Revision ${revision} published. Sitting moved to ${examDate} ${startTime}–${endTime}. ${delivery}`
          : `Draft rescheduled to ${examDate} ${startTime}-${endTime}.`,
      });
    }

    /* ---- substitute invigilator ---- */
    if (kind === "substitute-invigilator") {
      const slotId = Number(draft.id) || 0;
      if (!slotId) return bad("No exam slot selected.");
      const invigilatorId = Number(raw.invigilatorId) || 0;
      const reason = text(raw.reason, 255).trim();
      if (!invigilatorId) return bad("Choose the new invigilator.");
      if (reason.length < 3) return bad("A reason is required to substitute an invigilator.");
      const rows = (await q("SELECT * FROM exam_timetable_slots WHERE id = ?", [slotId])) as Rows;
      const existing = rows[0] as Record<string, unknown> | undefined;
      if (!existing) return bad("That exam slot no longer exists.");
      if (!isAdmin && Number(existing.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam slot belongs to another teacher." }, { status: 403 });
      }
      const saved = mapSlot(existing, isAdmin);
      const [staff] = await q(`SELECT TRIM(CONCAT_WS(' ', first_name, last_name)) AS name FROM staff
        WHERE id = ? AND status IN ('Active','Probation') AND (campus = ? OR campus = '')`, [invigilatorId, saved.campus]);
      const invigilatorName = String(staff?.name || "");
      if (!invigilatorName) return bad("Choose an available invigilator for this campus.");
      if (saved.invigilatorId === invigilatorId) return bad("That is already the invigilator on duty.");
      const modified = { ...saved, invigilatorId, invigilatorName };
      const others = await loadOthersOnDate(q, saved.examDate, slotId);
      const conflicts = detectSlotConflicts(modified, others)
        .filter((conflict) => conflict.severity === "error" && conflict.kind === "invigilator");
      if (conflicts.length) {
        return NextResponse.json(
          { error: conflicts[0].message, review: { errors: [], conflicts, capacity: capacityOf(saved.studentCount, saved.roomCapacity) } },
          { status: 409 },
        );
      }
      const isPublished = saved.status === "Published";
      const revision = await sittingRevision(q, saved);
      const delivery = await recordSittingChange(session, q, modified, revision, actor, "Draft updated",
        `Invigilator ${saved.invigilatorName || "none"} replaced by ${invigilatorName}. ${reason}`,
        () => q("UPDATE exam_timetable_slots SET invigilator_id = ?, invigilator_name = ?, revision = ?, updated_at = NOW() WHERE id = ?",
          [invigilatorId, invigilatorName, revision, slotId]), saved.invigilatorId);
      return NextResponse.json({
        message: isPublished
          ? `Revision ${revision} published. ${invigilatorName} now invigilates this sitting. ${delivery}`
          : `Draft invigilator set to ${invigilatorName}.`,
      });
    }

    /* ---- admit-card issuance marker ----
       Cards carry the revision they were printed from; any later revision
       makes them outdated, which the Manage screen surfaces as a notice. */
    if (kind === "issue-admit-cards") {
      const slotId = Number(draft.id) || 0;
      if (!slotId) return bad("No exam slot selected.");
      const rows = (await q("SELECT * FROM exam_timetable_slots WHERE id = ?", [slotId])) as Rows;
      const existing = rows[0] as Record<string, unknown> | undefined;
      if (!existing) return bad("That exam slot no longer exists.");
      if (!isAdmin && Number(existing.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam slot belongs to another teacher." }, { status: 403 });
      }
      if (String(existing.status) !== "Published") {
        return bad("Admit cards are issued for published sittings only.");
      }
      if (!existing.exam_id) return bad("Link a published exam and generate its admit cards first.", 409);
      const [latest] = await q("SELECT MAX(revision) AS revision FROM exam_timetable_slots WHERE exam_id = ? AND status = 'Published'", [existing.exam_id]);
      const [cards] = await q("SELECT COUNT(*) AS count, MIN(timetable_revision) AS revision FROM exam_admit_cards WHERE exam_id = ?", [existing.exam_id]);
      if (!Number(cards.count) || Number(cards.revision) < Number(latest.revision)) return bad("Generate cards in Admit Cards for the latest timetable before marking them issued.", 409);
      const reissue = Boolean(existing.admit_cards_issued_at);
      await q("UPDATE exam_timetable_slots SET admit_cards_issued_at = NOW(), admit_cards_revision = revision, updated_at = NOW() WHERE id = ?", [slotId]);
      await q("INSERT INTO exam_timetable_logs (slot_id, action, detail, actor) VALUES (?, ?, ?, ?)", [
        slotId,
        reissue ? "Admit cards reissued" : "Admit cards issued",
        `Marked against revision ${Number(existing.revision) || 0}`,
        actor,
      ]);
      return NextResponse.json({ message: reissue ? "Admit cards marked reissued against the current revision." : "Admit cards marked issued against the current revision." });
    }

    return bad("Unknown action.");
  } catch (err) {
    console.error("exam-timetable POST failed", err);
    return NextResponse.json({ error: "The action could not be completed." }, { status: 500 });
  } finally {
    if (connection) {
      try {
        if (locked) await connection.query("SELECT RELEASE_LOCK(?)", [lock]);
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  }
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function sittingRoster(q: Query, slot: SlotDraft) {
  return loadExamRoster(q, { class_name: slot.className, campus: slot.campus, academic_year_name: slot.sessionName, section_names: slot.sectionNames.join(",") });
}

async function validateCatalog(q: Query, slot: SlotDraft, campus: string, owner: number | null) {
  if (campus && slot.campus !== campus) return ["Choose a campus within the current campus selection."];
  const [[activeCampus], [year], [schoolClass], [subject], [staff], [exam]] = await Promise.all([
    q("SELECT name FROM campuses WHERE status = 'Active' AND name = ?", [slot.campus]),
    q("SELECT name FROM academic_years WHERE name = ?", [slot.sessionName]),
    q("SELECT id, name FROM classes WHERE status = 'Active' AND name = ?", [slot.className]),
    q(`SELECT id, name FROM subjects WHERE status = 'Active' AND ${slot.subjectId ? "id = ?" : "name = ?"}`, [slot.subjectId ?? slot.subjectName]),
    q(`SELECT id, TRIM(CONCAT_WS(' ', first_name, last_name)) AS name FROM staff
       WHERE status IN ('Active','Probation') AND (campus = ? OR campus = '')
       AND ${slot.invigilatorId ? "id = ?" : "TRIM(CONCAT_WS(' ', first_name, last_name)) = ?"} LIMIT 2`,
      [slot.campus, slot.invigilatorId ?? slot.invigilatorName]),
    slot.examId ? q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [slot.examId]) : [],
  ]);
  if (!activeCampus || !year || !schoolClass || !subject || !staff) return ["Choose an available campus, session, class, subject and invigilator from the catalog."];
  if (slot.examId && (!exam || (owner !== null && Number(exam.created_by_id) !== owner) || exam.campus !== activeCampus.name ||
      exam.academic_year_name !== year.name || exam.class_name !== schoolClass.name || exam.subject_name !== subject.name)) {
    return ["The linked exam must match the selected campus, session, class and subject."];
  }
  const sections = await q(`SELECT s.id, s.name FROM sections s LEFT JOIN section_management m ON m.section_id = s.id
    WHERE s.class_id = ? AND s.status = 'Active' AND s.name IN (?)
    AND (COALESCE(m.campus, '') = '' OR m.campus = ?) AND (COALESCE(m.session_name, '') = '' OR m.session_name = ?)`,
    [schoolClass.id, slot.sectionNames, activeCampus.name, year.name]);
  if (sections.length !== slot.sectionNames.length || (slot.sectionIds.length && !sections.every((section) => slot.sectionIds.includes(Number(section.id))))) {
    return ["Choose sections for this class, campus and session."];
  }
  const registeredSections = String(exam?.section_names || "").split(",").map((name) => name.trim()).filter(Boolean);
  if (registeredSections.length && sections.some((section) => !registeredSections.includes(String(section.name)))) return ["Choose sections assigned to the linked exam."];
  Object.assign(slot, {
    campus: String(activeCampus.name), sessionName: String(year.name), classId: Number(schoolClass.id), className: String(schoolClass.name),
    subjectId: Number(subject.id), subjectName: String(subject.name), invigilatorId: Number(staff.id), invigilatorName: String(staff.name),
    examNo: String(exam?.exam_no || ""), sectionIds: sections.map((section) => Number(section.id)), sectionNames: sections.map((section) => String(section.name)),
  });
  return [];
}

async function sittingRevision(q: Query, slot: SlotRecord) {
  if (slot.status === "Draft") return slot.revision;
  const [linked] = slot.examId ? await q("SELECT MAX(revision) AS revision FROM exam_timetable_slots WHERE exam_id = ? AND status = 'Published'", [slot.examId]) : [];
  return Math.max(slot.revision, Number(linked?.revision || 0)) + 1;
}

async function recordSittingChange(connection: Awaited<ReturnType<typeof db.getConnection>>, q: Query, slot: SlotRecord, revision: number,
  actor: string, draftAction: string, detail: string, write: () => Promise<unknown>, previousInvigilator?: number | null) {
  await connection.beginTransaction();
  try {
    await write();
    const isPublished = slot.status === "Published";
    const delivery = isPublished ? await notifySitting(connection, q, slot, slotAnnouncement(slot), `Exam timetable updated · r${revision}`, previousInvigilator) : "";
    await q("INSERT INTO exam_timetable_logs (slot_id, action, detail, actor) VALUES (?, ?, ?, ?)",
      [slot.id, isPublished ? `Revision ${revision} published` : draftAction, (detail + (delivery ? " " + delivery : "")).slice(0, 255), actor]);
    await connection.commit();
    return delivery;
  } catch (err) {
    await connection.rollback();
    throw err;
  }
}

async function notifySitting(connection: Awaited<ReturnType<typeof db.getConnection>>, q: Query, slot: SlotRecord, announcement: string,
  title = "Exam timetable published", previousInvigilator?: number | null) {
  const summaries = [];
  if (slot.notifyParents) {
    const students = await sittingRoster(q, slot);
    const parents = students.length ? await q(`SELECT DISTINCT p.id, p.phone FROM parent_student_links l
      JOIN parent_accounts p ON p.id = l.parent_id AND p.status = 'Active' WHERE l.admission_no IN (?)`,
      [students.map((student) => student.admission_no)]) : [];
    if (parents.length) await connection.query("INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body) VALUES ?",
      [parents.map((parent) => ["parent", parent.id, "Exam Timetable", title, announcement])]);
    const sms = new Set(parents.map((parent) => String(parent.phone || "").replace(/[^\d+]/g, "")).filter(Boolean)).size;
    if (sms) await connection.query(`INSERT INTO exam_timetable_notifications (slot_id, channel, audience, recipients, message, status, detail)
      VALUES (?, 'SMS', 'Parents', ?, ?, 'Queued', 'SMS delivery is pending.')`, [slot.id, sms, announcement.slice(0, 255)]);
    summaries.push(`${parents.length} parent inbox notification(s)${sms ? ` and ${sms} SMS queued` : ""}.`);
  }
  if (slot.notifyStaff) {
    const staff = await q(`SELECT u.id, u.role FROM users u JOIN staff s ON
      u.email COLLATE utf8mb4_unicode_ci = s.email COLLATE utf8mb4_unicode_ci
      WHERE s.status IN ('Active','Probation') AND (s.id IN (?) OR s.id IN (
        SELECT teacher_staff_id FROM section_management WHERE section_id IN (?)))
      UNION SELECT u.id, u.role FROM users u JOIN sections s ON s.class_teacher_id = u.id
        LEFT JOIN section_management m ON m.section_id = s.id WHERE s.id IN (?) AND m.teacher_staff_id IS NULL`,
    [[slot.invigilatorId, previousInvigilator ?? null], slot.sectionIds.length ? slot.sectionIds : [0], slot.sectionIds.length ? slot.sectionIds : [0]]);
    if (staff.length) {
      await connection.query("INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body) VALUES ?",
        [staff.map((user) => [user.role, user.id, "Exam Timetable", title, announcement])]);
      await connection.query(`INSERT INTO exam_timetable_notifications (slot_id, channel, audience, recipients, message, status, detail)
        VALUES (?, 'App', 'Staff', ?, ?, 'Sent', 'Added to the staff notification inbox.')`, [slot.id, staff.length, announcement.slice(0, 255)]);
    }
    summaries.push(`${staff.length} staff inbox notification(s).`);
  }
  return summaries.join(" ");
}

/** Everything the collision engine needs, resolved against live data. */
async function reviewFor(
  q: (sql: string, execParams?: unknown[]) => Promise<Rows>,
  draft: SlotDraft,
  errors: string[],
): Promise<SlotReview> {
  if (errors.length) return { errors, conflicts: [], capacity: capacityOf(0, 0) };
  const [others, counts] = await Promise.all([loadOthersOnDate(q, draft.examDate, Number(draft.id) || 0), resolveCounts(q, draft)]);
  const conflicts = errors.length ? [] : detectSlotConflicts(draft, others);
  return { errors, conflicts, capacity: capacityOf(counts.studentCount, counts.roomCapacity) };
}

/** Every live slot on one exam date - the window reschedule/substitution clash against. */
async function loadOthersOnDate(
  q: (sql: string, execParams?: unknown[]) => Promise<Rows>,
  examDate: string,
  excludeId: number,
): Promise<SlotRecord[]> {
  const rows = (await q(
    `SELECT * FROM exam_timetable_slots
      WHERE status = 'Published' AND id <> ? AND exam_date = ?
      ORDER BY start_time`,
    [excludeId, examDate],
  )) as Rows;
  return rows.map((row) => mapSlot(row as Record<string, unknown>, true));
}

/** Students expected and the room's seats, both from live school data. */
async function resolveCounts(
  q: (sql: string, execParams?: unknown[]) => Promise<Rows>,
  draft: SlotDraft,
): Promise<{ studentCount: number; roomCapacity: number }> {
  const studentCount = (await sittingRoster(q, draft)).length;
  let roomCapacity = 0;
  if (draft.room) {
    const rows = (await q(
      `SELECT COALESCE(MAX(CASE WHEN m.campus = ? THEN s.student_capacity END), MAX(s.student_capacity)) AS cap
       FROM sections s LEFT JOIN section_management m ON m.section_id = s.id
       WHERE s.room_number = ? AND s.status = 'Active' AND (m.campus = ? OR COALESCE(m.campus, '') = '')`,
      [draft.campus, draft.room, draft.campus],
    )) as Rows;
    roomCapacity = Number(rows[0]?.cap) || 0;
  }
  return { studentCount, roomCapacity };
}

function mapSlot(row: Record<string, unknown>, isAdmin: boolean): SlotRecord {
  const sectionNames = String(row.section_names || "").split(",").map((name) => name.trim()).filter(Boolean);
  const draft: SlotDraft = {
    campus: String(row.campus || ""),
    sessionName: String(row.session_name || ""),
    examId: row.exam_id ? Number(row.exam_id) : null,
    examNo: String(row.exam_no || ""),
    examLabel: String(row.exam_label || ""),
    classId: row.class_id ? Number(row.class_id) : null,
    className: String(row.class_name || ""),
    sectionIds: String(row.section_ids || "").split(",").map(Number).filter((id) => Number.isFinite(id) && id > 0),
    sectionNames,
    subjectId: row.subject_id ? Number(row.subject_id) : null,
    subjectName: String(row.subject_name || ""),
    examDate: fmtDate(row.exam_date),
    startTime: String(row.start_time || "").slice(0, 5),
    endTime: String(row.end_time || "").slice(0, 5),
    room: String(row.room || ""),
    invigilatorId: row.invigilator_id ? Number(row.invigilator_id) : null,
    invigilatorName: String(row.invigilator_name || ""),
    accommodationsRestricted: Number(row.accommodations_restricted) === 1,
    restrictedNotes: isAdmin ? String(row.restricted_notes || "") : row.restricted_notes ? RESTRICTED_MASK : "",
    notifyParents: Number(row.notify_parents) === 1,
    notifyStaff: Number(row.notify_staff) === 1,
  };
  const studentCount = Number(row.student_count) || 0;
  const roomCapacity = Number(row.room_capacity) || 0;
  const status = String(row.status || "Draft") as "Draft" | "Published";
  const revision = Number(row.revision) || 0;
  const admitCardsIssuedAt = fmtDateTime(row.admit_cards_issued_at);
  const admitCardsRevision = Number(row.admit_cards_revision) || 0;
  return {
    ...draft,
    id: Number(row.id),
    status,
    roomCapacity,
    studentCount,
    publishedAt: fmtDateTime(row.published_at),
    publishedBy: String(row.published_by || ""),
    createdBy: String(row.created_by || ""),
    label: slotLabel(draft),
    revision,
    admitCardsIssuedAt,
    admitCardsRevision,
    cardsOutdated: status === "Published" && Boolean(admitCardsIssuedAt) && revision > admitCardsRevision,
  };
}

function fmtDate(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
