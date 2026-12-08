import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { configuredProvider, sendWhatsApp } from "@/lib/whatsapp-provider";

/**
 * Exam Management > Send Admit Cards Via WA (PRD).
 *
 *   "Issued cards/students select > consented guardians verify >
 *    secure PDF/link preview > send > log. Expired/revoked card links
 *    disabled; timetable update par revised card clearly labeled ho."
 *
 * Contract:
 *  - Recipients come from the exam's ISSUED cards (never guessed from a
 *    bare phone number). Consent = guardian_mobile present AND the
 *    number is not opted out (sms_opt_outs).
 *  - Cards whose timetable snapshot is outdated (a later published
 *    revision exists) are refused at send — regenerate first.
 *  - Document kind issues a secure token link (EAC card behind it);
 *    expiry is capped, and revocation/expiry disables the link. When
 *    the card is regenerated at a newer timetable revision, resolution
 *    labels it REVISED — the guardian clearly sees the card is updated.
 *  - Sends are honest: no configured provider means Failed, never fake
 *    Sent. Audit flows into the exam's exam_events trail.
 */

type Rows = Record<string, unknown>[];

const DEFAULT_BODY = {
  Message: "Dear {guardian_name}, {student_name}'s admit card for {exam} ({class}, {date}) is ready. Verification code: {verify_code}. - {school}",
  Document: "Dear {guardian_name}, {student_name}'s admit card for {exam} ({date}) is ready: {link} - {school}",
};

