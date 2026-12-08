import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/session";

/**
 * School noticeboard.
 *
 *   Draft -> Submitted -> Approved -> Published -> Archived
 *   Rejected returns to the drafter; any edit returns a notice to Draft.
 *
 * Publishing creates one inbox entry (`notifications`) per recipient in the audience.
 * Campus and class are honoured for parents; staff notices honour campus. Published
 * notices with an expiry date are archived automatically, and approved notices are
 * published on their publish date. Both run as a sweep on every read, guarded so a
 * notice can only publish or archive once.
 *
 * Visibility: Restricted notices reach only their audience. Public notices show on the
 * board to every signed-in user; they need the privacy confirmation (no student-private data).
 * Push notifications are not sent: there is no device registry.
 */

const ALL_CAMPUSES = "All Campuses";
const CATEGORIES = ["Academic", "Administrative", "Event", "Holiday", "Finance", "General"] as const;
const PRIORITIES = ["Low", "Normal", "High", "Urgent"] as const;
const AUDIENCES = ["Parents", "Staff", "Everyone"] as const;
const VISIBILITIES = ["Restricted", "Public"] as const;
const TABS: Record<string, string[]> = {
  Draft: ["Draft", "Rejected"],
  Approval: ["Submitted", "Approved"],
  "Published / Archive": ["Published", "Archived"],
};

type Row = Record<string, unknown>;
type Failure = { ok: false; error: string };
type Input = {
  title: string;
  body: string;
  category: string;
  priority: string;
  campus: string;
  audience: string;
  className: string;
  visibility: string;
  privacyAck: boolean;
  attachmentLink: string;
  publishOn: string;
  expiresOn: string;
  notifyInbox: boolean;
};

