import { cloudConfig, cloudSendText, cloudSendTemplate, normaliseMobile, type CloudConfig } from "@/lib/whatsapp-cloud";

export type SendOutcome =
  | { ok: true; providerRef: string; mode: "text" | "template"; delivery: "sent" }
  | { ok: false; error: string; delivery: "failed" };

export type SendOptions = {
  /** An approved template name, used when the free-form window is closed. */
  templateName?: string;
  templateLanguage?: string;
  /** Body of the template when the text cannot be sent inside the window. */
  templateBody?: string;
};

/**
 * One WhatsApp send path for the whole app.
 *
 * The school runs the WhatsApp Cloud API (Meta) only, so every module —
 * message to parents, message to staff, marksheets, admit cards, test marks,
 * combined results and the RoboBuddy bot — goes through this one dispatcher.
 *
 * Rules:
 *  - Nothing is faked. A message is "Sent" only when Meta accepted it and
 *    returned a message id; otherwise the real error is stored on the row.
 *  - The Cloud API only allows a free-form text message inside the 24-hour
 *    customer service window. Outside that window the message has to go out
 *    as an approved template, so the dispatcher says exactly that instead of
 *    failing silently.
 *  - The provider reference (Meta message id) is stored, so a delivery
 *    receipt can be matched back to the row later.
 */

/** Sends one message through the WhatsApp Cloud API. */
export async function sendCloudWhatsApp(to: string, body: string, options: SendOptions = {}): Promise<SendOutcome> {
  const configResult = await cloudConfig();
  if (!configResult.ok) return { ok: false, error: configResult.reason, delivery: "failed" };
  const config = configResult.config;
  const mobile = normaliseMobile(to);
  if (!mobile) return { ok: false, error: "The recipient number is not a valid WhatsApp number.", delivery: "failed" };

  const templateName = options.templateName?.trim();
  if (templateName) {
    const result = await cloudSendTemplate(config, mobile, templateName, options.templateLanguage || "en", options.templateBody ?? body);
    if (result.ok) return { ok: true, providerRef: result.providerRef, mode: "template", delivery: "sent" };
    return { ok: false, error: result.error, delivery: "failed" };
  }

  const result = await cloudSendText(config, mobile, body);
  if (result.ok) return { ok: true, providerRef: result.providerRef, mode: "text", delivery: "sent" };
  // The classic error when the 24-hour window is closed. The answer is an
  // approved template, so the caller is told exactly that.
  if (/outside.*window|within 24 hours|not a valid template/i.test(result.error)) {
    return {
      ok: false,
      error: `${result.error} — send this as an approved template (add a template name to the batch).`,
      delivery: "failed",
    };
  }
  return { ok: false, error: result.error, delivery: "failed" };
}

export type { CloudConfig };
