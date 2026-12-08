import "server-only";
import { cloudConfig, isCloudProvider } from "@/lib/whatsapp-cloud";
import { sendCloudWhatsApp } from "@/lib/whatsapp-cloud-send";

/**
 * Send Marksheets Via WhatsApp (particular exam + final result).
 *
 * Contract shared by both scopes so the two screens behave identically:
 *  - Recipients always come from the school roster (never a bare phone
 *    number) and every ineligible guardian is kept in the batch as a
 *    Skipped row with its real reason (result withheld/absent/exempt or
 *    not entered, WhatsApp consent missing, guardian opted out).
 *  - Message nature: "Message" (text summary) or "Document" (per-child
 *    secure marksheet link). Family-wide archives are never sent — each
 *    verified guardian receives a link that resolves exactly one child.
 *  - Templates are validated before anything queues: {link} belongs to the
 *    Document nature only, unknown placeholders are rejected.
 *  - Secure links carry an expiry (1-90 days) and resolve only while the
 *    delivery is Sent; revoking disables them.
 *  - Dispatch is honest: without an active WhatsApp API settings version
 *    every message fails with the real reason — nothing is faked as Sent.
 */

type Rows = Record<string, unknown>[];

export type MarksheetScope = "Exam" | "Final";
export type MarksheetChannel = { provider: string; ready: boolean; relayUrl?: URL; publicOrigin?: string };

export type MarksheetRecipient = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  guardianName: string; guardianMobile: string; entryStatus: string;
  obtained: number | null; maxMarks: number; percentage: number | null; grade: string;
  eligible: boolean; reason: string;
};

export type MarksheetTemplateKind = "Message" | "Document";

export const marksheetDefaults: Record<MarksheetScope, Record<MarksheetTemplateKind, string>> = {
  Exam: {
    Message: "Dear {guardian_name}, {student_name} scored {obtained}/{max} ({percent}%) Grade {grade} in {subject} ({exam}, {date}). - {school}",
    Document: "Dear {guardian_name}, {student_name}'s marksheet for {exam} ({subject}, {date}) is ready: {link} - {school}",
  },
  Final: {
    Message: "Dear {guardian_name}, {student_name} scored {percent}% (Grade {grade}) in final result {scheme} ({term}). - {school}",
    Document: "Dear {guardian_name}, {student_name}'s final marksheet for {scheme} ({term}) is ready: {link} - {school}",
  },
};

export const marksheetTokens: Record<MarksheetScope, string[]> = {
  Exam: ["guardian_name", "student_name", "exam", "subject", "date", "obtained", "max", "percent", "grade", "link", "school"],
  Final: ["guardian_name", "student_name", "scheme", "class", "term", "percent", "grade", "link", "school"],
};

export const MARKSHEET_BODY_LIMIT = 600;

