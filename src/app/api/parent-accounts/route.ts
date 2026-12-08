import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import {
  DEFAULT_PERMISSIONS,
  EMAIL_PATTERN,
  PARENT_STATUSES,
  RELATIONSHIPS,
  admissionList,
  linkStudents,
  logAction,
  nextFamilyId,
  readPermissions,
  setChildPermissions,
  text,
  type ChildPermissions,
  type ParentAccount,
  type ParentChild,
} from "@/lib/parent-accounts";

const PARENT_SELECT = `
  p.id,
  COALESCE(p.family_code, '') AS familyId,
  p.full_name AS fullName,
  COALESCE(p.email, '') AS email,
  COALESCE(p.phone, '') AS phone,
  COALESCE(p.cnic, '') AS cnic,
  COALESCE(p.occupation, '') AS occupation,
  COALESCE(p.address, '') AS address,
  p.relationship,
  p.status,
  COALESCE(p.identity_verified, 0) AS identityVerified,
  COALESCE(DATE_FORMAT(p.verified_at, '%Y-%m-%d %H:%i'), '') AS verifiedAt,
  COALESCE(DATE_FORMAT(p.invited_at, '%Y-%m-%d %H:%i'), '') AS invitedAt,
  COALESCE(DATE_FORMAT(p.last_login_at, '%Y-%m-%d %H:%i'), '') AS lastLoginAt,
  DATE_FORMAT(p.created_at, '%Y-%m-%d') AS createdAt`;

/** GET /api/parent-accounts: guardian accounts with children and permissions. */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const scope = campusScope(request, "s.campus");
    const where: string[] = [];
    const values: (string | number)[] = [];

    // A guardian may only ever see children at campuses they are assigned to.
    // Without the scope restriction this endpoint leaks the whole school.
    if (scope.sql) {
      where.push(`EXISTS (SELECT 1 FROM students s WHERE s.admission_no = l.admission_no AND ${scope.sql})`);
      values.push(...scope.values);
    }

    const [rawParents] = await db.query(
      `SELECT ${PARENT_SELECT}
         FROM parent_accounts p
         LEFT JOIN parent_student_links l ON l.parent_id = p.id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        GROUP BY p.id
        ORDER BY p.status = 'Active' DESC, p.full_name`,
      values,
    );

    const parents = (rawParents as unknown as Record<string, unknown>[]);

    const ids = parents.map((row) => Number(row.id));
    // One query for every child of every listed guardian, so the grid does not
    // fan out into N+1 as the school grows.
    const [childRows, permRows] = ids.length
      ? await Promise.all([
          db.query(
            `SELECT l.parent_id AS parentId, l.admission_no AS admissionNo, l.relation, l.is_primary AS isPrimary,
                    s.full_name AS name, s.campus, COALESCE(e.class_name, s.grade, '') AS grade,
                    COALESCE(e.section_name, s.section, '') AS section, s.status,
                    COALESCE(s.profile_photo, '') AS profilePhoto
               FROM parent_student_links l
               JOIN students s ON s.admission_no = l.admission_no
               LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
              WHERE l.parent_id IN (${ids.map(() => "?").join(",")})
              ORDER BY s.full_name`,
            ids,
          ),
          db.query(
            `SELECT parent_id AS parentId, admission_no AS admissionNo, can_view_fees AS can_view_fees,
                    can_view_results AS can_view_results, can_view_attendance AS can_view_attendance,
                    can_view_documents AS can_view_documents, note AS perm_note
               FROM parent_child_permissions
              WHERE parent_id IN (${ids.map(() => "?").join(",")})`,
            ids,
          ),
        ])
      : [[], []];

    const permissionByChild = new Map<string, Record<string, unknown>>();
    for (const row of permRows[0] as Record<string, unknown>[]) {
      permissionByChild.set(`${row.parentId}|${row.admissionNo}`, row);
    }

    const childrenByParent = new Map<number, ParentChild[]>();
    for (const row of childRows[0] as Record<string, unknown>[]) {
      const parentId = Number(row.parentId);
      const list = childrenByParent.get(parentId) ?? [];
      list.push({
        admissionNo: String(row.admissionNo ?? ""),
        name: String(row.name ?? ""),
        campus: String(row.campus ?? ""),
        grade: String(row.grade ?? ""),
        section: String(row.section ?? ""),
        status: String(row.status ?? ""),
        relation: String(row.relation ?? ""),
        isPrimary: Number(row.isPrimary) === 1,
        profilePhoto: String(row.profilePhoto ?? ""),
        permissions: readPermissions(permissionByChild.get(`${parentId}|${row.admissionNo}`) ?? {}),
      });
      childrenByParent.set(parentId, list);
    }

    const accounts: ParentAccount[] = parents.map((row) => {
      const id = Number(row.id);
      const { identityVerified, ...rest } = row;
      return {
        ...(rest as unknown as Omit<ParentAccount, "id" | "children" | "identityVerified">),
        id,
        identityVerified: Number(identityVerified) === 1,
        children: childrenByParent.get(id) ?? [],
      } as ParentAccount;
    });

    return NextResponse.json({ accounts, relationships: RELATIONSHIPS, statuses: PARENT_STATUSES });
  } catch (error) {
    console.error("Parent accounts list failed:", error);
    return NextResponse.json({ error: "Parent accounts could not be loaded." }, { status: 500 });
  }
}

