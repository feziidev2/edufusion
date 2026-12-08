import { db } from "@/lib/db";
import type { RowDataPacket } from "mysql2/promise";

export const EMAIL_PURPOSES = [
  "Exam result notice",
  "Fee reminder",
  "Attendance concern",
  "Homework / diary update",
  "Staff notice",
  "General message",
] as const;

export type EmailChannel = {
  ready: boolean;
  note: string;
  sender: { name: string; email: string; replyTo: string } | null;
  relayUrl: string | null;
  relayToken: string | null;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const isEmail = (value: string) => value.length <= 190 && EMAIL_RE.test(value);

/** Email goes out through the active Email Settings version (sender identity) plus a delivery relay. */
export async function emailChannel(): Promise<EmailChannel> {
  const [rows] = await db.query<(RowDataPacket & { sender_name: string; sender_email: string; reply_to: string | null })[]>(
    "SELECT sender_name, sender_email, reply_to FROM email_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1",
  );
  const active = rows[0];
  const relayUrl = process.env.EMAIL_RELAY_URL?.trim() || null;
  const relayToken = process.env.EMAIL_RELAY_TOKEN?.trim() || null;
  const sender = active
    ? { name: active.sender_name || "", email: active.sender_email, replyTo: active.reply_to || active.sender_email }
    : null;

  if (!sender) {
    return { ready: false, note: "No active email settings. Save and activate a version in Settings → Email Settings.", sender, relayUrl, relayToken };
  }
  if (!relayUrl || !relayToken || !/^https:\/\//.test(relayUrl)) {
    return {
      ready: false,
      note: "Email settings are active, but the delivery relay is not connected (EMAIL_RELAY_URL over https and EMAIL_RELAY_TOKEN).",
      sender,
      relayUrl: null,
      relayToken: null,
    };
  }
  return { ready: true, note: "Connected. The relay confirms each message before it is marked Sent.", sender, relayUrl, relayToken };
}

export type RelayResult = { ok: true; ref: string } | { ok: false; error: string };

/** Hands one message to the relay. Sent is recorded only when the relay accepts it (2xx). */
export async function relayEmail(
  channel: EmailChannel,
  message: { messageNo: string; toEmail: string; toName: string; subject: string; text: string },
): Promise<RelayResult> {
  if (!channel.ready || !channel.relayUrl || !channel.relayToken || !channel.sender) {
    return { ok: false, error: channel.note };
  }
  try {
    const res = await fetch(channel.relayUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${channel.relayToken}`,
        // Same key on retry, so the relay does not deliver the message twice.
        "Idempotency-Key": `email-alert-${message.messageNo}`,
      },
      body: JSON.stringify({
        from: { email: channel.sender.email, name: channel.sender.name },
        replyTo: channel.sender.replyTo,
        to: { email: message.toEmail, name: message.toName },
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { ok: false, error: `Relay refused the message (HTTP ${res.status}).` };
    const data = (await res.json().catch(() => ({}))) as { id?: unknown };
    return { ok: true, ref: typeof data.id === "string" || typeof data.id === "number" ? String(data.id).slice(0, 120) : "accepted" };
  } catch {
    return { ok: false, error: "Relay could not be reached. The message was not sent." };
  }
}
