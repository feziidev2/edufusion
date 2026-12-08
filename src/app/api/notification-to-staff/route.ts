import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * Notification To Staff. Recipients are current staff (Probation, Active or On Leave).
 * Each delivered notice creates an in-app inbox entry (`notifications`, recipient_role =
 * 'staff') for the staff member's login account, matched by email. Staff without a
 * linked login account are recorded as Skipped with that reason. SMS is optional and
 * stays Queued without a configured gateway; it is only marked Sent when accepted.
 * Only non-sensitive placeholders are rendered (no salary, CNIC or bank data).
 */

const LINKS = {
  noticeboard: { label: "School noticeboard", path: "/school-noticeboard" },
  tasks: { label: "Task management", path: "/task-management" },
  leave: { label: "Leave management", path: "/leave-management" },
} as const;
type LinkKey = keyof typeof LINKS;

type Row = Record<string, unknown>;
type Recipient = {
  staffId: number; name: string; mobile: string; designation: string; department: string; campus: string;
  userId: number | null; eligible: boolean; reason: string;
};

const clean = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function filtersFrom(source: URLSearchParams | Row) {
  const read = (key: string, max: number) => {
    const value = source instanceof URLSearchParams ? source.get(key) : source[key];
    return clean(value, max);
  };
  return { campus: read("campus", 100), department: read("department", 120), designation: read("designation", 100) };
}

function maskMobile(mobile: string) {
  return mobile.length > 4 ? `${"•".repeat(Math.max(mobile.length - 4, 0))}${mobile.slice(-4)}` : mobile;
}

/** Staff in scope with their linked login account (matched by email) and inbox eligibility. */
async function buildRecipients(request: Request, filters: ReturnType<typeof filtersFrom>): Promise<Recipient[]> {
  const scope = campusScope(request, "st.campus");
  const values: (string | number)[] = [];
  let where = "st.status IN ('Probation', 'Active', 'On Leave')";
  if (filters.campus) { where += " AND st.campus = ?"; values.push(filters.campus); }
  if (filters.department) { where += " AND d.name = ?"; values.push(filters.department); }
  if (filters.designation) { where += " AND st.designation = ?"; values.push(filters.designation); }
  if (scope.sql) { where += ` AND ${scope.sql}`; values.push(...scope.values); }

  const [rows] = await db.query(
    `SELECT st.id, st.first_name, st.last_name, st.mobile, st.designation, st.campus, d.name AS department_name,
            (SELECT MIN(u.id) FROM users u WHERE LOWER(u.email) = LOWER(st.email) AND u.role = 'staff') AS user_id
     FROM staff st LEFT JOIN departments d ON d.id = st.department_id
     WHERE ${where} ORDER BY st.first_name, st.last_name`,
    values,
  );
  return (rows as Row[]).map((row): Recipient => {
    const userId = row.user_id == null ? null : Number(row.user_id);
    return {
      staffId: Number(row.id),
      name: [row.first_name, row.last_name].filter(Boolean).join(" "),
      mobile: String(row.mobile || "").trim(),
      designation: String(row.designation || ""),
      department: String(row.department_name || "—"),
      campus: String(row.campus || ""),
      userId,
      eligible: userId !== null,
      reason: userId === null ? "No login account linked to this email" : "",
    };
  });
}

/*
 * Staff logins who turned the SMS channel off in their unified-inbox channel
 * preferences (Notifications page) are skipped exactly like number opt-outs,
 * so the preference genuinely gates real provider dispatch.
 */
async function staffSmsOff() {
  const [rows] = await db.query(
    "SELECT user_id FROM notification_preferences WHERE user_role = 'staff' AND channel = 'SMS' AND enabled = 0",
  );
  return new Set((rows as Row[]).map((row) => Number(row.user_id)));
}

async function optedOutMobiles() {
  const [rows] = await db.query("SELECT mobile FROM sms_opt_outs");
  return new Set((rows as Row[]).map((row) => String(row.mobile || "").trim()).filter(Boolean));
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
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM staff_notification_batches WHERE batch_no LIKE ?", [`SN-${stamp}-%`]);
  const n = Number((rows as Row[])[0]?.n ?? 0) + 1;
  return `SN-${stamp}-${String(n).padStart(3, "0")}`;
}

