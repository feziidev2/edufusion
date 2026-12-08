/**
 * WhatsApp dispatch (PRD: Send Marks Via WhatsApp).
 *
 * The school runs one provider only: the WhatsApp Cloud API (Meta). This
 * module is the thin adapter the older call sites use — the real transport
 * lives in `@/lib/whatsapp-cloud-send`.
 *
 * Nothing is ever faked: when Meta refuses a message the real reason is
 * returned, so the caller keeps the row in a failed state instead of
 * reporting a fake "Sent".
 */
import { sendCloudWhatsApp } from "@/lib/whatsapp-cloud-send";
import { cloudConfig } from "@/lib/whatsapp-cloud";

export type DispatchResult =
  | { ok: true; providerRef: string | null; delivered: boolean }
  | { ok: false; error: string };

/** Reads the configured provider name, or "" when none is set up yet. */
export async function configuredProvider(): Promise<string> {
  const result = await cloudConfig();
  return result.ok ? result.config.provider : "";
}

/** Sends one message through the WhatsApp Cloud API. */
export async function sendWhatsApp(mobile: string, body: string): Promise<DispatchResult> {
  const outcome = await sendCloudWhatsApp(mobile, body);
  if (outcome.ok) return { ok: true, providerRef: outcome.providerRef, delivered: true };
  return { ok: false, error: outcome.error };
}
