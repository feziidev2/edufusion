import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";

const categories = ["Academic", "Transport", "Fees", "Facilities", "Student Welfare", "Other"];
const priorities = ["Low", "Medium", "High", "Urgent"];
const statuses = ["Open", "In Progress", "Resolved", "Closed", "Reopened"];
const transitions: Record<string, string[]> = {
  Open: ["In Progress", "Resolved"],
  "In Progress": ["Resolved"],
  Resolved: ["Closed", "Reopened"],
  Closed: ["Reopened"],
  Reopened: ["In Progress", "Resolved"],
};
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const idOf = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const fileLimit = 5 * 1024 * 1024;
type FileData = { name: string; mime: string; bytes: Buffer };

async function filesOf(form: FormData): Promise<FileData[]> {
  const files = form.getAll("files").filter((item): item is File => item instanceof File && item.size > 0);
  if (files.length > 5) throw new Error("Add no more than five files at a time.");
  const result: FileData[] = [];
  for (const file of files) {
    if (file.size > fileLimit) throw new Error("Each attachment must be 5 MB or smaller.");
    const bytes = Buffer.from(await file.arrayBuffer());
    const png = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const pdf = bytes.subarray(0, 5).toString() === "%PDF-";
    const docx = bytes[0] === 0x50 && bytes[1] === 0x4b && /\.docx$/i.test(file.name);
    const mime = png ? "image/png" : jpg ? "image/jpeg" : pdf ? "application/pdf" : docx ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "";
    if (!mime) throw new Error("Use PNG, JPG, PDF or DOCX attachments.");
    result.push({ name: clean(file.name, 200) || "attachment", mime, bytes });
  }
  return result;
}

