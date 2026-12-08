import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { encryptSecret, maskSecret } from "@/lib/whatsapp-cloud-secret";
import {
  cloudConfig,
  cloudConfigFromRow,
  cloudHealthCheck,
  cloudTemplates,
  cloudWebhookUrl,
  DEFAULT_GRAPH_VERSION,
  isCloudProvider,
} from "@/lib/whatsapp-cloud";

/**
 * WhatsApp API Settings.
 *
 * The school runs the WhatsApp Cloud API (Meta) only. Every save writes a new
 * draft version; activating one (admin only) makes it the live configuration.
 *
 * The access token and the webhook verify token are stored encrypted, so the
 * server can really call Meta, while the screen keeps showing only the masked
 * form. The connection test is a real call to Meta — it never pretends.
 */

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const versions = await q("SELECT * FROM wa_api_settings_versions ORDER BY created_at DESC, id DESC");
    const active = await cloudConfig();
    return NextResponse.json({
      options: {
        providers: ["Meta Cloud API"],
        channels: ["text", "template"],
        graphVersions: [DEFAULT_GRAPH_VERSION, "v20.0", "v19.0"],
      },
      versions: (versions as Rows[number][]).map(mapVersion),
      userRole: user.role,
      active: active.ok
        ? {
            ready: true,
            provider: active.config.provider,
            versionNo: active.config.versionNo,
            displayNumber: active.config.businessNumber,
            phoneNumberId: active.config.phoneNumberId,
            wabaId: active.config.wabaId,
            graphVersion: active.config.graphVersion,
            permittedChannels: active.config.permittedChannels,
            templatesSynced: active.config.templatesSynced,
            templateCount: active.config.templateCount,
            webhookUrl: cloudWebhookUrl(new URL(request.url).origin),
          }
        : { ready: false, reason: active.reason, webhookUrl: cloudWebhookUrl(new URL(request.url).origin) },
    });
  } catch (err) {
    console.error("wa api settings GET failed", err);
    return NextResponse.json({ error: "The WhatsApp API settings could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "save") {
      const provider = text(body.provider, 60) || "Meta Cloud API";
      if (!isCloudProvider(provider)) return bad("This installation uses the WhatsApp Cloud API only.");
      const businessNumber = text(body.businessNumber, 40);
      const phoneNumberId = text(body.phoneNumberId, 40);
      const wabaId = text(body.wabaId, 40);
      const accountId = text(body.accountId, 80);
      const graphVersion = text(body.graphVersion, 12) || DEFAULT_GRAPH_VERSION;
      const apiToken = text(body.apiToken, 300);
      const webhookVerifyToken = text(body.webhookVerifyToken, 80);
      const templatesSynced = body.templatesSynced ? 1 : 0;
      const permittedChannels = text(body.permittedChannels, 80) || "text,template";
      if (!businessNumber) return bad("Business number is required.");
      if (!/^\+?[0-9- ]{6,20}$/.test(businessNumber)) return bad("Enter a valid business number (digits, optional leading +, spaces or dashes). Min 6 digits.");
      if (!/^\+?\d{6,20}$/.test(businessNumber.replace(/[ -]/g, ""))) return bad("Business number needs at least 6 digits.");
      if (!phoneNumberId) return bad("Phone Number ID is required for the WhatsApp Cloud API.");
      if (!/^\d{6,25}$/.test(phoneNumberId)) return bad("Phone Number ID is the numeric id from your Meta phone number (digits only).");
      if (!wabaId) return bad("WhatsApp Business Account (WABA) ID is required for the WhatsApp Cloud API.");
      if (!/^\d{6,25}$/.test(wabaId)) return bad("WABA ID is the numeric id of your WhatsApp Business Account (digits only).");
      if (!/^v\d{2,3}\.\d$/.test(graphVersion)) return bad("Graph API version looks like v21.0.");
      if (!apiToken) return bad("Permanent access token is required for the WhatsApp Cloud API.");
      if (!/^[A-Za-z0-9_\-|]{20,}$/.test(apiToken)) return bad("That access token does not look like a Meta token (at least 20 characters).");
      if (!/^[a-zA-Z0-9_, -]+$/.test(permittedChannels)) return bad("Permitted channels may only contain channel names separated by commas.");

      const versionNo = await nextVersionNo();
      const [result, savedVersionNo] = await insertVersion(versionNo, {
        provider, businessNumber, phoneNumberId, accountId, wabaId, graphVersion,
        apiToken, webhookVerifyToken, templatesSynced, permittedChannels, actor,
      });
      await audit(actor, "wa api version saved", savedVersionNo);
      return NextResponse.json({ message: `WhatsApp API settings version ${savedVersionNo} saved as DRAFT.`, id: Number((result as { insertId: number }).insertId), versionNo: savedVersionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no, api_token_enc FROM wa_api_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      if (!v.api_token_enc) return bad("This version has no access token. Save a new version with the token before activating.");
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        // The switch is atomic: the new version becomes the only active one
        // and the old one is deactivated in the same transaction, so two
        // administrators activating at the same moment never leave the
        // settings without an active version.
        await connection.query("UPDATE wa_api_settings_versions SET is_active = 0 WHERE is_active = 1 AND id <> ?", [versionId]);
        await connection.query("UPDATE wa_api_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        await audit(actor, "wa api version activated", String(v.version_no));
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "test-connection") {
      if (user.role !== "admin") return NextResponse.json({ error: "Connection tests need admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      const rows = versionId ? await q("SELECT * FROM wa_api_settings_versions WHERE id = ?", [versionId]) : [];
      const v = (rows as Rows[number][])[0];
      if (!v) return bad("Save a version first.");
      const config = await configFromRow(v);
      if (!config.ok) return bad(config.reason);
      const health = await cloudHealthCheck(config.config);
      const detail = health.ok
        ? `${health.detail}${health.displayPhoneNumber ? ` Number ${health.displayPhoneNumber}.` : ""}${health.qualityRating ? ` Quality rating ${health.qualityRating}.` : ""}`
        : health.detail;
      await q("UPDATE wa_api_settings_versions SET last_test_status = ?, last_test_detail = ?, last_test_at = NOW() WHERE id = ?", [health.ok ? "Sent" : "Failed", detail.slice(0, 255), Number(v.id)]);
      await audit(actor, "wa api connection tested", `version ${v.version_no}: ${detail}`);
      return NextResponse.json({ message: `Connection test: ${detail}`, status: health.ok ? "Sent" : "Failed", detail });
    }

    if (kind === "test-template") {
      if (user.role !== "admin") return NextResponse.json({ error: "Template tests need admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      const rows = versionId ? await q("SELECT * FROM wa_api_settings_versions WHERE id = ?", [versionId]) : [];
      const v = (rows as Rows[number][])[0];
      if (!v) return bad("Save a version first.");
      const config = await configFromRow(v);
      if (!config.ok) return bad(config.reason);
      const templates = await cloudTemplates(config.config);
      if (templates.ok) {
        await q("UPDATE wa_api_settings_versions SET templates_synced = 1, template_count = ?, last_test_status = 'Sent', last_test_detail = ?, last_test_at = NOW() WHERE id = ?", [templates.templates.length, templates.detail.slice(0, 255), Number(v.id)]);
        await audit(actor, "wa templates synced", `version ${v.version_no}: ${templates.detail}`);
        return NextResponse.json({ message: templates.detail, status: "Sent", detail: templates.detail, templates: templates.templates });
      }
      await q("UPDATE wa_api_settings_versions SET last_test_status = 'Failed', last_test_detail = ?, last_test_at = NOW() WHERE id = ?", [templates.detail.slice(0, 255), Number(v.id)]);
      await audit(actor, "wa template tested", `version ${v.version_no}: ${templates.detail}`);
      return NextResponse.json({ message: templates.detail, status: "Failed", detail: templates.detail });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("wa api settings POST failed", err);
    return NextResponse.json({ error: "The WhatsApp API settings action could not be completed." }, { status: 500 });
  }
}

/** Builds a cloud config from a stored version row (decrypting the token). */
function configFromRow(v: Rows[number]) {
  return cloudConfigFromRow(v);
}

/**
 * The next free version number.
 *
 * Two administrators can save at the same moment, so the number is claimed
 * inside the insert itself: a duplicate is retried with the next free number.
 */
async function nextVersionNo(): Promise<string> {
  const year = new Date().getFullYear();
  const [last] = (await q("SELECT version_no FROM wa_api_settings_versions WHERE version_no LIKE ? ORDER BY id DESC LIMIT 1", [`WA-${year}-%`])) as Rows[number][];
  const current = parseInt(String((last as Rows[number])?.version_no ?? "").split("-").pop() || "0", 10);
  return `WA-${year}-${String(current + 1).padStart(4, "0")}`;
}

/**
 * Inserts the version. When another save claimed the same number in the
 * meantime, the next free number is used — the administrator never sees a
 * failed save because two people pressed the button at the same time.
 */
async function insertVersion(versionNo: string, values: {
  provider: string; businessNumber: string; phoneNumberId: string; accountId: string; wabaId: string;
  graphVersion: string; apiToken: string; webhookVerifyToken: string; templatesSynced: number;
  permittedChannels: string; actor: string;
}) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = attempt === 0 ? versionNo : await nextVersionNo();
    try {
      const [result] = await db.execute(
        `INSERT INTO wa_api_settings_versions
           (version_no, provider, business_number, phone_number_id, account_id, waba_id, graph_api_version,
            api_token_masked, api_token_enc, webhook_verify_token, webhook_token_enc,
            templates_synced, permitted_channels, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          candidate,
          values.provider,
          values.businessNumber,
          values.phoneNumberId,
          values.accountId,
          values.wabaId,
          values.graphVersion,
          maskSecret(values.apiToken),
          encryptSecret(values.apiToken),
          maskSecret(values.webhookVerifyToken),
          encryptSecret(values.webhookVerifyToken),
          values.templatesSynced,
          values.permittedChannels,
          values.actor,
        ],
      );
      return [result, candidate] as const;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "ER_DUP_ENTRY") throw error;
    }
  }
  throw new Error("Could not claim a free version number.");
}

function mapVersion(v: Rows[number]) {
  return {
    id: Number(v.id),
    versionNo: String(v.version_no || ""),
    provider: String(v.provider || ""),
    businessNumber: String(v.business_number || ""),
    phoneNumberId: String(v.phone_number_id || ""),
    accountId: String(v.account_id || ""),
    wabaId: String(v.waba_id || ""),
    graphVersion: String(v.graph_api_version || DEFAULT_GRAPH_VERSION),
    apiTokenMasked: String(v.api_token_masked || ""),
    /* the verify token is a credential too — never leave the API unmasked */
    webhookVerifyTokenMasked: v.webhook_verify_token ? "****" + String(v.webhook_verify_token).slice(-4) : "",
    templatesSynced: Number(v.templates_synced) === 1,
    templateCount: Number(v.template_count) || 0,
    permittedChannels: String(v.permitted_channels || ""),
    lastTestStatus: String(v.last_test_status || ""),
    lastTestDetail: String(v.last_test_detail || ""),
    lastTestAt: v.last_test_at ? String(v.last_test_at).slice(0, 19) : "",
    isActive: Number(v.is_active) === 1,
    activatedBy: v.activated_by ? String(v.activated_by) : "",
    activatedAt: v.activated_at ? String(v.activated_at).slice(0, 19) : "",
    createdBy: String(v.created_by || ""),
    createdAt: String(v.created_at || ""),
  };
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
