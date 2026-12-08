import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { MARKSHEET_BODY_LIMIT, optedOutMobiles, relayWhatsAppMessageResult, waChannel, waProviderNote, type MarksheetChannel } from "@/lib/marksheet-wa";

/**
 * WhatsApp Message To Staff. Recipients are current staff (Probation, Active, On Leave)
 * and are deduplicated per mobile number. Staff with no mobile or who opted out stay
 * visible as Skipped rows with a reason. A message is only marked Sent when the
 * WhatsApp Cloud API confirms acceptance; otherwise it stays Queued with the reason.
 * Only non-sensitive placeholders are rendered (no salary, CNIC or bank data).
 */

type Row = Record<string, unknown>;
type Recipient = {
  staffId: number; name: string; mobile: string; designation: string; department: string; campus: string;
  status: "Eligible" | "Skipped"; reason: string;
};
type Filters = { campus: string; department: string; designation: string };

const PRESETS = [
  { key: "meeting_reminder", label: "Meeting reminder", body: "Assalam o Alaikum {{name}}, department meeting kal subah 10:00 baje hai. Agenda staff portal par dekh lein." },
  { key: "duty_roster", label: "Duty roster", body: "Dear {{name}}, aapki duty roster update ho gaya hai. Kindly staff portal par check kar lein. Shukriya." },
  { key: "attendance_notice", label: "Attendance notice", body: "Dear {{name}}, aaj ki attendance record mein missing hai. Kindly HR office se rabta karein." },
  { key: "custom_message", label: "Custom message", body: "" },
] as const;

const clean = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

function filtersFrom(source: URL | Row): Filters {
  if (source instanceof URL) {
    return {
      campus: clean(source.searchParams.get("campus"), 100),
      department: clean(source.searchParams.get("department"), 120),
      designation: clean(source.searchParams.get("designation"), 100),
    };
  }
  return {
    campus: clean(source.campus, 100),
    department: clean(source.department, 120),
    designation: clean(source.designation, 100),
  };
}

function maskMobile(mobile: string) {
  return mobile.length > 4 ? `${"•".repeat(mobile.length - 4)}${mobile.slice(-4)}` : mobile;
}

/** Current staff in scope, one row per staff member, with the first occurrence of each mobile eligible. */
async function buildRecipients(request: Request, filters: Filters): Promise<Recipient[]> {
  const scope = campusScope(request, "st.campus");
  const values: (string | number)[] = [];
  let where = "st.status IN ('Probation', 'Active', 'On Leave')";
  if (filters.campus) { where += " AND st.campus = ?"; values.push(filters.campus); }
  if (filters.department) { where += " AND d.name = ?"; values.push(filters.department); }
  if (filters.designation) { where += " AND st.designation = ?"; values.push(filters.designation); }
  if (scope.sql) { where += ` AND ${scope.sql}`; values.push(...scope.values); }

  const [rows] = await db.query(
    `SELECT st.id, st.first_name, st.last_name, st.mobile, st.designation, st.campus, d.name AS department_name
     FROM staff st LEFT JOIN departments d ON d.id = st.department_id
     WHERE ${where} ORDER BY st.first_name, st.last_name`,
    values,
  );
  const optedOut = await optedOutMobiles((sql, params) => db.query(sql, params).then(([r]) => r as unknown[]));

  const seen = new Set<string>();
  return (rows as Row[]).map((row): Recipient => {
    const mobile = String(row.mobile || "").trim();
    let status: Recipient["status"] = "Eligible";
    let reason = "";
    if (!mobile) { status = "Skipped"; reason = "No mobile number on record"; }
    else if (optedOut.has(mobile)) { status = "Skipped"; reason = "Staff member opted out of messages"; }
    else if (seen.has(mobile)) { status = "Skipped"; reason = "Mobile already used by another staff member"; }
    if (mobile) seen.add(mobile);
    return {
      staffId: Number(row.id),
      name: [row.first_name, row.last_name].filter(Boolean).join(" "),
      mobile,
      designation: String(row.designation || ""),
      department: String(row.department_name || "—"),
      campus: String(row.campus || ""),
      status,
      reason,
    };
  });
}

