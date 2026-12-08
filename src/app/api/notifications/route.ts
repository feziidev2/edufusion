import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { text } from "@/lib/fee-rules";

/**
 * Notifications — unified personal inbox (PRD).
 *
 *   "Unified personal inbox: admission, fees, homework, leave, tasks aur
 *    results events with timestamp/unread state > click authorized record >
 *    Mark Read/Mark All Read > channel preferences. In-app event ek ho,
 *    SMS/WhatsApp/push attempts uske delivery records hon. Menu notification
 *    count logged-in user's unread events ho; broadcast global count nahi."
 *
 * Contract:
 *  - One in-app event per user (notifications table) plus delivery records
 *    (notification_deliveries) for SMS/WhatsApp/Push/Email attempts.
 *  - The inbox also surfaces events already produced by other modules
 *    (task_notifications, fee_payment_notifications, admission events,
 *    leave decisions) so the user sees them in one place — read state is
 *    tracked in notification_reads (source + source_id) so those tables are
 *    never mutated.
 *  - Counts are per-logged-in-user only (never a global broadcast count).
 *  - Channel preferences (notification_preferences) are stored per user;
 *    every producer that attempts a real SMS/WhatsApp relay re-checks them
 *    before dispatch, so turning a channel off here suppresses those sends.
 *  - Creating notifications is an administrator action; a signed-in parent
 *    or staff member can never write into someone else's inbox.
 */

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([r]) => r as Rows);

type InboxItem = {
  key: string; // source:sourceId
  source: string;
  sourceId: number;
  eventType: string;
  title: string;
  body: string;
  link: string;
  createdAt: string;
  read: boolean;
  channels: { channel: string; status: string }[];
};

type SessionLike = { role: string; id: number };

