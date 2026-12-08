import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";

/**
 * Sent Notifications History. Reads the batch tables of the three Mobile App
 * Notification workflows (parents, staff, students) and reports delivery, inbox
 * read ("opened") and SMS outcomes per batch. Retry is handled by each workflow's
 * own route, which owns the provider call; this route only reads.
 */

type Row = Record<string, unknown>;
type Audience = "parents" | "staff" | "students";

// Per-audience column mapping so the three workflows share one history shape.
const SOURCES: Record<Audience, { batches: string; recipients: string; name: string; detail: string; label: string; route: string; path: string }> = {
  parents: {
    batches: "parent_notification_batches", recipients: "parent_notification_recipients",
    name: "r.parent_name", detail: "r.children", label: "Parents",
    route: "/api/notification-to-parents", path: "/mobile-app-notifications/notification-to-parents",
  },
  staff: {
    batches: "staff_notification_batches", recipients: "staff_notification_recipients",
    name: "r.staff_name", detail: "r.designation", label: "Staff",
    route: "/api/notification-to-staff", path: "/mobile-app-notifications/notification-to-staff",
  },
  students: {
    batches: "student_notification_batches", recipients: "student_notification_recipients",
    name: "r.student_name", detail: "CONCAT_WS(' · ', r.class_label, r.guardian_name)", label: "Students",
    route: "/api/notification-to-students", path: "/mobile-app-notifications/notification-to-students",
  },
};
const AUDIENCES = Object.keys(SOURCES) as Audience[];

const clean = (value: string | null, max = 120) => (value ?? "").trim().slice(0, max);
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const num = (value: unknown) => Number(value ?? 0);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

function batchSql(audience: Audience, request: Request, filters: { from: string; to: string; q: string }) {
  const src = SOURCES[audience];
  const scope = campusScope(request, "b.campus");
  const values: (string | number)[] = [];
  let where = "1 = 1";
  if (scope.sql) { where += ` AND ${scope.sql}`; values.push(...scope.values); }
  if (filters.from) { where += " AND b.created_at >= ?"; values.push(`${filters.from} 00:00:00`); }
  if (filters.to) { where += " AND b.created_at <= ?"; values.push(`${filters.to} 23:59:59`); }
  if (filters.q) { where += " AND (b.title LIKE ? OR b.batch_no LIKE ?)"; values.push(`%${filters.q}%`, `%${filters.q}%`); }
  const count = (cond: string) => `(SELECT COUNT(*) FROM ${src.recipients} r WHERE r.batch_id = b.id${cond})`;
  const sql = `
    SELECT '${audience}' AS audience, b.id, b.batch_no, b.campus, b.title, b.body, b.link_key, b.channels, b.delivery,
      b.scheduled_for, b.created_by, b.created_at,
      ${count("")} AS total,
      ${count(" AND r.status = 'Sent'")} AS delivered,
      ${count(" AND r.status = 'Skipped'")} AS skipped,
      ${count(" AND r.status = 'Scheduled'")} AS scheduled,
      ${count(" AND r.sms_status = 'Sent'")} AS sms_sent,
      ${count(" AND r.sms_status = 'Failed'")} AS sms_failed,
      ${count(" AND r.sms_status = 'Queued'")} AS sms_queued,
      (SELECT COUNT(*) FROM ${src.recipients} r JOIN notifications n ON n.id = r.notification_id
        WHERE r.batch_id = b.id AND n.read_at IS NOT NULL) AS opened
    FROM ${src.batches} b WHERE ${where}`;
  return { sql, values };
}

type Batch = Row & { audience: Audience };

function shape(row: Row) {
  const total = num(row.total);
  return {
    key: `${row.audience}:${row.id}`,
    audience: row.audience as Audience,
    audienceLabel: SOURCES[row.audience as Audience].label,
    id: num(row.id),
    batchNo: String(row.batch_no),
    campus: String(row.campus ?? ""),
    title: String(row.title),
    body: String(row.body),
    link: String(row.link_key),
    channels: String(row.channels).split(",").map((c) => c.trim()).filter(Boolean),
    delivery: String(row.delivery),
    scheduledFor: row.scheduled_for ? new Date(row.scheduled_for as string).toISOString() : null,
    createdBy: String(row.created_by ?? ""),
    createdAt: new Date(row.created_at as string).toISOString(),
    total, delivered: num(row.delivered), skipped: num(row.skipped), scheduled: num(row.scheduled),
    opened: num(row.opened), smsSent: num(row.sms_sent), smsFailed: num(row.sms_failed), smsQueued: num(row.sms_queued),
  };
}

