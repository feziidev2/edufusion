import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  ADMISSION_STATUSES,
  EDITABLE_STATUSES,
  REQUIRED_DOC_TYPES,
  findDuplicateCandidates,
  getSettings,
  nextApplicationNo,
  presentRow,
  sanitizeApplication,
  toSnakeParams,
  validateApplication,
  documentGate,
} from "@/lib/admissions";

async function findExactDuplicate(connection: Awaited<ReturnType<typeof db.getConnection>>, app: ReturnType<typeof sanitizeApplication>, excludeId: number): Promise<{ applicationNo: string; admissionNo: string | null; fullName: string; className: string; status: string; matchType: "B-Form" } | null> {
  if (!app.bFormNo) return Promise.resolve(null);
  const bFormDigits = app.bFormNo.replace(/[-\s]/g, "");
  const applications = (await connection.query(
    `SELECT application_no, admission_no, full_name, class_name, status FROM admissions
     WHERE id <> :excludeId AND REPLACE(REPLACE(b_form_no, '-', ''), ' ', '') = :bForm
     LIMIT 1`,
    { excludeId, bForm: bFormDigits },
  ))[0] as { application_no: string; admission_no: string | null; full_name: string; class_name: string; status: string }[];
  if (applications[0]) {
    const row = applications[0];
    return { applicationNo: row.application_no, admissionNo: row.admission_no, fullName: row.full_name, className: row.class_name, status: row.status, matchType: "B-Form" };
  }
  const students = (await connection.query(
    `SELECT admission_no, full_name, grade, section, status FROM students
     WHERE REPLACE(REPLACE(birth_certificate_no, '-', ''), ' ', '') = :bForm LIMIT 1`,
    { bForm: bFormDigits },
  ))[0] as { admission_no: string; full_name: string; grade: string; section: string; status: string }[];
  if (students[0]) {
    const row = students[0];
    return { applicationNo: row.admission_no, admissionNo: row.admission_no, fullName: row.full_name, className: row.grade, status: row.status, matchType: "B-Form" };
  }
  return null;
}

/**
 * /api/admissions
 *
 * Thin compatibility endpoint used by older admin screens and the bulk import
 * viewer. New admissions are created through /api/admission-applications (the
 * PRD table that approval/activation reads). This endpoint mirrors the same
 * sanitize/validate helpers so the field contract stays consistent.
 */
class AdmissionError extends Error {
  constructor(message: string, readonly statusCode: number, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "AdmissionError";
  }
}

const STATUSES = [...ADMISSION_STATUSES];

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admissionNo = text(new URL(request.url).searchParams.get("admissionNo") ?? "", 32);
  if (!admissionNo) {
    return NextResponse.json({ error: "Missing admission number." }, { status: 400 });
  }

  const [application, student] = await Promise.all([
    db
      .query(
        `SELECT a.id, a.application_no, a.status, a.full_name, a.first_name, a.last_name, a.gender, a.date_of_birth,
                a.class_name, a.section_name, a.campus, a.session_name, a.admission_date, a.admission_no,
                a.roll_number, a.father_name, a.guardian_name, a.primary_contact,
                a.family_code, a.b_form_no
         FROM admissions a
         WHERE a.admission_no = :admissionNo OR a.application_no = :admissionNo
         ORDER BY a.id DESC
         LIMIT 1`,
        { admissionNo },
      )
      .then(([rows]) => rows as Record<string, unknown>[]),
    db
      .query(
        `SELECT admission_no, full_name, grade, section, gender, status, father_name, profile_photo
         FROM students
         WHERE admission_no = :admissionNo
         LIMIT 1`,
        { admissionNo },
      )
      .then(([rows]) => rows as { admission_no: string; full_name: string; grade: string; section: string; gender: string; status: string; father_name: string | null; profile_photo: string | null }[]),
  ]);

  const app = application[0];
  const studentRow = student[0];
  if (!app && !studentRow) {
    return NextResponse.json({ error: "Admission not found." }, { status: 404 });
  }

  return NextResponse.json({
    id: app?.id as number | undefined,
    admissionNo: String(app?.admission_no ?? studentRow?.admission_no ?? admissionNo),
    applicationNo: String(app?.application_no ?? admissionNo),
    status: (app?.status as string) ?? (studentRow?.status as string) ?? "Active",
    firstName: app?.first_name as string ?? "",
    lastName: app?.last_name as string ?? "",
    className: app?.class_name as string ?? studentRow?.grade ?? "",
    section: app?.section_name as string ?? studentRow?.section ?? "A",
    gender: (app?.gender as string) ?? studentRow?.gender ?? "Male",
    dateOfBirth: app?.date_of_birth as string | null ?? null,
    fullName: app?.full_name as string ?? studentRow?.full_name ?? "",
    profilePhoto: app?.photo as string ?? studentRow?.profile_photo ?? "",
    fatherFirstName: app?.father_name as string ?? studentRow?.father_name ?? "",
    guardianName: app?.guardian_name as string ?? "",
    primaryContact: app?.primary_contact as string ?? "Father",
    bFormNo: app?.b_form_no as string ?? "",
    familyCode: app?.family_code as string ?? "",
    campus: app?.campus as string ?? "Main Campus",
    admissionDate: app?.admission_date as string | null ?? null,
    ...((app ?? studentRow) as Record<string, unknown>),
  });
}