export function marksheetTemplateProblem(body: string, kind: MarksheetTemplateKind, scope: MarksheetScope) {
  if (!body.trim()) return "Enter the WhatsApp message.";
  if (body.length > MARKSHEET_BODY_LIMIT) return `Use no more than ${MARKSHEET_BODY_LIMIT} characters.`;
  const tokens = [...body.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  const allowed = marksheetTokens[scope];
  const unknown = tokens.find((token) => !allowed.includes(token));
  if (unknown) return `Unknown placeholder {${unknown}}.`;
  if (kind === "Document" && !tokens.includes("link")) return "Include {link} in the document message — each guardian needs their own secure marksheet link.";
  if (kind === "Message" && tokens.includes("link")) return "Remove {link} — links belong to the document nature.";
  return "";
}

export function renderMarksheet(body: string, fields: Record<string, string>) {
  return body.replace(/\{(\w+)\}/g, (_, key: string) => fields[key] ?? `{${key}}`);
}

/** The WhatsApp channel as configured in Settings → WhatsApp API Settings. */
export async function waChannel(select: (sql: string) => Promise<unknown[]>): Promise<MarksheetChannel> {
  try {
    const rows = await select(
      "SELECT provider FROM wa_api_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1",
    );
    const provider = String((rows as { provider: string }[])[0]?.provider ?? "").trim();
    const publicUrl = deploymentUrl(process.env.APP_PUBLIC_URL);
    // The WhatsApp Cloud API is the provider this installation runs: the
    // server talks to Meta directly, so no relay is needed for it.
    if (isCloudProvider(provider)) {
      const cloud = await cloudConfig();
      return { provider, ready: cloud.ok, publicOrigin: publicUrl?.origin };
    }
    const relayUrl = deploymentUrl(process.env.WHATSAPP_MARKSHEET_RELAY_URL);
    if (provider && relayUrl && publicUrl && process.env.WHATSAPP_MARKSHEET_RELAY_TOKEN?.trim()) {
      return { provider, ready: true, relayUrl, publicOrigin: publicUrl.origin };
    }
    return { provider, ready: false, publicOrigin: publicUrl?.origin };
  } catch {
    return { provider: "", ready: false };
  }
}

function deploymentUrl(value: string | undefined) {
  if (!value) return;
  try {
    const url = new URL(value);
    const local = process.env.NODE_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!url.username && !url.password && !url.hash && (url.protocol === "https:" || (local && url.protocol === "http:"))) return url;
  } catch {
    return;
  }
}

export function waProviderNote(channel: MarksheetChannel) {
  if (channel.ready) return "The WhatsApp Cloud API accepted the message for every recipient.";
  return channel.provider
    ? `${channel.provider} is active in WhatsApp settings, but its credentials are not ready. Re-enter the access token and Phone Number ID, save and activate the version.`
    : "No WhatsApp provider configured (Settings → WhatsApp API Settings).";
}

/** Consent = guardian mobile present AND the number has not opted out. */
export async function optedOutMobiles(select: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  try {
    const rows = (await select("SELECT mobile FROM sms_opt_outs")) as Rows;
    return new Set(rows.map((row) => String(row.mobile ?? "").trim()).filter(Boolean));
  } catch {
    return new Set<string>();
  }
}

