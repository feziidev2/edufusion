import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";

/**
 * Fee Structure, versioned (PRD: finance > fee structure).
 *
 *   "Campus/session/class*, applicable dates*, fee head lines*, amounts*,
 *    frequency*, due-day rule aur optional services define > version
 *    preview > approve/publish. Student admission par applicable version
 *    assign ho. Nayi rate future effective period par apply; past issued
 *    invoices unchanged. Individual override reason/approval ke saath."
 *
 * How that lives here:
 *
 *   - A version is a campus + session + class slab with head lines, an
 *     effective window and a due-day rule. It starts as a Draft.
 *   - Approve & publish installs the lines into fee_plans for the
 *     version's window, closing every plan row it overlaps. A month
 *     that was already billed is never touched, so past invoices keep
 *     their amounts.
 *   - Publishing refuses when it would overlap another published
 *     version of the same slab; retire takes a version's future rates
 *     out of billing.
 *   - A student assignment picks the published version whose window
 *     covers them today.
 *   - An override supersedes one head's amount for one student, needs a
 *     reason, and only reaches new bills once approved.
 */

const FREQUENCIES = ["Monthly", "One-Time", "Annual", "Term"];
const CHARGE_TYPE_BY_CATEGORY: Record<string, string> = {
  Tuition: "Tuition",
  Transport: "Transport",
  Admission: "Admission",
  Library: "Library",
  Examination: "Exam",
};

type VersionCore = RowDataPacket & {
  id: number;
  campus: string;
  session_name: string;
  class_name: string;
  version_no: number;
  effective_from: string;
  effective_to: string | null;
  default_due_day: number;
  status: string;
  supersedes_id: number | null;
};

class FeeStructureError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

async function versionTransaction<T>(work: (connection: PoolConnection) => Promise<T>) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function versionError(error: unknown) {
  if (error instanceof FeeStructureError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  if (["ER_DUP_ENTRY", "ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes((error as { code?: string })?.code ?? "")) {
    return NextResponse.json({ error: "Fee structures changed while you were saving. Refresh and try again." }, { status: 409 });
  }
  console.error("Fee structure write failed:", error);
  return NextResponse.json({ error: "The request could not be saved." }, { status: 500 });
}

function schoolToday() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
}

function parseDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1000-01-01") {
    throw new FeeStructureError("Enter a valid effective date.");
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new FeeStructureError("Enter a valid effective date.");
  }
  return value;
}

function dueDay(value: unknown, fallback: number | null) {
  if (value == null || value === "" || value === 0) return fallback;
  const day = Number(value);
  if (!Number.isInteger(day) || day < 1 || day > 28) {
    throw new FeeStructureError("Due days must be between 1 and 28.");
  }
  return day;
}

type FeeLine = {
  headCode: string;
  headName: string;
  amount: number;
  frequency: string;
  dueDay: number | null;
};

async function lockVersion(connection: PoolConnection, id: number) {
  if (!Number.isSafeInteger(id) || id < 1) throw new FeeStructureError("Choose a fee structure version.");
  const [rows] = await connection.query<VersionCore[]>(
    `SELECT id, campus, session_name, class_name, version_no, default_due_day, status, supersedes_id,
            DATE_FORMAT(effective_from, '%Y-%m-%d') AS effective_from,
            DATE_FORMAT(effective_to, '%Y-%m-%d') AS effective_to
       FROM fee_structure_versions WHERE id = ? FOR UPDATE`,
    [id],
  );
  if (!rows.length) throw new FeeStructureError("That version no longer exists.", 404);
  return rows[0];
}

async function saveLines(connection: PoolConnection, versionId: number, rawLines: unknown) {
  if (!Array.isArray(rawLines) || !rawLines.length) {
    throw new FeeStructureError("Add at least one fee head line.");
  }
  const [heads] = await connection.query<(RowDataPacket & { code: string; name: string })[]>(
    "SELECT code, name FROM fee_types",
  );
  const headNames = new Map(heads.map((head) => [head.code.toUpperCase(), head.name]));
  const seen = new Set<string>();
  const lines = rawLines.map((line) => {
    const code = text(line?.headCode, 30).toUpperCase();
    const name = headNames.get(code);
    const amount = round2(Number(line?.amount));
    if (!name) throw new FeeStructureError("Choose a valid fee head for each line.");
    if (seen.has(code)) throw new FeeStructureError(`The fee head ${name} appears twice.`, 409);
    seen.add(code);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 9999999999.99) {
      throw new FeeStructureError(`Enter a positive amount for ${name}.`);
    }
    if (!FREQUENCIES.includes(line.frequency)) throw new FeeStructureError(`Choose a valid frequency for ${name}.`);
    return [versionId, code, name, amount, line.frequency, dueDay(line.dueDay, null), Number(line.isOptional === true), seen.size - 1];
  });
  await connection.query("DELETE FROM fee_structure_lines WHERE version_id = ?", [versionId]);
  await connection.query(
    `INSERT INTO fee_structure_lines
       (version_id, head_code, head_name, amount, frequency, due_day, is_optional, sort_order)
     VALUES ?`,
    [lines],
  );
}

