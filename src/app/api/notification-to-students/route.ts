import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * Notification To Students. Recipients are active students in the selected scope.
 * Students have no login, so each notice is delivered to the in-app inbox of the
 * student's guardian account (`notifications`, recipient_role = 'parent') and SMS is
 * an optional extra channel sent to the guardian mobile. A student with no active
 * guardian account is recorded as Skipped with a reason, never silently dropped.
 */

const LINKS = {
  noticeboard: { label: "School noticeboard", path: "/school-noticeboard" },
  attendance: { label: "Attendance & analytics", path: "/attendance-and-analytics" },
  fees: { label: "Fee vouchers", path: "/accounting/print-fee-vouchers/student-vouchers" },
  homework: { label: "Homework diary", path: "/daily-homework-diary/add-and-manage-diaries" },
  results: { label: "Results & marksheets", path: "/exam-management/send-marksheets-via-wa/for-final-result" },
} as const;
type LinkKey = keyof typeof LINKS;

type Row = Record<string, unknown>;
type Student = {
  admissionNo: string; name: string; classLabel: string; parentId: number | null; guardian: string;
  mobile: string; eligible: boolean; reason: string;
};

const clean = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function filtersFrom(source: URLSearchParams | Row) {
  const read = (key: string, max: number) => {
    const value = source instanceof URLSearchParams ? source.get(key) : source[key];
    return clean(value, max);
  };
  return { campus: read("campus", 100), className: read("class", 60), sectionName: read("section", 32) };
}

/** Active students in scope, each with the best guardian account (active first, then primary). */
async function buildStudents(request: Request, filters: ReturnType<typeof filtersFrom>): Promise<Student[]> {
  const scope = campusScope(request, "e.campus");
  const values: (string | number)[] = [];
  let where = "e.status = 'Active' AND e.id = (SELECT MAX(x.id) FROM student_enrollments x WHERE x.admission_no = e.admission_no)";
  if (filters.campus) { where += " AND e.campus = ?"; values.push(filters.campus); }
  if (filters.className) { where += " AND e.class_name = ?"; values.push(filters.className); }
  if (filters.sectionName) { where += " AND e.section_name = ?"; values.push(filters.sectionName); }
  if (scope.sql) { where += ` AND ${scope.sql}`; values.push(...scope.values); }

  const [rows] = await db.query(
    `SELECT e.admission_no, s.full_name, e.class_name, e.section_name,
            pa.id AS parent_id, pa.full_name AS guardian_name, pa.phone, pa.status AS guardian_status, l.is_primary
     FROM student_enrollments e
     JOIN students s ON s.admission_no = e.admission_no
     LEFT JOIN parent_student_links l ON l.admission_no = e.admission_no
     LEFT JOIN parent_accounts pa ON pa.id = l.parent_id
     WHERE ${where}
     ORDER BY s.full_name, (pa.status = 'Active') DESC, l.is_primary DESC, pa.id`,
    values,
  );

  const students = new Map<string, Student>();
  for (const row of rows as Row[]) {
    const admissionNo = String(row.admission_no);
    if (students.has(admissionNo)) continue; // first row = best guardian (ORDER BY above)
    const parentId = row.parent_id == null ? null : Number(row.parent_id);
    const active = parentId !== null && row.guardian_status === "Active";
    students.set(admissionNo, {
      admissionNo, name: String(row.full_name || "Student"), classLabel: `${row.class_name} ${row.section_name}`.trim(),
      parentId, guardian: parentId === null ? "" : String(row.guardian_name || "Guardian"),
      mobile: parentId === null ? "" : String(row.phone || "").trim(),
      eligible: active,
      reason: parentId === null ? "No guardian account linked" : active ? "" : "Guardian account is not active yet",
    });
  }
  return [...students.values()];
}

async function optedOutMobiles() {
  const [rows] = await db.query("SELECT mobile FROM sms_opt_outs");
  return new Set((rows as Row[]).map((row) => String(row.mobile || "").trim()).filter(Boolean));
}

/*
 * Guardians who turned the SMS channel off in their unified-inbox channel
 * preferences (Notifications page) are skipped exactly like number opt-outs,
 * so the preference genuinely gates real provider dispatch.
 */
