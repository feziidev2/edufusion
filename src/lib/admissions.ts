import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";

export type Conn = Awaited<ReturnType<typeof db.getConnection>>;

export { EDITABLE_STATUSES, isEditableStatus } from "@/lib/admission-status";
export const TERMINAL_STATUSES = ["Rejected", "Withdrawn", "Active"];
export const ADMISSION_STATUSES = [
  "Draft", "Submitted", "Under Review", "Pending Documents",
  "Changes Requested", "Approved Awaiting Payment", "Active", "Rejected", "Withdrawn",
] as const;
export type AdmissionStatus = (typeof ADMISSION_STATUSES)[number];

export const REQUIRED_DOC_TYPES = ["Birth Certificate / B-Form"];
export const DOC_TYPES = [
  "Birth Certificate / B-Form",
  "Student Photo",
  "Parent / Guardian ID",
  "Previous Result Card",
  "Leaving Certificate",
  "Other Attachment",
];

const pad = (value: number, size = 4) => String(value).padStart(size, "0");
const year = () => new Date().getFullYear();

const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const bool = (value: unknown) => (value === true || value === 1 || value === "1" || value === "true" ? 1 : 0);
const number = (value: unknown, fallback = 0) => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const isoDate = (value: unknown): string | null => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null;
};

