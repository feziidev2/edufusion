import { randomBytes, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { findStoredFile, moveStoredFileToCampus, writeCampusFile } from "@/lib/campus-storage";

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const oneOf = (value: unknown, allowed: readonly string[], fallback: string) => allowed.includes(String(value)) ? String(value) : fallback;
const genders = ["Male", "Female", "Other"] as const;
const employmentTypes = ["Full-Time", "Part-Time", "Contract", "Visiting"] as const;
const shifts = ["Morning", "Evening", "Night"] as const;
const statuses = ["Probation", "Active", "On Leave", "Resigned", "Terminated"] as const;
const verificationStatuses = ["Draft", "HR Verified", "Admin Approved"] as const;
const accountStatuses = ["Not Invited", "Invite Pending", "Active", "Revoked"] as const;
const settlementStatuses = ["Not Required", "Pending", "In Progress", "Settled"] as const;
const documentStatuses = ["Pending", "Verified", "Rejected"] as const;

type StaffDocumentInput = { name: string; type: string; reference: string; status: string };
type TeachingAssignmentInput = { className: string; sectionName: string; subjectName: string };
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const DOCUMENT_EXTENSIONS = new Set(["pdf", "png", "jpg", "jpeg", "webp", "doc", "docx"]);

async function staffPayload(request: Request): Promise<{ body: Record<string, unknown>; files: Map<number, File> }> {
  if (!request.headers.get("content-type")?.includes("multipart/form-data")) {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new Error("Invalid staff payload.");
    return { body, files: new Map() };
  }
  const form = await request.formData();
  const raw = form.get("payload");
  if (typeof raw !== "string") throw new Error("Invalid staff payload.");
  const body = JSON.parse(raw) as Record<string, unknown>;
  if (!body || typeof body !== "object" || !Array.isArray(body.documents)) throw new Error("Invalid staff documents.");
  if (body.documents.length > 20) throw new Error("A staff record can have at most 20 documents.");
  const files = new Map<number, File>();
  for (let index = 0; index < body.documents.length; index += 1) {
    const file = form.get(`documentFile${index}`);
    if (!(file instanceof File)) continue;
    if (file.size === 0) throw new Error("The selected document is empty.");
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!DOCUMENT_EXTENSIONS.has(extension)) throw new Error("Upload a PDF, image, Word, or DOCX file.");
    if (file.size > MAX_DOCUMENT_BYTES) throw new Error("Each document must be 5 MB or smaller.");
    files.set(index, file);
  }
  return { body, files };
}

function documentFileName(staffId: number, reference: string): string | null {
  const match = reference.match(new RegExp(`^/api/staff/${staffId}/documents/([a-f0-9-]{36}\\.(?:pdf|png|jpe?g|webp|docx?))$`, "i"));
  return match ? match[1] : null;
}

const nullableDate = (value: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(text(value, 10)) ? text(value, 10) : null;

function workflowValues(body: Record<string, unknown>, isAdmin: boolean) {
  const requestedVerification = oneOf(body.verificationStatus, verificationStatuses, "Draft");
  const verificationStatus = requestedVerification === "Admin Approved" && !isAdmin ? "HR Verified" : requestedVerification;
  let accountStatus = oneOf(body.accountStatus, accountStatuses, "Not Invited");
  const status = oneOf(body.status, statuses, "Probation");
  if ((status === "Resigned" || status === "Terminated") || (!isAdmin && accountStatus === "Active")) {
    accountStatus = status === "Resigned" || status === "Terminated" ? "Revoked" : "Invite Pending";
  }
  const photo = typeof body.photoDataUrl === "string" && body.photoDataUrl.startsWith("data:image/") && body.photoDataUrl.length <= 2_700_000 ? body.photoDataUrl : null;
  return {
    photo,
    statusEffectiveDate: nullableDate(body.statusEffectiveDate),
    exitDate: nullableDate(body.exitDate),
    exitReason: text(body.exitReason, 500) || null,
    verificationStatus,
    accountStatus,
    roleName: text(body.roleName, 80) || "Staff",
    finalSettlementStatus: oneOf(body.finalSettlementStatus, settlementStatuses, status === "Resigned" || status === "Terminated" ? "Pending" : "Not Required"),
  };
}

function documentValues(value: unknown): StaffDocumentInput[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
    return { name: text(row.name, 160), type: text(row.type, 60) || "Other", reference: text(row.reference, 500), status: oneOf(row.status, documentStatuses, "Pending") };
  });
}

