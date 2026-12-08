import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import type { ExamRow } from "@/lib/exam-workflow";
import type { SessionUser } from "@/lib/session";
import {
  salaryAuthorizedTypes, staffCertificateTemplates, staffCertificateTypes, type StaffCertificateDraft,
  type StaffCertificateRecord, type StaffCertificateRow, type StaffCertificateSnapshot,
  type StaffCertificateStatus, type StaffMember, type StaffSignatory,
} from "@/lib/staff-certificates";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, values = []) => db.query(sql, values).then(([rows]) => rows as ExamRow[]);

const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const clock = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Karachi" });
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const date = (value: unknown) => (value instanceof Date ? day.format(value) : String(value || "").slice(0, 10));
const admin = (user: SessionUser) => user.role === "admin";
const hr = (user: SessionUser) => admin(user) || user.role === "staff" || user.role === "hr";

class CertificateError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
  if (error instanceof CertificateError) return json({ error: error.message }, error.status);
  console.error("Staff certificate operation failed", error instanceof Error ? error.name : "Unknown error");
  return json({ error: "The staff certificate operation could not be completed." }, 500);
}

const source = ` FROM staff_certificates c
  LEFT JOIN staff s ON s.id = c.staff_id AND COALESCE(s.campus, '') = c.campus
  LEFT JOIN staff_certificates r ON r.replaces_id = c.id`;

function scope(user: SessionUser, campus: string) {
  return {
    sql: (campus ? " AND c.campus = ?" : "") + (admin(user) ? "" : " AND c.created_by_id = ?"),
    params: [...(campus ? [campus] : []), ...(admin(user) ? [] : [user.id])],
  };
}

function member(row: ExamRow): StaffMember {
  const name = [row.first_name, row.last_name].filter(Boolean).join(" ").trim() || String(row.name || "");
  return {
    id: Number(row.id), employeeId: String(row.employee_id ?? ""), name,
    designation: String(row.designation ?? ""), department: String(row.department ?? ""),
    campus: String(row.campus ?? ""), joiningDate: date(row.joining_date), status: String(row.status ?? ""),
    employmentType: String(row.employment_type ?? ""), experience: String(row.experience ?? ""),
  };
}

function snapshot(row: ExamRow): StaffCertificateSnapshot | null {
  if (!row.snapshot) return null;
  return (typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot) as StaffCertificateSnapshot;
}

function summary(row: ExamRow): StaffCertificateRow {
  const frozen = snapshot(row);
  return {
    id: Number(row.id),
    name: frozen?.staff.name || String(row.staff_name || ""),
    employeeId: frozen?.staff.employeeId || String(row.employee_id || ""),
    campus: String(row.campus),
    type: row.certificate_type as StaffCertificateRow["type"],
    issueDate: date(row.issue_date),
    status: row.status as StaffCertificateStatus,
    number: String(row.certificate_no || ""),
    replacesId: Number(row.replaces_id) || null,
    replacementId: Number(row.replacement_id) || null,
  };
}

function form(row: ExamRow): StaffCertificateDraft {
  return {
    staffId: Number(row.staff_id),
    type: row.certificate_type as StaffCertificateDraft["type"],
    template: row.template as StaffCertificateDraft["template"],
    issueDate: date(row.issue_date),
    purpose: String(row.purpose || ""),
    remarks: String(row.remarks || ""),
    signatory: String(row.signatory_key || ""),
    includeSalary: Number(row.include_salary) === 1,
  };
}

async function getRow(q: Query, id: number, user: SessionUser, campus: string, lock = false) {
  const boundary = scope(user, campus);
  const select = lock ? "SELECT c.* FROM staff_certificates c" :
    "SELECT c.*, CONCAT_WS(' ', s.first_name, s.last_name) AS staff_name, s.employee_id, r.id AS replacement_id" + source;
  const [row] = await q(select + " WHERE c.id = ?" + boundary.sql + (lock ? " FOR UPDATE" : ""), [id, ...boundary.params]);
  if (!row) throw new CertificateError("The certificate is unavailable in this scope.", 404);
  return row;
}

async function getRecord(q: Query, id: number, user: SessionUser, campus: string): Promise<StaffCertificateRecord> {
  const row = await getRow(q, id, user, campus);
  const events = await q("SELECT id, event, actor, note, occurred_at FROM staff_certificate_events WHERE certificate_id = ? ORDER BY id DESC", [id]);
  return {
    ...summary(row), form: form(row), revision: Number(row.revision), snapshot: snapshot(row), code: String(row.verification_code || ""),
    history: events.map((event) => ({
      id: Number(event.id), event: String(event.event), actor: String(event.actor), note: String(event.note || ""),
      occurred: event.occurred_at instanceof Date ? clock.format(event.occurred_at) : String(event.occurred_at || ""),
    })),
  };
}

