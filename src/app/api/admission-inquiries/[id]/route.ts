import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { nextApplicationNo } from "@/lib/admissions";
import {
  CONTACT_METHODS,
  INQUIRY_SELECT_COLUMNS,
  OFFICER_SETTABLE_STAGES,
  isDialable,
  isInquiryStatus,
  isTerminal,
  isoDateTime,
  presentInquiry,
  text,
} from "@/lib/admission-inquiries";

type Conn = Awaited<ReturnType<typeof db.getConnection>>;
type Ctx = { params: Promise<{ id: string }> };

type InquiryRow = {
  id: number;
  status: string;
  contact_name: string;
  mobile: string;
  student_name: string | null;
  email: string | null;
  desired_class: string;
  campus: string;
  source: string;
  application_id: number | null;
  assigned_officer: string | null;
};

/** One audit row per action — PRD requires actor + old value + new value + note. */
async function logEvent(
  conn: Conn,
  inquiryId: number,
  eventType: string,
  fromStatus: string | null,
  toStatus: string | null,
  outcome: string | null,
  note: string | null,
  actor: string,
) {
  await conn.query(
    `INSERT INTO admission_inquiry_events (inquiry_id, event_type, from_status, to_status, outcome, note, actor, happened_at)
     VALUES (:inquiryId, :eventType, :fromStatus, :toStatus, :outcome, :note, :actor, NOW())`,
    { inquiryId, eventType, fromStatus, toStatus, outcome, note, actor },
  );
}

/**
 * Convert to Application (PRD 03.3): prefill the Admit Student wizard and keep
 * the two records linked. Deliberately stops at 'Application Started' — see
 * syncConvertedInquiries in the list route for why Converted must wait.
 * Idempotent: a retry returns the same draft instead of creating a second one.
 */
async function convertToApplication(conn: Conn, row: InquiryRow, actor: string) {
  if (row.application_id) {
    const existing = (await conn.query(
      "SELECT id, application_no FROM admissions WHERE id = :id LIMIT 1",
      { id: row.application_id },
    ))[0] as { id: number; application_no: string }[];
    if (existing.length) {
      return { id: existing[0].id, applicationNo: existing[0].application_no, created: false };
    }
  }

  const applicationNo = await nextApplicationNo(conn);
  const parts = (row.student_name || row.contact_name).trim().split(/\s+/);
  const firstName = parts.shift() ?? "";
  const lastName = parts.join(" ") || null;
  const today = new Date().toISOString().slice(0, 10);

  const result = (await conn.query(
    `INSERT INTO admissions
       (application_no, status, first_name, last_name, full_name, gender,
        guardian_name, guardian_mobile, guardian_email,
        father_name, father_mobile, primary_contact, emergency_name, emergency_phone,
        campus, class_name, admission_date, admission_source, created_by)
     VALUES (:applicationNo, 'Draft', :firstName, :lastName, :fullName, '',
             :contactName, :mobile, :email,
             :contactName, :mobile, 'Guardian', :contactName, :mobile,
             :campus, :desiredClass, :admissionDate, :source, :createdBy)`,
    {
      applicationNo,
      firstName,
      lastName,
      fullName: row.student_name || row.contact_name,
      contactName: row.contact_name,
      mobile: row.mobile,
      email: row.email,
      campus: row.campus,
      desiredClass: row.desired_class,
      admissionDate: today,
      source: row.source,
      createdBy: actor,
    },
  ))[0] as { insertId: number };

  return { id: result.insertId, applicationNo, created: true };
}

async function loadInquiry(id: number) {
  const rows = (await db.query(
    `SELECT ${INQUIRY_SELECT_COLUMNS}
       , contact_name, mobile, student_name, email, desired_class, campus, source,
         application_id, assigned_officer
     FROM admission_inquiries WHERE id = :id LIMIT 1`,
    { id },
  ))[0] as Record<string, unknown>[];
  return rows[0] ?? null;
}

async function loadEvents(id: number) {
  const rows = (await db.query(
    `SELECT id, event_type AS eventType, from_status AS fromStatus, to_status AS toStatus,
            outcome, note, actor, DATE_FORMAT(happened_at, '%Y-%m-%d %H:%i') AS happenedAt
       FROM admission_inquiry_events
      WHERE inquiry_id = :id
      ORDER BY happened_at DESC, id DESC`,
    { id },
  ))[0] as Record<string, unknown>[];
  return rows.map((row) => ({
    id: Number(row.id),
    eventType: String(row.eventType ?? ""),
    fromStatus: String(row.fromStatus ?? ""),
    toStatus: String(row.toStatus ?? ""),
    outcome: String(row.outcome ?? ""),
    note: String(row.note ?? ""),
    actor: String(row.actor ?? ""),
    happenedAt: String(row.happenedAt ?? ""),
  }));
}

