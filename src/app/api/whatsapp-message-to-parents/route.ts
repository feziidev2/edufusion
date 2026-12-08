import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { MARKSHEET_BODY_LIMIT, optedOutMobiles, relayWhatsAppMessageResult, waChannel, waProviderNote, type MarksheetChannel } from "@/lib/marksheet-wa";

/**
 * WhatsApp Message To Parents. Recipients come from active enrollments and are
 * merged per guardian mobile (family-wise dedup). Opted-out and missing mobiles
 * stay visible as Skipped rows with a reason. A message is only marked Sent when
 * the WhatsApp Cloud API confirms acceptance; otherwise it stays Queued with the reason.
 */

type Row = Record<string, unknown>;
type Recipient = {
  studentId: number; guardianName: string; guardianMobile: string; children: string[]; classLabel: string;
  status: "Eligible" | "Skipped"; reason: string;
};

const PRESETS = [
  { key: "exam_result_ready", label: "Result ready", body: "Dear {{parent}}, {{child}} ka Mid-Term result ready hai. Please school portal par dekh lein." },
  { key: "fee_reminder", label: "Fee reminder", body: "Dear {{parent}}, {{child}} ki fee due hai. Kindly jald payment kar dein. Shukriya." },
  { key: "pickup_notice", label: "Early pickup", body: "Dear {{parent}}, {{children}} ko aaj {{class}} ke baad pick karne ke liye school tashreef laayein." },
  { key: "custom_message", label: "Custom message", body: "" },
] as const;

const clean = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

function filtersFrom(url: URL) {
  return {
    campus: clean(url.searchParams.get("campus"), 100),
    className: clean(url.searchParams.get("class"), 60),
    sectionName: clean(url.searchParams.get("section"), 32),
  };
}

/** Latest active enrollment per student, filtered, grouped by guardian mobile. */
async function buildRecipients(request: Request, filters: { campus: string; className: string; sectionName: string }) {
  const scope = campusScope(request, "e.campus");
  const values: (string | number)[] = [];
  let where = "e.status = 'Active' AND e.id = (SELECT MAX(x.id) FROM student_enrollments x WHERE x.admission_no = e.admission_no)";
  if (filters.campus) { where += " AND e.campus = ?"; values.push(filters.campus); }
  if (filters.className) { where += " AND e.class_name = ?"; values.push(filters.className); }
  if (filters.sectionName) { where += " AND e.section_name = ?"; values.push(filters.sectionName); }
  if (scope.sql) { where += ` AND ${scope.sql}`; values.push(...scope.values); }

  const [rows] = await db.query(
    `SELECT s.id, s.full_name, s.father_name, s.guardian_mobile, e.class_name, e.section_name
     FROM student_enrollments e JOIN students s ON s.admission_no = e.admission_no
     WHERE ${where} ORDER BY e.class_name, e.section_name, s.full_name`, values,
  );
  const optedOut = await optedOutMobiles((sql, params) => db.query(sql, params).then(([r]) => r as unknown[]));

  const families = new Map<string, Recipient>();
  for (const row of rows as Row[]) {
    const mobile = String(row.guardian_mobile || "").trim();
    const key = mobile || `student:${row.id}`;
    const name = String(row.full_name || "");
    const existing = families.get(key);
    if (existing) { existing.children.push(name); continue; }
    let status: Recipient["status"] = "Eligible";
    let reason = "";
    if (!mobile) { status = "Skipped"; reason = "No guardian mobile on record"; }
    else if (optedOut.has(mobile)) { status = "Skipped"; reason = "Guardian opted out of messages"; }
    families.set(key, {
      studentId: Number(row.id), guardianName: String(row.father_name || "") || "Guardian",
      guardianMobile: mobile, children: [name], classLabel: `${row.class_name} ${row.section_name}`.trim(), status, reason,
    });
  }
  return [...families.values()];
}

function render(body: string, recipient: Recipient) {
  return body
    .replaceAll("{{parent}}", recipient.guardianName)
    .replaceAll("{{child}}", recipient.children[0] ?? "")
    .replaceAll("{{children}}", recipient.children.join(", "))
    .replaceAll("{{class}}", recipient.classLabel);
}

async function batchNo() {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM wa_parent_batches WHERE batch_no LIKE ?", [`WAP-${stamp}-%`]);
  const n = Number((rows as Row[])[0]?.n ?? 0) + 1;
  return `WAP-${stamp}-${String(n).padStart(3, "0")}`;
}

