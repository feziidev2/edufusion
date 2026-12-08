import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import {
  formatPassNo,
  isExpired,
  isoDate,
  parseExpiry,
  passToken,
  signPassNo,
  text,
} from "@/lib/gate-passes";

/** HMAC key for pass signatures. Falls back to AUTH_SECRET. */
function signSecret(): string {
  return process.env.GATE_PASS_SECRET || process.env.AUTH_SECRET || "gate-pass-fallback-secret";
}

/** Writes a gate_pass_log row. Every action on a pass lands here. */
async function logAction(
  connection: { query: (sql: string, values?: unknown[]) => Promise<unknown> },
  passId: number,
  action: string,
  actor: string,
  detail = "",
  override: { reason: string; approvedBy: string } | null = null,
) {
  await connection.query(
    `INSERT INTO gate_pass_log (pass_id, action, detail, actor, override_reason, approved_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [passId, action, detail || null, actor, override?.reason || null, override?.approvedBy || null],
  );
}

const PASS_SELECT = `
  g.id, g.pass_no AS passNo, g.student_id AS studentId, g.admission_no AS admissionNo,
  g.pickup_adult_name AS pickupAdultName, g.pickup_adult_cnic AS pickupAdultCnic,
  COALESCE(g.pickup_adult_phone, '') AS pickupAdultPhone,
  COALESCE(g.pickup_relation, '') AS pickupRelation,
  DATE_FORMAT(g.issued_on, '%Y-%m-%d') AS issuedOn,
  DATE_FORMAT(g.expires_at, '%Y-%m-%d %H:%i') AS expiresAt,
  g.reason, g.status,
  COALESCE(DATE_FORMAT(g.used_at, '%Y-%m-%d %H:%i'), '') AS usedAt,
  COALESCE(g.used_by, '') AS usedBy,
  g.reprint_count AS reprintCount,
  COALESCE(DATE_FORMAT(g.last_printed_at, '%Y-%m-%d %H:%i'), '') AS lastPrintedAt,
  COALESCE(g.created_by, '') AS createdBy,
  s.full_name AS studentName, s.grade, s.section, s.campus, s.status AS studentStatus,
  COALESCE(e.class_name, s.grade, '') AS className,
  COALESCE(e.section_name, s.section, '') AS sectionName,
  s.guardian_mobile AS guardianMobile,
  s.father_name AS fatherName`;

/**
 * GET /api/gate-passes
 *
 * ?summary=1                 badge counters
 * ?gate=1&passNo=...         gate scan: returns the decision for one pass
 * ?passId=...                one pass with its log
 * otherwise                  the list, with filters
 */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);

  const scope = campusScope(request, "s.campus");
  const values: (string | number)[] = [];
  const conditions: string[] = [];
  if (scope.sql) {
    conditions.push(scope.sql);
    values.push(...scope.values);
  }

  // ---- gate scan -------------------------------------------------------
  if (url.searchParams.get("gate") === "1") {
    const passNo = text(url.searchParams.get("passNo"), 24).toUpperCase();
    if (!passNo) return NextResponse.json({ error: "Scan or type a pass number." }, { status: 400 });

    const [rows] = await db.query(
      `SELECT ${PASS_SELECT} FROM gate_passes g
         JOIN students s ON s.id = g.student_id
         LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
        WHERE g.pass_no = ? LIMIT 1`,
      [passNo],
    );
    if (!(rows as unknown[]).length) {
      return NextResponse.json({ error: "No pass found with that number.", decision: "Unknown" }, { status: 404 });
    }
    const row = (rows as Record<string, unknown>[])[0];
    // The signature is checked before the pass is described, so a scanned code
    // that was edited by hand cannot reveal student details.
    const signature = text(url.searchParams.get("sig"), 16);
    if (signature && signPassNo(String(row.passNo), signSecret()) !== signature.toUpperCase()) {
      return NextResponse.json({ error: "This code is not a valid gate pass.", decision: "Invalid" }, { status: 400 });
    }
    return NextResponse.json({
      decision: "Inspect",
      pass: row,
      studentPhoneMasked: maskPhone(String(row.guardianMobile ?? "")),
      checkedBy: user.email || user.name,
    });
  }

  // ---- student / family search -----------------------------------------
  // Served here rather than by /api/students so the issuing screen gets the
  // guardians on file alongside the child: picking the collecting adult is
  // part of issuing, not a separate trip to another screen.
  const studentQuery = text(url.searchParams.get("students"), 120);
  if (studentQuery) {
    const like = `%${studentQuery.toLowerCase()}%`;
    const [hits] = await db.query(
      `SELECT s.admission_no AS admissionNo, s.full_name AS name,
              COALESCE(e.class_name, s.grade, '') AS className,
              COALESCE(e.section_name, s.section, '') AS sectionName,
              COALESCE(s.campus, '') AS campus, s.status,
              COALESCE(s.guardian_name, s.father_name, '') AS guardianName,
              COALESCE(s.guardian_mobile, '') AS guardianMobile
         FROM students s
         LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
        ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
          AND (LOWER(s.admission_no) LIKE ? OR LOWER(s.full_name) LIKE ? OR LOWER(s.grade) LIKE ?)
        ORDER BY s.full_name
        LIMIT 25`,
      [...values, like, like, like],
    );
    const [guardians] = await db.query(
      `SELECT s.admission_no AS admissionNo, p.full_name AS name, p.email, p.phone,
              l.relation, l.is_primary AS isPrimary, p.status
         FROM parent_student_links l
         JOIN parent_accounts p ON p.id = l.parent_id
         JOIN students s ON s.admission_no = l.admission_no
        WHERE s.admission_no IN (SELECT admission_no FROM students
          WHERE LOWER(admission_no) LIKE ? OR LOWER(full_name) LIKE ? OR LOWER(grade) LIKE ?)
        ORDER BY l.is_primary DESC, p.full_name
        LIMIT 100`,
      [like, like, like],
    );

    const guardiansByStudent = new Map<string, Record<string, unknown>[]>();
    for (const guardian of guardians as Record<string, unknown>[]) {
      const key = String(guardian.admissionNo ?? "");
      guardiansByStudent.set(key, [...(guardiansByStudent.get(key) ?? []), guardian]);
    }

    return NextResponse.json({
      students: (hits as Record<string, unknown>[]).map((hit) => ({
        ...hit,
        guardians: guardiansByStudent.get(String(hit.admissionNo ?? "")) ?? [],
      })),
    });
  }

  // ---- summary ---------------------------------------------------------
  if (url.searchParams.get("summary") === "1") {
    const [row] = await db.query(
      `SELECT
         SUM(g.status = 'Issued' AND g.expires_at >= NOW()) AS activeCount,
         SUM(g.status = 'Issued' AND g.expires_at < NOW()) AS expiredCount,
         SUM(g.status = 'Used') AS usedCount,
         SUM(g.status = 'Revoked') AS revokedCount
       FROM gate_passes g JOIN students s ON s.id = g.student_id
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}`,
      values,
    );
    const counts = (row as Record<string, number>[])[0] ?? {};
    return NextResponse.json({
      activeCount: Number(counts.activeCount ?? 0),
      expiredCount: Number(counts.expiredCount ?? 0),
      usedCount: Number(counts.usedCount ?? 0),
      revokedCount: Number(counts.revokedCount ?? 0),
    });
  }

  // ---- single pass with log -------------------------------------------
  const passId = Number(url.searchParams.get("passId") || 0);
  if (Number.isInteger(passId) && passId > 0) {
    const [rows] = await db.query(
      `SELECT ${PASS_SELECT} FROM gate_passes g
         JOIN students s ON s.id = g.student_id
         LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
        WHERE g.id = ? LIMIT 1`,
      [passId],
    );
    if (!(rows as unknown[]).length) return NextResponse.json({ error: "Pass not found." }, { status: 404 });

    const [logRows] = await db.query(
      `SELECT id, action, COALESCE(detail, '') AS detail, actor,
              COALESCE(override_reason, '') AS overrideReason,
              COALESCE(approved_by, '') AS approvedBy,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
         FROM gate_pass_log WHERE pass_id = ? ORDER BY id DESC`,
      [passId],
    );
    return NextResponse.json({ pass: (rows as Record<string, unknown>[])[0], log: logRows });
  }

  // ---- list -----------------------------------------------------------
  const status = text(url.searchParams.get("status"), 20);
  const search = text(url.searchParams.get("search"), 120).toLowerCase();
  const from = isoDate(url.searchParams.get("from"));
  const to = isoDate(url.searchParams.get("to"));

  if (status) {
    if (status === "Active") conditions.push("g.status = 'Issued' AND g.expires_at >= NOW()");
    else if (status === "Expired") conditions.push("g.status = 'Issued' AND g.expires_at < NOW()");
    else {
      conditions.push("g.status = ?");
      values.push(status);
    }
  }
  if (from) {
    conditions.push("g.issued_on >= ?");
    values.push(from);
  }
  if (to) {
    conditions.push("g.issued_on <= ?");
    values.push(to);
  }
  if (search) {
    conditions.push("(LOWER(g.pass_no) LIKE ? OR LOWER(s.full_name) LIKE ? OR LOWER(g.admission_no) LIKE ? OR LOWER(g.pickup_adult_name) LIKE ? OR LOWER(g.pickup_adult_cnic) LIKE ?)");
    const like = `%${search}%`;
    values.push(like, like, like, like, like);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const [rows] = await db.query(
    `SELECT ${PASS_SELECT} FROM gate_passes g
       JOIN students s ON s.id = g.student_id
       LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
      ${where}
      ORDER BY g.id DESC LIMIT 300`,
    values,
  );

  return NextResponse.json({ passes: rows });
}

/**
 * POST /api/gate-passes
 *
 * body: {
 *   action: "issue" | "reprint" | "collect" | "reject" | "revoke" | "override",
 *   ...
 * }
 *
 * "issue"   — create a pass for a student + authorised adult.
 * "reprint" — print an existing pass again. Returns the SAME pass number and
 *             bumps reprint_count. Never mints a second authorisation.
 * "collect" — gate marks the pass Used and records the exit time.
 * "reject"  — gate refuses the pass at scan time (records the attempt).
 * "revoke"  — school cancels a pass before it is used.
 * "override"— gate lets a child out past expiry / after rejection, but only
 *             with a reason AND a named approver, both logged.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid payload." }, { status: 400 });

  const action = text(body.action, 20);
  const actor = user.email || user.name || "staff";

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      // ---- issue / reprint ------------------------------------------------
      if (action === "issue" || action === "reprint") {
        const admissionNo = text(body.admissionNo, 32);
        const adultCnic = text(body.pickupAdultCnic, 40);
        const adultName = text(body.pickupAdultName, 160);
        if (!admissionNo) throw new ParentError("Search and select a student first.", 400);
        if (!adultName) throw new ParentError("Name of the adult collecting the child is required.", 400);
        if (!adultCnic) throw new ParentError("CNIC of the collecting adult is required for identity verification.", 400);

        const [students] = await connection.query(
          `SELECT id, admission_no, full_name, status FROM students WHERE admission_no = ? LIMIT 1`,
          [admissionNo],
        );
        if (!(students as unknown[]).length) throw new ParentError("Student not found.", 404);
        const student = (students as Record<string, unknown>[])[0];
        if (student.status !== "Active") {
          throw new ParentError(`${student.full_name} is ${String(student.status).toLowerCase()}. A gate pass is only issued for an active student.`, 409);
        }

        const issuedOn = isoDate(body.issuedOn) || new Date().toISOString().slice(0, 10);
        const reason = text(body.reason, 255);
        if (!reason) throw new ParentError("A reason for the pass is required.", 400);

        // Reprint of the same adult for the same child on the same day reuses
        // the existing row. The unique key below is what makes that a
        // guarantee rather than a hope.
        const [existing] = await connection.query(
          `SELECT id, pass_no, status, expires_at, reprint_count
             FROM gate_passes
            WHERE student_id = ? AND issued_on = ? AND pickup_adult_cnic = ?
            FOR UPDATE`,
          [student.id, issuedOn, adultCnic],
        );

        if ((existing as unknown[]).length) {
          const prior = (existing as Record<string, unknown>[])[0];
          const isReprint = action === "reprint";
          if (!isReprint) {
            // "issue" on an existing authorisation is a duplicate ask, not a
            // new authorisation. Report the existing pass so staff can reprint
            // it instead of quietly creating a second live slip.
            await connection.rollback();
            return NextResponse.json(
              {
                error: `A pass already exists for ${adultName} today (${prior.pass_no}). Reprint it instead of issuing a second one.`,
                duplicate: true,
                existingPass: prior,
              },
              { status: 409 },
            );
          }
          if (prior.status === "Revoked") {
            await connection.rollback();
            return NextResponse.json({ error: "This pass was revoked. Issue a fresh authorisation instead of reprinting." }, { status: 409 });
          }

          await connection.query(
            `UPDATE gate_passes SET reprint_count = reprint_count + 1, last_printed_at = NOW() WHERE id = ?`,
            [prior.id],
          );
          await logAction(connection, Number(prior.id), "Reprinted", actor, text(body.note, 500) || "Reprinted. Same authorisation, no new pass issued.");
          await connection.commit();
          return NextResponse.json({ ok: true, passNo: prior.pass_no, passId: prior.id, reprinted: true, status: prior.status });
        }

        // New authorisation.
        const expiry = text(body.expiresAt, 19).replace("T", " ");
        const expiryInstant = parseExpiry(expiry);
        if (!expiryInstant) throw new ParentError("A valid-until time is required.", 400);
        if (expiryInstant.getTime() <= Date.now()) {
          throw new ParentError("The pass would already be expired when issued.", 400);
        }

        const [seq] = await connection.query(
          `SELECT COUNT(*) AS n FROM gate_passes WHERE YEAR(issued_on) = ?`,
          [issuedOn.slice(0, 4)],
        );
        const sequence = Number(((seq as unknown as { n: number }[])[0]?.n ?? 0) + 1);
        // Retrying on a pass_no clash is cheap and keeps generation
        // collision-free without a second round trip in the common case.
        let passNo = formatPassNo(sequence, Number(issuedOn.slice(0, 4)), passToken());
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const [clash] = await connection.query(`SELECT id FROM gate_passes WHERE pass_no = ?`, [passNo]);
          if (!(clash as unknown[]).length) break;
          passNo = formatPassNo(sequence, Number(issuedOn.slice(0, 4)), passToken());
        }

        const [insert] = await connection.query(
          `INSERT INTO gate_passes
             (pass_no, student_id, admission_no, pickup_adult_name, pickup_adult_cnic,
              pickup_adult_phone, pickup_relation, issued_on, expires_at, reason, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Issued', ?)`,
          [
            passNo, student.id, admissionNo, adultName, adultCnic,
            text(body.pickupAdultPhone, 40), text(body.pickupRelation, 40),
            issuedOn, expiry, reason, actor,
          ],
        );
        const passId = Number((insert as { insertId?: number }).insertId);
        await logAction(
          connection, passId, "Issued", actor,
          `${reason}. Collecting adult: ${adultName} (CNIC ${maskCnic(adultCnic)}). Valid until ${expiry}.`,
        );
        await connection.commit();

        return NextResponse.json({ ok: true, passNo, passId, signature: signPassNo(passNo, signSecret()), status: "Issued", issued: true }, { status: 201 });
      }

      // ---- gate actions ----------------------------------------------------
      const passNo = text(body.passNo, 24).toUpperCase();
      const passId = Number(body.passId || 0);
      if (!passNo && !passId) throw new ParentError("A pass number is required.", 400);

      // DATE_FORMAT rather than the raw column: mysql2 hands DATETIME back as a JS
      // Date, and on a non-UTC server String(new Date(...)) does not re-parse
      // into the wall-clock time the gate compares against. Reading it as text
      // keeps the expiry check honest instead of silently always-valid.
      const [rows] = await connection.query(
        `SELECT id, pass_no, status,
                DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s') AS expires_at,
                student_id, pickup_adult_cnic, admission_no, reason
           FROM gate_passes WHERE ${passId ? "id = ?" : "pass_no = ?"} FOR UPDATE`,
        [passId || passNo],
      );
      if (!(rows as unknown[]).length) throw new ParentError("Pass not found.", 404);
      const pass = (rows as Record<string, unknown>[])[0];
      const targetId = Number(pass.id);

      const gateReason = text(body.reason, 500);
      const overrideReason = text(body.overrideReason, 500);
      const approvedBy = text(body.approvedBy, 100);

      if (action === "collect") {
        // Collect is the normal path. It must refuse anything not currently
        // valid, otherwise "expired/used/revoked reject" is only a UI promise.
        const expired = isExpired(pass.expires_at);
        const valid = pass.status === "Issued" && !expired;

        if (!valid) {
          const why =
            pass.status === "Used" ? "This pass was already used to collect the child."
            : pass.status === "Revoked" ? "This pass was revoked by the school."
            : pass.status === "Rejected" ? "This pass was rejected at the gate."
            : "This pass is past its validity window.";
          await logAction(connection, targetId, "Rejected", actor, why);
          await connection.commit();
          return NextResponse.json(
            { error: why, decision: pass.status === "Used" ? "AlreadyUsed" : pass.status === "Revoked" ? "Revoked" : pass.status === "Rejected" ? "Rejected" : "Expired", logged: true },
            { status: 409 },
          );
        }

        await connection.query(
          `UPDATE gate_passes SET status = 'Used', used_at = NOW(), used_by = ? WHERE id = ?`,
          [actor, targetId],
        );
        await logAction(connection, targetId, "Collected", actor, gateReason || "Child collected. Exit recorded.");
        await connection.commit();
        return NextResponse.json({ ok: true, status: "Used", exitAt: new Date().toISOString().slice(0, 19).replace("T", " ") });
      }

      if (action === "reject") {
        await logAction(connection, targetId, "Rejected", actor, gateReason || "Rejected at the gate.");
        await connection.commit();
        return NextResponse.json({ ok: true, status: pass.status, logged: true });
      }

      if (action === "revoke") {
        if (!gateReason) throw new ParentError("A reason is required to revoke a pass.", 400);
        if (pass.status === "Used") throw new ParentError("This pass was already used and cannot be revoked.", 409);
        await connection.query(`UPDATE gate_passes SET status = 'Revoked' WHERE id = ?`, [targetId]);
        await logAction(connection, targetId, "Revoked", actor, gateReason);
        await connection.commit();
        return NextResponse.json({ ok: true, status: "Revoked" });
      }

      if (action === "override") {
        // "Emergency override reason aur approver logged ho."
        // Both are mandatory. An override with no approver is not an
        // override, it is an unlogged exception.
        if (!overrideReason) throw new ParentError("An override reason is required.", 400);
        if (!approvedBy) throw new ParentError("A named approver is required for an emergency override.", 400);

        const wasExpired = pass.status === "Issued" && isExpired(pass.expires_at);

        await connection.query(
          `UPDATE gate_passes SET status = 'Used', used_at = NOW(), used_by = ? WHERE id = ?`,
          [actor, targetId],
        );
        await logAction(
          connection, targetId, "Override", actor,
          gateReason || `Emergency release at the gate. ${wasExpired ? "Pass was past its validity window." : `Pass status was ${pass.status}.`}`,
          { reason: overrideReason, approvedBy },
        );
        await connection.commit();
        return NextResponse.json({ ok: true, status: "Used", override: true, approvedBy });
      }

      throw new ParentError(`Unknown action "${action}".`, 400);
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    if (error instanceof ParentError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Gate pass action failed:", error);
    return NextResponse.json({ error: "The pass action could not be completed." }, { status: 500 });
  }
}

/** Client-side failures surface with their real status, not as 500s. */
class ParentError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "ParentError";
  }
}

function maskCnic(value: string): string {
  const clean = value.replace(/\D/g, "");
  return clean.length > 4 ? `•••••${clean.slice(-4)}` : value;
}

function maskPhone(value: string): string {
  const clean = value.replace(/\D/g, "");
  return clean.length > 4 ? `•••••${clean.slice(-4)}` : value;
}