async function saveVersion(body: Record<string, unknown>, actor: string, draftId: number | null) {
  const from = parseDate(body.effectiveFrom);
  const to = body.effectiveTo ? parseDate(body.effectiveTo) : null;
  if (to && to < from) throw new FeeStructureError("The effective window ends before it starts.");
  const defaultDay = dueDay(body.defaultDueDay, 5);
  const notes = text(body.notes, 255);

  return versionTransaction(async (connection) => {
    const draft = draftId === null ? null : await lockVersion(connection, draftId);
    if (draft && draft.status !== "Draft") throw new FeeStructureError("Only drafts can be updated in place.", 409);
    const sourceId = draft ? draft.supersedes_id : body.supersedesId == null ? null : Number(body.supersedesId);
    const source = sourceId === null ? null : await lockVersion(connection, sourceId);
    if (source) {
      if (source.status !== "Published") throw new FeeStructureError("The original version must still be published.", 409);
      if (from < schoolToday() || from < source.effective_from) {
        throw new FeeStructureError("The revision must start today or later, on or after the original start date.");
      }
      if (!draft) {
        const [revisions] = await connection.query<RowDataPacket[]>(
          "SELECT id FROM fee_structure_versions WHERE supersedes_id = ?",
          [source.id],
        );
        if (revisions.length) throw new FeeStructureError("This version already has a revision. Open the revision to make further changes.", 409);
      }
    }
    if (draft) {
      await connection.query(
        `UPDATE fee_structure_versions
            SET effective_from = ?, effective_to = ?, default_due_day = ?, notes = ?, updated_by = ?
          WHERE id = ?`,
        [from, to, defaultDay, notes, actor, draft.id],
      );
      await saveLines(connection, draft.id, body.lines);
      return { id: draft.id, message: "Draft updated. Preview it before publishing." };
    }

    const campus = source?.campus ?? text(body.campus, 100);
    const session = source?.session_name ?? text(body.sessionName, 32);
    let className = source?.class_name ?? text(body.className, 60);
    if (!campus || !session || !className) throw new FeeStructureError("Campus, session and class are required.");
    if (!source) {
      const [classes] = await connection.query<(RowDataPacket & { name: string })[]>(
        "SELECT name FROM classes WHERE name = ? AND status = 'Active' AND archived_at IS NULL",
        [className],
      );
      if (!classes.length) throw new FeeStructureError("Choose an active class from the class list.");
      className = classes[0].name;
    }
    const [versions] = await connection.query<(RowDataPacket & { version_no: number })[]>(
      `SELECT version_no FROM fee_structure_versions
        WHERE campus = ? AND session_name = ? AND class_name = ?
        ORDER BY version_no DESC LIMIT 1 FOR UPDATE`,
      [campus, session, className],
    );
    const versionNo = (versions[0]?.version_no ?? 0) + 1;
    const [result] = await connection.query<ResultSetHeader>(
      `INSERT INTO fee_structure_versions
         (campus, session_name, class_name, version_no, effective_from, effective_to, default_due_day,
          notes, created_by, supersedes_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [campus, session, className, versionNo, from, to, defaultDay, notes, actor, sourceId],
    );
    await saveLines(connection, result.insertId, body.lines);
    return {
      id: result.insertId,
      message: `${className} v${versionNo} saved as a draft${source ? ` revision of v${source.version_no}` : ""}. Preview it before publishing.`,
    };
  });
}

function chargeTypeFor(category: string) {
  return CHARGE_TYPE_BY_CATEGORY[category] ?? "Other";
}

/** The published version whose window covers the date, for this slab. */
async function resolveApplicableVersion(connection: PoolConnection, campus: string, sessionName: string, className: string, onDate: string) {
  const [rows] = await connection.query(
    `SELECT id FROM fee_structure_versions
      WHERE campus = ? AND session_name = ? AND class_name = ?
        AND status = 'Published'
        AND effective_from <= ?
        AND (effective_to IS NULL OR effective_to >= ?)
      ORDER BY effective_from DESC, version_no DESC
      LIMIT 1 FOR UPDATE`,
    [campus, sessionName, className, onDate, onDate],
  );
  const hit = (rows as { id: number }[])[0];
  return hit ?? null;
}

/** Publish-time sync: this version's lines become the billing plans. */
async function installPlans(connection: PoolConnection, version: VersionCore, lines: FeeLine[], actor: string) {
  await connection.query(
    // plans that start before the version end the day before it
    `UPDATE fee_plans
        SET effective_to = DATE_SUB(?, INTERVAL 1 DAY)
      WHERE campus = ? AND session_name = ? AND class_name = ? AND is_active = 1 AND version_id IS NULL
        AND effective_from <= DATE_SUB(?, INTERVAL 1 DAY)
        AND (effective_to IS NULL OR effective_to >= ?)`,
    [version.effective_from, version.campus, version.session_name, version.class_name, version.effective_from, version.effective_from],
  );
  await connection.query(
    // plans that start on the window or inside it step aside
    `UPDATE fee_plans SET is_active = 0
      WHERE campus = ? AND session_name = ? AND class_name = ? AND is_active = 1 AND version_id IS NULL
        AND effective_from >= ? AND effective_from <= COALESCE(?, '9999-12-31')`,
    [version.campus, version.session_name, version.class_name, version.effective_from, version.effective_to],
  );

  for (const line of lines) {
    const [types] = await connection.query("SELECT category FROM fee_types WHERE code = ?", [line.headCode]);
    const type = (types as { category: string }[])[0] ?? { category: "Other" };
    await connection.query(
      `INSERT INTO fee_plans
         (campus, session_name, class_name, section_name, fee_head, charge_type, amount, frequency,
          effective_from, effective_to, due_day, version_id, is_active, created_by)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        version.campus,
        version.session_name,
        version.class_name,
        line.headName,
        chargeTypeFor(type.category),
        line.amount,
        line.frequency,
        version.effective_from,
        version.effective_to,
        line.dueDay || version.default_due_day,
        version.id,
        actor,
      ],
    );
  }
}

