import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { EMAIL_PURPOSES, emailChannel, isEmail, relayEmail, type EmailChannel } from "@/lib/email-alerts";

type Row = RowDataPacket & {
  id: number;
  message_no: string;
  purpose: string;
  to_email: string;
  to_name: string;
  subject: string;
  body: string;
  related_record: string;
  secure_link: string | null;
  send_mode: "Now" | "Scheduled";
  scheduled_for: Date | string | null;
  status: "Queued" | "Scheduled" | "Sent" | "Failed";
  status_note: string;
  provider_ref: string | null;
  sent_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
};

type Draft = {
  toEmail: string;
  toName: string;
  purpose: string;
  subject: string;
  body: string;
  relatedRecord: string;
  secureLink: string;
  scheduledFor: string;
};

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
// Subjects go into mail headers, so line breaks and control characters are removed.
const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
const pad = (n: number) => String(n).padStart(2, "0");
// mysql2 reads DATETIME in local time, so format in local time too (no UTC shift).
const toDb = (d: Date | string | null) =>
  !d ? null : typeof d === "string" ? d : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function readDraft(body: Record<string, unknown>): { draft: Draft } | { error: string } {
  const draft: Draft = {
    toEmail: text(body.toEmail, 190).toLowerCase(),
    toName: oneLine(text(body.toName, 120)),
    purpose: text(body.purpose, 60),
    subject: oneLine(text(body.subject, 200)),
    body: text(body.body, 5000),
    relatedRecord: oneLine(text(body.relatedRecord, 80)),
    secureLink: text(body.secureLink, 500),
    scheduledFor: text(body.scheduledFor, 16),
  };
  if (!isEmail(draft.toEmail)) return { error: "Enter a valid recipient email address." };
  if (!(EMAIL_PURPOSES as readonly string[]).includes(draft.purpose)) return { error: "Choose a purpose from the list." };
  if (!draft.subject) return { error: "Enter a subject." };
  if (!draft.body) return { error: "Write the message body." };
  if (draft.secureLink) {
    try {
      if (new URL(draft.secureLink).protocol !== "https:") throw new Error("not https");
    } catch {
      return { error: "The secure link must be a full https:// address." };
    }
  }
  return { draft };
}

/** Schedule input is local school time, "YYYY-MM-DDTHH:MM". It must be a valid future moment. */
function scheduleAt(value: string): { at: Date } | { error: string } {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return { error: "Choose a valid date and time for the schedule." };
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return { error: "Choose a valid date and time for the schedule." };
  if (at.getTime() <= Date.now()) return { error: "The schedule must be in the future." };
  return { at };
}

async function overview(canSend: boolean) {
  const channel = await emailChannel();
  const [rows] = await db.query<(Row)[]>("SELECT * FROM email_alert_messages ORDER BY created_at DESC, id DESC LIMIT 50");
  const [stats] = await db.query<(RowDataPacket & { status: string; n: number })[]>(
    "SELECT status, COUNT(*) AS n FROM email_alert_messages GROUP BY status",
  );
  const count = (s: string) => Number(stats.find((r) => r.status === s)?.n ?? 0);
  return {
    canSend,
    channel: { ready: channel.ready, note: channel.note, sender: channel.sender ? { name: channel.sender.name, email: channel.sender.email } : null },
    purposes: EMAIL_PURPOSES,
    stats: { total: stats.reduce((sum, r) => sum + Number(r.n), 0), sent: count("Sent"), queued: count("Queued"), scheduled: count("Scheduled"), failed: count("Failed") },
    messages: rows.map((r) => ({
      id: r.id,
      messageNo: r.message_no,
      purpose: r.purpose,
      toEmail: r.to_email,
      toName: r.to_name,
      subject: r.subject,
      body: r.body,
      relatedRecord: r.related_record,
      secureLink: r.secure_link,
      sendMode: r.send_mode,
      scheduledFor: toDb(r.scheduled_for),
      status: r.status,
      statusNote: r.status_note,
      providerRef: r.provider_ref,
      sentAt: toDb(r.sent_at),
      createdBy: r.created_by,
      createdAt: toDb(r.created_at),
    })),
  };
}

