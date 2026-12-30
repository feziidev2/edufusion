import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUserFrom } from "@/lib/auth";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db } from "@/lib/db";
import { lmsAssetMime } from "@/lib/lms-assets";
import { readPermissions } from "@/lib/parent-accounts";
import { createMaterialPass } from "@/lib/parent-material-pass";

type Row = Record<string, unknown>;
type MaterialBlock = { type: "heading" | "paragraph" | "list" | "image"; text?: string; items?: string[]; src?: string };
type MaterialAsset = { kind: "video" | "image" | "audio" | "pdf" | "file" | "link"; url: string };
type Item = { id: string; title: string; subtitle?: string; body?: string; status?: string; details?: { label: string; value: string }[]; messages?: { body: string; author: string; date: string }[]; canReply?: boolean; blocks?: MaterialBlock[]; asset?: MaterialAsset };
const sections = ["complaints", "leave", "health", "subjects", "meetings", "attendance", "timetable", "calendar", "diary", "materials", "behavior", "syllabus", "fees"];
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
const text = (value: unknown) => value == null ? "" : String(value);
const query = async (sql: string, args: unknown[] = []) => (await db.query(sql, args))[0] as Row[];
class AccessError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
const details = (pairs: [string, unknown][]) => pairs.filter(([, value]) => value != null && value !== "").map(([label, value]) => ({ label, value: text(value) }));

/** Turns lesson HTML into safe structured blocks the phone can render. */
function cleanInline(html: string) {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function parseLessonBlocks(content: string, assetUrl: (file: string) => string): MaterialBlock[] {
  const blocks: MaterialBlock[] = [];
  const source = content.trim();
  if (!source) return blocks;

  if (!/<[a-z][^>]*>/i.test(source)) {
    return source
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({ type: "paragraph" as const, text: line }));
  }

  let pendingList: string[] = [];
  const flushList = () => {
    if (pendingList.length) {
      blocks.push({ type: "list", items: pendingList });
      pendingList = [];
    }
  };
  const imageSource = (raw: string): string => {
    const src = raw.trim();
    if (src.startsWith("/api/lms/assets/")) {
      const file = src.slice("/api/lms/assets/".length).split("?")[0];
      return /^[a-f0-9-]{36}\.[a-z0-9]{2,5}$/i.test(file) ? assetUrl(file) : "";
    }
    return /^https?:\/\//i.test(src) ? src : "";
  };

  const token = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>|<li[^>]*>([\s\S]*?)<\/li>|<p[^>]*>([\s\S]*?)<\/p>|<img[^>]*\ssrc=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  let found = false;
  while ((match = token.exec(source))) {
    found = true;
    if (match[1] !== undefined) {
      flushList();
      const heading = cleanInline(match[1]);
      if (heading) blocks.push({ type: "heading", text: heading });
    } else if (match[2] !== undefined) {
      const entry = cleanInline(match[2]);
      if (entry) pendingList.push(entry);
    } else if (match[3] !== undefined) {
      flushList();
      const paragraph = cleanInline(match[3]);
      if (paragraph) blocks.push({ type: "paragraph", text: paragraph });
    } else if (match[4] !== undefined) {
      flushList();
      const image = imageSource(match[4]);
      if (image) blocks.push({ type: "image", src: image });
    }
  }
  flushList();

  if (!found) {
    const plain = cleanInline(source);
    if (plain) blocks.push({ type: "paragraph", text: plain });
  }
  return blocks;
}

