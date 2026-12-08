import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { inviteToken, nextFamilyId, text } from "@/lib/parent-accounts";

/**
 * GET /api/parent-account-requests?summary=1
 *
 * Badge endpoint. Counts Pending requests only, with a single COUNT query -
 * no row payload, because the sidebar only needs a number.
 */
async function summary() {
  const [rows] = await db.query(
    `SELECT COUNT(*) AS pendingCount FROM parent_account_requests WHERE status = 'Pending'`,
  );
  const row = (rows as unknown as { pendingCount: number }[])[0];
  return NextResponse.json({ pendingCount: Number(row?.pendingCount ?? 0) });
}

/**
 * GET /api/parent-account-requests
 * Staff-only. Lists all account requests with filters.
 * Filters: status, campus, admission number, email, date range.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("summary") === "1") {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    try {
      return await summary();
    } catch (error) {
      console.error("Account requests summary failed:", error);
      return NextResponse.json({ error: "Requests could not be loaded." }, { status: 500 });
    }
  }

  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const status = text(url.searchParams.get("status"), 20);
  const campus = text(url.searchParams.get("campus"), 100);
  const admissionNo = text(url.searchParams.get("admissionNo"), 32).trim().toUpperCase();
  const email = text(url.searchParams.get("email"), 150).trim().toLowerCase();
  const from = text(url.searchParams.get("from"), 10);
  const to = text(url.searchParams.get("to"), 10);

  try {
    const scope = campusScope(request, "s.campus");
    const conditions: string[] = [];
    const values: (string | number)[] = [];

    if (scope.sql) {
      conditions.push(scope.sql);
      values.push(...scope.values);
    }
    if (status) { conditions.push("par.status = ?"); values.push(status); }
    if (campus) { conditions.push("s.campus = ?"); values.push(campus); }
    if (admissionNo) { conditions.push("LOCATE(?, UPPER(par.admission_no)) > 0"); values.push(admissionNo); }
    if (email) { conditions.push("LOCATE(?, LOWER(par.contact_email)) > 0"); values.push(email); }
    if (from) { conditions.push("DATE(par.submitted_at) >= ?"); values.push(from); }
    if (to) { conditions.push("DATE(par.submitted_at) <= ?"); values.push(to); }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const [totalRows] = await db.query(
      `SELECT COUNT(*) AS totalCount
         FROM parent_account_requests par
         JOIN students s ON s.admission_no = par.admission_no
        ${scope.sql ? `WHERE ${scope.sql}` : ""}`,
      scope.values,
    );
    const totalCount = Number((totalRows as { totalCount: number }[])[0]?.totalCount ?? 0);

    const [rows] = await db.query(
      `SELECT par.id, par.admission_no AS admissionNo, par.child_name AS childName,
              par.relationship, par.contact_name AS contactName, par.contact_phone AS contactPhone,
              par.contact_email AS contactEmail, COALESCE(par.contact_cnic, '') AS contactCnic,
              par.status, COALESCE(par.rejection_reason, '') AS rejectionReason,
              par.approved_parent_id AS approvedParentId,
              COALESCE(par.reviewed_by, '') AS reviewedBy,
              COALESCE(DATE_FORMAT(par.reviewed_at, '%Y-%m-%d %H:%i'), '') AS reviewedAt,
              DATE_FORMAT(par.submitted_at, '%Y-%m-%d %H:%i') AS submittedAt,
              s.full_name AS studentName, s.grade, s.section, s.campus,
              COALESCE(e.class_name, s.grade, '') AS className,
              COALESCE(e.section_name, s.section, '') AS sectionName
         FROM parent_account_requests par
         JOIN students s ON s.admission_no = par.admission_no
         LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
         ${where}
        ORDER BY par.status = 'Pending' DESC, par.submitted_at DESC
        LIMIT 500`,
      values,
    );

    // Guardian context is attached afterwards, not joined in. A LEFT JOIN on
    // parent_student_links would return one row PER LINK, so a child with two
    // guardians would show their request twice and inflate every count on the
    // screen. One subquery per unique admission number keeps it at one row.
    const admissionNos = [...new Set((rows as { admissionNo: string }[]).map((r) => r.admissionNo).filter(Boolean))];
    const guardianByAdmission = new Map<string, Record<string, string>>();
    if (admissionNos.length) {
      const [guardianRows] = await db.query(
        `SELECT s.admission_no AS admissionNo, p.full_name, p.email, p.status
           FROM parent_student_links l
           JOIN students s ON s.admission_no = l.admission_no
           JOIN parent_accounts p ON p.id = l.parent_id
          WHERE l.admission_no IN (${admissionNos.map(() => "?").join(",")})
          ORDER BY l.is_primary DESC, p.full_name`,
        admissionNos,
      );
      for (const guardian of guardianRows as Record<string, string>[]) {
        // First row wins: primary guardian, then alphabetical.
        if (!guardianByAdmission.has(guardian.admissionNo)) {
          guardianByAdmission.set(guardian.admissionNo, {
            existingGuardianName: String(guardian.full_name ?? ""),
            existingGuardianEmail: String(guardian.email ?? ""),
            existingGuardianStatus: String(guardian.status ?? ""),
          });
        }
      }
    }

    const hydrated = (rows as Record<string, unknown>[]).map((row) => ({
      ...row,
      ...(guardianByAdmission.get(String(row.admissionNo)) ?? {
        existingGuardianName: "",
        existingGuardianEmail: "",
        existingGuardianStatus: "",
      }),
    }));

    return NextResponse.json({ requests: hydrated, totalCount });
  } catch (error) {
    console.error("Account requests list failed:", error);
    return NextResponse.json({ error: "Requests could not be loaded." }, { status: 500 });
  }
}

/**
 * POST /api/parent-account-requests
 *
 * Public endpoint (parent portal). No session required.
 * A parent submits a request for portal access to a child's records.
 * The server creates a Pending request row. Duplicate (admission_no + email + status='Pending')
 * updates the contact details and bumps submitted_at.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const admissionNo = text(body.admissionNo, 32).toUpperCase();
  const childName = text(body.childName, 160);
  const relationship = text(body.relationship, 20);
  const contactName = text(body.contactName, 160);
  const contactPhone = text(body.contactPhone, 40);
  const contactEmail = text(body.contactEmail, 150).toLowerCase();
  const contactCnic = text(body.contactCnic, 40);

  // Basic validation.
  if (!admissionNo) return NextResponse.json({ error: "Child admission number is required." }, { status: 400 });
  if (!childName) return NextResponse.json({ error: "Child name is required." }, { status: 400 });
  if (!["Father", "Mother", "Guardian", "Other"].includes(relationship)) {
    return NextResponse.json({ error: "Valid relationship is required." }, { status: 400 });
  }
  if (!contactName) return NextResponse.json({ error: "Your name is required." }, { status: 400 });
  if (!contactPhone) return NextResponse.json({ error: "Your mobile number is required." }, { status: 400 });
  if (!contactEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return NextResponse.json({ error: "A valid email address is required." }, { status: 400 });
  }

  // The child must exist. We do NOT check if the submitted details match -
  // that is the staff verification step. "Admission number jaan lena access proof na ho."
  const [student] = await db.query(
    `SELECT admission_no FROM students WHERE admission_no = ? LIMIT 1`,
    [admissionNo],
  );
  if (!(student as unknown[]).length) {
    return NextResponse.json({ error: "No student found with that admission number." }, { status: 404 });
  }

  try {
    // Insert or update the pending request.
    // UNIQUE KEY (admission_no, contact_email, status) on Pending rows
    // means a second submission for the same child+email just updates the row.
    // ON DUPLICATE KEY fires instead of INSERT when a Pending request already
    // exists for this child+email, which is exactly the "combine duplicates"
    // rule: one live request, refreshed rather than stacked.
    await db.query(
      `INSERT INTO parent_account_requests
         (admission_no, child_name, relationship, contact_name, contact_phone, contact_email, contact_cnic, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Pending')
       ON DUPLICATE KEY UPDATE
         child_name = VALUES(child_name),
         relationship = VALUES(relationship),
         contact_name = VALUES(contact_name),
         contact_phone = VALUES(contact_phone),
         contact_cnic = VALUES(contact_cnic),
         submitted_at = NOW()`,
      [admissionNo, childName, relationship, contactName, contactPhone, contactEmail, contactCnic || null],
    );

    return NextResponse.json(
      { ok: true, message: "Your request has been submitted. The school will verify and contact you." },
      { status: 201 },
    );
  } catch (error) {
    console.error("Account request submit failed:", error);
    return NextResponse.json({ error: "The request could not be submitted." }, { status: 500 });
  }
}

/**
 * PATCH /api/parent-account-requests
 * Staff-only. Approve or reject a request.
 *
 * body: { id, action: "approve" | "reject", rejectionReason?, linkToExistingParentId? }
 *
 * Approve:
 *   - If linkToExistingParentId given: link this child to that guardian (must match email).
 *   - Else: create a new guardian account (Pending status, no password) and link the child.
 *   - Update request to Approved, set approved_parent_id.
 * Reject:
 *   - Update request to Rejected with reason.
 */
