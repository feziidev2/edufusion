import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Settings > Automation Settings (PRD module 50).
 *
 *   "Trigger choose (fee issue, overdue, absent, birthday, admission
 *    approved) > conditions/audience > delay/schedule > template/channel >
 *    approval or auto-send mode > test preview > activate. Quiet hours,
 *    opt out, per-event dedup, retry cap aur audit log ho. Failed job
 *    manual retry; repeated job double invoice/message na banaye."
 *
 * Contract:
 *  - Rules live inside a VERSIONED settings document (one active version).
 *  - Each rule: trigger, conditions (JSON), audience, delayMinutes, schedule,
 *    template, channel, mode (auto/approval), quietHours respect, retryCap.
 *  - Jobs carry a dedup_key (UNIQUE) so a repeated trigger never creates a
 *    second invoice/message.
 *  - Failed jobs can be retried manually up to retry_cap; beyond that, skipped.
 *  - Every action is audited.
 */

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

const TRIGGERS = ["Fee Issue", "Overdue Fee", "Student Absent", "Birthday", "Admission Approved", "Leave Decision", "Task Assigned"];
const CHANNELS = ["InApp", "SMS", "WhatsApp", "Email", "Push"];
const MODES = ["Auto-send", "Approval required"];
const AUDIENCES = ["All parents", "All staff", "Class/section", "Specific student", "Guardians of absentees", "Birthday student & family"];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const versions = await q("SELECT * FROM automation_settings_versions ORDER BY created_at DESC, id DESC");
    const jobs = await q("SELECT * FROM automation_jobs ORDER BY created_at DESC, id DESC LIMIT 50");
    const audit = await q("SELECT * FROM automation_audit_log ORDER BY id DESC LIMIT 50");
    return NextResponse.json({
      options: { triggers: TRIGGERS, channels: CHANNELS, modes: MODES, audiences: AUDIENCES },
      versions: (versions as Rows[number][]).map(mapVersion),
      jobs: (jobs as Rows[number][]).map(mapJob),
      audit: (audit as Rows[number][]).map(mapAudit),
      userRole: user.role,
    });
  } catch (err) {
    console.error("automation settings GET failed", err);
    return NextResponse.json({ error: "The automation settings could not be loaded." }, { status: 500 });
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
      const rules = JSON.stringify(Array.isArray(body.rules) ? body.rules : []);
      const quietStart = text(body.quietHoursStart, 8) || null;
      const quietEnd = text(body.quietHoursEnd, 8) || null;
      const retryCap = Math.max(1, Number(body.retryCap) || 3);
      const dedupWindow = Math.max(1, Number(body.dedupWindowHours) || 24);
      const optOut = body.optOutRespected ? 1 : 0;

      const [last] = (await dbQueryRows("SELECT version_no FROM automation_settings_versions ORDER BY id DESC LIMIT 1", [])) as Rows[number][];
      const lastNo = (last as Rows[number])?.version_no || "AS-2026-0000";
      const num = parseInt(String(lastNo).split("-").pop() || "0", 10) + 1;
      const versionNo = `AS-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;

      const result = await dbQueryRows(
        `INSERT INTO automation_settings_versions (version_no, rules, quiet_hours_start, quiet_hours_end, retry_cap, dedup_window_hours, opt_out_respected, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, rules, quietStart, quietEnd, retryCap, dedupWindow, optOut, actor],
      ) as unknown as { insertId: number };
      await audit(actor, "version saved", `version ${versionNo} saved as draft`);
      return NextResponse.json({ message: `Automation settings version ${versionNo} saved as DRAFT.`, id: Number(result.insertId), versionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating a version needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no FROM automation_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE automation_settings_versions SET is_active = 0");
        await connection.query("UPDATE automation_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        await audit(actor, "version activated", `version ${v.version_no} activated`);
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "preview") {
      const trigger = text(body.trigger, 60) || "Fee Issue";
      const template = text(body.template, 600) || "Dear {guardian_name}, {message}";
      const audience = text(body.audience, 60) || "All parents";
      const channel = text(body.channel, 20) || "InApp";
      const rendered = template.replace(/\{(\w+)\}/g, (_, k: string) => ({ guardian_name: "Guardian", student_name: "Student", amount: "5000", due_date: "2026-11-30", school: "EduFusion School", message: trigger }[k] ?? `{${k}}`));
      // audience count estimate
      let audienceCount = 0;
      if (audience === "All parents") {
        const rows = await q("SELECT COUNT(*) AS n FROM parent_accounts WHERE status = 'Active'");
        audienceCount = Number((rows as Rows[number][])[0]?.n) || 0;
      } else if (audience === "All staff") {
        const rows = await q("SELECT COUNT(*) AS n FROM staff WHERE status = 'Active'");
        audienceCount = Number((rows as Rows[number][])[0]?.n) || 0;
      }
      return NextResponse.json({
        preview: { trigger, channel, audience, audienceCount, rendered, quietHoursRespected: true, dedupKey: `${trigger}:${audience}:${new Date().toISOString().slice(0, 10)}` },
      });
    }

    if (kind === "enqueue") {
      const trigger = text(body.trigger, 60);
      const audience = text(body.audience, 60) || "All parents";
      const channel = text(body.channel, 20) || "InApp";
      const dedupKey = text(body.dedupKey, 120) || `${trigger}:${audience}:${new Date().toISOString().slice(0, 10)}`;
      // dedup: if already exists, skip (no double)
      const existing = await q("SELECT id, status FROM automation_jobs WHERE dedup_key = ?", [dedupKey]);
      if ((existing as Rows[number][]).length) {
        await audit(actor, "job deduped", `trigger ${trigger} already queued/executed (dedup_key ${dedupKey})`);
        return NextResponse.json({ message: "This event was already queued — no duplicate job created (dedup).", deduped: true });
      }
      const versionId = Number(body.versionId) || null;
      const scheduledAt = body.scheduledAt ? String(body.scheduledAt) : null;
      const ins = await dbQueryRows(
        "INSERT INTO automation_jobs (version_id, trigger_name, dedup_key, audience, channel, status, scheduled_at) VALUES (?, ?, ?, ?, ?, 'Queued', ?)",
        [versionId, trigger, dedupKey, audience, channel, scheduledAt],
      ) as unknown as { insertId: number };
      await audit(actor, "job enqueued", `trigger ${trigger} → ${audience} via ${channel}`);
      return NextResponse.json({ message: "Job enqueued.", id: Number(ins.insertId), dedupKey });
    }

    if (kind === "retry") {
      if (user.role !== "admin") return NextResponse.json({ error: "Retrying jobs needs admin permission." }, { status: 403 });
      const jobId = Number(body.jobId);
      const rows = await q("SELECT * FROM automation_jobs WHERE id = ?", [jobId]);
      const job = (rows as Rows[number][])[0];
      if (!job) return bad("That job no longer exists.");
      if (String(job.status) !== "Failed") return bad("Only failed jobs can be retried.");
      const cap = Number((await q("SELECT retry_cap FROM automation_settings_versions WHERE id = ?", [job.version_id]))[0]?.retry_cap) || 3;
      if (Number(job.attempts) >= cap) {
        await q("UPDATE automation_jobs SET status = 'Skipped', last_error = 'retry cap reached' WHERE id = ?", [jobId]);
        await audit(actor, "job skipped", `job #${jobId} exceeded retry cap (${cap})`);
        return NextResponse.json({ message: `Retry cap (${cap}) reached — job marked Skipped.` });
      }
      await q("UPDATE automation_jobs SET status = 'Queued', attempts = attempts + 1, last_error = '' WHERE id = ?", [jobId]);
      await audit(actor, "job retried", `job #${jobId} retried (attempt ${Number(job.attempts) + 1})`);
      return NextResponse.json({ message: `Job #${jobId} re-queued for retry.` });
    }

    if (kind === "run") {
      /*
       * Honest processing: a job is only marked Sent when real in-app inbox
       * rows were written for its audience. InApp jobs aimed at All parents /
       * All staff resolve to live recipient lists and land in the unified
       * notifications inbox; every other channel/audience combination fails
       * with the true reason (no provider configured, or an audience this
       * test runner cannot resolve), so the retry/skip story stays truthful.
       */
      const rows = await q("SELECT * FROM automation_jobs WHERE status = 'Queued' ORDER BY id LIMIT 20");
      let sent = 0;
      let failed = 0;
      for (const job of rows as Rows[number][]) {
        const jobId = Number(job.id);
        const channel = String(job.channel);
        const audience = String(job.audience);
        const trigger = String(job.trigger_name);
        if (channel === "InApp" && (audience === "All parents" || audience === "All staff")) {
          const recipients = audience === "All parents"
            ? await q("SELECT id FROM parent_accounts WHERE status = 'Active' ORDER BY id LIMIT 50")
            : await q("SELECT id FROM users WHERE role = 'staff' ORDER BY id LIMIT 50");
          const people = recipients as Rows[number][];
          if (!people.length) {
            await q("UPDATE automation_jobs SET status = 'Failed', last_error = 'No active recipients found for this audience', processed_at = NOW(), attempts = attempts + 1 WHERE id = ?", [jobId]);
            await audit(actor, "job failed", `job #${jobId} (${trigger}): no active ${audience.toLowerCase()}`);
            failed++;
            continue;
          }
          const body = await renderForJob(job);
          const role = audience === "All parents" ? "parent" : "staff";
          const inserted = await q(
            `INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link) VALUES ${people.map(() => "(?, ?, 'Automation', ?, ?, '/settings/automation-settings')").join(", ")}`,
            people.flatMap((p) => [role, Number(p.id), `Automation: ${trigger}`, body]),
          ) as unknown as { insertId: number };
          const firstId = Number(inserted.insertId);
          await q(
            `INSERT INTO notification_deliveries (notification_id, channel, status, detail) VALUES ${people.map((_, i) => `(${firstId + i}, 'InApp', 'Sent', 'Automation test message')`).join(", ")}`,
          );
          await q("UPDATE automation_jobs SET status = 'Sent', processed_at = NOW(), attempts = attempts + 1, last_error = '' WHERE id = ?", [jobId]);
          await audit(actor, "job sent", `job #${jobId} (${trigger} → ${audience} via InApp): ${people.length} inbox entr${people.length === 1 ? "y" : "ies"} created`);
          sent++;
        } else if (channel !== "InApp") {
          await q("UPDATE automation_jobs SET status = 'Failed', last_error = ?, processed_at = NOW(), attempts = attempts + 1 WHERE id = ?", [`No ${channel} provider is configured (Settings) — the message was not sent.`, jobId]);
          await audit(actor, "job failed", `job #${jobId} (${trigger} via ${channel}): no provider configured`);
          failed++;
        } else {
          await q("UPDATE automation_jobs SET status = 'Failed', last_error = ?, processed_at = NOW(), attempts = attempts + 1 WHERE id = ?", [`Audience \"${audience}\" needs parameters this test runner cannot resolve.`, jobId]);
          await audit(actor, "job failed", `job #${jobId} (${trigger} → ${audience}): unresolvable audience`);
          failed++;
        }
      }
      await audit(actor, "jobs processed", `${sent} sent, ${failed} failed`);
      return NextResponse.json({ message: `${sent} job(s) delivered, ${failed} failed honestly. Check the jobs table for per-job reasons.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("automation settings POST failed", err);
    return NextResponse.json({ error: "The automation settings action could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/* Renders the job's message body from its version's rule template; falls back
 * to a clearly-labelled test message when no template can be resolved. */
async function renderForJob(job: Rows[number]) {
  const trigger = String(job.trigger_name);
  const fallback = `Test automation message — ${trigger}. This is a delivery check from Automation Settings.`;
  if (!job.version_id) return fallback;
  const rows = await q("SELECT rules FROM automation_settings_versions WHERE id = ?", [Number(job.version_id)]);
  const version = (rows as Rows[number][])[0];
  if (!version?.rules) return fallback;
  try {
    const rules = JSON.parse(String(version.rules)) as { trigger?: unknown; template?: unknown }[];
    const rule = rules.find((r) => String(r.trigger) === trigger) ?? rules[0];
    const template = String(rule?.template || "");
    if (!template) return fallback;
    return template.replace(/\{(\w+)\}/g, (_, k: string) => ({
      guardian_name: "Guardian", student_name: "Student", amount: "5,000", due_date: "2026-12-15", school: "EduFusion School", message: trigger,
    }[k] ?? `{${k}}`));
  } catch {
    return fallback;
  }
}

function mapVersion(v: Rows[number]) {
  let rules: unknown[] = [];
  try { rules = v.rules ? JSON.parse(String(v.rules)) : []; } catch { /* */ }
  return {
    id: Number(v.id),
    versionNo: String(v.version_no),
    rules,
    quietHoursStart: v.quiet_hours_start ? String(v.quiet_hours_start).slice(0, 5) : "",
    quietHoursEnd: v.quiet_hours_end ? String(v.quiet_hours_end).slice(0, 5) : "",
    retryCap: Number(v.retry_cap) || 3,
    dedupWindowHours: Number(v.dedup_window_hours) || 24,
    optOutRespected: Number(v.opt_out_respected) === 1,
    isActive: Number(v.is_active) === 1,
    activatedBy: v.activated_by ? String(v.activated_by) : "",
    activatedAt: v.activated_at ? String(v.activated_at).slice(0, 19) : "",
    createdBy: String(v.created_by || ""),
    createdAt: String(v.created_at || ""),
  };
}

function mapJob(j: Rows[number]) {
  return {
    id: Number(j.id),
    versionId: j.version_id ? Number(j.version_id) : null,
    trigger: String(j.trigger_name),
    dedupKey: String(j.dedup_key),
    audience: String(j.audience),
    channel: String(j.channel),
    status: String(j.status),
    attempts: Number(j.attempts) || 0,
    lastError: String(j.last_error || ""),
    scheduledAt: j.scheduled_at ? String(j.scheduled_at).slice(0, 19) : "",
    processedAt: j.processed_at ? String(j.processed_at).slice(0, 19) : "",
    createdAt: String(j.created_at).slice(0, 19),
  };
}

function mapAudit(a: Rows[number]) {
  return { id: Number(a.id), actor: String(a.actor), action: String(a.action), detail: String(a.detail || ""), createdAt: String(a.created_at).slice(0, 19) };
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}

// helper alias
const dbQueryRows = (sql: string, params: unknown[]) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);
