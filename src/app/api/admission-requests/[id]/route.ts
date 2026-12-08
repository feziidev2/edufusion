import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { REQUIRED_DOC_TYPES, completeInquiryApplication, dateOnly, nextApplicationNo } from "@/lib/admissions";
import {
  REQUEST_SELECT_COLUMNS,
  REQUEST_SOURCES,
  isTerminal,
  isoDate,
  isoDateTime,
  presentRequest,
  text,
} from "@/lib/admission-requests";

type Conn = Awaited<ReturnType<typeof db.getConnection>>;
type Ctx = { params: Promise<{ id: string }> };

type RequestRow = {
  id: number;
  status: string;
  student_name: string;
  /** Raw SELECT * row: the DATE column arrives snake_case as a Date object. */
  date_of_birth: string | Date | null;
  gender: string | null;
  desired_class: string;
  campus: string;
  guardian_name: string;
  guardian_relation: string;
  guardian_mobile: string;
  guardian_email: string | null;
  address: string | null;
  source: string;
  reviewer: string | null;
  application_id: number | null;
};

/** One audit row per status change / note — PRD requires actor + old/new + note. */
async function logEvent(
  conn: Conn,
  requestId: number,
  actor: string,
  event: string,
  fromStatus: string | null,
  toStatus: string | null,
  note: string | null,
) {
  await conn.query(
    `INSERT INTO admission_request_events (request_id, actor, event, from_status, to_status, note)
     VALUES (:requestId, :actor, :event, :fromStatus, :toStatus, :note)`,
    { requestId, actor, event, fromStatus, toStatus, note },
  );
}

/**
 * Approve step: create the prefilled Draft application the Admit Student
 * wizard opens (PRD: "Approval prefills the Admit Student wizard"). Idempotent
 * — a retry after a failed navigation returns the same application instead of
 * creating a second draft (developer acceptance check).
 */
async function createDraftApplication(conn: Conn, row: RequestRow, actor: string) {
  if (row.application_id) {
    const existing = (await conn.query(
      "SELECT id, application_no FROM admissions WHERE id = :id LIMIT 1",
      { id: row.application_id },
    ))[0] as { id: number; application_no: string }[];
    if (existing.length) return { id: existing[0].id, applicationNo: existing[0].application_no };
  }

  const applicationNo = await nextApplicationNo(conn);
  const parts = row.student_name.trim().split(/\s+/);
  const firstName = parts.shift() ?? "";
  const lastName = parts.join(" ") || null;
  const relation = row.guardian_relation === "Father" || row.guardian_relation === "Mother" ? row.guardian_relation : "Guardian";
  const primaryContact = relation === "Father" || relation === "Mother" ? relation : "Guardian";
  const today = new Date().toISOString().slice(0, 10);
  // The PATCH handler loads the request with SELECT * (snake_case), and a DATE
  // column arrives as a Date object — dateOnly reads the local calendar day
  // the same way the rest of the admission stack does.
  const dateOfBirth = dateOnly(row.date_of_birth);

  const result = (await conn.query(
    `INSERT INTO admissions
       (application_no, status, first_name, last_name, full_name, gender, date_of_birth,
        guardian_name, guardian_relationship, guardian_mobile, guardian_email,
        father_name, father_mobile, mother_name, mother_mobile, primary_contact,
        emergency_name, emergency_phone, residential_address,
        campus, class_name, admission_date, admission_source, created_by)
     VALUES (:applicationNo, 'Draft', :firstName, :lastName, :fullName, :gender, :dateOfBirth,
             :guardianName, :guardianRelation, :guardianMobile, :guardianEmail,
             :fatherName, :fatherMobile, :motherName, :motherMobile, :primaryContact,
             :guardianName, :guardianMobile, :address,
             :campus, :className, :admissionDate, :source, :createdBy)`,
    {
      applicationNo,
      firstName,
      lastName,
      fullName: row.student_name,
      gender: row.gender ?? "",
      dateOfBirth,
      guardianName: row.guardian_name,
      guardianRelation: relation,
      guardianMobile: row.guardian_mobile,
      guardianEmail: row.guardian_email,
      fatherName: relation === "Father" ? row.guardian_name : null,
      fatherMobile: relation === "Father" ? row.guardian_mobile : null,
      motherName: relation === "Mother" ? row.guardian_name : null,
      motherMobile: relation === "Mother" ? row.guardian_mobile : null,
      primaryContact,
      address: row.address,
      campus: row.campus,
      className: row.desired_class,
      admissionDate: today,
      source: row.source,
      createdBy: actor,
    },
  ))[0] as { insertId: number };

  return { id: result.insertId, applicationNo };
}

