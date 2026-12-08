/**
 * The WhatsApp Cloud API (Meta Graph API) calls.
 *
 * This module holds no database access on purpose: it is the pure transport
 * layer, so it can be unit-tested with a mocked fetch and reused by any
 * dispatcher. The database-backed configuration lives in
 * `@/lib/whatsapp-cloud`.
 *
 * Nothing is ever faked: when Meta refuses a request the real error is
 * returned, and a message is only accepted when Meta returned a message id.
 */

export const GRAPH_HOST = "https://graph.facebook.com";
export const DEFAULT_GRAPH_VERSION = "v21.0";

export type CloudConfig = {
  versionNo: string;
  provider: string;
  businessNumber: string;
  phoneNumberId: string;
  wabaId: string;
  graphVersion: string;
  apiToken: string;
  webhookVerifyToken: string;
  permittedChannels: string[];
  templatesSynced: boolean;
  templateCount: number;
};

export type CloudHealth = {
  ok: boolean;
  detail: string;
  displayPhoneNumber?: string;
  qualityRating?: string;
  status?: string;
  code?: string;
};

/** True when the school runs the WhatsApp Cloud API (the only supported provider). */
export function isCloudProvider(provider: string) {
  return /meta|cloud/i.test(provider);
}

/** WhatsApp needs the number in international digits, without + or spaces. */
export function normaliseMobile(value: string): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return "";
  if (digits.startsWith("00")) return digits.slice(2);
  return digits;
}

/** The public webhook URL Meta should call. */
export function cloudWebhookUrl(origin: string) {
  return `${origin.replace(/\/+$/, "")}/api/whatsapp/webhook`;
}

export function graphUrl(config: CloudConfig, path: string) {
  return `${GRAPH_HOST}/${config.graphVersion}/${path}`;
}

async function graphFetch(config: CloudConfig, path: string, init: RequestInit) {
  const response = await fetch(graphUrl(config, path), {
    ...init,
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  const raw = await response.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const error = (body?.error as { message?: string; code?: number } | undefined) ?? undefined;
    const detail = error?.message ?? `HTTP ${response.status}`;
    return { ok: false as const, status: response.status, detail, body };
  }
  return { ok: true as const, status: response.status, body: body ?? {}, raw };
}

/** Checks the access token and the phone number with Meta. */
export async function cloudHealthCheck(config: CloudConfig): Promise<CloudHealth> {
  const result = await graphFetch(config, config.phoneNumberId, { method: "GET" });
  if (!result.ok) {
    const code = (result.body?.error as { code?: number } | undefined)?.code;
    return { ok: false, detail: result.detail, code: code ? String(code) : String(result.status) };
  }
  const body = result.body as Record<string, unknown>;
  return {
    ok: true,
    detail: "Meta accepted the credentials and the phone number.",
    displayPhoneNumber: String(body.display_phone_number ?? ""),
    qualityRating: String(body.quality_rating ?? ""),
    status: String(body.status ?? ""),
    code: String(body.code ?? ""),
  };
}

export type CloudSendResult = { ok: true; providerRef: string } | { ok: false; error: string };

/** Sends one text message through the Cloud API. */
export async function cloudSendText(config: CloudConfig, to: string, body: string): Promise<CloudSendResult> {
  const mobile = normaliseMobile(to);
  if (!mobile) return { ok: false, error: "The recipient number is not a valid WhatsApp number." };
  if (!config.permittedChannels.includes("text")) {
    return { ok: false, error: "Text messages are not permitted on the active WhatsApp settings version." };
  }
  const result = await graphFetch(config, `${config.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: mobile,
      type: "text",
      text: { preview_url: false, body: body.slice(0, 4096) },
    }),
  });
  if (!result.ok) return { ok: false, error: result.detail };
  const messages = (result.body as { messages?: { id?: string }[] }).messages ?? [];
  const providerRef = String(messages[0]?.id ?? "");
  if (!providerRef) return { ok: false, error: "Meta accepted the message but returned no message id." };
  return { ok: true, providerRef };
}

/** Sends a message using an approved template (the only channel outside the 24h window). */
export async function cloudSendTemplate(config: CloudConfig, to: string, templateName: string, languageCode: string, body: string): Promise<CloudSendResult> {
  const mobile = normaliseMobile(to);
  if (!mobile) return { ok: false, error: "The recipient number is not a valid WhatsApp number." };
  if (!config.permittedChannels.includes("template")) {
    return { ok: false, error: "Template messages are not permitted on the active WhatsApp settings version." };
  }
  const result = await graphFetch(config, `${config.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: mobile,
      type: "template",
      template: {
        name: templateName,
        language: { code: languageCode || "en" },
        components: [{ type: "body", parameters: [{ type: "text", text: body.slice(0, 1024) }] }],
      },
    }),
  });
  if (!result.ok) return { ok: false, error: result.detail };
  const messages = (result.body as { messages?: { id?: string }[] }).messages ?? [];
  const providerRef = String(messages[0]?.id ?? "");
  if (!providerRef) return { ok: false, error: "Meta accepted the template but returned no message id." };
  return { ok: true, providerRef };
}

export type CloudTemplate = { name: string; status: string; category: string; language: string };

/** Lists the approved templates of the WhatsApp Business Account. */
export async function cloudTemplates(config: CloudConfig): Promise<{ ok: boolean; detail: string; templates: CloudTemplate[] }> {
  if (!config.wabaId) return { ok: false, detail: "The active version has no WhatsApp Business Account (WABA) ID.", templates: [] };
  const result = await graphFetch(config, `${config.wabaId}/message_templates?limit=100`, { method: "GET" });
  if (!result.ok) return { ok: false, detail: result.detail, templates: [] };
  const data = (result.body as { data?: { name?: string; status?: string; category?: string; language?: string }[] }).data ?? [];
  return {
    ok: true,
    detail: `Meta returned ${data.length} template(s).`,
    templates: data.map((item) => ({
      name: String(item.name ?? ""),
      status: String(item.status ?? ""),
      category: String(item.category ?? ""),
      language: String(item.language ?? ""),
    })),
  };
}