async function loadSmsHistory(id: number) {
  const rows = (await db.query(
    `SELECT m.id, m.status, m.mobile, m.segments, m.skip_reason AS skipReason, m.error,
            m.body, DATE_FORMAT(m.created_at, '%Y-%m-%d %H:%i') AS createdAt,
            DATE_FORMAT(m.sent_at, '%Y-%m-%d %H:%i') AS sentAt,
            b.batch_no AS batchNo, b.template_name AS templateName
       FROM inquiry_sms_messages m
       JOIN inquiry_sms_batches b ON b.id = m.batch_id
      WHERE m.inquiry_id = :id
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT 200`,
    { id },
  ))[0] as Record<string, unknown>[];
  return rows.map((row) => ({
    id: Number(row.id),
    status: String(row.status ?? ""),
    mobile: String(row.mobile ?? ""),
    segments: Number(row.segments ?? 1),
    skipReason: String(row.skipReason ?? ""),
    error: String(row.error ?? ""),
    body: String(row.body ?? ""),
    createdAt: String(row.createdAt ?? ""),
    sentAt: String(row.sentAt ?? ""),
    batchNo: String(row.batchNo ?? ""),
    templateName: String(row.templateName ?? ""),
  }));
}

/** GET /api/admission-inquiries/[id] — inquiry + activity log + SMS history. */
export async function GET(_request: Request, context: Ctx) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const inquiryId = Number(id);
  if (!Number.isInteger(inquiryId) || inquiryId <= 0) {
    return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });
  }

  try {
    const row = await loadInquiry(inquiryId);
    if (!row) return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });

    const [events, messages] = await Promise.all([loadEvents(inquiryId), loadSmsHistory(inquiryId)]);
    return NextResponse.json({
      inquiry: presentInquiry(row),
      events,
      messages,
    });
  } catch (error) {
    console.error("Admission inquiry load failed:", error);
    return NextResponse.json({ error: "The inquiry could not be loaded." }, { status: 500 });
  }
}

class InquiryActionError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * PATCH /api/admission-inquiries/[id]
 *
 * Plain edit when no `action` is given, otherwise one of:
 *   log-contact   — record a call/visit/meeting with outcome + next follow-up
 *   set-stage     — move the officer-settable stage (Converted is not allowed here)
 *   assign        — set the assigned officer
 *   convert       — create the prefilled draft application
 *   opt-out       — flip SMS consent off / on for this contact
 */