function render(body: string, recipient: Recipient) {
  return body
    .replaceAll("{{name}}", recipient.name)
    .replaceAll("{{designation}}", recipient.designation)
    .replaceAll("{{department}}", recipient.department);
}

async function batchNo() {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM wa_staff_batches WHERE batch_no LIKE ?", [`WAS-${stamp}-%`]);
  const n = Number((rows as Row[])[0]?.n ?? 0) + 1;
  return `WAS-${stamp}-${String(n).padStart(3, "0")}`;
}

async function channel(): Promise<MarksheetChannel> {
  return waChannel((sql) => db.query(sql).then(([rows]) => rows as unknown[]));
}

/** Sends every Queued (or, on retry, Failed) row through the Cloud API; only acceptance marks a row Sent. */
async function dispatch(batchId: number, batchNoValue: string, ch: MarksheetChannel, includeFailed: boolean) {
  const [rows] = await db.query(
    `SELECT id, mobile, rendered_body FROM wa_staff_messages WHERE batch_id = ? AND status IN ('Queued'${includeFailed ? ",'Failed'" : ""})`,
    [batchId],
  );
  const [batchRows] = await db.query("SELECT wa_template_name FROM wa_staff_batches WHERE id = ?", [batchId]);
  const waTemplateName = String((batchRows as Row[])[0]?.wa_template_name ?? "").trim();
  let sent = 0;
  let failed = 0;
  for (const row of rows as Row[]) {
    const result = await relayWhatsAppMessageResult(ch, String(row.mobile), String(row.rendered_body), `wa-staff-${batchNoValue}-${row.id}`, waTemplateName);
    if (!result.ok) {
      failed += 1;
      await db.query("UPDATE wa_staff_messages SET status='Failed', error_text=? WHERE id=?", [result.error.slice(0, 255), row.id]);
    } else {
      sent += 1;
      await db.query("UPDATE wa_staff_messages SET status='Sent', error_text=NULL, sent_at=NOW(), provider_ref=?, delivery_status='sent', delivery_at=NOW() WHERE id=?", [result.providerRef, row.id]);
    }
  }
  await db.query("UPDATE wa_staff_batches SET provider=? WHERE id=?", [ch.provider, batchId]);
  return { sent, failed, attempted: (rows as Row[]).length };
}