type PostBody = {
  fullName: string;
  relationship: string;
  email: string;
  phone: string;
  cnic?: string;
  occupation?: string;
  address?: string;
  familyId?: string;
  children: string[];
  permissions?: Record<string, Partial<ChildPermissions>>;
  /** When true, a second guardian joins the given family instead of starting one. */
  linkToFamily: boolean;
};

function readPermissionsMap(raw: unknown): Record<string, ChildPermissions> {
  const map: Record<string, ChildPermissions> = {};
  if (!raw || typeof raw !== "object") return map;
  for (const [admissionNo, value] of Object.entries(raw as Record<string, unknown>)) {
    const input = (value ?? {}) as Record<string, unknown>;
    map[text(admissionNo, 32)] = {
      canViewFees: input.canViewFees !== false,
      canViewAttendance: input.canViewAttendance !== false,
      canViewResults: input.canViewResults === true,
      canViewDocuments: input.canViewDocuments === true,
      note: text(input.note, 255),
    };
  }
  return map;
}

/**
 * POST /api/parent-accounts: create a guardian, or link one into an existing
 * family.
 *
 * No password is created here. The account starts at `Pending` with no
 * credentials; access only begins after an invite is accepted (see
 * /api/parent-invite/[token]). Two guardians of the same family therefore
 * never share a credential.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as PostBody | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const fullName = text(body.fullName, 160);
  const relationship = text(body.relationship, 20);
  const email = text(body.email, 150).toLowerCase();
  const phone = text(body.phone, 40);
  const children = admissionList(body.children);
  const linkToFamily = body.linkToFamily === true;
  if (linkToFamily && !text(body.familyId, 20)) {
    return NextResponse.json({ error: "Select an existing family." }, { status: 400 });
  }

  // The three fields the spec marks required.
  if (!fullName) return NextResponse.json({ error: "Account holder name is required." }, { status: 400 });
  if (!RELATIONSHIPS.includes(relationship)) {
    return NextResponse.json({ error: "Relationship is required." }, { status: 400 });
  }
  if (!phone) return NextResponse.json({ error: "Mobile number is required." }, { status: 400 });
  if (!EMAIL_PATTERN.test(email)) {
    return NextResponse.json({ error: "A valid email address is required - it is the login." }, { status: 400 });
  }

  const permissions = readPermissionsMap(body.permissions);

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      const [existingEmail] = await connection.query(`SELECT id, full_name FROM parent_accounts WHERE email = ?`, [email]);
      if ((existingEmail as unknown[]).length) {
        // Rolling back rather than throwing keeps the transaction clean.
        await connection.rollback();
        return NextResponse.json(
          { error: "That email already has an account. Use \"Link to existing family\" or open the existing guardian." },
          { status: 409 },
        );
      }

      let familyId = text(body.familyId, 20);
      if (linkToFamily && familyId) {
        const [family] = await connection.query(`SELECT id FROM parent_accounts WHERE family_code = ? LIMIT 1`, [familyId]);
        if (!(family as unknown[]).length) {
          await connection.rollback();
          return NextResponse.json({ error: `Family ${familyId} was not found.` }, { status: 404 });
        }
      } else {
        familyId = await nextFamilyId(connection);
      }

      // `Pending` = invite not yet accepted. No password_hash is written, so
      // there is no credential to leak or share.
      const [insert] = await connection.query(
        `INSERT INTO parent_accounts
           (family_code, full_name, email, phone, cnic, occupation, address, relationship, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
        [familyId, fullName, email, phone, text(body.cnic, 40), text(body.occupation, 160), text(body.address, 255), relationship],
      );
      const parentId = Number((insert as { insertId?: number }).insertId);

      const linked = await linkStudents(connection, parentId, children, relationship);
      for (const admissionNo of linked) {
        await setChildPermissions(
          connection,
          parentId,
          admissionNo,
          permissions[admissionNo] ?? DEFAULT_PERMISSIONS,
          user.email ?? user.name ?? "system",
        );
      }

      await logAction(
        connection,
        parentId,
        "Created",
        user.email ?? user.name ?? "system",
        "",
        linked.length
          ? `Family ${familyId}, ${relationship}. Linked ${linked.length} child(ren): ${linked.join(", ")}`
          : `Family ${familyId}, ${relationship}. No children linked yet.`,
      );

      await connection.commit();
      return NextResponse.json({ id: parentId, familyId, linked, status: "Pending" }, { status: 201 });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Parent account creation failed:", error);
    return NextResponse.json({ error: "The guardian account could not be created." }, { status: 500 });
  }
}