async function overview(request: Request) {
  const url = new URL(request.url);
  const filters = filtersFrom(url.searchParams);
  const user = await getSessionUser();
  const scope = campusScope(request, "name");
  const [campusRows] = await db.query(`SELECT name FROM campuses WHERE status = 'Active'${scope.sql ? " AND name = ?" : ""}`, scope.values);
  const [deptRows] = await db.query("SELECT name FROM departments ORDER BY name");
  const [desigRows] = await db.query("SELECT DISTINCT designation FROM staff WHERE status IN ('Probation','Active','On Leave') ORDER BY designation");
  const recipients = await buildRecipients(request, filters);
  const optedOut = await optedOutMobiles();
  const smsOffUsers = await staffSmsOff();
  const smsReadyFor = (staff: Recipient) => Boolean(staff.mobile) && !optedOut.has(staff.mobile)
    && !(staff.userId !== null && smsOffUsers.has(staff.userId));
  const [batchRows] = await db.query(
    `SELECT b.*, DATE_FORMAT(b.scheduled_for, '%Y-%m-%dT%H:%i') AS scheduled_text, COUNT(r.id) AS total,
            SUM(r.status = 'Sent') AS inbox_sent, SUM(r.status = 'Scheduled') AS scheduled_count,
            SUM(r.status = 'Skipped') AS skipped, SUM(r.sms_status = 'Sent') AS sms_sent,
            SUM(r.sms_status = 'Failed') AS sms_failed, SUM(r.sms_status = 'Queued') AS sms_queued
     FROM staff_notification_batches b LEFT JOIN staff_notification_recipients r ON r.batch_id = b.id
     GROUP BY b.id ORDER BY b.id DESC LIMIT 25`,
  );
  return {
    filters,
    campuses: (campusRows as Row[]).map((row) => String(row.name)),
    departments: (deptRows as Row[]).map((row) => String(row.name)),
    designations: (desigRows as Row[]).map((row) => String(row.designation)),
    links: Object.entries(LINKS).map(([key, value]) => ({ key, label: value.label, path: value.path })),
    staff: recipients.map((staff) => ({
      id: staff.staffId, name: staff.name, mobile: staff.mobile ? maskMobile(staff.mobile) : "",
      designation: staff.designation, department: staff.department, campus: staff.campus,
      eligible: staff.eligible, reason: staff.reason, smsReady: smsReadyFor(staff),
    })),
    stats: {
      staff: recipients.length,
      eligible: recipients.filter((staff) => staff.eligible).length,
      skipped: recipients.filter((staff) => !staff.eligible).length,
      smsReady: recipients.filter((staff) => staff.eligible && smsReadyFor(staff)).length,
    },
    provider: await configuredProvider(),
    canSend: user?.role === "admin",
    batches: (batchRows as Row[]).map((row) => ({
      id: Number(row.id), batchNo: String(row.batch_no), campus: row.campus ? String(row.campus) : "All campuses",
      scope: [row.department, row.designation].filter(Boolean).join(" · ") || "All staff",
      title: String(row.title), body: String(row.body),
      link: LINKS[row.link_key as LinkKey]?.label ?? String(row.link_key),
      channels: String(row.channels).split(",").filter(Boolean), delivery: String(row.delivery),
      scheduledFor: row.scheduled_text ? String(row.scheduled_text) : null,
      createdBy: String(row.created_by || ""),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      total: Number(row.total), inboxSent: Number(row.inbox_sent || 0), scheduled: Number(row.scheduled_count || 0),
      skipped: Number(row.skipped || 0), smsSent: Number(row.sms_sent || 0),
      smsFailed: Number(row.sms_failed || 0), smsQueued: Number(row.sms_queued || 0),
    })),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await overview(request));
  } catch (error) {
    console.error("Notification to staff overview failed", error);
    return json({ error: "Notification to staff data could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send notifications to staff." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = Number(body.batchId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid batch." }, 400);
    const provider = await configuredProvider();
    if (!provider) return json({ error: "Configure an SMS provider in SMS Settings before retrying." }, 400);
    const [batch] = await db.query("SELECT title, body FROM staff_notification_batches WHERE id = ?", [id]);
    const first = (batch as Row[])[0];
    if (!first) return json({ error: "Choose a valid batch." }, 400);
    const [rows] = await db.query(
      "SELECT id, mobile FROM staff_notification_recipients WHERE batch_id = ? AND status = 'Sent' AND sms_status IN ('Failed','Queued')",
      [id],
    );
    let sent = 0;
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.mobile), `${first.title}. ${first.body}`.slice(0, 480));
      if (result.ok) {
        sent += 1;
        await db.query("UPDATE staff_notification_recipients SET sms_status='Sent', sms_detail=NULL, provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        await db.query("UPDATE staff_notification_recipients SET sms_status='Failed', sms_detail=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
    return json({ ok: true, sent, attempted: (rows as Row[]).length });
  }

  if (body.action !== "send") return json({ error: "Unknown action." }, 400);

  const title = clean(body.title, 120);
  const text = clean(body.body, 600);
  const linkKey = (Object.keys(LINKS) as LinkKey[]).find((key) => key === body.linkKey);
  const wantsSms = Array.isArray(body.channels) && body.channels.includes("SMS");
  const channels = wantsSms ? "InApp,SMS" : "InApp";
  const delivery = body.delivery === "Scheduled" ? "Scheduled" : "Now";
  const scheduledFor = delivery === "Scheduled" ? clean(body.scheduledFor, 30) : "";
  const filters = filtersFrom(body as Row);

  if (title.length < 3) return json({ error: "Write a title of at least 3 characters." }, 400);
  if (text.length < 10) return json({ error: "Write a message of at least 10 characters." }, 400);
  if (!linkKey) return json({ error: "Choose a linked screen for the notification." }, 400);
  if (delivery === "Scheduled" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledFor)) return json({ error: "Choose a valid schedule date and time." }, 400);
  if (delivery === "Scheduled" && Date.parse(scheduledFor) <= Date.now()) return json({ error: "The schedule must be in the future." }, 400);

  const recipients = await buildRecipients(request, filters);
  if (recipients.length === 0) return json({ error: "No staff match these filters." }, 400);
  const eligible = recipients.filter((staff) => staff.eligible);
  if (eligible.length === 0) return json({ error: "No staff in this audience have a linked login account. Nothing to send." }, 400);

  const provider = await configuredProvider();
  const optedOut = await optedOutMobiles();
  const smsOffUsers = await staffSmsOff();
  const link = LINKS[linkKey].path;
  const connection = await db.getConnection();
  let no = "";
  let inbox = 0;
  const smsQueue: number[] = [];
  try {
    await connection.beginTransaction();
    no = await batchNo();
    const [result] = await connection.query(
      `INSERT INTO staff_notification_batches SET batch_no=?, campus=?, department=?, designation=?, title=?, body=?, link_key=?, channels=?, delivery=?, scheduled_for=?, recipient_count=?, created_by=?`,
      [no, filters.campus || null, filters.department || null, filters.designation || null, title, text, linkKey, channels, delivery,
        scheduledFor ? `${scheduledFor.replace("T", " ")}:00` : null, recipients.length, user.name ?? user.email ?? "User"],
    );
    const batchId = (result as { insertId: number }).insertId;

    const seenMobiles = new Set<string>();
    for (const staff of recipients) {
      const mobile = staff.mobile;
      if (!staff.eligible) {
        await connection.query(
          "INSERT INTO staff_notification_recipients SET batch_id=?, staff_id=?, staff_name=?, mobile=?, designation=?, status='Skipped', skip_reason=?",
          [batchId, staff.staffId, staff.name, mobile || null, staff.designation, staff.reason],
        );
        continue;
      }
      let notificationId: number | null = null;
      if (delivery === "Now") {
        const [note] = await connection.query(
          "INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link) VALUES ('staff', ?, 'Staff notice', ?, ?, ?)",
          [staff.userId, title, render(text, staff, "School"), link],
        );
        notificationId = (note as { insertId: number }).insertId;
        await connection.query(
          "INSERT INTO notification_deliveries (notification_id, channel, status, detail) VALUES (?, 'InApp', 'Sent', 'Inbox entry created')",
          [notificationId],
        );
        inbox += 1;
      }
      let skipSms: string | null = null;
      if (wantsSms) {
        if (!mobile) skipSms = "No mobile on record";
        else if (optedOut.has(mobile)) skipSms = "Staff member opted out of SMS";
        else if (staff.userId !== null && smsOffUsers.has(staff.userId)) skipSms = "Staff member turned SMS off in inbox preferences";
        else if (seenMobiles.has(mobile)) skipSms = "Number shared with another staff member";
        seenMobiles.add(mobile);
      }
      const smsStatus = !wantsSms ? "Not requested" : skipSms ? "Skipped" : "Queued";
      const smsDetail = skipSms ?? (delivery === "Scheduled" ? "Waiting for the scheduled send" : provider ? null : "No SMS provider configured (Settings → SMS Settings).");
      const [rec] = await connection.query(
        "INSERT INTO staff_notification_recipients SET batch_id=?, staff_id=?, staff_name=?, mobile=?, designation=?, status=?, notification_id=?, sms_status=?, sms_detail=?",
        [batchId, staff.staffId, staff.name, mobile || null, staff.designation,
          delivery === "Scheduled" ? "Scheduled" : "Sent", notificationId, smsStatus, smsDetail],
      );
      if (smsStatus === "Queued") smsQueue.push((rec as { insertId: number }).insertId);
    }
    await connection.commit();

    // SMS dispatch only for "Now" batches with a configured provider.
    let smsSent = 0;
    let smsFailed = 0;
    if (delivery === "Now" && wantsSms && provider) {
      for (const recipientId of smsQueue) {
        const [rows] = await connection.query("SELECT mobile FROM staff_notification_recipients WHERE id = ?", [recipientId]);
        const mobile = String((rows as Row[])[0]?.mobile ?? "");
        const result = await sendSms(mobile, `${title}. ${text}`.slice(0, 480));
        if (result.ok) {
          smsSent += 1;
          await connection.query("UPDATE staff_notification_recipients SET sms_status='Sent', provider_ref=? WHERE id=?", [result.providerRef, recipientId]);
        } else {
          smsFailed += 1;
          await connection.query("UPDATE staff_notification_recipients SET sms_status='Failed', sms_detail=? WHERE id=?", [result.error.slice(0, 255), recipientId]);
        }
      }
    }
    return json({
      ok: true, batchNo: no, eligible: eligible.length, skipped: recipients.length - eligible.length,
      inbox: delivery === "Now" ? inbox : 0, smsSent, smsFailed, scheduled: delivery === "Scheduled",
    });
  } catch (error) {
    await connection.rollback();
    console.error("Notification to staff batch failed", error);
    return json({ error: "The notification batch could not be saved." }, 500);
  } finally {
    connection.release();
  }
}