export async function nextMarksheetBatchNo(select: (sql: string, params?: unknown[]) => Promise<unknown[]>, scope: MarksheetScope) {
  const prefix = scope === "Exam" ? "WME-" : "WMF-";
  const rows = (await select("SELECT batch_no FROM wa_marksheet_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [`${prefix}${new Date().getFullYear()}-%`])) as Rows;
  const lastNo = String(rows[0]?.batch_no ?? "").match(/(\d+)$/)?.[1];
  return `${prefix}${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}

export async function refreshMarksheetCounts(select: (sql: string, params?: unknown[]) => Promise<unknown[]>, batchId: number) {
  await select(
    `UPDATE wa_marksheet_batches
        SET queued_count = (SELECT COUNT(*) FROM wa_marksheet_messages WHERE batch_id = ? AND status = 'Queued'),
            sent_count = (SELECT COUNT(*) FROM wa_marksheet_messages WHERE batch_id = ? AND status = 'Sent'),
            failed_count = (SELECT COUNT(*) FROM wa_marksheet_messages WHERE batch_id = ? AND status = 'Failed'),
            skipped_count = (SELECT COUNT(*) FROM wa_marksheet_messages WHERE batch_id = ? AND status = 'Skipped'),
            revoked_count = (SELECT COUNT(*) FROM wa_marksheet_messages WHERE batch_id = ? AND status = 'Revoked')
      WHERE id = ?`,
    [batchId, batchId, batchId, batchId, batchId, batchId],
  );
  const rows = (await select("SELECT queued_count, sent_count, failed_count, skipped_count, revoked_count FROM wa_marksheet_batches WHERE id = ?", [batchId])) as Rows;
  const c = (rows[0] ?? {}) as Record<string, unknown>;
  return {
    queued: Number(c.queued_count) || 0,
    sent: Number(c.sent_count) || 0,
    failed: Number(c.failed_count) || 0,
    skipped: Number(c.skipped_count) || 0,
    revoked: Number(c.revoked_count) || 0,
  };
}

/**
 * Dispatch a batch honestly. Queued rows are re-checked against the live
 * result (a changed marks or guardian mobile turns the row into a Skipped
 * row); the channel note becomes the row's real failure reason.
 */
export async function dispatchMarksheetBatch(
  select: (sql: string, params?: unknown[]) => Promise<unknown[]>, batchId: number, scope: MarksheetScope, _scopeId: number, _actor: string,
  recipients: () => Promise<Map<number, MarksheetRecipient>>, retry: boolean,
  logEvent: (event: string, note: string) => Promise<unknown>,
) {
  const channel = await waChannel(select);
  const live = await recipients();
  const statuses = retry ? ["Queued", "Failed"] : ["Queued"];
  const rows = (await select(
    `SELECT id, student_id, guardian_mobile, body, batch_no, entry_status, obtained, percentage, grade, result_token,
            result_token IS NOT NULL AND link_expires_at <= NOW() AS link_expired
       FROM wa_marksheet_messages WHERE batch_id = ? AND status IN (?) ORDER BY id`,
    [batchId, statuses],
  )) as Rows;
  for (const row of rows) {
    const recipient = live.get(Number(row.student_id));
    const obtained = row.obtained == null ? null : Number(row.obtained);
    const percentage = row.percentage == null ? null : Number(row.percentage);
    const stale = !recipient || !recipient.eligible
      || recipient.guardianMobile !== String(row.guardian_mobile)
      || recipient.entryStatus !== String(row.entry_status || "")
      || (recipient.obtained ?? null) !== obtained
      || (recipient.percentage ?? null) !== percentage
      || recipient.grade !== String(row.grade || "");
    if (stale || Number(row.link_expired)) {
      await select("UPDATE wa_marksheet_messages SET status = 'Skipped', skip_reason = ?, error = NULL WHERE id = ?",
        [stale ? "Result or guardian contact changed. Verify the document and create a new batch." : "The secure link expired. Create a new batch.", Number(row.id)]);
      continue;
    }
    const originalBody = String(row.body ?? "");
    const publicOrigin = channel.publicOrigin;
    const body = publicOrigin && row.result_token ? originalBody.replace(
      /https?:\/\/[^/\s]+(\/api\/exam-management\/send-marksheets-via-wa\/(?:for-particular-exam|for-final-result)\?token=([a-f0-9]{32}))/gi,
      (url, path: string, token: string) => token === row.result_token ? publicOrigin + path : url,
    ) : originalBody;
    const result = await relayMarksheet(channel, row, body, scope);
    if (!result.ok) {
      await select("UPDATE wa_marksheet_messages SET status = 'Failed', error = ?, provider_ref = NULL WHERE id = ?", [result.error, Number(row.id)]);
    } else {
      await select("UPDATE wa_marksheet_messages SET status = 'Sent', sent_at = NOW(), error = NULL, body = ?, provider_ref = ?, delivery_status = 'sent', delivery_at = NOW() WHERE id = ?", [body, result.providerRef, Number(row.id)]);
    }
  }
  await select("UPDATE wa_marksheet_batches SET provider = ? WHERE id = ?", [channel.provider, batchId]);
  await logEvent(retry ? "Marksheet WA retried" : "Marksheet WA dispatched", `Batch ${batchId} · ${rows.length} processed`);
  return { counts: await refreshMarksheetCounts(select, batchId), channel };
}

async function relayMarksheet(channel: MarksheetChannel, row: Rows[number], body: string, scope: MarksheetScope) {
  return relayWhatsAppMessageResult(channel, String(row.guardian_mobile), body, `${scope.toLowerCase()}-marksheet-${row.batch_no}-${row.id}`);
}

/** Hands one message to the configured relay. Returns "" when the relay confirms acceptance, otherwise the reason. */
export async function relayWhatsAppMessage(channel: MarksheetChannel, to: string, body: string, idempotencyKey: string) {
  const result = await relayWhatsAppMessageResult(channel, to, body, idempotencyKey);
  return result.error;
}

/**
 * Sends one message and reports the provider reference, so the row can carry
 * the Meta message id and a delivery receipt can be matched back to it.
 */
export async function relayWhatsAppMessageResult(
  channel: MarksheetChannel,
  to: string,
  body: string,
  idempotencyKey: string,
  templateName?: string,
): Promise<{ ok: boolean; providerRef: string; error: string }> {
  // The Cloud API path talks to Meta directly — no relay involved.
  if (isCloudProvider(channel.provider)) {
    const outcome = await sendCloudWhatsApp(to, body, templateName ? { templateName } : {});
    if (outcome.ok) return { ok: true, providerRef: outcome.providerRef, error: "" };
    return { ok: false, providerRef: "", error: outcome.error };
  }
  if (!channel.relayUrl) return { ok: false, providerRef: "", error: waProviderNote(channel) };
  try {
    const response = await fetch(channel.relayUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.WHATSAPP_MARKSHEET_RELAY_TOKEN?.trim()}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ provider: channel.provider, to, body }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok && (await response.json())?.accepted === true) return { ok: true, providerRef: idempotencyKey, error: "" };
    return { ok: false, providerRef: "", error: `WhatsApp relay did not confirm acceptance (HTTP ${response.status}).` };
  } catch {
    return { ok: false, providerRef: "", error: "WhatsApp relay could not confirm acceptance. Check the connection and retry." };
  }
}

export function mapMarksheetBatch(b: Record<string, unknown>) {
  return {
    id: Number(b.id),
    batchNo: String(b.batch_no || ""),
    scopeType: String(b.scope_type || ""),
    scopeId: Number(b.scope_id),
    scopeNo: String(b.scope_no || ""),
    scopeName: String(b.scope_name || ""),
    className: String(b.class_name || ""),
    detailLabel: String(b.detail_label || ""),
    assessmentDate: fmtDate(b.assessment_date),
    messageKind: String(b.message_kind || ""),
    templateBody: String(b.template_body || ""),
    recipientCount: Number(b.recipient_count) || 0,
    skippedCount: Number(b.skipped_count) || 0,
    queuedCount: Number(b.queued_count) || 0,
    sentCount: Number(b.sent_count) || 0,
    failedCount: Number(b.failed_count) || 0,
    revokedCount: Number(b.revoked_count) || 0,
    provider: String(b.provider || ""),
    createdBy: String(b.created_by || ""),
    createdAt: fmtDateTime(b.created_at),
  };
}

export function mapMarksheetMessage(m: Record<string, unknown>) {
  return {
    id: Number(m.id),
    fullName: String(m.full_name || ""),
    admissionNo: String(m.admission_no || ""),
    guardianName: String(m.guardian_name || ""),
    guardianMobile: String(m.guardian_mobile || ""),
    entryStatus: String(m.entry_status || ""),
    obtained: m.obtained == null ? null : Number(m.obtained),
    maxMarks: m.max_marks == null ? null : Number(m.max_marks),
    percentage: m.percentage == null ? null : Number(m.percentage),
    grade: String(m.grade || ""),
    body: String(m.body || ""),
    resultToken: String(m.result_token || ""),
    linkExpiresAt: m.link_expires_at ? fmtDateTime(m.link_expires_at) : "",
    status: String(m.status || ""),
    skipReason: String(m.skip_reason || ""),
    error: String(m.error || ""),
    sentAt: m.sent_at ? fmtDateTime(m.sent_at) : "",
    revokedAt: m.revoked_at ? fmtDateTime(m.revoked_at) : "",
  };
}

export function fmtDate(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
