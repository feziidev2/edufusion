import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { examTimetableLockName, loadExamRoster } from "@/lib/exam-workflow";

/**
 * Exam Management > Print Admit Cards / Slips (PRD).
 *
 *   "Exam/class/students > eligibility and exam registration check >
 *    student photo, roll number, subjects, schedule/center aur
 *    instructions preview > generate with unique verification code >
 *    print. Fee-based hold sirf explicit school policy/authorized
 *    exception se; reason internal record par ho."
 *
 * Contract:
 *  - Eligibility: Active student enrolled in the exam's class AND one of
 *    the exam's sections = "exam registration". Everyone else is listed
 *    as not registered — never issued a card silently.
 *  - Fee hold is OFF by default. It only applies when the generator
 *    explicitly picks the school policy "Hold outstanding dues", and any
 *    held card is printable only after an authorized exception
 *    (administrator) that records who/when/why on the card itself.
 *  - Each card carries a unique verification code (EAC-XXXXXX). A
 *    regeneration rotates codes: stale printouts fail verification.
 *  - Schedule/center comes from the exam's PUBLISHED timetable slots;
 *    the snapshot records the timetable revision it was issued against.
 *    A later revision flags printed cards as outdated (regenerate).
 *  - Printing is recorded (count + last printed) for accountability.
 *    Audit through the exam's exam_events trail (`event LIKE 'AdmitCard%'`).
 */

type Rows = Record<string, unknown>[];

const DEFAULT_INSTRUCTIONS = [
  "Report at the examination hall 30 minutes before the scheduled time.",
  "Carry this admit card and your school ID — entry without the admit card is not allowed.",
  "Mobile phones and electronic devices are strictly prohibited in the hall.",
  "Latecomers will not be given extra time after the paper starts.",
  "Follow the invigilator's instructions at all times.",
];

