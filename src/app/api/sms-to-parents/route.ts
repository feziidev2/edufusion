import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * SMS to Parents. Recipients come from active enrollments and are merged per
 * guardian mobile (family-wise dedup). Opt-outs and missing mobiles are kept
 * visible as Skipped rows with a reason. Without a configured gateway, messages
 * stay Queued; they are only marked Sent when the transport accepts them.
 */

const MODES = ["Family summary", "Child specific"] as const;

type Row = Record<string, unknown>;
type Recipient = {
  studentId: number; guardianName: string; guardianMobile: string; children: string[]; classLabel: string;
  status: "Eligible" | "Skipped"; reason: string;
};

const clean = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const idOf = (value: unknown) => Number(value);

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function filtersFrom(url: URL) {
  return {
    campus: clean(url.searchParams.get("campus"), 100),
    className: clean(url.searchParams.get("class"), 60),
    sectionName: clean(url.searchParams.get("section"), 32),
  };
}

/** Latest active enrollment per student, filtered; returned grouped by guardian mobile. */
async function buildRecipients(request: Request, filters: ReturnType<typeof filtersFrom>) {
  const scope = campusScope(request, "e.campus");
  const values: (string | number)[] = [];
  let where = "e.status = 'Active' AND e.id = (SELECT MAX(x.id) FROM student_enrollments x WHERE x.admission_no = e.admission_no)";
  if (filters.campus) { where += " AND e.campus = ?"; values.push(filters.campus); }
  if (filters.className) { where += " AND e.class_name = ?"; values.push(filters.className); }
  if (filters.sectionName) { where += " AND e.section_name = ?"; values.push(filters.sectionName); }
  if (scope.sql) { where += ` AND ${scope.sql}`; values.push(...scope.values); }

  const [rows] = await db.query(
    `SELECT s.id, s.full_name, s.father_name, s.guardian_mobile, e.class_name, e.section_name
     FROM student_enrollments e JOIN students s ON s.admission_no = e.admission_no
     WHERE ${where} ORDER BY e.class_name, e.section_name, s.full_name`, values,
  );
  const [optRows] = await db.query("SELECT mobile FROM sms_opt_outs");
  const optedOut = new Set((optRows as Row[]).map((row) => String(row.mobile || "").trim()).filter(Boolean));

  const families = new Map<string, Recipient>();
  for (const row of rows as Row[]) {
    const mobile = String(row.guardian_mobile || "").trim();
    const key = mobile || `student:${row.id}`;
    const name = String(row.full_name || "");
    const classLabel = `${row.class_name} ${row.section_name}`.trim();
    const existing = families.get(key);
    if (existing) { existing.children.push(name); continue; }
    let status: Recipient["status"] = "Eligible";
    let reason = "";
    if (!mobile) { status = "Skipped"; reason = "No guardian mobile on record"; }
    else if (optedOut.has(mobile)) { status = "Skipped"; reason = "Guardian opted out of SMS"; }
    families.set(key, {
      studentId: Number(row.id), guardianName: String(row.father_name || "") || "Guardian",
      guardianMobile: mobile, children: [name], classLabel, status, reason,
    });
  }
  return [...families.values()];
}

function render(body: string, recipient: Recipient, school: string) {
  return body
    .replaceAll("{{parent}}", recipient.guardianName)
    .replaceAll("{{child}}", recipient.children[0] ?? "")
    .replaceAll("{{children}}", recipient.children.join(", "))
    .replaceAll("{{class}}", recipient.classLabel)
    .replaceAll("{{school}}", school);
}

async function batchNo() {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM sms_parent_batches WHERE batch_no LIKE ?", [`SMSP-${stamp}-%`]);
  const n = Number((rows as Row[])[0]?.n ?? 0) + 1;
  return `SMSP-${stamp}-${String(n).padStart(3, "0")}`;
}