const NOTICE_COLUMNS = `n.id, n.notice_no, n.title, n.body, n.category, n.priority, n.campus, n.audience,
  n.class_name, n.visibility, n.privacy_ack, n.attachment_link,
  DATE_FORMAT(n.publish_on, '%Y-%m-%d') AS publish_on, DATE_FORMAT(n.expires_on, '%Y-%m-%d') AS expires_on,
  n.notify_inbox, n.status, n.status_note, n.revision_no, n.submitted_by, n.approved_by,
  DATE_FORMAT(n.published_at, '%d %b %Y, %H:%i') AS published_at,
  DATE_FORMAT(n.archived_at, '%d %b %Y') AS archived_at, n.recipient_count, n.created_by,
  DATE_FORMAT(n.updated_at, '%d %b %Y, %H:%i') AS updated_at`;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function pick<T extends string>(value: unknown, list: readonly T[]): T | null {
  return list.includes(value as T) ? (value as T) : null;
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isHttps(value: string) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function actorName(user: SessionUser) {
  return user.name || user.email;
}

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

async function validate(raw: Row): Promise<{ ok: true; value: Input } | Failure> {
  const fail = (error: string): Failure => ({ ok: false, error });
  const title = clean(raw.title, 160);
  if (!title) return fail("Enter a title.");
  const body = clean(raw.body, 2000);
  if (!body) return fail("Write the notice body.");
  const category = pick(raw.category, CATEGORIES);
  if (!category) return fail("Choose a category.");
  const priority = pick(raw.priority, PRIORITIES);
  if (!priority) return fail("Choose a priority.");
  const audience = pick(raw.audience, AUDIENCES);
  if (!audience) return fail("Choose an audience.");
  const visibility = pick(raw.visibility, VISIBILITIES);
  if (!visibility) return fail("Choose who can see the notice on the board.");

  const [campusRows] = await db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY name");
  const campuses = (campusRows as Row[]).map((r) => String(r.name));
  const campus = clean(raw.campus, 120) || ALL_CAMPUSES;
  if (campus !== ALL_CAMPUSES && !campuses.includes(campus)) return fail("Choose a campus.");

  let className = "";
  if (audience === "Parents") {
    className = clean(raw.className, 60);
    if (className) {
      const [classRows] = await db.query(
        "SELECT DISTINCT class_name FROM student_enrollments WHERE status = 'Active'",
      );
      const classes = (classRows as Row[]).map((r) => String(r.class_name));
      if (!classes.includes(className)) return fail("Choose a class from the list.");
    }
  }

  const privacyAck = raw.privacyAck === true;
  if (visibility === "Public" && !privacyAck) {
    return fail("Confirm the public notice has no student-private data.");
  }

  const attachmentLink = clean(raw.attachmentLink, 500);
  if (attachmentLink && !isHttps(attachmentLink)) return fail("The attachment link must be a full https:// address.");

  const publishOn = clean(raw.publishOn, 10);
  const expiresOn = clean(raw.expiresOn, 10);
  if (!isDate(publishOn)) return fail("Choose a valid publish date.");
  if (!isDate(expiresOn)) return fail("Choose a valid expiry date.");
  if (expiresOn < publishOn) return fail("The expiry date must be on or after the publish date.");
  if (expiresOn < today()) return fail("The expiry date has already passed.");

  return {
    ok: true,
    value: {
      title,
      body,
      category,
      priority,
      campus,
      audience,
      className,
      visibility,
      privacyAck: privacyAck && visibility === "Public",
      attachmentLink,
      publishOn,
      expiresOn,
      notifyInbox: raw.notifyInbox !== false,
    },
  };
}

function campusClause(campus: string, column: string) {
  if (!campus) return { sql: "", values: [] as string[] };
  return { sql: ` AND (${column} = ? OR ${column} = ?)`, values: [campus, ALL_CAMPUSES] };
}

function mapNotice(row: Row) {
  return {
    id: Number(row.id),
    noticeNo: String(row.notice_no),
    title: String(row.title),
    body: String(row.body ?? ""),
    category: String(row.category),
    priority: String(row.priority),
    campus: String(row.campus),
    audience: String(row.audience),
    className: String(row.class_name ?? ""),
    visibility: String(row.visibility),
    privacyAck: Number(row.privacy_ack) === 1,
    attachmentLink: row.attachment_link ? String(row.attachment_link) : "",
    publishOn: String(row.publish_on),
    expiresOn: String(row.expires_on),
    notifyInbox: Number(row.notify_inbox) === 1,
    status: String(row.status),
    statusNote: String(row.status_note ?? ""),
    revisionNo: Number(row.revision_no),
    submittedBy: row.submitted_by ? String(row.submitted_by) : "",
    approvedBy: row.approved_by ? String(row.approved_by) : "",
    publishedAt: row.published_at ? String(row.published_at) : "",
    archivedAt: row.archived_at ? String(row.archived_at) : "",
    recipientCount: Number(row.recipient_count),
    createdBy: String(row.created_by),
    updatedAt: String(row.updated_at),
  };
}

async function newNoticeNo(): Promise<string> {
  const stamp = today().replaceAll("-", "");
  for (let attempt = 0; attempt < 5; attempt++) {
    const noticeNo = `NTC-${stamp}-${randomBytes(2).toString("hex").toUpperCase()}`;
    const [rows] = await db.query("SELECT id FROM school_notices WHERE notice_no = ?", [noticeNo]);
    if ((rows as Row[]).length === 0) return noticeNo;
  }
  throw new Error("Could not allocate a notice number.");
}

type Queryable = { query(sql: string, values?: unknown[]): Promise<unknown> };

/** Snapshot the notice's current state into the history table. */
async function recordHistory(conn: Queryable, id: number, action: string, status: string, actor: string, note = "") {
  await conn.query(
    `INSERT INTO school_notice_history (notice_id, revision_no, action, status_after, title, body, actor, note)
     SELECT id, revision_no, ?, ?, title, body, ?, ? FROM school_notices WHERE id = ?`,
    [action, status, actor, note.slice(0, 255), id],
  );
}

/** Recipients for a published notice's inbox entries: `[role, id]` pairs. */
async function inboxRecipients(conn: PoolConnection, notice: Row): Promise<{ role: string; id: number }[]> {
  const audience = String(notice.audience);
  const campus = String(notice.campus);
  const className = String(notice.class_name ?? "");
  const recipients: { role: string; id: number }[] = [];

  if (audience === "Parents" || audience === "Everyone") {
    const values: (string | number)[] = [];
    let where = `pa.status = 'Active' AND e.status = 'Active'
      AND e.id = (SELECT MAX(x.id) FROM student_enrollments x WHERE x.admission_no = e.admission_no)`;
    if (campus !== ALL_CAMPUSES) { where += " AND e.campus = ?"; values.push(campus); }
    if (className) { where += " AND e.class_name = ?"; values.push(className); }
    const [rows] = await conn.query(
      `SELECT DISTINCT pa.id FROM parent_student_links l
       JOIN parent_accounts pa ON pa.id = l.parent_id
       JOIN student_enrollments e ON e.admission_no = l.admission_no
       WHERE ${where}`,
      values,
    );
    for (const r of rows as Row[]) recipients.push({ role: "parent", id: Number(r.id) });
  }

  if (audience === "Staff" || audience === "Everyone") {
    /*
     * A staff inbox belongs to a `users` row with role='staff'. Staff who are in the
     * directory are matched by email, so a campus notice reaches the staff of that
     * campus. Staff logins without a directory record have no campus to filter on,
     * so they are included only for a notice that targets every campus; a
     * campus-specific notice is never pushed to them.
     */
    const values: string[] = [];
    const campusClause = campus !== ALL_CAMPUSES ? " AND st.campus = ?" : "";
    if (campus !== ALL_CAMPUSES) values.push(campus);
    const orphanClause =
      campus === ALL_CAMPUSES
        ? "OR NOT EXISTS (SELECT 1 FROM staff st2 WHERE LOWER(st2.email) = LOWER(u.email))"
        : "";
    const [rows] = await conn.query(
      `SELECT DISTINCT u.id FROM users u
       WHERE u.role = 'staff' AND (
         EXISTS (SELECT 1 FROM staff st WHERE LOWER(st.email) = LOWER(u.email)
                 AND st.status IN ('Probation', 'Active', 'On Leave')${campusClause})
         ${orphanClause}
       )`,
      values,
    );
    for (const r of rows as Row[]) recipients.push({ role: "staff", id: Number(r.id) });
  }

  return recipients;
}

/**
 * Publish an approved notice. Returns the inbox recipient count, or null when the
 * notice was not in an approved state (another request published it first).
 */
async function publishNotice(id: number, actor: string, action: "Published" | "Auto-published"): Promise<number | null> {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [updated] = await conn.query<ResultSetHeader>(
      `UPDATE school_notices SET status = 'Published', published_at = NOW(), status_note = ''
       WHERE id = ? AND status = 'Approved' AND expires_on >= CURDATE()`,
      [id],
    );
    if (updated.affectedRows !== 1) {
      await conn.rollback();
      return null;
    }
    const [noticeRows] = await conn.query("SELECT * FROM school_notices WHERE id = ?", [id]);
    const notice = (noticeRows as Row[])[0];
    let recipients = 0;
    if (Number(notice.notify_inbox) === 1) {
      const targets = await inboxRecipients(conn, notice);
      const body = String(notice.body);
      for (const target of targets) {
        const [note] = await conn.query<ResultSetHeader>(
          `INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link)
           VALUES (?, ?, 'Notice', ?, ?, '/school-noticeboard')`,
          [target.role, target.id, String(notice.title), body],
        );
        await conn.query(
          `INSERT INTO notification_deliveries (notification_id, channel, status, detail)
           VALUES (?, 'InApp', 'Sent', 'Inbox entry created')`,
          [note.insertId],
        );
      }
      recipients = targets.length;
    }
    await conn.query("UPDATE school_notices SET recipient_count = ? WHERE id = ?", [recipients, id]);
    await recordHistory(conn, id, action, "Published", actor, `Inbox entries: ${recipients}`);
    await conn.commit();
    return recipients;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

/** Auto-archive expired notices and auto-publish approved notices that are due. */
async function sweep() {
  const [expired] = await db.query(
    "SELECT id, status FROM school_notices WHERE status IN ('Published', 'Approved') AND expires_on < CURDATE()",
  );
  for (const row of expired as Row[]) {
    const from = String(row.status);
    const note = from === "Approved" ? "Expired before publishing" : "Expired";
    const [result] = await db.query<ResultSetHeader>(
      "UPDATE school_notices SET status = 'Archived', archived_at = NOW(), status_note = ? WHERE id = ? AND status = ?",
      [note, Number(row.id), from],
    );
    if (result.affectedRows === 1) await recordHistory(db, Number(row.id), "Auto-archived", "Archived", "System", note);
  }

  const [due] = await db.query(
    "SELECT id FROM school_notices WHERE status = 'Approved' AND publish_on <= CURDATE() AND expires_on >= CURDATE()",
  );
  for (const row of due as Row[]) {
    await publishNotice(Number(row.id), "System", "Auto-published");
  }
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  try {
    await sweep();
    const url = new URL(request.url);
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);

    const historyId = Number(url.searchParams.get("history"));
    if (historyId) {
      if (!isAdmin) return json({ error: "Only administrators can view notice history." }, 403);
      const [rows] = await db.query(
        `SELECT action, status_after, revision_no, title, actor, note,
                DATE_FORMAT(created_at, '%d %b %Y, %H:%i') AS created_at
         FROM school_notice_history WHERE notice_id = ? ORDER BY id DESC LIMIT 60`,
        [historyId],
      );
      return json({
        history: (rows as Row[]).map((r) => ({
          action: String(r.action),
          statusAfter: String(r.status_after),
          revisionNo: Number(r.revision_no),
          title: String(r.title),
          actor: String(r.actor),
          note: String(r.note ?? ""),
          at: String(r.created_at),
        })),
      });
    }

    const [campusRows] = await db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY name");
    const [classRows] = await db.query(
      "SELECT DISTINCT class_name FROM student_enrollments WHERE status = 'Active' ORDER BY class_name",
    );
    const campuses = [ALL_CAMPUSES, ...(campusRows as Row[]).map((r) => String(r.name))];
    const classes = (classRows as Row[]).map((r) => String(r.class_name));

    if (!isAdmin) {
      const audience = user.role === "parent" ? "Parents" : user.role === "staff" ? "Staff" : "";
      const scope = campusClause(campus, "n.campus");
      const [rows] = await db.query(
        `SELECT ${NOTICE_COLUMNS} FROM school_notices n
         WHERE n.status = 'Published'
           AND (n.visibility = 'Public' OR n.audience = 'Everyone' OR n.audience = ?)
           AND (n.class_name = '' OR n.visibility = 'Public')${scope.sql}
         ORDER BY n.published_at DESC, n.id DESC LIMIT 100`,
        [audience, ...scope.values],
      );
      return json({
        canEdit: false,
        role: user.role,
        campus,
        campuses,
        classes,
        notices: (rows as Row[]).map(mapNotice),
      });
    }

    const tab = url.searchParams.get("tab") ?? "Draft";
    const statuses = TABS[tab] ?? TABS.Draft;
    const search = clean(url.searchParams.get("q"), 80);
    const scope = campusClause(campus, "n.campus");
    let where = `n.status IN (${statuses.map(() => "?").join(", ")})${scope.sql}`;
    const values: (string | number)[] = [...statuses, ...scope.values];
    if (search) {
      where += " AND (n.title LIKE ? OR n.notice_no LIKE ?)";
      values.push(`%${search}%`, `%${search}%`);
    }
    const [rows] = await db.query(
      `SELECT ${NOTICE_COLUMNS} FROM school_notices n WHERE ${where} ORDER BY n.updated_at DESC, n.id DESC LIMIT 200`,
      values,
    );

    const [countRows] = await db.query(
      `SELECT n.status, COUNT(*) AS total FROM school_notices n WHERE 1 = 1${scope.sql} GROUP BY n.status`,
      scope.values,
    );
    const counts: Record<string, number> = {};
    for (const r of countRows as Row[]) counts[String(r.status)] = Number(r.total);
    const stats = {
      drafts: (counts.Draft ?? 0) + (counts.Rejected ?? 0),
      awaitingReview: counts.Submitted ?? 0,
      approved: counts.Approved ?? 0,
      live: counts.Published ?? 0,
      archived: counts.Archived ?? 0,
    };

    return json({
      canEdit: true,
      role: user.role,
      campus,
      campuses,
      classes,
      tabs: Object.keys(TABS),
      options: { categories: CATEGORIES, priorities: PRIORITIES, audiences: AUDIENCES, visibilities: VISIBILITIES },
      stats,
      notices: (rows as Row[]).map(mapNotice),
    });
  } catch (error) {
    console.error("School noticeboard load failed", error);
    return json({ error: "School noticeboard could not complete this request." }, 500);
  }
}

async function save(raw: Row, actor: string) {
  const parsed = await validate(raw);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const v = parsed.value;
  const id = Number(raw.id) || 0;
  const attachment = v.attachmentLink || null;

  if (!id) {
    const noticeNo = await newNoticeNo();
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [result] = await conn.query<ResultSetHeader>(
        `INSERT INTO school_notices
           (notice_no, title, body, category, priority, campus, audience, class_name, visibility, privacy_ack,
            attachment_link, publish_on, expires_on, notify_inbox, status, revision_no, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', 1, ?)`,
        [noticeNo, v.title, v.body, v.category, v.priority, v.campus, v.audience, v.className, v.visibility,
          v.privacyAck ? 1 : 0, attachment, v.publishOn, v.expiresOn, v.notifyInbox ? 1 : 0, actor],
      );
      await recordHistory(conn, result.insertId, "Created", "Draft", actor);
      await conn.commit();
      return json({ ok: true, id: result.insertId, noticeNo, message: "Draft saved." });
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
  }

  const [rows] = await db.query("SELECT status FROM school_notices WHERE id = ?", [id]);
  const current = (rows as Row[])[0];
  if (!current) return json({ error: "Choose a valid notice." }, 404);
  const from = String(current.status);
  if (from === "Published" || from === "Archived") {
    return json({ error: "Published and archived notices cannot be edited. Archive it and create a new notice for the correction." }, 409);
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE school_notices SET title = ?, body = ?, category = ?, priority = ?, campus = ?, audience = ?,
         class_name = ?, visibility = ?, privacy_ack = ?, attachment_link = ?, publish_on = ?, expires_on = ?,
         notify_inbox = ?, status = 'Draft', status_note = '', submitted_by = NULL, approved_by = NULL,
         revision_no = revision_no + 1
       WHERE id = ? AND status = ?`,
      [v.title, v.body, v.category, v.priority, v.campus, v.audience, v.className, v.visibility,
        v.privacyAck ? 1 : 0, attachment, v.publishOn, v.expiresOn, v.notifyInbox ? 1 : 0, id, from],
    );
    if (result.affectedRows !== 1) {
      await conn.rollback();
      return json({ error: "This notice changed while you were editing. Refresh and try again." }, 409);
    }
    const note = from === "Draft" ? "Draft updated" : `Returned to draft from ${from.toLowerCase()}`;
    await recordHistory(conn, id, "Edited", "Draft", actor, note);
    await conn.commit();
    return json({ ok: true, id, message: from === "Draft" ? "Draft saved." : "Saved. The notice is back in draft and needs review again." });
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

/** Apply one workflow transition guarded by the status it must start from. */
async function transition(
  id: number,
  from: string[],
  to: string,
  sql: string,
  params: (string | number)[],
  actor: string,
  action: string,
  note = "",
) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [result] = await conn.query<ResultSetHeader>(
      `${sql} WHERE id = ? AND status IN (${from.map(() => "?").join(", ")})`,
      [...params, id, ...from],
    );
    if (result.affectedRows !== 1) {
      await conn.rollback();
      return null;
    }
    await recordHistory(conn, id, action, to, actor, note);
    await conn.commit();
    return true;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

const STALE = { error: "This notice is no longer in that state. Refresh and try again." };

async function workflow(raw: Row, action: string, actor: string) {
  const id = Number(raw.id) || 0;
  if (!id) return json({ error: "Choose a valid notice." }, 404);

  if (action === "submit") {
    const [rows] = await db.query("SELECT DATE_FORMAT(expires_on, '%Y-%m-%d') AS expiry FROM school_notices WHERE id = ?", [id]);
    if (!(rows as Row[])[0]) return json({ error: "Choose a valid notice." }, 404);
    if (String((rows as Row[])[0].expiry) < today()) {
      return json({ error: "The expiry date has passed. Edit the dates before submitting." }, 400);
    }
    const ok = await transition(id, ["Draft", "Rejected"], "Submitted",
      "UPDATE school_notices SET status = 'Submitted', submitted_by = ?, status_note = '', approved_by = NULL",
      [actor], actor, "Submitted");
    return ok ? json({ ok: true, message: "Submitted for review." }) : json(STALE, 409);
  }

  if (action === "approve") {
    const ok = await transition(id, ["Submitted"], "Approved",
      "UPDATE school_notices SET status = 'Approved', approved_by = ?, status_note = ''",
      [actor], actor, "Approved");
    return ok ? json({ ok: true, message: "Approved. It publishes on its publish date, or use Publish now." }) : json(STALE, 409);
  }

  if (action === "reject") {
    const reason = clean(raw.reason, 255);
    if (!reason) return json({ error: "Write a reason for the drafter." }, 400);
    const ok = await transition(id, ["Submitted"], "Rejected",
      "UPDATE school_notices SET status = 'Rejected', status_note = ?, approved_by = NULL",
      [reason], actor, "Rejected", reason);
    return ok ? json({ ok: true, message: "Returned to the drafter." }) : json(STALE, 409);
  }

  if (action === "publish") {
    const recipients = await publishNotice(id, actor, "Published");
    if (recipients === null) return json(STALE, 409);
    return json({ ok: true, recipients, message: `Published. Inbox entries created: ${recipients}.` });
  }

  if (action === "archive") {
    const ok = await transition(id, ["Published"], "Archived",
      "UPDATE school_notices SET status = 'Archived', archived_at = NOW(), status_note = ''",
      [], actor, "Archived");
    return ok ? json({ ok: true, message: "Archived. The notice is no longer on the board." }) : json(STALE, 409);
  }

  return json({ error: "Choose a valid action." }, 400);
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can change notices." }, 403);

  let raw: Row;
  try {
    raw = (await request.json()) as Row;
  } catch {
    return json({ error: "Send a valid request." }, 400);
  }
  const action = clean(raw.action, 20);
  const actor = actorName(user);

  try {
    if (action === "save") return await save(raw, actor);
    return await workflow(raw, action, actor);
  } catch (error) {
    console.error("School noticeboard action failed", error);
    return json({ error: "School noticeboard could not complete this request." }, 500);
  }
}