const CARD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function newVerifyCode() {
  let code = "EAC-";
  for (let i = 0; i < 6; i++) code += CARD_ALPHABET[Math.floor(Math.random() * CARD_ALPHABET.length)];
  return code;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const examId = Number(url.searchParams.get("examId")) || 0;
    const verifyCode = url.searchParams.get("verifyCode") || "";
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND (created_by_id = ? OR coordinator = ?)";
    const mineParams = isAdmin ? [] : [user.id, user.name];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ================= public-ish verification lookup (session required) ================= */
    if (verifyCode) {
      const cRows = (await q("SELECT * FROM exam_admit_cards WHERE verify_code = ?", [verifyCode])) as Rows;
      const c = cRows[0] as Record<string, unknown> | undefined;
      if (!c) return NextResponse.json({ found: false });
      return NextResponse.json({ found: true, card: mapCard(c), expiredCode: false });
    }

    /* ================= exam detail: eligibility + cards ================= */
    if (examId && url.searchParams.get("photos") === "1") {
      /* lazy photo fetch for the print preview only (payload stays light elsewhere) */
      const cRows = (await q(
        `SELECT c.student_id, s.profile_photo FROM exam_admit_cards c
           JOIN students s ON s.id = c.student_id
          WHERE c.exam_id = ? AND c.status = 'Active'`,
        [examId],
      )) as Rows;
      const photos: Record<string, string> = {};
      for (const r of cRows as Rows[number][]) {
        if (r.profile_photo) photos[String(r.student_id)] = String(r.profile_photo);
      }
      return NextResponse.json({ photos });
    }

    if (examId) {
      const eRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
      const e = eRows[0] as Record<string, unknown> | undefined;
      if (!e) return NextResponse.json({ error: "That exam no longer exists." }, { status: 404 });
      if (!isAdmin && Number(e.created_by_id) !== Number(user.id) && String(e.coordinator || "") !== String(user.name || "")) {
        return NextResponse.json({ error: "This exam belongs to another coordinator." }, { status: 403 });
      }

      const registered = await loadExamRoster(q, e);
      const studentIds = registered.map((r) => Number(r.id));
      const photos = studentIds.length ? await q("SELECT id FROM students WHERE id IN (?) AND profile_photo IS NOT NULL AND profile_photo <> ''", [studentIds]) : [];
      const studentsWithPhotos = new Set(photos.map((row) => Number(row.id)));
      const dues = studentIds.length
        ? (await q(
            `SELECT admission_no, SUM(total - paid_amount) outstanding FROM fee_invoices
              WHERE status IN ('Issued','Partially Paid','Overdue') AND admission_no IN (?)
              GROUP BY admission_no`,
            [registered.map((r) => String(r.admission_no || ""))],
          )) as Rows
        : [];
      const duesOf = (admissionNo: string) => {
        const d = (dues as Rows[number][]).find((x) => String(x.admission_no) === String(admissionNo || ""));
        return d && Number(d.outstanding) > 0 ? Math.round(Number(d.outstanding) * 100) / 100 : 0;
      };

      const cards = (await q("SELECT * FROM exam_admit_cards WHERE exam_id = ? ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name", [examId])) as Rows;
      const slots = (await q(
        "SELECT * FROM exam_timetable_slots WHERE exam_id = ? AND status = 'Published' ORDER BY exam_date, start_time",
        [examId],
      )) as Rows;
      const latestRevision = Math.max(0, ...(slots as Rows[number][]).map((s) => Number(s.revision) || 0));
      const events = (await q(
        "SELECT event, actor, note, happened_at AS created_at FROM exam_events WHERE exam_id = ? AND event LIKE 'AdmitCard%' ORDER BY id DESC LIMIT 50",
        [examId],
      )) as Rows;

      return NextResponse.json({
        exam: mapExam(e),
        eligibility: registered.map((r) => ({
          studentId: Number(r.id),
          admissionNo: String(r.admission_no || ""),
          fullName: String(r.full_name || ""),
          section: String(r.section || ""),
          rollNumber: String(r.roll_number || ""),
          hasPhoto: studentsWithPhotos.has(Number(r.id)),
          outstanding: duesOf(String(r.admission_no || "")),
          cardStatus: mapCardOrNull((cards as Rows[number][]).find((c) => Number(c.student_id) === Number(r.id)))?.status ?? "",
        })),
        cards: cards.map((c) => ({ ...mapCard(c), outdated: latestRevision > 0 && Number(c.timetable_revision) < latestRevision })),
        slots: (slots as Rows[number][]).map((s) => ({
          subject: String(s.subject_name || ""),
          date: fmtDate(s.exam_date),
          startTime: String(s.start_time || "").slice(0, 5),
          endTime: String(s.end_time || "").slice(0, 5),
          room: String(s.room || ""),
          revision: Number(s.revision) || 0,
        })),
        latestRevision,
        events: events.map((ev) => ({ event: String(ev.event), actor: String(ev.actor), note: String(ev.note || ""), createdAt: fmtDateTime(ev.created_at) })),
        defaultInstructions: DEFAULT_INSTRUCTIONS,
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    const exams = (await q(
      `SELECT * FROM exams WHERE is_archived = 0${mineSql} AND status IN ('Approved','Published','Locked')
        ORDER BY assessment_date DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const cardRows = (await q("SELECT * FROM exam_admit_cards", [])) as Rows;
    const grouped = new Map<number, Rows[number][]>();
    for (const c of cardRows as Rows[number][]) {
      (grouped.get(Number(c.exam_id)) ?? grouped.set(Number(c.exam_id), []).get(Number(c.exam_id))!).push(c);
    }
    const runs = [...grouped.entries()].map(([id, rows]) => ({
      examId: id,
      examName: String(rows[0].exam_name),
      className: String(rows[0].class_name),
      generatedAt: rows[0].generated_at ? fmtDateTime(rows[0].generated_at) : "",
      generatedBy: String(rows[0].generated_by || ""),
      total: rows.length,
      holds: rows.filter((r) => String(r.status) === "Hold").length,
      printed: rows.filter((r) => Number(r.printed_count) > 0).length,
    }));
    return NextResponse.json({
      exams: exams.map(mapExam),
      runs,
      summary: { totalCards: cardRows.length, holds: runs.reduce((a, r) => a + r.holds, 0), printed: runs.reduce((a, r) => a + r.printed, 0), exams: exams.length },
      userRole: user.role,
    });
  } catch (err) {
    console.error("exam admit-cards GET failed", err);
    return NextResponse.json({ error: "Exams could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const logEvent = (examId: number, event: string, note: string) =>
      q("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [examId, event, actor, note]);

    const examId = Number(body.examId) || 0;
    if (!examId) return bad("Select the exam.");
    const eRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
    const e = eRows[0] as Record<string, unknown> | undefined;
    if (!e) return bad("That exam no longer exists.");
    if (!isAdmin && Number(e.created_by_id) !== Number(user.id) && String(e.coordinator || "") !== String(user.name || "")) {
      return NextResponse.json({ error: "Only the exam's coordinator or an administrator may manage admit cards." }, { status: 403 });
    }

    /* ============ generate (unique codes, policy-gated fee hold) ============ */
    if (kind === "generate") {
      const connection = await db.getConnection();
      const lock = examTimetableLockName();
      const select = (sql: string, params: unknown[] = []) => connection.query(sql, params).then(([rows]) => rows as Rows);
      let acquired = false;
      try {
        const [result] = await select("SELECT GET_LOCK(?, 5) AS acquired", [lock]);
        acquired = Number(result.acquired) === 1;
        if (!acquired) return NextResponse.json({ error: "A timetable change is in progress. Try again shortly." }, { status: 409 });
        await connection.beginTransaction();
        const feeHoldPolicy = String(body.feeHoldPolicy || "Disabled") === "Hold outstanding dues" ? "Hold outstanding dues" : "Disabled";
        const instructions = Array.isArray(body.instructions)
          ? (body.instructions as unknown[]).map((x) => text(x, 160)).filter(Boolean).slice(0, 10)
          : DEFAULT_INSTRUCTIONS;

        const registered = await loadExamRoster(select, e);
        if (!registered.length) return bad("No registered students for this exam's class/sections.");

        /* outstanding dues per student (policy input, not the decision itself) */
        const duesRows = feeHoldPolicy === "Hold outstanding dues"
          ? (await select(
              `SELECT admission_no, SUM(total - paid_amount) outstanding FROM fee_invoices
                WHERE status IN ('Issued','Partially Paid','Overdue') AND admission_no IN (?)
                GROUP BY admission_no`,
              [registered.map((r) => String(r.admission_no || ""))],
            )) as Rows
          : [];
        const duesOf = (admissionNo: string) => {
          const d = (duesRows as Rows[number][]).find((x) => String(x.admission_no) === String(admissionNo || ""));
          return d && Number(d.outstanding) > 0 ? Math.round(Number(d.outstanding) * 100) / 100 : 0;
        };

        /* schedule snapshot from PUBLISHED timetable slots */
        const slots = (await select(
          "SELECT * FROM exam_timetable_slots WHERE exam_id = ? AND status = 'Published' ORDER BY exam_date, start_time",
          [examId],
        )) as Rows;
        const latestRevision = Math.max(0, ...(slots as Rows[number][]).map((s) => Number(s.revision) || 0));
        const schedule = (slots as Rows[number][]).map((s) => ({
          subject: String(s.subject_name || ""),
          date: fmtDate(s.exam_date),
          startTime: String(s.start_time || "").slice(0, 5),
          endTime: String(s.end_time || "").slice(0, 5),
          room: String(s.room || ""),
        }));

        /* regeneration rotates codes: full refresh for this exam */
        const existing = (await select("SELECT COUNT(*) n FROM exam_admit_cards WHERE exam_id = ?", [examId])) as Rows;
        const isRegen = Number((existing as Rows[number][])[0]?.n) > 0;
        await select("DELETE FROM exam_admit_cards WHERE exam_id = ?", [examId]);

        let holds = 0;
        for (const r of registered) {
          const outstanding = duesOf(String(r.admission_no || ""));
          const onHold = feeHoldPolicy === "Hold outstanding dues" && outstanding > 0;
          if (onHold) holds++;
          await select(
            `INSERT INTO exam_admit_cards
             (exam_id, exam_no, exam_name, exam_type, class_name, section_names, term, campus, coordinator,
                student_id, admission_no, full_name, section, roll_number,
                schedule_snapshot, timetable_revision, instructions_snapshot, verify_code, status, hold_reason,
                generated_by, generated_by_id, generated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
            [examId, String(e.exam_no), String(e.name), String(e.exam_type), String(e.class_name), String(e.section_names), String(e.term || ""), String(e.campus || ""), String(e.coordinator || ""),
           Number(r.id), String(r.admission_no || ""), String(r.full_name || ""), String(r.section || ""), String(r.roll_number || ""),
           JSON.stringify(schedule), latestRevision, JSON.stringify(instructions), newVerifyCode(), onHold ? "Hold" : "Active",
           onHold ? `Outstanding dues ${outstanding}` : "", actor, user.id],
          );
        }

        /* keep the timetable's issuance markers in sync */
        if (slots.length) {
          await select("UPDATE exam_timetable_slots SET admit_cards_issued_at = NOW(), admit_cards_revision = revision, updated_at = NOW() WHERE exam_id = ? AND status = 'Published'", [examId]);
        }

        const note = `${isRegen ? "Regenerated" : "Generated"} ${registered.length} card(s) · codes ${isRegen ? "rotated" : "issued"} · fee hold: ${feeHoldPolicy} · ${holds} on hold${latestRevision ? ` · timetable r${latestRevision}` : " · no published timetable"}`;
        await select("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [examId, "AdmitCard batch generated", actor, note]);
        await connection.commit();
        return NextResponse.json({
          message: `${registered.length} admit cards ${isRegen ? "regenerated — old codes are now invalid" : "generated with unique verification codes"}. ${holds ? `${holds} held under fee policy.` : "No holds."}`,
          count: registered.length,
          holds,
        });
      } finally {
        try {
          await connection.rollback();
          if (acquired) await connection.query("SELECT RELEASE_LOCK(?)", [lock]);
          connection.release();
        } catch {
          connection.destroy();
        }
      }
    }

    /* ============ clear-hold (authorized exception, admin only, reason required) ============ */
    if (kind === "clear-hold") {
      if (!isAdmin) return NextResponse.json({ error: "Only an administrator can authorize a fee-hold exception." }, { status: 403 });
      const cardId = Number(body.cardId) || 0;
      const reason = text(body.reason, 200);
      if (!reason) return bad("A written reason is required to authorize a hold exception.");
      const cRows = (await q("SELECT * FROM exam_admit_cards WHERE id = ?", [cardId])) as Rows;
      const c = cRows[0] as Record<string, unknown> | undefined;
      if (!c) return bad("That card no longer exists.");
      if (String(c.status) !== "Hold") return bad("Only held cards need an exception.");
      await q(
        "UPDATE exam_admit_cards SET status = 'Active', exception_reason = ?, exception_by = ?, exception_at = NOW(), updated_at = NOW() WHERE id = ?",
        [reason, actor, cardId],
      );
      await logEvent(examId, "AdmitCard hold exception authorized", `${String(c.verify_code)} · ${String(c.full_name)} · reason: ${reason}`);
      return NextResponse.json({ message: `${String(c.full_name)}'s hold cleared — exception recorded on the internal record.` });
    }

    /* ============ record-print (accountability) ============ */
    if (kind === "record-print") {
      const cardIds = Array.isArray(body.cardIds) ? (body.cardIds as unknown[]).map(Number).filter((x) => x > 0) : [];
      if (!cardIds.length) return bad("No cards selected for printing.");
      const [outdated] = await q(`SELECT id FROM exam_admit_cards WHERE exam_id = ? AND id IN (?) AND timetable_revision <
        (SELECT COALESCE(MAX(revision), 0) FROM exam_timetable_slots WHERE exam_id = ? AND status = 'Published') LIMIT 1`, [examId, cardIds, examId]);
      if (outdated) return NextResponse.json({ error: "Regenerate these cards against the current timetable before printing." }, { status: 409 });
      await q(
        `UPDATE exam_admit_cards SET printed_count = printed_count + 1, last_printed_at = NOW(), updated_at = NOW() WHERE exam_id = ? AND id IN (?) AND status = 'Active'`,
        [examId, cardIds],
      );
      await logEvent(examId, "AdmitCard batch printed", `${cardIds.length} card(s) printed by ${actor}`);
      return NextResponse.json({ message: `Print recorded for ${cardIds.length} card(s).` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("exam admit-cards POST failed", err);
    return NextResponse.json({ error: "The admit cards could not be processed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function mapExam(e: Record<string, unknown>) {
  return {
    id: Number(e.id),
    examNo: String(e.exam_no || ""),
    name: String(e.name || ""),
    examType: String(e.exam_type || ""),
    className: String(e.class_name || ""),
    sectionNames: String(e.section_names || ""),
    subjectName: String(e.subject_name || ""),
    term: String(e.term || ""),
    campus: String(e.campus || ""),
    assessmentDate: fmtDate(e.assessment_date),
    status: String(e.status || ""),
    coordinator: String(e.coordinator || ""),
  };
}

function mapCardOrNull(c: Record<string, unknown> | undefined) {
  return c ? mapCard(c) : null;
}

function mapCard(c: Record<string, unknown>) {
  let schedule: { subject: string; date: string; startTime: string; endTime: string; room: string }[] = [];
  let instructions: string[] = [];
  try {
    schedule = c.schedule_snapshot ? JSON.parse(String(c.schedule_snapshot)) : [];
    instructions = c.instructions_snapshot ? JSON.parse(String(c.instructions_snapshot)) : [];
  } catch {
    /* corrupted snapshot -> empty display */
  }
  return {
    id: Number(c.id),
    examId: Number(c.exam_id),
    examName: String(c.exam_name || ""),
    examNo: String(c.exam_no || ""),
    examType: String(c.exam_type || ""),
    className: String(c.class_name || ""),
    term: String(c.term || ""),
    campus: String(c.campus || ""),
    coordinator: String(c.coordinator || ""),
    studentId: Number(c.student_id),
    admissionNo: String(c.admission_no || ""),
    fullName: String(c.full_name || ""),
    section: String(c.section || ""),
    rollNumber: String(c.roll_number || ""),
    schedule,
    timetableRevision: Number(c.timetable_revision) || 0,
    instructions,
    verifyCode: String(c.verify_code || ""),
    status: String(c.status || ""),
    holdReason: String(c.hold_reason || ""),
    exceptionReason: String(c.exception_reason || ""),
    exceptionBy: String(c.exception_by || ""),
    exceptionAt: c.exception_at ? fmtDateTime(c.exception_at) : "",
    printedCount: Number(c.printed_count) || 0,
    lastPrintedAt: c.last_printed_at ? fmtDateTime(c.last_printed_at) : "",
    generatedBy: String(c.generated_by || ""),
    generatedAt: c.generated_at ? fmtDateTime(c.generated_at) : "",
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
