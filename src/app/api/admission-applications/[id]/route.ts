import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  APPLICATION_COLUMNS,
  EDITABLE_STATUSES,
  REQUIRED_DOC_TYPES,
  documentGate,
  findDuplicateCandidates,
  findExactDuplicate,
  getSettings,
  loadApplication,
  mirrorApplicationToRequestQueue,
  nextAdmissionNo,
  presentApplication,
  presentDocument,
  sanitizeApplication,
  saveAdmissionDocuments,
  toSnakeParams,
  validateApplication,
  activateApplication,
} from "@/lib/admissions";

class AdmissionActionError extends Error {
  constructor(message: string, readonly statusCode: number, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "AdmissionActionError";
  }
}

type Ctx = RouteContext<"/api/admission-applications/[id]">;
const PROFILE_COLUMNS = [
  "first_name", "last_name", "full_name", "gender", "date_of_birth", "b_form_no",
  "nationality", "birthplace", "religion", "blood_group", "photo", "medical_conditions", "assistance_notes",
  "father_name", "father_cnic", "father_occupation", "father_mobile",
  "mother_name", "mother_cnic", "mother_occupation", "mother_mobile",
  "guardian_name", "guardian_relationship", "guardian_mobile", "guardian_email",
  "residential_address", "city", "emergency_name", "emergency_phone", "primary_contact",
  "sms_alerts", "whatsapp_alerts", "email_alerts", "pickup_authorization", "custody_restrictions",
] as const;

export async function GET(_request: Request, context: Ctx) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const applicationId = Number(id);
  if (!Number.isInteger(applicationId) || applicationId < 1) {
    return NextResponse.json({ error: "Invalid application id." }, { status: 400 });
  }

  const loaded = await loadApplication(applicationId);
  if (!loaded) return NextResponse.json({ error: "Application not found." }, { status: 404 });

  const storedInvoiceId = loaded.application.invoice_id ? Number(loaded.application.invoice_id) : null;
  const invoice = storedInvoiceId
    ? (
        await db
          .query(
            `SELECT i.id, i.invoice_no, i.total, i.paid_amount, i.status, i.due_date, i.issue_date,
                    (SELECT JSON_ARRAYAGG(JSON_OBJECT('feeType', x.fee_type, 'description', x.description, 'amount', x.amount, 'refundable', x.refundable))
                     FROM fee_invoice_items x WHERE x.invoice_id = i.id) AS items
             FROM fee_invoices i WHERE i.id = :id LIMIT 1`,
            { id: storedInvoiceId },
          )
          .then(([rows]) => rows as Record<string, unknown>[])
      )[0] ?? null
    : null;

  return NextResponse.json({
    application: presentApplication(loaded.application),
    documents: loaded.documents.map(presentDocument),
    invoice: invoice
      ? {
          invoiceNo: invoice.invoice_no,
          total: Number(invoice.total),
          paidAmount: Number(invoice.paid_amount),
          status: invoice.status,
          dueDate: invoice.due_date ? String(invoice.due_date).slice(0, 10) : null,
          items: typeof invoice.items === "string" ? JSON.parse(invoice.items as string) : invoice.items,
        }
      : null,
  });
}

