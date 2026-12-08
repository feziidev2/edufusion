import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";

const STATUSES = [
  "Open",
  "In Progress",
  "Submitted for Review",
  "Completed",
  "Reopened",
  "Cancelled",
] as const;
const PRIORITIES = ["Low", "Medium", "High", "Urgent"] as const;
const text = (v: unknown, max = 255) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";
const oneOf = (v: unknown, list: readonly string[], fallback: string) =>
  list.includes(String(v)) ? String(v) : fallback;
const dateTime = (v: unknown) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text(v, 16))
    ? text(v, 16).replace("T", " ") + ":00"
    : null;
const incomplete = "('Open','In Progress','Submitted for Review','Reopened')";
type Assignee = { userId: number | null; staffId: number | null; name: string };
async function resolveAssignee(
  conn: Awaited<ReturnType<typeof db.getConnection>>,
  body: Record<string, unknown>,
  campus: string,
): Promise<Assignee | null> {
  const staffId = Number(body.assigneeStaffId || 0);
  const userId = Number(body.assigneeUserId || 0);
  if (staffId > 0 && userId > 0) return null;
  if (Number.isInteger(staffId) && staffId > 0) {
    const [rows] = await conn.query(
      `SELECT s.id, CONCAT_WS(' ',s.first_name,s.last_name) AS name,u.id AS userId
       FROM staff s LEFT JOIN users u ON LOWER(u.email)=LOWER(s.email)
       WHERE s.id=? AND s.campus=? AND s.status IN ('Active','Probation','On Leave')
       AND NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.record_type='staff' AND rb.record_id=s.id AND rb.restored_at IS NULL)
       LIMIT 1`,
      [staffId, campus],
    );
    const row = (rows as { id: number; name: string; userId: number | null }[])[0];
    return row ? { staffId: row.id, userId: row.userId, name: row.name } : null;
  }
  if (Number.isInteger(userId) && userId > 0) {
    const [rows] = await conn.query("SELECT id,name FROM users WHERE id=? AND role IN ('admin','staff') LIMIT 1", [userId]);
    const row = (rows as { id: number; name: string }[])[0];
    return row ? { staffId: null, userId: row.id, name: row.name } : null;
  }
  return null;
}
function attachment(v: unknown) {
  if (!v || typeof v !== "object") return null;
  const row = v as Record<string, unknown>;
  const raw = text(row.dataUrl, 5_000_000);
  const match = raw.match(/^data:([\w.+/-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const data = Buffer.from(match[2], "base64");
  return data.length && data.length <= 3_000_000
    ? {
        filename: text(row.filename, 200) || "attachment",
        mime: match[1],
        data,
      }
    : null;
}
async function nextNo(conn: Awaited<ReturnType<typeof db.getConnection>>) {
  const year = new Date().getFullYear();
  const [rows] = await conn.query(
    "SELECT task_no AS no FROM tasks WHERE task_no LIKE ? ORDER BY task_no DESC LIMIT 1",
    [`TSK-${year}-%`],
  );
  const n = (rows as { no?: string }[])[0]?.no?.match(/(\d+)$/)?.[1];
  return `TSK-${year}-${String(Number(n ?? 0) + 1).padStart(4, "0")}`;
}
async function details(taskId: number) {
  const [checklist, comments, files, events] = await Promise.all([
    db
      .query(
        "SELECT id, label, completed, COALESCE(completed_by,'') AS completedBy FROM task_checklist_items WHERE task_id=? ORDER BY id",
        [taskId],
      )
      .then(([r]) => r),
    db
      .query(
        "SELECT id, author_name AS authorName, body, DATE_FORMAT(created_at,'%Y-%m-%d %H:%i') AS createdAt FROM task_comments WHERE task_id=? ORDER BY id",
        [taskId],
      )
      .then(([r]) => r),
    db
      .query(
        "SELECT id, COALESCE(comment_id,0) AS commentId, filename, mime, uploaded_by AS uploadedBy FROM task_attachments WHERE task_id=? ORDER BY id",
        [taskId],
      )
      .then(([r]) => r),
    db
      .query(
        "SELECT id, event_type AS eventType, COALESCE(old_value,'') AS oldValue, COALESCE(new_value,'') AS newValue, COALESCE(reason,'') AS reason, actor, DATE_FORMAT(happened_at,'%Y-%m-%d %H:%i') AS happenedAt FROM task_events WHERE task_id=? ORDER BY id DESC",
        [taskId],
      )
      .then(([r]) => r),
  ]);
  return { checklist, comments, attachments: files, events };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "t.campus");
  try {
    if (params.get("summary") === "1") {
      const [rows] = await db.query(
        `SELECT SUM(CASE WHEN status IN ${incomplete} THEN 1 ELSE 0 END) AS incompleteCount, SUM(CASE WHEN status IN ${incomplete} AND due_at < NOW() THEN 1 ELSE 0 END) AS overdueCount FROM tasks WHERE assignee_user_id=?`,
        [user.id],
      );
      const row = (
        rows as { incompleteCount: number; overdueCount: number }[]
      )[0];
      return NextResponse.json({
        incompleteCount: Number(row?.incompleteCount ?? 0),
        overdueCount: Number(row?.overdueCount ?? 0),
      });
    }
    const [settingRows] = await db.query(
      "SELECT setting_value AS value FROM school_settings WHERE setting_key='task_manager_reminder_hours'",
    );
    const reminderHours = Math.min(
      168,
      Math.max(1, Number((settingRows as { value: string }[])[0]?.value) || 24),
    );
    await db.query(
      `INSERT INTO task_notifications (task_id,user_id,notification_type,message)
      SELECT t.id,t.created_by_user_id,'Reminder',CONCAT('Overdue task ',t.task_no,': ',t.title)
      FROM tasks t WHERE t.assignee_user_id IS NOT NULL AND t.status IN ${incomplete} AND t.due_at<NOW()
      AND NOT EXISTS (SELECT 1 FROM task_notifications n WHERE n.task_id=t.id AND n.notification_type='Reminder' AND n.created_at>DATE_SUB(NOW(),INTERVAL ? HOUR))`,
      [reminderHours],
    );
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    if (scope.sql) {
      conditions.push(scope.sql);
      values.push(...scope.values);
    }
    const status = text(params.get("status"), 30);
    if (status && oneOf(status, STATUSES, "") === status) {
      conditions.push("t.status=?");
      values.push(status);
    }
    if (params.get("mine") === "1") {
      conditions.push("t.assignee_user_id=?");
      values.push(user.id);
    }
    const q = text(params.get("q"), 100);
    if (q) {
      conditions.push(
        "(t.task_no LIKE ? OR t.title LIKE ? OR u.name LIKE ? OR CONCAT_WS(' ',s.first_name,s.last_name) LIKE ? OR t.related_reference LIKE ?)",
      );
      const like = `%${q}%`;
      values.push(like, like, like, like, like);
    }
    const [rows] = await db.query(
      `SELECT t.id,t.task_no AS taskNo,t.title,COALESCE(t.description,'') AS description,COALESCE(t.assignee_user_id,0) AS assigneeUserId,COALESCE(t.assignee_staff_id,0) AS assigneeStaffId,CASE WHEN s.id IS NOT NULL THEN CONCAT_WS(' ',s.first_name,s.last_name) ELSE u.name END AS assignee,t.campus,t.priority,DATE_FORMAT(t.due_at,'%Y-%m-%dT%H:%i') AS dueAt,t.related_type AS relatedType,COALESCE(t.related_reference,'') AS relatedReference,t.status,t.progress,t.created_by_user_id AS createdByUserId,t.created_by_name AS createdBy,DATE_FORMAT(t.created_at,'%Y-%m-%d') AS createdAt,(t.status IN ${incomplete} AND t.due_at<NOW()) AS overdue FROM tasks t LEFT JOIN users u ON u.id=t.assignee_user_id LEFT JOIN staff s ON s.id=t.assignee_staff_id ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""} ORDER BY overdue DESC, FIELD(t.priority,'Urgent','High','Medium','Low'),t.due_at`,
      values,
    );
    const id = Number(params.get("id"));
    const selectedDetails =
      Number.isInteger(id) && id > 0 ? await details(id) : null;
    const [users] = await db.query(
      "SELECT id,name,email,role FROM users ORDER BY name",
    );
    const staffScope = campusScope(request, "s.campus");
    const [staffAssignees] = await db.query(
      `SELECT s.id,s.employee_id AS employeeId,CONCAT_WS(' ',s.first_name,s.last_name) AS name,
              COALESCE(s.email,'') AS email,s.campus,s.status,COALESCE(u.id,0) AS userId
       FROM staff s LEFT JOIN users u ON LOWER(u.email)=LOWER(s.email)
       WHERE s.status IN ('Active','Probation','On Leave')
       AND NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.record_type='staff' AND rb.record_id=s.id AND rb.restored_at IS NULL)
       ${staffScope.sql ? `AND ${staffScope.sql}` : ""}
       ORDER BY s.first_name,s.last_name,s.employee_id`,
      staffScope.values,
    );
    return NextResponse.json({
      tasks: rows,
      users,
      staffAssignees,
      reminderHours,
      selectedDetails,
      currentUserId: user.id,
    });
  } catch (error) {
    console.error("Tasks query failed:", error);
    return NextResponse.json(
      { error: "Tasks could not be loaded." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body)
    return NextResponse.json(
      { error: "Invalid task payload." },
      { status: 400 },
    );
  const title = text(body.title, 180),
    due = dateTime(body.dueAt);
  if (
    !title ||
    !text(body.campus, 100) ||
    !due
  )
    return NextResponse.json(
      { error: "Title, assignee, campus and due date/time are required." },
      { status: 400 },
    );
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const assignee = await resolveAssignee(conn, body, text(body.campus, 100));
    if (!assignee) {
      await conn.rollback();
      return NextResponse.json({ error: "Select a current staff member or user in the task campus." }, { status: 400 });
    }
    const taskNo = await nextNo(conn);
    const [result] = await conn.query(
      `INSERT INTO tasks (task_no,title,description,assignee_user_id,assignee_staff_id,campus,priority,due_at,related_type,related_reference,created_by_user_id,created_by_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        taskNo,
        title,
        text(body.description, 5000) || null,
        assignee.userId,
        assignee.staffId,
        text(body.campus, 100),
        oneOf(body.priority, PRIORITIES, "Medium"),
        due,
        oneOf(
          body.relatedType,
          ["None", "Student", "Staff", "Complaint"],
          "None",
        ),
        text(body.relatedReference, 160) || null,
        user.id,
        user.name,
      ],
    );
    const id = Number((result as { insertId: number }).insertId);
    for (const label of (Array.isArray(body.checklist) ? body.checklist : [])
      .map((v) => text(v, 300))
      .filter(Boolean))
      await conn.query(
        "INSERT INTO task_checklist_items (task_id,label) VALUES (?,?)",
        [id, label],
      );
    const file = attachment(body.attachment);
    if (file)
      await conn.query(
        "INSERT INTO task_attachments (task_id,filename,mime,file_data,uploaded_by) VALUES (?,?,?,?,?)",
        [id, file.filename, file.mime, file.data, user.name],
      );
    await conn.query(
      "INSERT INTO task_events (task_id,event_type,new_value,reason,actor) VALUES (?,'Created','Open',?,?)",
      [id, `Assigned to ${assignee.name}.`, user.name],
    );
    if (assignee.userId) await conn.query(
      "INSERT INTO task_notifications (task_id,user_id,notification_type,message) VALUES (?,?,'Assigned',?)",
      [id, assignee.userId, `${user.name} assigned ${taskNo}: ${title}`],
    );
    await conn.commit();
    return NextResponse.json({ id, taskNo }, { status: 201 });
  } catch (error) {
    await conn.rollback();
    console.error("Task create failed:", error);
    return NextResponse.json(
      { error: "Task could not be created." },
      { status: 500 },
    );
  } finally {
    conn.release();
  }
}

export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body)
    return NextResponse.json(
      { error: "Invalid task update." },
      { status: 400 },
    );
  if (body.action === "settings") {
    const hours = Math.min(168, Math.max(1, Number(body.reminderHours) || 24));
    await db.query(
      "INSERT INTO school_settings (setting_key,setting_value) VALUES ('task_manager_reminder_hours',?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)",
      [String(hours)],
    );
    return NextResponse.json({ reminderHours: hours });
  }
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0)
    return NextResponse.json(
      { error: "Select a valid task." },
      { status: 400 },
    );
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      "SELECT * FROM tasks WHERE id=? FOR UPDATE",
      [id],
    );
    const task = (rows as Record<string, unknown>[])[0];
    if (!task) {
      await conn.rollback();
      return NextResponse.json({ error: "Task not found." }, { status: 404 });
    }
    const action = String(body.action || "status");
    if (action === "checklist") {
      const itemId = Number(body.itemId);
      await conn.query(
        "UPDATE task_checklist_items SET completed=?,completed_at=IF(?,NOW(),NULL),completed_by=IF(?,?,NULL) WHERE id=? AND task_id=?",
        [
          body.completed ? 1 : 0,
          body.completed ? 1 : 0,
          body.completed ? 1 : 0,
          user.name,
          itemId,
          id,
        ],
      );
    } else if (action === "comment") {
      const comment = text(body.comment, 5000);
      if (!comment) throw new Error("Comment is required.");
      const [r] = await conn.query(
        "INSERT INTO task_comments (task_id,author_user_id,author_name,body) VALUES (?,?,?,?)",
        [id, user.id, user.name, comment],
      );
      const file = attachment(body.attachment);
      if (file)
        await conn.query(
          "INSERT INTO task_attachments (task_id,comment_id,filename,mime,file_data,uploaded_by) VALUES (?,?,?,?,?,?)",
          [
            id,
            (r as { insertId: number }).insertId,
            file.filename,
            file.mime,
            file.data,
            user.name,
          ],
        );
    } else if (action === "reassign") {
      const next = await resolveAssignee(conn, body, String(task.campus));
      if (!next) {
        await conn.rollback();
        return NextResponse.json({ error: "Select a current staff member or user in the task campus." }, { status: 400 });
      }
      await conn.query("UPDATE tasks SET assignee_user_id=?,assignee_staff_id=? WHERE id=?", [
        next.userId, next.staffId, id,
      ]);
      await conn.query(
        "INSERT INTO task_events (task_id,event_type,old_value,new_value,reason,actor) VALUES (?,'Reassigned',?,?,?,?)",
        [
          id,
          String(task.assignee_staff_id ? `staff:${task.assignee_staff_id}` : `user:${task.assignee_user_id}`),
          String(next.staffId ? `staff:${next.staffId}` : `user:${next.userId}`),
          text(body.reason, 1000),
          user.name,
        ],
      );
      if (next.userId) await conn.query(
        "INSERT INTO task_notifications (task_id,user_id,notification_type,message) VALUES (?,?,'Reassigned',?)",
        [id, next.userId, `Task ${task.task_no} was reassigned to you.`],
      );
    } else if (action === "deadline") {
      const due = dateTime(body.dueAt);
      if (!due) throw new Error("Valid deadline required.");
      await conn.query("UPDATE tasks SET due_at=? WHERE id=?", [due, id]);
      await conn.query(
        "INSERT INTO task_events (task_id,event_type,old_value,new_value,reason,actor) VALUES (?,'Due Changed',?,?,?,?)",
        [id, String(task.due_at), due, text(body.reason, 1000), user.name],
      );
    } else {
      const next = oneOf(body.status, STATUSES, String(task.status));
      const reason = text(body.reason, 500);
      if (["Reopened", "Cancelled"].includes(next) && !reason) {
        await conn.rollback();
        return NextResponse.json(
          { error: "A reason is required to reopen or cancel a task." },
          { status: 400 },
        );
      }
      const progress =
        next === "Completed"
          ? 100
          : Math.min(
              100,
              Math.max(0, Number(body.progress) || Number(task.progress)),
            );
      await conn.query(
        "UPDATE tasks SET status=?,progress=?,cancellation_reason=?,completed_at=IF(?='Completed',NOW(),NULL) WHERE id=?",
        [next, progress, next === "Cancelled" ? reason : null, next, id],
      );
      await conn.query(
        "INSERT INTO task_events (task_id,event_type,old_value,new_value,reason,actor) VALUES (?,'Status',?,?,?,?)",
        [id, String(task.status), next, reason, user.name],
      );
      const notifyUser =
        next === "Submitted for Review"
          ? Number(task.created_by_user_id)
          : Number(task.assignee_user_id);
      if (notifyUser > 0) await conn.query(
        "INSERT INTO task_notifications (task_id,user_id,notification_type,message) VALUES (?,?,?,?)",
        [
          id,
          notifyUser,
          next === "Reopened"
            ? "Reopened"
            : next === "Completed"
              ? "Completed"
              : "Review",
          `Task ${task.task_no} moved to ${next}.`,
        ],
      );
    }
    await conn.commit();
    return NextResponse.json({ id });
  } catch (error) {
    await conn.rollback();
    console.error("Task update failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Task could not be updated.",
      },
      { status: 500 },
    );
  } finally {
    conn.release();
  }
}