async function readStaff(q: Query, id: number, campus: string, lock = false) {
  const [row] = await q("SELECT s.id, s.employee_id, s.first_name, s.last_name, s.designation, s.campus, s.joining_date, s.status," +
    " s.employment_type, s.experience, d.name AS department FROM staff s" +
    " LEFT JOIN departments d ON d.id = s.department_id WHERE s.id = ?" +
    (campus ? " AND s.campus = ?" : "") + (lock ? " FOR UPDATE" : ""), [id, ...(campus ? [campus] : [])]);
  if (!row) throw new CertificateError("Choose a staff member from the selected campus.", 404);
  return member(row);
}

async function catalog(q: Query, selected: StaffMember, user: SessionUser) {
  const [[profile], [campusRow], candidates, [salary]] = await Promise.all([
    q("SELECT school_name, logo FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    q("SELECT principal FROM campuses WHERE name = ?", [selected.campus]),
    q(`SELECT id, CONCAT_WS(' ', NULLIF(first_name, ''), NULLIF(last_name, '')) AS name, designation
      FROM staff WHERE campus = ? AND status IN ('Active','Probation') AND LOWER(designation) REGEXP 'principal|headteacher|head teacher|headmaster|headmistress|director|manager|hr'
      ORDER BY name, id`, [selected.campus]),
    q("SELECT base_salary, allowances FROM salary_structures WHERE staff_id = ? AND is_active = 1 LIMIT 1", [selected.id]),
  ]);
  const logo = String(profile?.logo || "");
  const school = {
    name: String(profile?.school_name || "EduFusion School"),
    logo: /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[a-z0-9+/]+=*$/i.test(logo) ? logo : "",
  };
  const signatories: StaffSignatory[] = [
    { key: "principal", name: clean(campusRow?.principal), title: "Principal / authorized signatory" },
    ...candidates.map((row) => ({ key: `staff-${row.id}`, name: String(row.name), title: String(row.designation) })),
  ];
  const base = Number(salary?.base_salary || 0);
  const allowances = Number(salary?.allowances || 0);
  const salaryAvailable = base > 0 || allowances > 0;
  return {
    staff: selected,
    school,
    signatories,
    salaryAvailable,
    salary: salaryAvailable ? {
      base: base.toFixed(2), allowances: allowances.toFixed(2), total: (base + allowances).toFixed(2), currency: "PKR",
    } : null,
    canQuoteSalary: admin(user),
    authorizedTypes: salaryAuthorizedTypes,
  };
}

function readDraft(body: Record<string, unknown>): StaffCertificateDraft {
  const draft: StaffCertificateDraft = {
    staffId: Number(body.staffId),
    type: body.type as StaffCertificateDraft["type"],
    template: body.template as StaffCertificateDraft["template"],
    issueDate: clean(body.issueDate),
    purpose: clean(body.purpose),
    remarks: clean(body.remarks),
    signatory: clean(body.signatory),
    includeSalary: body.includeSalary === true || body.includeSalary === "true" || body.includeSalary === 1,
  };
  const parsed = new Date(draft.issueDate + "T00:00:00Z");
  if (!validId(draft.staffId) || !staffCertificateTypes.includes(draft.type) || !staffCertificateTemplates.includes(draft.template)) {
    throw new CertificateError("Choose a staff member, certificate type and template.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.issueDate) || draft.issueDate < "1000-01-01" ||
    !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== draft.issueDate) {
    throw new CertificateError("Enter a valid issue date.");
  }
  if (!draft.purpose || draft.purpose.length > 180 || draft.remarks.length > 750 ||
    !/^(?:principal|staff-\d{1,20})$/.test(draft.signatory)) {
    throw new CertificateError("Enter a purpose and select a signatory. Keep purpose within 180 characters and remarks within 750.");
  }
  return draft;
}

async function makeSnapshot(q: Query, row: ExamRow, user: SessionUser): Promise<StaffCertificateSnapshot> {
  const draft = form(row);
  const chosen = await readStaff(q, draft.staffId, String(row.campus), true);
  if (chosen.campus !== String(row.campus)) {
    throw new CertificateError("The staff member's campus changed. Create a draft in the current campus.", 409);
  }
  const info = await catalog(q, chosen, user);
  const signatory = info.signatories.find((person) => person.key === draft.signatory);
  if (!signatory) throw new CertificateError("Select a current signatory and verify the draft again.", 409);
  if (draft.issueDate < chosen.joiningDate) {
    throw new CertificateError("The issue date cannot be earlier than the joining date in the staff record.", 409);
  }
  if ((draft.type === "Experience" || draft.type === "Service") && !draft.remarks) {
    throw new CertificateError("Describe the verified experience or service in certificate remarks.");
  }
  if (draft.includeSalary) {
    if (!salaryAuthorizedTypes.includes(draft.type)) {
      throw new CertificateError("Salary figures may only be quoted on an employment certificate.", 409);
    }
    if (!admin(user)) throw new CertificateError("Only an administrator may include salary figures.", 403);
    if (!info.salary) throw new CertificateError("No active salary structure exists for this staff member.", 409);
  }
  const salary = draft.includeSalary ? info.salary : null;
  return { staff: chosen, school: info.school, signatory, salary };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (!hr(user)) return json({ error: "HR access required." }, 403);
  const campus = campusFromCookie(request);
  const params = new URL(request.url).searchParams;
  try {
    if (params.has("id")) {
      const id = Number(params.get("id"));
      if (!validId(id)) throw new CertificateError("Choose a certificate.");
      return json(await getRecord(query, id, user, campus));
    }
    if (params.has("staffId")) {
      const id = Number(params.get("staffId"));
      if (!validId(id)) throw new CertificateError("Choose a staff member.");
      return json(await catalog(query, await readStaff(query, id, campus), user));
    }
    if (params.has("search")) {
      const needle = clean(params.get("search")).slice(0, 160);
      const rows = await query("SELECT s.id, s.employee_id, s.first_name, s.last_name, s.designation, s.campus, s.joining_date," +
        " s.status, s.employment_type, s.experience, d.name AS department FROM staff s" +
        " LEFT JOIN departments d ON d.id = s.department_id WHERE 1=1" +
        (campus ? " AND s.campus = ?" : "") +
        " AND LOCATE(?, CONCAT_WS(' ', s.first_name, s.last_name, s.employee_id, s.designation)) > 0" +
        " ORDER BY s.first_name, s.id LIMIT 50", [...(campus ? [campus] : []), needle]);
      return json({ staff: rows.map(member) });
    }
    const boundary = scope(user, campus);
    const rows = await query("SELECT c.id, c.campus, c.certificate_type, c.issue_date, c.status, c.certificate_no, c.replaces_id," +
      " CONCAT_WS(' ', s.first_name, s.last_name) AS staff_name, s.employee_id, r.id AS replacement_id" + source +
      " WHERE 1=1" + boundary.sql + " ORDER BY c.id DESC", boundary.params);
    return json({
      records: rows.map(summary),
      canIssue: admin(user),
      canQuoteSalary: admin(user),
      today: day.format(new Date()),
    });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (!hr(user)) return json({ error: "HR access required." }, 403);
  const campus = campusFromCookie(request);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Enter a valid certificate action." }, 400);
  const id = Number(body.id || 0);
  const action = clean(body.action);
  if (!["save", "verify", "reopen", "approve", "issue", "revoke", "reissue"].includes(action)) {
    return json({ error: "Choose a valid certificate action." }, 400);
  }
  if (["approve", "issue", "revoke", "reissue"].includes(action) && !admin(user)) {
    return json({ error: "This action requires an administrator." }, 403);
  }
  if ((id !== 0 && !validId(id)) || (!id && action !== "save")) return json({ error: "Choose a valid certificate." }, 400);
  const actor = user.name || user.email;
  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const q: Query = (sql, values) => connection.query(sql, values).then(([rows]) => rows as ExamRow[]);
      const log = (certificate: number, event: string, note = "") =>
        q("INSERT INTO staff_certificate_events (certificate_id, event, actor, note) VALUES (?, ?, ?, ?)", [certificate, event, actor, note]);
      const row = id ? await getRow(q, id, user, campus, true) : undefined;
      if (row && Number(row.revision) !== Number(body.revision)) {
        throw new CertificateError("The certificate changed. Refresh its record before continuing.", 409);
      }
      let recordId = id;
      switch (action) {
        case "save": {
          if (row && row.status !== "Draft") throw new CertificateError("Reopen the certificate before editing.", 409);
          const draft = readDraft(body);
          if (row?.replaces_id && (Number(row.staff_id) !== draft.staffId || row.certificate_type !== draft.type)) {
            throw new CertificateError("A replacement must retain the original staff member and certificate type.");
          }
          const selected = await readStaff(q, draft.staffId, campus, true);
          const info = await catalog(q, selected, user);
          if (!info.signatories.some((signatory) => signatory.key === draft.signatory)) {
            throw new CertificateError("Choose a signatory for the staff member's campus.");
          }
          if (draft.includeSalary && (!salaryAuthorizedTypes.includes(draft.type) || !admin(user) || !info.salary)) {
            throw new CertificateError("Salary figures may only be quoted on an employment certificate by an administrator.");
          }
          if (draft.issueDate < selected.joiningDate) {
            throw new CertificateError("The issue date cannot be earlier than the joining date in the staff record.", 409);
          }
          const fields = [draft.staffId, selected.campus, draft.type, draft.template, draft.issueDate, draft.purpose, draft.remarks, draft.signatory, draft.includeSalary ? 1 : 0];
          const columns = "staff_id=?, campus=?, certificate_type=?, template=?, issue_date=?, purpose=?, remarks=?, signatory_key=?, include_salary=?";
          if (row) await q("UPDATE staff_certificates SET " + columns + ", revision=revision+1 WHERE id=?", [...fields, id]);
          else {
            const [result] = await connection.query("INSERT INTO staff_certificates SET " + columns + ", created_by_id=?", [...fields, user.id]);
            recordId = (result as { insertId: number }).insertId;
          }
          await log(recordId, row ? "Draft updated" : "Draft created");
          break;
        }
        case "verify": {
          if (row?.status !== "Draft") throw new CertificateError("Only a draft can be verified.", 409);
          const frozen = await makeSnapshot(q, row, user);
          await q("UPDATE staff_certificates SET status='Verified', snapshot=?, revision=revision+1 WHERE id=?", [JSON.stringify(frozen), id]);
          await log(id, "HR verified service history, designation and signatory");
          break;
        }
        case "reopen": {
          if (row?.status !== "Verified" && !(row?.status === "Approved" && admin(user))) {
            throw new CertificateError("This certificate cannot be reopened.", 409);
          }
          await q("UPDATE staff_certificates SET status='Draft', snapshot=NULL, revision=revision+1 WHERE id=?", [id]);
          await log(id, "Reopened for editing");
          break;
        }
        case "approve":
        case "issue": {
          const expected = action === "approve" ? "Verified" : "Approved";
          if (row?.status !== expected) throw new CertificateError(`The certificate must be ${expected.toLowerCase()} first.`, 409);
          const live = await makeSnapshot(q, row, user);
          const frozen = snapshot(row);
          const comparable = (data: StaffCertificateSnapshot) => JSON.stringify(data, (_key, value) => value && typeof value === "object"
            ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value);
          if (!frozen || comparable(live) !== comparable(frozen)) {
            throw new CertificateError("Staff, salary, school or signatory details changed. Reopen and verify the draft again.", 409);
          }
          if (action === "approve") {
            await q("UPDATE staff_certificates SET status='Approved', revision=revision+1 WHERE id=?", [id]);
            await log(id, "Approved for signatory");
          } else {
            const issueDate = date(row.issue_date);
            if (issueDate > day.format(new Date())) throw new CertificateError("The selected issue date is in the future.", 409);
            const no = `STC-${issueDate.slice(0, 4)}-${String(id).padStart(6, "0")}`;
            const code = randomBytes(16).toString("hex").toUpperCase();
            await q("UPDATE staff_certificates SET status='Issued', certificate_no=?, verification_code=?, revision=revision+1 WHERE id=?", [no, code, id]);
            await log(id, "Certificate issued", no);
          }
          break;
        }
        case "revoke": {
          if (row?.status !== "Issued") throw new CertificateError("Only an issued certificate can be revoked.", 409);
          const reason = clean(body.reason);
          if (!reason || reason.length > 320) throw new CertificateError("Enter a revocation reason of up to 320 characters.");
          await q("UPDATE staff_certificates SET status='Revoked', revision=revision+1 WHERE id=?", [id]);
          await log(id, "Certificate revoked", reason);
          break;
        }
        case "reissue": {
          if (row?.status !== "Revoked") throw new CertificateError("Reissue starts from a revoked certificate.", 409);
          const [prior] = await q("SELECT id FROM staff_certificates WHERE replaces_id = ?", [id]);
          if (prior) throw new CertificateError("A replacement draft already exists for this certificate.", 409);
          const selected = await readStaff(q, Number(row.staff_id), campus, true);
          const [result] = await connection.query(`INSERT INTO staff_certificates
            (staff_id,campus,certificate_type,template,issue_date,purpose,remarks,signatory_key,include_salary,replaces_id,created_by_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          [selected.id, selected.campus, row.certificate_type, row.template, day.format(new Date()), row.purpose, row.remarks,
            row.signatory_key, row.include_salary, id, user.id]);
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
