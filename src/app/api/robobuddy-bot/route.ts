import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { LOGIN_ALLOWED, readPermissions } from "@/lib/parent-accounts";
import { relayWhatsAppMessageResult, waChannel, waProviderNote } from "@/lib/marksheet-wa";

type Row = Record<string, unknown>;
type Outcome = "Answered" | "Verification required" | "Not permitted" | "Handed over";
type Child = { admissionNo: string; studentId: number; name: string; className: string; section: string; perms: ReturnType<typeof readPermissions> };
type Guardian = { id: number; name: string; verified: boolean; children: Child[] };

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const money = (v: unknown) => Number(v ?? 0).toLocaleString("en-PK", { maximumFractionDigits: 0 });
const mask = (m: string) => (m.length > 4 ? `•••• ${m.slice(-4)}` : m);

// Order matters: homework wording such as "homework due" must not fall into fees.
const INTENTS: [string, RegExp][] = [
  ["homework", /homework|diary|assignment|classwork/i],
  ["results", /result|marks|marksheet|report card|grade/i],
  ["attendance", /attendance|present|absent|\blate\b/i],
  ["fees", /\bfees?\b|dues?\b|balance|challan|payment|\bbill\b/i],
];

function detectIntent(message: string) {
  return INTENTS.find(([, re]) => re.test(message))?.[0] ?? null;
}

async function channel() {
  return waChannel(async (sql) => {
    const [rows] = await db.query(sql);
    return rows as unknown[];
  });
}

/** Sent only when the provider accepts; without a configured provider the row stays Queued. */
async function deliver(to: string, body: string, key: string) {
  const ch = await channel();
  const result = await relayWhatsAppMessageResult(ch, to, body, key);
  if (!ch.ready) return { delivery: "Queued" as const, note: waProviderNote(ch) };
  return result.ok ? { delivery: "Sent" as const, note: "" } : { delivery: "Failed" as const, note: result.error };
}

async function findGuardian(mobile: string): Promise<Guardian | null> {
  if (mobile.length < 7) return null;
  const [rows] = await db.query(
    `SELECT id, full_name AS name, status, identity_verified AS verified FROM parent_accounts
     WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) = ? LIMIT 1`,
    [mobile.slice(-10)],
  );
  const account = (rows as Row[])[0];
  if (!account) return null;
  const [kids] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.id AS studentId, s.full_name AS name,
            COALESCE(e.class_name, s.grade, '') AS className, COALESCE(e.section_name, s.section, '') AS section,
            p.can_view_fees, p.can_view_attendance, p.can_view_results, p.can_view_documents, p.note AS perm_note
     FROM parent_student_links l
     JOIN students s ON s.admission_no = l.admission_no
     LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
     LEFT JOIN parent_child_permissions p ON p.parent_id = l.parent_id AND p.admission_no = l.admission_no
     WHERE l.parent_id = ?`,
    [account.id],
  );
  return {
    id: Number(account.id),
    name: String(account.name),
    verified: LOGIN_ALLOWED.includes(String(account.status)) && Number(account.verified) === 1,
    children: (kids as Row[]).map((k) => ({
      admissionNo: String(k.admissionNo), studentId: Number(k.studentId), name: String(k.name),
      className: String(k.className), section: String(k.section), perms: readPermissions(k),
    })),
  };
}

/** Answers from live school data, only for what this guardian is allowed to see. */
async function answer(intent: string, c: Child): Promise<{ outcome: Outcome; reply: string }> {
  const denied = (what: string) => ({
    outcome: "Not permitted" as const,
    reply: `${c.name}: ${what} is not enabled for this guardian account. Please contact the school office.`,
  });
  const ok = (reply: string) => ({ outcome: "Answered" as const, reply });

  if (intent === "fees") {
    if (!c.perms.canViewFees) return denied("Fee information");
    const [rows] = await db.query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total - paid_amount), 0) AS due FROM fee_invoices
       WHERE admission_no = ? AND status IN ('Unpaid', 'Partially Paid')`,
      [c.admissionNo],
    );
    const { n, due } = (rows as Row[])[0];
    return ok(Number(n) > 0
      ? `${c.name}: ${n} open fee invoice(s), Rs ${money(due)} due. Pay at the school office or through the portal.`
      : `${c.name}: no open fee invoices. Thank you.`);
  }

  if (intent === "attendance") {
    if (!c.perms.canViewAttendance) return denied("Attendance information");
    const [rows] = await db.query(
      `SELECT status, COUNT(*) AS n FROM attendance_records
       WHERE person_type = 'Student' AND person_id = ? AND unit_date >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
       GROUP BY status ORDER BY status`,
      [c.studentId],
    );
    const list = rows as Row[];
    return ok(list.length
      ? `${c.name}, this month: ${list.map((r) => `${r.status} ${r.n}`).join(" · ")}.`
      : `${c.name}: no attendance has been marked this month yet.`);
  }

  if (intent === "homework") {
    const [rows] = await db.query(
      `SELECT subject_name AS subject, topic, homework, DATE_FORMAT(due_date, '%d %b %Y') AS due FROM homework_diaries
       WHERE class_name = ? AND section_name = ? AND status = 'Published'
       ORDER BY diary_date DESC, id DESC LIMIT 1`,
      [c.className, c.section],
    );
    const h = (rows as Row[])[0];
    if (!h) return ok(`${c.name}: no homework has been published for ${c.className || "this class"} yet.`);
    return ok(`${h.subject} – ${h.topic}. Homework: ${h.homework || "none"}.${h.due ? ` Due ${h.due}.` : ""}`);
  }

  if (intent === "results") {
    if (!c.perms.canViewResults) return denied("Result information");
    const [rows] = await db.query(
      `SELECT DATE_FORMAT(issued_at, '%d %b %Y') AS issued FROM exam_final_marksheet_issues
       WHERE student_id = ? ORDER BY issued_at DESC LIMIT 1`,
      [c.studentId],
    );
    const r = (rows as Row[])[0];
    return ok(r
      ? `${c.name}: the final marksheet was issued on ${r.issued}. Collect it from the school office or view it in the portal.`
      : `${c.name}: no final result has been published yet.`);
  }

  return ok("");
}

