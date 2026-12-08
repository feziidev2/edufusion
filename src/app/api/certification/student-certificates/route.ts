import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { examRows, type ExamRow } from "@/lib/exam-workflow";
import type { SessionUser } from "@/lib/session";
import {
  certificateTemplates, certificateTypes, type CertificateDraft, type CertificateRecord, type CertificateRow,
  type CertificateSignatory, type CertificateSnapshot, type CertificateStudent,
} from "@/lib/student-certificates";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, values = []) => db.query(sql, values).then(([rows]) => rows as ExamRow[]);
const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const clock = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Karachi" });
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const date = (value: unknown) => value instanceof Date ? day.format(value) : String(value || "").slice(0, 10);
const admin = (user: SessionUser) => user.role === "admin";
const staff = (user: SessionUser) => admin(user) || user.role === "staff";

class CertificateError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}
function failure(error: unknown) {
  if (error instanceof CertificateError) return json({ error: error.message }, error.status);
  console.error("Student certificate operation failed", error instanceof Error ? error.name : "Unknown error");
  return json({ error: "The certificate operation could not be completed." }, 500);
}

const source = ` FROM student_certificates c
  LEFT JOIN students s ON s.id = c.student_id AND COALESCE(s.campus, '') = c.campus
  LEFT JOIN student_certificates r ON r.replaces_id = c.id`;

function scope(user: SessionUser, campus: string) {
  return {
    sql: (campus ? " AND c.campus = ?" : "") + (admin(user) ? "" : " AND c.created_by_id = ?"),
    params: [...(campus ? [campus] : []), ...(admin(user) ? [] : [user.id])],
  };
}

function student(row: ExamRow): CertificateStudent {
  return { id: Number(row.id), name: String(row.full_name ?? ""), admission: String(row.admission_no ?? ""),
    campus: String(row.campus ?? ""), className: String(row.grade ?? ""), section: String(row.section ?? ""), status: String(row.status ?? "") };
}

function snapshot(row: ExamRow): CertificateSnapshot | null {
  if (!row.snapshot) return null;
  return (typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot) as CertificateSnapshot;
}

function summary(row: ExamRow): CertificateRow {
  const original = snapshot(row);
  return {
    id: Number(row.id), name: original?.student.name || String(row.saved_name || row.student_name || ""), admission: original?.student.admission || String(row.saved_admission || row.admission_no || ""),
    campus: String(row.campus), type: row.certificate_type as CertificateRow["type"],
    issueDate: date(row.issue_date), status: row.status as CertificateRow["status"], number: String(row.certificate_no || ""),
    replacesId: Number(row.replaces_id) || null, replacementId: Number(row.replacement_id) || null,
  };
}

function form(row: ExamRow): CertificateDraft {
  return { studentId: Number(row.student_id), type: row.certificate_type as CertificateDraft["type"],
    issueDate: date(row.issue_date), template: row.template as CertificateDraft["template"],
    purpose: String(row.purpose), remarks: String(row.remarks), signatory: String(row.signatory_key) };
}

async function getRow(q: Query, id: number, user: SessionUser, campus: string, lock = false) {
  const boundary = scope(user, campus);
  const select = lock ? "SELECT c.* FROM student_certificates c" :
    "SELECT c.*, s.full_name AS student_name, s.admission_no, r.id AS replacement_id" + source;
  const [row] = await q(select + " WHERE c.id = ?" + boundary.sql + (lock ? " FOR UPDATE" : ""), [id, ...boundary.params]);
  if (!row) throw new CertificateError("The certificate is unavailable in this scope.", 404);
  return row;
}

async function getRecord(q: Query, id: number, user: SessionUser, campus: string): Promise<CertificateRecord> {
  const row = await getRow(q, id, user, campus);
  const events = await q("SELECT id, event, actor, note, occurred_at FROM student_certificate_events WHERE certificate_id = ? ORDER BY id DESC", [id]);
  return {
    ...summary(row), form: form(row), revision: Number(row.revision), snapshot: snapshot(row), code: String(row.verification_code || ""),
    history: events.map((Event) => ({ id: Number(Event.id), event: String(Event.event), actor: String(Event.actor), note: String(Event.note || ""),
      occurred: Event.occurred_at instanceof Date ? clock.format(Event.occurred_at) : String(Event.occurred_at || "") })),
  };
}