async function publishVersion(id: number, actor: string) {
  return versionTransaction(async (connection) => {
    const version = await lockVersion(connection, id);
    if (!["Draft", "Pending Approval"].includes(version.status)) {
      throw new FeeStructureError("Only an unpublished version can be approved.", 409);
    }
    const source = version.supersedes_id === null ? null : await lockVersion(connection, version.supersedes_id);
    if (source && (source.status !== "Published" || version.effective_from < schoolToday())) {
      throw new FeeStructureError("The original version must still be published and the revision must start today or later.", 409);
    }
    const [lines] = await connection.query<(RowDataPacket & FeeLine)[]>(
      `SELECT head_code AS headCode, head_name AS headName, amount, frequency, due_day AS dueDay
         FROM fee_structure_lines WHERE version_id = ? ORDER BY sort_order, id`,
      [id],
    );
    if (!lines.length) throw new FeeStructureError("Add at least one fee head before publishing.");

    const [overlaps] = await connection.query<(RowDataPacket & { version_no: number })[]>(
      `SELECT version_no FROM fee_structure_versions
        WHERE campus = ? AND session_name = ? AND class_name = ? AND status = 'Published' AND id <> ?
          AND effective_from <= COALESCE(?, '9999-12-31')
          AND (effective_to IS NULL OR effective_to >= ?)
        FOR UPDATE`,
      [version.campus, version.session_name, version.class_name, source?.id ?? id, version.effective_to, version.effective_from],
    );
    if (overlaps.length) {
      throw new FeeStructureError(`${version.class_name} v${overlaps[0].version_no} is already published over the same window.`, 409);
    }
    if (source) {
      if (version.effective_from === source.effective_from) {
        await connection.query("UPDATE fee_structure_versions SET status = 'Retired', retired_at = NOW(), updated_by = ? WHERE id = ?", [actor, source.id]);
        await connection.query("UPDATE fee_plans SET is_active = 0 WHERE version_id = ?", [source.id]);
      } else {
        const end = "LEAST(COALESCE(effective_to, '9999-12-31'), DATE_SUB(?, INTERVAL 1 DAY))";
        await connection.query(`UPDATE fee_structure_versions SET effective_to = ${end}, updated_by = ? WHERE id = ?`, [version.effective_from, actor, source.id]);
        await connection.query(
          `UPDATE fee_plans p JOIN fee_structure_versions v ON v.id = p.version_id
              SET p.is_active = IF(p.effective_from > v.effective_to, 0, p.is_active),
                  p.effective_to = IF(p.effective_from > v.effective_to, p.effective_to,
                                      LEAST(COALESCE(p.effective_to, '9999-12-31'), v.effective_to))
            WHERE p.version_id = ?`,
          [source.id],
        );
      }
      await connection.query(
        "UPDATE fee_structure_assignments SET version_id = ?, assigned_by = ?, assigned_at = NOW() WHERE version_id = ?",
        [id, actor, source.id],
      );
    }
    await installPlans(connection, version, lines, actor);
    await connection.query(
      `UPDATE fee_structure_versions
          SET status = 'Published', approved_at = NOW(), approved_by = ?, published_at = NOW(), published_by = ?
        WHERE id = ?`,
      [actor, actor, id],
    );
    return { message: `${version.class_name} v${version.version_no} approved and published. Rates apply from ${version.effective_from}.` };
  });
}