function assignmentValues(value: unknown): TeachingAssignmentInput[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
    return { className: text(row.className, 100), sectionName: text(row.sectionName, 60), subjectName: text(row.subjectName, 120) };
  }).filter((item) => item.className && item.subjectName);
}

async function replaceChildRecords(connection: Awaited<ReturnType<typeof db.getConnection>>, staffId: number, campus: string, body: Record<string, unknown>, files: Map<number, File>, createdFiles: string[]) {
  const [oldRows] = await connection.query("SELECT file_reference AS reference FROM staff_documents WHERE staff_id = ?", [staffId]);
  const documents = documentValues(body.documents);
  for (const [index, file] of files) {
    const document = documents[index];
    if (!document) continue;
    if (!document.name) document.name = file.name.slice(0, 160);
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const filename = `${randomUUID()}.${extension}`;
    // Each campus keeps its staff files in uploads/<campus>/staff-documents/<staffId>.
    const filepath = await writeCampusFile(campus, ["staff-documents", String(staffId)], filename, Buffer.from(await file.arrayBuffer()));
    createdFiles.push(filepath);
    document.reference = `/api/staff/${staffId}/documents/${filename}`;
    document.status = "Pending";
  }
  await connection.query("DELETE FROM staff_documents WHERE staff_id = ?", [staffId]);
  for (const item of documents) {
    if (!item.name) continue;
    await connection.query(
      "INSERT INTO staff_documents (staff_id, document_name, document_type, file_reference, verification_status) VALUES (?, ?, ?, ?, ?)",
      [staffId, item.name, item.type, item.reference || null, item.status],
    );
  }
  await connection.query("DELETE FROM staff_teaching_assignments WHERE staff_id = ?", [staffId]);
  for (const item of assignmentValues(body.assignments)) {
    await connection.query(
      "INSERT INTO staff_teaching_assignments (staff_id, class_name, section_name, subject_name) VALUES (?, ?, ?, ?)",
      [staffId, item.className, item.sectionName || null, item.subjectName],
    );
  }
  const kept = new Set<string>();
  for (const item of documents) {
    const name = item.reference ? documentFileName(staffId, item.reference) : null;
    if (name) kept.add(name);
  }
  // A staff member moving campus takes their kept documents with them.
  await Promise.all(
    [...kept].map((name) =>
      moveStoredFileToCampus(campus, ["staff-documents", String(staffId)], name).catch(() => null),
    ),
  );
  const removed: string[] = [];
  for (const row of oldRows as { reference: string | null }[]) {
    const name = documentFileName(staffId, row.reference ?? "");
    if (!name || kept.has(name)) continue;
    const stored = await findStoredFile(["staff-documents", String(staffId)], name);
    if (stored) removed.push(stored);
  }
  return removed;
}

function staffValues(body: Record<string, unknown>) {
  return {
    firstName: text(body.firstName, 80),
    lastName: text(body.lastName, 80) || null,
    dob: text(body.dob, 10) || null,
    gender: text(body.gender, 10) ? oneOf(body.gender, genders, "Male") : null,
    cnic: text(body.cnic, 30) || null,
    mobile: text(body.mobile, 30),
    email: text(body.email, 120) || null,
    address: text(body.address, 255) || null,
    emergencyContact: text(body.emergencyContact, 120) || null,
    joiningDate: text(body.joiningDate, 10),
    departmentId: Number.isInteger(Number(body.departmentId)) && Number(body.departmentId) > 0 ? Number(body.departmentId) : null,
    designation: text(body.designation, 100),
    campus: text(body.campus, 100) || "Main Campus",
    employmentType: oneOf(body.employmentType, employmentTypes, "Full-Time"),
    shift: oneOf(body.shift, shifts, "Morning"),
    qualification: text(body.qualification, 120) || null,
    experience: text(body.experience, 120) || null,
    reportingManager: text(body.reportingManager, 120) || null,
    status: oneOf(body.status, statuses, "Probation"),
  };
}