export async function PATCH(request: Request, context: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const applicationId = Number(id);
  if (!Number.isInteger(applicationId) || applicationId < 1) {
    return NextResponse.json({ error: "Invalid application id." }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = String(body?.action ?? "");
  const reason = String(body?.reason ?? "").trim().slice(0, 255);

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const rows = (await connection.query(
      // DATE columns formatted in SQL — mysql2 Date objects shift the calendar
      // day when the server is not on UTC.
      `SELECT *,
              DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS date_of_birth,
              DATE_FORMAT(admission_date, '%Y-%m-%d') AS admission_date
         FROM admissions WHERE id = :id FOR UPDATE`,
      { id: applicationId },
    ))[0] as Record<string, unknown>[];
    const app = rows[0];
    if (!app) throw new AdmissionActionError("Application not found.", 404);
    let status = String(app.status);
    const isAdmin = user.role === "admin";
    const invoiceIdNum = app.invoice_id ? Number(app.invoice_id) : null;

    const updateStatus = (next: string) => connection.query("UPDATE admissions SET status = :status WHERE id = :id", { status: next, id: applicationId });

    switch (action) {
      case "profile-save": {
        if (!isAdmin) throw new AdmissionActionError("Only an Admin / Principal can edit an active profile.", 403);
        if (status !== "Active" || !app.admission_no) throw new AdmissionActionError("Only active student profiles can be edited here.", 409);
        if (!reason) throw new AdmissionActionError("Enter a reason for the profile change.", 400);
        const sanitized = sanitizeApplication(body as Record<string, unknown>);
        if (!sanitized.fullName || !sanitized.dateOfBirth) throw new AdmissionActionError("Student name and date of birth are required.", 400);
        if (!sanitized.photo && typeof app.photo === "string") sanitized.photo = app.photo;
        const params = toSnakeParams(sanitized);
        const changed = PROFILE_COLUMNS.filter((column) => String(app[column] ?? "") !== String(params[column] ?? ""));
        if (changed.length) {
          await connection.query(
            `UPDATE admissions SET ${PROFILE_COLUMNS.map((column) => `${column} = :${column}`).join(", ")} WHERE id = :id`,
            { ...params, id: applicationId },
          );
          const guardianName = sanitized.primaryContact === "Mother" ? sanitized.motherName : sanitized.primaryContact === "Guardian" ? sanitized.guardianName : sanitized.fatherName;
          const guardianMobile = sanitized.primaryContact === "Mother" ? sanitized.motherMobile : sanitized.primaryContact === "Guardian" ? sanitized.guardianMobile : sanitized.fatherMobile;
          const [updated] = await connection.query(
            `UPDATE students SET full_name=:fullName,gender=:gender,date_of_birth=:dateOfBirth,
              birth_certificate_no=:bFormNo,nationality=:nationality,religion=:religion,blood_group=:bloodGroup,
              profile_photo=:photo,medical_conditions=:medicalConditions,assistance_notes=:assistanceNotes,
              father_name=:fatherName,guardian_name=:guardianName,guardian_mobile=:guardianMobile,
              address=:residentialAddress,city=:city WHERE admission_no=:admissionNo`,
            { ...sanitized, guardianName, guardianMobile, admissionNo: String(app.admission_no) },
          );
          if (!(updated as { affectedRows: number }).affectedRows) throw new AdmissionActionError("Linked student record was not found.", 404);
          for (const column of changed) {
            const photoChanged = column === "photo";
            const category = PROFILE_COLUMNS.indexOf(column) >= 13 ? "Family" : "Personal";
            await connection.query(
              `INSERT INTO student_activity_log (admission_no,category,event,old_value,new_value,reason,actor)
               VALUES (:admissionNo,:category,:event,:oldValue,:newValue,:reason,:actor)`,
              { admissionNo: String(app.admission_no), category, event: `${column.replaceAll("_", " ")} updated`,
                oldValue: photoChanged ? "Previous photo" : String(app[column] ?? "").slice(0, 1000),
                newValue: photoChanged ? "New photo" : String(params[column] ?? "").slice(0, 1000), reason, actor: user.name },
            );
          }
        }
        await connection.commit();
        return NextResponse.json({ ok: true, status: "Active", changed: changed.length });
      }
      // Wizard draft editing: the Admit Student wizard saves flat payloads
      // here (both "Save Draft" and "Submit for Approval"). Submit runs the
      // same validation/duplicate/document gates as POST, then mirrors the
      // application into the Admission Requests queue for officer triage.
      case "save":
      case "submit": {
        if (!EDITABLE_STATUSES.includes(status)) {
          throw new AdmissionActionError(`This application is ${status} and can no longer be edited.`, 409);
        }
        const raw = { ...(body as Record<string, unknown>), id: applicationId };
        const sanitized = sanitizeApplication(raw);
        // A save that carries no photo must never wipe the one already on file.
        if (!sanitized.photo && typeof app.photo === "string" && app.photo) sanitized.photo = app.photo;
        const setClause = APPLICATION_COLUMNS.map((column) => `${column} = :${column}`).join(", ");
        await connection.query(`UPDATE admissions SET ${setClause} WHERE id = :id`, { ...toSnakeParams(sanitized), id: applicationId });
        const docs = Array.isArray(body?.documents) ? (body.documents as Record<string, unknown>[]).slice(0, 12) : [];
        await saveAdmissionDocuments(connection, applicationId, docs);

        let requestId: number | null = null;
        let requestNo = "";
        if (action === "submit") {
          const settings = await getSettings();
          const errors = validateApplication(sanitized, settings);
          if (errors.length) throw new AdmissionActionError(errors[0].message, 400, { validationErrors: errors });

          const exactDuplicate = await findExactDuplicate(connection, sanitized, applicationId);
          if (exactDuplicate) {
            throw new AdmissionActionError(
              `Duplicate blocked: B-Form / admission number already exists on ${exactDuplicate.applicationNo} (${exactDuplicate.fullName}).`,
              409,
              { duplicates: [exactDuplicate], requiresAck: false },
            );
          }

          const similar = await findDuplicateCandidates(sanitized, applicationId);
          if (similar.length && body?.duplicateAck !== true) {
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

          const gateDocs = (await connection.query(
            "SELECT doc_type, verification, exception_reason FROM admission_documents WHERE admission_id = :id",
            { id: applicationId },
          ))[0] as { doc_type: string; verification: string; exception_reason: string | null }[];
          const gate = documentGate(gateDocs, settings);
          const next = gate.complete ? "Submitted" : "Pending Documents";
          await connection.query(
            `UPDATE admissions SET status = :status, documents_complete = :complete,
               submitted_at = NOW(), submitted_by = :actor,
               duplicate_of = :duplicateOf, duplicate_ack_by = :ackBy
             WHERE id = :id`,
            {
              status: next,
              complete: gate.complete ? 1 : 0,
              actor: user.name,
              duplicateOf: similar.length && body?.duplicateAck === true ? similar[0].applicationNo : null,
              ackBy: similar.length && body?.duplicateAck === true ? user.name : null,
              id: applicationId,
            },
          );

          const mirrored = await mirrorApplicationToRequestQueue(connection, applicationId, user.name);
          requestId = mirrored.requestId;
          requestNo = mirrored.requestNo;
        }

        await connection.commit();
        const refreshed = await loadApplication(applicationId);
        return NextResponse.json({
          ok: true,
          status: refreshed?.application.status ?? null,
          application: refreshed ? presentApplication(refreshed.application) : null,
          documents: refreshed ? refreshed.documents.map(presentDocument) : [],
          requestId,
          requestNo,
        });
      }

      case "review": {
        if (status !== "Submitted") throw new AdmissionActionError("Only submitted applications can move to review.", 409);
        await connection.query(
          "UPDATE admissions SET status = 'Under Review', reviewed_by = :actor, reviewed_at = NOW() WHERE id = :id",
          { actor: user.name, id: applicationId },
        );
        break;
      }

      case "pending-documents": {
        if (!["Submitted", "Under Review"].includes(status)) throw new AdmissionActionError("Documents can only be marked pending before approval.", 409);
        await updateStatus("Pending Documents");
        break;
      }

      case "verify-document": {
        if (!["Submitted", "Under Review", "Pending Documents"].includes(status)) {
          throw new AdmissionActionError("Documents can only be verified while the application is in review.", 409);
        }
        const docId = Number(body?.docId ?? 0);
        const verification = ["Pending", "Verified", "Rejected"].includes(String(body?.verification)) ? String(body?.verification) : "";
        if (!docId || !verification) throw new AdmissionActionError("Document id and a verification status are required.", 400);
        await connection.query(
          `UPDATE admission_documents SET verification = :verification, reviewed_by = :actor, reviewed_at = NOW(), review_note = :note
           WHERE id = :docId AND admission_id = :id`,
          { verification, actor: user.name, note: String(body?.note ?? "").slice(0, 255) || null, docId, id: applicationId },
        );
        // Once every required document is verified the application moves back
        // under review automatically.
        const settings = await getSettings();
        const docs = (await connection.query(
          "SELECT doc_type, verification, exception_reason FROM admission_documents WHERE admission_id = :id",
          { id: applicationId },
        ))[0] as { doc_type: string; verification: string; exception_reason: string | null }[];
        const gate = documentGate(docs, settings);
        if (status === "Pending Documents" && gate.complete) await updateStatus("Under Review");
        break;
      }

      case "document-exception": {
        if (!["Draft", "Submitted", "Under Review", "Pending Documents"].includes(status)) {
          throw new AdmissionActionError("Exceptions are recorded while the application is in review.", 409);
        }
        const docId = Number(body?.docId ?? 0);
        // A required document that was never uploaded has no row yet, so the
        // wizard may address it by type instead — this is exactly the case the
        // exception exists for. The row is upserted with the waiver on it.
        const docType = String(body?.docType ?? "").trim().slice(0, 80);
        const exceptionReason = String(body?.exceptionReason ?? "").trim().slice(0, 255);
        if ((!docId && !docType) || !exceptionReason) {
          throw new AdmissionActionError("A document and an exception reason are required.", 400);
        }
        const expiry = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.expiry ?? "")) ? String(body?.expiry) : null;
        if (docId) {
          await connection.query(
            `UPDATE admission_documents SET exception_reason = :reason, exception_expiry = :expiry, exception_by = :actor
             WHERE id = :docId AND admission_id = :id`,
            { reason: exceptionReason, expiry, actor: user.name, docId, id: applicationId },
          );
        } else {
          await connection.query(
            `INSERT INTO admission_documents (admission_id, doc_type, is_required, exception_reason, exception_expiry, exception_by)
             VALUES (:id, :docType, :isRequired, :reason, :expiry, :actor)
             ON DUPLICATE KEY UPDATE
               exception_reason = VALUES(exception_reason),
               exception_expiry = VALUES(exception_expiry),
               exception_by = VALUES(exception_by)`,
            {
              id: applicationId,
              docType,
              isRequired: REQUIRED_DOC_TYPES.includes(docType) ? 1 : 0,
              reason: exceptionReason,
              expiry,
              actor: user.name,
            },
          );
        }
        // Same transition as verify-document: a satisfied gate returns the
        // application to review instead of leaving it stuck in Pending Documents.
        const exceptionSettings = await getSettings();
        const exceptionDocs = (await connection.query(
          "SELECT doc_type, verification, exception_reason FROM admission_documents WHERE admission_id = :id",
          { id: applicationId },
        ))[0] as { doc_type: string; verification: string; exception_reason: string | null }[];
        if (status === "Pending Documents" && documentGate(exceptionDocs, exceptionSettings).complete) {
          await updateStatus("Under Review");
        }
        break;
      }

      case "request-changes": {
        if (!isAdmin) throw new AdmissionActionError("Only an admin can request changes.", 403);
        if (!["Submitted", "Under Review", "Pending Documents"].includes(status)) {
          throw new AdmissionActionError("This application can no longer be returned for changes.", 409);
        }
        if (!reason) throw new AdmissionActionError("Tell the admission officer what to correct.", 400);
        await connection.query(
          "UPDATE admissions SET status = 'Changes Requested', decision_by = :actor, decision_at = NOW(), decision_reason = :reason WHERE id = :id",
          { actor: user.name, reason, id: applicationId },
        );
        break;
      }

      case "reject": {
        if (!isAdmin) throw new AdmissionActionError("Only an admin can reject an application.", 403);
        if (!["Submitted", "Under Review", "Pending Documents", "Changes Requested"].includes(status)) {
          throw new AdmissionActionError("This application can no longer be rejected.", 409);
        }
        if (!reason) throw new AdmissionActionError("A rejection reason is required.", 400);
        await connection.query(
          "UPDATE admissions SET status = 'Rejected', decision_by = :actor, decision_at = NOW(), decision_reason = :reason WHERE id = :id",
          { actor: user.name, reason, id: applicationId },
        );
        break;
      }

      case "withdraw": {
        if (!["Draft", "Submitted", "Under Review", "Pending Documents", "Changes Requested"].includes(status)) {
          throw new AdmissionActionError("Active or already-closed applications cannot be withdrawn.", 409);
        }
        await connection.query(
          "UPDATE admissions SET status = 'Withdrawn', decision_by = :actor, decision_at = NOW(), decision_reason = :reason WHERE id = :id",
          { actor: user.name, reason: reason || "Withdrawn by staff.", id: applicationId },
        );
        break;
      }

      case "approve": {
        if (status === "Draft") {
          // Allow an admin to approve a draft in one click: persist whatever the
          // wizard currently holds, submit it, then continue with approval.
          const raw = { ...(body as Record<string, unknown>), id: applicationId };
          const sanitized = sanitizeApplication(raw);
          // Same rule as save/submit: an empty photo keeps the stored one.
          if (!sanitized.photo && typeof app.photo === "string" && app.photo) sanitized.photo = app.photo;
          if (!sanitized.dueDate) {
            sanitized.dueDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
          }
          const setClause = APPLICATION_COLUMNS.map((column) => `${column} = :${column}`).join(", ");
          await connection.query(`UPDATE admissions SET ${setClause} WHERE id = :id`, { ...toSnakeParams(sanitized), id: applicationId });
          const docs = Array.isArray(body?.documents) ? (body.documents as Record<string, unknown>[]).slice(0, 12) : [];
          await saveAdmissionDocuments(connection, applicationId, docs);
          const settings = await getSettings();
          const errors = validateApplication(sanitized, settings);
          if (errors.length) throw new AdmissionActionError(errors[0].message, 400, { validationErrors: errors });
          const exactDuplicate = await findExactDuplicate(connection, sanitized, applicationId);
          if (exactDuplicate) {
            throw new AdmissionActionError(
              `Duplicate blocked: B-Form / admission number already exists on ${exactDuplicate.applicationNo} (${exactDuplicate.fullName}).`,
              409,
              { duplicates: [exactDuplicate], requiresAck: false },
            );
          }
          const gateDocs = (await connection.query(
            "SELECT doc_type, verification, exception_reason FROM admission_documents WHERE admission_id = :id",
            { id: applicationId },
          ))[0] as { doc_type: string; verification: string; exception_reason: string | null }[];
          const gate = documentGate(gateDocs, settings);
          const next = gate.complete ? "Submitted" : "Pending Documents";
          await connection.query(
            `UPDATE admissions SET status = :status, documents_complete = :complete, submitted_at = NOW(), submitted_by = :actor WHERE id = :id`,
            { status: next, complete: gate.complete ? 1 : 0, actor: user.name, id: applicationId },
          );
          status = next;
        }
        // Reload the application row so the approval step sees the persisted
        // submit (due date, fee plan, documents) instead of the stale draft.
        const reloaded = (await connection.query(
          `SELECT * FROM admissions WHERE id = :id`,
          { id: applicationId },
        ))[0] as Record<string, unknown>[];
        if (reloaded.length) Object.assign(app, reloaded[0]);
        if (!isAdmin) throw new AdmissionActionError("Only an Admin / Principal can approve admissions.", 403);
        if (!["Submitted", "Under Review", "Pending Documents"].includes(status)) {
          throw new AdmissionActionError("This application is not awaiting approval.", 409);
        }
        const settings = await getSettings();
        // presentApplication re-parses the fee plan and normalizes dates for validation.
        const appForValidation = sanitizeApplication({ ...presentApplication(app), photo: typeof app.photo === "string" ? app.photo : "" });
        const errors = validateApplication(appForValidation, settings);
        if (errors.length) throw new AdmissionActionError(errors[0].message, 400, { validationErrors: errors });

        const docs = (await connection.query(
          "SELECT doc_type, verification, exception_reason FROM admission_documents WHERE admission_id = :id",
          { id: applicationId },
        ))[0] as { doc_type: string; verification: string; exception_reason: string | null }[];
        const gate = documentGate(docs, settings);
        if (!gate.complete) {
          throw new AdmissionActionError(
            `Required documents pending: ${gate.pending.join(", ")}. Verify them or record an authorized exception.`,
            409,
            { pendingDocuments: gate.pending },
          );
        }

        // Reserve the permanent student id at approval time so review screens
        // can show it, then run the activation transaction.
        const admissionNo = app.admission_no ? String(app.admission_no) : await nextAdmissionNo(connection);
        // Record the approval first: activateApplication only runs from an
        // approved state and writes the final status itself. "Approved
        // Awaiting Payment" is the enum's approval marker (there is no bare
        // 'Approved' value in the admissions.status enum).
        await connection.query(
          "UPDATE admissions SET admission_no = :admissionNo, status = 'Approved Awaiting Payment' WHERE id = :id",
          { admissionNo, id: applicationId },
        );

        const finalStatus = settings.payment_before_activation === "1" ? "Approved Awaiting Payment" : "Active";
        const result = await activateApplication(connection, applicationId, user.name, finalStatus);
        await connection.query(
          "UPDATE admissions SET approved_at = NOW(), decision_by = :actor, decision_at = NOW() WHERE id = :id",
          { actor: user.name, id: applicationId },
        );
        await connection.commit();
        return NextResponse.json({ status: finalStatus, ...result });
      }

      case "record-payment": {
        const amount = Number(body?.amount ?? 0);
        if (!(amount > 0)) throw new AdmissionActionError("A payment amount is required.", 400);
        if (!invoiceIdNum) throw new AdmissionActionError("This application has no invoice yet.", 409);
        const method = ["Cash", "Bank Transfer", "Card", "Cheque", "Online"].includes(String(body?.method)) ? String(body?.method) : "Cash";

        const invoices = (await connection.query("SELECT total, paid_amount, status FROM fee_invoices WHERE id = :id FOR UPDATE", { id: invoiceIdNum }))[0] as { total: number; paid_amount: number; status: string }[];
        const invoice = invoices[0];
        if (!invoice) throw new AdmissionActionError("Invoice not found.", 404);
        const outstanding = Number(invoice.total) - Number(invoice.paid_amount);
        if (outstanding <= 0) throw new AdmissionActionError("This invoice is already fully paid.", 409);
        if (amount > outstanding) throw new AdmissionActionError(`Amount exceeds the outstanding balance of ${outstanding.toFixed(2)}.`, 400);

        await connection.query(
          `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by) VALUES (:invoiceId, :amount, :method, :reference, :actor)`,
          { invoiceId: invoiceIdNum, amount, method, reference: String(body?.reference ?? "").slice(0, 80) || null, actor: user.name },
        );
        const paid = Number(invoice.paid_amount) + amount;
        const invoiceStatus = paid >= Number(invoice.total) - 0.001 ? "Paid" : "Partially Paid";
        await connection.query(
          "UPDATE fee_invoices SET paid_amount = :paid, status = :status WHERE id = :id",
          { paid, status: invoiceStatus, id: invoiceIdNum },
        );

        let activated = false;
        if (status === "Approved Awaiting Payment" && invoiceStatus === "Paid") {
          await activateApplication(connection, applicationId, user.name, "Active");
          activated = true;
        }
        await connection.query(
          "UPDATE admissions SET invoice_status = :invoiceStatus WHERE id = :id",
          { invoiceStatus, id: applicationId },
        );
        await connection.commit();
        return NextResponse.json({ paid, invoiceStatus, activated });
      }

      case "activate": {
        if (!isAdmin) throw new AdmissionActionError("Only an admin can activate an admission.", 403);
        if (status !== "Approved Awaiting Payment") {
          throw new AdmissionActionError("Only approved applications awaiting payment can be activated.", 409);
        }
        const settings = await getSettings();
        if (settings.payment_before_activation === "1" && invoiceIdNum) {
          const invoices = (await connection.query("SELECT total, paid_amount FROM fee_invoices WHERE id = :id", { id: invoiceIdNum }))[0] as { total: number; paid_amount: number }[];
          const invoice = invoices[0];
          if (invoice && Number(invoice.paid_amount) < Number(invoice.total)) {
            throw new AdmissionActionError(
              `Payment of ${(Number(invoice.total) - Number(invoice.paid_amount)).toFixed(2)} is still outstanding — verify payment first.`,
              409,
            );
          }
        }
        const result = await activateApplication(connection, applicationId, user.name, "Active");
        await connection.commit();
        return NextResponse.json({ status: "Active", ...result });
      }

      case "send-invite": {
        if (String(app.invite_status) === "Accepted") throw new AdmissionActionError("This invite was already accepted.", 409);
        const token = app.invite_token ? String(app.invite_token) : randomBytes(24).toString("hex");
        await connection.query(
          `INSERT INTO portal_invites (token, purpose, admission_no, email, status, note, expires_at)
           VALUES (:token, 'Parent Portal', :admissionNo, :email, 'Sent', :note, DATE_ADD(NOW(), INTERVAL 30 DAY))
           ON DUPLICATE KEY UPDATE status = 'Sent', sent_at = NOW()`,
          {
            token,
            admissionNo: app.admission_no ? String(app.admission_no) : null,
            email: app.guardian_email ? String(app.guardian_email) : null,
            note: `Welcome invite for ${String(app.full_name ?? "")} — secure activation link, no password shared.`,
          },
        );
        await connection.query(
          "UPDATE admissions SET invite_status = 'Sent', invite_token = :token WHERE id = :id",
          { token, id: applicationId },
        );
        break;
      }

      default:
        throw new AdmissionActionError(`Unknown action "${action}".`, 400);
    }

    await connection.commit();
    const refreshed = await loadApplication(applicationId);
    return NextResponse.json({
      ok: true,
      status: refreshed?.application.status ?? null,
      application: refreshed ? presentApplication(refreshed.application) : null,
      documents: refreshed ? refreshed.documents.map(presentDocument) : [],
    });
  } catch (error) {
    await connection.rollback();
    if (error instanceof AdmissionActionError) {
      return NextResponse.json({ error: error.message, ...error.extra }, { status: error.statusCode });
    }
    console.error("Admission action failed:", error);
    return NextResponse.json({ error: "The admission action could not be completed." }, { status: 500 });
  } finally {
    connection.release();
  }
}

export async function DELETE(_request: Request, context: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Deleting a draft is destructive — keep it to the roles that own admissions.
  if (user.role !== "admin") return NextResponse.json({ error: "Only an Admin / Principal can delete a draft." }, { status: 403 });

  const { id } = await context.params;
  const applicationId = Number(id);
  if (!Number.isInteger(applicationId) || applicationId < 1) {
    return NextResponse.json({ error: "Invalid application id." }, { status: 400 });
  }

  const existing = await db
    .query("SELECT status FROM admissions WHERE id = :id", { id: applicationId })
    .then(([rows]) => rows as { status: string }[]);
  if (!existing.length) return NextResponse.json({ error: "Application not found." }, { status: 404 });
  if (existing[0].status !== "Draft") {
    return NextResponse.json({ error: "Only drafts can be deleted — submitted applications stay in the history." }, { status: 409 });
  }

  const result = (await db.query("DELETE FROM admissions WHERE id = :id", { id: applicationId }))[0] as { affectedRows: number };
  return NextResponse.json({ deleted: result.affectedRows ?? 0 });
}
