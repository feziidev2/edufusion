import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";

/**
 * Sent Messages History (WhatsApp Notifications). A read-only aggregate over the
 * three WhatsApp batch workflows: Message To Parents, Message To Staff and the
 * exam-management Marksheet relay. Retry stays in each owning route, which holds
 * the provider call; this route only reads.
 */

type Row = Record<string, unknown>;
type Audience = "parents" | "staff" | "marksheets";
type Source = {
  label: string; batches: string; messages: string; path: string;
  // Column expressions evaluated against the batch alias `b` and message alias `m`.
  title: string; body: string; delivery: string; scheduled: string; campus: string;
  mobile: string; name: string; detail: string; rendered: string; error: string; providerRef: string;
  deliveryStatus: string; deliveryAt: string;
  scoped: boolean;
};

const SOURCES: Record<Audience, Source> = {
  parents: {
    label: "Parents", batches: "wa_parent_batches", messages: "wa_parent_messages",
    path: "/whatsapp-notifications/message-to-parents", scoped: true,
    title: "COALESCE(NULLIF(CONCAT_WS(' · ', NULLIF(b.class_name, ''), NULLIF(b.section_name, '')), ''), 'All families')",
    body: "b.body", delivery: "b.delivery", scheduled: "b.scheduled_for", campus: "b.campus",
    mobile: "guardian_mobile", name: "guardian_name", detail: "children", rendered: "rendered_body",
    error: "error_text", providerRef: "provider_ref", deliveryStatus: "delivery_status", deliveryAt: "delivery_at",
  },
  staff: {
    label: "Staff", batches: "wa_staff_batches", messages: "wa_staff_messages",
    path: "/whatsapp-notifications/message-to-staff", scoped: true,
    title: "COALESCE(NULLIF(b.department, ''), NULLIF(b.designation, ''), 'All staff')",
    body: "b.body", delivery: "b.delivery", scheduled: "b.scheduled_for", campus: "b.campus",
    mobile: "mobile", name: "staff_name", detail: "designation", rendered: "rendered_body",
    error: "error_text", providerRef: "provider_ref", deliveryStatus: "delivery_status", deliveryAt: "delivery_at",
  },
  marksheets: {
    label: "Marksheets", batches: "wa_marksheet_batches", messages: "wa_marksheet_messages",
    path: "/exam-management/send-marksheets-via-wa/for-final-result", scoped: false,
    title: "b.scope_name", body: "b.template_body", delivery: "'Now'", scheduled: "NULL", campus: "''",
    mobile: "guardian_mobile", name: "full_name", detail: "CONCAT_WS(' · ', NULLIF(m.section, ''), NULLIF(m.roll_number, ''))",
    rendered: "m.body", error: "error", providerRef: "m.provider_ref", deliveryStatus: "m.delivery_status", deliveryAt: "m.delivery_at",
  },
};