function mapConversation(r: Row) {
  return {
    id: Number(r.id), convNo: String(r.conv_no), mobile: mask(String(r.from_mobile)), guardian: String(r.guardian_name),
    child: String(r.child_name), inbound: String(r.inbound_text), intent: String(r.intent), outcome: String(r.outcome),
    reply: String(r.reply_text), delivery: String(r.delivery), deliveryNote: String(r.delivery_note ?? ""),
    supportNo: r.support_no ? String(r.support_no) : null, supportStatus: r.support_status ? String(r.support_status) : null,
    staffReply: r.staff_reply ? String(r.staff_reply) : null, staffDelivery: r.staff_delivery ? String(r.staff_delivery) : null,
    staffNote: String(r.staff_note ?? ""), resolvedBy: String(r.resolved_by ?? ""), createdAt: String(r.createdAt),
  };
}

async function overview(canSend: boolean) {
  const [stats] = await db.query(
    `SELECT COUNT(*) AS total, COALESCE(SUM(DATE(created_at) = CURDATE()), 0) AS today,
            COALESCE(SUM(outcome = 'Answered'), 0) AS answered,
            COALESCE(SUM(outcome = 'Verification required' OR outcome = 'Not permitted'), 0) AS blocked,
            COALESCE(SUM(support_status = 'Open'), 0) AS supportOpen,
            COALESCE(SUM(delivery = 'Failed' OR staff_delivery = 'Failed'), 0) AS failed
     FROM robobuddy_conversations`,
  );
  const [recent] = await db.query(
    `SELECT *, DATE_FORMAT(created_at, '%d %b %Y %H:%i') AS createdAt FROM robobuddy_conversations
     ORDER BY (support_status = 'Open') DESC, id DESC LIMIT 60`,
  );
  // The inbound queue holds the parent messages that arrived through the
  // WhatsApp Cloud API webhook and are not answered by the bot yet.
  const [inbound] = await db.query(
    `SELECT id, phone, body, context, DATE_FORMAT(received_at, '%d %b %Y %H:%i') AS receivedAt
       FROM wa_inbound_messages ORDER BY id DESC LIMIT 40`,
  );
  const ch = await channel();
  const s = (stats as Row[])[0];
  return {
    channel: { provider: ch.provider, ready: ch.ready, note: waProviderNote(ch) },
    canSend,
    stats: {
      total: Number(s.total), today: Number(s.today), answered: Number(s.answered), blocked: Number(s.blocked),
      supportOpen: Number(s.supportOpen), failed: Number(s.failed),
    },
    conversations: (recent as Row[]).map(mapConversation),
    inbound: (inbound as Row[]).map((row) => ({
      id: Number(row.id),
      phone: String(row.phone || ""),
      body: String(row.body || ""),
      context: String(row.context || ""),
      receivedAt: String(row.receivedAt || ""),
    })),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  const mobile = digits(new URL(request.url).searchParams.get("mobile"));
  if (mobile) {
    if (user.role !== "admin") return json({ error: "Only admins can look up guardians." }, 403);
    const guardian = await findGuardian(mobile);
    if (!guardian) return json({ error: "No guardian account matches this number." }, 404);
    return json({
      guardian: {
        name: guardian.name, verified: guardian.verified,
        children: guardian.children.map((c) => ({ admissionNo: c.admissionNo, name: c.name, className: c.className })),
      },
    });
  }
  try {
    return json(await overview(user.role === "admin"));
  } catch {
    return json({ error: "RoboBuddy activity could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "admin") return json({ error: "Only admins can run or answer the bot." }, 403);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const actor = user.name ?? user.email ?? "User";
  const stamp = Date.now().toString(36).toUpperCase();

  try {
    if (body.action === "simulate") {
      const mobile = digits(body.mobile);
      const message = text(body.message, 500);
      if (mobile.length < 7) return json({ error: "Enter a valid sender mobile number." }, 400);
      if (!message) return json({ error: "Enter the parent's message." }, 400);

      const guardian = await findGuardian(mobile);
      const intent = detectIntent(message);
      let outcome: Outcome;
      let reply: string;
      let child: Child | null = null;
      let supportNo: string | null = null;

      if (!guardian) {
        outcome = "Verification required";
        reply = "This number is not linked to a school account. Please contact the school office to register.";
      } else if (!guardian.verified) {
        outcome = "Verification required";
        reply = "Your number is registered, but portal verification is still pending. Please complete verification at the school office before we share student details.";
      } else if (!guardian.children.length) {
        outcome = "Not permitted";
        reply = "No student is linked to this account yet. Please contact the school office.";
      } else {
        const admissionNo = text(body.admissionNo, 32);
        child = guardian.children.find((c) => c.admissionNo === admissionNo) ?? (guardian.children.length === 1 ? guardian.children[0] : null);
        if (!child) {
          outcome = "Answered";
          reply = `Which child? Please reply with the name: ${guardian.children.map((c) => c.name).join(", ")}.`;
        } else if (!intent) {
          supportNo = `SUP-${stamp}`;
          outcome = "Handed over";
          reply = `Thanks. Your question has been passed to school staff (ticket ${supportNo}). A staff member will reply here.`;
        } else {
          ({ outcome, reply } = await answer(intent, child));
        }
      }

      const convNo = `RB-${stamp}`;
      const out = await deliver(mobile, reply, convNo);
      await db.query("INSERT INTO robobuddy_conversations SET ?", [{
        conv_no: convNo, from_mobile: mobile, guardian_id: guardian?.id ?? null, guardian_name: guardian?.name ?? "",
        admission_no: child?.admissionNo ?? null, child_name: child?.name ?? "", inbound_text: message,
        intent: intent ?? "other", outcome, reply_text: reply, delivery: out.delivery, delivery_note: out.note.slice(0, 255) || null,
        support_no: supportNo, support_status: supportNo ? "Open" : null, created_by: actor,
      }]);
      return json({ ok: true, convNo, intent, outcome, reply, delivery: out.delivery, note: out.note, supportNo });
    }

    if (body.action === "reply" || body.action === "resolve") {
      const id = Number(body.id);
      const reply = text(body.reply, 800);
      if (!Number.isInteger(id) || id < 1) return json({ error: "Choose a valid conversation." }, 400);
      if (body.action === "reply" && !reply) return json({ error: "Write a reply before sending." }, 400);

      const [rows] = await db.query("SELECT id, from_mobile, support_no FROM robobuddy_conversations WHERE id = ? AND support_status = 'Open'", [id]);
      const ticket = (rows as Row[])[0];
      if (!ticket) return json({ error: "This ticket is already resolved or does not exist." }, 404);

      // A reply that fails to send keeps the ticket Open so staff can resend it.
      const out = reply ? await deliver(String(ticket.from_mobile), reply, `${ticket.support_no}-staff-${stamp}`) : null;
      const resolved = body.action === "resolve" || out?.delivery !== "Failed";
      await db.query(
        `UPDATE robobuddy_conversations SET staff_reply = ?, staff_delivery = ?, staff_note = ?, support_status = ?,
                resolved_by = ?, resolved_at = ? WHERE id = ?`,
        [reply || null, out?.delivery ?? null, out?.note.slice(0, 255) || null, resolved ? "Resolved" : "Open",
          actor, resolved ? new Date() : null, id],
      );
      return json({ ok: true, delivery: out?.delivery ?? null, note: out?.note ?? "", resolved });
    }

    return json({ error: "Unknown action." }, 400);
  } catch {
    return json({ error: "RoboBuddy could not complete this request." }, 500);
  }
}