async function scope(request: Request, admissionNo: string, section: string) {
  const user = await getSessionUserFrom(request);
  if (!user) throw new AccessError("Please sign in again.", 401);
  if (user.role !== "parent") throw new AccessError("Sign in with a parent account.", 403);
  const [parent] = await query("SELECT id,full_name,status FROM parent_accounts WHERE id=?", [user.id]);
  if (!parent || parent.status !== "Active") throw new AccessError("Your parent account is not active. Contact the school.", 403);
  const [child] = await query(`SELECT s.id,s.admission_no,s.full_name,s.status,
    COALESCE(e.class_name,s.grade) AS grade,COALESCE(e.section_name,s.section,'') AS section,
    COALESCE(NULLIF(e.campus,''),s.campus) AS campus,p.can_view_fees,p.can_view_results,p.can_view_attendance,p.can_view_documents,
    y.id AS sessionId,y.name AS sessionName FROM parent_student_links l JOIN students s ON s.admission_no=l.admission_no
    LEFT JOIN academic_years y ON y.id=(SELECT id FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1)
    LEFT JOIN student_enrollments e ON e.id=(SELECT id FROM student_enrollments WHERE admission_no=s.admission_no AND session_name=y.name AND status='Active' ORDER BY id DESC LIMIT 1)
    LEFT JOIN parent_child_permissions p ON p.parent_id=l.parent_id AND p.admission_no=l.admission_no
    WHERE l.parent_id=? AND s.admission_no=? LIMIT 1`, [user.id, admissionNo]);
  if (!child) throw new AccessError("Choose a child linked to your own account.", 404);
  const permissions = readPermissions(child);
  if (section === "fees" && !permissions.canViewFees) throw new AccessError("The school has not enabled fee access for this child on your account.", 403);
  if (section === "attendance" && !permissions.canViewAttendance) throw new AccessError("The school has not enabled attendance access for this child on your account.", 403);
  if (["materials", "syllabus"].includes(section) && !permissions.canViewDocuments) throw new AccessError("The school has not enabled document access for this child on your account.", 403);
  return { user, parent, child, actor: `parent-account:${user.id}` };
}

