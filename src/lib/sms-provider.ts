/**
 * SMS dispatch (PRD module 03 part 2 + module 36 SMS Settings).
 *
 * Deliberately provider-agnostic: the school has not configured an SMS gateway
 * yet, so nothing is ever silently faked as "Sent". A message is only marked
 * Sent when a real transport accepted it; otherwise it stays Queued (no
 * provider) or turns Failed (provider errored), both of which the screen shows.
 *
 * When the SMS Settings module lands, implementing `sendSms` is the only change
 * needed — every status, retry and history path here already works.
 */
import { db } from "@/lib/db";

export type DispatchResult =
  | { ok: true; providerRef: string | null; delivered: boolean }
  | { ok: false; error: string };

/** Reads the configured provider name, or "" when none is set up yet. */
export async function configuredProvider(): Promise<string> {
  try {
    const rows = (await db.query(
      "SELECT setting_value FROM school_settings WHERE setting_key = 'sms_provider' LIMIT 1",
    ))[0] as { setting_value: string }[];
    return rows[0]?.setting_value?.trim() ?? "";
  } catch {
    // SMS settings are optional during initial setup. The caller will keep
    // messages in a transparent failed/not-configured state rather than
    // making result previews unavailable.
    return "";
  }
}

/** Sends one message. No gateway is wired up yet, so this never claims success. */
export async function sendSms(mobile: string, body: string): Promise<DispatchResult> {
  const provider = await configuredProvider();
  if (!provider) {
    return { ok: false, error: "No SMS provider configured (Settings → SMS Settings)." };
  }
  // Reserved for a real gateway integration (PRD module 36).
  return { ok: false, error: `SMS provider "${provider}" is configured but not connected yet.` };
}