function fill(body: string, ctx: Record<string, string>) {
  return body.replace(/\{(\w+)\}/g, (_, key: string) => ctx[key] ?? `{${key}}`);
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const examId = Number(url.searchParams.get("examId")) || 0;
    const batchId = Number(url.searchParams.get("batchId")) || 0;
    const token = text(url.searchParams.get("token"), 64).trim();
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const provider = await configuredProvider();

    /* ================= public-ish link resolution (session required) ================= */
    if (token) {
      const rows = (await q(
        `SELECT m.id, m.status, m.exam_id, m.student_id, m.timetable_revision AS card_revision, m.link_expires_at, m.revoked_at
           FROM wa_admitcard_messages m WHERE m.link_token = ? LIMIT 1`,
        [token],
      )) as Rows;
      const msg = rows[0] as Record<string, unknown> | undefined;
      if (!msg) return NextResponse.json({ error: "This admit card link is not valid." }, { status: 404 });
      if (msg.revoked_at) return NextResponse.json({ error: "This admit card link has been revoked by the school." }, { status: 410 });
      if (msg.link_expires_at && new Date(String(msg.link_expires_at)).getTime() < Date.now()) {
        return NextResponse.json({ error: "This admit card link has expired." }, { status: 410 });
      }
      if (String(msg.status) !== "Sent") return NextResponse.json({ error: "Admit card link is not active yet." }, { status: 403 });
      /* resolve against the exam+student's CURRENT card — regeneration
         replaces rows, so the link follows the card and labels revision */
      const cardRows = (await q(
        "SELECT * FROM exam_admit_cards WHERE exam_id = ? AND student_id = ?",
        [Number(msg.exam_id), Number(msg.student_id)],
      )) as Rows;
      const card = cardRows[0] as Record<string, unknown> | undefined;
      if (!card) return NextResponse.json({ error: "This admit card link is not valid." }, { status: 404 });
      if (String(card.status) === "Hold") return NextResponse.json({ error: "This admit card is on fee hold — contact the school office." }, { status: 403 });
      /* timetable update after send => guardian sees REVISED label */
      const revised = Number(card.timetable_revision) > Number(msg.card_revision);
      return NextResponse.json({
        card: { ...mapCard(card), revised, cardRevisionAtSend: Number(msg.card_revision) },
      });
    }

    if (batchId) {
      const bRows = (await q("SELECT * FROM wa_admitcard_batches WHERE id = ?", [batchId])) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      const messages = (await q("SELECT * FROM wa_admitcard_messages WHERE batch_id = ? ORDER BY status, full_name", [batchId])) as Rows;
      return NextResponse.json({
        batch: mapBatch(b),
        messages: (messages as Rows[number][]).map((m) => ({
          id: Number(m.id),
          cardId: Number(m.card_id) || 0,
          fullName: String(m.full_name),
          admissionNo: String(m.admission_no),
          section: String(m.section || ""),
          rollNumber: String(m.roll_number || ""),
          guardianName: String(m.guardian_name || ""),
          guardianMobile: String(m.guardian_mobile || ""),
          cardRevision: Number(m.timetable_revision) || 0,
          body: String(m.body || ""),
          hasLink: Boolean(m.link_token),
          linkExpiresAt: m.link_expires_at ? fmtDateTime(m.link_expires_at) : "",
          status: String(m.status),
          skipReason: String(m.skip_reason || ""),
          error: String(m.error || ""),
          sentAt: m.sent_at ? fmtDateTime(m.sent_at) : "",
        })),
        provider,
        userRole: user.role,
      });
    }

    if (examId) {
      const eRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
      const e = eRows[0] as Record<string, unknown> | undefined;
      if (!e) return NextResponse.json({ error: "That exam no longer exists." }, { status: 404 });
      if (!isAdmin && Number(e.created_by_id) !== Number(user.id) && String(e.coordinator || "") !== String(user.name || "")) {
        return NextResponse.json({ error: "This exam belongs to another coordinator." }, { status: 403 });
      }

      const cards = (await q(
        "SELECT * FROM exam_admit_cards WHERE exam_id = ? ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name",
        [examId],
      )) as Rows;
      const latestRevision = await latestTimetableRevision(q, examId);
      const recipients = await loadRecipients(q, cards as Rows[number][], latestRevision);
      const batches = (await q(
        `SELECT * FROM wa_admitcard_batches WHERE exam_id = ?${mineSql} ORDER BY id DESC LIMIT 50`,
        [examId, ...mineParams],
      )) as Rows;
      const events = (await q(
        "SELECT event, actor, note, happened_at AS created_at FROM exam_events WHERE exam_id = ? AND event LIKE 'AdmitCard%' ORDER BY id DESC LIMIT 50",
        [examId],
      )) as Rows;
      return NextResponse.json({
        exam: mapExam(e),
        recipients,
        skipDefaults: DEFAULT_BODY,
        batches: (batches as Rows[number][]).map(mapBatch),
        events: (events as Rows[number][]).map((ev) => ({ event: String(ev.event), actor: String(ev.actor), note: String(ev.note || ""), createdAt: fmtDateTime(ev.created_at) })),
        provider,
        providerReady: Boolean(provider),
        userRole: user.role,
      });
    }

    /* list: exams that have ISSUED cards */
    const exams = (await q(
      `SELECT e.*, (SELECT COUNT(*) FROM exam_admit_cards c WHERE c.exam_id = e.id) AS cards_total
         FROM exams e WHERE e.is_archived = 0${isAdmin ? "" : " AND (e.created_by_id = ? OR e.coordinator = ?)"}
         AND e.status IN ('Approved','Published','Locked')
         AND (SELECT COUNT(*) FROM exam_admit_cards c2 WHERE c2.exam_id = e.id) > 0
       ORDER BY e.assessment_date DESC, e.id DESC LIMIT 200`,
      isAdmin ? [] : [user.id, user.name],
    )) as Rows;
    const batches = (await q(`SELECT * FROM wa_admitcard_batches WHERE 1=1${mineSql} ORDER BY id DESC LIMIT 50`, mineParams)) as Rows;
    return NextResponse.json({
      exams: (exams as Rows[number][]).map(mapExam),
      batches: (batches as Rows[number][]).map(mapBatch),
      summary: {
        exams: exams.length,
        batches: batches.length,
        sent: (batches as Rows[number][]).reduce((a, b) => a + Number(b.sent_count || 0), 0),
        skipped: (batches as Rows[number][]).reduce((a, b) => a + Number(b.skipped_count || 0), 0),
      },
      skipDefaults: DEFAULT_BODY,
      provider,
      providerReady: Boolean(provider),
      userRole: user.role,
    });
  } catch (err) {
    console.error("admit-cards-wa GET failed", err);
    return NextResponse.json({ error: "Admit cards could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const mode = text(body.kind, 20) || "send";
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const logEvent = (examId: number, event: string, note: string) =>
      q("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [examId, event, actor, note]);

    /* ============ retry failed dispatches ============ */
    if (mode === "retry") {
      const batchId = Number(body.batchId) || 0;
      const bRows = (await q("SELECT * FROM wa_admitcard_batches WHERE id = ?", [batchId])) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return bad("That batch no longer exists.");
      const failed = (await q("SELECT id, guardian_mobile, body FROM wa_admitcard_messages WHERE batch_id = ? AND status = 'Failed'", [batchId])) as Rows;
      let sent = 0;
      for (const m of failed as Rows[number][]) {
        const result = await sendWhatsApp(String(m.guardian_mobile), String(m.body));
        if (result.ok) {
          sent++;
          await q("UPDATE wa_admitcard_messages SET status = 'Sent', sent_at = NOW(), error = '', provider_ref = ?, delivery_status = 'sent', delivery_at = NOW() WHERE id = ?", [result.providerRef, Number(m.id)]);
        } else {
          await q("UPDATE wa_admitcard_messages SET error = ? WHERE id = ?", [result.error, Number(m.id)]);
        }
      }
      const counts = await refreshCounts(q, batchId);
      await logEvent(Number(b.exam_id), "AdmitCard WA retried", `${String(b.batch_no)} · ${failed.length} failed retried, ${sent} sent`);
      return NextResponse.json({ message: `Retry: ${sent}/${failed.length} sent.`, counts });
    }

    /* ============ revoke links (expired/revoked links disabled) ============ */
    if (mode === "revoke") {
      const batchId = Number(body.batchId) || 0;
      const messageId = Number(body.messageId) || 0;
      const bRows = (await q("SELECT * FROM wa_admitcard_batches WHERE id = ?", [batchId])) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return bad("That batch no longer exists.");
      const target = messageId
        ? "UPDATE wa_admitcard_messages SET status = 'Revoked', revoked_at = NOW() WHERE batch_id = ? AND id = ? AND status IN ('Queued','Sent','Failed')"
        : "UPDATE wa_admitcard_messages SET status = 'Revoked', revoked_at = NOW() WHERE batch_id = ? AND status IN ('Queued','Sent','Failed')";
      const params = messageId ? [batchId, messageId] : [batchId];
      const upd = (await q(target, params)) as unknown as { affectedRows?: number };
      const revoked = Number(upd.affectedRows) || 0;
      const counts = await refreshCounts(q, batchId);
      await logEvent(Number(b.exam_id), "AdmitCard WA links revoked", `${String(b.batch_no)} · ${revoked} link(s) disabled${messageId ? ` (message ${messageId})` : " (whole batch)"}`);
      return NextResponse.json({ message: `${revoked} card link(s) revoked — they now resolve as expired.`, counts });
    }

    /* ============ send ============ */
    const examId = Number(body.examId) || 0;
    if (!examId) return bad("Select the exam with issued cards.");
    const eRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
    const e = eRows[0] as Record<string, unknown> | undefined;
    if (!e) return bad("That exam no longer exists.");
    if (!isAdmin && Number(e.created_by_id) !== Number(user.id) && String(e.coordinator || "") !== String(user.name || "")) {
      return NextResponse.json({ error: "Only the exam's coordinator or an administrator may send its admit cards." }, { status: 403 });
    }

    const messageKind = ["Message", "Document"].includes(String(body.messageKind)) ? String(body.messageKind) : "Message";
    const template = text(String(body.body ?? ""), 600).trim() || DEFAULT_BODY[messageKind as "Message" | "Document"];
    const expiryDays = Math.min(Math.max(Number(body.expiryDays) || 14, 1), 90);
    const wanted = ((body.cardIds as number[] | undefined) ?? []).map(Number).filter(Boolean);

    const cards = (await q(
      "SELECT * FROM exam_admit_cards WHERE exam_id = ? ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name",
      [examId],
    )) as Rows;
    const latestRevision = await latestTimetableRevision(q, examId);
    const recipients = await loadRecipients(q, cards as Rows[number][], latestRevision);
    const chosen = recipients.filter((r) => r.eligible && r.status === "Active" && (!wanted.length || wanted.includes(r.cardId)));
    const skipped = recipients.filter((r) => !r.eligible && (!wanted.length || wanted.includes(r.cardId)));
    if (!chosen.length) return bad("No eligible recipients for this selection — verify consented guardians and up-to-date cards.");

    const batchNo = await nextBatchNo(q);
    const ins = (await q(
      `INSERT INTO wa_admitcard_batches
         (batch_no, exam_id, exam_no, exam_name, exam_type, class_name, term, assessment_date, message_kind, template_body, created_by, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchNo, examId, String(e.exam_no), String(e.name), String(e.exam_type), String(e.class_name), String(e.term || ""), fmtDate(e.assessment_date),
       messageKind, template, actor, user.id],
    )) as unknown as { insertId: number };
    const batchId = Number(ins.insertId);

    const origin = new URL(request.url).origin;
    for (const r of chosen) {
      const linkToken = messageKind === "Document" ? randomBytes(16).toString("hex") : null;
      const bodyFill = fill(template, {
        guardian_name: r.guardianName || "Guardian",
        student_name: r.fullName,
        exam: String(e.name),
        class: String(e.class_name),
        date: fmtDate(e.assessment_date),
        verify_code: r.verifyCode,
        link: linkToken ? `${origin}/api/exam-management/send-admit-cards-via-wa?token=${linkToken}` : "",
        school: "EduFusion School",
      });
      await q(
        `INSERT INTO wa_admitcard_messages
           (batch_id, batch_no, exam_id, card_id, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, timetable_revision, body, link_token, link_expires_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? DAY), 'Queued')`,
        [batchId, batchNo, examId, r.cardId, r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.cardRevision, bodyFill, linkToken, expiryDays],
      );
    }
    for (const r of skipped) {
      await q(
        `INSERT INTO wa_admitcard_messages
           (batch_id, batch_no, exam_id, card_id, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, timetable_revision, status, skip_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Skipped', ?)`,
        [batchId, batchNo, examId, r.cardId, r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.cardRevision, r.reason],
      );
    }

    const queued = (await q("SELECT id, guardian_mobile, body FROM wa_admitcard_messages WHERE batch_id = ? AND status = 'Queued' ORDER BY id", [batchId])) as Rows;
    for (const m of queued as Rows[number][]) {
      const result = await sendWhatsApp(String(m.guardian_mobile), String(m.body));
      if (result.ok) {
        await q("UPDATE wa_admitcard_messages SET status = 'Sent', sent_at = NOW(), provider_ref = ?, delivery_status = 'sent', delivery_at = NOW() WHERE id = ?", [result.providerRef, Number(m.id)]);
      } else {
        await q("UPDATE wa_admitcard_messages SET status = 'Failed', error = ? WHERE id = ?", [result.error, Number(m.id)]);
      }
    }
    const counts = await refreshCounts(q, batchId);
    await logEvent(examId, "AdmitCard WA sent to guardians", `${batchNo} · ${messageKind} · cards ${chosen.length}, sent ${counts.sent}, failed ${counts.failed}, skipped ${counts.skipped}`);
    return NextResponse.json({
      message: `${batchNo} created — sent ${counts.sent}, failed ${counts.failed} (honest provider state), skipped ${counts.skipped} (reasons recorded).`,
      batchId,
      batchNo,
      counts,
      provider: await configuredProvider(),
    });
  } catch (err) {
    console.error("admit-cards-wa POST failed", err);
    return NextResponse.json({ error: "The send could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/** latest published timetable revision — cards behind it are refused as outdated */
async function latestTimetableRevision(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, examId: number) {
  const rows = (await q("SELECT MAX(revision) latest FROM exam_timetable_slots WHERE exam_id = ? AND status = 'Published'", [examId])) as Rows;
  return Number((rows as Rows[number][])[0]?.latest) || 0;
}

/**
 * Recipients = issued cards joined with current guardian contact.
 * Consent: guardian_mobile present AND number not opted out.
 * Outdated cards (behind the latest published revision) are refused.
 */
async function loadRecipients(
  q: (sql: string, params?: unknown[]) => Promise<unknown[]>,
  cards: Rows[number][],
  latestRevision: number,
) {
  if (!cards.length) return [];
  const optOuts = (await q("SELECT mobile FROM sms_opt_outs").catch(() => [[]])) as Rows;
  const optedOut = new Set((optOuts as Rows[number][]).map((o) => String(o.mobile).trim()));
  const studentIds = cards.map((c) => Number(c.student_id));
  const students = (await q(
    "SELECT id, guardian_name, guardian_mobile FROM students WHERE id IN (?)",
    [studentIds],
  )) as Rows;
  const byStudent = new Map((students as Rows[number][]).map((s) => [Number(s.id), s]));

  return cards.map((c) => {
    const s = byStudent.get(Number(c.student_id));
    const guardianMobile = String(s?.guardian_mobile ?? "").trim();
    const outdated = latestRevision > 0 && Number(c.timetable_revision) < latestRevision;
    let eligible = true;
    let reason = "";
    if (String(c.status) === "Hold") { eligible = false; reason = "Card on fee hold"; }
    else if (outdated) { eligible = false; reason = `Card outdated (timetable r${Number(c.timetable_revision)}) — regenerate first`; }
    else if (!String(guardianMobile)) { eligible = false; reason = "No WhatsApp consent / mobile missing"; }
    else if (optedOut.has(guardianMobile)) { eligible = false; reason = "Guardian opted out of messages"; }
    return {
      cardId: Number(c.id),
      studentId: Number(c.student_id),
      admissionNo: String(c.admission_no || ""),
      fullName: String(c.full_name || ""),
      section: String(c.section || ""),
      rollNumber: String(c.roll_number || ""),
      verifyCode: String(c.verify_code || ""),
      status: String(c.status || ""),
      cardRevision: Number(c.timetable_revision) || 0,
      outdated,
      guardianName: String(s?.guardian_name ?? ""),
      guardianMobile,
      eligible,
      reason,
    };
  });
}

async function nextBatchNo(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  const rows = (await q("SELECT batch_no FROM wa_admitcard_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [`WAC-${new Date().getFullYear()}-%`])) as Rows;
  const lastNo = String((rows as Rows[number][])[0]?.batch_no ?? "").match(/(\d+)$/)?.[1];
  return `WAC-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}

async function refreshCounts(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, batchId: number) {
  await q(
    `UPDATE wa_admitcard_batches
        SET queued_count = (SELECT SUM(status = 'Queued') FROM wa_admitcard_messages WHERE batch_id = ?),
            sent_count = (SELECT SUM(status = 'Sent') FROM wa_admitcard_messages WHERE batch_id = ?),
            failed_count = (SELECT SUM(status = 'Failed') FROM wa_admitcard_messages WHERE batch_id = ?),
            skipped_count = (SELECT SUM(status = 'Skipped') FROM wa_admitcard_messages WHERE batch_id = ?),
            revoked_count = (SELECT SUM(status = 'Revoked') FROM wa_admitcard_messages WHERE batch_id = ?)
      WHERE id = ?`,
    [batchId, batchId, batchId, batchId, batchId, batchId],
  );
  const rows = (await q("SELECT queued_count, sent_count, failed_count, skipped_count, revoked_count FROM wa_admitcard_batches WHERE id = ?", [batchId])) as Rows;
  const c = rows[0] as Record<string, unknown>;
  return {
    queued: Number(c.queued_count) || 0,
    sent: Number(c.sent_count) || 0,
    failed: Number(c.failed_count) || 0,
    skipped: Number(c.skipped_count) || 0,
    revoked: Number(c.revoked_count) || 0,
  };
}

function mapExam(e: Record<string, unknown>) {
  return {
    id: Number(e.id),
    examNo: String(e.exam_no || ""),
    name: String(e.name || ""),
    examType: String(e.exam_type || ""),
    className: String(e.class_name || ""),
    sectionNames: String(e.section_names || ""),
    term: String(e.term || ""),
    campus: String(e.campus || ""),
    assessmentDate: fmtDate(e.assessment_date),
    status: String(e.status || ""),
    coordinator: String(e.coordinator || ""),
    cardsTotal: Number((e as Record<string, unknown>).cards_total) || 0,
  };
}

function mapBatch(b: Record<string, unknown>) {
  return {
    id: Number(b.id),
    batchNo: String(b.batch_no || ""),
    examId: Number(b.exam_id),
    examNo: String(b.exam_no || ""),
    examName: String(b.exam_name || ""),
    className: String(b.class_name || ""),
    assessmentDate: b.assessment_date ? fmtDate(b.assessment_date) : "",
    messageKind: String(b.message_kind || ""),
    templateBody: String(b.template_body || ""),
    recipientCount: Number(b.recipient_count) || 0,
    skippedCount: Number(b.skipped_count) || 0,
    queuedCount: Number(b.queued_count) || 0,
    sentCount: Number(b.sent_count) || 0,
    failedCount: Number(b.failed_count) || 0,
    revokedCount: Number(b.revoked_count) || 0,
    createdBy: String(b.created_by || ""),
    createdAt: fmtDateTime(b.created_at),
  };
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
    studentName: String(c.full_name || ""),
    admissionNo: String(c.admission_no || ""),
    section: String(c.section || ""),
    rollNumber: String(c.roll_number || ""),
    className: String(c.class_name || ""),
    examName: String(c.exam_name || ""),
    examNo: String(c.exam_no || ""),
    term: String(c.term || ""),
    campus: String(c.campus || ""),
    schedule,
    timetableRevision: Number(c.timetable_revision) || 0,
    instructions,
    verifyCode: String(c.verify_code || ""),
    status: String(c.status || ""),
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