async function read(request: Request) {
  const params = new URL(request.url).searchParams;
  const section = params.get("section") || "";
  if (!sections.includes(section)) throw new AccessError("Choose a parent menu.");
  const { user, child, actor } = await scope(request, params.get("admissionNo") || "", section);
  let items: Item[] = [], info = "";
  const item = (row: Row, title: unknown, subtitle?: unknown, body?: unknown): Item => ({ id: text(row.id), title: text(title), subtitle: text(subtitle), body: text(body) });
  if (section === "health") {
    info = "Health records are managed by the school office. Contact the school to review or update your child’s medical information. Clinical details are not published in this portal.";
  } else if (section === "complaints") {
    const rows = await query("SELECT id,complaint_no,subject,description,status,archived_at,DATE_FORMAT(created_at,'%Y-%m-%d') AS date FROM parent_complaints WHERE created_by=? AND child_label=? ORDER BY id DESC LIMIT 100", [actor, child.admission_no]);
    const messages = rows.length ? await query("SELECT complaint_id,body,author_name,DATE_FORMAT(created_at,'%Y-%m-%d %H:%i') AS date FROM parent_complaint_messages WHERE complaint_id IN (?) AND visibility='Parent' ORDER BY id", [rows.map((row) => row.id)]) : [];
    items = rows.map((row) => ({ ...item(row, row.subject, `${row.complaint_no} · ${row.date}`, row.description), status: text(row.status), canReply: !row.archived_at && row.status !== "Closed", messages: messages.filter((message) => Number(message.complaint_id) === Number(row.id)).map((message) => ({ body: text(message.body), author: text(message.author_name), date: text(message.date) })) }));
    info = "Messages sent from this parent account and the school’s replies appear here.";
  } else if (section === "leave") {
    const rows = await query("SELECT id,leave_type,status,reason,decision_note,DATE_FORMAT(from_date,'%Y-%m-%d') AS fromDate,DATE_FORMAT(to_date,'%Y-%m-%d') AS toDate FROM leave_applications WHERE applicant_type='Student' AND applicant_ref=? AND campus=? ORDER BY id DESC LIMIT 100", [child.admission_no, child.campus]);
    items = rows.map((row) => ({ ...item(row, `${row.leave_type} leave`, `${row.fromDate} to ${row.toDate}`, row.reason), status: text(row.status), details: details([["School response", row.decision_note]]) }));
  } else if (section === "subjects") {
    // A subject mapped to "All Sections" belongs to every section of that grade.
    // The teacher lives on the subject-catalog mapping (staff id); older rows
    // may still carry a users id in class_subjects.teacher_id, so try both.
    const rows = await query(`SELECT cs.id,s.name,s.code,
      COALESCE(NULLIF(TRIM(CONCAT(st.first_name,' ',st.last_name)),''),u.name,'Teacher not assigned') AS teacher,
      cs.weekly_periods
      FROM class_subjects cs JOIN subjects s ON s.id=cs.subject_id
      LEFT JOIN classes cl ON cl.name=cs.grade
      LEFT JOIN subject_catalog_mappings m ON m.subject_id=cs.subject_id AND m.class_id=cl.id AND m.academic_year_id=cs.academic_year_id
      LEFT JOIN staff st ON st.id=COALESCE(m.teacher_staff_id,cs.teacher_id)
      LEFT JOIN users u ON u.id=cs.teacher_id
      WHERE cs.grade=? AND cs.section IN (?, 'All Sections') AND cs.academic_year_id=? AND cs.status='Active' AND s.status='Active'
      ORDER BY s.name`, [child.grade, child.section, child.sessionId]);
    items = rows.map((row) => ({ ...item(row, row.name, row.teacher), details: details([["Subject code", row.code], ["Periods each week", row.weekly_periods]]) }));
  } else if (section === "calendar" || section === "meetings") {
    const rows = await query(`SELECT e.id,e.title,e.description,e.event_type,e.location,DATE_FORMAT(e.starts_on,'%Y-%m-%d') AS startDate,DATE_FORMAT(e.ends_on,'%Y-%m-%d') AS endDate,TIME_FORMAT(e.start_time,'%H:%i') AS startTime FROM academic_events e WHERE e.status='Published' AND e.visibility='Public' AND e.campus IN ('','All','All Campuses',?) AND e.ends_on >= DATE_SUB(CURDATE(),INTERVAL 30 DAY) AND (e.audience IN ('All','Students','Parents') OR (e.audience='Class' AND e.audience_value=?) OR EXISTS (SELECT 1 FROM academic_event_classes c WHERE c.event_id=e.id AND c.class_name=? AND (c.section_name='' OR c.section_name IS NULL OR c.section_name=?))) ${section === "meetings" ? "AND e.event_type='Meeting'" : ""} ORDER BY e.starts_on,e.id LIMIT 150`, [child.campus, child.grade, child.grade, child.section]);
    items = rows.map((row) => ({ ...item(row, row.title, `${row.startDate}${row.startTime ? ` · ${row.startTime}` : ""}`, row.description), status: text(row.event_type), details: details([["Ends", row.endDate], ["Location", row.location]]) }));
    if (section === "meetings") info = "Published school meetings for your family’s campus and class appear here.";
  } else if (section === "attendance") {
    const rows = await query("SELECT id,status,unit_label,remark,DATE_FORMAT(unit_date,'%Y-%m-%d') AS date FROM attendance_records WHERE person_type='Student' AND person_id=? AND is_demo=0 ORDER BY unit_date DESC,unit_no DESC LIMIT 100", [child.id]);
    items = rows.map((row) => ({ ...item(row, row.date, row.unit_label, row.remark), status: text(row.status) }));
    info = "The most recent 100 marked attendance records are shown. Unmarked days are not counted as absent.";
  } else if (section === "timetable") {
    // The console stores entries against the version's weekday + period number
    // (timetable_entries.period_id is never written), so the join must use that
    // key. Prefer the version in force today; if its end date has simply
    // lapsed, keep showing the last timetable the school published.
    const rows = await query(`SELECT p.id,p.weekday,p.period_label,p.kind,TIME_FORMAT(p.start_time,'%H:%i') AS startTime,TIME_FORMAT(p.end_time,'%H:%i') AS endTime,e.subject_name,e.teacher_name,e.room FROM timetable_periods p LEFT JOIN timetable_entries e ON e.version_id=p.version_id AND e.weekday=p.weekday AND e.period_no=p.period_no WHERE p.version_id=(SELECT id FROM timetable_versions WHERE status='Published' AND is_demo=0 AND campus=? AND class_name=? AND section_name=? AND session_name=? AND (effective_from IS NULL OR effective_from<=CURDATE()) ORDER BY (effective_to IS NULL OR effective_to>=CURDATE()) DESC,effective_from DESC,id DESC LIMIT 1) ORDER BY p.weekday,p.period_no`, [child.campus, child.grade, child.section, child.sessionName]);
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    items = rows.map((row) => ({ ...item(row, row.kind === "Break" ? row.period_label || "Break" : row.subject_name || row.period_label, `${days[Number(row.weekday)] || row.weekday} · ${row.startTime}–${row.endTime}`), details: details([["Teacher", row.teacher_name], ["Room", row.room]]) }));
  } else if (section === "diary") {
    const rows = await query("SELECT id,subject_name,topic,classwork,homework,instructions,DATE_FORMAT(diary_date,'%Y-%m-%d') AS date,DATE_FORMAT(due_date,'%Y-%m-%d') AS dueDate FROM homework_diaries WHERE status='Published' AND class_name=? AND section_name=? ORDER BY diary_date DESC,id DESC LIMIT 100", [child.grade, child.section]);
    items = rows.map((row) => ({ ...item(row, row.topic || row.subject_name, `${row.subject_name} · ${row.date}`, row.homework), details: details([["Classwork", row.classwork], ["Instructions", row.instructions], ["Due", row.dueDate]]) }));
  } else if (section === "materials") {
    const rows = await query(`SELECT l.id,l.title,l.lesson_type,l.content,c.title AS course FROM lms_enrollments e JOIN lms_courses c ON c.id=e.course_id JOIN lms_lessons l ON l.course_id=c.id WHERE e.student_id=? AND e.status<>'Withdrawn' AND c.status='Published' AND l.status='Published' AND (l.release_date IS NULL OR l.release_date<=CURDATE()) ORDER BY c.title,l.sequence_no LIMIT 150`, [child.id]);
    const ticket = createMaterialPass(Number(user.id), String(child.admission_no));
    const assetUrl = (file: string) =>
      `/api/guardian-access/materials/asset?file=${encodeURIComponent(file)}&admissionNo=${encodeURIComponent(String(child.admission_no))}&t=${encodeURIComponent(ticket)}`;
    items = rows.map((row) => {
      const content = text(row.content).trim();
      const out = item(row, row.title, `${row.course} · ${row.lesson_type}`, cleanInline(content));
      if (content.startsWith("/api/lms/assets/")) {
        const file = content.slice("/api/lms/assets/".length).split("?")[0];
        if (/^[a-f0-9-]{36}\.[a-z0-9]{2,5}$/i.test(file)) {
          const mime = lmsAssetMime(file) || "";
          const kind: MaterialAsset["kind"] =
            mime.startsWith("video/") ? "video" : mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : mime === "application/pdf" ? "pdf" : "file";
          out.asset = { kind, url: assetUrl(file) };
        }
      } else if (/^https?:\/\/\S+$/i.test(content)) {
        out.asset = { kind: "link", url: content };
      } else if (content) {
        const blocks = parseLessonBlocks(content, assetUrl);
        if (blocks.length) out.blocks = blocks;
      }
      return out;
    });
  } else if (section === "behavior") {
    const rows = await query("SELECT id,title,body,DATE_FORMAT(created_at,'%Y-%m-%d') AS date FROM notifications WHERE recipient_role='parent' AND recipient_id=? AND event_type='Behavior' ORDER BY id DESC LIMIT 100", [user.id]);
    items = rows.map((row) => item(row, row.title, row.date, row.body));
    info = "School-approved behaviour notices for your family are shown here. Contact the school for details of a notice.";
  } else if (section === "syllabus") {
    const rows = await query(`SELECT t.id,t.chapter_number,t.chapter_title,t.topic_title,t.description,t.learning_objectives,s.name AS subject FROM curriculum c JOIN classes cl ON cl.id=c.class_id JOIN subjects s ON s.id=c.subject_id JOIN curriculum_topics t ON t.curriculum_id=c.id WHERE c.status='Active' AND t.status='Active' AND cl.name=? AND c.academic_session_id=? AND (c.campus=? OR c.campus IN ('','All Campuses')) ORDER BY s.name,t.chapter_number,t.id`, [child.grade, child.sessionId, String(child.campus || "Main Campus")]);
    items = rows.map((row) => ({ ...item(row, row.topic_title, `${row.subject} · Chapter ${row.chapter_number}: ${row.chapter_title}`, row.description), details: details([["Learning objectives", row.learning_objectives]]) }));
  } else if (section === "fees") {
    const rows = await query("SELECT id,invoice_no,total,paid_amount,status,DATE_FORMAT(issue_date,'%Y-%m-%d') AS issueDate,DATE_FORMAT(due_date,'%Y-%m-%d') AS dueDate FROM fee_invoices WHERE admission_no=? ORDER BY issue_date DESC,id DESC LIMIT 150", [child.admission_no]);
    const money = (value: unknown) => `Rs ${Number(value || 0).toLocaleString("en-PK")}`;
    items = rows.map((row) => ({ ...item(row, row.invoice_no, `Due ${row.dueDate}`, `Balance: ${money(Math.max(0, Number(row.total) - Number(row.paid_amount)))}`), status: text(row.status), details: details([["Issued", row.issueDate], ["Total", money(row.total)], ["Payments recorded", money(row.paid_amount)]]) }));
    info = "Invoices and payments recorded by the school are shown here. Contact the accounts office for payment arrangements.";
  }
  return json({ section, child: { name: child.full_name, admissionNo: child.admission_no, className: child.grade, section: child.section }, items, info });
}