function validationError(values: ReturnType<typeof staffValues>) {
  if (!values.firstName) return "First name is required.";
  if (!values.mobile) return "Mobile number is required.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.joiningDate)) return "A valid joining date is required.";
  if (!values.designation) return "Designation is required.";
  return "";
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = campusScope(request, "s.campus");
  const id = Number(new URL(request.url).searchParams.get("id"));
  try {
    if (Number.isInteger(id) && id > 0) {
      const [staffRows] = await db.query(
        `SELECT s.id, s.employee_id AS employeeId, COALESCE(s.current_barcode_code,'') AS barcodeCode, s.first_name AS firstName,
                COALESCE(s.last_name, '') AS lastName, COALESCE(DATE_FORMAT(s.dob, '%Y-%m-%d'), '') AS dob,
                COALESCE(s.gender, '') AS gender, COALESCE(s.cnic, '') AS cnic, s.mobile,
                COALESCE(s.email, '') AS email, COALESCE(s.address, '') AS address,
                COALESCE(s.emergency_contact, '') AS emergencyContact,
                DATE_FORMAT(s.joining_date, '%Y-%m-%d') AS joiningDate,
                COALESCE(s.department_id, 0) AS departmentId, COALESCE(d.name, 'Unassigned') AS departmentName,
                s.designation, s.campus, s.employment_type AS employmentType, s.shift,
                COALESCE(s.qualification, '') AS qualification, COALESCE(s.experience, '') AS experience,
                COALESCE(s.reporting_manager, '') AS reportingManager, s.status,
                COALESCE(p.photo_data, '') AS photoDataUrl,
                COALESCE(DATE_FORMAT(p.status_effective_date, '%Y-%m-%d'), '') AS statusEffectiveDate,
                COALESCE(DATE_FORMAT(p.exit_date, '%Y-%m-%d'), '') AS exitDate,
                COALESCE(p.exit_reason, '') AS exitReason,
                COALESCE(p.verification_status, 'Draft') AS verificationStatus,
                COALESCE(p.account_status, 'Not Invited') AS accountStatus,
                COALESCE(p.role_name, 'Staff') AS roleName,
                COALESCE(p.final_settlement_status, 'Not Required') AS finalSettlementStatus
         FROM staff s LEFT JOIN departments d ON d.id = s.department_id
         LEFT JOIN staff_profiles p ON p.staff_id = s.id
         WHERE s.id = ? ${scope.sql ? `AND ${scope.sql}` : ""}
           AND NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.record_type = 'staff' AND rb.record_id = s.id AND rb.restored_at IS NULL)`,
        [id, ...scope.values],
      );
      const staff = (staffRows as Record<string, unknown>[])[0];
      if (!staff) return NextResponse.json({ error: "Staff member not found." }, { status: 404 });
      const [documents] = await db.query(
        `SELECT document_name AS name, document_type AS type, COALESCE(file_reference, '') AS reference,
                verification_status AS status FROM staff_documents WHERE staff_id = ? ORDER BY id`, [id],
      );
      const [assignments] = await db.query(
        `SELECT class_name AS className, COALESCE(section_name, '') AS sectionName, subject_name AS subjectName
         FROM staff_teaching_assignments WHERE staff_id = ? AND active = 1 ORDER BY id`, [id],
      );
      let sensitive = {};
      if (user.role === "admin") {
        const [privateRows] = await db.query(
          `SELECT COALESCE(salary_structure, '') AS salaryStructure,
                  COALESCE(CAST(basic_salary AS CHAR), '') AS basicSalary,
                  COALESCE(leave_policy, '') AS leavePolicy, COALESCE(bank_name, '') AS bankName,
                  COALESCE(account_title, '') AS accountTitle, COALESCE(iban, '') AS iban
           FROM staff_private_details WHERE staff_id = ?`, [id],
        );
        sensitive = (privateRows as Record<string, unknown>[])[0] ?? {};
      }
      return NextResponse.json({ ...staff, ...sensitive, documents, assignments, canEditSensitive: user.role === "admin" });
    }
    const [rows] = await db.query(
      `SELECT s.id, s.employee_id AS employeeId, COALESCE(s.current_barcode_code,'') AS barcodeCode, s.first_name AS firstName,
              COALESCE(s.last_name, '') AS lastName,
              COALESCE(DATE_FORMAT(s.dob, '%Y-%m-%d'), '') AS dob,
              COALESCE(s.gender, '') AS gender, COALESCE(s.cnic, '') AS cnic,
              s.mobile, COALESCE(s.email, '') AS email, COALESCE(s.address, '') AS address,
              COALESCE(s.emergency_contact, '') AS emergencyContact,
              DATE_FORMAT(s.joining_date, '%Y-%m-%d') AS joiningDate,
              COALESCE(s.department_id, 0) AS departmentId,
              COALESCE(d.name, 'Unassigned') AS departmentName,
              s.designation, s.campus, s.employment_type AS employmentType, s.shift,
              COALESCE(s.qualification, '') AS qualification,
              COALESCE(s.experience, '') AS experience,
              COALESCE(s.reporting_manager, '') AS reportingManager,
              s.status, DATE_FORMAT(s.created_at, '%Y-%m-%d') AS createdAt
       FROM staff s
       LEFT JOIN departments d ON d.id = s.department_id
       WHERE NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.record_type = 'staff' AND rb.record_id = s.id AND rb.restored_at IS NULL)
       ${scope.sql ? `AND ${scope.sql}` : ""}
       ORDER BY s.employee_id`,
      scope.values,
    );
    return NextResponse.json((rows as Record<string, unknown>[]).map((row) => ({ ...row, canDelete: user.role === "admin" })));
  } catch (error) {
    console.error("Staff query failed:", error);
    return NextResponse.json({ error: "Staff could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: Record<string, unknown>;
  let files: Map<number, File>;
  try {
    ({ body, files } = await staffPayload(request));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid staff payload." }, { status: 400 });
  }
  const values = staffValues(body);
  const workflow = workflowValues(body, user.role === "admin");
  const invalid = validationError(values);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
  if (!values.departmentId) return NextResponse.json({ error: "Department is required." }, { status: 400 });
  if (values.status === "Active" && workflow.verificationStatus !== "Admin Approved") {
    return NextResponse.json({ error: "Admin approval is required before a staff member can be activated." }, { status: 400 });
  }

  const connection = await db.getConnection();
  const createdFiles: string[] = [];
  try {
    await connection.beginTransaction();
    const sourceCandidateId = Number(body.sourceCandidateId);
    if (Number.isInteger(sourceCandidateId) && sourceCandidateId > 0) {
      const [candidateRows] = await connection.query("SELECT status, staff_id AS staffId FROM job_applications WHERE id = ? FOR UPDATE", [sourceCandidateId]);
      const candidate = (candidateRows as { status: string; staffId: number | null }[])[0];
      if (!candidate || candidate.status !== "Selected" || candidate.staffId) {
        await connection.rollback();
        return NextResponse.json({ error: "This candidate is not available for staff creation." }, { status: 409 });
      }
    }
    const temporaryId = `TMP-${randomUUID().slice(0, 12)}`;
    const [result] = await connection.query(
      `INSERT INTO staff
         (employee_id, first_name, last_name, dob, gender, cnic, mobile, email, address,
          emergency_contact, joining_date, department_id, designation, campus, employment_type,
          shift, qualification, experience, reporting_manager, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [temporaryId, values.firstName, values.lastName, values.dob, values.gender, values.cnic,
       values.mobile, values.email, values.address, values.emergencyContact, values.joiningDate,
       values.departmentId, values.designation, values.campus, values.employmentType, values.shift,
       values.qualification, values.experience, values.reportingManager, values.status],
    );
    const id = Number((result as { insertId?: number }).insertId);
    const employeeId = `STF-${String(id).padStart(5, "0")}`;
    const barcodeCode = `EFSTF-${randomBytes(6).toString("hex").toUpperCase()}`;
    await connection.query("UPDATE staff SET employee_id = ?, current_barcode_code = ? WHERE id = ?", [employeeId, barcodeCode, id]);
    await connection.query(
      `INSERT INTO staff_profiles
         (staff_id, photo_data, status_effective_date, exit_date, exit_reason, verification_status,
          verified_at, verified_by, approved_at, approved_by, account_status, role_name,
          invite_sent_at, access_revoked_at, final_settlement_status)
       VALUES (?, ?, ?, ?, ?, ?,
          CASE WHEN ? IN ('HR Verified', 'Admin Approved') THEN NOW() ELSE NULL END,
          CASE WHEN ? IN ('HR Verified', 'Admin Approved') THEN ? ELSE NULL END,
          CASE WHEN ? = 'Admin Approved' THEN NOW() ELSE NULL END,
          CASE WHEN ? = 'Admin Approved' THEN ? ELSE NULL END,
          ?, ?, CASE WHEN ? = 'Invite Pending' THEN NOW() ELSE NULL END,
          CASE WHEN ? = 'Revoked' THEN NOW() ELSE NULL END, ?)`,
      [id, workflow.photo, workflow.statusEffectiveDate, workflow.exitDate, workflow.exitReason, workflow.verificationStatus,
       workflow.verificationStatus, workflow.verificationStatus, user.name,
       workflow.verificationStatus, workflow.verificationStatus, user.name,
       workflow.accountStatus, workflow.roleName, workflow.accountStatus, workflow.accountStatus, workflow.finalSettlementStatus],
    );
    if (user.role === "admin") {
      const salary = Number(body.basicSalary);
      await connection.query(
        `INSERT INTO staff_private_details
           (staff_id, salary_structure, basic_salary, leave_policy, bank_name, account_title, iban)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, text(body.salaryStructure, 120) || null, Number.isFinite(salary) && salary >= 0 ? salary : null,
         text(body.leavePolicy, 160) || null, text(body.bankName, 120) || null,
         text(body.accountTitle, 120) || null, text(body.iban, 80) || null],
      );
    }
    await replaceChildRecords(connection, id, values.campus, body, files, createdFiles);
    if (Number.isInteger(sourceCandidateId) && sourceCandidateId > 0) {
      await connection.query("UPDATE job_applications SET status = 'Staff Created', staff_id = ? WHERE id = ?", [id, sourceCandidateId]);
      await connection.query("INSERT INTO job_application_events (application_id, event_type, from_status, to_status, note, actor) VALUES (?, 'Staff Created', 'Selected', 'Staff Created', ?, ?)", [sourceCandidateId, `Created employee ${employeeId}.`, user.name]);
    }
    await connection.commit();
    return NextResponse.json({ id, employeeId, barcodeCode }, { status: 201 });
  } catch (error) {
    await connection.rollback();
    await Promise.all(createdFiles.map((file) => unlink(file).catch(() => undefined)));
    console.error("Staff creation failed:", error);
    return NextResponse.json({ error: "Staff member could not be created." }, { status: 500 });
  } finally {
    connection.release();
  }
}

export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: Record<string, unknown>;
  let files: Map<number, File>;
  try {
    ({ body, files } = await staffPayload(request));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid staff payload." }, { status: 400 });
  }
  const id = Number(body?.id);
  if (!body || !Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "A valid staff member is required." }, { status: 400 });
  const values = staffValues(body);
  const workflow = workflowValues(body, user.role === "admin");
  const invalid = validationError(values);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
  if (!values.departmentId) return NextResponse.json({ error: "Department is required." }, { status: 400 });
  if (values.status === "Active" && workflow.verificationStatus !== "Admin Approved") {
    return NextResponse.json({ error: "Admin approval is required before a staff member can be activated." }, { status: 400 });
  }

  const connection = await db.getConnection();
  const createdFiles: string[] = [];
  try {
    await connection.beginTransaction();
    const [linkedAccounts] = await connection.query("SELECT id FROM users WHERE staff_id=? LIMIT 1",[id]);
    if ((linkedAccounts as unknown[]).length && !values.email) {
      await connection.rollback();
      return NextResponse.json({error:"This staff member has a login account. Keep a valid email address."},{status:400});
    }
    if ((linkedAccounts as unknown[]).length) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email || "")) {
        await connection.rollback();
        return NextResponse.json({error:"Enter a valid email for this staff login."},{status:400});
      }
      const [conflicts]=await connection.query("SELECT id FROM staff WHERE LOWER(email)=LOWER(?) AND id<>? LIMIT 1",[values.email,id]);
      if ((conflicts as unknown[]).length) {
        await connection.rollback();
        return NextResponse.json({error:"That email belongs to another staff member."},{status:409});
      }
    }
    const [result] = await connection.query(
      `UPDATE staff SET first_name = ?, last_name = ?, dob = ?, gender = ?, cnic = ?, mobile = ?,
              email = ?, address = ?, emergency_contact = ?, joining_date = ?, department_id = ?,
              designation = ?, campus = ?, employment_type = ?, shift = ?, qualification = ?,
              experience = ?, reporting_manager = ?, status = ?
       WHERE id = ? AND NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.record_type = 'staff' AND rb.record_id = staff.id AND rb.restored_at IS NULL)`,
      [values.firstName, values.lastName, values.dob, values.gender, values.cnic, values.mobile,
       values.email, values.address, values.emergencyContact, values.joiningDate, values.departmentId,
       values.designation, values.campus, values.employmentType, values.shift, values.qualification,
       values.experience, values.reportingManager, values.status, id],
    );
    if (!(result as { affectedRows?: number }).affectedRows) {
      await connection.rollback();
      return NextResponse.json({ error: "Staff member not found." }, { status: 404 });
    }
    await connection.query("UPDATE users SET email=? WHERE staff_id=?",[values.email,id]);
    await connection.query(
      `INSERT INTO staff_profiles
         (staff_id, photo_data, status_effective_date, exit_date, exit_reason, verification_status,
          verified_at, verified_by, approved_at, approved_by, account_status, role_name,
          invite_sent_at, access_revoked_at, final_settlement_status)
       VALUES (?, ?, ?, ?, ?, ?,
          CASE WHEN ? IN ('HR Verified', 'Admin Approved') THEN NOW() ELSE NULL END,
          CASE WHEN ? IN ('HR Verified', 'Admin Approved') THEN ? ELSE NULL END,
          CASE WHEN ? = 'Admin Approved' THEN NOW() ELSE NULL END,
          CASE WHEN ? = 'Admin Approved' THEN ? ELSE NULL END,
          ?, ?, CASE WHEN ? = 'Invite Pending' THEN NOW() ELSE NULL END,
          CASE WHEN ? = 'Revoked' THEN NOW() ELSE NULL END, ?)
       ON DUPLICATE KEY UPDATE photo_data = VALUES(photo_data), status_effective_date = VALUES(status_effective_date),
          exit_date = VALUES(exit_date), exit_reason = VALUES(exit_reason),
          verification_status = VALUES(verification_status),
          verified_at = COALESCE(staff_profiles.verified_at, VALUES(verified_at)),
          verified_by = COALESCE(staff_profiles.verified_by, VALUES(verified_by)),
          approved_at = COALESCE(staff_profiles.approved_at, VALUES(approved_at)),
          approved_by = COALESCE(staff_profiles.approved_by, VALUES(approved_by)),
          account_status = VALUES(account_status), role_name = VALUES(role_name),
          invite_sent_at = COALESCE(staff_profiles.invite_sent_at, VALUES(invite_sent_at)),
          access_revoked_at = CASE WHEN VALUES(account_status) = 'Revoked' THEN COALESCE(staff_profiles.access_revoked_at, NOW()) ELSE NULL END,
          final_settlement_status = VALUES(final_settlement_status)`,
      [id, workflow.photo, workflow.statusEffectiveDate, workflow.exitDate, workflow.exitReason, workflow.verificationStatus,
       workflow.verificationStatus, workflow.verificationStatus, user.name,
       workflow.verificationStatus, workflow.verificationStatus, user.name,
       workflow.accountStatus, workflow.roleName, workflow.accountStatus, workflow.accountStatus, workflow.finalSettlementStatus],
    );
    if (user.role === "admin") {
      const salary = Number(body.basicSalary);
      await connection.query(
        `INSERT INTO staff_private_details
           (staff_id, salary_structure, basic_salary, leave_policy, bank_name, account_title, iban)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE salary_structure = VALUES(salary_structure), basic_salary = VALUES(basic_salary),
           leave_policy = VALUES(leave_policy), bank_name = VALUES(bank_name),
           account_title = VALUES(account_title), iban = VALUES(iban)`,
        [id, text(body.salaryStructure, 120) || null, Number.isFinite(salary) && salary >= 0 ? salary : null,
         text(body.leavePolicy, 160) || null, text(body.bankName, 120) || null,
         text(body.accountTitle, 120) || null, text(body.iban, 80) || null],
      );
    }
    const removedFiles = await replaceChildRecords(connection, id, values.campus, body, files, createdFiles);
    await connection.commit();
    await Promise.all(removedFiles.map((file) => unlink(file).catch(() => undefined)));
    return NextResponse.json({ id });
  } catch (error) {
    await connection.rollback();
    await Promise.all(createdFiles.map((file) => unlink(file).catch(() => undefined)));
    if ((error as {code?:string}).code === "ER_DUP_ENTRY") return NextResponse.json({error:"That staff email or employee ID is already registered."},{status:409});
    console.error("Staff update failed:", error);
    return NextResponse.json({ error: "Staff member could not be updated." }, { status: 500 });
  } finally {
    connection.release();
  }
}

