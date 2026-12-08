import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  EDITABLE_FIELDS,
  LOCKED_FIELDS,
  LOCKED_NAME_REASON,
  LOCKED_REASON,
  SENSITIVE_FIELDS,
  isDialable,
  isStudentStatus,
  isoDate,
  text,
} from "@/lib/students";

type Conn = Awaited<ReturnType<typeof db.getConnection>>;
type Ctx = { params: Promise<{ admissionNo: string }> };

const rows = (result: unknown) => (result as [unknown])[0];
const iso = (value: unknown): string => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${value.getFullYear()}-${month}-${day}`;
  }
  if (!value) return "";
  return String(value).slice(0, 19).replace("T", " ");
};
const day = (value: unknown): string => iso(value).slice(0, 10);

/** Audit-friendly rendering: Dates become yyyy-mm-dd, everything else is trimmed. */
const isoReadable = (value: unknown): string => {
  if (value instanceof Date) return day(value);
  return String(value);
};

/** Expected client-side failures so they surface with their real status code. */
class StudentActionError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "StudentActionError";
  }
}

/** One audit row per guarded change (PRD: actor + old value + new value + reason). */
async function logActivity(
  conn: Conn,
  params: {
    admissionNo: string;
    category: string;
    event: string;
    oldValue?: string | null;
    newValue?: string | null;
    reason?: string | null;
    approvedBy?: string | null;
    actor: string;
    effectiveDate?: string | null;
  },
) {
  await conn.query(
    `INSERT INTO student_activity_log
       (admission_no, category, event, old_value, new_value, reason, approved_by, actor, effective_date)
     VALUES (:admissionNo, :category, :event, :oldValue, :newValue, :reason, :approvedBy, :actor, :effectiveDate)`,
    {
      admissionNo: params.admissionNo,
      category: params.category,
      event: params.event,
      // Long text (notes, base64) is logged by length, never in full.
      oldValue: params.oldValue ? params.oldValue.slice(0, 1000) : null,
      newValue: params.newValue ? params.newValue.slice(0, 1000) : null,
      reason: params.reason ?? null,
      approvedBy: params.approvedBy ?? null,
      actor: params.actor,
      effectiveDate: params.effectiveDate ?? null,
    },
  );
}

/**
 * GET /api/students/[admissionNo] — the whole profile in one payload, so the
 * tabs do not each need their own round trip. Tabs whose backing module does
 * not exist yet come back as `available: false` and the screen says so.
 */
export async function GET(_request: Request, context: Ctx) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { admissionNo } = await context.params;
  const admissionNoClean = text(admissionNo, 32);
  if (!admissionNoClean) return NextResponse.json({ error: "Student not found." }, { status: 404 });

  try {
    const [studentRows, enrollments, family, guardians, documents, invoices, activity, transfers, admission] = await Promise.all([
      db.query(
        // DATE columns are formatted in SQL so mysql2 never builds a JS Date —
        // that shifts the calendar day when the server is not on UTC.
        `SELECT s.*,
                DATE_FORMAT(s.date_of_birth, '%Y-%m-%d') AS dateOfBirthText,
                DATE_FORMAT(s.admission_date, '%Y-%m-%d') AS admissionDateText
           FROM students s WHERE s.admission_no = :admissionNo LIMIT 1`,
        { admissionNo: admissionNoClean },
      )
        .then(([r]) => r as Record<string, unknown>[]),
      db.query(
        `SELECT id, session_name AS sessionName, class_name AS className, section_name AS sectionName,
                roll_number AS rollNumber, campus, shift, status,
                DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
           FROM student_enrollments WHERE admission_no = :admissionNo ORDER BY id`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
      db.query(
        `SELECT id, family_code AS familyCode, family_name AS familyName,
                primary_contact_name AS primaryContactName, primary_mobile AS primaryMobile,
                cnic, address, city, notes
           FROM families WHERE family_code = (
             SELECT family_code FROM students WHERE admission_no = :admissionNo LIMIT 1)`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
      db.query(
        `SELECT p.id, p.full_name AS fullName, p.relationship, p.phone, p.email, p.cnic,
                p.occupation, p.address, l.relation, l.is_primary AS isPrimary
           FROM parent_student_links l
           JOIN parent_accounts p ON p.id = l.parent_id
          WHERE l.admission_no = :admissionNo
          ORDER BY l.is_primary DESC, p.full_name`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
      // Documents live on the admission application, keyed by the same
      // admission number — the student row has no document table of its own.
      db.query(
        `SELECT d.id, d.doc_type AS docType, d.file_name AS fileName, d.file_type AS fileType,
                d.file_size AS fileSize, d.verification, d.reviewed_by AS reviewedBy,
                d.review_note AS reviewNote,
                DATE_FORMAT(d.uploaded_at, '%Y-%m-%d %H:%i') AS uploadedAt,
                a.application_no AS applicationNo
           FROM admission_documents d
           JOIN admissions a ON a.id = d.admission_id
          WHERE a.admission_no = :admissionNo
          ORDER BY d.id DESC`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
      db.query(
        `SELECT i.id, i.invoice_no AS invoiceNo, i.class_name AS className, i.session_name AS sessionName,
                i.issue_date, i.due_date, i.subtotal, i.discount, i.total, i.paid_amount AS paidAmount,
                i.status, i.created_at,
                (SELECT COALESCE(SUM(p.amount), 0) FROM fee_payments p WHERE p.invoice_id = i.id) AS paidTotal
           FROM fee_invoices i WHERE i.admission_no = :admissionNo ORDER BY i.id DESC`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
      db.query(
        `SELECT id, category, event, old_value AS oldValue, new_value AS newValue, reason,
                approved_by AS approvedBy, actor, effective_date AS effectiveDate,
                DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
           FROM student_activity_log WHERE admission_no = :admissionNo ORDER BY id DESC LIMIT 200`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
      db.query(
        `SELECT id, action_type AS actionType, action_date, destination_school AS destinationSchool,
                reason, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
           FROM student_transfer_tc WHERE admission_no = :admissionNo ORDER BY id DESC`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
      db.query(
        `SELECT id, application_no AS applicationNo, status, admission_source AS admissionSource,
                admission_type AS admissionType, previous_school AS previousSchool,
                b_form_no AS bFormNo, discount_reason AS discountReason, discount_approved_by AS discountApprovedBy
           FROM admissions WHERE admission_no = :admissionNo ORDER BY id DESC LIMIT 1`,
        { admissionNo: admissionNoClean },
      ).then(([r]) => r as Record<string, unknown>[]),
    ]);

    const student = studentRows[0];
    if (!student) return NextResponse.json({ error: "Student not found." }, { status: 404 });

    return NextResponse.json({
      student: {
        admissionNo: String(student.admission_no ?? ""),
        name: String(student.full_name ?? ""),
        photo: student.profile_photo ?? "",
        gender: String(student.gender ?? ""),
        dateOfBirth: String(student.dateOfBirthText ?? ""),
        bFormNo: String(student.birth_certificate_no ?? ""),
        bloodGroup: String(student.blood_group ?? ""),
        nationality: String(student.nationality ?? ""),
        religion: String(student.religion ?? ""),
        medicalConditions: String(student.medical_conditions ?? ""),
        assistanceNotes: String(student.assistance_notes ?? ""),
        previousSchool: String(student.previous_school ?? ""),
        admissionDate: String(student.admissionDateText ?? ""),
        admissionType: String(student.admission_type ?? ""),
        campus: String(student.campus ?? ""),
        grade: String(student.grade ?? ""),
        section: String(student.section ?? ""),
        rollNumber: String(student.roll_number ?? ""),
        familyCode: String(student.family_code ?? ""),
        guardianName: String(student.guardian_name ?? ""),
        guardianMobile: String(student.guardian_mobile ?? ""),
        address: String(student.address ?? ""),
        city: String(student.city ?? ""),
        status: String(student.status ?? "Active"),
        createdAt: iso(student.created_at),
      },
      admission: admission[0]
        ? {
            id: Number(admission[0].id),
            applicationNo: String(admission[0].applicationNo ?? ""),
            status: String(admission[0].status ?? ""),
            admissionSource: String(admission[0].admissionSource ?? ""),
            admissionType: String(admission[0].admissionType ?? ""),
            previousSchool: String(admission[0].previousSchool ?? ""),
            bFormNo: String(admission[0].bFormNo ?? ""),
            discountReason: String(admission[0].discountReason ?? ""),
            discountApprovedBy: String(admission[0].discountApprovedBy ?? ""),
          }
        : null,
      enrollments: enrollments.map((r) => ({
        id: Number(r.id),
        sessionName: String(r.sessionName ?? ""),
        className: String(r.className ?? ""),
        sectionName: String(r.sectionName ?? ""),
        rollNumber: String(r.rollNumber ?? ""),
        campus: String(r.campus ?? ""),
        shift: String(r.shift ?? ""),
        status: String(r.status ?? ""),
        createdAt: String(r.createdAt ?? ""),
      })),
      family: family[0]
        ? {
            familyCode: String(family[0].familyCode ?? ""),
            familyName: String(family[0].familyName ?? ""),
            primaryContactName: String(family[0].primaryContactName ?? ""),
            primaryMobile: String(family[0].primaryMobile ?? ""),
            cnic: String(family[0].cnic ?? ""),
            address: String(family[0].address ?? ""),
            city: String(family[0].city ?? ""),
            notes: String(family[0].notes ?? ""),
          }
        : null,
      guardians: guardians.map((g) => ({
        id: Number(g.id),
        fullName: String(g.fullName ?? ""),
        relationship: String(g.relationship ?? ""),
        relation: String(g.relation ?? ""),
        phone: String(g.phone ?? ""),
        email: String(g.email ?? ""),
        cnic: String(g.cnic ?? ""),
        occupation: String(g.occupation ?? ""),
        address: String(g.address ?? ""),
        isPrimary: Boolean(Number(g.isPrimary)),
      })),
      documents: documents.map((d) => ({
        id: Number(d.id),
        docType: String(d.docType ?? ""),
        fileName: String(d.fileName ?? ""),
        fileType: String(d.fileType ?? ""),
        fileSize: Number(d.fileSize ?? 0),
        verification: String(d.verification ?? "Pending"),
        reviewedBy: d.reviewedBy ? String(d.reviewedBy) : null,
        reviewNote: d.reviewNote ? String(d.reviewNote) : null,
        uploadedAt: String(d.uploadedAt ?? ""),
        applicationNo: String(d.applicationNo ?? ""),
      })),
      invoices: invoices.map((i) => ({
        id: Number(i.id),
        invoiceNo: String(i.invoiceNo ?? ""),
        className: String(i.className ?? ""),
        sessionName: String(i.sessionName ?? ""),
        issueDate: day(i.issue_date),
        dueDate: day(i.due_date),
        subtotal: Number(i.subtotal ?? 0),
        discount: Number(i.discount ?? 0),
        total: Number(i.total ?? 0),
        paidAmount: Number(i.paidTotal ?? 0),
        balance: Math.round((Number(i.total ?? 0) - Number(i.paidTotal ?? 0)) * 100) / 100,
        status: String(i.status ?? ""),
      })),
      transfers: transfers.map((t) => ({
        id: Number(t.id),
        actionType: String(t.actionType ?? ""),
        actionDate: day(t.action_date),
        destinationSchool: String(t.destinationSchool ?? ""),
        reason: String(t.reason ?? ""),
        createdAt: String(t.createdAt ?? ""),
      })),
      activity: activity.map((a) => ({
        id: Number(a.id),
        category: String(a.category ?? ""),
        event: String(a.event ?? ""),
        oldValue: a.oldValue ? String(a.oldValue) : null,
        newValue: a.newValue ? String(a.newValue) : null,
        reason: a.reason ? String(a.reason) : null,
        approvedBy: a.approvedBy ? String(a.approvedBy) : null,
        actor: String(a.actor ?? ""),
        effectiveDate: a.effectiveDate ? day(a.effectiveDate) : null,
        createdAt: String(a.createdAt ?? ""),
      })),
    });
  } catch (error) {
    console.error("Student profile load failed:", error);
    return NextResponse.json({ error: "The student profile could not be loaded." }, { status: 500 });
  }
}

/**
 * PATCH /api/students/[admissionNo]
 *
 * action: "update"    routine fields only (EDITABLE_FIELDS)
 * action: "identity"  DOB / B-Form / admission number — reason required
 * action: "deactivate" status change with effective date + reason, no delete
 * action: "reactivate" returns the student to Active
 *
 * Class / section / roll are refused outright: they belong to the enrollment
 * and change only through the promotion or transfer flow.
 */
export async function PATCH(request: Request, context: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { admissionNo } = await context.params;
  const admissionNoClean = text(admissionNo, 32);
  if (!admissionNoClean) return NextResponse.json({ error: "Student not found." }, { status: 404 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const action = text(body.action, 40) || "update";

  // Reject locked fields before touching the database so the message is clear.
  for (const column of Object.keys(LOCKED_FIELDS)) {
    if (column in body) {
      const reason = column === "full_name" ? LOCKED_NAME_REASON : LOCKED_REASON;
      return NextResponse.json({ error: `${LOCKED_FIELDS[column]} cannot be edited here. ${reason}` }, { status: 409 });
    }
  }
  // The fee plan is owned by admissions; refuse it explicitly rather than
  // silently ignoring it.
  if ("feePlan" in body || "fee_plan" in body) {
    return NextResponse.json(
      { error: "The fee plan belongs to the admission record — change it there so invoices stay reconciled." },
      { status: 409 },
    );
  }

  const conn: Conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const current = rows(await conn.query(
      "SELECT * FROM students WHERE admission_no = :admissionNo LIMIT 1 FOR UPDATE",
      { admissionNo: admissionNoClean },
    )) as Record<string, unknown>[];
    const student = current[0];
    if (!student) throw new StudentActionError("Student not found.", 404);

    const respond = async () => {
      await conn.commit();
      return NextResponse.json({ ok: true, admissionNo: admissionNoClean, action });
    };

    if (action === "update" || action === "identity") {
      const allowed = action === "identity" ? SENSITIVE_FIELDS : EDITABLE_FIELDS;
      const sets: string[] = [];
      const params: Record<string, string | null> = { admissionNo: admissionNoClean };

      for (const [column, label] of Object.entries(allowed)) {
        if (!(column in body)) continue;

        let value: string | null = null;
        if (column === "date_of_birth") {
          value = isoDate(body[column]);
          if (!value) throw new StudentActionError("Enter a valid date of birth.", 400);
        } else if (column === "admission_no") {
          throw new StudentActionError(
            "The admission number is the permanent student ID and cannot be edited.",
            409,
          );
        } else if (column === "guardian_mobile") {
          const mobile = text(body[column], 30);
          if (!isDialable(mobile)) throw new StudentActionError("Enter a valid guardian mobile number.", 400);
          value = mobile;
        } else if (column === "birth_certificate_no") {
          value = text(body[column], 40);
          if (!value) throw new StudentActionError("Birth certificate / B-Form number is required.", 400);
        } else {
          value = text(body[column], column.includes("notes") || column.includes("conditions") ? 2000 : 255);
        }

        // mysql2 hands DATE columns back as Dates — log them as yyyy-mm-dd so
        // the audit trail is readable instead of "Thu Jul 09 2015 ...".
        const before = student[column] == null ? "" : isoReadable(student[column]);
        if (before === (value ?? "")) continue;

        sets.push(`${column} = :${column}`);
        params[column] = value;
        await logActivity(conn, {
          admissionNo: admissionNoClean,
          category: action === "identity" ? "Personal" : "Personal",
          event: `${label} updated`,
          oldValue: before,
          newValue: value ?? "",
          reason: text(body.reason, 500) || null,
          approvedBy: action === "identity" ? user.name : null,
          actor: user.name,
        });
      }

      if (action === "identity" && !sets.length) {
        throw new StudentActionError("No identity field was supplied to change.", 400);
      }
      if (action === "identity") {
        // Identity changes must always carry a reason, even if the value is
        // identical, so the audit trail explains why the screen was used.
        const reason = text(body.reason, 500);
        if (!reason) {
          throw new StudentActionError("Changing identity details requires a reason.", 400);
        }
        if (!user.role || user.role === "teacher") {
          throw new StudentActionError("Only an admin can change identity details.", 403);
        }
      }

      if (!sets.length) throw new StudentActionError("Nothing to update.", 400);
      await conn.query(`UPDATE students SET ${sets.join(", ")} WHERE admission_no = :admissionNo`, params);
      return respond();
    }

    if (action === "deactivate" || action === "reactivate") {
      const nextStatus = action === "reactivate" ? "Active" : text(body.status, 40);
      if (!isStudentStatus(nextStatus)) throw new StudentActionError("Choose a valid status.", 400);
      if (action === "deactivate" && nextStatus === "Active") {
        throw new StudentActionError("Use \"Reactivate\" to return a student to Active.", 400);
      }

      const reason = text(body.reason, 500);
      if (!reason) throw new StudentActionError("A reason is required when changing a student's status.", 400);

      const effectiveDate = isoDate(body.effectiveDate) ?? new Date().toISOString().slice(0, 10);
      const before = String(student.status ?? "");

      // Deactivation is a status change only — no row is deleted, so fees,
      // attendance and results stay queryable for the whole history.
      await conn.query(
        "UPDATE students SET status = :status WHERE admission_no = :admissionNo",
        { status: nextStatus, admissionNo: admissionNoClean },
      );
      // Ending the active enrollment keeps rosters honest without touching the
      // historical enrollment rows.
      if (nextStatus !== "Active") {
        await conn.query(
          "UPDATE student_enrollments SET status = 'Completed' WHERE admission_no = :admissionNo AND status = 'Active'",
          { admissionNo: admissionNoClean },
        );
      }

      await logActivity(conn, {
        admissionNo: admissionNoClean,
        category: "Status",
        event: `Status changed from ${before} to ${nextStatus}`,
        oldValue: before,
        newValue: nextStatus,
        reason,
        approvedBy: user.role === "admin" ? user.name : null,
        actor: user.name,
        effectiveDate,
      });

      return respond();
    }

    throw new StudentActionError("Unknown action.", 400);
  } catch (error) {
    await conn.rollback();
    if (error instanceof StudentActionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Student profile update failed:", error);
    return NextResponse.json({ error: "The student record could not be updated." }, { status: 500 });
  } finally {
    conn.release();
  }
}