export function computeAge(dateOfBirth: string | null): number | null {
  if (!dateOfBirth) return null;
  const dob = new Date(`${dateOfBirth}T00:00:00`);
  if (Number.isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const beforeBirthday = now.getMonth() < dob.getMonth() || (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate());
  if (beforeBirthday) age -= 1;
  return age >= 0 && age < 120 ? age : null;
}

/** Reads school_settings into a plain object (values are strings). */
export async function getSettings(): Promise<Record<string, string>> {
  const rows = await db
    .query("SELECT setting_key, setting_value FROM school_settings")
    .then(([rows]) => rows as { setting_key: string; setting_value: string }[]);
  return Object.fromEntries(rows.map((row) => [row.setting_key, row.setting_value]));
}

async function nextNumber(conn: Conn | null, table: string, column: string, prefix: string): Promise<string> {
  const rows = (await (conn ? conn.query(`SELECT ${column} AS no FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`, [`${prefix}-%`]) : db.query(`SELECT ${column} AS no FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`, [`${prefix}-%`])))[0] as { no: string }[];
  const current = rows[0]?.no?.match(/(\d+)$/)?.[1];
  return `${prefix}-${pad(Number(current ?? 0) + 1)}`;
}

export const nextApplicationNo = (conn?: Conn) => nextNumber(conn ?? null, "admissions", "application_no", `APP-${year()}`);
export const nextAdmissionNo = (conn?: Conn) => nextNumber(conn ?? null, "admissions", "admission_no", `EF-${year()}`);
export const nextFamilyCode = (conn?: Conn) => nextNumber(conn ?? null, "families", "family_code", `FAM-${year()}`);
export const nextInvoiceNo = (conn?: Conn) => nextNumber(conn ?? null, "fee_invoices", "invoice_no", `INV-${year()}`);
export const nextAdmissionRequestNo = (conn?: Conn) =>
  nextNumber(conn ?? null, "admission_requests", "request_no", `REQ-${year()}`);

export type FeePlanItem = { feeType: string; amount: number; frequency: string; refundable: boolean; selected: boolean };
export type FeePlan = {
  items: FeePlanItem[];
  dueDate: string | null;
  transport: { optIn: boolean; route: string; stop: string; fee: number };
  discount: { type: string; value: number; reason: string; approvedBy: string; expiry: string | null } | null;
};

/** Normalizes whatever the wizard sends into the exact column set of `admissions`. */
export function sanitizeApplication(body: Record<string, unknown>) {
  const primary = ["Father", "Mother", "Guardian"].includes(text(body.primaryContact)) ? (text(body.primaryContact) as "Father" | "Mother" | "Guardian") : "Father";
  const fullName = [body.firstName, body.lastName].map((part) => text(part, 80)).filter(Boolean).join(" ");
  const dateOfBirth = isoDate(body.dateOfBirth);
  const feePlanRaw = body.feePlan && typeof body.feePlan === "object" ? (body.feePlan as Record<string, unknown>) : {};
  const items = Array.isArray(feePlanRaw.items) ? (feePlanRaw.items as Record<string, unknown>[]) : [];
  const discountRaw = feePlanRaw.discount && typeof feePlanRaw.discount === "object" ? (feePlanRaw.discount as Record<string, unknown>) : null;
  const transportRaw = feePlanRaw.transport && typeof feePlanRaw.transport === "object" ? (feePlanRaw.transport as Record<string, unknown>) : {};

  const feePlan: FeePlan = {
    items: items.slice(0, 24).map((item) => ({
      feeType: text(item.feeType, 120),
      amount: Math.max(0, number(item.amount)),
      frequency: ["One-Time", "Monthly", "Annual"].includes(text(item.frequency)) ? text(item.frequency) : "One-Time",
      refundable: bool(item.refundable) === 1,
      selected: bool(item.selected) === 1,
    })),
    dueDate: isoDate(feePlanRaw.dueDate),
    transport: {
      optIn: bool(transportRaw.optIn) === 1,
      route: text(transportRaw.route, 80),
      stop: text(transportRaw.stop, 80),
      fee: Math.max(0, number(transportRaw.fee)),
    },
    discount: discountRaw
      ? {
          type: text(discountRaw.type, 80),
          value: Math.max(0, number(discountRaw.value)),
          reason: text(discountRaw.reason, 255),
          approvedBy: text(discountRaw.approvedBy, 100),
          expiry: isoDate(discountRaw.expiry),
        }
      : null,
  };

  return {
    // Step 1
    firstName: text(body.firstName, 80),
    lastName: text(body.lastName, 80) || null,
    fullName,
    gender: text(body.gender, 20),
    dateOfBirth,
    bFormNo: text(body.bFormNo, 40) || null,
    nationality: text(body.nationality, 80) || null,
    birthplace: text(body.birthplace, 120) || null,
    religion: text(body.religion, 80) || null,
    bloodGroup: text(body.bloodGroup, 8) || null,
    photo: text(body.photo, 2_000_000) || null,
    medicalConditions: text(body.medicalConditions, 2000) || null,
    assistanceNotes: text(body.assistanceNotes, 2000) || null,
    // Step 2
    fatherName: text(body.fatherName, 160) || null,
    fatherCnic: text(body.fatherCnic, 40) || null,
    fatherOccupation: text(body.fatherOccupation, 120) || null,
    fatherMobile: text(body.fatherMobile, 30) || null,
    motherName: text(body.motherName, 160) || null,
    motherCnic: text(body.motherCnic, 40) || null,
    motherOccupation: text(body.motherOccupation, 120) || null,
    motherMobile: text(body.motherMobile, 30) || null,
    guardianName: text(body.guardianName, 160) || null,
    guardianRelationship: text(body.guardianRelationship, 40) || null,
    guardianMobile: text(body.guardianMobile, 30) || null,
    guardianEmail: text(body.guardianEmail, 150) || null,
    residentialAddress: text(body.residentialAddress, 255) || null,
    city: text(body.city, 80) || null,
    emergencyName: text(body.emergencyName, 160) || null,
    emergencyPhone: text(body.emergencyPhone, 30) || null,
    primaryContact: primary,
    smsAlerts: bool(body.smsAlerts),
    whatsappAlerts: bool(body.whatsappAlerts),
    emailAlerts: bool(body.emailAlerts),
    pickupAuthorization: text(body.pickupAuthorization, 1000) || null,
    custodyRestrictions: text(body.custodyRestrictions, 1000) || null,
    familyCode: text(body.familyCode, 20) || null,
    familyLinkMode: text(body.familyLinkMode) === "Linked" ? "Linked" : "New",
    familyVerifiedBy: text(body.familyVerifiedBy, 100) || null,
    // Step 3
    campus: text(body.campus, 100) || "Main Campus",
    sessionName: text(body.sessionName, 32),
    admissionDate: isoDate(body.admissionDate),
    className: text(body.className, 60),
    sectionName: text(body.sectionName, 32) || null,
    shift: text(body.shift, 20) || null,
    admissionType: ["New", "Transfer", "Readmission"].includes(text(body.admissionType)) ? text(body.admissionType) : "New",
    previousSchool: text(body.previousSchool, 180) || null,
    lastCompletedClass: text(body.lastCompletedClass, 60) || null,
    previousResult: text(body.previousResult, 255) || null,
    leavingCertificateRef: text(body.leavingCertificateRef, 80) || null,
    admissionSource: text(body.admissionSource, 120) || null,
    // Step 5
    feePlan: JSON.stringify(feePlan),
    discountType: feePlan.discount?.type || null,
    discountValue: feePlan.discount?.value ?? 0,
    discountReason: feePlan.discount?.reason || null,
    discountApprovedBy: feePlan.discount?.approvedBy || null,
    discountExpiry: feePlan.discount?.expiry || null,
    dueDate: feePlan.dueDate,
    transportOptIn: feePlan.transport.optIn ? 1 : 0,
    transportRoute: feePlan.transport.route || null,
    transportStop: feePlan.transport.stop || null,
    transportFee: feePlan.transport.fee ?? 0,
    portalInvite: bool(body.portalInvite),
    studentLogin: bool(body.studentLogin),
  };
}

export type SanitizedApplication = ReturnType<typeof sanitizeApplication>;

export type GuardianCheck = { name: string; relationship: string; mobile: string };

/** The PRD requires at least one responsible adult: name + relationship + mobile. */
export function responsibleGuardians(app: SanitizedApplication): GuardianCheck[] {
  const candidates: GuardianCheck[] = [
    { name: app.fatherName ?? "", relationship: "Father", mobile: app.fatherMobile ?? "" },
    { name: app.motherName ?? "", relationship: "Mother", mobile: app.motherMobile ?? "" },
    { name: app.guardianName ?? "", relationship: app.guardianRelationship ?? "Guardian", mobile: app.guardianMobile ?? "" },
  ];
  return candidates.filter((guardian) => guardian.name && guardian.mobile);
}

/** Per-step validation used for Submit (and re-checked at approval). */
export function validateApplication(
  app: SanitizedApplication,
  settings: Record<string, string>,
  options: { documentException?: boolean } = {},
) {
  const errors: { step: number; field: string; message: string }[] = [];
  const add = (step: number, field: string, message: string) => errors.push({ step, field, message });

  if (!app.firstName) add(1, "firstName", "First name is required.");
  if (!app.gender) add(1, "gender", "Gender is required.");
  if (!app.dateOfBirth) add(1, "dateOfBirth", "Date of birth is required.");
  else if (computeAge(app.dateOfBirth) === null) add(1, "dateOfBirth", "Date of birth is invalid.");
  if (!app.fullName) add(1, "fullName", "Student name is required.");

  if (!app.residentialAddress) add(2, "residentialAddress", "Residential address is required.");
  if (!app.city) add(2, "city", "City is required.");
  if (!app.emergencyName || !app.emergencyPhone) add(2, "emergency", "Emergency contact name and phone are required.");
  if (!responsibleGuardians(app).length) {
    add(2, "guardian", "At least one responsible guardian with name and mobile is required.");
  } else {
    const primary = responsibleGuardians(app).find((guardian) => guardian.relationship === app.primaryContact);
    if (!primary) add(2, "primaryContact", `Primary contact must be an available guardian (${app.primaryContact} has no name/mobile).`);
  }

  if (!app.campus) add(3, "campus", "Campus is required.");
  if (!app.sessionName) add(3, "sessionName", "Academic session is required.");
  if (!app.admissionDate) add(3, "admissionDate", "Admission date is required.");
  if (!app.className) add(3, "className", "Class is required.");

  if (settings.require_birth_certificate === "1" && !app.bFormNo && !options.documentException) {
    // Required document â€” but an authorized exception can still allow it through.
    add(4, "bFormNo", "Birth Certificate / B-Form number is required (or record an approved document exception).");
  }

  const selectedItems = app.feePlan ? (JSON.parse(app.feePlan) as FeePlan).items.filter((item) => item.selected) : [];
  if (!selectedItems.length) add(5, "feePlan", "Select at least one fee item for the initial invoice.");
  if (app.feePlan && !app.dueDate) add(5, "dueDate", "Fee due date is required.");

  return errors;
}

const normalizeName = (value: string) => value.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
const digits = (value: string) => value.replace(/\D/g, "");

export type DuplicateCandidate = {
  applicationNo: string;
  admissionNo: string | null;
  fullName: string;
  dateOfBirth: string | null;
  bFormNo: string | null;
  guardianMobile: string | null;
  className: string;
  status: string;
  matchType: "B-Form" | "Name + DOB" | "Name + Guardian Mobile";
};

/**
 * Duplicate candidates for the review step. Exact B-Form / admission-number
 * matches BLOCK the submission; name+DOB or name+guardian-phone similarity
 * only warns and needs a reviewer decision.
 */
export async function findDuplicateCandidates(app: SanitizedApplication, excludeId: number | null): Promise<DuplicateCandidate[]> {
  const conditions: string[] = ["a.id <> :excludeId"];
  const params: Record<string, string | number | null> = { excludeId: excludeId ?? -1 };
  const matchTypes: string[] = [];

  if (app.bFormNo && digits(app.bFormNo).length >= 6) {
    conditions.push("REPLACE(REPLACE(a.b_form_no, '-', ''), ' ', '') = :bForm");
    params.bForm = digits(app.bFormNo);
    matchTypes.push("B-Form");
  }
  const nameGuardian = [];
  if (app.fullName && app.dateOfBirth) {
    nameGuardian.push("(LOWER(a.full_name) = :fullName AND a.date_of_birth = :dob)");
    params.fullName = normalizeName(app.fullName);
    params.dob = app.dateOfBirth;
    matchTypes.push("Name + DOB");
  }
  const guardianMobile = digits(app.fatherMobile ?? "") || digits(app.motherMobile ?? "") || digits(app.guardianMobile ?? "");
  if (app.fullName && guardianMobile.length >= 7) {
    nameGuardian.push(`(LOWER(a.full_name) = :fullName AND REPLACE(REPLACE(CONCAT_WS('', a.father_mobile, a.mother_mobile, a.guardian_mobile), '-', ''), ' ', '') LIKE :guardianSuffix)`);
    params.guardianSuffix = `%${guardianMobile.slice(-7)}`;
    matchTypes.push("Name + Guardian Mobile");
  }
  if (nameGuardian.length) conditions.push(`(${nameGuardian.join(" OR ")})`);
  if (conditions.length === 1) return [];

  const rows = await db.query(
    `SELECT a.application_no, a.admission_no, a.full_name, a.date_of_birth, a.b_form_no,
            a.father_mobile, a.mother_mobile, a.guardian_mobile, a.class_name, a.status,
            CASE
              WHEN a.b_form_no IS NOT NULL AND REPLACE(REPLACE(a.b_form_no, '-', ''), ' ', '') = :bForm THEN 'B-Form'
              WHEN LOWER(a.full_name) = :fullName AND a.date_of_birth = :dob THEN 'Name + DOB'
              ELSE 'Name + Guardian Mobile'
            END AS match_type
     FROM admissions a
     WHERE ${conditions.join(" AND ")}
     ORDER BY a.updated_at DESC
     LIMIT 10`,
    params,
  ).then(([rows]) => rows as { application_no: string; admission_no: string | null; full_name: string; date_of_birth: string | null; b_form_no: string | null; father_mobile: string | null; mother_mobile: string | null; guardian_mobile: string | null; class_name: string; status: string; match_type: string }[]);

  return rows.map((row) => ({
    applicationNo: row.application_no,
    admissionNo: row.admission_no,
    fullName: row.full_name,
    dateOfBirth: row.date_of_birth ? String(row.date_of_birth).slice(0, 10) : null,
    bFormNo: row.b_form_no,
    guardianMobile: row.father_mobile ?? row.mother_mobile ?? row.guardian_mobile,
    className: row.class_name,
    status: row.status,
    matchType: row.match_type as DuplicateCandidate["matchType"],
  }));
}

export async function loadApplication(id: number) {
  const rows = await db
    // DATE columns are formatted in SQL so mysql2 hands back plain strings.
    // Letting mysql2 build a JS Date shifts the calendar day whenever the
    // server timezone is not UTC.
    .query(
      `SELECT *,
              DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS date_of_birth,
              DATE_FORMAT(admission_date, '%Y-%m-%d') AS admission_date,
              DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date,
              DATE_FORMAT(discount_expiry, '%Y-%m-%d') AS discount_expiry
         FROM admissions WHERE id = :id LIMIT 1`,
      { id },
    )
    .then(([rows]) => rows as Record<string, unknown>[]);
  const application = rows[0];
  if (!application) return null;
  const documents = await db
    .query(
      `SELECT id, doc_type, is_required, file_name, file_type, file_size, verification, reviewed_by, reviewed_at,
              review_note, exception_reason, exception_expiry, exception_by, uploaded_at
       FROM admission_documents WHERE admission_id = :id ORDER BY id`,
      { id },
    )
    .then(([rows]) => rows as Record<string, unknown>[]);
  return { application, documents };
}

/** Sums the fee plan the way the invoice will â€” one source of truth for preview + activation. */
export function feeTotals(plan: FeePlan) {
  const selected = plan.items.filter((item) => item.selected);
  const subtotal = selected.reduce((sum, item) => sum + item.amount, 0) + (plan.transport.optIn ? plan.transport.fee : 0);
  const discount = plan.discount
    ? plan.discount.type.toLowerCase().includes("percent")
      ? Math.min(subtotal, (subtotal * plan.discount.value) / 100)
      : Math.min(subtotal, plan.discount.value)
    : 0;
  return { subtotal, discount, total: subtotal - discount, selected };
}

const camelize = (key: string) => key.replace(/_([a-z0-9])/g, (_, char: string) => char.toUpperCase());

const snakeize = (key: string) => key.replace(/([A-Z])/g, "_$1").toLowerCase();

/** Exact column set of `admissions` written by the wizard (single source of truth). */
export const APPLICATION_COLUMNS = [
  "first_name", "last_name", "full_name", "gender", "date_of_birth", "b_form_no",
  "nationality", "birthplace", "religion", "blood_group", "photo", "medical_conditions", "assistance_notes",
  "father_name", "father_cnic", "father_occupation", "father_mobile",
  "mother_name", "mother_cnic", "mother_occupation", "mother_mobile",
  "guardian_name", "guardian_relationship", "guardian_mobile", "guardian_email",
  "residential_address", "city", "emergency_name", "emergency_phone", "primary_contact",
  "sms_alerts", "whatsapp_alerts", "email_alerts", "pickup_authorization", "custody_restrictions",
  "family_code", "family_link_mode", "family_verified_by",
  "campus", "session_name", "admission_date", "class_name", "section_name", "shift", "admission_type",
  "previous_school", "last_completed_class", "previous_result", "leaving_certificate_ref", "admission_source",
  "fee_plan", "discount_type", "discount_value", "discount_reason", "discount_approved_by", "discount_expiry",
  "due_date", "transport_opt_in", "transport_route", "transport_stop", "transport_fee",
  "portal_invite", "student_login",
] as const;

/** Persists wizard document uploads (shared by POST + PATCH application routes). */
export async function saveAdmissionDocuments(conn: Conn, admissionId: number, documents: Record<string, unknown>[]) {
  for (const doc of documents) {
    const docType = String(doc.docType ?? "").trim().slice(0, 80);
    if (!docType) continue;
    const fileData = typeof doc.fileData === "string" && doc.fileData.startsWith("data:") ? doc.fileData.slice(0, 8_000_000) : null;
    const fileName = String(doc.fileName ?? "").slice(0, 255) || null;
    const fileType = String(doc.fileType ?? "").slice(0, 100) || null;
    const fileSize = Number.isFinite(Number(doc.fileSize)) ? Number(doc.fileSize) : fileData?.length ?? 0;
    const isRequired = REQUIRED_DOC_TYPES.includes(docType) ? 1 : 0;

    // A new upload resets any previous verification; saving without a new
    // file keeps the existing reviewer decision intact.
    await conn.query(
      `INSERT INTO admission_documents
         (admission_id, doc_type, is_required, file_name, file_type, file_size, file_data, verification)
       VALUES (:admissionId, :docType, :isRequired, :fileName, :fileType, :fileSize, :fileData, 'Pending')
       ON DUPLICATE KEY UPDATE
         is_required = VALUES(is_required),
         file_name = IF(VALUES(file_data) IS NULL, file_name, VALUES(file_name)),
         file_type = IF(VALUES(file_data) IS NULL, file_type, VALUES(file_type)),
         file_size = IF(VALUES(file_data) IS NULL, file_size, VALUES(file_size)),
         file_data = IF(VALUES(file_data) IS NULL, file_data, VALUES(file_data)),
         verification = IF(VALUES(file_data) IS NULL, verification, 'Pending'),
         reviewed_by = IF(VALUES(file_data) IS NULL, reviewed_by, NULL),
         reviewed_at = IF(VALUES(file_data) IS NULL, reviewed_at, NULL),
         review_note = IF(VALUES(file_data) IS NULL, review_note, NULL)`,
      { admissionId, docType, isRequired, fileName, fileType, fileSize, fileData },
    );
  }
}

/** Exact B-Form / admission-number matches BLOCK submission (shared by POST + PATCH). */
export async function findExactDuplicate(conn: Conn, app: SanitizedApplication, excludeId: number) {
  if (!app.bFormNo) return null;
  const bFormDigits = app.bFormNo.replace(/[-\s]/g, "");
  const applications = (await conn.query(
    `SELECT application_no, admission_no, full_name, class_name, status FROM admissions
     WHERE id <> :excludeId AND REPLACE(REPLACE(b_form_no, '-', ''), ' ', '') = :bForm
     LIMIT 1`,
    { excludeId, bForm: bFormDigits },
  ))[0] as { application_no: string; admission_no: string | null; full_name: string; class_name: string; status: string }[];
  if (applications[0]) {
    const row = applications[0];
    return { applicationNo: row.application_no, admissionNo: row.admission_no, fullName: row.full_name, className: row.class_name, status: row.status, matchType: "B-Form" as const };
  }

  // Already-enrolled students block re-admission with the same B-Form.
  const students = (await conn.query(
    `SELECT admission_no, full_name, grade, section, status FROM students
     WHERE REPLACE(REPLACE(birth_certificate_no, '-', ''), ' ', '') = :bForm LIMIT 1`,
    { bForm: bFormDigits },
  ))[0] as { admission_no: string; full_name: string; grade: string; section: string; status: string }[];
  if (students[0]) {
    const row = students[0];
    return { applicationNo: row.admission_no, admissionNo: row.admission_no, fullName: row.full_name, className: row.grade, status: row.status, matchType: "B-Form" as const };
  }
  return null;
}

/**
 * Reads a fee_plan JSON column safely. mysql2 already parses JSON columns into
 * objects, so a plain JSON.parse(String(value)) would throw on "[object Object]".
 */
export function parseFeePlan(value: unknown): FeePlan | null {
  if (value == null || value === "") return null;
  if (typeof value === "object") return value as FeePlan;
  try {
    return JSON.parse(String(value)) as FeePlan;
  } catch {
    return null;
  }
}

const sqlDate = (value: unknown): string | null => {
  if (value == null || value === "") return null;
  // mysql2 returns DATE columns as midnight Dates â€” read local parts so the
  // stored calendar day survives regardless of server timezone.
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${value.getFullYear()}-${month}-${day}`;
  }
  const clean = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null;
};

/** Wizard admission sources -> request queue sources (unknown values become Other). */
const mapRequestSource = (source: string) => {
  if (source === "Walk-In") return "Walk-In";
  if (source === "Referral") return "Referral";
  if (source === "Website" || source === "Social Media") return "Public Form";
  if (source === "Public Form" || source === "Parent Portal" || source === "Phone" || source === "Other") return source;
  return "Other";
};

/**
 * Submit-for-approval mirror: every wizard application submitted for approval
 * appears in the Admission Requests queue (officer triage) exactly like a
 * public-form request. Idempotent per application â€” a resubmit updates the
 * existing queue row instead of creating a second one, and reopens it when
 * the previous decision was terminal. Call inside the submit transaction.
 */
export async function mirrorApplicationToRequestQueue(conn: Conn, admissionId: number, actor: string) {
  const rows = (await conn.query("SELECT * FROM admissions WHERE id = :id LIMIT 1", { id: admissionId }))[0] as Record<string, unknown>[];
  const app = rows[0];
  if (!app) throw new Error("Application not found.");
  const str = (key: string) => (app[key] == null ? "" : String(app[key]));
  const nul = (key: string) => {
    const value = app[key];
    return value == null || String(value) === "" ? null : String(value);
  };

  // Primary contact first, then the first adult with a name.
  const primary = str("primary_contact") || "Guardian";
  const candidates = [
    { relation: "Father", name: str("father_name"), mobile: str("father_mobile") },
    { relation: "Mother", name: str("mother_name"), mobile: str("mother_mobile") },
    { relation: str("guardian_relationship") || "Guardian", name: str("guardian_name"), mobile: str("guardian_mobile") },
  ];
  const guardian =
    candidates.find((c) => c.relation === primary && (c.name || c.mobile)) ??
    candidates.find((c) => c.name || c.mobile) ?? { relation: "Guardian", name: "", mobile: "" };

  const applicationNo = str("application_no");
  const wizardSource = str("admission_source");
  const params = {
    studentName: str("full_name"),
    dateOfBirth: sqlDate(app.date_of_birth),
    gender: str("gender"),
    desiredClass: str("class_name"),
    campus: str("campus") || "Main Campus",
    previousSchool: nul("previous_school"),
    guardianName: guardian.name,
    guardianRelation: guardian.relation || "Guardian",
    guardianMobile: guardian.mobile,
    guardianEmail: nul("guardian_email"),
    address: nul("residential_address"),
    source: mapRequestSource(wizardSource),
    applicationNo: applicationNo || null,
  };

  const existing = (await conn.query(
    "SELECT id, status, request_no FROM admission_requests WHERE application_id = :id LIMIT 1",
    { id: admissionId },
  ))[0] as { id: number; status: string; request_no: string }[];

  if (existing.length) {
    const current = existing[0];
    const reopen = current.status === "Approved" || current.status === "Rejected";
    await conn.query(
      `UPDATE admission_requests SET
         student_name = :studentName, date_of_birth = :dateOfBirth, gender = :gender,
         desired_class = :desiredClass, campus = :campus, previous_school = :previousSchool,
         guardian_name = :guardianName, guardian_relation = :guardianRelation,
         guardian_mobile = :guardianMobile, guardian_email = :guardianEmail,
         address = :address, source = :source, application_no = :applicationNo
         ${reopen ? ", status = 'New'" : ""}
       WHERE id = :requestId`,
      { ...params, requestId: current.id },
    );
    await conn.query(
      `INSERT INTO admission_request_events (request_id, actor, event, from_status, to_status, note)
       VALUES (:requestId, :actor, 'submitted', :fromStatus, :toStatus, :note)`,
      {
        requestId: current.id,
        actor,
        fromStatus: current.status,
        toStatus: reopen ? "New" : current.status,
        note: `Application ${applicationNo} submitted for approval from the Admit Student wizard${wizardSource ? ` (source: ${wizardSource})` : ""}.`,
      },
    );
    return { requestId: current.id, requestNo: current.request_no };
  }

  const requestNo = await nextAdmissionRequestNo(conn);
  const result = (await conn.query(
    `INSERT INTO admission_requests
       (request_no, status, student_name, date_of_birth, gender, desired_class, campus,
        previous_school, guardian_name, guardian_relation, guardian_mobile, guardian_email,
        address, source, application_id, application_no, created_by)
     VALUES (:requestNo, 'New', :studentName, :dateOfBirth, :gender, :desiredClass, :campus,
             :previousSchool, :guardianName, :guardianRelation, :guardianMobile, :guardianEmail,
             :address, :source, :applicationId, :applicationNo, :createdBy)`,
    { ...params, requestNo, applicationId: admissionId, createdBy: actor },
  ))[0] as { insertId: number };
  await conn.query(
    `INSERT INTO admission_request_events (request_id, actor, event, to_status, note)
     VALUES (:requestId, :actor, 'created', 'New', :note)`,
    {
      requestId: result.insertId,
      actor,
      note: `Application ${applicationNo} submitted for approval from the Admit Student wizard${wizardSource ? ` (source: ${wizardSource})` : ""}.`,
    },
  );
  return { requestId: result.insertId, requestNo };
}

/** camelCase sanitized payload -> snake_case named placeholders for SQL. */
export function toSnakeParams<T extends Record<string, unknown>>(input: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [snakeize(key), value]));
}

/** snake_case DB row -> camelCase API shape the wizard consumes. */
export function presentRow<T extends Record<string, unknown>>(row: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [camelize(key), value]));
}

export function presentApplication(row: Record<string, unknown>) {
  const present = presentRow(row);
  const feePlan = parseFeePlan(row.fee_plan);
  present.feePlan = feePlan;
  if (present.dateOfBirth) present.dateOfBirth = dateOnly(present.dateOfBirth);
  if (present.admissionDate) present.admissionDate = dateOnly(present.admissionDate);
  if (present.dueDate) present.dueDate = dateOnly(present.dueDate);
  if (present.discountExpiry) present.discountExpiry = dateOnly(present.discountExpiry);
  delete present.photo; // large base64 â€” served through the profile/document endpoints only
  return present;
}

/**
 * Normalizes a DATE/DATETIME column to yyyy-mm-dd. mysql2 hands DATE columns
 * back as midnight Date objects, so a plain String(...).slice(0, 10) would
 * produce "Wed Apr 01" and silently fail every downstream date validation.
 */
export const dateOnly = (value: unknown): string => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${value.getFullYear()}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
};

export function presentDocument(row: Record<string, unknown>) {
  const present = presentRow(row);
  if (present.exceptionExpiry) present.exceptionExpiry = dateOnly(present.exceptionExpiry);
  if (present.uploadedAt) present.uploadedAt = String(present.uploadedAt).slice(0, 19).replace("T", " ");
  if (present.reviewedAt) present.reviewedAt = String(present.reviewedAt).slice(0, 19).replace("T", " ");
  return present;
}

/** Required documents are satisfied when Verified, or when an authorized exception with a reason is on file. */
export function documentGate(documents: Record<string, unknown>[], settings: Record<string, string>) {
  const requiresBirthCertificate = settings.require_birth_certificate === "1";
  const requiredTypes = requiresBirthCertificate ? REQUIRED_DOC_TYPES : [];
  const uploadedRequired = requiredTypes.filter((type) =>
    documents.some((doc) => doc.doc_type === type && (doc.verification === "Verified" || doc.exception_reason)),
  );
  const pending = requiredTypes.filter((type) => !uploadedRequired.includes(type));
  return { requiredTypes, pending, complete: pending.length === 0 };
}

/**
 * Activation: permanent Student ID + enrollment + family link + initial
 * invoice + portal invite, all in one transaction. `finalStatus` is
 * "Active", or "Approved Awaiting Payment" when the school enables
 * payment-before-activation. Idempotent â€” a retry after a payment failure
 * cannot create a duplicate admission because the student row is keyed on
 * admission_no and the flag is checked first.
 */
export async function activateApplication(conn: Conn, id: number, actor: string, finalStatus: "Active" | "Approved Awaiting Payment" = "Active") {
  const rows = (await conn.query(
    // DATE columns formatted in SQL so the calendar day written into `students`
    // is exactly the day stored here (mysql2 Date objects shift it when the
    // server is not on UTC).
    `SELECT *,
            DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS date_of_birth,
            DATE_FORMAT(admission_date, '%Y-%m-%d') AS admission_date
       FROM admissions WHERE id = :id FOR UPDATE`,
    { id },
  ))[0] as Record<string, unknown>[];
  const app = rows[0] as {
    id: number;
    status: string;
    admission_no: string | null;
    application_no: string;
    full_name: string;
    class_name: string;
    section_name: string | null;
    father_name: string | null;
    mother_name: string | null;
    guardian_name: string | null;
    guardian_mobile: string | null;
    father_mobile: string | null;
    mother_mobile: string | null;
    guardian_email: string | null;
    father_cnic: string | null;
    mother_cnic: string | null;
    father_occupation: string | null;
    mother_occupation: string | null;
    photo: string | null;
    gender: string;
    date_of_birth: string | null;
    b_form_no: string | null;
    nationality: string | null;
    religion: string | null;
    blood_group: string | null;
    medical_conditions: string | null;
    assistance_notes: string | null;
    session_name: string | null;
    shift: string | null;
    campus: string | null;
    admission_date: string | null;
    admission_type: string | null;
    previous_school: string | null;
    roll_number: string | null;
    family_code: string | null;
    residential_address: string | null;
    city: string | null;
    primary_contact: string | null;
    fee_plan: string | null;
    due_date: string | null;
    discount_type: string | null;
    discount_value: string | null;
    discount_reason: string | null;
    discount_approved_by: string | null;
    discount_expiry: string | null;
    transport_opt_in: number;
    transport_route: string | null;
    transport_stop: string | null;
    transport_fee: string | null;
    portal_invite: number;
    student_login: number;
    primary_guardian_id: number | null;
    invoice_id: number | null;
    invoice_amount: string | null;
    invoice_status: string | null;
    invite_token: string | null;
    invite_status: string | null;
    documents_complete: number;
    submitted_at: string | null;
    submitted_by: string | null;
    reviewed_by: string | null;
    reviewed_at: string | null;
    decision_by: string | null;
    decision_at: string | null;
    decision_reason: string | null;
    activated_at: string | null;
    activated_by: string | null;
    created_by: string | null;
    created_at: string;
    updated_at: string;
  } | null;
  if (!app) throw new Error("Application not found.");
  if (app.status === "Active") return { alreadyActive: true as const };
  if (!["Approved Awaiting Payment", "Approved"].includes(String(app.status))) {
    throw new Error("Only approved applications can be activated.");
  }

  // Seat capacity check against live enrollments for this section.
  const sectionRows = (await conn.query(
    `SELECT s.id, s.student_capacity, c.name AS class_name
     FROM sections s JOIN classes c ON c.id = s.class_id
     WHERE c.name = :className AND s.name = :sectionName LIMIT 1`,
    { className: String(app.class_name), sectionName: String(app.section_name ?? "A") },
  ))[0] as { id: number; student_capacity: number; class_name: string }[];
  const section = sectionRows[0];
  if (!section) throw new Error(`Section ${app.section_name ?? "A"} was not found for ${app.class_name}.`);
  const enrolled = ((await conn.query(
    "SELECT COUNT(*) AS n FROM student_enrollments WHERE section_id = :sectionId AND status = 'Active'",
    { sectionId: section.id },
  ))[0] as { n: number }[])[0];
  if (enrolled.n >= section.student_capacity) {
    throw new Error(`Section ${app.class_name} - ${app.section_name} is at full capacity (${section.student_capacity}).`);
  }

  const admissionNo = String(app.admission_no || (await nextAdmissionNo(conn)));

  // 1. Permanent student record.
  await conn.query(
    `INSERT INTO students
       (admission_no, full_name, grade, section, gender, status, father_name, profile_photo,
        date_of_birth, birth_certificate_no, blood_group, nationality, religion, medical_conditions,
        assistance_notes, campus, admission_date, admission_type, previous_school, roll_number,
        family_code, guardian_name, guardian_mobile, address, city)
     VALUES
       (:admissionNo, :fullName, :grade, :section, :gender, 'Active', :fatherName, :photo,
        :dateOfBirth, :bFormNo, :bloodGroup, :nationality, :religion, :medicalConditions,
        :assistanceNotes, :campus, :admissionDate, :admissionType, :previousSchool, :rollNumber,
        :familyCode, :guardianName, :guardianMobile, :address, :city)
     ON DUPLICATE KEY UPDATE
       full_name = VALUES(full_name), grade = VALUES(grade), section = VALUES(section),
       gender = VALUES(gender), status = 'Active', father_name = VALUES(father_name),
       profile_photo = COALESCE(VALUES(profile_photo), profile_photo),
       date_of_birth = VALUES(date_of_birth), birth_certificate_no = VALUES(birth_certificate_no),
       blood_group = VALUES(blood_group), nationality = VALUES(nationality), religion = VALUES(religion),
       medical_conditions = VALUES(medical_conditions), assistance_notes = VALUES(assistance_notes),
       campus = VALUES(campus), admission_date = VALUES(admission_date), admission_type = VALUES(admission_type),
       previous_school = VALUES(previous_school), roll_number = COALESCE(VALUES(roll_number), roll_number),
       family_code = VALUES(family_code), guardian_name = VALUES(guardian_name),
       guardian_mobile = VALUES(guardian_mobile), address = VALUES(address), city = VALUES(city)`,
    {
      admissionNo,
      fullName: app.full_name,
      grade: app.class_name,
      section: app.section_name ?? "A",
      gender: ["Male", "Female", "Other"].includes(String(app.gender)) ? app.gender : "Other",
      fatherName: app.father_name ?? app.guardian_name ?? "",
      photo: app.photo ?? null,
      dateOfBirth: app.date_of_birth ?? null,
      bFormNo: app.b_form_no ?? null,
      bloodGroup: app.blood_group ?? null,
      nationality: app.nationality ?? null,
      religion: app.religion ?? null,
      medicalConditions: app.medical_conditions ?? null,
      assistanceNotes: app.assistance_notes ?? null,
      campus: app.campus ?? "Main Campus",
      admissionDate: app.admission_date ?? null,
      admissionType: app.admission_type ?? "New",
      previousSchool: app.previous_school ?? null,
      rollNumber: app.roll_number ?? null,
      familyCode: app.family_code ?? null,
      guardianName: app.father_name ?? app.mother_name ?? app.guardian_name ?? null,
      guardianMobile: app.father_mobile ?? app.mother_mobile ?? app.guardian_mobile ?? null,
      address: app.residential_address ?? null,
      city: app.city ?? null,
    },
  );

  // 2. Roll number (auto per section/session, manual only when the setting allows).
  let rollNumber = app.roll_number ? String(app.roll_number) : null;
  if (!rollNumber) {
    const maxRoll = ((await conn.query(
      "SELECT MAX(CAST(roll_number AS UNSIGNED)) AS maxRoll FROM student_enrollments WHERE section_id = :sectionId",
      { sectionId: section.id },
    ))[0] as { maxRoll: number | null }[])[0];
    rollNumber = String((maxRoll.maxRoll ?? 0) + 1);
  }

  // 3. Session enrollment â€” the row section rosters / attendance / LMS read.
  await conn.query(
    `INSERT INTO student_enrollments
       (admission_no, session_name, class_name, section_name, section_id, roll_number, campus, shift, status)
     VALUES (:admissionNo, :sessionName, :className, :sectionName, :sectionId, :rollNumber, :campus, :shift, 'Active')
     ON DUPLICATE KEY UPDATE section_name = VALUES(section_name), section_id = VALUES(section_id),
       roll_number = VALUES(roll_number), status = 'Active'`,
    {
      admissionNo,
      sessionName: app.session_name,
      className: app.class_name,
      sectionName: app.section_name ?? "A",
      sectionId: section.id,
      rollNumber,
      campus: app.campus ?? "Main Campus",
      shift: app.shift ?? null,
    },
  );

  // 4. Family link â€” never merge adults just because they share a phone number.
  let familyCode = app.family_code ? String(app.family_code) : null;
  const primaryGuardianName = String(app.father_name ?? "") || String(app.mother_name ?? "") || String(app.guardian_name ?? "");
  const primaryMobile = String(app.father_mobile ?? "") || String(app.mother_mobile ?? "") || String(app.guardian_mobile ?? "");

  if (!familyCode) {
    familyCode = await nextFamilyCode(conn);
    await conn.query(
      `INSERT INTO families (family_code, family_name, primary_contact_name, primary_mobile, cnic, address, city)
       VALUES (:familyCode, :familyName, :contactName, :mobile, :cnic, :address, :city)`,
      {
        familyCode,
        familyName: primaryGuardianName || app.full_name,
        contactName: primaryGuardianName || "",
        mobile: primaryMobile || null,
        cnic: app.father_cnic ?? app.mother_cnic ?? null,
        address: app.residential_address ?? null,
        city: app.city ?? null,
      },
    );
  }

  let primaryGuardianId: number | null = null;
  if (primaryGuardianName) {
    const email = String(app.guardian_email ?? "") || null;
    const existing = (await conn.query(
      `SELECT id FROM parent_accounts
       WHERE (cnic IS NOT NULL AND cnic <> '' AND cnic = :cnic)
          OR (email = :email AND :email IS NOT NULL)
          OR (phone = :phone AND :phone IS NOT NULL)
       LIMIT 1`,
      { cnic: app.father_cnic ?? app.mother_cnic ?? "", email, phone: primaryMobile || null },
    ))[0] as { id: number }[];
    if (existing.length) {
      primaryGuardianId = existing[0].id;
      await conn.query("UPDATE parent_accounts SET family_code = COALESCE(family_code, :familyCode) WHERE id = :id", { familyCode, id: primaryGuardianId });
    } else {
      const insert = (await conn.query(
        `INSERT INTO parent_accounts (full_name, email, phone, cnic, occupation, address, relationship, status, family_code)
         VALUES (:fullName, :email, :phone, :cnic, :occupation, :address, :relationship, 'Active', :familyCode)`,
        {
          fullName: primaryGuardianName,
          email: email ?? `${familyCode.toLowerCase()}@guardian.edufusion.local`,
          phone: primaryMobile || null,
          cnic: app.father_cnic ?? app.mother_cnic ?? null,
          occupation: app.father_occupation ?? app.mother_occupation ?? null,
          address: app.residential_address ?? null,
          relationship: ["Father", "Mother", "Guardian", "Other"].includes(String(app.primary_contact)) ? app.primary_contact : "Guardian",
          familyCode,
        },
      ))[0] as { insertId: number };
      primaryGuardianId = insert.insertId;
    }
    await conn.query(
      `INSERT INTO parent_student_links (parent_id, admission_no, relation, is_primary)
       VALUES (:parentId, :admissionNo, :relation, 1)
       ON DUPLICATE KEY UPDATE relation = VALUES(relation), is_primary = 1`,
      { parentId: primaryGuardianId, admissionNo, relation: app.primary_contact ?? "Guardian" },
    );
  }

  await conn.query(
    "UPDATE students SET family_code = :familyCode, primary_guardian_id = :guardianId, roll_number = COALESCE(roll_number, :rollNumber) WHERE admission_no = :admissionNo",
    { familyCode, guardianId: primaryGuardianId, rollNumber, admissionNo },
  );

  // 5. Initial invoice from the fee plan snapshot. Security Deposit stays
  //    refundable = 1 so finance reports never count it as tuition revenue.
  const emptyPlan: FeePlan = {
    items: [],
    dueDate: null,
    transport: { optIn: false, route: "", stop: "", fee: 0 },
    discount: null,
  };
  const plan = parseFeePlan(app.fee_plan) ?? emptyPlan;
  const totals = feeTotals(plan);
  let invoiceId: number | null = null;
  let invoiceNo: string | null = null;
  if (totals.selected.length || plan.transport.optIn) {
    invoiceNo = await nextInvoiceNo(conn);
    const dueDate = app.due_date ?? plan.dueDate ?? null;
    const invoice = (await conn.query(
      `INSERT INTO fee_invoices
         (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date, subtotal, discount, total, status, created_by)
       VALUES (:invoiceNo, :admissionNo, :studentName, :className, :sessionName, :campus, CURDATE(), :dueDate, :subtotal, :discount, :total, 'Issued', :createdBy)`,
      {
        invoiceNo,
        admissionNo,
        studentName: app.full_name,
        className: app.class_name,
        sessionName: app.session_name,
        campus: app.campus ?? "Main Campus",
        dueDate,
        subtotal: totals.subtotal,
        discount: totals.discount,
        total: totals.total,
        createdBy: actor,
      },
    ))[0] as { insertId: number };
    invoiceId = invoice.insertId;

    const invoiceItems = [
      ...totals.selected.map((item) => ({ feeType: item.feeType, description: `${item.frequency} charge`, amount: item.amount, refundable: item.refundable })),
      ...(plan.transport.optIn ? [{ feeType: "Transport Fee", description: `Route ${plan.transport.route || "-"} / Stop ${plan.transport.stop || "-"}`, amount: plan.transport.fee, refundable: false }] : []),
    ];
    for (const item of invoiceItems) {
      await conn.query(
        `INSERT INTO fee_invoice_items (invoice_id, fee_type, description, amount, refundable)
         VALUES (:invoiceId, :feeType, :description, :amount, :refundable)
         ON DUPLICATE KEY UPDATE amount = VALUES(amount), refundable = VALUES(refundable)`,
        { invoiceId, ...item },
      );
    }
  }

  // 6. Portal invite â€” a secure activation token, never a plain password.
  const token = randomBytes(24).toString("hex");
  await conn.query(
    `INSERT INTO portal_invites (token, purpose, admission_no, email, status, note, expires_at)
     VALUES (:token, 'Parent Portal', :admissionNo, :email, 'Pending', :note, DATE_ADD(NOW(), INTERVAL 30 DAY))`,
    {
      token,
      admissionNo,
      email: app.guardian_email ?? null,
      note: `Parent portal activation for ${app.full_name}${app.portal_invite ? "" : " (portal invite toggled off â€” token kept on file)"}`,
    },
  );

  await conn.query(
    `UPDATE admissions SET
       status = :finalStatus, admission_no = :admissionNo, roll_number = :rollNumber,
       family_code = :familyCode, activated_at = NOW(), activated_by = :actor,
       invoice_id = :invoiceId, invoice_amount = :invoiceAmount,
       invoice_status = :invoiceStatus, invite_token = :token,
       invite_status = :inviteStatus
     WHERE id = :id`,
    {
      finalStatus,
      admissionNo,
      rollNumber,
      familyCode,
      actor,
      invoiceId,
      invoiceAmount: invoiceId ? totals.total : 0,
      invoiceStatus: invoiceId ? "Issued" : null,
      token,
      inviteStatus: finalStatus === "Active" && app.portal_invite ? "Pending" : "Not Sent",
      id,
    },
  );

  return { alreadyActive: false as const, admissionNo, rollNumber, familyCode, invoiceNo, invoiceAmount: invoiceId ? totals.total : 0, inviteToken: token };
}

/**
 * Completes an inquiry-derived application so the student record can be
 * created straight from the Admission Requests queue.
 *
 * An inquiry carries the student, class and guardian only. This fills the
 * pieces the school's own setup provides (session, section, fee plan, due
 * date), waives the birth certificate an inquiry never carried with the
 * admin's stated reason, and then activates the application — permanent
 * student id, enrollment, invoice and portal invite — in the caller's
 * transaction.
 */
export async function completeInquiryApplication(
  conn: Conn,
  applicationId: number,
  actor: string,
  options: { exceptionReason?: string; skipDocGate?: boolean } = {},
) {
  const rows = (await conn.query("SELECT * FROM admissions WHERE id = :id FOR UPDATE", { id: applicationId }))[0] as Record<string, unknown>[];
  const app = rows[0];
  if (!app) throw new Error("Application not found.");
  if (String(app.status) === "Active") {
    return {
      alreadyActive: true as const,
      admissionNo: String(app.admission_no ?? ""),
      rollNumber: "",
      familyCode: "",
      invoiceNo: "",
      invoiceAmount: 0,
      inviteToken: "",
    };
  }

  const className = String(app.class_name ?? "").trim();
  if (!className) throw new Error("This application has no class yet — open it in the wizard and pick a class.");
  const campus = String(app.campus ?? "Main Campus");

  // Session — the active academic year.
  const sessionRows = (await conn.query(
    "SELECT name FROM academic_years WHERE status = 'Active' ORDER BY start_date DESC, id DESC LIMIT 1",
  ))[0] as { name: string }[];
  const sessionName = String(app.session_name ?? "") || sessionRows[0]?.name || "";

  // Section — the first active section of that class.
  let sectionName = String(app.section_name ?? "");
  if (!sectionName) {
    const sectionRows = (await conn.query(
      `SELECT s.name FROM sections s JOIN classes c ON c.id = s.class_id
        WHERE c.name = :className AND c.status = 'Active' AND s.status = 'Active'
        ORDER BY s.name LIMIT 1`,
      { className },
    ))[0] as { name: string }[];
    sectionName = sectionRows[0]?.name ?? "";
  }

  // Fee plan — the class structure; monthly and one-time charges are selected.
  const feeRows = (await conn.query(
    `SELECT fee_type, amount, frequency, refundable FROM fee_structures
      WHERE class_name = :className AND campus = :campus AND status = 'Active' ORDER BY id`,
    { className, campus },
  ))[0] as { fee_type: string; amount: number; frequency: string; refundable: number }[];
  const items = feeRows.map((row) => ({
    feeType: String(row.fee_type),
    amount: Number(row.amount),
    frequency: String(row.frequency),
    refundable: Number(row.refundable) === 1,
    selected: row.frequency === "Monthly" || row.frequency === "One-Time",
  }));

  // mysql2 hands DATE columns back as Date objects — read the calendar day so
  // the stored due date is never a locale string.
  const storedDueDate = app.due_date instanceof Date ? dateOnly(app.due_date) : String(app.due_date ?? "");
  const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(storedDueDate)
    ? storedDueDate
    : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const feePlan: FeePlan = {
    items,
    dueDate,
    transport: { optIn: false, route: "", stop: "", fee: 0 },
    discount: null,
  };

  // An inquiry carries a postal address, not a city — the last part of the
  // address the parent wrote is the city. The guardian doubles as the
  // emergency contact until the school records a separate one.
  const address = String(app.residential_address ?? "").trim();
  const city = String(app.city ?? "").trim() || (address.includes(",") ? address.split(",").pop()?.trim() ?? "" : "");
  const guardianName = String(app.father_name ?? "") || String(app.mother_name ?? "") || String(app.guardian_name ?? "");
  const guardianMobile = String(app.father_mobile ?? "") || String(app.mother_mobile ?? "") || String(app.guardian_mobile ?? "");
  const emergencyName = String(app.emergency_name ?? "") || guardianName;
  const emergencyPhone = String(app.emergency_phone ?? "") || guardianMobile;

  await conn.query(
    `UPDATE admissions SET session_name = :sessionName, class_name = :className, section_name = :sectionName,
        fee_plan = :feePlan, due_date = :dueDate, city = :city, emergency_name = :emergencyName,
        emergency_phone = :emergencyPhone, status = 'Approved Awaiting Payment',
        submitted_at = NOW(), submitted_by = :actor, approved_at = NOW(), decision_by = :actor
      WHERE id = :id`,
    {
      sessionName,
      className,
      sectionName,
      feePlan: JSON.stringify(feePlan),
      dueDate,
      city,
      emergencyName,
      emergencyPhone,
      actor,
      id: applicationId,
    },
  );

  // The required birth certificate an inquiry never carried — waived with the
  // admin's stated reason, exactly like the wizard's Record Exception.
  const exceptionReason = String(options.exceptionReason ?? "").trim();
  if (exceptionReason) {
    for (const docType of REQUIRED_DOC_TYPES) {
      await conn.query(
        `INSERT INTO admission_documents (admission_id, doc_type, is_required, exception_reason, exception_by)
         VALUES (:id, :docType, 1, :reason, :actor)
         ON DUPLICATE KEY UPDATE exception_reason = VALUES(exception_reason), exception_by = VALUES(exception_by)`,
        { id: applicationId, docType, reason: exceptionReason, actor },
      );
    }
  }

  const fresh = (await conn.query("SELECT * FROM admissions WHERE id = :id", { id: applicationId }))[0] as Record<string, unknown>[];
  const settings = await getSettings();
  const sanitized = sanitizeApplication(presentApplication(fresh[0]));
  // A verified document (the officer opened and checked the file) or a written
  // exception both satisfy the required-document gate.
  const errors = validateApplication(sanitized, settings, {
    documentException: Boolean(exceptionReason) || Boolean(options.skipDocGate),
  });
  if (errors.length) throw new Error(errors[0].message);

  return activateApplication(conn, applicationId, actor, "Active");
}