/** Collects every inbox item visible to this user. Shared by GET and mark-all-read. */
async function gatherItems(user: SessionLike): Promise<InboxItem[]> {
  const role = user.role;
  const items: InboxItem[] = [];

  /* ---------- unified in-app events (notifications) ---------- */
  const unified = (await q(
    "SELECT * FROM notifications WHERE recipient_role = ? AND recipient_id = ? ORDER BY created_at DESC LIMIT 100",
    [role, user.id],
  )) as Rows;
  const unifiedDeliveries = new Map<number, { channel: string; status: string }[]>();
  if ((unified as Rows[number][]).length) {
    const ids = (unified as Rows[number][]).map((n) => Number(n.id));
    const delivs = (await q(
      `SELECT notification_id, channel, status FROM notification_deliveries WHERE notification_id IN (${ids.map(() => "?").join(",")})`,
      ids,
    )) as Rows;
    for (const d of delivs as Rows[number][]) {
      const list = unifiedDeliveries.get(Number(d.notification_id)) ?? [];
      list.push({ channel: String(d.channel), status: String(d.status) });
      unifiedDeliveries.set(Number(d.notification_id), list);
    }
  }
  for (const n of unified as Rows[number][]) {
    items.push({
      key: `notifications:${n.id}`,
      source: "notifications",
      sourceId: Number(n.id),
      eventType: String(n.event_type),
      title: String(n.title),
      body: String(n.body || ""),
      link: String(n.link || ""),
      createdAt: String(n.created_at).slice(0, 19),
      read: Boolean(n.read_at),
      channels: unifiedDeliveries.get(Number(n.id)) || [{ channel: "InApp", status: "Sent" }],
    });
  }

  /* ---------- task notifications (staff/admin assignees) ---------- */
  if (role === "admin" || role === "staff") {
    const tn = (await q(
      `SELECT tn.id, tn.notification_type, tn.message, tn.read_at, tn.created_at, t.title, t.id AS task_id
         FROM task_notifications tn JOIN tasks t ON t.id = tn.task_id
        WHERE tn.user_id = ? ORDER BY tn.created_at DESC LIMIT 100`,
      [user.id],
    )) as Rows;
    const readSet = await readSetFor(user, "task");
    for (const r of tn as Rows[number][]) {
      items.push({
        key: `task:${r.id}`,
        source: "task",
        sourceId: Number(r.id),
        eventType: "Task",
        title: String(r.title || "Task update"),
        body: String(r.message),
        link: `/task-management?taskId=${r.task_id}`,
        createdAt: String(r.created_at).slice(0, 19),
        read: Boolean(r.read_at) || readSet.has(Number(r.id)),
        channels: [{ channel: "InApp", status: "Sent" }],
      });
    }
  }

  /* ---------- fee payment notifications (parents) ---------- */
  if (role === "parent") {
    /*
     * Older fee producers saved parent_account_id as NULL; the receipt still
     * names the student, so those rows are attributed through the receipt's
     * admission number and this parent's guardian links. Producers now write
     * parent_account_id directly, which this first branch picks up.
     */
    const fn = (await q(
      `SELECT f.id, f.channel, f.message, f.status, f.created_at
         FROM fee_payment_notifications f
         LEFT JOIN fee_receipts r ON r.id = f.receipt_id
        WHERE f.parent_account_id = ?
           OR (f.parent_account_id IS NULL AND f.receipt_id > 0
               AND r.admission_no IN (SELECT admission_no FROM parent_student_links WHERE parent_id = ?))
        ORDER BY f.created_at DESC LIMIT 100`,
      [user.id, user.id],
    )) as Rows;
    const readSet = await readSetFor(user, "fee");
    for (const r of fn as Rows[number][]) {
      items.push({
        key: `fee:${r.id}`,
        source: "fee",
        sourceId: Number(r.id),
        eventType: "Fee",
        title: "Fee update",
        body: String(r.message),
        link: "/accounting/print-fee-vouchers/student-vouchers",
        createdAt: String(r.created_at).slice(0, 19),
        read: readSet.has(Number(r.id)),
        channels: [{ channel: String(r.channel), status: String(r.status) }],
      });
    }
  }

  /* ---------- leave decisions (parents) ---------- */
  if (role === "parent") {
    const children = (await q(
      "SELECT admission_no FROM parent_student_links WHERE parent_id = ?",
      [user.id],
    )) as Rows;
    const admissionNos = (children as Rows[number][]).map((c) => String(c.admission_no));
    if (admissionNos.length) {
      const leaves = (await q(
        `SELECT al.id, al.person_name, al.leave_type, al.from_date, al.to_date, al.status, al.approved_by, al.decision_note, al.created_at
           FROM attendance_leaves al JOIN students s ON s.id = al.person_id
          WHERE al.person_type = 'Student' AND s.admission_no IN (${admissionNos.map(() => "?").join(",")})
            AND al.status IN ('Approved','Rejected') ORDER BY al.created_at DESC LIMIT 50`,
        admissionNos,
      )) as Rows;
      const readSet = await readSetFor(user, "leave");
      for (const r of leaves as Rows[number][]) {
        items.push({
          key: `leave:${r.id}`,
          source: "leave",
          sourceId: Number(r.id),
          eventType: "Leave",
          title: `Leave ${String(r.status).toLowerCase()}`,
          body: `${r.person_name} — ${r.leave_type} (${String(r.from_date).slice(0, 10)} to ${String(r.to_date).slice(0, 10)})${r.decision_note ? ` · ${r.decision_note}` : ""}`,
          link: "/attendance-and-analytics",
          createdAt: String(r.created_at).slice(0, 19),
          read: readSet.has(Number(r.id)),
          channels: [{ channel: "InApp", status: "Sent" }],
        });
      }
    }
  }

  /* ---------- admission request status (admin queue) ---------- */
  if (role === "admin") {
    const ar = (await q(
      "SELECT id, request_no, student_name, status, updated_at FROM admission_requests ORDER BY updated_at DESC LIMIT 50",
    )) as Rows;
    const readSet = await readSetFor(user, "admission");
    for (const r of ar as Rows[number][]) {
      items.push({
        key: `admission:${r.id}`,
        source: "admission",
        sourceId: Number(r.id),
        eventType: "Admission",
        title: `Admission request ${r.request_no}`,
        body: `${r.student_name} — ${r.status}`,
        link: "/admissions/requests",
        createdAt: String(r.updated_at).slice(0, 19),
        read: readSet.has(Number(r.id)),
        channels: [{ channel: "InApp", status: "Sent" }],
      });
    }
  }

  /* sort by created_at desc */
  items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return items;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const role = user.role;
    const mode = pickQuery(query, "mode") || "inbox"; // inbox | count | preferences
    const items = await gatherItems(user);

    /* ---------- channel preferences ---------- */
    const prefs = (await q(
      "SELECT channel, enabled FROM notification_preferences WHERE user_role = ? AND user_id = ?",
      [role, user.id],
    )) as Rows;
    const preferences = ["InApp", "SMS", "WhatsApp", "Push", "Email"].map((ch) => ({
      channel: ch,
      enabled: prefs.find((p) => String(p.channel) === ch) ? Boolean((prefs.find((p) => String(p.channel) === ch) as Rows[number]).enabled) : ch === "InApp",
    }));

    /* ---------- unread count ---------- */
    const unreadCount = items.filter((i) => !i.read).length;

    if (mode === "count") {
      return NextResponse.json({ unreadCount, userRole: role });
    }
    if (mode === "preferences") {
      return NextResponse.json({ preferences, userRole: role });
    }
    return NextResponse.json({ items, unreadCount, preferences, userRole: role, userName: user.name });
  } catch (err) {
    console.error("notifications GET failed", err);
    return NextResponse.json({ error: "Notifications could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);
    const role = user.role;

    /* ============ mark one read ============ */
    if (kind === "mark-read") {
      const source = text(body.source, 40);
      const sourceId = Number(body.sourceId) || 0;
      if (source === "notifications") {
        await q("UPDATE notifications SET read_at = NOW() WHERE id = ? AND recipient_role = ? AND recipient_id = ?", [sourceId, role, user.id]);
      } else {
        await q(
          "INSERT INTO notification_reads (user_role, user_id, source, source_id) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE read_at = read_at",
          [role, user.id, source, sourceId],
        );
      }
      return NextResponse.json({ message: "Marked as read." });
    }

    /* ============ mark all read ============ */
    if (kind === "mark-all-read") {
      /*
       * Marking everything read must cover every source the inbox actually
       * shows: the user's own notifications rows plus the aggregated sources
       * whose read state lives in notification_reads. Anything still unread
       * after this call is a genuine bug, so the read rows are written from
       * the same gatherItems() view that GET renders.
       */
      await q("UPDATE notifications SET read_at = NOW() WHERE recipient_role = ? AND recipient_id = ? AND read_at IS NULL", [role, user.id]);
      const items = await gatherItems(user);
      const unread = items.filter((i) => i.source !== "notifications" && !i.read);
      if (unread.length) {
        await q(
          "INSERT IGNORE INTO notification_reads (user_role, user_id, source, source_id) VALUES " +
            unread.map(() => "(?, ?, ?, ?)").join(", "),
          unread.flatMap((i) => [role, user.id, i.source, i.sourceId]),
        );
      }
      return NextResponse.json({ message: unread.length ? `All notifications marked as read (${unread.length + 1} events).` : "All notifications marked as read." });
    }

    /* ============ create (administrator broadcast) ============ */
    if (kind === "create") {
      // Writing into another user's inbox is an admin action; a parent or
      // staff session can never address a recipient they choose.
      if (role !== "admin") {
        return NextResponse.json({ error: "Only an administrator can create notifications." }, { status: 403 });
      }
      const recipientRole = text(body.recipientRole, 20) || role;
      if (!["admin", "staff", "parent"].includes(recipientRole)) return bad("Choose a valid recipient role.");
      const recipientId = Number(body.recipientId) || 0;
      if (recipientId < 1) return bad("Choose a valid recipient.");
      const eventType = text(body.eventType, 40) || "General";
      const title = text(body.title, 160);
      const bodyText = text(body.body, 2000);
      const link = text(body.link, 255);
      if (!title) return bad("A title is required.");
      const ins = (await q(
        "INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link) VALUES (?, ?, ?, ?, ?, ?)",
        [recipientRole, recipientId, eventType, title, bodyText, link],
      )) as unknown as { insertId: number };
      const channels = Array.isArray(body.channels) ? (body.channels as string[]) : ["InApp"];
      const safeChannels = channels.filter((ch) => ["InApp", "SMS", "WhatsApp", "Push", "Email"].includes(String(ch)));
      const list = safeChannels.length ? safeChannels : ["InApp"];
      for (const ch of list) {
        // InApp always lands (this row is the inbox entry); other channels are
        // honest delivery records — queued until a configured relay accepts them.
        await q(
          "INSERT INTO notification_deliveries (notification_id, channel, status, detail) VALUES (?, ?, ?, ?)",
          [Number(ins.insertId), ch, ch === "InApp" ? "Sent" : "Queued", ch === "InApp" ? "Inbox entry created" : "Waiting for a configured provider"],
        );
      }
      return NextResponse.json({ message: `Notification delivered to ${recipientRole} #${recipientId}'s inbox.`, id: Number(ins.insertId) });
    }

    /* ============ channel preferences ============ */
    if (kind === "preferences") {
      const channel = text(body.channel, 20);
      const enabled = body.enabled ? 1 : 0;
      if (!["InApp", "SMS", "WhatsApp", "Push", "Email"].includes(channel)) return bad("Unknown channel.");
      if (channel === "InApp" && !enabled) return bad("The in-app inbox channel cannot be turned off.");
      await q(
        "INSERT INTO notification_preferences (user_role, user_id, channel, enabled) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled)",
        [role, user.id, channel, enabled],
      );
      return NextResponse.json({ message: `Preference updated: ${channel} ${enabled ? "on" : "off"}.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("notifications POST failed", err);
    return NextResponse.json({ error: "The request could not be processed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

async function readSetFor(user: SessionLike, source: string) {
  const rows = (await q(
    "SELECT source_id FROM notification_reads WHERE user_role = ? AND user_id = ? AND source = ?",
    [user.role, user.id, source],
  )) as Rows;
  return new Set((rows as Rows[number][]).map((r) => Number(r.source_id)));
}