export async function PATCH(request: Request, context: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const inquiryId = Number(id);
  if (!Number.isInteger(inquiryId) || inquiryId <= 0) {
    return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const rows = (await connection.query(
      `SELECT ${INQUIRY_SELECT_COLUMNS}
         , contact_name, mobile, student_name, email, desired_class, campus, source,
           application_id, assigned_officer
       FROM admission_inquiries WHERE id = :id LIMIT 1 FOR UPDATE`,
      { id: inquiryId },
    ))[0] as InquiryRow[];

    const row = rows[0];
    if (!row) throw new InquiryActionError("Inquiry not found.", 404);

    const currentStatus = String(row.status);
    const sets: string[] = [];
    const params: Record<string, string | number | null> = { id: inquiryId, actor: user.name };
    const action = text(body.action, 40);

    let applicationId: number | null = null;
    let applicationNo = "";
    const respond = (extra: Record<string, unknown> = {}) => {
      const [events, messages] = [loadEvents(inquiryId), loadSmsHistory(inquiryId)];
      return Promise.all([events, messages]).then(([eventRows, messageRows]) =>
        NextResponse.json({
          inquiry: presentInquiry({ ...row, ...params, ...extra } as unknown as Record<string, unknown>),
          events: eventRows,
          messages: messageRows,
          applicationId,
          applicationNo,
          ...extra,
        }),
      );
    };

    const put = (column: string, param: string, value: string | number | null) => {
      sets.push(`${column} = :${param}`);
      params[param] = value;
    };

    if (action === "convert") {
      if (isTerminal(currentStatus)) {
        throw new InquiryActionError(`This inquiry is ${currentStatus} and can no longer be converted.`, 409);
      }
      const draft = await convertToApplication(connection, row, user.name);
      applicationId = draft.id;
      applicationNo = draft.applicationNo;
      put("application_id", "applicationId", draft.id);
      put("application_no", "applicationNo", draft.applicationNo);
      put("status", "status", "Application Started");
      await logEvent(
        connection, inquiryId, "Stage Change", currentStatus, "Application Started",
        draft.created ? "Draft created" : "Draft reused",
        `${draft.created ? "Converted to" : "Already linked with"} draft application ${draft.applicationNo}.`,
        user.name,
      );
      // Falls through to the shared UPDATE + commit below so the link is
      // actually persisted — committing here would drop the pending SETs.
    }

    if (isTerminal(currentStatus)) {
      throw new InquiryActionError(`This inquiry is ${currentStatus} and can no longer be changed.`, 409);
    }

    if (action === "log-contact") {
      const method = text(body.method, 20);
      if (!CONTACT_METHODS.includes(method)) {
        throw new InquiryActionError("Choose Call, Visit or Meeting.", 400);
      }
      const outcome = text(body.outcome, 255);
      const note = text(body.note, 2000);
      const followUpAt = isoDateTime(body.nextFollowUpAt);
      if (!outcome) throw new InquiryActionError("An outcome for this contact is required.", 400);

      // Logging a first contact is what actually earns the Contacted stage —
      // the officer does not have to remember to move it separately.
      if (currentStatus === "New") {
        put("status", "status", "Contacted");
      }
      put("next_follow_up_at", "nextFollowUpAt", followUpAt);
      if ("notes" in body) put("notes", "notes", text(body.notes, 4000));

      await logEvent(
        connection, inquiryId, method as "Call" | "Visit" | "Meeting",
        currentStatus, currentStatus === "New" ? "Contacted" : currentStatus,
        outcome, note || null, user.name,
      );
    } else if (action === "set-stage") {
      const next = text(body.status, 40);
      if (!isInquiryStatus(next)) throw new InquiryActionError("Unknown stage.", 400);
      if (!OFFICER_SETTABLE_STAGES.includes(next)) {
        throw new InquiryActionError(
          "Converted is granted automatically once the linked application becomes an Active student.",
          400,
        );
      }
      if (next === "Not Interested" || next === "Closed") {
        const reason = text(body.reason, 255);
        if (!reason) throw new InquiryActionError("A reason is required to close an inquiry.", 400);
        put("closed_reason", "closedReason", reason);
      }
      put("status", "status", next);
      await logEvent(connection, inquiryId, "Stage Change", currentStatus, next, null, text(body.reason, 255) || null, user.name);
    } else if (action === "assign") {
      const officer = text(body.assignedOfficer, 100);
      put("assigned_officer", "assignedOfficer", officer || null);
      await logEvent(
        connection, inquiryId, "Note", currentStatus, currentStatus, null,
        officer ? `Assigned to ${officer}.` : "Officer unassigned.", user.name,
      );
    } else if (action === "opt-out") {
      const optedOut = body.optOut === true || body.optOut === 1;
      put("sms_opt_out", "smsOptOut", optedOut ? 1 : 0);
      if (optedOut) {
        await connection.query(
          `INSERT INTO sms_opt_outs (mobile, reason, source) VALUES (:mobile, :reason, 'Inquiry')
           ON DUPLICATE KEY UPDATE reason = VALUES(reason)`,
          { mobile: row.mobile, reason: text(body.reason, 255) || "Opted out from the inquiry record" },
        );
      } else {
        await connection.query("DELETE FROM sms_opt_outs WHERE mobile = :mobile", { mobile: row.mobile });
      }
      await logEvent(
        connection, inquiryId, "Note", currentStatus, currentStatus, null,
        optedOut ? "Opted out of SMS." : "Opted back into SMS.", user.name,
      );
    } else if (!action) {
      // Plain edit of the inquiry details.
      if ("contactName" in body) {
        const value = text(body.contactName, 160);
        if (!value) throw new InquiryActionError("Parent / contact name is required.", 400);
        put("contact_name", "contactName", value);
      }
      if ("mobile" in body) {
        const value = text(body.mobile, 30);
        if (!isDialable(value)) throw new InquiryActionError("Enter a valid mobile number.", 400);
        put("mobile", "mobile", value);
      }
      if ("studentName" in body) put("student_name", "studentName", text(body.studentName, 160));
      if ("desiredClass" in body) {
        const value = text(body.desiredClass, 60);
        if (!value) throw new InquiryActionError("Desired class is required.", 400);
        put("desired_class", "desiredClass", value);
      }
      if ("campus" in body) put("campus", "campus", text(body.campus, 100) || "Main Campus");
      if ("source" in body) put("source", "source", text(body.source, 40));
      if ("email" in body) put("email", "email", text(body.email, 150));
      if ("preferredChannel" in body) put("preferred_channel", "preferredChannel", text(body.preferredChannel, 20) || "Call");
      if ("assignedOfficer" in body) put("assigned_officer", "assignedOfficer", text(body.assignedOfficer, 100) || null);
      if ("nextFollowUpAt" in body) put("next_follow_up_at", "nextFollowUpAt", isoDateTime(body.nextFollowUpAt));
      if ("notes" in body) put("notes", "notes", text(body.notes, 4000));
      if ("smsConsent" in body) put("sms_consent", "smsConsent", body.smsConsent === false || body.smsConsent === 0 ? 0 : 1);
      if (!sets.length) throw new InquiryActionError("Nothing to update.", 400);
      await logEvent(connection, inquiryId, "Note", currentStatus, currentStatus, null, "Inquiry details updated.", user.name);
    } else if (action === "convert") {
      // Fully handled in the block above; its SETs are applied by the shared
      // UPDATE below so the inquiry->application link is persisted.
    } else {
      throw new InquiryActionError("Unknown action.", 400);
    }

    await connection.query(
      `UPDATE admission_inquiries SET ${sets.join(", ")} WHERE id = :id`,
      params,
    );
    await connection.commit();
    return respond();
  } catch (error) {
    await connection.rollback();
    if (error instanceof InquiryActionError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Admission inquiry update failed:", error);
    return NextResponse.json({ error: "The inquiry could not be updated." }, { status: 500 });
  } finally {
    connection.release();
  }
}