async function history(request: Request) {
  const url = new URL(request.url);
  const audienceParam = clean(url.searchParams.get("audience"), 20);
  const outcome = clean(url.searchParams.get("outcome"), 20);
  const from = clean(url.searchParams.get("from"), 10);
  const to = clean(url.searchParams.get("to"), 10);
  const filters = { from: isDate(from) ? from : "", to: isDate(to) ? to : "", q: clean(url.searchParams.get("q")) };
  const audiences = AUDIENCES.includes(audienceParam as Audience) ? [audienceParam as Audience] : AUDIENCES;

  const parts = audiences.map((a) => batchSql(a, request, filters));
  const [rows] = await db.query(
    `SELECT * FROM (${parts.map((p) => `(${p.sql})`).join(" UNION ALL ")}) u ORDER BY u.created_at DESC, u.id DESC`,
    parts.flatMap((p) => p.values),
  );

  let batches = (rows as Batch[]).map(shape);
  if (outcome === "scheduled") batches = batches.filter((b) => b.delivery === "Scheduled");
  if (outcome === "issues") batches = batches.filter((b) => b.smsFailed + b.smsQueued + b.skipped > 0);
  if (outcome === "unread") batches = batches.filter((b) => b.delivered > b.opened);

  const sum = (key: keyof (typeof batches)[number]) => batches.reduce((acc, b) => acc + Number(b[key]), 0);
  const delivered = sum("delivered");
  const stats = {
    batches: batches.length,
    recipients: sum("total"),
    delivered,
    opened: sum("opened"),
    openRate: delivered ? Math.round((sum("opened") / delivered) * 100) : 0,
    skipped: sum("skipped"),
    smsFailed: sum("smsFailed"),
    smsQueued: sum("smsQueued"),
    scheduled: sum("scheduled"),
  };
  return { stats, batches: batches.slice(0, 200), total: batches.length };
}

async function detail(request: Request, key: string) {
  const [audienceRaw, idRaw] = key.split(":");
  const audience = audienceRaw as Audience;
  const id = Number(idRaw);
  if (!AUDIENCES.includes(audience) || !Number.isSafeInteger(id) || id <= 0) return null;
  const src = SOURCES[audience];
  const scope = campusScope(request, "b.campus");
  const values: (string | number)[] = [id];
  let guard = "";
  if (scope.sql) { guard = ` AND ${scope.sql}`; values.push(...scope.values); }
  const [owner] = await db.query(`SELECT b.id FROM ${src.batches} b WHERE b.id = ?${guard}`, values);
  if (!(owner as Row[]).length) return null;
  const [rows] = await db.query(
    `SELECT r.id, ${src.name} AS name, ${src.detail} AS detail, r.mobile, r.status, r.skip_reason, r.sms_status, r.sms_detail,
       (n.read_at IS NOT NULL) AS opened
     FROM ${src.recipients} r LEFT JOIN notifications n ON n.id = r.notification_id
     WHERE r.batch_id = ? ORDER BY r.status = 'Skipped', name`,
    [id],
  );
  return (rows as Row[]).map((r) => ({
    id: num(r.id), name: String(r.name ?? ""), detail: String(r.detail ?? ""), mobile: String(r.mobile ?? ""),
    status: String(r.status), skipReason: String(r.skip_reason ?? ""), smsStatus: String(r.sms_status),
    smsDetail: String(r.sms_detail ?? ""), opened: Boolean(r.opened),
  }));
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  const batch = new URL(request.url).searchParams.get("batch");
  try {
    if (batch) {
      const recipients = await detail(request, batch);
      if (!recipients) return json({ error: "Choose a valid batch." }, 404);
      return json({ recipients });
    }
    return json({ ...(await history(request)), canSend: user.role === "admin", audiences: AUDIENCES.map((a) => ({ key: a, label: SOURCES[a].label, path: SOURCES[a].path })) });
  } catch (error) {
    console.error("Notification history failed", error);
    return json({ error: "Notification history could not be loaded." }, 500);
  }
}