/**
 * Quick department move from the Departments screen — the caller sends only
 * the staff id and the target department; everything else on the staff record
 * stays exactly as it is.
 */
export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { id?: number; departmentId?: number } | null;
  const staffId = Number(body?.id ?? 0);
  const departmentId = Number(body?.departmentId ?? 0);
  if (!Number.isInteger(staffId) || staffId < 1) {
    return NextResponse.json({ error: "Choose a staff member to assign." }, { status: 400 });
  }
  if (!Number.isInteger(departmentId) || departmentId < 1) {
    return NextResponse.json({ error: "Choose a department." }, { status: 400 });
  }
  try {
    const [departmentRows] = await db.query(
      "SELECT id, name, campus, status FROM departments WHERE id = ? LIMIT 1",
      [departmentId],
    );
    const department = (departmentRows as { id: number; name: string; campus: string; status: string }[])[0];
    if (!department) return NextResponse.json({ error: "Department not found." }, { status: 404 });
    if (department.status !== "Active") {
      return NextResponse.json({ error: `${department.name} is archived — staff cannot be assigned to it.` }, { status: 409 });
    }
    const scope = campusScope(request, "campus");
    const [staffRows] = await db.query(
      `SELECT id, campus FROM staff WHERE id = ? ${scope.sql ? `AND ${scope.sql}` : ""} LIMIT 1`,
      [staffId, ...scope.values],
    );
    const staff = (staffRows as { id: number; campus: string }[])[0];
    if (!staff) return NextResponse.json({ error: "Staff member not found." }, { status: 404 });
    if (staff.campus !== department.campus) {
      return NextResponse.json(
        { error: `${department.name} belongs to ${department.campus} — this staff member is on ${staff.campus}.` },
        { status: 409 },
      );
    }
    await db.query("UPDATE staff SET department_id = ? WHERE id = ?", [departmentId, staffId]);
    return NextResponse.json({ ok: true, departmentName: department.name });
  } catch (error) {
    console.error("Staff department move failed:", error);
    return NextResponse.json({ error: "The staff member could not be assigned." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Admin permission is required to delete a staff record." }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { id?: number; reason?: string } | null;
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "A valid staff member is required." }, { status: 400 });
  const reason = text(body?.reason, 255);
  if (!reason) return NextResponse.json({ error: "A reason is required to delete a staff record." }, { status: 400 });
  const scope = campusScope(request, "s.campus");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(
      `SELECT s.id, s.employee_id AS employeeId, s.first_name AS firstName, COALESCE(s.last_name, '') AS lastName,
              s.designation, s.campus, s.status FROM staff s WHERE s.id = ? ${scope.sql ? `AND ${scope.sql}` : ""} FOR UPDATE`,
      [id, ...scope.values],
    );
    const staff = (rows as Record<string, unknown>[])[0];
    if (!staff) {
      await connection.rollback();
      return NextResponse.json({ error: "Staff member not found." }, { status: 404 });
    }
    const [existing] = await connection.query(
      "SELECT id FROM recycle_bin WHERE record_type = 'staff' AND record_id = ? AND restored_at IS NULL LIMIT 1",
      [id],
    );
    if ((existing as unknown[]).length) {
      await connection.rollback();
      return NextResponse.json({ error: "This staff member is already in the recycle bin." }, { status: 409 });
    }
    await connection.query(
      "INSERT INTO recycle_bin (module, record_type, record_id, record_data, deleted_by, reason) VALUES ('Staff Management', 'staff', ?, ?, ?, ?)",
      [id, JSON.stringify(staff), user.name || user.email, reason],
    );
    await connection.commit();
    return NextResponse.json({ message: "Staff member moved to the recycle bin." });
  } catch (error) {
    await connection.rollback();
    console.error("Staff delete failed:", error);
    return NextResponse.json({ error: "Staff member could not be deleted." }, { status: 500 });
  } finally {
    connection.release();
  }
}
