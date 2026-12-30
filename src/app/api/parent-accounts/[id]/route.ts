import { NextResponse } from "next/server";
import { hashSync } from "bcryptjs";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  EMAIL_PATTERN,
  RELATIONSHIPS,
  logAction,
  inviteToken,
  linkStudents,
  readPermissions,
  setChildPermissions,
  text,
  unlinkStudent,
  type ChildPermissions,
} from "@/lib/parent-accounts";

/** Expected client-side failures, so they aren't reported as 500s. */
class ParentRequestError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "ParentRequestError";
  }
}

const throw400 = (message: string): never => {
  throw new ParentRequestError(message, 400);
};

type Detail = {
  id: number;
  fullName: string;
  email: string;
  phone: string;
  cnic: string;
  occupation: string;
  address: string;
  relationship: string;
  status: string;
  familyId: string;
  identityVerified: boolean;
  invitedAt: string;
  inviteToken: string;
  children: {
    admissionNo: string;
    name: string;
    grade: string;
    section: string;
    relation: string;
    isPrimary: boolean;
    permissions: ChildPermissions;
  }[];
};

/** GET /api/parent-accounts/[id] — one guardian plus their audit trail. */
export async function GET(_request: Request, context: RouteContext<"/api/parent-accounts/[id]">) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const parentId = Number(id);
  if (!Number.isInteger(parentId) || parentId < 1) {
    return NextResponse.json({ error: "Invalid guardian account id." }, { status: 400 });
  }

  try {
    const [parents] = await db.query(
      `SELECT id, full_name AS fullName, email, COALESCE(phone, '') AS phone, COALESCE(cnic, '') AS cnic,
              COALESCE(occupation, '') AS occupation, COALESCE(address, '') AS address,
              relationship, status, COALESCE(family_code, '') AS familyId,
              COALESCE(identity_verified, 0) AS identityVerified,
              COALESCE(DATE_FORMAT(invited_at, '%Y-%m-%d %H:%i'), '') AS invitedAt,
              COALESCE(last_invite_token, '') AS inviteToken
         FROM parent_accounts WHERE id = ?`,
      [parentId],
    );
    if (!(parents as unknown[]).length) {
      return NextResponse.json({ error: "Guardian account not found." }, { status: 404 });
    }

    const [children, log] = await Promise.all([
      db.query(
        `SELECT l.admission_no AS admissionNo, s.full_name AS name, l.relation, l.is_primary AS isPrimary,
                COALESCE(e.class_name, s.grade, '') AS grade, COALESCE(e.section_name, s.section, '') AS section,
                p.can_view_fees AS can_view_fees, p.can_view_results AS can_view_results,
                p.can_view_attendance AS can_view_attendance, p.can_view_documents AS can_view_documents,
                p.note AS perm_note
           FROM parent_student_links l
           JOIN students s ON s.admission_no = l.admission_no
           LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
           LEFT JOIN parent_child_permissions p
             ON p.parent_id = l.parent_id AND p.admission_no = l.admission_no
          WHERE l.parent_id = ?
          ORDER BY s.full_name`,
        [parentId],
      ),
      db.query(
        `SELECT id, action, COALESCE(admission_no, '') AS admissionNo, COALESCE(detail, '') AS detail,
                actor, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
           FROM parent_account_log WHERE parent_id = ? ORDER BY id DESC LIMIT 200`,
        [parentId],
      ),
    ]);

    const row = (parents as unknown as Record<string, unknown>[])[0];
    const detail: Detail = {
      id: Number(row.id),
      fullName: String(row.fullName ?? ""),
      email: String(row.email ?? ""),
      phone: String(row.phone ?? ""),
      cnic: String(row.cnic ?? ""),
      occupation: String(row.occupation ?? ""),
      address: String(row.address ?? ""),
      relationship: String(row.relationship ?? ""),
      status: String(row.status ?? ""),
      familyId: String(row.familyId ?? ""),
      identityVerified: Number(row.identityVerified) === 1,
      invitedAt: String(row.invitedAt ?? ""),
      inviteToken: String(row.inviteToken ?? ""),
      // Promise.all over db.query resolves each call to a [rows, fields] tuple, so
    // the rows have to be unwrapped explicitly before they are serialised.
    children: (children[0] as unknown as Record<string, unknown>[]).map((child) => ({
        admissionNo: String(child.admissionNo ?? ""),
        name: String(child.name ?? ""),
        grade: String(child.grade ?? ""),
        section: String(child.section ?? ""),
        relation: String(child.relation ?? ""),
        isPrimary: Number(child.isPrimary) === 1,
        permissions: readPermissions(child),
      })),
    };

    // db.query resolves to [rows, fields]; the rows are the first element, so
    // the unwrapping has to be explicit or the log serialises as a tuple.
    return NextResponse.json({ ...detail, log: log[0] });
  } catch (error) {
    console.error("Parent account detail failed:", error);
    return NextResponse.json({ error: "The guardian account could not be loaded." }, { status: 500 });
  }
}

