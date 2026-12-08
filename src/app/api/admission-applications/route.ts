import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  ADMISSION_STATUSES,
  APPLICATION_COLUMNS,
  EDITABLE_STATUSES,
  findDuplicateCandidates,
  findExactDuplicate,
  getSettings,
  mirrorApplicationToRequestQueue,
  nextApplicationNo,
  presentRow,
  sanitizeApplication,
  saveAdmissionDocuments,
  toSnakeParams,
  validateApplication,
  documentGate,
} from "@/lib/admissions";

/** Expected client-side failures so they aren't reported as 500s. */
class AdmissionRequestError extends Error {
  constructor(message: string, readonly statusCode: number, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "AdmissionRequestError";
  }
}

const STATUSES = [...ADMISSION_STATUSES];

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const status = params.get("status") ?? "";
  const search = (params.get("search") ?? "").trim();
  const conditions: string[] = [];
  const values: Record<string, string> = {};
  if (status && (STATUSES as string[]).includes(status)) {
    conditions.push("a.status = :status");
    values.status = status;
  }
  if (search) {
    conditions.push(
      "(a.application_no LIKE :search OR a.full_name LIKE :search OR a.admission_no LIKE :search OR a.b_form_no LIKE :search OR a.father_name LIKE :search OR a.guardian_name LIKE :search)",
    );
    values.search = `%${search}%`;
  }

  const rows = await db
    .query(
      `SELECT a.id, a.application_no, a.status, a.full_name, a.first_name, a.last_name, a.gender, a.date_of_birth,
              a.class_name, a.section_name, a.campus, a.session_name, a.admission_date, a.admission_no,
              a.roll_number, a.father_name, a.mother_name, a.guardian_name, a.primary_contact,
              a.family_code, a.family_link_mode, a.b_form_no, a.documents_complete,
              a.invoice_amount, a.invoice_status, a.invite_status, a.submitted_by, a.submitted_at,
              a.decision_by, a.decision_at, a.decision_reason, a.activated_at, a.created_by, a.created_at, a.updated_at,
              (SELECT COUNT(*) FROM admission_documents d WHERE d.admission_id = a.id) AS document_count,
              (SELECT COUNT(*) FROM admission_documents d WHERE d.admission_id = a.id AND d.verification = 'Pending' AND d.file_data IS NOT NULL) AS pending_verifications,
              (SELECT paid_amount FROM fee_invoices i WHERE i.id = a.invoice_id) AS invoice_paid
       FROM admissions a
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY a.updated_at DESC
       LIMIT 200`,
      values,
    )
    .then(([rows]) => rows as Record<string, unknown>[]);

  return NextResponse.json(rows.map((row) => presentRow(row)));
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid admission payload." }, { status: 400 });
  }

  const action = body.action === "submit" ? "submit" : "save";
  const raw = body.application && typeof body.application === "object" ? (body.application as Record<string, unknown>) : {};
  const app = sanitizeApplication(raw);
  const documents = Array.isArray(body.documents) ? (body.documents as Record<string, unknown>[]).slice(0, 12) : [];
  const settings = await getSettings();

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    let id = Number(raw.id ?? 0);
    let applicationNo = String(raw.applicationNo ?? "");
    let status = "Draft";

    if (id) {
      const existing = (await connection.query("SELECT id, status, application_no FROM admissions WHERE id = :id LIMIT 1", { id }))[0] as { id: number; status: string; application_no: string }[];
      if (!existing.length) throw new AdmissionRequestError("Application not found.", 404);
      if (!EDITABLE_STATUSES.includes(existing[0].status)) {
        throw new AdmissionRequestError(`This application is ${existing[0].status} and can no longer be edited.`, 409);
      }
      status = existing[0].status;
      applicationNo = existing[0].application_no;
      await connection.query(`UPDATE admissions SET ${SET_CLAUSE} WHERE id = :id`, { ...toSnakeParams(app), id });
    } else {
      applicationNo = await nextApplicationNo(connection);
      const result = (await connection.query(
        `INSERT INTO admissions (application_no, status, created_by, ${INSERT_COLUMNS})
         VALUES (:applicationNo, 'Draft', :createdBy, ${INSERT_VALUES})`,
        { ...toSnakeParams(app), applicationNo, createdBy: user.name },
      ))[0] as { insertId: number };
      id = result.insertId;
      await saveDocuments(connection, id, documents);
      // A fresh "Save Draft" stops here; a submit continues into the gates
      // below so a create-and-submit also lands in the request queue.
      if (action !== "submit") {
        await connection.commit();
        return NextResponse.json({ id, applicationNo, status: "Draft" });
      }
    }

    await saveDocuments(connection, id, documents);

    if (action === "submit") {
      const errors = validateApplication(app, settings);
      if (errors.length) {
        throw new AdmissionRequestError(errors[0].message, 400, { validationErrors: errors });
      }

      const exactDuplicate = await findExactDuplicate(connection, app, id);
      if (exactDuplicate) {
        throw new AdmissionRequestError(
          `Duplicate blocked: B-Form / admission number already exists on ${exactDuplicate.applicationNo} (${exactDuplicate.fullName}).`,
          409,
          { duplicates: [exactDuplicate], requiresAck: false },
        );
      }

      const similar = await findDuplicateCandidates(app, id);
      if (similar.length && body.duplicateAck !== true) {
        await connection.rollback();
        return NextResponse.json(
          {
            error: "Similar applications found — a reviewer must decide before this can be submitted.",
            requiresAck: true,
            duplicates: similar,
          },
          { status: 409 },
        );
      }

      const gate = await documentGateFor(connection, id, settings);
      status = gate.complete ? "Submitted" : "Pending Documents";
      await connection.query(
        `UPDATE admissions SET status = :status, documents_complete = :complete,
           submitted_at = NOW(), submitted_by = :actor,
           duplicate_of = :duplicateOf, duplicate_ack_by = :ackBy
         WHERE id = :id`,
        {
          status,
          complete: gate.complete ? 1 : 0,
          actor: user.name,
          duplicateOf: similar.length && body.duplicateAck === true ? similar[0].applicationNo : null,
          ackBy: similar.length && body.duplicateAck === true ? user.name : null,
          id,
        },
      );

      // Submit-for-approval mirrors the application into the Admission
      // Requests queue so the officer triages it there.
      const mirrored = await mirrorApplicationToRequestQueue(connection, id, user.name);
      await connection.commit();
      return NextResponse.json({ id, applicationNo, status, requestId: mirrored.requestId, requestNo: mirrored.requestNo });
    }

    await connection.commit();
    return NextResponse.json({ id, applicationNo, status });
  } catch (error) {
    await connection.rollback();
    if (error instanceof AdmissionRequestError) {
      return NextResponse.json({ error: error.message, ...error.extra }, { status: error.statusCode });
    }
    console.error("Admission save failed:", error);
    return NextResponse.json({ error: "Admission could not be saved." }, { status: 500 });
  } finally {
    connection.release();
  }
}

const SET_CLAUSE = APPLICATION_COLUMNS.map((column) => `${column} = :${column}`).join(", ");
const INSERT_COLUMNS = APPLICATION_COLUMNS.join(", ");
const INSERT_VALUES = APPLICATION_COLUMNS.map((column) => `:${column}`).join(", ");

async function saveDocuments(connection: Awaited<ReturnType<typeof db.getConnection>>, admissionId: number, documents: Record<string, unknown>[]) {
  return saveAdmissionDocuments(connection, admissionId, documents);
}

async function documentGateFor(connection: Awaited<ReturnType<typeof db.getConnection>>, id: number, settings: Record<string, string>) {
  const docs = (await connection.query(
    "SELECT doc_type, verification, exception_reason FROM admission_documents WHERE admission_id = :id",
    { id },
  ))[0] as { doc_type: string; verification: string; exception_reason: string | null }[];
  return documentGate(docs, settings);
}