/** Versions, with lines, totals and how many students bill under them. */
async function loadVersions() {
  const [rows] = await db.query(
    `SELECT id, campus, session_name AS sessionName, class_name AS className, version_no AS versionNo,
            supersedes_id AS supersedesId,
            DATE_FORMAT(effective_from, '%Y-%m-%d') AS effectiveFrom,
            COALESCE(DATE_FORMAT(effective_to, '%Y-%m-%d'), '') AS effectiveTo,
            default_due_day AS defaultDueDay, status, COALESCE(notes, '') AS notes, is_demo AS isDemo,
            COALESCE(created_by, '') AS createdBy,
            COALESCE(DATE_FORMAT(approved_at, '%Y-%m-%d %H:%i'), '') AS approvedAt,
            COALESCE(DATE_FORMAT(published_at, '%Y-%m-%d %H:%i'), '') AS publishedAt
       FROM fee_structure_versions
      ORDER BY campus, class_name, version_no DESC`,
  );
  const versions = [];
  for (const row of rows as {
    id: number;
    campus: string;
    sessionName: string;
    className: string;
    versionNo: number;
    supersedesId: number | null;
    effectiveFrom: string;
    effectiveTo: string;
    defaultDueDay: number;
    status: string;
    notes: string;
    isDemo: number;
    createdBy: string;
    approvedAt: string;
    publishedAt: string;
  }[]) {
    const [lines] = await db.query(
      `SELECT id, head_code AS headCode, head_name AS headName, amount, frequency,
              COALESCE(due_day, 0) AS dueDay, is_optional AS isOptional
         FROM fee_structure_lines WHERE version_id = ? ORDER BY sort_order, id`,
      [row.id],
    );
    const lineRows = (lines as {
      id: number;
      headCode: string;
      headName: string;
      amount: string;
      frequency: string;
      dueDay: number;
      isOptional: number;
    }[]).map((line) => ({ ...line, amount: Number(line.amount), isOptional: Number(line.isOptional) === 1 }));
    const [assigned] = await db.query(
      "SELECT COUNT(*) AS n FROM fee_structure_assignments WHERE version_id = ?",
      [row.id],
    );
    versions.push({
      ...row,
      isDemo: Number(row.isDemo) === 1,
      lines: lineRows,
      monthlyTotal: round2(lineRows.filter((l) => l.frequency === "Monthly").reduce((sum, l) => sum + l.amount, 0)),
      oneTimeTotal: round2(lineRows.filter((l) => l.frequency !== "Monthly").reduce((sum, l) => sum + l.amount, 0)),
      assignedCount: Number((assigned as { n: number }[])[0]?.n ?? 0),
    });
  }
  return versions;
}