const AUDIENCES = Object.keys(SOURCES) as Audience[];
const OUTCOMES = ["delivered", "attention", "queued", "scheduled", "revoked"];
const LIMIT = 200;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status });
}
function num(value: unknown) {
  return Number(value) || 0;
}
function iso(value: unknown) {
  if (!value) return null;
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function dateOnly(value: string | null) {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

// Batch rows for one source, with per-status message counts joined in.
function batchSql(audience: Audience) {
  const s = SOURCES[audience];
  return `SELECT b.id, b.batch_no, ${s.title} AS title, ${s.campus} AS campus, ${s.body} AS body,
      ${s.delivery} AS delivery, ${s.scheduled} AS scheduled_for, b.created_by, b.created_at, b.provider,
      COALESCE(c.total, 0) AS total, COALESCE(c.sent, 0) AS sent, COALESCE(c.failed, 0) AS failed,
      COALESCE(c.queued, 0) AS queued, COALESCE(c.skipped, 0) AS skipped, COALESCE(c.revoked, 0) AS revoked
    FROM ${s.batches} b
    LEFT JOIN (
      SELECT batch_id, COUNT(*) AS total, SUM(status = 'Sent') AS sent, SUM(status = 'Failed') AS failed,
        SUM(status = 'Queued') AS queued, SUM(status = 'Skipped') AS skipped, SUM(status = 'Revoked') AS revoked
      FROM ${s.messages} GROUP BY batch_id
    ) c ON c.batch_id = b.id`;
}

type Filters = { q: string; mobile: string; outcome: string; audience: string; from: string | null; to: string | null; campus: string };

function filterSql(audience: Audience, f: Filters) {
  const s = SOURCES[audience];
  const where: string[] = [];
  const values: unknown[] = [];
  if (f.q) {
    where.push("(t.batch_no LIKE ? OR t.title LIKE ? OR t.body LIKE ? OR t.created_by LIKE ?)");
    values.push(`%${f.q}%`, `%${f.q}%`, `%${f.q}%`, `%${f.q}%`);
  }
  if (f.mobile) {
    where.push(`EXISTS (SELECT 1 FROM ${s.messages} x WHERE x.batch_id = t.id AND x.${s.mobile} LIKE ?)`);
    values.push(`%${f.mobile}%`);
  }
  if (f.from) { where.push("DATE(t.created_at) >= ?"); values.push(f.from); }
  if (f.to) { where.push("DATE(t.created_at) <= ?"); values.push(f.to); }
  if (f.campus && s.scoped) { where.push("t.campus = ?"); values.push(f.campus); }
  switch (f.outcome) {
    case "delivered": where.push("t.sent > 0 AND t.failed = 0 AND t.queued = 0"); break;
    case "attention": where.push("t.failed > 0"); break;
    case "queued": where.push("t.queued > 0 AND t.failed = 0"); break;
    case "scheduled": where.push("t.delivery = 'Scheduled'"); break;
    case "revoked": where.push("t.revoked > 0"); break;
  }
  return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", values };
}

async function history(request: Request) {
  const url = new URL(request.url);
  const campus = campusFromCookie(request);
  const filters: Filters = {
    q: (url.searchParams.get("q") ?? "").trim().slice(0, 120),
    mobile: (url.searchParams.get("mobile") ?? "").replace(/\D/g, "").slice(0, 20),
    outcome: OUTCOMES.includes(url.searchParams.get("outcome") ?? "") ? (url.searchParams.get("outcome") as string) : "",
    audience: url.searchParams.get("audience") ?? "",
    from: dateOnly(url.searchParams.get("from")),
    to: dateOnly(url.searchParams.get("to")),
    campus,
  };
  const wanted = AUDIENCES.filter((a) => !filters.audience || filters.audience === a);

  // Marksheet batches carry no campus, so they are hidden while a campus is selected.
  const sources = wanted.filter((a) => !(campus && !SOURCES[a].scoped));
  const parts = await Promise.all(sources.map(async (audience) => {
    const f = filterSql(audience, filters);
    const [rows] = await db.query(
      `SELECT t.*, ? AS audience FROM (${batchSql(audience)}) t ${f.sql} ORDER BY t.created_at DESC, t.id DESC LIMIT ${LIMIT}`,
      [audience, ...f.values],
    );
    return rows as Row[];
  }));

  const batches = parts.flat()
    .map((r) => ({
      key: `${String(r.audience)}:${num(r.id)}`,
      audience: String(r.audience) as Audience,
      audienceLabel: SOURCES[String(r.audience) as Audience].label,
      id: num(r.id), batchNo: String(r.batch_no), title: String(r.title ?? ""), campus: String(r.campus ?? ""),
      body: String(r.body ?? ""), delivery: String(r.delivery), scheduledFor: iso(r.scheduled_for),
      createdBy: String(r.created_by ?? ""), createdAt: iso(r.created_at) ?? "", provider: String(r.provider ?? ""),
      total: num(r.total), sent: num(r.sent), failed: num(r.failed), queued: num(r.queued),
      skipped: num(r.skipped), revoked: num(r.revoked),
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, LIMIT);

  const totals = batches.reduce((acc, b) => ({
    batches: acc.batches + 1,
    messages: acc.messages + b.total,
    sent: acc.sent + b.sent,
    failed: acc.failed + b.failed,
    queued: acc.queued + b.queued,
    skipped: acc.skipped + b.skipped,
  }), { batches: 0, messages: 0, sent: 0, failed: 0, queued: 0, skipped: 0 });

  return {
    batches, totals, filters: { q: filters.q, mobile: filters.mobile, outcome: filters.outcome, audience: filters.audience, from: filters.from ?? "", to: filters.to ?? "" },
    campus, marksheetsIncluded: !campus,
    audiences: AUDIENCES.map((a) => ({ key: a, label: SOURCES[a].label, path: SOURCES[a].path })),
  };
}

async function detail(request: Request, key: string) {
  const [audienceRaw, idRaw] = key.split(":");
  const audience = audienceRaw as Audience;
  const s = SOURCES[audience];
  const id = Number(idRaw);
  if (!s || !Number.isSafeInteger(id) || id <= 0) return null;
  const campus = campusFromCookie(request);
  if (campus && !s.scoped) return null;

  const scopeSql = campus && s.scoped ? " AND b.campus = ?" : "";
  const [found] = await db.query(
    `SELECT b.id FROM ${s.batches} b WHERE b.id = ?${scopeSql}`,
    campus && s.scoped ? [id, campus] : [id],
  );
  if (!(found as Row[]).length) return null;

  const [rows] = await db.query(
    `SELECT m.id, ${s.name} AS name, ${s.detail} AS detail, m.${s.mobile} AS mobile, m.status,
        m.skip_reason, ${s.error} AS error_text, ${s.providerRef} AS provider_ref, m.sent_at,
        ${s.deliveryStatus} AS delivery_status, ${s.deliveryAt} AS delivery_at,
        ${s.rendered} AS body
      FROM ${s.messages} m
      WHERE m.batch_id = ?
      ORDER BY m.status = 'Skipped', name
      LIMIT 500`,
    [id],
  );
  return (rows as Row[]).map((r) => ({
    id: num(r.id), name: String(r.name ?? ""), detail: String(r.detail ?? ""), mobile: String(r.mobile ?? ""),
    status: String(r.status), skipReason: String(r.skip_reason ?? ""), error: String(r.error_text ?? ""),
    providerRef: String(r.provider_ref ?? ""), sentAt: iso(r.sent_at), body: String(r.body ?? ""),
    deliveryStatus: String(r.delivery_status ?? ""), deliveryAt: iso(r.delivery_at),
  }));
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  const batch = new URL(request.url).searchParams.get("batch");
  try {
    if (batch) {
      const recipients = await detail(request, batch);
      if (!recipients) return json({ error: "Choose a valid batch." }, 404);
      return json({ recipients });
    }
    return json({ ...(await history(request)), canRetry: user.role === "admin" });
  } catch (error) {
    console.error("WhatsApp sent history failed", error);
    return json({ error: "Sent messages history could not be loaded." }, 500);
  }
}