async function write(request: Request) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) throw new AccessError("Complete the form.");
  const section = text(body.section);
  if (!["complaints", "leave"].includes(section)) throw new AccessError("Choose a valid parent request.");
  const { parent, child, actor } = await scope(request, text(body.admissionNo), section);
  if (child.status !== "Active") throw new AccessError("Contact the school about this child’s enrollment before sending a request.", 403);
  const message = text(body.message).trim();
  if (!message || message.length > 1000) throw new AccessError("Enter a message of up to 1,000 characters.");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    if (section === "complaints") {
      const id = Number(body.complaintId || 0);
      if (id) {
        if (!Number.isSafeInteger(id) || id <= 0) throw new AccessError("Choose a valid message thread.");
        const [rows] = await connection.query("SELECT id,status,archived_at FROM parent_complaints WHERE id=? AND created_by=? AND child_label=? FOR UPDATE", [id, actor, child.admission_no]);
        const row = (rows as Row[])[0];
        if (!row) throw new AccessError("This message thread is unavailable.", 404);
        if (row.archived_at || row.status === "Closed") throw new AccessError("This thread is closed. Send a new message to the school.");
        // Parent ids belong to a different table from staff user ids. Zero is
        // the non-staff author sentinel; ownership stays on the parent thread.
        await connection.query("INSERT INTO parent_complaint_messages (complaint_id,visibility,body,author_user_id,author_name) VALUES (?,'Parent',?,0,?)", [id, message, parent.full_name]);
        await connection.query("UPDATE parent_complaints SET updated_at=NOW() WHERE id=?", [id]);
      } else {
        const subject = text(body.subject).trim();
        if (!subject || subject.length > 200) throw new AccessError("Enter a subject of up to 200 characters.");
        const number = `CMP-${randomUUID().slice(0, 8).toUpperCase()}`;
        const [result] = await connection.query("INSERT INTO parent_complaints (complaint_no,parent_name,child_label,campus,category,subject,description,priority,status,confidential,due_at,created_by) VALUES (?,?,?,?, 'Other',?,?,'Medium','Open',0,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 24 HOUR),?)", [number, parent.full_name, child.admission_no, child.campus, subject, message, actor]);
        const complaintId = (result as { insertId: number }).insertId;
        await connection.query("INSERT INTO parent_complaint_events (complaint_id,action,new_value,actor) VALUES (?,'Created','Open',?)", [complaintId, parent.full_name]);
      }
    } else {
      const from = text(body.fromDate), to = text(body.toDate), type = text(body.leaveType);
      const valid = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
      if (!valid(from) || !valid(to) || to < from) throw new AccessError("Enter valid from and to dates in YYYY-MM-DD format.");
      if (!["Sick", "Casual", "Annual", "Emergency", "Other"].includes(type)) throw new AccessError("Choose a leave type.");
      const [overlaps] = await connection.query("SELECT id FROM leave_applications WHERE applicant_type='Student' AND applicant_ref=? AND status IN ('Pending','Approved') AND from_date<=? AND to_date>=? FOR UPDATE", [child.admission_no, to, from]);
      if ((overlaps as Row[]).length) throw new AccessError("A pending or approved leave already covers these dates.");
      await connection.query("INSERT INTO leave_applications (applicant_type,applicant_name,applicant_ref,campus,leave_type,day_part,from_date,to_date,reason,status,created_by) VALUES ('Student',?,?,?,?,'Full Day',?,?,?,'Pending',?)", [child.full_name, child.admission_no, child.campus, type, from, to, message, actor]);
    }
    await connection.commit();
    return json({ message: section === "leave" ? "Leave request sent to the school." : "Message sent to the school." });
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
async function handle(request: Request, job: () => Promise<Response>) {
  try { return corsResponse(request, await job()); }
  catch (error) {
    if (error instanceof AccessError) return corsResponse(request, json({ error: error.message }, error.status));
    console.error("Parent section request failed", error instanceof Error ? error.name : "Unknown error");
    return corsResponse(request, json({ error: "This school section could not be loaded. Please try again." }, 500));
  }
}
export const GET = (request: Request) => handle(request, () => read(request));
export const POST = (request: Request) => handle(request, () => write(request));
export const OPTIONS = (request: Request) => corsPreflight(request) ?? new Response(null, { status: 405 });