async function readStudent(q: Query, id: number, campus: string, lock = false) {
  const [row] = await q("SELECT id, full_name, admission_no, grade, section, status, campus FROM students WHERE id = ?" +
    (campus ? " AND campus = ?" : "") + (lock ? " FOR UPDATE" : ""), [id, ...(campus ? [campus] : [])]);
  if (!row) throw new CertificateError("Choose a student from the selected campus.", 404);
  return student(row);
}

async function catalog(q: Query, selected: CertificateStudent) {
  const [[profile], [campus], candidates, [exit]] = await Promise.all([
    q("SELECT school_name, logo FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    q("SELECT principal FROM campuses WHERE name = ?", [selected.campus]),
    q(`SELECT id, CONCAT_WS(' ', NULLIF(first_name, ''), NULLIF(last_name, '')) AS name, designation
      FROM staff WHERE campus = ? AND status IN ('Active','Probation') AND LOWER(designation) REGEXP 'principal|headteacher|head teacher|headmaster|headmistress|director'
      ORDER BY name, id`, [selected.campus]),
    q("SELECT id, action_type, action_date FROM student_transfer_tc WHERE admission_no = ? ORDER BY action_date DESC, id DESC LIMIT 1", [selected.admission]),
  ]);
  const logo = String(profile?.logo || "");
  const school = { name: String(profile?.school_name || "EduFusion School"), logo: /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[a-z0-9+/]+=*$/i.test(logo) ? logo : "" };
  const signatories: CertificateSignatory[] = [
    { key: "principal", name: clean(campus?.principal), title: "Principal / authorized signatory" },
    ...candidates.map((row) => ({ key: `staff-${row.id}`, name: String(row.name), title: String(row.designation) })),
  ];
  const leaving = selected.status === "Transferred" && exit ?
    { id: Number(exit.id), date: date(exit.action_date), type: exit.action_type === "TC" ? "TC" as const : "Transfer" as const } : null;
  return { student: selected, school, signatories, leaving };
}

function readDraft(body: Record<string, unknown>): CertificateDraft {
  const draft = { studentId: Number(body.studentId), type: body.type as CertificateDraft["type"], template: body.template as CertificateDraft["template"],
    issueDate: clean(body.issueDate), purpose: clean(body.purpose), remarks: clean(body.remarks), signatory: clean(body.signatory) };
  const parsed = new Date(draft.issueDate + "T00:00:00Z");
  if (!validId(draft.studentId) || !certificateTypes.includes(draft.type) || !certificateTemplates.includes(draft.template)) {
    throw new CertificateError("Choose a student, certificate type and template.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.issueDate) || draft.issueDate < "1000-01-01" ||
    !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== draft.issueDate) throw new CertificateError("Enter a valid issue date.");
  if (!draft.purpose || draft.purpose.length > 180 || draft.remarks.length > 750 || !/^(?:principal|staff-\d{1,20})$/.test(draft.signatory)) {
    throw new CertificateError("Enter a purpose and select a signatory. Keep purpose within 180 characters and remarks within 750.");
  }
  return draft;
}

async function makeSnapshot(q: Query, row: ExamRow): Promise<CertificateSnapshot> {
  const draft = form(row);
  const chosen = await readStudent(q, draft.studentId, String(row.campus), true);
  if (chosen.campus !== String(row.campus)) throw new CertificateError("The student's campus changed. Create a draft in the current campus.", 409);
  const info = await catalog(q, chosen);
  const signatory = info.signatories.find((person) => person.key === draft.signatory);
  if (!signatory) throw new CertificateError("Select a current signatory and verify the draft again.", 409);
  if (draft.type === "Leaving" && (!info.leaving || info.leaving.date > draft.issueDate)) {
    throw new CertificateError("Record the student's departure in Transfer / TC and use an issue date on or after that entry.", 409);
  }
  if ((draft.type === "Character" || draft.type === "Achievement") && !draft.remarks) throw new CertificateError("Enter the verified character statement or achievement in the certificate remarks.");
  return { student: chosen, school: info.school, signatory, leaving: draft.type === "Leaving" ? info.leaving : null };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (!staff(user)) return json({ error: "Staff access required." }, 403);
  const campus = campusFromCookie(request);
  const params = new URL(request.url).searchParams;
  try {
    if (params.has("id")) {
      const id = Number(params.get("id"));
      if (!validId(id)) throw new CertificateError("Choose a certificate.");
      return json(await getRecord(query, id, user, campus));
    }
    if (params.has("studentId")) {
      const id = Number(params.get("studentId"));
      if (!validId(id)) throw new CertificateError("Choose a student.");
      return json(await catalog(query, await readStudent(query, id, campus)));
    }
    if (params.has("search")) {
      const needle = clean(params.get("search")).slice(0, 160);
      const students = await query("SELECT id, full_name, admission_no, grade, section, status, campus FROM students WHERE 1=1" +
        (campus ? " AND campus = ?" : "") + " AND LOCATE(?, CONCAT_WS(' ', full_name, admission_no)) > 0 ORDER BY full_name, id LIMIT 50",
        [...(campus ? [campus] : []), needle]);
      return json({ students: students.map(student) });
    }
    const boundary = scope(user, campus);
    const rows = await query(`SELECT c.id, c.campus, c.certificate_type, c.issue_date, c.status, c.certificate_no, c.replaces_id,
      JSON_UNQUOTE(JSON_EXTRACT(c.snapshot, '$.student.name')) AS saved_name,
      JSON_UNQUOTE(JSON_EXTRACT(c.snapshot, '$.student.admission')) AS saved_admission,
      s.full_name AS student_name, s.admission_no, r.id AS replacement_id` + source +
      " WHERE 1=1" + boundary.sql + " ORDER BY c.id DESC", boundary.params);
    return json({ records: rows.map(summary), canIssue: admin(user), today: day.format(new Date()) });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (!staff(user)) return json({ error: "Staff access required." }, 403);
  const campus = campusFromCookie(request);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Enter a valid certificate action." }, 400);
  const id = Number(body.id || 0);
  const action = clean(body.action);
  if (!["save", "verify", "reopen", "approve", "issue", "revoke", "reissue"].includes(action)) return json({ error: "Choose a valid certificate action." }, 400);
  if (["approve", "issue", "revoke", "reissue"].includes(action) && !admin(user)) return json({ error: "This action requires an administrator." }, 403);
  if (id !== 0 && !validId(id) || !id && action !== "save") return json({ error: "Choose a valid certificate." }, 400);
  const actor = user.name || user.email;
  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const q: Query = (sql, values) => examRows(connection, sql, values);
      const log = (certificate: number, event: string, note = "") => q(
        "INSERT INTO student_certificate_events (certificate_id, event, actor, note) VALUES (?, ?, ?, ?)", [certificate, event, actor, note]);
      const row = id ? await getRow(q, id, user, campus, true) : undefined;
      if (row && Number(row.revision) !== Number(body.revision)) throw new CertificateError("The certificate changed. Refresh its record before continuing.", 409);
      let recordId = id;
      switch (action) {
        case "save": {
          if (row && row.status !== "Draft") throw new CertificateError("Reopen the certificate before editing.", 409);
          const draft = readDraft(body);
          if (row?.replaces_id && (Number(row.student_id) !== draft.studentId || row.certificate_type !== draft.type)) {
            throw new CertificateError("A replacement must retain the original student and certificate type.");
          }
          const selected = await readStudent(q, draft.studentId, campus, true);
          const info = await catalog(q, selected);
          if (!info.signatories.some((signatory) => signatory.key === draft.signatory)) throw new CertificateError("Choose a signatory for the student's campus.");
          const fields = [draft.studentId, selected.campus, draft.type, draft.template, draft.issueDate, draft.purpose, draft.remarks, draft.signatory];
          const columns = "student_id=?, campus=?, certificate_type=?, template=?, issue_date=?, purpose=?, remarks=?, signatory_key=?";
          if (row) await q("UPDATE student_certificates SET " + columns + ", revision=revision+1 WHERE id=?", [...fields, id]);
          else {
            const [result] = await connection.query("INSERT INTO student_certificates SET " + columns + ", created_by_id=?", [...fields, user.id]);
            recordId = (result as { insertId: number }).insertId;
          }
          await log(recordId, row ? "Draft updated" : "Draft created");
          break;
        }
        case "verify": {
          if (row?.status !== "Draft") throw new CertificateError("Only a draft can be verified.", 409);
          const frozen = await makeSnapshot(q, row);
          await q("UPDATE student_certificates SET status='Verified', snapshot=?, revision=revision+1 WHERE id=?", [JSON.stringify(frozen), id]);
          await log(id, "Student and certificate details verified");
          break;
        }
        case "reopen": {
          if (row?.status !== "Verified" && !(row?.status === "Approved" && admin(user))) throw new CertificateError("This certificate cannot be reopened.", 409);
          await q("UPDATE student_certificates SET status='Draft', snapshot=NULL, revision=revision+1 WHERE id=?", [id]);
          await log(id, "Reopened for editing");
          break;
        }
        case "approve":
        case "issue": {
          const expected = action === "approve" ? "Verified" : "Approved";
          if (row?.status !== expected) throw new CertificateError(`The certificate must be ${expected.toLowerCase()} first.`, 409);
          const live = await makeSnapshot(q, row);
          const frozen = snapshot(row);
          const comparable = (data: CertificateSnapshot) => JSON.stringify(data, (_key, value) => value && typeof value === "object"
            ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value);
          if (!frozen || comparable(live) !== comparable(frozen)) throw new CertificateError("Student, transfer, school or signatory details changed. Reopen and verify the draft again.", 409);
          if (action === "approve") {
            await q("UPDATE student_certificates SET status='Approved', revision=revision+1 WHERE id=?", [id]);
            await log(id, "Approved for signing");
          } else {
            const issueDate = date(row.issue_date);
            if (issueDate > day.format(new Date())) throw new CertificateError("The selected issue date is in the future.", 409);
            const no = `SC-${issueDate.slice(0, 4)}-${String(id).padStart(7, "0")}`;
            const code = randomBytes(16).toString("hex").toUpperCase();
            await q("UPDATE student_certificates SET status='Issued', certificate_no=?, verification_code=?, revision=revision+1 WHERE id=?", [no, code, id]);
            await log(id, "Certificate issued", no);
          }
          break;
        }
        case "revoke": {
          if (row?.status !== "Issued") throw new CertificateError("Only an issued certificate can be revoked.", 409);
          const reason = clean(body.reason);
          if (!reason || reason.length > 320) throw new CertificateError("Enter a revocation reason of up to 320 characters.");
          await q("UPDATE student_certificates SET status='Revoked', revision=revision+1 WHERE id=?", [id]);
          await log(id, "Certificate revoked", reason);
          break;
        }
        case "reissue": {
          if (row?.status !== "Revoked") throw new CertificateError("Reissue starts from a revoked certificate.", 409);
          const [prior] = await q("SELECT id FROM student_certificates WHERE replaces_id = ?", [id]);
          if (prior) throw new CertificateError("A replacement draft already exists for this certificate.", 409);
          const selected = await readStudent(q, Number(row.student_id), campus, true);
          const [result] = await connection.query(`INSERT INTO student_certificates
            (student_id,campus,certificate_type,template,issue_date,purpose,remarks,signatory_key,replaces_id,created_by_id)
            VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [selected.id, selected.campus, row.certificate_type, row.template, day.format(new Date()), row.purpose, row.remarks, row.signatory_key, id, user.id]);
          recordId = (result as { insertId: number }).insertId;
          await log(id, "Replacement draft created", `Draft #${recordId}`);
          await log(recordId, "Replacement draft created", `Replaces ${row.certificate_no}`);
          break;
        }
      }
      const saved = await getRecord(q, recordId, user, campus);
      await connection.commit();
      return json(saved);
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) { return failure(error); }
}