async function overview(request: Request) {
  const url = new URL(request.url);
  const filters = filtersFrom(url);
  const user = await getSessionUser();
  const scope = campusScope(request, "campus");
  const [campusRows] = await db.query(`SELECT name FROM campuses WHERE status = 'Active'${scope.sql ? " AND name = ?" : ""}`, scope.values);
  const [classRows] = await db.query("SELECT DISTINCT class_name FROM student_enrollments WHERE status = 'Active' ORDER BY class_name");
  const [sectionRows] = filters.className
    ? await db.query("SELECT DISTINCT section_name FROM student_enrollments WHERE status = 'Active' AND class_name = ? ORDER BY section_name", [filters.className])
    : [[]];
  const recipients = await buildRecipients(request, filters);
  const [batchRows] = await db.query(
    `SELECT b.*, COUNT(m.id) AS total, SUM(m.status='Sent') AS sent, SUM(m.status='Failed') AS failed,
            SUM(m.status='Skipped') AS skipped, SUM(m.status='Queued') AS queued
     FROM sms_parent_batches b LEFT JOIN sms_parent_messages m ON m.batch_id = b.id
     GROUP BY b.id ORDER BY b.id DESC LIMIT 25`,
  );
  return {
    filters,
    campuses: (campusRows as Row[]).map((row) => String(row.name)),
    classes: (classRows as Row[]).map((row) => String(row.class_name)),
    sections: (sectionRows as Row[]).map((row) => String(row.section_name)),
    recipients,
    stats: {
      families: recipients.length,
      eligible: recipients.filter((r) => r.status === "Eligible").length,
      skipped: recipients.filter((r) => r.status === "Skipped").length,
      children: recipients.reduce((sum, r) => sum + r.children.length, 0),
    },
    provider: await configuredProvider(),
    canSend: user?.role === "admin",
    batches: (batchRows as Row[]).map((row) => ({
      id: Number(row.id), batchNo: String(row.batch_no), campus: row.campus ? String(row.campus) : "All campuses",
      scope: [row.class_name, row.section_name].filter(Boolean).join(" ") || "All classes",
      messageMode: String(row.message_mode), delivery: String(row.delivery), body: String(row.body),
      createdBy: String(row.created_by || ""), createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      total: Number(row.total), sent: Number(row.sent || 0), failed: Number(row.failed || 0),
      skipped: Number(row.skipped || 0), queued: Number(row.queued || 0),
    })),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await overview(request));
  } catch (error) {
    console.error("SMS to parents overview failed", error);
    return json({ error: "SMS to parents data could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send SMS to parents." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = idOf(body.batchId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid batch." }, 400);
    const provider = await configuredProvider();
    if (!provider) return json({ error: "Configure an SMS provider in SMS Settings before retrying." }, 400);
    const [rows] = await db.query("SELECT id, guardian_mobile, rendered_body FROM sms_parent_messages WHERE batch_id = ? AND status IN ('Failed','Queued')", [id]);
    let sent = 0;
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.guardian_mobile), String(row.rendered_body));
      if (result.ok) {
        sent += 1;
        await db.query("UPDATE sms_parent_messages SET status='Sent', error_text=NULL, provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        await db.query("UPDATE sms_parent_messages SET status='Failed', error_text=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
    return json({ ok: true, sent, attempted: (rows as Row[]).length });
  }

  if (body.action !== "send") return json({ error: "Unknown action." }, 400);

  const text = clean(body.body, 480);
  const mode = MODES.find((item) => item === body.messageMode) ?? "Family summary";
  const delivery = body.delivery === "Scheduled" ? "Scheduled" : "Now";
  const scheduledFor = delivery === "Scheduled" ? clean(body.scheduledFor, 30) : "";
  const filters = { campus: clean(body.campus, 100), className: clean(body.className, 60), sectionName: clean(body.sectionName, 32) };
  if (text.length < 10) return json({ error: "Write a message of at least 10 characters." }, 400);
  if (delivery === "Scheduled" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledFor)) return json({ error: "Choose a valid schedule date and time." }, 400);
  if (delivery === "Scheduled" && Date.parse(scheduledFor) <= Date.now()) return json({ error: "The schedule must be in the future." }, 400);

  const recipients = await buildRecipients(request, filters);
  if (recipients.length === 0) return json({ error: "No families match these filters." }, 400);
  const eligible = recipients.filter((r) => r.status === "Eligible").length;
  if (delivery === "Now" && eligible === 0) return json({ error: "Every family in this audience is skipped. Nothing to send." }, 400);

  const provider = await configuredProvider();
  const school = "School";
  const connection = await db.getConnection();
  let batchId = 0;
  let no = "";
  try {
    await connection.beginTransaction();
    no = await batchNo();
    const [result] = await connection.query(
      `INSERT INTO sms_parent_batches SET batch_no=?, campus=?, class_name=?, section_name=?, message_mode=?, body=?, delivery=?, scheduled_for=?, recipient_count=?, created_by=?`,
      [no, filters.campus || null, filters.className || null, filters.sectionName || null, mode, text, delivery, scheduledFor ? scheduledFor.replace("T", " ") + ":00" : null, recipients.length, user.name ?? user.email ?? "User"],
    );
    batchId = (result as { insertId: number }).insertId;
    for (const recipient of recipients) {
      const rendered = mode === "Child specific" && recipient.children.length > 1
        ? recipient.children.map((child) => render(text.replaceAll("{{children}}", child), { ...recipient, children: [child] }, school)).join("\n")
        : render(text, recipient, school);
      const skipped = recipient.status === "Skipped";
      const initial = skipped ? "Skipped" : "Queued";
      await connection.query(
        `INSERT INTO sms_parent_messages SET batch_id=?, student_id=?, guardian_name=?, guardian_mobile=?, children=?, rendered_body=?, status=?, skip_reason=?, error_text=?`,
        [batchId, recipient.studentId, recipient.guardianName, recipient.guardianMobile || null, recipient.children.join(", ").slice(0, 500), rendered, initial, skipped ? recipient.reason : null,
          !skipped && delivery === "Now" && !provider ? "No SMS provider configured (Settings → SMS Settings)." : null],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("SMS to parents batch failed", error);
    return json({ error: "The SMS batch could not be saved." }, 500);
  } finally {
    connection.release();
  }

  // Dispatch immediately only for "Now" batches with a configured provider.
  let sent = 0;
  let failed = 0;
  if (delivery === "Now" && provider) {
    const [rows] = await db.query("SELECT id, guardian_mobile, rendered_body FROM sms_parent_messages WHERE batch_id = ? AND status = 'Queued'", [batchId]);
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.guardian_mobile), String(row.rendered_body));
      if (result.ok) {
        sent += 1;
        await db.query("UPDATE sms_parent_messages SET status='Sent', provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        failed += 1;
        await db.query("UPDATE sms_parent_messages SET status='Failed', error_text=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
  }
  return json({ ok: true, batchNo: no, eligible, skipped: recipients.length - eligible, sent, failed, queued: delivery === "Scheduled" || !provider });
}
