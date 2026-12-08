import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * Notification To Parents. Recipients are linked parent accounts of students in
 * the selected scope, one row per parent account. Each delivered notice creates
 * an in-app inbox entry (`notifications`, recipient_role = 'parent'). SMS is an
 * optional extra channel; without a configured gateway it stays Queued and is
 * never marked Sent. Push is not offered because no device-token registry exists.
 */

const LINKS = {
  noticeboard: { label: "School noticeboard", path: "/school-noticeboard" },
  attendance: { label: "Attendance & analytics", path: "/attendance-and-analytics" },
  fees: { label: "Fee vouchers", path: "/accounting/print-fee-vouchers/student-vouchers" },
  homework: { label: "Homework diary", path: "/daily-homework-diary/add-and-manage-diaries" },
} as const;
type LinkKey = keyof typeof LINKS;

type Row = Record<string, unknown>;
type Parent = {
  parentId: number; name: string; mobile: string; status: string; children: string[]; classLabel: string;
  eligible: boolean; reason: string;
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
  return { campus: read("campus", 100), className: read("class", 60), sectionName: read("section", 32) };
}

/** Parent accounts linked to in-scope active students, one entry per parent account. */
async function buildParents(request: Request, filters: ReturnType<typeof filtersFrom>): Promise<Parent[]> {
  const scope = campusScope(request, "e.campus");
  const values: (string | number)[] = [];
  let where = "e.status = 'Active' AND e.id = (SELECT MAX(x.id) FROM student_enrollments x WHERE x.admission_no = e.admission_no)";
  if (filters.campus) { where += " AND e.campus = ?"; values.push(filters.campus); }
  if (filters.className) { where += " AND e.class_name = ?"; values.push(filters.className); }
  if (filters.sectionName) { where += " AND e.section_name = ?"; values.push(filters.sectionName); }
  if (scope.sql) { where += ` AND ${scope.sql}`; values.push(...scope.values); }

  const [rows] = await db.query(
    `SELECT pa.id, pa.full_name, pa.phone, pa.status, s.full_name AS child_name, e.class_name, e.section_name
     FROM parent_student_links l
     JOIN parent_accounts pa ON pa.id = l.parent_id
     JOIN student_enrollments e ON e.admission_no = l.admission_no
     JOIN students s ON s.admission_no = e.admission_no
     WHERE ${where}
     ORDER BY pa.full_name, s.full_name`,
    values,
  );

  const parents = new Map<number, Parent>();
  for (const row of rows as Row[]) {
    const id = Number(row.id);
    const child = String(row.child_name || "");
    const existing = parents.get(id);
    if (existing) {
      if (!existing.children.includes(child)) existing.children.push(child);
      continue;
    }
    const status = String(row.status || "");
    const active = status === "Active";
    parents.set(id, {
      parentId: id, name: String(row.full_name || "Parent"), mobile: String(row.phone || "").trim(), status,
      children: [child], classLabel: `${row.class_name} ${row.section_name}`.trim(),
      eligible: active, reason: active ? "" : "Parent account is not active yet",
    });
  }
  return [...parents.values()];
}

async function optedOutMobiles() {
  const [rows] = await db.query("SELECT mobile FROM sms_opt_outs");
  return new Set((rows as Row[]).map((row) => String(row.mobile || "").trim()).filter(Boolean));
}

/*
 * Guardians who turned the SMS channel off in their unified-inbox channel
 * preferences (Notifications page) are skipped exactly like number opt-outs,
 * so the preference genuinely gates real provider dispatch.
 */
async function parentsSmsOff() {
  const [rows] = await db.query(
    "SELECT user_id FROM notification_preferences WHERE user_role = 'parent' AND channel = 'SMS' AND enabled = 0",
  );
  return new Set((rows as Row[]).map((row) => Number(row.user_id)));
}

function render(body: string, parent: Parent, school: string) {
  return body
    .replaceAll("{{parent}}", parent.name)
    .replaceAll("{{child}}", parent.children[0] ?? "")
    .replaceAll("{{children}}", parent.children.join(", "))
    .replaceAll("{{class}}", parent.classLabel)
    .replaceAll("{{school}}", school);
}

async function batchNo() {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM parent_notification_batches WHERE batch_no LIKE ?", [`PN-${stamp}-%`]);
  const n = Number((rows as Row[])[0]?.n ?? 0) + 1;
  return `PN-${stamp}-${String(n).padStart(3, "0")}`;
}