async function loadRequest(conn: Conn, id: number) {
  const rows = (await conn.query(
    `SELECT ${REQUEST_SELECT_COLUMNS}
     FROM admission_requests WHERE id = :id LIMIT 1`,
    { id },
  ))[0] as Record<string, unknown>[];
  return rows[0] ?? null;
}

async function loadEvents(conn: Conn, id: number) {
  const rows = (await conn.query(
    `SELECT id, actor, event, from_status AS fromStatus, to_status AS toStatus, note,
            DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
     FROM admission_request_events
     WHERE request_id = :id
     ORDER BY id ASC`,
    { id },
  ))[0] as Record<string, unknown>[];
  return rows;
}

/** Attached documents — file_data (base64) is intentionally never selected. */
async function loadDocuments(conn: Conn, id: number) {
  const rows = (await conn.query(
    `SELECT id, doc_type AS docType, file_name AS fileName, file_type AS fileType,
            file_size AS fileSize, verification, reviewed_by AS reviewedBy,
            review_note AS reviewNote,
            DATE_FORMAT(uploaded_at, '%Y-%m-%d %H:%i') AS uploadedAt
     FROM admission_request_documents
     WHERE request_id = :id
     ORDER BY id ASC`,
    { id },
  ))[0] as Record<string, unknown>[];
  return rows.map((row) => ({
    id: Number(row.id),
    docType: String(row.docType ?? ""),
    fileName: String(row.fileName ?? ""),
    fileType: String(row.fileType ?? ""),
    fileSize: Number(row.fileSize ?? 0),
    verification: String(row.verification ?? "Pending"),
    reviewedBy: row.reviewedBy ? String(row.reviewedBy) : null,
    reviewNote: row.reviewNote ? String(row.reviewNote) : null,
    uploadedAt: String(row.uploadedAt ?? ""),
  }));
}

/** GET /api/admission-requests/[id] — one request plus its audit timeline. */
export async function GET(_request: Request, context: Ctx) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const requestId = Number(id);
  if (!Number.isInteger(requestId) || requestId < 1) {
    return NextResponse.json({ error: "Invalid admission request id." }, { status: 400 });
  }

  const conn = await db.getConnection();
  try {
    const request = await loadRequest(conn, requestId);
    if (!request) return NextResponse.json({ error: "Admission request not found." }, { status: 404 });
    return NextResponse.json({
      request: presentRequest(request),
      events: await loadEvents(conn, requestId),
      documents: await loadDocuments(conn, requestId),
    });
  } catch (error) {
    console.error("Admission request load failed:", error);
    return NextResponse.json({ error: "Admission request could not be loaded." }, { status: 500 });
  } finally {
    conn.release();
  }
}

/** Expected client-side failures so they surface with their real status code. */
class RequestActionError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "RequestActionError";
  }
}

/**
 * Completes the linked application into a student record and reports the real
 * reason when it cannot (a missing field, a full section, a duplicate B-Form)
 * instead of a generic failure. A verified document replaces the exception —
 * the officer checked the file, so no waiver note is needed.
 */
async function createStudentFromApplication(
  conn: Conn,
  applicationId: number,
  requestId: number,
  actor: string,
  exceptionReason: string,
) {
  try {
    const verified = (await conn.query(
      `SELECT COUNT(*) AS n FROM admission_request_documents
        WHERE request_id = :requestId AND verification = 'Verified'
          AND doc_type IN (:types)`,
      { requestId, types: REQUIRED_DOC_TYPES },
    ))[0] as { n: number }[];
    return await completeInquiryApplication(conn, applicationId, actor, {
      exceptionReason,
      skipDocGate: Number(verified[0]?.n ?? 0) > 0,
    });
  } catch (error) {
    throw new RequestActionError(error instanceof Error ? error.message : "The student could not be created.", 400);
  }
}

/**
 * PATCH /api/admission-requests/[id]
 * Without `action`: edit request details / reviewer / notes (non-terminal only).
 * With `action`: PRD workflow — start-review | request-changes |
 * schedule-assessment | approve (creates the prefilled Draft application) |
 * reject. Approved / Rejected are terminal and no longer editable.
 */
