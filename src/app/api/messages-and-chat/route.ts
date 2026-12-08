import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { text } from "@/lib/fee-rules";

/**
 * Messages & Chat (PRD module 32-38 adjacent).
 *
 *   "Parent child/allowed teacher or office choose > conversation create >
 *    text/allowed attachment send > delivered/read indicators where supported >
 *    reply/resolve/archive. Teacher sirf assigned families; students ke
 *    direct messages school policy se restricted. Internal staff notes
 *    parent chat se separate hon. Abuse report, blocking/escalation aur
 *    audit access available ho."
 *
 * Contract:
 *  - Parents open conversations with (a) teachers assigned to their child's
 *    class/section, or (b) the school office (admin). Never with arbitrary
 *    staff, never with other students.
 *  - Teachers see only conversations where they are the target (their
 *    assigned families). Admins see everything and hold the audit trail.
 *  - Internal staff notes are stored as separate conversations flagged
 *    is_internal=1; parents never see them.
 *  - Blocking prevents a participant from opening new conversations with
 *    the blocked party; reporting queues an admin review.
 *  - Every state change is written to chat_audit_log.
 */

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([r]) => r as Rows);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const conversationId = Number(pickQuery(query, "conversationId")) || 0;
    const mode = pickQuery(query, "mode") || "inbox"; // inbox | internal | audit | reports
    const role = user.role;
    const me = await participantId(user);

    /* ================= single conversation + messages ================= */
    if (conversationId) {
      const conv = await loadConversation(conversationId);
      if (!conv) return NextResponse.json({ error: "That conversation no longer exists." }, { status: 404 });
      if (!canAccessConversation(conv, role, me)) return NextResponse.json({ error: "You are not a participant in this conversation." }, { status: 403 });
      // mark messages from others as read
      await q(
        "UPDATE chat_messages SET read_at = NOW() WHERE conversation_id = ? AND sender_role <> ? AND sender_id <> ? AND read_at IS NULL",
        [conversationId, role, me],
      );
      const messages = (await q(
        "SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY created_at, id",
        [conversationId],
      )) as Rows;
      // internal notes only visible to staff/admin
      const visible = (messages as Rows[number][]).filter((m) => !(m.is_internal && role === "parent"));
      return NextResponse.json({
        conversation: mapConv(conv),
        messages: visible.map(mapMsg),
        userRole: role,
        userName: user.name,
        userId: me,
      });
    }

    /* ================= admin audit + reports queue ================= */
    if (role === "admin" && mode === "audit") {
      const audit = (await q("SELECT * FROM chat_audit_log ORDER BY id DESC LIMIT 100")) as Rows;
      const reports = (await q("SELECT * FROM chat_reports ORDER BY id DESC LIMIT 50")) as Rows;
      const blocks = (await q("SELECT * FROM chat_blocks ORDER BY id DESC LIMIT 50")) as Rows;
      return NextResponse.json({
        audit: (audit as Rows[number][]).map(mapAudit),
        reports: (reports as Rows[number][]).map(mapReport),
        blocks: (blocks as Rows[number][]).map(mapBlock),
        userRole: role,
      });
    }

    /* ================= inbox ================= */
    const where: string[] = [];
    const values: unknown[] = [];
    if (role === "parent") {
      where.push("((creator_role = 'parent' AND creator_id = ?) OR (target_role = 'parent' AND target_id = ?))");
      values.push(me, me);
    } else if (role === "staff") {
      // A teacher is addressed through the staff directory id, but a thread
      // they start themselves is stored with their login id — both sides of
      // the conversation belong in their own inbox.
      where.push("((target_role = 'staff' AND target_id = ?) OR (creator_role = 'staff' AND creator_id = ?))");
      values.push(me, me);
    } else {
      // admin: all
      where.push("1 = 1");
    }
    if (mode === "internal") {
      where.push("is_internal = 1");
    } else {
      where.push("is_internal = 0");
    }
    const sql = `SELECT * FROM chat_conversations WHERE ${where.join(" AND ")} ORDER BY COALESCE(last_message_at, created_at) DESC, id DESC LIMIT 100`;
    const convs = (await q(sql, values)) as Rows;
    // unread counts
    const out = [];
    for (const c of convs as Rows[number][]) {
      const unread = (await q(
        "SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ? AND sender_role <> ? AND sender_id <> ? AND read_at IS NULL",
        [Number(c.id), role, me],
      )) as Rows;
      out.push({ ...mapConv(c), unread: Number((unread as Rows[number][])[0]?.n) || 0 });
    }
    // recipients the user may start a conversation with
    const recipients = await allowedRecipients(user);
    return NextResponse.json({
      conversations: out,
      recipients,
      userRole: role,
      userName: user.name,
      userId: me,
      mode,
    });
  } catch (err) {
    console.error("messages-chat GET failed", err);
    return NextResponse.json({ error: "Messages could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);
    const actor = user.name || user.email || "office";
    const role = user.role;
    const me = await participantId(user);

    /* ============ create conversation ============ */
    if (kind === "create") {
      const subject = text(body.subject, 160);
      if (!subject) return bad("A subject is required.");
      const targetRole = text(body.targetRole, 20);
      const targetId = Number(body.targetId) || 0;
      const studentId = Number(body.studentId) || null;
      const isInternal = body.isInternal ? 1 : 0;
      // The school office is the admin recipient with the sentinel id 0, so a
      // zero id is a valid target there — only other roles need a real id.
      if (!targetRole || (!targetId && targetRole !== "admin")) return bad("Select the recipient.");

      // permission + blocking checks
      if (role === "parent") {
        if (isInternal) return bad("Parents cannot create internal notes.");
        const allowed = await parentAllowedRecipients(me);
        if (!allowed.some((r) => r.role === targetRole && r.id === targetId)) {
          return bad("You may only message teachers assigned to your child or the school office.");
        }
      } else if (role === "staff") {
        if (targetRole === "parent") {
          // must be an assigned family
          const ok = await staffAssignedToParent(me, targetId);
          if (!ok) return bad("You may only message families assigned to you.");
        }
      }
      // block check
      if (await isBlocked(role, me, targetRole, targetId)) {
        return bad("You have blocked this contact (or they blocked you).");
      }
      const student = studentId ? await studentById(studentId) : null;

      const ins = (await q(
        `INSERT INTO chat_conversations
           (subject, scope, student_id, student_name, admission_no, creator_role, creator_id, creator_name,
            target_role, target_id, target_name, is_internal, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open')`,
        [subject, isInternal ? "internal-note" : (targetRole === "admin" ? "parent-office" : "parent-teacher"),
         studentId, student ? student.full_name : "", student ? student.admission_no : "",
         role, me, actor, targetRole, targetId, await nameFor(targetRole, targetId), isInternal],
      )) as unknown as { insertId: number };
      const convId = Number(ins.insertId);
      await audit(role, me, actor, "conversation created", convId, null, `${subject} -> ${targetRole}#${targetId}`);
      return NextResponse.json({ message: "Conversation created.", conversationId: convId });
    }

    /* ============ send message ============ */
    if (kind === "send") {
      const conversationId = Number(body.conversationId) || 0;
      const conv = await loadConversation(conversationId);
      if (!conv) return bad("That conversation no longer exists.");
      if (!canAccessConversation(conv, role, me)) return NextResponse.json({ error: "You are not a participant." }, { status: 403 });
      if (conv.status === "Archived") return bad("This conversation is archived — reopen it first.");
      const bodyText = text(String(body.body ?? ""), 4000);
      const attachment = typeof body.attachment === "string" && body.attachment.startsWith("data:") && body.attachment.length <= 2_700_000 ? body.attachment : null;
      const attachmentName = text(body.attachmentName, 160);
      if (!bodyText && !attachment) return bad("Write a message or attach a file.");
      // block check between sender and the other party
      const other = otherParty(conv, role, me);
      if (other && (await isBlocked(String(conv.creator_role), Number(conv.creator_id), other.role, other.id))) {
        return bad("Messaging is blocked with this contact.");
      }
      const msgIns = (await q(
        `INSERT INTO chat_messages (conversation_id, sender_role, sender_id, sender_name, body, attachment, attachment_name, delivered_at, is_internal)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [conversationId, role, me, actor, bodyText, attachment, attachmentName, conv.is_internal ? 1 : 0],
      )) as unknown as { insertId: number };
      await q("UPDATE chat_conversations SET last_message_at = NOW(), updated_at = NOW() WHERE id = ?", [conversationId]);
      await audit(role, me, actor, "message sent", conversationId, Number(msgIns.insertId), bodyText.slice(0, 80));
      return NextResponse.json({ message: "Message sent.", messageId: Number(msgIns.insertId) });
    }

    /* ============ resolve / archive / reopen ============ */
    if (kind === "resolve" || kind === "archive" || kind === "reopen") {
      const conversationId = Number(body.conversationId) || 0;
      const conv = await loadConversation(conversationId);
      if (!conv) return bad("That conversation no longer exists.");
      if (!canAccessConversation(conv, role, me)) return NextResponse.json({ error: "You are not a participant." }, { status: 403 });
      const next = kind === "resolve" ? "Resolved" : kind === "archive" ? "Archived" : "Open";
      await q("UPDATE chat_conversations SET status = ?, updated_at = NOW() WHERE id = ?", [next, conversationId]);
      await audit(role, me, actor, `conversation ${next.toLowerCase()}`, conversationId, null, "");
      return NextResponse.json({ message: `Conversation ${next.toLowerCase()}.` });
    }

    /* ============ block / unblock ============ */
    if (kind === "block") {
      const targetRole = text(body.targetRole, 20);
      const targetId = Number(body.targetId) || 0;
      const reason = text(body.reason, 255);
      if (!targetRole || !targetId) return bad("Select the contact to block.");
      await q(
        "INSERT INTO chat_blocks (blocker_role, blocker_id, blocked_role, blocked_id, reason) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE reason = VALUES(reason)",
        [role, me, targetRole, targetId, reason],
      );
      await audit(role, me, actor, "contact blocked", null, null, `${targetRole}#${targetId}`);
      return NextResponse.json({ message: "Contact blocked. They can no longer open new conversations with you." });
    }
    if (kind === "unblock") {
      const targetRole = text(body.targetRole, 20);
      const targetId = Number(body.targetId) || 0;
      await q("DELETE FROM chat_blocks WHERE blocker_role = ? AND blocker_id = ? AND blocked_role = ? AND blocked_id = ?", [role, me, targetRole, targetId]);
      await audit(role, me, actor, "contact unblocked", null, null, `${targetRole}#${targetId}`);
      return NextResponse.json({ message: "Contact unblocked." });
    }

    /* ============ report abuse ============ */
    if (kind === "report") {
      const messageId = Number(body.messageId) || 0;
      const conversationId = Number(body.conversationId) || 0;
      const reason = text(body.reason, 255);
      if (!reason) return bad("A reason is required to report a message.");
      const conv = await loadConversation(conversationId);
      if (!conv || !canAccessConversation(conv, role, me)) return NextResponse.json({ error: "You are not a participant." }, { status: 403 });
      await q(
        "INSERT INTO chat_reports (reporter_role, reporter_id, reporter_name, message_id, conversation_id, reason) VALUES (?, ?, ?, ?, ?, ?)",
        [role, me, actor, messageId, conversationId, reason],
      );
      await audit(role, me, actor, "message reported", conversationId, messageId, reason);
      return NextResponse.json({ message: "Report submitted — the school office will review it." });
    }

    /* ============ admin: review report ============ */
    if (kind === "review-report") {
      if (role !== "admin") return NextResponse.json({ error: "Only an administrator can review reports." }, { status: 403 });
      const reportId = Number(body.reportId) || 0;
      const decision = text(body.decision, 12);
      if (!["Reviewed", "Dismissed"].includes(decision)) return bad("Decision must be Reviewed or Dismissed.");
      const note = text(body.note, 255);
      await q("UPDATE chat_reports SET status = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?", [decision, actor, reportId]);
      await audit(role, me, actor, `report ${decision.toLowerCase()}`, null, null, `report #${reportId} ${note}`);
      return NextResponse.json({ message: `Report ${decision.toLowerCase()}.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("messages-chat POST failed", err);
    return NextResponse.json({ error: "The request could not be processed." }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

async function staffIdFor(email: string): Promise<number> {
  if (!email) return 0;
  const rows = (await q("SELECT id FROM staff WHERE email = ? LIMIT 1", [email])) as Rows;
  return Number((rows as Rows[number][])[0]?.id) || 0;
}

/**
 * Canonical participant id for the signed-in user.
 *
 * A teacher signs in with a `users` row but is addressed as a `staff`
 * directory row, and guardians sign in with a `parent_accounts` row. Mixing
 * the two id spaces silently hid conversations from their own participants,
 * so every role now resolves to the id that the other party sees.
 */
async function participantId(user: { id: number; role: string; name?: string; email?: string }): Promise<number> {
  if (user.role !== "staff") return user.id;
  const byEmail = await staffIdFor(user.email || "");
  if (byEmail) return byEmail;
  // Fall back to the directory name when the login email differs.
  const name = (user.name || "").trim();
  if (name) {
    const rows = (await q(
      "SELECT id FROM staff WHERE LOWER(CONCAT(first_name, ' ', last_name)) = LOWER(?) AND status = 'Active' LIMIT 1",
      [name],
    )) as Rows;
    const id = Number((rows as Rows[number][])[0]?.id) || 0;
    if (id) return id;
  }
  return user.id;
}

async function nameFor(role: string, id: number): Promise<string> {
  if (role === "admin") return "School Office";
  if (role === "staff") {
    const rows = (await q("SELECT first_name, last_name FROM staff WHERE id = ? LIMIT 1", [id])) as Rows;
    const r = (rows as Rows[number][])[0];
    return r ? `${r.first_name} ${r.last_name}`.trim() : "Teacher";
  }
  if (role === "parent") {
    const rows = (await q("SELECT full_name FROM parent_accounts WHERE id = ? LIMIT 1", [id])) as Rows;
    return String((rows as Rows[number][])[0]?.full_name || "Parent");
  }
  return "User";
}

async function studentById(id: number) {
  const rows = (await q("SELECT id, full_name, admission_no, grade, section FROM students WHERE id = ? LIMIT 1", [id])) as Rows;
  const r = (rows as Rows[number][])[0];
  if (!r) return null;
  return { id: Number(r.id), full_name: String(r.full_name), admission_no: String(r.admission_no), grade: String(r.grade), section: String(r.section) };
}

async function loadConversation(id: number) {
  const rows = (await q("SELECT * FROM chat_conversations WHERE id = ?", [id])) as Rows;
  return (rows as Rows[number][])[0] || null;
}

function canAccessConversation(conv: Record<string, unknown>, role: string, me: number) {
  if (role === "admin") return true;
  if (conv.is_internal && role === "parent") return false;
  const isCreator = conv.creator_role === role && Number(conv.creator_id) === me;
  const isTarget = conv.target_role === role && Number(conv.target_id) === me;
  return isCreator || isTarget;
}

function otherParty(conv: Record<string, unknown>, role: string, me: number) {
  if (conv.creator_role === role && Number(conv.creator_id) === me) {
    return { role: String(conv.target_role), id: Number(conv.target_id) };
  }
  return { role: String(conv.creator_role), id: Number(conv.creator_id) };
}

async function isBlocked(blockerRole: string, blockerId: number, blockedRole: string, blockedId: number) {
  const rows = (await q(
    "SELECT id FROM chat_blocks WHERE (blocker_role = ? AND blocker_id = ? AND blocked_role = ? AND blocked_id = ?) OR (blocker_role = ? AND blocker_id = ? AND blocked_role = ? AND blocked_id = ?)",
    [blockerRole, blockerId, blockedRole, blockedId, blockedRole, blockedId, blockerRole, blockerId],
  )) as Rows;
  return (rows as Rows[number][]).length > 0;
}

async function parentAllowedRecipients(parentId: number) {
  const children = (await q(
    `SELECT s.id, s.admission_no, s.full_name, s.grade, s.section
       FROM parent_student_links l JOIN students s ON s.admission_no = l.admission_no
      WHERE l.parent_id = ?`,
    [parentId],
  )) as Rows;
  const out: { role: string; id: number; name: string; label: string }[] = [];
  // school office
  out.push({ role: "admin", id: 0, name: "School Office", label: "School Office" });
  const seen = new Set<string>();
  for (const c of children as Rows[number][]) {
    const assigns = (await q(
      `SELECT DISTINCT st.id, st.first_name, st.last_name, sta.subject_name
         FROM staff_teaching_assignments sta
         JOIN staff st ON st.id = sta.staff_id
        WHERE sta.class_name = ? AND sta.section_name = ? AND sta.active = 1`,
      [String(c.grade), String(c.section || "")],
    )) as Rows;
    for (const a of assigns as Rows[number][]) {
      const key = `staff:${a.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        role: "staff",
        id: Number(a.id),
        name: `${a.first_name} ${a.last_name}`.trim(),
        label: `${a.first_name} ${a.last_name} — ${a.subject_name} (${c.grade} ${c.section})`,
      });
    }
  }
  // office admins (users with role admin) — use id 0 sentinel "School Office" already
  return out;
}

async function allowedRecipients(user: { id: number; role: string; email?: string }) {
  if (user.role === "parent") return parentAllowedRecipients(user.id);
  if (user.role === "staff") {
    // teachers can message parents of their assigned families
    const staffId = await staffIdFor(user.email || "");
    const rows = (await q(
      `SELECT DISTINCT p.id, p.full_name, s.admission_no, s.full_name AS student_name, s.grade, s.section
         FROM staff_teaching_assignments sta
         JOIN students s ON s.grade = sta.class_name AND s.section = sta.section_name
         JOIN parent_student_links l ON l.admission_no = s.admission_no
         JOIN parent_accounts p ON p.id = l.parent_id
        WHERE sta.staff_id = ? AND sta.active = 1`,
      [staffId],
    )) as Rows;
    return (rows as Rows[number][]).map((r) => ({
      role: "parent",
      id: Number(r.id),
      name: String(r.full_name),
      label: `${r.full_name} (parent of ${r.student_name} — ${r.grade} ${r.section})`,
    }));
  }
  // admin: list parents (limited) + staff
  const parents = (await q("SELECT id, full_name FROM parent_accounts WHERE status = 'Active' ORDER BY full_name LIMIT 200")) as Rows;
  const staff = (await q("SELECT id, first_name, last_name FROM staff WHERE status = 'Active' ORDER BY first_name LIMIT 200")) as Rows;
  return [
    ...(parents as Rows[number][]).map((r) => ({ role: "parent", id: Number(r.id), name: String(r.full_name), label: `Parent: ${r.full_name}` })),
    ...(staff as Rows[number][]).map((r) => ({ role: "staff", id: Number(r.id), name: `${r.first_name} ${r.last_name}`.trim(), label: `Staff: ${r.first_name} ${r.last_name}` })),
  ];
}

async function staffAssignedToParent(staffId: number, parentId: number) {
  const rows = (await q(
    `SELECT 1 FROM staff_teaching_assignments sta
       JOIN students s ON s.grade = sta.class_name AND s.section = sta.section_name
       JOIN parent_student_links l ON l.admission_no = s.admission_no
      WHERE sta.staff_id = ? AND l.parent_id = ? AND sta.active = 1 LIMIT 1`,
    [staffId, parentId],
  )) as Rows;
  return (rows as Rows[number][]).length > 0;
}

async function audit(role: string, me: number, name: string, action: string, convId: number | null, msgId: number | null, detail: string) {
  await q(
    "INSERT INTO chat_audit_log (actor_role, actor_id, actor_name, action, conversation_id, message_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [role, me, name || "office", action, convId, msgId, detail],
  );
}

function mapConv(c: Record<string, unknown>) {
  return {
    id: Number(c.id),
    subject: String(c.subject || ""),
    scope: String(c.scope || ""),
    studentId: c.student_id ? Number(c.student_id) : null,
    studentName: String(c.student_name || ""),
    admissionNo: String(c.admission_no || ""),
    creatorRole: String(c.creator_role),
    creatorId: Number(c.creator_id),
    creatorName: String(c.creator_name || ""),
    targetRole: String(c.target_role),
    targetId: Number(c.target_id),
    targetName: String(c.target_name || ""),
    isInternal: Boolean(c.is_internal),
    status: String(c.status),
    lastMessageAt: c.last_message_at ? String(c.last_message_at).slice(0, 19) : "",
    createdAt: String(c.created_at).slice(0, 19),
  };
}

function mapMsg(m: Record<string, unknown>) {
  return {
    id: Number(m.id),
    conversationId: Number(m.conversation_id),
    senderRole: String(m.sender_role),
    senderId: Number(m.sender_id),
    senderName: String(m.sender_name || ""),
    body: String(m.body || ""),
    attachment: m.attachment ? String(m.attachment) : "",
    attachmentName: String(m.attachment_name || ""),
    deliveredAt: m.delivered_at ? String(m.delivered_at).slice(0, 19) : "",
    readAt: m.read_at ? String(m.read_at).slice(0, 19) : "",
    isInternal: Boolean(m.is_internal),
    createdAt: String(m.created_at).slice(0, 19),
  };
}

function mapAudit(r: Record<string, unknown>) {
  return { id: Number(r.id), actorRole: String(r.actor_role), actorId: Number(r.actor_id), actorName: String(r.actor_name), action: String(r.action), conversationId: r.conversation_id ? Number(r.conversation_id) : null, messageId: r.message_id ? Number(r.message_id) : null, detail: String(r.detail || ""), createdAt: String(r.created_at).slice(0, 19) };
}

function mapReport(r: Record<string, unknown>) {
  return { id: Number(r.id), reporterRole: String(r.reporter_role), reporterId: Number(r.reporter_id), reporterName: String(r.reporter_name), messageId: Number(r.message_id), conversationId: Number(r.conversation_id), reason: String(r.reason), status: String(r.status), reviewedBy: String(r.reviewed_by), reviewedAt: r.reviewed_at ? String(r.reviewed_at).slice(0, 19) : "", createdAt: String(r.created_at).slice(0, 19) };
}

function mapBlock(r: Record<string, unknown>) {
  return { id: Number(r.id), blockerRole: String(r.blocker_role), blockerId: Number(r.blocker_id), blockedRole: String(r.blocked_role), blockedId: Number(r.blocked_id), reason: String(r.reason), createdAt: String(r.created_at).slice(0, 19) };
}