/** Sends one stored message through the relay and records only the outcome the relay reports. */
async function dispatchRow(row: Row, channel: EmailChannel) {
  const fullText = row.secure_link ? `${row.body}\n\nSecure link: ${row.secure_link}` : row.body;
  const result = await relayEmail(channel, {
    messageNo: row.message_no,
    toEmail: row.to_email,
    toName: row.to_name,
    subject: row.subject,
    text: fullText,
  });
  if (result.ok) {
    await db.query("UPDATE email_alert_messages SET status = 'Sent', status_note = '', provider_ref = ?, sent_at = NOW() WHERE id = ?", [result.ref, row.id]);
  } else {
    await db.query("UPDATE email_alert_messages SET status = ?, status_note = ? WHERE id = ?", [
      channel.ready ? "Failed" : "Queued",
      result.error.slice(0, 255),
      row.id,
    ]);
  }
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  try {
    return json(await overview(user.role === "admin"));
  } catch {
    return json({ error: "Email alerts could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "admin") return json({ error: "Only admins can send email." }, 403);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return json({ error: "Send a valid request." }, 400);

  try {
    if (body.action === "check") {
      const parsed = readDraft(body);
      if ("error" in parsed) return json({ error: parsed.error }, 400);
      return json({ ok: true });
    }

    if (body.action === "send") {
      const parsed = readDraft(body);
      if ("error" in parsed) return json({ error: parsed.error }, 400);
      const { draft } = parsed;
      const schedule = body.mode === "schedule";
      let scheduledFor: string | null = null;
      if (schedule) {
        const when = scheduleAt(draft.scheduledFor);
        if ("error" in when) return json({ error: when.error }, 400);
        scheduledFor = `${draft.scheduledFor.replace("T", " ")}:00`;
      }

      const messageNo = `EMA-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const sendMode = schedule ? "Scheduled" : "Now";
      const createdBy = (user.name || user.email || "admin").slice(0, 120);
      // Insert first as Queued, so the record exists even if the relay call fails midway.
      const [insert] = await db.query<ResultSetHeader>(
        `INSERT INTO email_alert_messages
          (message_no, purpose, to_email, to_name, subject, body, related_record, secure_link, send_mode, scheduled_for, status, status_note, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Queued', '', ?)`,
        [
          messageNo,
          draft.purpose,
          draft.toEmail,
          draft.toName,
          draft.subject,
          draft.body,
          draft.relatedRecord,
          draft.secureLink || null,
          sendMode,
          scheduledFor,
          createdBy,
        ],
      );
      const id = insert.insertId;

      if (schedule) {
        await db.query("UPDATE email_alert_messages SET status = 'Scheduled', status_note = ? WHERE id = ?", [
          "Scheduled. Automatic sending is not running yet; use Send now to deliver it.",
          id,
        ]);
      } else {
        const [rows] = await db.query<(Row)[]>("SELECT * FROM email_alert_messages WHERE id = ?", [id]);
        await dispatchRow(rows[0], await emailChannel());
      }
      return json({ ok: true, overview: await overview(true) });
    }

    if (body.action === "dispatch") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) return json({ error: "Choose a valid message." }, 400);
      const [rows] = await db.query<(Row)[]>("SELECT * FROM email_alert_messages WHERE id = ? AND status IN ('Queued', 'Failed', 'Scheduled')", [id]);
      if (!rows[0]) return json({ error: "This message is already sent or cannot be sent again." }, 404);
      await dispatchRow(rows[0], await emailChannel());
      return json({ ok: true, overview: await overview(true) });
    }

    return json({ error: "Choose a valid action." }, 400);
  } catch {
    return json({ error: "Email alerts could not complete this request." }, 500);
  }
}