async function channel(): Promise<MarksheetChannel> {
  return waChannel((sql) => db.query(sql).then(([rows]) => rows as unknown[]));
}

/** Sends every Queued/Failed row of a batch through the Cloud API; only acceptance marks a row Sent. */
async function dispatch(batchId: number, batchNoValue: string, ch: MarksheetChannel, onlyNew: boolean) {
  const [rows] = await db.query(
    `SELECT id, guardian_mobile, rendered_body FROM wa_parent_messages WHERE batch_id = ? AND status IN ('Queued'${onlyNew ? "" : ",'Failed'"})`,
    [batchId],
  );
  const [batchRows] = await db.query("SELECT wa_template_name FROM wa_parent_batches WHERE id = ?", [batchId]);
  const waTemplateName = String((batchRows as Row[])[0]?.wa_template_name ?? "").trim();
  let sent = 0;
  let failed = 0;
  for (const row of rows as Row[]) {
    const result = await relayWhatsAppMessageResult(ch, String(row.guardian_mobile), String(row.rendered_body), `wa-parent-${batchNoValue}-${row.id}`, waTemplateName);
    if (!result.ok) {
      failed += 1;
      await db.query("UPDATE wa_parent_messages SET status='Failed', error_text=? WHERE id=?", [result.error.slice(0, 255), row.id]);
    } else {
      sent += 1;
      await db.query("UPDATE wa_parent_messages SET status='Sent', error_text=NULL, sent_at=NOW(), provider_ref=?, delivery_status='sent', delivery_at=NOW() WHERE id=?", [result.providerRef, row.id]);
    }
  }
  await db.query("UPDATE wa_parent_batches SET provider=? WHERE id=?", [ch.provider, batchId]);
  return { sent, failed, attempted: (rows as Row[]).length };
}

