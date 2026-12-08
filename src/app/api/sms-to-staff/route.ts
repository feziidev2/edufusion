import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * SMS to Staff. Recipients are current staff (not resigned or terminated) with
 * a mobile number. Opt-outs and shared numbers stay visible as Skipped rows with
 * a reason. Bulk templates only expose non-sensitive placeholders: salary, CNIC
 * and bank details are never rendered. Without a configured gateway, messages
 * stay Queued; they are only marked Sent when the transport accepts them.
 */

type Row = Record<string, unknown>;
type Recipient = {
  staffId: number; name: string; mobile: string; designation: string; department: string;
  campus: string; status: "Eligible" | "Skipped"; reason: string;
};

const clean = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const idOf = (value: unknown) => Number(value);

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function filtersFrom(url: URL) {
  return {
    campus: clean(url.searchParams.get("campus"), 100),
    department: clean(url.searchParams.get("department"), 120),
    designation: clean(url.searchParams.get("designation"), 100),
  };
}

async function buildRecipients(request: Request, filters: ReturnType<typeof filtersFrom>) {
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
     WHERE ${where} ORDER BY st.first_name, st.last_name`, values,
  );
  const [optRows] = await db.query("SELECT mobile FROM sms_opt_outs");
  const optedOut = new Set((optRows as Row[]).map((row) => String(row.mobile || "").trim()).filter(Boolean));

  const seen = new Set<string>();
  return (rows as Row[]).map((row): Recipient => {
    const mobile = String(row.mobile || "").trim();
    let status: Recipient["status"] = "Eligible";
    let reason = "";
    if (!mobile) { status = "Skipped"; reason = "No mobile number on record"; }
    else if (optedOut.has(mobile)) { status = "Skipped"; reason = "Staff member opted out of SMS"; }
    else if (seen.has(mobile)) { status = "Skipped"; reason = "Number shared with another staff member"; }
    if (mobile) seen.add(mobile);
    return {
      staffId: Number(row.id),
      name: [row.first_name, row.last_name].filter(Boolean).join(" "),
      mobile, designation: String(row.designation || ""), department: String(row.department_name || "—"),
      campus: String(row.campus || ""), status, reason,
    };
  });
}

function render(body: string, recipient: Recipient, school: string) {
  return body
    .replaceAll("{{name}}", recipient.name)
    .replaceAll("{{designation}}", recipient.designation)
    .replaceAll("{{department}}", recipient.department)
    .replaceAll("{{school}}", school);
}

async function batchNo() {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM sms_staff_batches WHERE batch_no LIKE ?", [`SMSS-${stamp}-%`]);
  const n = Number((rows as Row[])[0]?.n ?? 0) + 1;
  return `SMSS-${stamp}-${String(n).padStart(3, "0")}`;
}

async function overview(request: Request) {
  const filters = filtersFrom(new URL(request.url));
  const user = await getSessionUser();
  const scope = campusScope(request, "name");
  const [campusRows] = await db.query(`SELECT name FROM campuses WHERE status = 'Active'${scope.sql ? ` AND ${scope.sql}` : ""} ORDER BY sort_order, name`, scope.values);
  const [deptRows] = await db.query("SELECT DISTINCT name FROM departments WHERE status = 'Active' ORDER BY name");
  const [desigRows] = await db.query("SELECT DISTINCT designation FROM staff WHERE status IN ('Probation','Active','On Leave') ORDER BY designation");
  const recipients = await buildRecipients(request, filters);
  const [batchRows] = await db.query(
    `SELECT b.*, COUNT(m.id) AS total, SUM(m.status='Sent') AS sent, SUM(m.status='Failed') AS failed,
            SUM(m.status='Skipped') AS skipped, SUM(m.status='Queued') AS queued
     FROM sms_staff_batches b LEFT JOIN sms_staff_messages m ON m.batch_id = b.id
     GROUP BY b.id ORDER BY b.id DESC LIMIT 25`,
  );
  return {
    filters,
    campuses: (campusRows as Row[]).map((row) => String(row.name)),
    departments: (deptRows as Row[]).map((row) => String(row.name)),
    designations: (desigRows as Row[]).map((row) => String(row.designation)),
    recipients,
    stats: {
      staff: recipients.length,
      eligible: recipients.filter((r) => r.status === "Eligible").length,
      skipped: recipients.filter((r) => r.status === "Skipped").length,
      departments: new Set(recipients.map((r) => r.department)).size,
    },
    provider: await configuredProvider(),
    canSend: user?.role === "admin",
    batches: (batchRows as Row[]).map((row) => ({
      id: Number(row.id), batchNo: String(row.batch_no), campus: row.campus ? String(row.campus) : "All campuses",
      scope: [row.department_name, row.designation].filter(Boolean).join(" · ") || "All staff",
      messageMode: "Staff", delivery: String(row.delivery), body: String(row.body),
      createdBy: String(row.created_by || ""), createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      total: Number(row.total), sent: Number(row.sent || 0), failed: Number(row.failed || 0),
      skipped: Number(row.skipped || 0), queued: Number(row.queued || 0),
    })),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await overview(request));
  } catch (error) {
    console.error("SMS to staff overview failed", error);
    return json({ error: "SMS to staff data could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send SMS to staff." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = idOf(body.batchId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid batch." }, 400);
    const provider = await configuredProvider();
    if (!provider) return json({ error: "Configure an SMS provider in SMS Settings before retrying." }, 400);
    const [rows] = await db.query("SELECT id, staff_mobile, rendered_body FROM sms_staff_messages WHERE batch_id = ? AND status IN ('Failed','Queued')", [id]);
    let sent = 0;
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.staff_mobile), String(row.rendered_body));
      if (result.ok) {
        sent += 1;
        await db.query("UPDATE sms_staff_messages SET status='Sent', error_text=NULL, provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        await db.query("UPDATE sms_staff_messages SET status='Failed', error_text=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
    return json({ ok: true, sent, attempted: (rows as Row[]).length });
  }

  if (body.action !== "send") return json({ error: "Unknown action." }, 400);

  const text = clean(body.body, 480);
  const delivery = body.delivery === "Scheduled" ? "Scheduled" : "Now";
  const scheduledFor = delivery === "Scheduled" ? clean(body.scheduledFor, 30) : "";
  const filters = { campus: clean(body.campus, 100), department: clean(body.department, 120), designation: clean(body.designation, 100) };
  if (text.length < 10) return json({ error: "Write a message of at least 10 characters." }, 400);
  if (delivery === "Scheduled" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledFor)) return json({ error: "Choose a valid schedule date and time." }, 400);
  if (delivery === "Scheduled" && Date.parse(scheduledFor) <= Date.now()) return json({ error: "The schedule must be in the future." }, 400);

  const recipients = await buildRecipients(request, filters);
  if (recipients.length === 0) return json({ error: "No staff match these filters." }, 400);
  const eligible = recipients.filter((r) => r.status === "Eligible").length;
  if (delivery === "Now" && eligible === 0) return json({ error: "Every staff member in this audience is skipped. Nothing to send." }, 400);

  const provider = await configuredProvider();
  const school = "School";
  const connection = await db.getConnection();
  let batchId = 0;
  let no = "";
  try {
    await connection.beginTransaction();
    no = await batchNo();
    const [result] = await connection.query(
      `INSERT INTO sms_staff_batches SET batch_no=?, campus=?, department_name=?, designation=?, body=?, delivery=?, scheduled_for=?, recipient_count=?, created_by=?`,
      [no, filters.campus || null, filters.department || null, filters.designation || null, text, delivery, scheduledFor ? scheduledFor.replace("T", " ") + ":00" : null, recipients.length, user.name ?? user.email ?? "User"],
    );
    batchId = (result as { insertId: number }).insertId;
    for (const recipient of recipients) {
      const rendered = render(text, recipient, school);
      const skipped = recipient.status === "Skipped";
      await connection.query(
        `INSERT INTO sms_staff_messages SET batch_id=?, staff_id=?, staff_name=?, staff_mobile=?, designation=?, rendered_body=?, status=?, skip_reason=?, error_text=?`,
        [batchId, recipient.staffId, recipient.name, recipient.mobile || null, recipient.designation, rendered, skipped ? "Skipped" : "Queued",
          skipped ? recipient.reason : null,
          !skipped && delivery === "Now" && !provider ? "No SMS provider configured (Settings → SMS Settings)." : null],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("SMS to staff batch failed", error);
    return json({ error: "The SMS batch could not be saved." }, 500);
  } finally {
    connection.release();
  }

  // Dispatch immediately only for "Now" batches with a configured provider.
  let sent = 0;
  let failed = 0;
  if (delivery === "Now" && provider) {
    const [rows] = await db.query("SELECT id, staff_mobile, rendered_body FROM sms_staff_messages WHERE batch_id = ? AND status = 'Queued'", [batchId]);
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.staff_mobile), String(row.rendered_body));
      if (result.ok) {
        sent += 1;
        await db.query("UPDATE sms_staff_messages SET status='Sent', provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        failed += 1;
        await db.query("UPDATE sms_staff_messages SET status='Failed', error_text=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
  }
  return json({ ok: true, batchNo: no, eligible, skipped: recipients.length - eligible, sent, failed, queued: delivery === "Scheduled" || !provider });
}
