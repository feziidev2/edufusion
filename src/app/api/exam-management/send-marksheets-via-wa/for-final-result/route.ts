import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { campusFromCookie } from "@/lib/campus-scope";
import { examRows } from "@/lib/exam-workflow";
import { openPublicMarksheet } from "@/lib/marksheet-wa-link";
import { calculateFinalResults } from "@/lib/final-exam-results";
import {
  dispatchMarksheetBatch, mapMarksheetBatch, mapMarksheetMessage, marksheetDefaults,
  marksheetTemplateProblem, nextMarksheetBatchNo, optedOutMobiles, refreshMarksheetCounts,
  renderMarksheet, fmtDate, waChannel, waProviderNote, type MarksheetRecipient,
} from "@/lib/marksheet-wa";

type Rows = Record<string, unknown>[];

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.has("token")) return openPublicMarksheet(request, url.searchParams.get("token") || "", "Final");
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!["admin", "staff"].includes(user.role)) return bad("Staff access is required.", 403);

  try {
    const schemeId = Number(url.searchParams.get("schemeId")) || 0;
    const batchId = Number(url.searchParams.get("batchId")) || 0;
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const campus = campusFromCookie(request);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const channel = await waChannel(q);

    /* ============ batch history ============ */
    if (batchId) {
      const bRows = (await q(
        `SELECT b.*, e.campus AS scope_campus FROM wa_marksheet_batches b
           LEFT JOIN exam_final_schemes e ON e.id = b.scope_id AND b.scope_type = 'Final' WHERE b.id = ?`,
        [batchId],
      )) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      if (String(b.scope_type) !== "Final") return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      if (campus && String(b.scope_campus || "") !== campus) {
        return NextResponse.json({ error: "This batch is unavailable in the selected campus." }, { status: 404 });
      }
      if (!isAdmin && Number(b.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This batch belongs to another staff member." }, { status: 403 });
      }
      const messages = (await q("SELECT * FROM wa_marksheet_messages WHERE batch_id = ? ORDER BY status, full_name", [batchId])) as Rows;
      return NextResponse.json({
        batch: mapMarksheetBatch(b),
        messages: messages.map(mapMarksheetMessage),
        provider: channel.provider,
        providerReady: channel.ready,
        providerNote: waProviderNote(channel),
        userRole: user.role,
      });
    }

    /* Recipient preview for a published scheme */
    if (schemeId) {
      const schemeRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
      const t = schemeRows[0] as Record<string, unknown> | undefined;
      if (!t) return NextResponse.json({ error: "That final-result scheme no longer exists." }, { status: 404 });
      if (campus && String(t.campus || "") !== campus) {
        return NextResponse.json({ error: "This scheme is unavailable in the selected campus." }, { status: 404 });
      }
      if (t.status !== "Published") {
        return NextResponse.json({ error: `Scheme is ${String(t.status)} — marksheet WhatsApp delivery needs a published final-result scheme.` }, { status: 400 });
      }
      if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This scheme belongs to another teacher." }, { status: 403 });
      }
      const recipients = await loadRecipients(q, t);
      const batches = (await q(
        `SELECT * FROM wa_marksheet_batches WHERE scope_type = 'Final' AND scope_id = ?${mineSql} ORDER BY id DESC LIMIT 50`,
        [schemeId, ...mineParams],
      )) as Rows;
      return NextResponse.json({
        scheme: {
          id: Number(t.id),
          schemeNo: String(t.scheme_no || ""),
          name: String(t.name || ""),
          className: String(t.class_name || ""),
          term: String(t.term || ""),
          campus: String(t.campus || ""),
          version: Number(t.version) || 1,
          schoolName: await schoolName(q),
          assessmentDate: fmtDate(t.published_at),
          status: String(t.status || ""),
        },
        recipients,
        templateDefaults: marksheetDefaults.Final,
        batches: batches.map(mapMarksheetBatch),
        provider: channel.provider,
        providerReady: channel.ready,
        providerNote: waProviderNote(channel),
        userRole: user.role,
      });
    }

    /* ============ list ============ */
    const campusParams = campus ? [campus] : [];
    const schemes = await q(
      `SELECT e.* FROM exam_final_schemes e WHERE e.status = 'Published'${mineSql}
        ${campus ? "AND e.campus = ?" : ""} ORDER BY e.published_at DESC, e.id DESC LIMIT 200`,
      [...mineParams, ...campusParams],
    );
    const batches = await q(
      `SELECT b.* FROM wa_marksheet_batches b LEFT JOIN exam_final_schemes e ON e.id = b.scope_id
        WHERE b.scope_type = 'Final'${isAdmin ? "" : " AND b.created_by_id = ?"}
        ${campus ? "AND e.campus = ?" : ""} ORDER BY b.id DESC LIMIT 50`,
      [...mineParams, ...campusParams],
    );
    return NextResponse.json({
      schemes: schemes.map((t) => ({
        id: Number(t.id),
        schemeNo: String(t.scheme_no || ""),
        name: String(t.name || ""),
        className: String(t.class_name || ""),
        term: String(t.term || ""),
        version: Number(t.version) || 1,
        campus: String(t.campus || ""),
        assessmentDate: fmtDate(t.published_at),
        status: String(t.status || ""),
      })),
      batches: batches.map(mapMarksheetBatch),
      summary: {
        published: schemes.length,
        batches: batches.length,
        sent: batches.reduce((a, b) => a + Number(b.sent_count || 0), 0),
        skipped: batches.reduce((a, b) => a + Number(b.skipped_count || 0), 0),
      },
      templateDefaults: marksheetDefaults.Final,
      provider: channel.provider,
      providerReady: channel.ready,
      providerNote: waProviderNote(channel),
      userRole: user.role,
    });
  } catch (err) {
    console.error("marksheet-wa final GET failed", err);
    return NextResponse.json({ error: "Marksheets could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!["admin", "staff"].includes(user.role)) return bad("Staff access is required.", 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || Array.isArray(body) || typeof body !== "object") return bad("Enter a valid request.");
  const mode = text(body.kind, 20) || "send";
  if (!["send", "retry", "revoke"].includes(mode)) return bad("Choose a supported delivery action.");
  const isAdmin = user.role === "admin";
  if (mode !== "send" && !isAdmin) return bad("Only administrators can manage existing WhatsApp batches.", 403);
  const campus = campusFromCookie(request);
  const actor = user.name || user.email || "office";
  const connection = await db.getConnection();
  const lock = `${process.env.DB_NAME?.slice(0, 42)}:final-marksheet-wa`;
  const q = (sql: string, params: unknown[] = []) => examRows(connection, sql, params);
  let locked = false;
  let writing = false;

  try {
    const [state] = await q("SELECT GET_LOCK(?, 3) AS locked", [lock]);
    locked = Number(state?.locked) === 1;
    if (!locked) return bad("Another batch is being processed. Try again shortly.", 409);
    const logEvent = (schemeId: number) => (event: string, note: string) =>
      q("INSERT INTO exam_final_position_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)", [schemeId, event, actor, note]);

    if (mode !== "send") {
      const batchId = Number(body.batchId);
      if (!Number.isSafeInteger(batchId) || batchId < 1) return bad("Choose a batch.");
      const [batch] = await q(
        `SELECT b.*, e.campus AS scope_campus FROM wa_marksheet_batches b
          JOIN exam_final_schemes e ON e.id = b.scope_id WHERE b.id = ? AND b.scope_type = 'Final'`, [batchId]);
      if (!batch || (campus && batch.scope_campus !== campus)) return bad("This batch is unavailable in the selected campus.", 404);
      const schemeId = Number(batch.scope_id);
      if (mode === "retry") {
        const { counts } = await dispatchMarksheetBatch(q, batchId, "Final", schemeId, actor,
          () => loadRecipientsMap(q, schemeId), true, logEvent(schemeId));
        return NextResponse.json({ message: `Batch updated. ${counts.sent} sent, ${counts.failed} failed, ${counts.skipped} skipped.`, counts });
      }
      if (batch.message_kind !== "Document") return bad("This batch contains text summaries.");
      await connection.beginTransaction();
      writing = true;
      const [update] = await connection.query(
        "UPDATE wa_marksheet_messages SET status = 'Revoked', revoked_at = NOW(), error = NULL WHERE batch_id = ? AND result_token IS NOT NULL AND status IN ('Queued','Sent','Failed')",
        [batchId],
      );
      const revoked = Number((update as { affectedRows?: number }).affectedRows) || 0;
      const counts = await refreshMarksheetCounts(q, batchId);
      await logEvent(schemeId)("Marksheet WA links revoked", `${String(batch.batch_no)} · ${revoked} link(s) disabled`);
      await connection.commit();
      writing = false;
      return NextResponse.json({ message: `${revoked} marksheet link(s) revoked.`, counts });
    }

    /* ============ send ============ */
    const schemeId = Number(body.schemeId) || 0;
    if (!Number.isSafeInteger(schemeId) || schemeId < 1) return bad("Select the published final-result scheme.");
    const schemeRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
    const t = schemeRows[0] as Record<string, unknown> | undefined;
    if (!t) return bad("That final-result scheme no longer exists.");
    if (campus && String(t.campus || "") !== campus) return bad("This scheme is unavailable in the selected campus.");
    if (t.status !== "Published") {
      return bad(`Scheme is ${String(t.status)} — only published schemes can send final marksheets.`);
    }
    if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the assigned teacher or an administrator may send this scheme's marksheets." }, { status: 403 });
    }

    const messageKind = ["Message", "Document"].includes(String(body.messageKind)) ? String(body.messageKind) as "Message" | "Document" : "Document";
    const template = body.body === undefined ? marksheetDefaults.Final[messageKind] : String(body.body ?? "").trim();
    const problem = marksheetTemplateProblem(template, messageKind, "Final");
    if (problem) return bad(problem);

    const expiryDays = body.expiryDays === undefined || messageKind === "Message" ? 30 : Number(body.expiryDays);
    if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 90) return bad("Link expiry must be a whole number from 1 to 90 days.");
    const wanted = Array.isArray(body.studentIds) ? (body.studentIds as unknown[]).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : [];
    if (!wanted.length) return bad("Select at least one guardian with an eligible marksheet.");

    const recipients = await loadRecipients(q, t);
    const eligible = recipients.filter((r) => r.eligible);
    const chosen = eligible.filter((r) => wanted.includes(r.studentId));
    if (chosen.length !== wanted.length) return bad("One or more selected results changed. Refresh and check your selection.");
    if (!chosen.length) return bad("No eligible recipients for this selection.");
    const skipped = recipients.filter((r) => !r.eligible);

    const alreadySent = (await q(
      `SELECT full_name FROM wa_marksheet_messages WHERE scope_type = 'Final' AND scope_id = ? AND student_id IN (?) AND status IN ('Queued', 'Sent', 'Failed') AND revoked_at IS NULL
         GROUP BY student_id, full_name`,
      [schemeId, chosen.map((r) => r.studentId)],
    )) as Rows;
    if (alreadySent.length) {
      return NextResponse.json({ error: "One or more selected guardians are already in an active batch. Review delivery history or retry that batch." }, { status: 409 });
    }

    const channel = await waChannel(q);
    const school = await schoolName(q);
    await connection.beginTransaction();
    writing = true;
    const batchNo = await nextMarksheetBatchNo(q, "Final");
    const ins = (await q(
      `INSERT INTO wa_marksheet_batches
         (batch_no, scope_type, scope_id, scope_no, scope_name, class_name, detail_label, assessment_date, message_kind, template_body,
          recipient_count, skipped_count, queued_count, created_by, created_by_id)
       VALUES (?, 'Final', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchNo, schemeId, String(t.scheme_no), String(t.name), String(t.class_name), String(t.term), fmtDate(t.published_at) || null,
       messageKind, template, chosen.length, skipped.length, chosen.length, actor, user.id],
    )) as unknown as { insertId: number };
    const batchId = Number(ins.insertId);

    const revisionNotice = Number(t.version) > 1 ? `Revised · issued ${fmtDate(t.published_at || new Date())}\n` : "";
    const origin = channel.publicOrigin || new URL(request.url).origin;
    for (const r of chosen) {
      const resultToken = messageKind === "Document" ? randomBytes(16).toString("hex") : null;
      const bodyFill = renderMarksheet(template, {
        guardian_name: r.guardianName || "Guardian",
        student_name: r.fullName,
        scheme: String(t.name),
        class: String(t.class_name),
        term: String(t.term || ""),
        percent: r.percentage === null ? "-" : String(r.percentage),
        grade: r.grade,
        link: resultToken ? `${origin}/api/exam-management/send-marksheets-via-wa/for-final-result?token=${resultToken}` : "",
        school,
      });
      await q(
        `INSERT INTO wa_marksheet_messages
           (batch_id, batch_no, scope_type, scope_id, scope_name, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, entry_status, obtained, max_marks, percentage, grade, body, result_token, link_expires_at, status)
         VALUES (?, ?, 'Final', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NULL, DATE_ADD(NOW(), INTERVAL ? DAY)), 'Queued')`,
        [batchId, batchNo, schemeId, String(t.name), r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.entryStatus, null, null, r.percentage, r.grade, revisionNotice + bodyFill, resultToken, resultToken, expiryDays],
      );
    }
    for (const r of skipped) {
      await q(
        `INSERT INTO wa_marksheet_messages
           (batch_id, batch_no, scope_type, scope_id, scope_name, student_id, admission_no, full_name, guardian_name, guardian_mobile, entry_status, status, skip_reason)
         VALUES (?, ?, 'Final', ?, ?, ?, ?, ?, ?, ?, ?, 'Skipped', ?)`,
        [batchId, batchNo, schemeId, String(t.name), r.studentId, r.admissionNo, r.fullName, r.guardianName, r.guardianMobile, r.entryStatus, r.reason],
      );
    }

    await logEvent(schemeId)("Marksheet WA batch created", `${batchNo} · ${chosen.length} queued, ${skipped.length} skipped`);
    await connection.commit();
    writing = false;
    const { counts } = await dispatchMarksheetBatch(q, batchId, "Final", schemeId, actor,
      () => loadRecipientsMap(q, schemeId), false, logEvent(schemeId));
    return NextResponse.json({
      message: `${batchNo} · ${counts.sent} sent, ${counts.failed} failed, ${counts.skipped} skipped.`,
      batchId, batchNo, counts,
      provider: channel.provider,
    });
  } catch (err) {
    if (writing) await connection.rollback();
    console.error("marksheet-wa final POST failed", err);
    return NextResponse.json({ error: "The WhatsApp send could not be completed. Check delivery history before trying again." }, { status: 500 });
  } finally {
    try {
      if (locked) await q("DO RELEASE_LOCK(?)", [lock]);
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

async function loadRecipients(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, sc: Record<string, unknown>): Promise<MarksheetRecipient[]> {
  const { rows } = await calculateFinalResults(q, sc, { releasedOnly: true });
  const optedOut = await optedOutMobiles(q);
  return rows.map(({ studentId, admissionNo, fullName, rollNumber, section, guardianName, guardianMobile, result, finalPercentage, grade, enteredCount, detail }) => {
    const mobile = String(guardianMobile || "").trim();
    let eligible = true;
    let reason = "";
    if (result === "Withheld") { eligible = false; reason = "Withheld — final result withheld"; }
    else if (result === "Excluded") { eligible = false; reason = "Excluded — final result excluded"; }
    else if (result === "Not Entered" || (!enteredCount && !detail.some((item) => item.status === "Absent"))) { eligible = false; reason = "Not Entered"; }
    else if (!mobile) { eligible = false; reason = "No WhatsApp consent / mobile missing"; }
    else if (optedOut.has(mobile)) { eligible = false; reason = "Guardian opted out of messages"; }
    return {
      studentId, admissionNo, fullName, rollNumber, section,
      guardianName: String(guardianName || ""), guardianMobile: mobile,
      entryStatus: result, obtained: null, maxMarks: 0,
      percentage: finalPercentage, grade, eligible, reason,
    };
  });
}

async function loadRecipientsMap(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, schemeId: number) {
  const [sc] = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
  if (!sc || sc.status !== "Published") return new Map<number, MarksheetRecipient>();
  return new Map((await loadRecipients(q, sc)).map((r) => [r.studentId, r]));
}

async function schoolName(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  try {
    const rows = (await q("SELECT school_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1")) as Rows;
    return String((rows[0] as Record<string, unknown> | undefined)?.school_name || "EduFusion School");
  } catch {
    return "EduFusion School";
  }
}
