import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * Unified history of every SMS attempt: parent batches, staff batches and direct
 * messages. Status is only "Sent" when the gateway accepted the message. Nothing is
 * labelled Delivered, because no delivery receipts are stored yet. Retry resends
 * Failed rows only.
 */

type Row = Record<string, unknown>;
const CHANNELS = ["Parents", "Staff", "Direct"] as const;
const STATUSES = ["Queued", "Sent", "Failed", "Skipped", "Blocked"] as const;
const LIMIT = 300;

const HISTORY_SQL = `
  WITH history AS (
    SELECT 'Parents' AS channel, m.id AS id, b.batch_no AS reference, m.guardian_name AS recipient_name,
      m.guardian_mobile AS recipient, m.rendered_body AS body, m.status AS status,
      COALESCE(m.skip_reason, m.error_text) AS reason, m.provider_ref AS provider_ref,
      b.created_by AS operator, m.created_at AS created_at, b.delivery AS delivery, b.campus AS campus
    FROM sms_parent_messages m JOIN sms_parent_batches b ON b.id = m.batch_id
    UNION ALL
    SELECT 'Staff', m.id, b.batch_no, m.staff_name, m.staff_mobile, m.rendered_body, m.status,
      COALESCE(m.skip_reason, m.error_text), m.provider_ref, b.created_by, m.created_at, b.delivery, b.campus
    FROM sms_staff_messages m JOIN sms_staff_batches b ON b.id = m.batch_id
    UNION ALL
    SELECT 'Direct', d.id, CONCAT('DM-', d.id), d.purpose, d.recipient, d.body, d.status,
      COALESCE(d.block_reason, d.error_text), d.provider_ref, d.created_by, d.created_at, d.delivery, NULL
    FROM sms_direct_messages d
  )`;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

const clean = (value: unknown, max = 120) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

function timestamp(value: unknown) {
  return value instanceof Date ? value.toISOString() : value ? String(value) : null;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  const url = new URL(request.url);
  const channel = url.searchParams.get("channel") ?? "All";
  const status = url.searchParams.get("status") ?? "All";
  const from = clean(url.searchParams.get("from"), 10);
  const to = clean(url.searchParams.get("to"), 10);
  const operator = clean(url.searchParams.get("operator"));
  const q = clean(url.searchParams.get("q"));
  const campus = campusFromCookie(request);

  const where: string[] = [];
  const values: unknown[] = [];
  if (CHANNELS.includes(channel as (typeof CHANNELS)[number])) { where.push("channel = ?"); values.push(channel); }
  if (STATUSES.includes(status as (typeof STATUSES)[number])) { where.push("status = ?"); values.push(status); }
  if (isDate(from)) { where.push("created_at >= ?"); values.push(`${from} 00:00:00`); }
  if (isDate(to)) { where.push("created_at < DATE_ADD(?, INTERVAL 1 DAY)"); values.push(to); }
  if (operator) { where.push("operator LIKE ?"); values.push(`%${operator}%`); }
  if (q) {
    where.push("(recipient LIKE ? OR recipient_name LIKE ? OR body LIKE ? OR reference LIKE ?)");
    values.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  // Direct messages have no campus, so an active campus filter hides them.
  if (campus) { where.push("campus = ?"); values.push(campus); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  try {
    const [rows] = await db.query(`${HISTORY_SQL} SELECT * FROM history ${clause} ORDER BY created_at DESC, id DESC LIMIT ${LIMIT}`, values);
    const [counts] = await db.query(`${HISTORY_SQL} SELECT channel, status, COUNT(*) AS n FROM history ${clause} GROUP BY channel, status`, values);
    const tally: Record<string, number> = { Queued: 0, Sent: 0, Failed: 0, Skipped: 0, Blocked: 0 };
    const byChannel: Record<string, number> = { Parents: 0, Staff: 0, Direct: 0 };
    for (const row of counts as Row[]) {
      const n = Number(row.n);
      tally[String(row.status)] = (tally[String(row.status)] ?? 0) + n;
      byChannel[String(row.channel)] = (byChannel[String(row.channel)] ?? 0) + n;
    }
    const total = Object.values(tally).reduce((sum, n) => sum + n, 0);
    return json({
      provider: await configuredProvider(),
      canRetry: user.role === "admin",
      total,
      tally,
      byChannel,
      truncated: total > LIMIT,
      rows: (rows as Row[]).map((row) => ({
        key: `${row.channel}-${row.id}`,
        id: Number(row.id),
        channel: String(row.channel),
        reference: String(row.reference),
        recipientName: String(row.recipient_name || ""),
        recipient: String(row.recipient || ""),
        body: String(row.body || ""),
        status: String(row.status),
        reason: String(row.reason || ""),
        providerRef: String(row.provider_ref || ""),
        operator: String(row.operator || ""),
        delivery: String(row.delivery || ""),
        createdAt: timestamp(row.created_at),
        campus: String(row.campus || ""),
      })),
    });
  } catch (error) {
    console.error("Sent SMS history failed", error);
    return json({ error: "SMS history could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can retry SMS." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body || body.action !== "retry") return json({ error: "Unknown action." }, 400);
  const channel = body.channel;
  const id = Number(body.id);
  if (!["Parents", "Staff", "Direct"].includes(String(channel)) || !Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a failed message to retry." }, 400);
  const provider = await configuredProvider();
  if (!provider) return json({ error: "Configure an SMS provider in SMS Settings before retrying." }, 400);

  const table = channel === "Parents" ? "sms_parent_messages" : channel === "Staff" ? "sms_staff_messages" : "sms_direct_messages";
  const mobileColumn = channel === "Parents" ? "guardian_mobile" : channel === "Staff" ? "staff_mobile" : "recipient";
  const [rows] = await db.query(`SELECT id, ${mobileColumn} AS mobile, ${channel === "Direct" ? "body" : "rendered_body"} AS text FROM ${table} WHERE id = ? AND status = 'Failed'`, [id]);
  const row = (rows as Row[])[0];
  if (!row) return json({ error: "Only failed messages can be retried." }, 400);

  const result = await sendSms(String(row.mobile), String(row.text));
  if (result.ok) await db.query(`UPDATE ${table} SET status='Sent', error_text=NULL, provider_ref=? WHERE id=?`, [result.providerRef, id]);
  else await db.query(`UPDATE ${table} SET status='Failed', error_text=? WHERE id=?`, [result.error.slice(0, 255), id]);
  return json({ ok: result.ok, error: result.ok ? undefined : result.error });
}