async function overview(request: Request) {
  const url = new URL(request.url);
  const filters = filtersFrom(url.searchParams);
  const user = await getSessionUser();
  const scope = campusScope(request, "campus");
  const [campusRows] = await db.query(`SELECT name FROM campuses WHERE status = 'Active'${scope.sql ? " AND name = ?" : ""}`, scope.values);
  const [classRows] = await db.query("SELECT DISTINCT class_name FROM student_enrollments WHERE status = 'Active' ORDER BY class_name");
  const [sectionRows] = filters.className
    ? await db.query("SELECT DISTINCT section_name FROM student_enrollments WHERE status = 'Active' AND class_name = ? ORDER BY section_name", [filters.className])
    : [[]];
  const parents = await buildParents(request, filters);
  const optedOut = await optedOutMobiles();
  const smsOffParents = await parentsSmsOff();
  const smsReadyFor = (parent: Parent) => Boolean(parent.mobile) && !optedOut.has(parent.mobile) && !smsOffParents.has(parent.parentId);
  const [batchRows] = await db.query(
    `SELECT b.*, DATE_FORMAT(b.scheduled_for, '%Y-%m-%dT%H:%i') AS scheduled_text, COUNT(r.id) AS total,
            SUM(r.status = 'Sent') AS inbox_sent, SUM(r.status = 'Scheduled') AS scheduled_count,
            SUM(r.status = 'Skipped') AS skipped, SUM(r.sms_status = 'Sent') AS sms_sent,
            SUM(r.sms_status = 'Failed') AS sms_failed, SUM(r.sms_status = 'Queued') AS sms_queued
     FROM parent_notification_batches b LEFT JOIN parent_notification_recipients r ON r.batch_id = b.id
     GROUP BY b.id ORDER BY b.id DESC LIMIT 25`,
  );
  return {
    filters,
    campuses: (campusRows as Row[]).map((row) => String(row.name)),
    classes: (classRows as Row[]).map((row) => String(row.class_name)),
    sections: (sectionRows as Row[]).map((row) => String(row.section_name)),
    links: Object.entries(LINKS).map(([key, value]) => ({ key, label: value.label, path: value.path })),
    parents: parents.map((parent) => ({
      id: parent.parentId, name: parent.name, mobile: parent.mobile ? maskMobile(parent.mobile) : "",
      children: parent.children, classLabel: parent.classLabel, status: parent.status,
      eligible: parent.eligible, smsReady: smsReadyFor(parent),
      reason: parent.reason,
    })),
    stats: {
      parents: parents.length,
      children: parents.reduce((sum, parent) => sum + parent.children.length, 0),
      eligible: parents.filter((parent) => parent.eligible).length,
      skipped: parents.filter((parent) => !parent.eligible).length,
      smsReady: parents.filter((parent) => parent.eligible && smsReadyFor(parent)).length,
    },
    provider: await configuredProvider(),
    canSend: user?.role === "admin",
    batches: (batchRows as Row[]).map((row) => ({
      id: Number(row.id), batchNo: String(row.batch_no), campus: row.campus ? String(row.campus) : "All campuses",
      scope: [row.class_name, row.section_name].filter(Boolean).join(" ") || "All classes",
      title: String(row.title), body: String(row.body), link: LINKS[row.link_key as LinkKey]?.label ?? String(row.link_key),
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

function maskMobile(mobile: string) {
  return mobile.length > 4 ? `${"•".repeat(Math.max(mobile.length - 4, 0))}${mobile.slice(-4)}` : mobile;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await overview(request));
  } catch (error) {
    console.error("Notification to parents overview failed", error);
    return json({ error: "Notification to parents data could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send notifications to parents." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = Number(body.batchId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid batch." }, 400);
    const provider = await configuredProvider();
    if (!provider) return json({ error: "Configure an SMS provider in SMS Settings before retrying." }, 400);
    const [rows] = await db.query(
      "SELECT id, mobile FROM parent_notification_recipients WHERE batch_id = ? AND status = 'Sent' AND sms_status IN ('Failed','Queued')",
      [id],
    );
    const [batch] = await db.query("SELECT title, body FROM parent_notification_batches WHERE id = ?", [id]);
    const first = (batch as Row[])[0];
    if (!first) return json({ error: "Choose a valid batch." }, 400);
    let sent = 0;
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.mobile), `${first.title}. ${first.body}`.slice(0, 480));
      if (result.ok) {
        sent += 1;
        await db.query("UPDATE parent_notification_recipients SET sms_status='Sent', sms_detail=NULL, provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        await db.query("UPDATE parent_notification_recipients SET sms_status='Failed', sms_detail=? WHERE id=?", [result.error.slice(0, 255), row.id]);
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

  const parents = await buildParents(request, filters);
  if (parents.length === 0) return json({ error: "No parents match these filters." }, 400);
  const eligible = parents.filter((parent) => parent.eligible);
  if (delivery === "Now" && eligible.length === 0) return json({ error: "Every parent in this audience is skipped. Nothing to send." }, 400);

  const provider = await configuredProvider();
  const optedOut = await optedOutMobiles();
  const smsOffParents = await parentsSmsOff();
  const school = "School";
  const link = LINKS[linkKey].path;
  const connection = await db.getConnection();
  let batchId = 0;
  let no = "";
  const notifications: { recipientId: number; notificationId: number; parent: Parent; skipSms: string | null }[] = [];
  try {
    await connection.beginTransaction();
    no = await batchNo();
    const [result] = await connection.query(
      `INSERT INTO parent_notification_batches SET batch_no=?, campus=?, class_name=?, section_name=?, title=?, body=?, link_key=?, channels=?, delivery=?, scheduled_for=?, recipient_count=?, created_by=?`,
      [no, filters.campus || null, filters.className || null, filters.sectionName || null, title, text, linkKey, channels, delivery,
        scheduledFor ? `${scheduledFor.replace("T", " ")}:00` : null, parents.length, user.name ?? user.email ?? "User"],
    );
    batchId = (result as { insertId: number }).insertId;

    const seenMobiles = new Set<string>();
    for (const parent of parents) {
      const mobile = parent.mobile;
      if (!parent.eligible) {
        await connection.query(
          "INSERT INTO parent_notification_recipients SET batch_id=?, parent_id=?, parent_name=?, mobile=?, children=?, status='Skipped', skip_reason=?",
          [batchId, parent.parentId, parent.name, mobile || null, parent.children.join(", ").slice(0, 500), parent.reason],
        );
        continue;
      }
      let notificationId: number | null = null;
      if (delivery === "Now") {
        const rendered = render(text, parent, school);
        const [note] = await connection.query(
          "INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link) VALUES ('parent', ?, 'Parent notice', ?, ?, ?)",
          [parent.parentId, title, rendered, link],
        );
        notificationId = (note as { insertId: number }).insertId;
        await connection.query(
          "INSERT INTO notification_deliveries (notification_id, channel, status, detail) VALUES (?, 'InApp', 'Sent', 'Inbox entry created')",
          [notificationId],
        );
      }
      let skipSms: string | null = null;
      if (wantsSms) {
        if (!mobile) skipSms = "No mobile on record";
        else if (optedOut.has(mobile)) skipSms = "Parent opted out of SMS";
        else if (smsOffParents.has(parent.parentId)) skipSms = "Parent turned SMS off in inbox preferences";
        else if (seenMobiles.has(mobile)) skipSms = "Number shared with another parent account";
        seenMobiles.add(mobile);
      }
      const smsStatus = !wantsSms ? "Not requested" : skipSms ? "Skipped" : "Queued";
      const smsDetail = skipSms ?? (delivery === "Scheduled" ? "Waiting for the scheduled send" : provider ? null : "No SMS provider configured (Settings → SMS Settings).");
      await connection.query(
        `INSERT INTO parent_notification_recipients SET batch_id=?, parent_id=?, parent_name=?, mobile=?, children=?, status=?, notification_id=?, sms_status=?, sms_detail=?`,
        [batchId, parent.parentId, parent.name, mobile || null, parent.children.join(", ").slice(0, 500),
          delivery === "Scheduled" ? "Scheduled" : "Sent", notificationId, smsStatus, smsDetail],
      );
      if (notificationId) notifications.push({ recipientId: parent.parentId, notificationId, parent, skipSms });
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("Notification to parents batch failed", error);
    return json({ error: "The notification batch could not be saved." }, 500);
  } finally {
    connection.release();
  }

  // SMS dispatch only for "Now" batches with a configured provider; never marked Sent without acceptance.
  let smsSent = 0;
  let smsFailed = 0;
  if (delivery === "Now" && wantsSms && provider) {
    const [rows] = await db.query(
      "SELECT id, mobile FROM parent_notification_recipients WHERE batch_id = ? AND sms_status = 'Queued'",
      [batchId],
    );
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.mobile), `${title}. ${text}`.slice(0, 480));
      if (result.ok) {
        smsSent += 1;
        await db.query("UPDATE parent_notification_recipients SET sms_status='Sent', provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        smsFailed += 1;
        await db.query("UPDATE parent_notification_recipients SET sms_status='Failed', sms_detail=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
  }
  return json({
    ok: true, batchNo: no, eligible: eligible.length, skipped: parents.length - eligible.length,
    inbox: delivery === "Now" ? notifications.length : 0, smsSent, smsFailed,
    scheduled: delivery === "Scheduled",
  });
}