async function canAccess(complaintId: number, request: Request, admin: boolean) {
  const scope = campusScope(request, "campus");
  const [rows] = await db.query(
    `SELECT id,confidential,campus,archived_at AS archivedAt,status,owner_staff_id AS ownerStaffId,escalated_task_id AS escalatedTaskId FROM parent_complaints WHERE id=? ${scope.sql ? `AND ${scope.sql}` : ""}`,
    [complaintId, ...scope.values],
  );
  const row = (rows as { id: number; confidential: number; campus: string; archivedAt: string | null; status: string; ownerStaffId: number | null; escalatedTaskId: number | null }[])[0];
  return row && (admin || !row.confidential) ? row : null;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url), admin = user.role === "admin";
  const attachmentId = idOf(url.searchParams.get("attachment"));
  if (attachmentId) {
    const [rows] = await db.query("SELECT id,complaint_id AS complaintId,filename,mime_type AS mime,file_data AS data FROM parent_complaint_attachments WHERE id=?", [attachmentId]);
    const file = (rows as { complaintId: number; filename: string; mime: string; data: Buffer }[])[0];
    if (!file || !(await canAccess(file.complaintId, request, admin))) return NextResponse.json({ error: "Attachment not found." }, { status: 404 });
    return new Response(new Uint8Array(file.data), { headers: { "Content-Type": file.mime, "Content-Disposition": `attachment; filename="${file.filename.replace(/["\\\r\n]/g, "_")}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
  }
  const complaintId = idOf(url.searchParams.get("id"));
  try {
    if (complaintId) {
      if (!(await canAccess(complaintId, request, admin))) return NextResponse.json({ error: "Complaint not found." }, { status: 404 });
      const [[messages], [attachments], [events]] = await Promise.all([
        db.query("SELECT id,visibility,body,author_name AS authorName,DATE_FORMAT(CONVERT_TZ(created_at,'+05:00','+00:00'),'%Y-%m-%dT%H:%i:%sZ') AS createdAt FROM parent_complaint_messages WHERE complaint_id=? ORDER BY id", [complaintId]),
        db.query("SELECT id,message_id AS messageId,filename,byte_size AS byteSize,uploaded_by AS uploadedBy,DATE_FORMAT(CONVERT_TZ(created_at,'+05:00','+00:00'),'%Y-%m-%dT%H:%i:%sZ') AS createdAt FROM parent_complaint_attachments WHERE complaint_id=? ORDER BY id", [complaintId]),
        db.query("SELECT id,action,old_value AS oldValue,new_value AS newValue,reason,actor,DATE_FORMAT(CONVERT_TZ(created_at,'+05:00','+00:00'),'%Y-%m-%dT%H:%i:%sZ') AS createdAt FROM parent_complaint_events WHERE complaint_id=? ORDER BY id DESC LIMIT 50", [complaintId]),
      ]);
      return NextResponse.json({ messages, attachments, events });
    }
    const scope = campusScope(request, "c.campus");
    const [rows] = await db.query(
      `SELECT c.id,c.complaint_no AS complaintNo,c.parent_name AS parent,c.child_label AS child,c.campus,c.category,c.subject,c.description,c.priority,c.status,c.owner_staff_id AS ownerStaffId,
              COALESCE(TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))),'Unassigned') AS owner,
              c.confidential,c.archived_at IS NOT NULL AS archived,c.escalated_task_id AS escalatedTaskId,
              DATE_FORMAT(c.due_at,'%Y-%m-%dT%H:%i:%sZ') AS dueAt,
              DATE_FORMAT(CONVERT_TZ(c.created_at,'+05:00','+00:00'),'%Y-%m-%dT%H:%i:%sZ') AS createdAt,
              DATE_FORMAT(CONVERT_TZ(c.updated_at,'+05:00','+00:00'),'%Y-%m-%dT%H:%i:%sZ') AS updatedAt,
              (c.due_at < UTC_TIMESTAMP() AND c.status NOT IN ('Resolved','Closed')) AS overdue,
              (SELECT COUNT(*) FROM parent_complaint_attachments a WHERE a.complaint_id=c.id) AS attachments
       FROM parent_complaints c LEFT JOIN staff s ON s.id=c.owner_staff_id
       WHERE 1=1 ${scope.sql ? `AND ${scope.sql}` : ""} ${admin ? "" : "AND c.confidential=0"}
       ORDER BY c.updated_at DESC LIMIT 300`, scope.values,
    );
    const staffScope = campusScope(request, "s.campus");
    const [staff] = await db.query(`SELECT s.id,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,s.campus,s.status FROM staff s WHERE s.status NOT IN ('Resigned','Terminated') ${staffScope.sql ? `AND ${staffScope.sql}` : ""} ORDER BY s.first_name`, staffScope.values);
    const campusScopeSql = campusScope(request, "name");
    const [campuses] = await db.query(`SELECT name FROM campuses WHERE status='Active' ${campusScopeSql.sql ? `AND ${campusScopeSql.sql}` : ""} ORDER BY name`, campusScopeSql.values);
    const [mine] = await db.query("SELECT id FROM staff WHERE email=? AND status NOT IN ('Resigned','Terminated') LIMIT 1", [user.email]);
    return NextResponse.json({ complaints: rows, staff, campuses: (campuses as { name: string }[]).map((row) => row.name), myStaffId: (mine as { id: number }[])[0]?.id || null, canManage: admin });
  } catch (error) {
    console.error("Parent complaints load failed:", error);
    return NextResponse.json({ error: "Complaints could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only an administrator can change complaints." }, { status: 403 });
  const multipart = request.headers.get("content-type")?.includes("multipart/form-data");
  const form = multipart ? await request.formData().catch(() => null) : null;
  const body = multipart ? null : await request.json().catch(() => null) as Record<string, unknown> | null;
  const action = clean(form?.get("action") ?? body?.action, 30);
  const complaintId = idOf(form?.get("complaintId") ?? body?.complaintId);
  const scope = campusScope(request, "campus");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    if (action === "create" && form) {
      const parent = clean(form.get("parent"), 160), child = clean(form.get("child"), 160), campus = clean(form.get("campus"), 100), subject = clean(form.get("subject"), 200), description = clean(form.get("description"), 10000);
      const category = clean(form.get("category"), 40), priority = clean(form.get("priority"), 20);
      const confidential = form.get("confidential") === "on" || category === "Student Welfare";
      if (!parent || !subject || !description || !categories.includes(category) || !priorities.includes(priority) || !campus || (scope.sql && campus !== scope.values[0])) throw new Error("Enter a parent, campus, category, subject, and description.");
      const [campuses] = await connection.query("SELECT id FROM campuses WHERE name=? AND status='Active'", [campus]);
      if (!(campuses as unknown[]).length) throw new Error("Choose an active campus.");
      const files = await filesOf(form);
      const hours = priority === "Urgent" ? 4 : priority === "High" ? 12 : priority === "Medium" ? 24 : 48;
      const [result] = await connection.query(
        "INSERT INTO parent_complaints (parent_name,child_label,campus,category,subject,description,priority,confidential,due_at,created_by) VALUES (?,?,?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? HOUR),?)",
        [parent, child || null, campus, category, subject, description, priority, confidential ? 1 : 0, hours, user.name],
      );
      const id = (result as { insertId: number }).insertId, complaintNo = `CMP-${new Date().getUTCFullYear()}-${String(id).padStart(5, "0")}`;
      await connection.query("UPDATE parent_complaints SET complaint_no=? WHERE id=?", [complaintNo, id]);
      for (const file of files) await connection.query("INSERT INTO parent_complaint_attachments (complaint_id,filename,mime_type,byte_size,file_data,uploaded_by) VALUES (?,?,?,?,?,?)", [id, file.name, file.mime, file.bytes.length, file.bytes, user.name]);
      await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,new_value,reason,actor) VALUES (?,'Created',?,?,?)", [id, "Open", `${category} · ${priority}`, user.name]);
      await connection.commit();
      return NextResponse.json({ id, complaintNo }, { status: 201 });
    }
    if (!complaintId) throw new Error("Choose a complaint.");
    const [rows] = await connection.query(`SELECT id,campus,status,owner_staff_id AS ownerStaffId,archived_at AS archivedAt,escalated_task_id AS escalatedTaskId,confidential FROM parent_complaints WHERE id=? ${scope.sql ? `AND ${scope.sql}` : ""} FOR UPDATE`, [complaintId, ...scope.values]);
    const complaint = (rows as { id: number; campus: string; status: string; ownerStaffId: number | null; archivedAt: string | null; escalatedTaskId: number | null; confidential: number }[])[0];
    if (!complaint) throw new Error("Complaint not found in this campus.");
    if (action === "update" && body) {
      const status = clean(body.status, 20), ownerStaffId = body.ownerStaffId === null ? null : idOf(body.ownerStaffId), reason = clean(body.reason, 500);
      if (!statuses.includes(status) || (body.ownerStaffId !== null && !ownerStaffId)) throw new Error("Choose a valid status and owner.");
      if (status !== complaint.status && !transitions[complaint.status]?.includes(status)) throw new Error("Choose the next valid complaint status.");
      if (complaint.status !== status && !reason) throw new Error("Enter a reason for the status change.");
      if (ownerStaffId) {
        const [staff] = await connection.query("SELECT id FROM staff WHERE id=? AND campus=? AND status NOT IN ('Resigned','Terminated')", [ownerStaffId, complaint.campus]);
        if (!(staff as unknown[]).length) throw new Error("Choose staff from the complaint campus.");
      }
      if (complaint.confidential && ownerStaffId) throw new Error("Restricted complaints remain with the designated admin review team.");
      await connection.query("UPDATE parent_complaints SET status=?,owner_staff_id=? WHERE id=?", [status, ownerStaffId, complaintId]);
      await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,old_value,new_value,reason,actor) VALUES (?,'Updated',?,?,?,?)", [complaintId, `${complaint.status}|${complaint.ownerStaffId || ""}`, `${status}|${ownerStaffId || ""}`, reason || "Assignment updated", user.name]);
    } else if (action === "message" && body) {
      const text = clean(body.text, 5000), visibility = body.visibility === "Internal" ? "Internal" : "Parent";
      if (!text || complaint.archivedAt) throw new Error("Enter a reply for an active complaint.");
      await connection.query("INSERT INTO parent_complaint_messages (complaint_id,visibility,body,author_user_id,author_name) VALUES (?,?,?,?,?)", [complaintId, visibility, text, user.id, user.name]);
      await connection.query("UPDATE parent_complaints SET updated_at=NOW() WHERE id=?", [complaintId]);
      await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,new_value,actor) VALUES (?,?,?,?)", [complaintId, visibility === "Internal" ? "Internal note" : "Parent reply recorded", text.slice(0, 500), user.name]);
    } else if (action === "attach" && form) {
      if (complaint.archivedAt) throw new Error("Archived complaints cannot receive attachments.");
      const files = await filesOf(form);
      if (!files.length) throw new Error("Choose a file to attach.");
      for (const file of files) await connection.query("INSERT INTO parent_complaint_attachments (complaint_id,filename,mime_type,byte_size,file_data,uploaded_by) VALUES (?,?,?,?,?,?)", [complaintId, file.name, file.mime, file.bytes.length, file.bytes, user.name]);
      await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,new_value,actor) VALUES (?,'Evidence added',?,?)", [complaintId, files.map((file) => file.name).join(", ").slice(0, 500), user.name]);
    } else if (action === "archive" && body) {
      const reason = clean(body.reason, 500);
      if (!reason || complaint.archivedAt) throw new Error("Enter a reason to archive an active complaint.");
      if (!/^(Resolved|Closed)$/.test(complaint.status)) throw new Error("Resolve or close the complaint before archiving it.");
      await connection.query("UPDATE parent_complaints SET archived_at=UTC_TIMESTAMP() WHERE id=?", [complaintId]);
      await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,old_value,new_value,reason,actor) VALUES (?,'Archived','Active','Archived',?,?)", [complaintId, reason, user.name]);
    } else if (action === "restore" && body) {
      const reason = clean(body.reason, 500);
      if (!reason || !complaint.archivedAt) throw new Error("Enter a reason to restore an archived complaint.");
      await connection.query("UPDATE parent_complaints SET archived_at=NULL WHERE id=?", [complaintId]);
      await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,old_value,new_value,reason,actor) VALUES (?,'Restored','Archived','Active',?,?)", [complaintId, reason, user.name]);
    } else if (action === "escalate" && body) {
      if (complaint.escalatedTaskId) throw new Error("This complaint already has an escalation task.");
      const taskNo = `TSK-${new Date().getUTCFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;
      const [task] = await connection.query("INSERT INTO tasks (task_no,title,description,assignee_user_id,campus,priority,due_at,related_type,related_reference,created_by_user_id,created_by_name) VALUES (?,?,?,?,?,'Urgent',DATE_ADD(NOW(),INTERVAL 4 HOUR),'Complaint',?,?,?)", [taskNo, `Escalate complaint ${complaintId}`, `Review and respond to complaint ${complaintId}.`, user.id, complaint.campus, String(complaintId), user.id, user.name]);
      const taskId = (task as { insertId: number }).insertId;
      await connection.query("UPDATE parent_complaints SET escalated_task_id=?,status='In Progress' WHERE id=?", [taskId, complaintId]);
      await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,new_value,reason,actor) VALUES (?,'Escalated',?,?,?)", [complaintId, taskNo, "Admin review due in four hours", user.name]);
    } else throw new Error("Unsupported complaint action.");
    await connection.commit();
    return NextResponse.json({ ok: true });
  } catch (error) {
    await connection.rollback();
    const message = error instanceof Error ? error.message : "Complaint change failed.";
    if (!/^(Choose|Enter|Complaint|Archived|Restricted|This complaint|Unsupported|Add no more|Each attachment|Use PNG)/.test(message)) console.error("Parent complaint action failed:", error);
    return NextResponse.json({ error: /^(Choose|Enter|Complaint|Archived|Restricted|This complaint|Unsupported|Add no more|Each attachment|Use PNG)/.test(message) ? message : "Complaint change failed." }, { status: 400 });
  } finally { connection.release(); }
}