async function overview(request: Request, canSend: boolean) {
  const filters = filtersFrom(new URL(request.url));
  const scope = campusScope(request, "campus");
  const [campusRows] = await db.query(`SELECT name FROM campuses WHERE status = 'Active'${scope.sql ? " AND name = ?" : ""}`, scope.values);
  const [classRows] = await db.query("SELECT DISTINCT class_name FROM student_enrollments WHERE status = 'Active' ORDER BY class_name");
  const [sectionRows] = filters.className
    ? await db.query("SELECT DISTINCT section_name FROM student_enrollments WHERE status = 'Active' AND class_name = ? ORDER BY section_name", [filters.className])
    : [[]];
  const recipients = await buildRecipients(request, filters);
  const ch = await channel();
  const [batchRows] = await db.query(
    `SELECT b.*, COUNT(m.id) AS total, SUM(m.status='Sent') AS sent, SUM(m.status='Failed') AS failed,
            SUM(m.status='Skipped') AS skipped, SUM(m.status='Queued') AS queued
     FROM wa_parent_batches b LEFT JOIN wa_parent_messages m ON m.batch_id = b.id
     GROUP BY b.id ORDER BY b.id DESC LIMIT 25`,
  );
  return {
    filters,
    campuses: (campusRows as Row[]).map((row) => String(row.name)),
    classes: (classRows as Row[]).map((row) => String(row.class_name)),
    sections: (sectionRows as Row[]).map((row) => String(row.section_name)),
    recipients,
    presets: PRESETS,
    bodyLimit: MARKSHEET_BODY_LIMIT,
    stats: {
      families: recipients.length,
      eligible: recipients.filter((r) => r.status === "Eligible").length,
      skipped: recipients.filter((r) => r.status === "Skipped").length,
      children: recipients.reduce((sum, r) => sum + r.children.length, 0),
    },
    channel: { provider: ch.provider, ready: ch.ready, note: waProviderNote(ch) },
    canSend,
    batches: (batchRows as Row[]).map((row) => ({
      id: Number(row.id), batchNo: String(row.batch_no), campus: row.campus ? String(row.campus) : "All campuses",
      scope: [row.class_name, row.section_name].filter(Boolean).join(" ") || "All classes",
      template: String(row.template_name), delivery: String(row.delivery), body: String(row.body),
      scheduledFor: row.scheduled_for instanceof Date ? row.scheduled_for.toISOString() : null,
      provider: String(row.provider || ""), createdBy: String(row.created_by || ""),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      total: Number(row.total), sent: Number(row.sent || 0), failed: Number(row.failed || 0),
      skipped: Number(row.skipped || 0), queued: Number(row.queued || 0),
    })),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await overview(request, user.role === "admin"));
  } catch (error) {
    console.error("WhatsApp message to parents overview failed", error);
    return json({ error: "WhatsApp parent messages could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send WhatsApp messages to parents." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = Number(body.batchId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid batch." }, 400);
    const ch = await channel();
    if (!ch.ready) return json({ error: waProviderNote(ch) }, 400);
    const [rows] = await db.query("SELECT batch_no FROM wa_parent_batches WHERE id = ?", [id]);
    const batch = (rows as Row[])[0];
    if (!batch) return json({ error: "Batch not found." }, 404);
    const result = await dispatch(id, String(batch.batch_no), ch, false);
    return json({ ok: true, ...result });
  }

  if (body.action !== "send") return json({ error: "Unknown action." }, 400);

  const text = clean(body.body, MARKSHEET_BODY_LIMIT + 1);
  if (text.length < 10) return json({ error: "Write a message of at least 10 characters." }, 400);
  if (text.length > MARKSHEET_BODY_LIMIT) return json({ error: `Message must be ${MARKSHEET_BODY_LIMIT} characters or fewer.` }, 400);
  const presetKey = PRESETS.find((item) => item.key === body.template)?.key ?? "custom_message";
  // The approved Meta template name. Without it the message can only go out
  // as free text, which the Cloud API allows inside the 24-hour window.
  const waTemplateName = clean(body.waTemplateName, 120);
  const delivery = body.delivery === "Scheduled" ? "Scheduled" : "Now";
  const scheduledInput = clean(body.scheduledFor, 30);
  let scheduledFor: string | null = null;
  if (delivery === "Scheduled") {
    const when = new Date(scheduledInput);
    if (!scheduledInput || Number.isNaN(when.getTime())) return json({ error: "Choose a valid date and time." }, 400);
    scheduledFor = scheduledInput.replace("T", " ").slice(0, 16) + ":00";
  }
  const filters = { campus: clean(body.campus, 100), className: clean(body.class, 60), sectionName: clean(body.section, 32) };

  const recipients = await buildRecipients(request, filters);
  const eligible = recipients.filter((r) => r.status === "Eligible").length;
  if (eligible === 0) return json({ error: "No guardians with a consented mobile match these filters." }, 400);

  const ch = await channel();
  const no = await batchNo();
  const connection = await db.getConnection();
  let batchId: number;
  try {
    await connection.beginTransaction();
    const [result] = await connection.query(
      `INSERT INTO wa_parent_batches SET batch_no=?, campus=?, class_name=?, section_name=?, template_name=?, wa_template_name=?, body=?, delivery=?, scheduled_for=?, recipient_count=?, provider=?, created_by=?`,
      [no, filters.campus || null, filters.className || null, filters.sectionName || null, presetKey, waTemplateName || null, text, delivery, scheduledFor, recipients.length, ch.provider || null, user.name ?? user.email ?? "User"],
    );
    batchId = Number((result as { insertId: number }).insertId);
    for (const recipient of recipients) {
      const rendered = render(text, recipient);
      const skipped = recipient.status === "Skipped";
      // Queued rows wait for the provider; the note says why nothing has been sent yet.
      const note = !skipped && delivery === "Now" && !ch.ready ? waProviderNote(ch) : null;
      await connection.query(
        `INSERT INTO wa_parent_messages SET batch_id=?, student_id=?, guardian_name=?, guardian_mobile=?, children=?, rendered_body=?, status=?, skip_reason=?, error_text=?`,
        [batchId, recipient.studentId, recipient.guardianName, recipient.guardianMobile || null, recipient.children.join(", ").slice(0, 500), rendered,
          skipped ? "Skipped" : "Queued", skipped ? recipient.reason : null, note],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("WhatsApp message to parents batch failed", error);
    return json({ error: "The WhatsApp batch could not be saved." }, 500);
  } finally {
    connection.release();
  }

  let sent = 0;
  let failed = 0;
  if (delivery === "Now" && ch.ready) {
    ({ sent, failed } = await dispatch(batchId, no, ch, true));
  }
  return json({ ok: true, batchNo: no, eligible, skipped: recipients.length - eligible, sent, failed, scheduled: delivery === "Scheduled", queued: eligible - sent - failed });
}
