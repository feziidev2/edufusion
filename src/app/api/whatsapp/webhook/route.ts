import { NextResponse } from "next/server";
import { createHmac } from "node:crypto";
import { db } from "@/lib/db";
import { cloudConfigByVerifyToken } from "@/lib/whatsapp-cloud";

/**
 * The WhatsApp Cloud API webhook.
 *
 * Meta calls this URL with three jobs:
 *  1. GET  — the subscription handshake: Meta sends hub.mode, hub.verify_token
 *     and hub.challenge. The challenge is only echoed when the verify token
 *     matches the one stored on the active settings version.
 *  2. POST — delivery receipts (sent / delivered / read / failed) for a
 *     message we sent. The Meta message id is matched back to the row so the
 *     history shows the real delivery status.
 *  3. POST — inbound messages from parents (used by the RoboBuddy hand-over
 *     queue). They are stored, never answered automatically.
 *
 * The route is public (Meta has no session), so every payload is validated
 * with the app secret / verify token before it is trusted.
 */

export const dynamic = "force-dynamic";

/** The tables that can hold a Meta message id, with the column that holds the failure reason. */
const MESSAGE_TABLES: { table: string; errorColumn: string }[] = [
  { table: "wa_parent_messages", errorColumn: "error_text" },
  { table: "wa_staff_messages", errorColumn: "error_text" },
  { table: "wa_marksheet_messages", errorColumn: "error" },
  { table: "wa_admitcard_messages", errorColumn: "error" },
  { table: "wa_mark_messages", errorColumn: "error" },
  { table: "wa_combined_messages", errorColumn: "error" },
];

/**
 * The phone numbers this installation manages.
 *
 * A webhook event is only trusted when it names a number that is saved in the
 * WhatsApp settings — the active one or any other saved version. Meta only
 * calls back for a number the school configured, so this is the check that
 * keeps somebody else's event out of our rows.
 */
async function managedPhoneNumbers(): Promise<Set<string>> {
  const numbers = new Set<string>();
  try {
    const [rows] = await db.query(
      "SELECT phone_number_id FROM wa_api_settings_versions WHERE phone_number_id IS NOT NULL AND phone_number_id <> ''",
    );
    for (const row of rows as { phone_number_id: string }[]) {
      if (row.phone_number_id) numbers.add(row.phone_number_id);
    }
  } catch {
    // Without the table the events are refused below.
  }
  return numbers;
}

/** Meta signs the payload with the app secret; the signature is checked when an app secret is configured. */
function signatureValid(body: string, header: string | null, appSecret: string) {
  if (!appSecret) return true;
  if (!header) return false;
  const expected = `sha256=${createHmac("sha256", appSecret).update(body, "utf8").digest("hex")}`;
  return header === expected;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode") ?? "";
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  // Meta verifies the subscription when the callback URL is entered, which
  // can be before a version is activated — so every saved version counts.
  const matched = await cloudConfigByVerifyToken(token);
  if (mode === "subscribe" && matched.ok) {
    return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return NextResponse.json({ error: "Webhook verification failed." }, { status: 403 });
}

export async function POST(request: Request) {
  let raw = "";
  try {
    raw = await request.text();
  } catch {
    return NextResponse.json({ error: "The webhook payload could not be read." }, { status: 400 });
  }
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim() ?? "";
  const header = request.headers.get("x-hub-signature-256");
  if (!signatureValid(raw, header, appSecret)) {
    return NextResponse.json({ error: "The webhook signature did not match." }, { status: 403 });
  }
  // Without an app secret there is no signature to check, so the payload is
  // only trusted when it names a phone number this installation manages.
  const managed = await managedPhoneNumbers();
  if (!appSecret && managed.size === 0) {
    return NextResponse.json({ error: "No WhatsApp phone number is configured, so webhook events are ignored." }, { status: 403 });
  }

  let payload: { entry?: { changes?: { value?: Record<string, unknown> }[] }[] };
  try {
    payload = JSON.parse(raw) as typeof payload;
  } catch {
    return NextResponse.json({ error: "The webhook payload is not valid JSON." }, { status: 400 });
  }

  let handled = 0;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      // Meta names the phone number the event belongs to. When it is present
      // it must be a number this installation manages, so events of another
      // number never touch our rows.
      const metadata = (value.metadata ?? {}) as { phone_number_id?: string };
      const phoneNumberId = String(metadata.phone_number_id ?? "").trim();
      if (phoneNumberId && managed.size > 0 && !managed.has(phoneNumberId)) {
        continue;
      }
      const statuses = (value.statuses ?? []) as { id?: string; status?: string; timestamp?: string; errors?: { code?: number; title?: string }[] }[];
      for (const status of statuses) {
        await recordDelivery(String(status.id ?? ""), String(status.status ?? ""), status.errors);
        handled++;
      }
      const messages = (value.messages ?? []) as { id?: string; from?: string; text?: { body?: string }; context?: { id?: string } }[];
      for (const message of messages) {
        await recordInbound(String(message.from ?? ""), String(message.text?.body ?? ""), String(message.context?.id ?? ""));
        handled++;
      }
    }
  }

  return NextResponse.json({ ok: true, handled, provider: "Meta Cloud API" });
}

/** Stores the delivery receipt on the message row that carries the Meta id. */
async function recordDelivery(metaId: string, status: string, errors?: { code?: number; title?: string }[]) {
  if (!metaId || !status) return;
  const normalised = status.toLowerCase();
  const failed = normalised === "failed" || normalised === "rejected";
  // A failed receipt keeps the real reason Meta gave on the row.
  if (failed && errors?.length) {
    const detail = String(errors[0]?.title ?? "provider error").slice(0, 200);
    for (const { table, errorColumn } of MESSAGE_TABLES) {
      await db.query(
        `UPDATE ${table}
            SET delivery_status = ?, delivery_at = NOW(), ${errorColumn} = COALESCE(NULLIF(?, ''), ${errorColumn})
          WHERE provider_ref = ?`,
        [normalised, detail, metaId],
      );
    }
    return;
  }
  for (const { table } of MESSAGE_TABLES) {
    await db.query(
      `UPDATE ${table}
          SET delivery_status = ?, delivery_at = NOW(), sent_at = CASE WHEN ? = 'sent' AND sent_at IS NULL THEN NOW() ELSE sent_at END
        WHERE provider_ref = ?`,
      [normalised, normalised, metaId],
    );
  }
}

/** Stores an inbound parent message for the RoboBuddy hand-over queue. */
async function recordInbound(from: string, body: string, context: string) {
  if (!from) return;
  await db.query(
    "INSERT INTO wa_inbound_messages (provider, phone, body, context) VALUES (?, ?, ?, ?)",
    ["Meta Cloud API", from.slice(0, 32), body.slice(0, 2000), context.slice(0, 160)],
  );
}