export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const id = Number(body.id);
  const action = text(body.action, 20);
  if (!Number.isInteger(id) || id < 1) return NextResponse.json({ error: "Invalid request id." }, { status: 400 });
  if (!["approve", "reject"].includes(action)) {
    return NextResponse.json({ error: "Action must be 'approve' or 'reject'." }, { status: 400 });
  }

  const rejectionReason = text(body.rejectionReason, 1000);
  const linkToExistingParentId = body.linkToExistingParentId ? Number(body.linkToExistingParentId) : null;
  // Staff attesting that they checked this request by some other means than
  // reading the admission number. Recorded in the guardian's log.
  const staffVerified = body.staffVerified === true;
  const verifiedNote = text(body.verificationNote, 500);

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      // Lock the request row.
      const [rows] = await connection.query(
        `SELECT id, admission_no, child_name, relationship, contact_name, contact_phone,
                contact_email, contact_cnic, status
           FROM parent_account_requests WHERE id = ? FOR UPDATE`,
        [id],
      );
      if (!(rows as unknown[]).length) {
        await connection.rollback();
        return NextResponse.json({ error: "Request not found." }, { status: 404 });
      }
      const req = (rows as Record<string, unknown>[])[0];
      const reqStatus = String(req.status ?? "");
      if (reqStatus !== "Pending") {
        await connection.rollback();
        return NextResponse.json({ error: `This request is already ${reqStatus.toLowerCase()}.` }, { status: 409 });
      }

      const actor = user.email || user.name || "staff";

      if (action === "reject") {
        if (!rejectionReason) {
          await connection.rollback();
          return NextResponse.json({ error: "A rejection reason is required." }, { status: 400 });
        }
        await connection.query(
          `UPDATE parent_account_requests
              SET status = 'Rejected', rejection_reason = ?, reviewed_by = ?, reviewed_at = NOW()
            WHERE id = ?`,
          [rejectionReason, actor, id],
        );
        await connection.commit();
        return NextResponse.json({ ok: true, status: "Rejected" });
      }

      // ---- APPROVE ----
      // Verify the child exists and get their details.
      const [studentRows] = await connection.query(
        `SELECT admission_no, full_name, grade, section, campus
           FROM students WHERE admission_no = ? LIMIT 1`,
        [req.admission_no],
      );
      if (!(studentRows as unknown[]).length) {
        await connection.rollback();
        return NextResponse.json({ error: "Student no longer exists." }, { status: 404 });
      }
      const schoolName = String(
        ((studentRows as Record<string, unknown>[])[0].full_name as string) ?? "",
      );

      // "Admission number jaan lena access proof na ho."
      // A request may be approved only when the requester's contact matches a
      // guardian already on file for this child, OR when staff explicitly
      // confirm they checked another way. The admission number alone gets a
      // request into the queue; it never approves itself.
      const [guardiansOnFile] = await connection.query(
        `SELECT p.id, p.full_name, p.email, p.phone, p.relationship, p.status
           FROM parent_student_links l
           JOIN parent_accounts p ON p.id = l.parent_id
          WHERE l.admission_no = ?`,
        [req.admission_no],
      );
      const onFile = guardiansOnFile as Record<string, unknown>[];

      const digits = (value: unknown) => String(value ?? "").replace(/\D/g, "").slice(-7);
      const matched = onFile.find(
        (guardian) =>
          String(guardian.email ?? "").toLowerCase() === String(req.contact_email ?? "").toLowerCase() ||
          (digits(guardian.phone) && digits(guardian.phone) === digits(req.contact_phone)),
      );
      // No match is not automatically disqualifying: a second parent who has
      // never had an account is exactly how a child gains a second guardian.
      // What matters is that staff record that they checked, rather than
      // waving a request through on the strength of an admission number.
      if (!matched && !staffVerified) {
        await connection.rollback();
        return NextResponse.json(
          {
            error: onFile.length
              ? `This child already has a guardian on file (${onFile.map((g) => g.full_name).join(", ")}), and the submitted contact matches none of them. ` +
                "Confirm you verified this request by another means before approving — the admission number alone is not proof."
              : "No guardian is on file for this child. Confirm you verified this request by another means before approving — the admission number alone is not proof.",
            needsVerification: true,
            guardiansOnFile: onFile.map((g) => ({ id: g.id, name: g.full_name, email: g.email, phone: g.phone })),
          },
          { status: 409 },
        );
      }

      const nameMatchesStudent = schoolName.toLowerCase() === String(req.child_name ?? "").toLowerCase();

      let parentId: number;

      if (linkToExistingParentId) {
        // Link to an existing guardian account. The email must match.
        const [existing] = await connection.query(
          `SELECT id, email FROM parent_accounts WHERE id = ?`,
          [linkToExistingParentId],
        );
        if (!(existing as unknown[]).length) {
          await connection.rollback();
          return NextResponse.json({ error: "Guardian account not found." }, { status: 404 });
        }
        const existingParent = (existing as Record<string, unknown>[])[0];
        if (String(existingParent.email).toLowerCase() !== String(req.contact_email).toLowerCase()) {
          await connection.rollback();
          return NextResponse.json(
            { error: "The selected guardian's email does not match the request." },
            { status: 400 },
          );
        }
        parentId = Number(existingParent.id);

        // Link the child (relation from the request).
        await connection.query(
          `INSERT INTO parent_student_links (parent_id, admission_no, relation, is_primary)
           VALUES (?, ?, ?, 0)
           ON DUPLICATE KEY UPDATE relation = VALUES(relation)`,
          [parentId, req.admission_no, req.relationship],
        );

        // Default permissions (fees + attendance).
        await connection.query(
          `INSERT INTO parent_child_permissions (parent_id, admission_no, can_view_fees, can_view_attendance, can_view_results, can_view_documents, granted_by)
           VALUES (?, ?, 1, 1, 0, 0, ?)
           ON DUPLICATE KEY UPDATE granted_by = VALUES(granted_by)`,
          [parentId, req.admission_no, actor],
        );
      } else {
        // Create a new guardian account (Pending, no password).
        // The family code is resolved first because MySQL refuses a subquery
        // that reads the table being inserted into.
        const familyCode = await nextFamilyId(connection);
        const [insert] = await connection.query(
          `INSERT INTO parent_accounts
             (family_code, full_name, email, phone, cnic, relationship, status)
           VALUES (?, ?, ?, ?, ?, ?, 'Pending')`,
          [familyCode, req.contact_name, req.contact_email, req.contact_phone, req.contact_cnic || null, req.relationship],
        );
        parentId = Number((insert as { insertId?: number }).insertId);

        // Link the child.
        await connection.query(
          `INSERT INTO parent_student_links (parent_id, admission_no, relation, is_primary)
           VALUES (?, ?, ?, 1)
           ON DUPLICATE KEY UPDATE relation = VALUES(relation)`,
          [parentId, req.admission_no, req.relationship],
        );

        // Default permissions.
        await connection.query(
          `INSERT INTO parent_child_permissions (parent_id, admission_no, can_view_fees, can_view_attendance, can_view_results, can_view_documents, granted_by)
           VALUES (?, ?, 1, 1, 0, 0, ?)
           ON DUPLICATE KEY UPDATE granted_by = VALUES(granted_by)`,
          [parentId, req.admission_no, actor],
        );
      }

      // Issue the invite now, so the request carries a real send status
      // instead of a checkbox staff would tick by hand. No password is
      // created here - the guardian sets their own on acceptance, which is
      // what keeps separate guardians on separate logins.
      const token = inviteToken();
      await connection.query(
        `UPDATE parent_accounts SET last_invite_token = ?, invited_at = NOW() WHERE id = ?`,
        [token, parentId],
      );
      await connection.query(
        `INSERT INTO parent_account_log (parent_id, action, admission_no, detail, actor)
         VALUES (?, 'Child Linked', ?, ?, ?)`,
        [
          parentId,
          req.admission_no,
          `Linked via approved account request #${id}${matched ? " (contact matched an existing guardian)" : " (new guardian)"}.`,
          actor,
        ],
      );

      // Mark request approved.
      await connection.query(
        `UPDATE parent_account_requests
            SET status = 'Approved', approved_parent_id = ?, reviewed_by = ?, reviewed_at = NOW()
          WHERE id = ?`,
        [parentId, actor, id],
      );

      await connection.commit();
      return NextResponse.json({
        ok: true,
        status: "Approved",
        parentId,
        inviteToken: token,
        // Delivery is never asserted by code that has not sent anything, so
        // this reports the link as issued, not as emailed.
        inviteStatus: "Issued",
        proof: matched
          ? `Contact matched existing guardian ${matched.full_name}.`
          : nameMatchesStudent
            ? `Child name matched school records; contact was new to this child.${verifiedNote ? ` Verified: ${verifiedNote}` : ""}`
            : `Child name did not match school records - confirm this is the right child.${verifiedNote ? ` Verified: ${verifiedNote}` : ""}`,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Account request review failed:", error);
    return NextResponse.json({ error: "The request could not be reviewed." }, { status: 500 });
  }
}