async function parentsSmsOff() {
  const [rows] = await db.query(
    "SELECT user_id FROM notification_preferences WHERE user_role = 'parent' AND channel = 'SMS' AND enabled = 0",
  );
  return new Set((rows as Row[]).map((row) => Number(row.user_id)));
}

function render(body: string, student: Student, school: string) {
  return body
    .replaceAll("{{student}}", student.name)
    .replaceAll("{{class}}", student.classLabel)
    .replaceAll("{{guardian}}", student.guardian)
    .replaceAll("{{admission}}", student.admissionNo)
    .replaceAll("{{school}}", school);
}

async function batchNo() {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM student_notification_batches WHERE batch_no LIKE ?", [`SN-${stamp}-%`]);
  const n = Number((rows as Row[])[0]?.n ?? 0) + 1;
  return `SN-${stamp}-${String(n).padStart(3, "0")}`;
}

function maskMobile(mobile: string) {
  return mobile.length > 4 ? `${"•".repeat(Math.max(mobile.length - 4, 0))}${mobile.slice(-4)}` : mobile;
}

async function overview(request: Request) {
  const url = new URL(request.url);
  const filters = filtersFrom(url.searchParams);
  const user = await getSessionUser();
  const scope = campusScope(request, "campus");
  const [campusRows] = await db.query(`SELECT name FROM campuses WHERE status = 'Active'${scope.sql ? " AND name = ?" : ""}`, scope.values);
  const [classRows] = await db.query("SELECT DISTINCT class_name FROM student_enrollments WHERE status = 'Active' ORDER BY class_name");
  const [sectionRows] = filters.className
    ? await db.query("SELECT DISTINCT section_name FROM student_enrollments WHERE status = 'Active' AND class_name = ? ORDER BY section_name", [filters.className])
    : [[]];
  const students = await buildStudents(request, filters);
  const optedOut = await optedOutMobiles();
  const smsOffParents = await parentsSmsOff();
  const [batchRows] = await db.query(
    `SELECT b.*, DATE_FORMAT(b.scheduled_for, '%Y-%m-%dT%H:%i') AS scheduled_text, COUNT(r.id) AS total,
            SUM(r.status = 'Sent') AS inbox_sent, SUM(r.status = 'Scheduled') AS scheduled_count,
            SUM(r.status = 'Skipped') AS skipped, SUM(r.sms_status = 'Sent') AS sms_sent,
            SUM(r.sms_status = 'Failed') AS sms_failed, SUM(r.sms_status = 'Queued') AS sms_queued
     FROM student_notification_batches b LEFT JOIN student_notification_recipients r ON r.batch_id = b.id
     GROUP BY b.id ORDER BY b.id DESC LIMIT 25`,
  );
  const smsReadyFor = (student: Student) => Boolean(student.mobile) && !optedOut.has(student.mobile)
    && !(student.parentId !== null && smsOffParents.has(student.parentId));
  const withMobile = students.filter((student) => student.eligible && smsReadyFor(student));
  return {
    filters,
    campuses: (campusRows as Row[]).map((row) => String(row.name)),
    classes: (classRows as Row[]).map((row) => String(row.class_name)),
    sections: (sectionRows as Row[]).map((row) => String(row.section_name)),
    links: Object.entries(LINKS).map(([key, value]) => ({ key, label: value.label, path: value.path })),
    students: students.map((student) => ({
      id: student.admissionNo, name: student.name, guardian: student.guardian, classLabel: student.classLabel,
      mobile: student.mobile ? maskMobile(student.mobile) : "", eligible: student.eligible,
      smsReady: smsReadyFor(student), reason: student.reason,
    })),
    stats: {
      students: students.length,
      guardians: new Set(students.filter((student) => student.parentId !== null).map((student) => student.parentId)).size,
      eligible: students.filter((student) => student.eligible).length,
      skipped: students.filter((student) => !student.eligible).length,
      smsReady: withMobile.filter((student) => !optedOut.has(student.mobile)).length,
    },
    provider: await configuredProvider(),
    canSend: user?.role === "admin",
    batches: (batchRows as Row[]).map((row) => ({
      id: Number(row.id), batchNo: String(row.batch_no), campus: row.campus ? String(row.campus) : "All campuses",
      scope: [row.class_name, row.section_name].filter(Boolean).join(" ") || "All classes",
      title: String(row.title), body: String(row.body), link: LINKS[row.link_key as LinkKey]?.label ?? String(row.link_key),
      channels: String(row.channels).split(",").filter(Boolean), delivery: String(row.delivery),
      scheduledFor: row.scheduled_text ? String(row.scheduled_text) : null,
      createdBy: String(row.created_by || ""),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      total: Number(row.total), inboxSent: Number(row.inbox_sent || 0), scheduled: Number(row.scheduled_count || 0),
      skipped: Number(row.skipped || 0), smsSent: Number(row.sms_sent || 0),
      smsFailed: Number(row.sms_failed || 0), smsQueued: Number(row.sms_queued || 0),
    })),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await overview(request));
  } catch (error) {
    console.error("Notification to students overview failed", error);
    return json({ error: "Notification to students data could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can send notifications to students." }, 403);
  const body = await request.json().catch(() => null) as Row | null;
  if (!body) return json({ error: "Invalid request." }, 400);

  if (body.action === "retry") {
    const id = Number(body.batchId);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Choose a valid batch." }, 400);
    const provider = await configuredProvider();
    if (!provider) return json({ error: "Configure an SMS provider in SMS Settings before retrying." }, 400);
    const [rows] = await db.query(
      "SELECT id, mobile FROM student_notification_recipients WHERE batch_id = ? AND status = 'Sent' AND sms_status IN ('Failed','Queued')",
      [id],
    );
    const [batch] = await db.query("SELECT title, body FROM student_notification_batches WHERE id = ?", [id]);
    const first = (batch as Row[])[0];
    if (!first) return json({ error: "Choose a valid batch." }, 400);
    let sent = 0;
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.mobile), `${first.title}. ${first.body}`.slice(0, 480));
      if (result.ok) {
        sent += 1;
        await db.query("UPDATE student_notification_recipients SET sms_status='Sent', sms_detail=NULL, provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        await db.query("UPDATE student_notification_recipients SET sms_status='Failed', sms_detail=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
    return json({ ok: true, sent, attempted: (rows as Row[]).length });
  }

  if (body.action !== "send") return json({ error: "Unknown action." }, 400);

  const title = clean(body.title, 120);
  const text = clean(body.body, 600);
  const linkKey = (Object.keys(LINKS) as LinkKey[]).find((key) => key === body.linkKey);
  const wantsSms = Array.isArray(body.channels) && body.channels.includes("SMS");
  const channels = wantsSms ? "InApp,SMS" : "InApp";
  const delivery = body.delivery === "Scheduled" ? "Scheduled" : "Now";
  const scheduledFor = delivery === "Scheduled" ? clean(body.scheduledFor, 30) : "";
  const filters = filtersFrom(body as Row);

  if (title.length < 3) return json({ error: "Write a title of at least 3 characters." }, 400);
  if (text.length < 10) return json({ error: "Write a message of at least 10 characters." }, 400);
  if (!linkKey) return json({ error: "Choose a linked screen for the notification." }, 400);
  if (delivery === "Scheduled" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledFor)) return json({ error: "Choose a valid schedule date and time." }, 400);
  if (delivery === "Scheduled" && Date.parse(scheduledFor) <= Date.now()) return json({ error: "The schedule must be in the future." }, 400);

  const students = await buildStudents(request, filters);
  if (students.length === 0) return json({ error: "No students match these filters." }, 400);
  const eligible = students.filter((student) => student.eligible);
  if (delivery === "Now" && eligible.length === 0) return json({ error: "Every student in this audience is skipped. Nothing to send." }, 400);

  const provider = await configuredProvider();
  const optedOut = await optedOutMobiles();
  const smsOffParents = await parentsSmsOff();
  const link = LINKS[linkKey].path;
  const connection = await db.getConnection();
  let batchId = 0;
  let no = "";
  try {
    await connection.beginTransaction();
    no = await batchNo();
    const [result] = await connection.query(
      `INSERT INTO student_notification_batches SET batch_no=?, campus=?, class_name=?, section_name=?, title=?, body=?, link_key=?, channels=?, delivery=?, scheduled_for=?, recipient_count=?, created_by=?`,
      [no, filters.campus || null, filters.className || null, filters.sectionName || null, title, text, linkKey, channels, delivery,
        scheduledFor ? `${scheduledFor.replace("T", " ")}:00` : null, students.length, user.name ?? user.email ?? "User"],
    );
    batchId = (result as { insertId: number }).insertId;

    const seenMobiles = new Set<string>();
    for (const student of students) {
      if (!student.eligible) {
        await connection.query(
          "INSERT INTO student_notification_recipients SET batch_id=?, admission_no=?, student_name=?, class_label=?, parent_id=?, guardian_name=?, mobile=?, status='Skipped', skip_reason=?",
          [batchId, student.admissionNo, student.name, student.classLabel, student.parentId, student.guardian || null, student.mobile || null, student.reason],
        );
        continue;
      }
      let notificationId: number | null = null;
      if (delivery === "Now") {
        const [note] = await connection.query(
          "INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link) VALUES ('parent', ?, 'Student notice', ?, ?, ?)",
          [student.parentId, title, render(text, student, "School"), link],
        );
        notificationId = (note as { insertId: number }).insertId;
        await connection.query(
          "INSERT INTO notification_deliveries (notification_id, channel, status, detail) VALUES (?, 'InApp', 'Sent', 'Inbox entry created')",
          [notificationId],
        );
      }
      const mobile = student.mobile;
      let skipSms: string | null = null;
      if (wantsSms) {
        if (!mobile) skipSms = "No guardian mobile on record";
        else if (optedOut.has(mobile)) skipSms = "Guardian opted out of SMS";
        else if (student.parentId !== null && smsOffParents.has(student.parentId)) skipSms = "Guardian turned SMS off in inbox preferences";
        else if (seenMobiles.has(mobile)) skipSms = "Number shared with another recipient";
        seenMobiles.add(mobile);
      }
      const smsStatus = !wantsSms ? "Not requested" : skipSms ? "Skipped" : "Queued";
      const smsDetail = skipSms ?? (delivery === "Scheduled" ? "Waiting for the scheduled send" : provider ? null : "No SMS provider configured (Settings → SMS Settings).");
      await connection.query(
        `INSERT INTO student_notification_recipients SET batch_id=?, admission_no=?, student_name=?, class_label=?, parent_id=?, guardian_name=?, mobile=?, status=?, notification_id=?, sms_status=?, sms_detail=?`,
        [batchId, student.admissionNo, student.name, student.classLabel, student.parentId, student.guardian || null, mobile || null,
          delivery === "Scheduled" ? "Scheduled" : "Sent", notificationId, smsStatus, smsDetail],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("Notification to students batch failed", error);
    return json({ error: "The notification batch could not be saved." }, 500);
  } finally {
    connection.release();
  }

  // SMS dispatch only for "Now" batches with a configured provider; never marked Sent without acceptance.
  let smsSent = 0;
  let smsFailed = 0;
  if (delivery === "Now" && wantsSms && provider) {
    const [rows] = await db.query(
      "SELECT id, mobile FROM student_notification_recipients WHERE batch_id = ? AND sms_status = 'Queued'",
      [batchId],
    );
    for (const row of rows as Row[]) {
      const result = await sendSms(String(row.mobile), `${title}. ${text}`.slice(0, 480));
      if (result.ok) {
        smsSent += 1;
        await db.query("UPDATE student_notification_recipients SET sms_status='Sent', provider_ref=? WHERE id=?", [result.providerRef, row.id]);
      } else {
        smsFailed += 1;
        await db.query("UPDATE student_notification_recipients SET sms_status='Failed', sms_detail=? WHERE id=?", [result.error.slice(0, 255), row.id]);
      }
    }
  }
  const inbox = delivery === "Now" ? eligible.length : 0;
  return json({
    ok: true, batchNo: no, eligible: eligible.length, skipped: students.length - eligible.length,
    inbox, smsSent, smsFailed, scheduled: delivery === "Scheduled",
  });
}
