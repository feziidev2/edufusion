import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * SMS to a specific number. Every attempt is written to sms_direct_messages,
 * including blocked ones, so the audit trail is complete. Guards before dispatch:
 * a confirmed purpose and contact permission, no opt-out, no identical message to
 * the same number in the last 24 hours, and a cap of 50 attempts per hour.
 * Without a configured gateway messages stay Queued; nothing is marked Sent
 * unless the transport accepts it.
 */

type Row = Record<string, unknown>;

const HOURLY_CAP = 50;
const DUPLICATE_WINDOW_HOURS = 24;
const clean = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Digits only. Accepts "+92 332 1444556", "0332-1444556" with the country code chosen separately. */
function normaliseNumber(countryCode: string, number: string) {
  const cc = countryCode.replace(/\D/g, "");
  let local = number.replace(/\D/g, "");
  if (local.startsWith("00")) local = local.slice(2);
  if (local.startsWith(cc)) local = local.slice(cc.length);
  else local = local.replace(/^0+/, "");
  return { cc, local, full: `${cc}${local}` };
}

/** GSM-7 single segment is 160 chars (153 when concatenated); UCS-2 for non-ASCII is 70 (67). */
function segmentsFor(text: string) {
  const unicode = /[^\x00-\x7F]/.test(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  if (text.length === 0) return 0;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

async function limits(recipient?: string) {
  const [hourRows] = await db.query("SELECT COUNT(*) AS n FROM sms_direct_messages WHERE created_at >= NOW() - INTERVAL 1 HOUR");
  const usedThisHour = Number((hourRows as Row[])[0]?.n ?? 0);
  const [todayRows] = await db.query("SELECT COUNT(*) AS n, SUM(status='Sent') AS sent, SUM(status='Blocked') AS blocked, SUM(status='Failed') AS failed, SUM(status='Queued') AS queued FROM sms_direct_messages WHERE DATE(created_at) = CURDATE()");
  const today = (todayRows as Row[])[0] ?? {};
  let duplicate = false;
  if (recipient) {
    const [dupRows] = await db.query("SELECT COUNT(*) AS n FROM sms_direct_messages WHERE recipient = ? AND status IN ('Sent','Queued') AND created_at >= NOW() - INTERVAL ? HOUR", [recipient, DUPLICATE_WINDOW_HOURS]);
    duplicate = Number((dupRows as Row[])[0]?.n ?? 0) > 0;
  }
  return {
    hourlyCap: HOURLY_CAP,
    remainingThisHour: Math.max(HOURLY_CAP - usedThisHour, 0),
    today: { total: Number(today.n ?? 0), sent: Number(today.sent ?? 0), blocked: Number(today.blocked ?? 0), failed: Number(today.failed ?? 0), queued: Number(today.queued ?? 0) },
    duplicate,
  };
}

async function history() {
  const [rows] = await db.query("SELECT * FROM sms_direct_messages ORDER BY id DESC LIMIT 25");
  return (rows as Row[]).map((row) => ({
    id: Number(row.id),
    recipient: String(row.recipient),
    countryCode: String(row.country_code),
    purpose: String(row.purpose),
    body: String(row.body),
    segments: Number(row.segments),
    delivery: String(row.delivery),
    scheduledFor: row.scheduled_for instanceof Date ? row.scheduled_for.toISOString() : row.scheduled_for ? String(row.scheduled_for) : null,
    status: String(row.status),
    reason: String(row.block_reason || row.error_text || ""),
    createdBy: String(row.created_by || ""),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  }));
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json({
      provider: await configuredProvider(),
      canSend: user.role === "admin",
      limits: await limits(),
      history: await history(),
    });
  } catch (error) {
    console.error("SMS to specific number overview failed", error);
    return json({ error: "SMS data could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send direct SMS." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = Number(body.messageId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid message." }, 400);
    const provider = await configuredProvider();
    if (!provider) return json({ error: "Configure an SMS provider in SMS Settings before retrying." }, 400);
    const [rows] = await db.query("SELECT id, recipient, body FROM sms_direct_messages WHERE id = ? AND status IN ('Failed','Queued')", [id]);
    const row = (rows as Row[])[0];
    if (!row) return json({ error: "This message cannot be retried." }, 400);
    const result = await sendSms(String(row.recipient), String(row.body));
    if (result.ok) await db.query("UPDATE sms_direct_messages SET status='Sent', error_text=NULL, provider_ref=? WHERE id=?", [result.providerRef, id]);
    else await db.query("UPDATE sms_direct_messages SET status='Failed', error_text=? WHERE id=?", [result.error.slice(0, 255), id]);
    return json({ ok: result.ok, error: result.ok ? undefined : result.error });
  }

  if (body.action !== "send") return json({ error: "Unknown action." }, 400);

  const countryCode = clean(body.countryCode, 6).replace(/\D/g, "");
  const number = clean(body.number, 30);
  const purpose = clean(body.purpose, 160);
  const text = clean(body.body, 480);
  const permission = body.permissionConfirmed === true;
  const delivery = body.delivery === "Scheduled" ? "Scheduled" : "Now";
  const scheduledFor = delivery === "Scheduled" ? clean(body.scheduledFor, 30) : "";

  // Validation errors are not audited: they are input mistakes, not send attempts.
  if (!countryCode) return json({ error: "Choose a country code." }, 400);
  const { cc, local, full } = normaliseNumber(countryCode, number);
  if (local.length < 6 || full.length < 8 || full.length > 15) return json({ error: "Enter a valid mobile number." }, 400);
  if (purpose.length < 5) return json({ error: "Describe the purpose of this message (at least 5 characters)." }, 400);
  if (!permission) return json({ error: "Confirm that this person has agreed to receive messages from the school." }, 400);
  if (text.length < 5) return json({ error: "Write a message of at least 5 characters." }, 400);
  if (delivery === "Scheduled" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledFor)) return json({ error: "Choose a valid schedule date and time." }, 400);
  if (delivery === "Scheduled" && Date.parse(scheduledFor) <= Date.now()) return json({ error: "The schedule must be in the future." }, 400);

  const segments = segmentsFor(text);
  const actor = user.name ?? user.email ?? "User";
  const provider = await configuredProvider();

  // Guards: record the attempt as Blocked with the reason.
  let blockReason = "";
  const [optRows] = await db.query("SELECT mobile FROM sms_opt_outs WHERE mobile IN (?, ?, ?)", [full, `0${local}`, `+${full}`]);
  if ((optRows as Row[]).length > 0) blockReason = "This number has opted out of SMS.";
  const current = await limits(full);
  if (!blockReason && current.duplicate) blockReason = `A message to this number was already sent or queued in the last ${DUPLICATE_WINDOW_HOURS} hours.`;
  if (!blockReason && current.remainingThisHour <= 0) blockReason = `Hourly limit of ${HOURLY_CAP} messages reached. Try again later.`;

  const [result] = await db.query(
    `INSERT INTO sms_direct_messages SET country_code=?, recipient=?, purpose=?, permission_confirmed=1, body=?, segments=?, delivery=?, scheduled_for=?, status=?, block_reason=?, error_text=?, created_by=?`,
    [cc, full, purpose, text, segments, delivery, scheduledFor ? `${scheduledFor.replace("T", " ")}:00` : null,
      blockReason ? "Blocked" : "Queued", blockReason || null,
      !blockReason && delivery === "Now" && !provider ? "No SMS provider configured (Settings → SMS Settings)." : null, actor],
  );
  const id = (result as { insertId: number }).insertId;
  if (blockReason) return json({ error: blockReason, blocked: true }, 400);

  let outcome: "Queued" | "Sent" | "Failed" = "Queued";
  if (delivery === "Now" && provider) {
    const sent = await sendSms(full, text);
    if (sent.ok) {
      outcome = "Sent";
      await db.query("UPDATE sms_direct_messages SET status='Sent', provider_ref=? WHERE id=?", [sent.providerRef, id]);
    } else {
      outcome = "Failed";
      await db.query("UPDATE sms_direct_messages SET status='Failed', error_text=? WHERE id=?", [sent.error.slice(0, 255), id]);
    }
  }
  return json({ ok: true, id, status: delivery === "Scheduled" ? "Queued" : outcome, segments, recipient: full });
}