export async function POST(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid admission payload." }, { status: 400 });
  }

  const raw = Object.fromEntries(
    Object.entries(body as Record<string, unknown>).map(([key, value]) => [key, text(value, key === "profilePhoto" ? 2_000_000 : 255)]),
  );

  // Keep the old required-field check for existing callers, but raise the
  // real validation to match the PRD wizard when possible.
  const legacyRequired = ["firstName", "lastName", "dateOfBirth", "className", "section", "admissionDate", "address"] as const;
  const missing = legacyRequired.filter((key) => !raw[key]);
  if (missing.length) {
    return NextResponse.json({ error: `Missing required fields: ${missing.join(", ")}` }, { status: 400 });
  }

  const app = sanitizeApplication(raw);
  const settings = await getSettings();
  const errors = validateApplication(app, settings);
  if (errors.length) {
    return NextResponse.json({ error: errors[0].message, validationErrors: errors }, { status: 400 });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const exactDuplicate = await findExactDuplicate(connection, app, 0);
    if (exactDuplicate) {
      throw new AdmissionError(
        `Duplicate blocked: ${exactDuplicate.matchType} already exists on ${exactDuplicate.applicationNo} (${exactDuplicate.fullName}).`,
        409,
        { duplicates: [exactDuplicate], requiresAck: false },
      );
    }

    const similar = await findDuplicateCandidates(app, 0);
    if (similar.length && String(raw.duplicateAck) !== "true") {
      // Don't block the save for the old endpoint, but warn the caller.
      return NextResponse.json(
        {
          error: "Similar applications found. Use the Admit Student wizard to submit with reviewer decision.",
          requiresAck: true,
          duplicates: similar,
        },
        { status: 409 },
      );
    }

    const applicationNo = await nextApplicationNo(connection);
    const result = (await connection.query(
      `INSERT INTO admissions
         (application_no, status, created_by, ${INSERT_COLUMNS})
       VALUES (:applicationNo, 'Draft', :createdBy, ${INSERT_VALUES})`,
      {
        applicationNo,
        createdBy: "api",
        ...toSnakeParams(app),
      },
    ))[0] as { insertId: number };

    await connection.commit();    const admissionNoResult = (app as { admissionNo?: string }).admissionNo ?? applicationNo;
    return NextResponse.json({ id: result.insertId, applicationNo, admissionNo: admissionNoResult, status: "Draft" });
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (error instanceof AdmissionError) {
      return NextResponse.json({ error: error.message, ...error.extra }, { status: error.statusCode });
    }
    console.error("Admission save failed:", error);
    return NextResponse.json({ error: "Admission could not be saved." }, { status: 500 });
  } finally {
    connection.release();
  }
}

const APPLICATION_COLUMNS = [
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

const INSERT_COLUMNS = APPLICATION_COLUMNS.join(", ");
const INSERT_VALUES = APPLICATION_COLUMNS.map((column) => `:${column}`).join(", ");

const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");