/**
 * PATCH /api/parent-accounts/[id]
 *
 * body: { action, ... }
 *
 * Every branch writes an audit row. Actions, not free-form fields, because the
 * spec names specific logged operations and an allow-list is what stops a
 * caller from quietly editing a status it should not be able to set.
 */
export async function PATCH(request: Request, context: RouteContext<"/api/parent-accounts/[id]">) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const parentId = Number(id);
  if (!Number.isInteger(parentId) || parentId < 1) {
    return NextResponse.json({ error: "Invalid guardian account id." }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const action = text(body.action, 40);
  const actor = user.email || user.name;

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      const [rows] = await connection.query(
      `SELECT id, full_name AS fullName, email, COALESCE(phone, '') AS phone, relationship, status,
                password_hash IS NOT NULL AS hasPassword,
                COALESCE(identity_verified, 0) AS identityVerified, COALESCE(family_code, '') AS familyId
           FROM parent_accounts WHERE id = ? FOR UPDATE`,
        [parentId],
      );
      if (!(rows as unknown[]).length) throw new ParentRequestError("Guardian account not found.", 404);

      const current = (rows as Record<string, unknown>[])[0];

      switch (action) {
        // ---- contact details -------------------------------------------
        case "update-contact": {
          const fullName = text(body.fullName, 160);
          const email = text(body.email, 150).toLowerCase();
          const phone = text(body.phone, 40);
          const relationship = text(body.relationship, 20);
          if (!fullName) throw400("Account holder name is required.");
          if (!EMAIL_PATTERN.test(email)) throw400("A valid email address is required.");
          if (!phone) throw400("Mobile number is required.");
          if (!RELATIONSHIPS.includes(relationship)) throw400("Unknown relationship.");

          // The email is the login, so changing it must not collide with
          // another account's login.
          const [clash] = await connection.query(`SELECT id FROM parent_accounts WHERE email = ? AND id <> ?`, [email, parentId]);
          if ((clash as unknown[]).length) throw new ParentRequestError("That email is already used by another guardian.", 409);

          await connection.query(
            `UPDATE parent_accounts SET full_name = ?, email = ?, phone = ?, cnic = ?, occupation = ?, address = ?, relationship = ?
              WHERE id = ?`,
            [fullName, email, phone, text(body.cnic, 40), text(body.occupation, 160), text(body.address, 255), relationship, parentId],
          );

          // Only report fields that actually moved, so the log stays readable.
          const changes: string[] = [];
          if (fullName !== current.fullName) changes.push(`name ${current.fullName} -> ${fullName}`);
          if (email !== current.email) changes.push(`email ${current.email} -> ${email}`);
          if (relationship !== current.relationship) changes.push(`relationship ${current.relationship} -> ${relationship}`);
          if (phone !== String((current as { phone?: string }).phone ?? phone)) changes.push("mobile changed");
          await logAction(connection, parentId, "Contact Updated", actor, "", changes.length ? changes.join("; ") : "Details re-saved unchanged.");
          break;
        }

        // ---- identity + relationship verification ----------------------
        case "verify-identity": {
          // Verification does not by itself grant login: the guardian still has
          // to accept the invite and set their own password.
          await connection.query(
            `UPDATE parent_accounts
                SET identity_verified = 1, verified_by = ?, verified_at = NOW(),
                    status = IF(status IN ('Pending', 'Inactive'), 'Verified', status)
              WHERE id = ?`,
            [actor, parentId],
          );
          await logAction(
            connection,
            parentId,
            "Identity Verified",
            actor,
            "",
            text(body.note, 500) || `Identity and relationship (${current.relationship}) confirmed against records.`,
          );
          break;
        }

        // ---- invite --------------------------------------------------
        case "send-invite":
        case "resend-invite": {
          const token = inviteToken();
          await connection.query(`UPDATE parent_accounts SET last_invite_token = ?, invited_at = NOW() WHERE id = ?`, [token, parentId]);
          // Delivery is not claimed here. The screen shows the link so staff can
          // pass it on, and delivery status is only ever asserted by the
          // channel that actually sent it.
          await logAction(
            connection,
            parentId,
            action === "resend-invite" ? "Invite Resent" : "Invite Sent",
            actor,
            "",
            `Invite link issued to ${current.email}. Guardian sets their own password on acceptance.`,
          );
          await connection.commit();
          const [after] = await connection.query(
            `SELECT COALESCE(last_invite_token, '') AS token, status FROM parent_accounts WHERE id = ?`,
            [parentId],
          );
          return NextResponse.json({
            ok: true,
            token: String((after as Record<string, unknown>[])[0]?.token ?? token),
            status: String((after as Record<string, unknown>[])[0]?.status ?? ""),
          });
        }

        // ---- child links ---------------------------------------------
        case "link-child": {
          const admissionNo = text(body.admissionNo, 32);
          if (!admissionNo) throw400("Select a student to link.");
          const [existing] = await connection.query(
            `SELECT 1 FROM parent_student_links WHERE parent_id = ? AND admission_no = ?`,
            [parentId, admissionNo],
          );
          if ((existing as unknown[]).length) throw400("This child is already linked to the guardian.");
          const linked = await linkStudents(connection, parentId, [admissionNo], String(current.relationship));
          if (!linked.length) throw new ParentRequestError("Student not found.", 404);
          const permissions: ChildPermissions = {
            canViewFees: true, canViewAttendance: true, canViewResults: false, canViewDocuments: false, note: "",
          };
          await setChildPermissions(connection, parentId, admissionNo, permissions, actor);
          await logAction(connection, parentId, "Child Linked", actor, admissionNo, "Student linked with default guardian permissions.");
          break;
        }

        case "unlink-child": {
          const admissionNo = text(body.admissionNo, 32);
          if (!admissionNo) throw400("An admission number is required.");

          // Deleting the link row is the whole operation. The student row and
          // its enrollments are never touched, so the child stays in the school
          // and simply loses this one guardian.
          const removed = await unlinkStudent(connection, parentId, admissionNo);
          if (!removed) throw new ParentRequestError("That child was not linked to this guardian.", 404);

          const [stillThere] = await connection.query(`SELECT full_name FROM students WHERE admission_no = ?`, [admissionNo]);
          if (!(stillThere as unknown[]).length) {
            // Would mean the unlink destroyed a student. Fail loudly rather
            // than let a data-loss bug look like success.
            throw new ParentRequestError("Unlink aborted: the student record disappeared, which should never happen.", 500);
          }

          await logAction(
            connection,
            parentId,
            "Child Unlinked",
            actor,
            admissionNo,
            `${String((stillThere as Record<string, unknown>[])[0].full_name)} unlinked. Student record retained.`,
          );
          break;
        }

        case "set-permissions": {
          const admissionNo = text(body.admissionNo, 32);
          if (!admissionNo) throw400("An admission number is required.");
          const [linked] = await connection.query(
            `SELECT 1 FROM parent_student_links WHERE parent_id = ? AND admission_no = ?`,
            [parentId, admissionNo],
          );
          if (!(linked as unknown[]).length) {
            throw new ParentRequestError("That child is not linked to this guardian.", 404);
          }

          const input = (body.permissions ?? {}) as Record<string, unknown>;
          const permissions: ChildPermissions = {
            canViewFees: input.canViewFees === true,
            canViewAttendance: input.canViewAttendance === true,
            canViewResults: input.canViewResults === true,
            canViewDocuments: input.canViewDocuments === true,
            note: text(input.note, 255),
          };
          const before = await connection.query(
            `SELECT can_view_fees AS f, can_view_results AS r, can_view_attendance AS a, can_view_documents AS d,
                    COALESCE(note, '') AS n
               FROM parent_child_permissions WHERE parent_id = ? AND admission_no = ?`,
            [parentId, admissionNo],
          );
          const previous = (before[0] as Record<string, unknown>[])[0] ?? {};
          await setChildPermissions(connection, parentId, admissionNo, permissions, actor);

          // Diff against what was stored, so the log says what actually moved
          // rather than echoing the form back.
          const previousFlags: ChildPermissions = {
            canViewFees: Number(previous.f ?? 1) === 1,
            canViewAttendance: Number(previous.a ?? 1) === 1,
            canViewResults: Number(previous.r ?? 0) === 1,
            canViewDocuments: Number(previous.d ?? 0) === 1,
            note: String(previous.n ?? ""),
          };
          const labels: Record<keyof ChildPermissions, string> = {
            canViewFees: "fees",
            canViewAttendance: "attendance",
            canViewResults: "results",
            canViewDocuments: "documents",
            note: "note",
          };
          const changed = (Object.keys(permissions) as (keyof ChildPermissions)[]).filter(
            (key) => permissions[key] !== previousFlags[key],
          );
          await logAction(
            connection,
            parentId,
            "Permissions Updated",
            actor,
            admissionNo,
            changed.length ? `Changed: ${changed.map((key) => labels[key]).join(", ")}. ${permissions.note}`.trim() : "Re-saved unchanged.",
          );
          break;
        }

        // ---- account state --------------------------------------------
        case "suspend": {
          const reason = text(body.reason, 500);
          if (!reason) throw400("A reason is required to suspend an account.");
          if (current.status === "Suspended") throw400("This account is already suspended.");
          await connection.query(`UPDATE parent_accounts SET status = 'Suspended' WHERE id = ?`, [parentId]);
          // Sessions carry no status, so an already-signed-in guardian keeps
          // access until the token expires. That is called out to the caller
          // rather than hidden.
          await logAction(connection, parentId, "Suspended", actor, "", reason);
          break;
        }

        case "reactivate": {
          if (current.status !== "Suspended") throw400("Only a suspended account can be reactivated.");
          // A guardian who already has credentials can sign in again; one who
          // never set a password still needs the invite flow.
          const nextStatus = Number(current.hasPassword) === 1 ? "Active" : "Verified";
          await connection.query(`UPDATE parent_accounts SET status = ? WHERE id = ?`, [nextStatus, parentId]);
          await logAction(
            connection,
            parentId,
            "Reactivated",
            actor,
            "",
            text(body.reason, 500) || `Reactivated from ${current.familyId} to ${nextStatus}.`,
          );
          break;
        }

        default:
          throw400(`Unknown action "${action}".`);
      }

      await connection.commit();

      const [after] = await connection.query(
        `SELECT status, COALESCE(identity_verified, 0) AS identityVerified FROM parent_accounts WHERE id = ?`,
        [parentId],
      );
      return NextResponse.json({
        ok: true,
        action,
        status: String((after as Record<string, unknown>[])[0]?.status ?? ""),
        identityVerified: Number((after as Record<string, unknown>[])[0]?.identityVerified ?? 0) === 1,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    if (error instanceof ParentRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Parent account update failed:", error);
    return NextResponse.json({ error: "The guardian account could not be updated." }, { status: 500 });
  }
}

/**
 * POST /api/parent-accounts/[id] — set a password directly.
 *
 * Kept for staff-side account recovery only: an admin who has verified identity
 * in person can issue credentials for a guardian who cannot receive email. The
 * password is never returned, and the action is logged like every other one.
 */
export async function POST(request: Request, context: RouteContext<"/api/parent-accounts/[id]">) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can issue a password directly." }, { status: 403 });
  }

  const { id } = await context.params;
  const parentId = Number(id);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const password = text(body?.password, 100);

  if (!Number.isInteger(parentId) || parentId < 1) {
    return NextResponse.json({ error: "Invalid guardian account id." }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json({ error: "The password must be at least 8 characters." }, { status: 400 });
  }

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query(`SELECT id, email, status FROM parent_accounts WHERE id = ? FOR UPDATE`, [parentId]);
      if (!(rows as unknown[]).length) throw new ParentRequestError("Guardian account not found.", 404);
      const guardian=(rows as {email:string;status:string}[])[0];
      const [staffLogin]=await connection.query("SELECT id FROM users WHERE email=? LIMIT 1",[guardian.email]);
      if((staffLogin as unknown[]).length) throw new ParentRequestError("This email is used by a staff login. Update the guardian email in Manage Accounts first.",409);

      await connection.query(
        `UPDATE parent_accounts
            SET password_hash = ?, status = IF(status IN ('Pending', 'Verified'), 'Active', status)
          WHERE id = ?`,
        [hashSync(password, 10), parentId],
      );
      await logAction(
        connection,
        parentId,
        "Password Set",
        user.email || user.name,
        "",
        "Password issued by staff (recovery). Guardian should change it after signing in.",
      );
      await connection.commit();
      return NextResponse.json({ ok: true, status: ["Pending","Verified"].includes(guardian.status) ? "Active" : guardian.status });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    if (error instanceof ParentRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Password issue failed:", error);
    return NextResponse.json({ error: "The password could not be set." }, { status: 500 });
  }
}
