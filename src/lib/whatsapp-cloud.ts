import "server-only";

/**
 * The WhatsApp Cloud API configuration, read from the database.
 *
 * The transport itself lives in `@/lib/whatsapp-cloud-api` (pure, testable);
 * this module only loads the active settings version and decrypts the
 * credentials the server needs to talk to Meta.
 */
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/whatsapp-cloud-secret";
import {
  DEFAULT_GRAPH_VERSION,
  type CloudConfig,
} from "@/lib/whatsapp-cloud-api";

export type { CloudConfig };
export {
  DEFAULT_GRAPH_VERSION,
  cloudHealthCheck,
  cloudSendTemplate,
  cloudSendText,
  cloudTemplates,
  cloudWebhookUrl,
  graphUrl,
  isCloudProvider,
  normaliseMobile,
} from "@/lib/whatsapp-cloud-api";
export type { CloudHealth, CloudSendResult, CloudTemplate } from "@/lib/whatsapp-cloud-api";

export type CloudConfigResult =
  | { ok: true; config: CloudConfig }
  | { ok: false; reason: string };

/** Reads the active WhatsApp settings version and decrypts the secrets. */
export async function cloudConfig(): Promise<CloudConfigResult> {
  const [rows] = await db.query(
    `SELECT id, version_no, provider, business_number, phone_number_id, waba_id, graph_api_version,
            api_token_enc, webhook_token_enc, permitted_channels, templates_synced, template_count
       FROM wa_api_settings_versions
      WHERE is_active = 1
      ORDER BY id DESC LIMIT 1`,
  );
  const row = (rows as Record<string, unknown>[])[0];
  if (!row) return { ok: false, reason: "No WhatsApp settings version is active. Activate one in Settings → WhatsApp API Settings." };
  return cloudConfigFromRow(row);
}

/**
 * Finds the settings version that owns a webhook verify token.
 *
 * Meta calls the webhook to verify the subscription right after the callback
 * URL is entered — that can happen before a version is activated, so every
 * stored version is checked, not only the active one.
 */
export async function cloudConfigByVerifyToken(token: string): Promise<CloudConfigResult> {
  if (!token) return { ok: false, reason: "No verify token was sent." };
  const [rows] = await db.query(
    `SELECT version_no, provider, business_number, phone_number_id, waba_id, graph_api_version,
            api_token_enc, webhook_token_enc, permitted_channels, templates_synced, template_count
       FROM wa_api_settings_versions
      WHERE webhook_token_enc IS NOT NULL AND webhook_token_enc <> ''
      ORDER BY id DESC`,
  );
  for (const row of rows as Record<string, unknown>[]) {
    const config = cloudConfigFromRow(row);
    if (config.ok && config.config.webhookVerifyToken && config.config.webhookVerifyToken === token) {
      return config;
    }
  }
  return { ok: false, reason: "The verify token does not match any saved WhatsApp settings version." };
}

/** Builds the Cloud config from one stored version row (draft or active). */
export function cloudConfigFromRow(row: Record<string, unknown>): CloudConfigResult {
  const apiToken = decryptSecret(row.api_token_enc as string | null);
  if (!apiToken) {
    return { ok: false, reason: "This version has no readable access token. Re-enter it and save a new version." };
  }
  const phoneNumberId = String(row.phone_number_id ?? "").trim();
  if (!phoneNumberId) {
    return { ok: false, reason: "This version has no Phone Number ID. Add it and save a new version." };
  }
  return {
    ok: true,
    config: {
      versionNo: String(row.version_no ?? ""),
      provider: String(row.provider ?? "Meta Cloud API") || "Meta Cloud API",
      businessNumber: String(row.business_number ?? ""),
      phoneNumberId,
      wabaId: String(row.waba_id ?? ""),
      graphVersion: String(row.graph_api_version ?? DEFAULT_GRAPH_VERSION) || DEFAULT_GRAPH_VERSION,
      apiToken,
      webhookVerifyToken: decryptSecret(row.webhook_token_enc as string | null),
      permittedChannels: String(row.permitted_channels ?? "text,template")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
      templatesSynced: Number(row.templates_synced) === 1,
      templateCount: Number(row.template_count) || 0,
    },
  };
}