async function overview(request: Request, canSend: boolean) {
  const filters = filtersFrom(new URL(request.url));
  const scope = campusScope(request, "name");
  const [campusRows] = await db.query(`SELECT name FROM campuses WHERE status = 'Active'${scope.sql ? " AND name = ?" : ""}`, scope.values);
  const [deptRows] = await db.query("SELECT name FROM departments ORDER BY name");
  const [desigRows] = await db.query("SELECT DISTINCT designation FROM staff WHERE status IN ('Probation','Active','On Leave') ORDER BY designation");
  const recipients = await buildRecipients(request, filters);
  const ch = await channel();
  const [batchRows] = await db.query(
    `SELECT b.*, COUNT(m.id) AS total, SUM(m.status='Sent') AS sent, SUM(m.status='Failed') AS failed,
            SUM(m.status='Skipped') AS skipped, SUM(m.status='Queued') AS queued
     FROM wa_staff_batches b LEFT JOIN wa_staff_messages m ON m.batch_id = b.id
     GROUP BY b.id ORDER BY b.id DESC LIMIT 25`,
  );
  return {
    filters,
    campuses: (campusRows as Row[]).map((row) => String(row.name)),
    departments: (deptRows as Row[]).map((row) => String(row.name)),
    designations: (desigRows as Row[]).map((row) => String(row.designation)),
    staff: recipients.map((s) => ({
      id: s.staffId, name: s.name, mobile: s.mobile ? maskMobile(s.mobile) : "", designation: s.designation,
      department: s.department, campus: s.campus, status: s.status, reason: s.reason,
    })),
    presets: PRESETS,
    bodyLimit: MARKSHEET_BODY_LIMIT,
    stats: {
      staff: recipients.length,
      eligible: recipients.filter((s) => s.status === "Eligible").length,
      skipped: recipients.filter((s) => s.status === "Skipped").length,
    },
    channel: { provider: ch.provider, ready: ch.ready, note: waProviderNote(ch) },
    canSend,
    batches: (batchRows as Row[]).map((row) => ({
      id: Number(row.id), batchNo: String(row.batch_no), campus: row.campus ? String(row.campus) : "All campuses",
      scope: [row.department, row.designation].filter(Boolean).join(" · ") || "All staff",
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
    console.error("WhatsApp message to staff overview failed", error);
    return json({ error: "WhatsApp staff messages could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send WhatsApp messages to staff." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = Number(body.batchId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid batch." }, 400);
    const ch = await channel();
    if (!ch.ready) return json({ error: waProviderNote(ch) }, 400);
    const [rows] = await db.query("SELECT batch_no FROM wa_staff_batches WHERE id = ?", [id]);
    const batch = (rows as Row[])[0];
    if (!batch) return json({ error: "Batch not found." }, 404);
    const result = await dispatch(id, String(batch.batch_no), ch, true);
    return json({ ok: true, ...result });
  }

  if (body.action !== "send") return json({ error: "Unknown action." }, 400);

  const text = clean(body.body, MARKSHEET_BODY_LIMIT + 1);
  if (text.length < 10) return json({ error: "Write a message of at least 10 characters." }, 400);
  if (text.length > MARKSHEET_BODY_LIMIT) return json({ error: `Message must be ${MARKSHEET_BODY_LIMIT} characters or fewer.` }, 400);
  const presetKey = PRESETS.find((item) => item.key === body.template)?.key ?? "custom_message";
  // The approved Meta template name — needed outside the 24-hour window.
  const waTemplateName = clean(body.waTemplateName, 120);
  const delivery = body.delivery === "Scheduled" ? "Scheduled" : "Now";
  const scheduledInput = clean(body.scheduledFor, 30);
  let scheduledFor: string | null = null;
  if (delivery === "Scheduled") {
    const when = new Date(scheduledInput);
    if (!scheduledInput || Number.isNaN(when.getTime())) return json({ error: "Choose a valid date and time." }, 400);
    scheduledFor = scheduledInput.replace("T", " ").slice(0, 16) + ":00";
  }
  const filters = filtersFrom(body as Row);

  const recipients = await buildRecipients(request, filters);
  const eligible = recipients.filter((s) => s.status === "Eligible").length;
  if (eligible === 0) return json({ error: "No staff with a reachable mobile match these filters." }, 400);

  const ch = await channel();
  const no = await batchNo();
  const connection = await db.getConnection();
  let batchId: number;
  try {
    await connection.beginTransaction();
    const [result] = await connection.query(
      `INSERT INTO wa_staff_batches SET batch_no=?, campus=?, department=?, designation=?, template_name=?, wa_template_name=?, body=?, delivery=?, scheduled_for=?, recipient_count=?, provider=?, created_by=?`,
      [no, filters.campus || null, filters.department || null, filters.designation || null, presetKey, waTemplateName || null, text, delivery, scheduledFor, recipients.length, ch.provider || null, user.name ?? user.email ?? "User"],
    );
    batchId = Number((result as { insertId: number }).insertId);
    for (const recipient of recipients) {
      const skipped = recipient.status === "Skipped";
      // Queued rows wait for the provider; the note says why nothing has been sent yet.
      const note = !skipped && delivery === "Now" && !ch.ready ? waProviderNote(ch) : null;
      await connection.query(
        `INSERT INTO wa_staff_messages SET batch_id=?, staff_id=?, staff_name=?, mobile=?, designation=?, rendered_body=?, status=?, skip_reason=?, error_text=?`,
        [batchId, recipient.staffId, recipient.name, recipient.mobile || null, recipient.designation || null, render(text, recipient),
          skipped ? "Skipped" : "Queued", skipped ? recipient.reason : null, note],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("WhatsApp message to staff batch failed", error);
    return json({ error: "The WhatsApp batch could not be saved." }, 500);
  } finally {
    connection.release();
  }

  let sent = 0;
  let failed = 0;
  if (delivery === "Now" && ch.ready) {
    ({ sent, failed } = await dispatch(batchId, no, ch, false));
  }
  return json({ ok: true, batchNo: no, eligible, skipped: recipients.length - eligible, sent, failed, scheduled: delivery === "Scheduled", queued: eligible - sent - failed });
}