/** Students, with the version they bill under for a session. */
async function loadStudents(sessionName: string, campus: string) {
  const [rows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, s.grade AS className,
            s.section AS sectionName, s.campus, s.status,
            a.version_id AS versionId, v.version_no AS versionNo,
            v.class_name AS assignedClass, v.status AS versionStatus,
            DATE_FORMAT(v.effective_from, '%Y-%m-%d') AS effectiveFrom
       FROM students s
       LEFT JOIN fee_structure_assignments a ON a.admission_no = s.admission_no AND a.session_name = ?
       LEFT JOIN fee_structure_versions v ON v.id = a.version_id
       ${campus ? "WHERE s.campus = ? AND s.status = 'Active'" : "WHERE s.status = 'Active'"}
      ORDER BY s.grade, s.admission_no`,
    campus ? [sessionName, campus] : [sessionName],
  );
  return rows as {
    admissionNo: string;
    studentName: string;
    className: string;
    sectionName: string;
    campus: string;
    status: string;
    versionId: number | null;
    versionNo: number | null;
    assignedClass: string | null;
    versionStatus: string | null;
    effectiveFrom: string | null;
  }[];
}

async function loadOverrides() {
  const [rows] = await db.query(
    `SELECT o.id, o.admission_no AS admissionNo, s.full_name AS studentName,
            o.head_code AS headCode, o.head_name AS headName, o.amount, o.reason,
            o.status, o.is_demo AS isDemo, COALESCE(o.requested_by, '') AS requestedBy,
            COALESCE(DATE_FORMAT(o.approved_at, '%Y-%m-%d'), '') AS approvedAt
       FROM fee_structure_overrides o
       LEFT JOIN students s ON s.admission_no = o.admission_no
      ORDER BY FIELD(o.status, 'Pending Approval', 'Approved', 'Rejected'), o.created_at DESC`,
  );
  return (rows as { amount: string; isDemo: number }[]).map((row) => ({
    ...row,
    amount: Number(row.amount),
    isDemo: Number(row.isDemo) === 1,
  }));
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [versions, students, overrides, [classes]] = await Promise.all([
    loadVersions(),
    loadStudents("2026 - 2027", ""),
    loadOverrides(),
    db.query("SELECT id, name FROM classes WHERE status='Active' AND archived_at IS NULL ORDER BY id"),
  ]);
  return NextResponse.json({ versions, students, overrides, classes, today: schoolToday() });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20) || "version";

    if (kind === "version") {
      return NextResponse.json(await saveVersion(body, actor, null), { status: 201 });
    }

    /* ---------------- assignment of students ---------------- */
    if (kind === "assign") {
      const versionId = Number(body.versionId);
      const admissionNos = (Array.isArray(body.admissionNos) ? (body.admissionNos as unknown[]) : [])
        .map((value) => text(value, 32))
        .filter(Boolean);
      if (!versionId) return NextResponse.json({ error: "Choose the version to assign." }, { status: 400 });
      if (!admissionNos.length) return NextResponse.json({ error: "No student selected." }, { status: 400 });

      return await versionTransaction(async (connection) => {
        const version = await lockVersion(connection, versionId);
        if (version.status !== "Published") {
          throw new FeeStructureError("Only a published version can be assigned to students.");
        }
        const [revisions] = await connection.query<RowDataPacket[]>(
          "SELECT id FROM fee_structure_versions WHERE supersedes_id = ? AND status = 'Published'",
          [versionId],
        );
        if (revisions.length) throw new FeeStructureError("Assign students to the published revision.", 409);
        let assigned = 0;
        const unmatched: string[] = [];
        const today = schoolToday();
        for (const admissionNo of admissionNos) {
          const [studentResults] = await connection.query("SELECT grade, campus FROM students WHERE admission_no = ?", [admissionNo]);
          const student = (studentResults as { grade: string; campus: string }[])[0];
          if (!student) {
            unmatched.push(`${admissionNo} - no such student.`);
            continue;
          }
          // A selected version can start in the future. For another scope, use its current version.
          let applicable = version.id;
          if (version.campus !== student.campus || version.class_name !== student.grade) {
            const resolved = await resolveApplicableVersion(connection, student.campus, version.session_name, student.grade, today);
            applicable = resolved?.id ?? 0;
          }
          if (!applicable) {
            unmatched.push(`${admissionNo} - no published version for ${student.grade}.`);
            continue;
          }
          await connection.query(
            `INSERT INTO fee_structure_assignments (admission_no, campus, session_name, version_id, assigned_by)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE version_id = VALUES(version_id), campus = VALUES(campus), assigned_by = VALUES(assigned_by), assigned_at = NOW()`,
            [admissionNo, student.campus, version.session_name, applicable, actor],
          );
          assigned += 1;
        }
        if (unmatched.length) {
          return NextResponse.json(
            { assigned, unmatched, message: `${assigned} assigned. ${unmatched.length} could not resolve: ${unmatched.join(" ")}` },
            { status: 207 },
          );
        }
        return NextResponse.json({
          assigned,
          message: `${assigned} student(s) now bill under ${version.class_name} v${version.version_no}.`,
        });
      });
    }

    /* ---------------- an individual override ---------------- */
    if (kind === "override") {
      const admissionNo = text(body.admissionNo, 32);
      const headCode = text(body.headCode, 30).toUpperCase();
      const amount = round2(Number(body.amount) || 0);
      const reason = text(body.reason, 255);
      if (!admissionNo || !headCode) {
        return NextResponse.json({ error: "The student and the fee head are required." }, { status: 400 });
      }
      if (!reason) {
        return NextResponse.json({ error: "One line required: the PRD asks for a reason on every override." }, { status: 400 });
      }
      if (amount < 0) {
        return NextResponse.json({ error: "The override amount cannot be negative." }, { status: 400 });
      }
      const [studentResults] = await db.query("SELECT full_name FROM students WHERE admission_no = ?", [admissionNo]);
      if (!(studentResults as unknown[]).length) {
        return NextResponse.json({ error: `No student exists at ${admissionNo}.` }, { status: 404 });
      }
      const [headResults] = await db.query("SELECT name FROM fee_types WHERE code = ?", [headCode]);
      const headName = (headResults as { name: string }[])[0]?.name;
      if (!headName) {
        return NextResponse.json({ error: `No fee head carries the code ${headCode}.` }, { status: 404 });
      }
      await db.query(
        `INSERT INTO fee_structure_overrides (admission_no, head_code, head_name, amount, reason, status, requested_by)
         VALUES (?, ?, ?, ?, ?, 'Pending Approval', ?)`,
        [admissionNo, headCode, headName, amount, reason, actor],
      );
      return NextResponse.json({ message: `Override requested for ${headName} at ${amount}. It reaches new bills once approved.` });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (error) {
    return versionError(error);
  }
}

export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 30);
    const id = Number(body.id);

    if (kind === "version") {
      return NextResponse.json(await saveVersion(body, actor, id));
    }

    if (kind === "publish") {
      return NextResponse.json(await publishVersion(id, actor));
    }

    if (kind === "retire") {
      return await versionTransaction(async (connection) => {
        const version = await lockVersion(connection, id);
        if (version.status !== "Published") {
          throw new FeeStructureError("Only a published version can be retired.", 409);
        }
        await connection.query(
          "UPDATE fee_structure_versions SET status = 'Retired', retired_at = NOW(), updated_by = ? WHERE id = ?",
          [actor, id],
        );
        await connection.query("UPDATE fee_plans SET is_active = 0 WHERE version_id = ?", [id]);
        return NextResponse.json({
          message: `${version.class_name} v${version.version_no} retired; its rates are out of billing from now on.`,
        });
      });
    }
    /* ---------------- override decisions ---------------- */
    if (kind === "override-approve" || kind === "override-reject") {
      if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
      const [existing] = await db.query("SELECT admission_no FROM fee_structure_overrides WHERE id = ?", [id]);
      const override = (existing as { admission_no: string }[])[0];
      if (!override) return NextResponse.json({ error: "That override no longer exists." }, { status: 404 });
      if (kind === "override-approve") {
        await db.query(
          "UPDATE fee_structure_overrides SET status = 'Approved', approved_at = NOW(), approved_by = ?, decided_at = NOW() WHERE id = ?",
          [actor, id],
        );
        return NextResponse.json({ message: `Override approved. New bills of ${override.admission_no} carry the adjusted amount.` });
      }
      await db.query(
        "UPDATE fee_structure_overrides SET status = 'Rejected', decided_at = NOW() WHERE id = ?",
        [id],
      );
      return NextResponse.json({ message: "Override rejected; the standard amount stays." });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (error) {
    return versionError(error);
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const id = Number(new URL(request.url).searchParams.get("id"));
    return await versionTransaction(async (connection) => {
      const version = await lockVersion(connection, id);
      if (version.status !== "Draft") {
        throw new FeeStructureError("Only a draft version can be deleted.", 409);
      }
      await connection.query("DELETE FROM fee_structure_versions WHERE id = ?", [id]);
      return NextResponse.json({ message: `${version.class_name} v${version.version_no} draft deleted.` });
    });
  } catch (error) {
    return versionError(error);
  }
}
