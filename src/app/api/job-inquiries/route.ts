import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";

const STATUSES = ["New", "Shortlisted", "Interview", "Selected", "Rejected", "On Hold", "Staff Created"] as const;
const text = (value: unknown, max = 255) => typeof value === "string" ? value.trim().slice(0, max) : "";
const allowed = (value: unknown, values: readonly string[]) => values.includes(String(value));
const isHr = (role: string) => ["admin", "hr"].includes(role.toLowerCase());
const validDateTime = (value: unknown) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text(value, 16)) ? text(value, 16).replace("T", " ") + ":00" : null;

function readCv(value: unknown) {
  const raw = text(value, 8_000_000);
  const match = raw.match(/^data:(application\/(?:pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const data = Buffer.from(match[2], "base64");
  return data.length > 0 && data.length <= 5_000_000 ? { mime: match[1], data } : null;
}

async function retentionMonths() {
  const [rows] = await db.query("SELECT setting_value AS value FROM school_settings WHERE setting_key = 'job_cv_retention_months' LIMIT 1");
  return Math.min(120, Math.max(1, Number((rows as { value?: string }[])[0]?.value) || 24));
}

async function nextApplicationNo(connection: Awaited<ReturnType<typeof db.getConnection>>) {
  const year = new Date().getFullYear();
  const [rows] = await connection.query("SELECT applicant_no AS no FROM job_applications WHERE applicant_no LIKE ? ORDER BY applicant_no DESC LIMIT 1", [`JOB-${year}-%`]);
  const current = (rows as { no?: string }[])[0]?.no?.match(/(\d+)$/)?.[1];
  return `JOB-${year}-${String(Number(current ?? 0) + 1).padStart(4, "0")}`;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user || !isHr(user.role)) return NextResponse.json({ error: "CV Bank is restricted to HR and administrators." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "j.campus");
  try {
    const retention = await retentionMonths();
    await db.query(
      `UPDATE job_applications SET archived_at = NOW()
       WHERE archived_at IS NULL AND status IN ('Rejected','Staff Created')
         AND updated_at < DATE_SUB(NOW(), INTERVAL ? MONTH)`,
      [retention],
    );
    const id = Number(params.get("id"));
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    if (Number.isInteger(id) && id > 0) { conditions.push("j.id = ?"); values.push(id); }
    if (scope.sql) { conditions.push(scope.sql); values.push(...scope.values); }
    if (params.get("archived") !== "1") conditions.push("j.archived_at IS NULL");
    const status = text(params.get("status"), 30);
    if (status && allowed(status, STATUSES)) { conditions.push("j.status = ?"); values.push(status); }
    const campus = text(params.get("campus"), 100);
    if (campus) { conditions.push("j.campus = ?"); values.push(campus); }
    const q = text(params.get("q"), 100);
    if (q) {
      conditions.push("(j.applicant_no LIKE ? OR j.applicant_name LIKE ? OR j.phone LIKE ? OR j.email LIKE ? OR j.position LIKE ?)");
      const like = `%${q}%`; values.push(like, like, like, like, like);
    }
    const [rows] = await db.query(
      `SELECT j.id, j.applicant_no AS applicantNo, j.applicant_name AS applicantName,
              COALESCE(j.phone, '') AS phone, COALESCE(j.email, '') AS email, j.position,
              j.cv_filename AS cvFilename, COALESCE(j.experience, '') AS experience,
              COALESCE(j.qualification, '') AS qualification, COALESCE(j.source, '') AS source,
              j.campus, COALESCE(CAST(j.expected_salary AS CHAR), '') AS expectedSalary,
              COALESCE(j.availability, '') AS availability, j.status,
              COALESCE(j.interviewer, '') AS interviewer,
              COALESCE(DATE_FORMAT(j.interview_at, '%Y-%m-%dT%H:%i'), '') AS interviewAt,
              COALESCE(j.interview_notes, '') AS interviewNotes,
              COALESCE(CAST(j.interview_score AS CHAR), '') AS interviewScore,
              COALESCE(j.staff_id, 0) AS staffId,
              COALESCE(DATE_FORMAT(j.archived_at, '%Y-%m-%d %H:%i'), '') AS archivedAt,
              DATE_FORMAT(j.created_at, '%Y-%m-%d') AS receivedAt
       FROM job_applications j ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY j.archived_at IS NOT NULL, j.updated_at DESC LIMIT 500`, values,
    );
    const applications = rows as Record<string, unknown>[];
    const summary = { total: applications.length, newCount: 0, shortlisted: 0, interviews: 0, selected: 0, archived: 0 };
    for (const row of applications) {
      if (row.status === "New") summary.newCount += 1;
      if (row.status === "Shortlisted") summary.shortlisted += 1;
      if (row.status === "Interview") summary.interviews += 1;
      if (row.status === "Selected") summary.selected += 1;
      if (row.archivedAt) summary.archived += 1;
    }
    return NextResponse.json({ applications, summary, retentionMonths: retention, canAccessCv: true });
  } catch (error) {
    console.error("Job inquiries query failed:", error);
    return NextResponse.json({ error: "Job inquiries could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user || !isHr(user.role)) return NextResponse.json({ error: "CV Bank is restricted to HR and administrators." }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid application payload." }, { status: 400 });
  const name = text(body.applicantName, 160);
  const phone = text(body.phone, 30);
  const email = text(body.email, 150);
  const position = text(body.position, 120);
  const cv = readCv(body.cvDataUrl);
  if (!name) return NextResponse.json({ error: "Applicant name is required." }, { status: 400 });
  if (!phone && !email) return NextResponse.json({ error: "Phone or email is required." }, { status: 400 });
  if (!position) return NextResponse.json({ error: "Position is required." }, { status: 400 });
  if (!cv) return NextResponse.json({ error: "Attach a PDF, DOC or DOCX CV up to 5 MB." }, { status: 400 });
  const expectedSalary = Number(body.expectedSalary);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const applicantNo = await nextApplicationNo(connection);
    const [result] = await connection.query(
      `INSERT INTO job_applications
       (applicant_no, applicant_name, phone, email, position, cv_filename, cv_mime, cv_data,
        experience, qualification, source, campus, expected_salary, availability, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [applicantNo, name, phone || null, email || null, position, text(body.cvFilename, 200) || "cv",
       cv.mime, cv.data, text(body.experience, 160) || null, text(body.qualification, 200) || null,
       text(body.source, 60) || null, text(body.campus, 100) || "Main Campus",
       Number.isFinite(expectedSalary) && expectedSalary >= 0 ? expectedSalary : null,
       text(body.availability, 120) || null, user.name],
    );
    const id = Number((result as { insertId: number }).insertId);
    await connection.query("INSERT INTO job_application_events (application_id, event_type, to_status, note, actor) VALUES (?, 'Received', 'New', ?, ?)", [id, `Application received for ${position}.`, user.name]);
    await connection.commit();
    return NextResponse.json({ id, applicantNo }, { status: 201 });
  } catch (error) {
    await connection.rollback(); console.error("Job application creation failed:", error);
    return NextResponse.json({ error: "Job application could not be saved." }, { status: 500 });
  } finally { connection.release(); }
}

export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user || !isHr(user.role)) return NextResponse.json({ error: "CV Bank is restricted to HR and administrators." }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid update payload." }, { status: 400 });
  if (body.action === "settings") {
    const months = Math.min(120, Math.max(1, Number(body.retentionMonths) || 24));
    await db.query("INSERT INTO school_settings (setting_key, setting_value) VALUES ('job_cv_retention_months', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [String(months)]);
    return NextResponse.json({ retentionMonths: months });
  }
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Select a valid application." }, { status: 400 });
  const [currentRows] = await db.query("SELECT status FROM job_applications WHERE id = ?", [id]);
  const current = (currentRows as { status: string }[])[0];
  if (!current) return NextResponse.json({ error: "Application not found." }, { status: 404 });
  if (body.action === "archive") {
    await db.query("UPDATE job_applications SET archived_at = IF(archived_at IS NULL, NOW(), NULL) WHERE id = ?", [id]);
    await db.query("INSERT INTO job_application_events (application_id, event_type, from_status, to_status, note, actor) VALUES (?, 'Archive', ?, ?, ?, ?)", [id, current.status, current.status, text(body.note, 1000) || "Archive state changed.", user.name]);
    return NextResponse.json({ id });
  }
  const status = allowed(body.status, STATUSES) ? String(body.status) : current.status;
  const score = Number(body.interviewScore);
  await db.query(
    `UPDATE job_applications SET status = ?, interviewer = ?, interview_at = ?, interview_notes = ?, interview_score = ? WHERE id = ?`,
    [status, text(body.interviewer, 120) || null, validDateTime(body.interviewAt), text(body.interviewNotes, 5000) || null,
     Number.isFinite(score) && score >= 0 && score <= 100 ? score : null, id],
  );
  await db.query(
    "INSERT INTO job_application_events (application_id, event_type, from_status, to_status, note, actor) VALUES (?, 'Status', ?, ?, ?, ?)",
    [id, current.status, status, text(body.interviewNotes, 1000) || `Moved to ${status}.`, user.name],
  );
  return NextResponse.json({ id, status });
}