export async function PATCH(request: Request, context: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const requestId = Number(id);
  if (!Number.isInteger(requestId) || requestId < 1) {
    return NextResponse.json({ error: "Invalid admission request id." }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid admission request payload." }, { status: 400 });
  }

  const conn = await db.getConnection();
  let applicationId: number | null = null;
  let applicationNo = "";
  let student: { admissionNo: string; invoiceAmount: number } | null = null;
  try {
    await conn.beginTransaction();

    const rows = (await conn.query(
      "SELECT * FROM admission_requests WHERE id = :id FOR UPDATE",
      { id: requestId },
    ))[0] as Record<string, unknown>[];
    if (!rows.length) throw new RequestActionError("Admission request not found.", 404);
    const row = rows[0] as unknown as RequestRow;
    const currentStatus = String(row.status);

    /** Standard success payload: fresh request + full timeline + documents. */
    const respond = async (extra: { applicationId?: number | null; applicationNo?: string } = {}) => {
      const fresh = await loadRequest(conn, requestId);
      return NextResponse.json({
        request: fresh ? presentRequest(fresh) : null,
        events: await loadEvents(conn, requestId),
        documents: await loadDocuments(conn, requestId),
        applicationId: extra.applicationId ?? null,
        applicationNo: extra.applicationNo ?? "",
        student,
      });
    };

    const sets: string[] = [];
    const params: Record<string, string | number | null> = { id: requestId };
    const action = text(body.action, 40);
    let toStatus: string | null = null;
    let event = "updated";
    let note: string | null = null;

    if (action) {
      // Idempotent approve retry: the draft application already exists, so a
      // repeated call (e.g. after a dropped response) must never create a
      // second application — it just returns the same one.
      if (action === "approve" && currentStatus === "Approved" && row.application_id) {
        // Already approved: the draft is reused, but an admin may still ask for
        // the student to be created now.
        if (body.activate === true) {
          const result = await createStudentFromApplication(conn, Number(row.application_id), requestId, user.name, text(body.exceptionReason, 255));
          student = { admissionNo: String(result.admissionNo ?? ""), invoiceAmount: Number(result.invoiceAmount ?? 0) };
          await logEvent(conn, requestId, user.name, "student-created", currentStatus, currentStatus, `Student ${result.admissionNo} created from this request.`);
          await conn.commit();
          return respond({ applicationId: Number(row.application_id), applicationNo: String((row as unknown as { application_no?: string | null }).application_no ?? "") });
        }
        await conn.commit();
        return respond({
          applicationId: Number(row.application_id),
          applicationNo: String((row as unknown as { application_no?: string | null }).application_no ?? ""),
        });
      }

      if (isTerminal(currentStatus) && action !== "create-student") {
        throw new RequestActionError(`This request is ${currentStatus} and can no longer be changed.`, 409);
      }

      // --- Documents (PRD: officer verifies details/documents) ---
      if (action === "upload-document") {
        const docType = text(body.docType, 80) || "Other Attachment";
        const fileName = text(body.fileName, 255);
        const fileType = text(body.fileType, 100);
        const fileData = text(body.fileData, 8_000_000);
        const fileSize = Math.max(0, Number(body.fileSize ?? 0) || 0);
        if (!fileName || !fileData) throw new RequestActionError("Choose a file to upload.", 400);
        if (!/^(image\/|application\/pdf)/.test(fileType)) {
          throw new RequestActionError("Only images or PDF files are allowed.", 400);
        }
        if (fileSize > 5 * 1024 * 1024 || fileData.length > 7_000_000) {
          throw new RequestActionError("File must be 5 MB or smaller.", 400);
        }
        await conn.query(
          `INSERT INTO admission_request_documents (request_id, doc_type, file_name, file_type, file_size, file_data)
           VALUES (:requestId, :docType, :fileName, :fileType, :fileSize, :fileData)`,
          { requestId, docType, fileName, fileType, fileSize, fileData },
        );
        await logEvent(conn, requestId, user.name, "document-uploaded", currentStatus, currentStatus, `${docType}: ${fileName}`);
        await conn.commit();
        return respond();
      }

      if (action === "verify-document") {
        const docId = Number(body.docId ?? 0);
        const verification = text(body.verification, 20);
        if (!docId || (verification !== "Verified" && verification !== "Rejected")) {
          throw new RequestActionError("Choose a document to verify or reject.", 400);
        }
        const note = text(body.note, 255);
        if (verification === "Rejected" && !note) {
          throw new RequestActionError("A note explaining the rejection is required.", 400);
        }
        const docRows = (await conn.query(
          "SELECT id FROM admission_request_documents WHERE id = :docId AND request_id = :requestId LIMIT 1",
          { docId, requestId },
        ))[0] as unknown[];
        if (!docRows.length) throw new RequestActionError("Document not found.", 404);
        await conn.query(
          `UPDATE admission_request_documents
           SET verification = :verification, reviewed_by = :actor, reviewed_at = NOW(), review_note = :note
           WHERE id = :docId AND request_id = :requestId`,
          { verification, actor: user.name, note: note || null, docId, requestId },
        );
        await logEvent(
          conn, requestId, user.name,
          verification === "Verified" ? "document-verified" : "document-rejected",
          currentStatus, currentStatus,
          note ? `${verification}: ${note}` : verification,
        );
        await conn.commit();
        return respond();
      }

      if (action === "delete-document") {
        // Deleting an uploaded file is a records decision — it stays with the
        // roles that own admissions, never with a teacher account.
        if (user.role !== "admin") {
          throw new RequestActionError("Only an administrator can delete a document.", 403);
        }
        const docId = Number(body.docId ?? 0);
        if (!docId) throw new RequestActionError("Choose a document to delete.", 400);
        const docRows = (await conn.query(
          "SELECT doc_type, file_name FROM admission_request_documents WHERE id = :docId AND request_id = :requestId LIMIT 1",
          { docId, requestId },
        ))[0] as { doc_type: string; file_name: string }[];
        if (!docRows.length) throw new RequestActionError("Document not found.", 404);
        await conn.query(
          "DELETE FROM admission_request_documents WHERE id = :docId AND request_id = :requestId",
          { docId, requestId },
        );
        await logEvent(
          conn, requestId, user.name, "document-deleted", currentStatus, currentStatus,
          `${docRows[0].doc_type}: ${docRows[0].file_name} removed`,
        );
        await conn.commit();
        return respond();
      }

      if (action === "start-review") {
        toStatus = "Under Review";
        event = "review-started";
        sets.push("reviewer = :reviewer");
        params.reviewer = text(body.reviewer, 100) || String(row.reviewer ?? "") || user.name;
        note = "Officer started reviewing the request.";
      } else if (action === "request-changes") {
        const parentNote = text(body.parentNote, 2000);
        if (!parentNote) throw new RequestActionError("A parent-visible note explaining the changes is required.", 400);
        toStatus = "Changes Requested";
        event = "changes-requested";
        sets.push("parent_note = :parentNote");
        params.parentNote = parentNote;
        note = parentNote;
      } else if (action === "schedule-assessment") {
        const when = isoDateTime(body.assessmentDate);
        if (!when) throw new RequestActionError("Assessment / interview date and time are required.", 400);
        toStatus = "Assessment Scheduled";
        event = "assessment-scheduled";
        sets.push("assessment_date = :assessmentDate", "reviewer = :reviewer");
        params.assessmentDate = when;
        params.reviewer = text(body.reviewer, 100) || String(row.reviewer ?? "") || user.name;
        note = `Assessment scheduled for ${when.replace(" ", " ")}.`;
      } else if (action === "approve") {
        const draft = await createDraftApplication(conn, row, user.name);
        applicationId = draft.id;
        applicationNo = draft.applicationNo;
        toStatus = "Approved";
        event = "approved";
        sets.push("application_id = :applicationId", "application_no = :applicationNo", "reviewer = :reviewer");
        params.applicationId = draft.id;
        params.applicationNo = draft.applicationNo;
        params.reviewer = String(row.reviewer ?? "") || user.name;
        note = `Approved — draft application ${draft.applicationNo} opened in the Admit Student wizard.`;
        // "Approve & create the student": the application is completed and
        // activated right away, so the student lands in Student Information.
        if (body.activate === true) {
          const result = await createStudentFromApplication(conn, draft.id, requestId, user.name, text(body.exceptionReason, 255));
          student = { admissionNo: String(result.admissionNo ?? ""), invoiceAmount: Number(result.invoiceAmount ?? 0) };
          event = "student-created";
          note = `Approved — student ${result.admissionNo} created and active.`;
        }
      } else if (action === "create-student") {
        // An approved request whose application is still open: complete it now
        // so the student record exists without opening the wizard again.
        if (currentStatus !== "Approved" || !row.application_id) {
          throw new RequestActionError("Approve this request first — the student is created from the approved application.", 409);
        }
        const result = await createStudentFromApplication(conn, Number(row.application_id), requestId, user.name, text(body.exceptionReason, 255));
        applicationId = Number(row.application_id);
        applicationNo = String((row as unknown as { application_no?: string | null }).application_no ?? "");
        student = { admissionNo: String(result.admissionNo ?? ""), invoiceAmount: Number(result.invoiceAmount ?? 0) };
        toStatus = "Approved";
        event = "student-created";
        note = `Student ${result.admissionNo} created from this request.`;
        sets.push("reviewer = :reviewer");
        params.reviewer = String(row.reviewer ?? "") || user.name;
      } else if (action === "reject") {
        const reason = text(body.decisionReason, 2000);
        if (!reason) throw new RequestActionError("An internal rejection reason is required.", 400);
        toStatus = "Rejected";
        event = "rejected";
        sets.push("decision_reason = :decisionReason");
        params.decisionReason = reason;
        const parentNote = text(body.parentNote, 2000);
        if (parentNote) {
          sets.push("parent_note = :parentNote");
          params.parentNote = parentNote;
        }
        note = reason;
      } else {
        throw new RequestActionError("Unknown action.", 400);
      }

      sets.push("status = :status");
      params.status = toStatus;
    }
    if (!action) {
      // Plain edit of request details / reviewer / notes (blocked when terminal).
      if (isTerminal(currentStatus)) {
        throw new RequestActionError(`This request is ${currentStatus} and can no longer be changed.`, 409);
      }

      const put = (column: string, param: string, value: string | number | null) => {
        sets.push(`${column} = :${param}`);
        params[param] = value;
      };
      const required = (column: string, param: string, value: string, label: string) => {
        if (!value) throw new RequestActionError(`${label} is required.`, 400);
        put(column, param, value);
      };

      if ("studentName" in body) required("student_name", "studentName", text(body.studentName, 160), "Student name");
      if ("dateOfBirth" in body) put("date_of_birth", "dateOfBirth", isoDate(body.dateOfBirth));
      if ("gender" in body) put("gender", "gender", text(body.gender, 20));
      if ("desiredClass" in body) required("desired_class", "desiredClass", text(body.desiredClass, 60), "Desired class");
      if ("campus" in body) put("campus", "campus", text(body.campus, 100) || "Main Campus");
      if ("previousSchool" in body) put("previous_school", "previousSchool", text(body.previousSchool, 180));
      if ("guardianName" in body) required("guardian_name", "guardianName", text(body.guardianName, 160), "Guardian name");
      if ("guardianRelation" in body) put("guardian_relation", "guardianRelation", text(body.guardianRelation, 40) || "Guardian");
      if ("guardianMobile" in body) required("guardian_mobile", "guardianMobile", text(body.guardianMobile, 30), "Guardian mobile");
      if ("guardianEmail" in body) put("guardian_email", "guardianEmail", text(body.guardianEmail, 150));
      if ("address" in body) put("address", "address", text(body.address, 255));
      if ("source" in body) {
        const value = text(body.source, 40);
        if (!REQUEST_SOURCES.includes(value)) throw new RequestActionError("Invalid request source.", 400);
        put("source", "source", value);
      }
      if ("reviewer" in body) put("reviewer", "reviewer", text(body.reviewer, 100));
      if ("assessmentDate" in body) put("assessment_date", "assessmentDate", isoDateTime(body.assessmentDate));
      if ("internalNote" in body) put("internal_note", "internalNote", text(body.internalNote, 4000));
      if ("parentNote" in body) put("parent_note", "parentNote", text(body.parentNote, 4000));

      if (sets.length) {
        event = "updated";
        note = "Request details updated.";
      }
    }

    if (!sets.length) throw new RequestActionError("Nothing to update.", 400);

    await conn.query(
      `UPDATE admission_requests SET ${sets.join(", ")}, updated_at = NOW() WHERE id = :id`,
      params,
    );
    await logEvent(conn, requestId, user.name, event, currentStatus, toStatus ?? currentStatus, note);

    await conn.commit();
    return respond({ applicationId, applicationNo });
  } catch (error) {
    await conn.rollback();
    if (error instanceof RequestActionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Admission request update failed:", error);
    return NextResponse.json({ error: "Admission request could not be updated." }, { status: 500 });
  } finally {
    conn.release();
  }
}
