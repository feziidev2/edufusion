import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { pickQuery, rawQuery } from "@/lib/query-params";
import {
  buildFamily,
  daysOverdue,
  isoDate,
  money,
  moneyText,
  text,
  type AdvanceSummary,
  type ChildSummary,
  type FamilySummary,
  type InvoiceRow,
} from "@/lib/dues-report";

/**
 * GET /api/dues-report
 *
 * ?families=1     family picker for staff
 * ?cutoff=&familyId=   the report for one family
 * ?cutoff=&campus=&class=   the report for a cohort
 * ?cutoff=&mine=1   the calling guardian's own family only
 *
 * The arithmetic lives in @/lib/dues-report and is stated once there. This
 * route only fetches and shapes.
 */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const scope = campusScope(request, "s.campus");

  // The query is read as a raw string and parsed with String operations only.
  // See src/lib/query-params.ts: in this environment both
  // searchParams.get(name) and reading a property off a returned object can
  // come back empty while the value is plainly present, which silently turns a
  // filter off instead of failing loudly.
  const query = rawQuery(request);

  const cutoff = isoDate(pickQuery(query, "cutoff")) || new Date().toISOString().slice(0, 10);
  const familyId = text(pickQuery(query, "familyId"), 20);
  const campus = text(pickQuery(query, "campus"), 100);
  const className = text(pickQuery(query, "className"), 60);
  const mine = pickQuery(query, "mine") === "1";
  // A bare request means the family picker, so the picker needs no flag and
  // cannot be switched off by a dropped query parameter.
  const wantsReport = familyId !== "" || campus !== "" || className !== "";

  try {
    // ---- guardian scope, before anything else -------------------------
    // A guardian may only ever see their own family. Without this the same
    // endpoint staff use would leak every family in the school, and the
    // picker below would hand them the list.
    if (mine || user.role === "parent") {
      const [own] = await db.query(
        `SELECT family_code FROM parent_accounts WHERE id = ?`,
        [user.id],
      );
      const ownFamily = (own as { family_code: string | null }[])[0]?.family_code ?? "";
      if (!ownFamily) {
        return NextResponse.json({ error: "Your account is not linked to a family." }, { status: 404 });
      }
      if (familyId && familyId !== ownFamily) {
        return NextResponse.json({ error: "You can only view your own family." }, { status: 403 });
      }
      return report({ familyId: ownFamily, cutoff, user, scopeSql: "", scopeValues: [] });
    }

    // ---- family picker (staff only) ------------------------------------
    if (!wantsReport) {
      const [rows] = await db.query(
        `SELECT p.family_code AS familyId,
                GROUP_CONCAT(DISTINCT p.full_name ORDER BY p.full_name SEPARATOR '; ') AS familyName,
                COUNT(DISTINCT p.id) AS guardianCount,
                COUNT(DISTINCT l.admission_no) AS childCount
           FROM parent_accounts p
           LEFT JOIN parent_student_links l ON l.parent_id = p.id
          WHERE p.family_code IS NOT NULL AND p.family_code <> ''
            ${scope.sql ? `AND EXISTS (SELECT 1 FROM students s WHERE s.admission_no = l.admission_no AND ${scope.sql})` : ""}
          GROUP BY p.family_code
          ORDER BY p.family_code`,
        scope.sql ? scope.values : [],
      );
      return NextResponse.json({ families: rows, needsScope: true });
    }

    if (familyId) {
      return report({ familyId, cutoff, user, scopeSql: scope.sql, scopeValues: scope.values });
    }

    if (!campus && !className) {
      return NextResponse.json({ error: "Pick a family, or filter by campus or class." }, { status: 400 });
    }

    // Cohort view: every family touching that campus/class.
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    if (scope.sql) {
      conditions.push(scope.sql);
      values.push(...scope.values);
    }
    if (campus) {
      conditions.push("s.campus = ?");
      values.push(campus);
    }
    if (className) {
      conditions.push("COALESCE(e.class_name, s.grade) = ?");
      values.push(className);
    }

    const [children] = await db.query(
      `SELECT DISTINCT s.admission_no AS admissionNo, s.full_name AS studentName,
              COALESCE(e.class_name, s.grade, '') AS className,
              COALESCE(e.section_name, s.section, '') AS sectionName
         FROM students s
         LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
         ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
        ORDER BY s.full_name`,
      values,
    );

    const families = await familiesFor(
      (children as unknown as { admissionNo: string }[]).map((row) => row.admissionNo),
      cutoff,
    );

    return NextResponse.json({
      cutoff,
      mode: "cohort",
      families,
      totals: grandTotals(families),
    });
  } catch (error) {
    console.error("Dues report failed:", error);
    return NextResponse.json({ error: "The dues report could not be generated." }, { status: 500 });
  }
}

/** Single-family report. */
async function report(input: {
  familyId: string;
  cutoff: string;
  user: { email: string; name: string };
  scopeSql: string;
  scopeValues: (string | number)[];
}) {
  const [guardians] = await db.query(
    `SELECT id, full_name AS fullName, email FROM parent_accounts WHERE family_code = ? ORDER BY full_name`,
    [input.familyId],
  );
  if (!(guardians as unknown[]).length) {
    return NextResponse.json({ error: "No guardian accounts under that family." }, { status: 404 });
  }

  const admissionNos = await admissionNosFor([input.familyId], input.scopeSql, input.scopeValues);
  if (!admissionNos.length) {
    return NextResponse.json(
      { error: "That family has no children on record, so there is nothing to report.", cutoff: input.cutoff, families: [] },
      { status: 200 },
    );
  }

  const [children, advances] = await Promise.all([
    childSummaries(admissionNos, input.cutoff),
    advanceSummaries(admissionNos, input.cutoff),
  ]);

  const family = buildFamily({
    familyId: input.familyId,
    familyName: (guardians as { fullName: string }[]).map((g) => g.fullName).join(" / ") || input.familyId,
    guardians: (guardians as { fullName: string; email: string }[]).map((g) => `${g.fullName} (${g.email})`),
    children,
    advances,
  });

  return NextResponse.json({
    cutoff: input.cutoff,
    mode: "family",
    families: [family],
    totals: grandTotals([family]),
    /** Convenience for the print header and for the parent view. */
    notice:
      "Unapplied advance is shown as credit held by the school. It is NOT deducted from the outstanding dues above.",
  });
}

/** Families built for an explicit list of children. */
async function familiesFor(
  admissionNos: string[],
  cutoff: string,
): Promise<FamilySummary[]> {
  if (!admissionNos.length) return [];

  const [children, advances] = await Promise.all([
    childSummaries(admissionNos, cutoff),
    advanceSummaries(admissionNos, cutoff),
  ]);

  // Family code per child, so siblings land on the same report.
  const [linkRows] = await db.query(
    `SELECT l.admission_no AS admissionNo, p.family_code AS familyCode, p.full_name AS guardianName, p.email
       FROM parent_student_links l
       JOIN parent_accounts p ON p.id = l.parent_id
      WHERE l.admission_no IN (${admissionNos.map(() => "?").join(",")})
      ORDER BY p.full_name`,
    admissionNos,
  );
  const links = linkRows as unknown as {
    admissionNo: string; familyCode: string | null; guardianName: string; email: string;
  }[];

  const byFamily = new Map<string, { guardians: Set<string>; children: string[] }>();
  for (const link of links) {
    const key = link.familyCode || `UNLINKED-${link.admissionNo}`;
    const entry = byFamily.get(key) ?? { guardians: new Set<string>(), children: [] };
    entry.guardians.add(`${link.guardianName} (${link.email})`);
    if (!entry.children.includes(link.admissionNo)) entry.children.push(link.admissionNo);
    byFamily.set(key, entry);
  }

  // A child with no guardian account still belongs in the cohort report, under
  // an obvious marker rather than being dropped.
  const covered = new Set(links.map((l) => l.admissionNo));
  for (const admissionNo of admissionNos) {
    if (covered.has(admissionNo)) continue;
    const entry = byFamily.get(`UNLINKED-${admissionNo}`) ?? { guardians: new Set<string>(), children: [] };
    entry.guardians.add("No guardian account on file");
    entry.children.push(admissionNo);
    byFamily.set(`UNLINKED-${admissionNo}`, entry);
  }

  const families: FamilySummary[] = [];
  for (const [key, entry] of byFamily) {
    families.push(buildFamily({
      familyId: key,
      familyName: [...entry.guardians].join(" / "),
      guardians: [...entry.guardians],
      children: children.filter((child) => entry.children.includes(child.admissionNo)),
      advances: advances.filter((advance) => entry.children.includes(advance.admissionNo)),
    }));
  }
  return families.sort((a, b) => a.familyId.localeCompare(b.familyId));
}

/** Per-child invoice rollup at the cut-off. */
async function childSummaries(admissionNos: string[], cutoff: string): Promise<ChildSummary[]> {
  const [rows] = await db.query(
    `SELECT i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
            COALESCE(i.class_name, '') AS className, COALESCE(i.session_name, '') AS sessionName,
            COALESCE(i.campus, '') AS campus,
            DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate,
            COALESCE(DATE_FORMAT(i.due_date, '%Y-%m-%d'), '') AS dueDate,
            i.total, i.paid_amount AS paid, i.status,
            COALESCE((
              SELECT SUM(a.amount) FROM fee_advance_allocations a
               JOIN fee_advances ad ON ad.id = a.advance_id
              WHERE a.invoice_id = i.id AND ad.status = 'Active'
            ), 0) AS advanceApplied
       FROM fee_invoices i
      WHERE i.admission_no IN (${admissionNos.map(() => "?").join(",")})
        AND i.status <> 'Void'
        -- Cut-off: only bills issued on or before it are part of the statement.
        AND DATE(i.issue_date) <= ?
      ORDER BY i.issue_date, i.invoice_no`,
    [...admissionNos, cutoff],
  );

  const [studentRows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName,
            COALESCE(e.class_name, s.grade, '') AS className,
            COALESCE(e.section_name, s.section, '') AS sectionName
       FROM students s
       LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
      WHERE s.admission_no IN (${admissionNos.map(() => "?").join(",")})`,
    admissionNos,
  );

  const invoicesByStudent = new Map<string, InvoiceRow[]>();
  for (const row of rows as Record<string, unknown>[]) {
    const admissionNo = String(row.admissionNo ?? "");
    const total = money(row.total);
    const paid = money(row.paid);
    const dueDate = String(row.dueDate ?? "");
    const invoice: InvoiceRow = {
      invoiceNo: String(row.invoiceNo ?? ""),
      admissionNo,
      studentName: String(row.studentName ?? ""),
      className: String(row.className ?? ""),
      sessionName: String(row.sessionName ?? ""),
      campus: String(row.campus ?? ""),
      issueDate: String(row.issueDate ?? ""),
      dueDate,
      total,
      paid,
      // The single subtraction. advanceApplied is shown for information only,
      // because it is already inside `paid`.
      balance: money(total - paid),
      advanceApplied: money(row.advanceApplied),
      daysOverdue: daysOverdue(dueDate, cutoff),
      status: String(row.status ?? ""),
    };
    invoicesByStudent.set(admissionNo, [...(invoicesByStudent.get(admissionNo) ?? []), invoice]);
  }

  return (studentRows as Record<string, unknown>[]).map((student) => {
    const admissionNo = String(student.admissionNo ?? "");
    const invoices = invoicesByStudent.get(admissionNo) ?? [];
    return {
      admissionNo,
      studentName: String(student.studentName ?? ""),
      className: String(student.className ?? ""),
      sectionName: String(student.sectionName ?? ""),
      invoices,
      invoiceTotal: money(invoices.reduce((sum, invoice) => sum + invoice.total, 0)),
      paidTotal: money(invoices.reduce((sum, invoice) => sum + invoice.paid, 0)),
      balanceTotal: money(invoices.reduce((sum, invoice) => sum + invoice.balance, 0)),
      advanceHeld: 0,
    };
  });
}

/**
 * Advances with their applied and unapplied halves.
 *
 * `allocated` is summed from the allocation rows, never from a counter column,
 * so the split cannot disagree with the invoices it was applied to.
 */
async function advanceSummaries(admissionNos: string[], cutoff: string): Promise<AdvanceSummary[]> {
  const [rows] = await db.query(
    `SELECT ad.id, ad.admission_no AS admissionNo,
            COALESCE(s.full_name, '') AS studentName,
            ad.amount, ad.method, COALESCE(ad.reference, '') AS reference,
            COALESCE(ad.refunded_amount, 0) AS refunded,
            DATE_FORMAT(ad.received_at, '%Y-%m-%d') AS receivedAt,
            COALESCE((
              SELECT SUM(al.amount) FROM fee_advance_allocations al
               WHERE al.advance_id = ad.id
            ), 0) AS allocated
       FROM fee_advances ad
       LEFT JOIN students s ON s.admission_no = ad.admission_no
      WHERE ad.admission_no IN (${admissionNos.map(() => "?").join(",")})
        AND ad.status = 'Active'
        AND DATE(ad.received_at) <= ?
      ORDER BY ad.received_at`,
    [...admissionNos, cutoff],
  );

  return (rows as Record<string, unknown>[]).map((row) => {
    const amount = money(row.amount);
    const allocated = money(row.allocated);
    const refunded = money(row.refunded);
    return {
      id: Number(row.id),
      admissionNo: String(row.admissionNo ?? ""),
      studentName: String(row.studentName ?? ""),
      amount,
      allocated,
      // Clamped: an over-allocated advance reports zero unapplied rather than
      // a negative credit that would look like money owed to the family.
      unapplied: money(Math.max(0, amount - allocated - refunded)),
      method: String(row.method ?? ""),
      receivedAt: String(row.receivedAt ?? ""),
      reference: String(row.reference ?? ""),
      overAllocated: allocated > amount,
    };
  });
}

async function admissionNosFor(familyIds: string[], scopeSql: string, scopeValues: (string | number)[]) {
  const conditions: string[] = ["p.family_code IN (?)"];
  const values: (string | number)[] = [familyIds as unknown as string];
  if (scopeSql) {
    conditions.push(`EXISTS (SELECT 1 FROM students s WHERE s.admission_no = l.admission_no AND ${scopeSql})`);
    values.push(...scopeValues);
  }
  const [rows] = await db.query(
    `SELECT DISTINCT l.admission_no AS admissionNo
       FROM parent_student_links l
       JOIN parent_accounts p ON p.id = l.parent_id
      WHERE ${conditions.join(" AND ")}`,
    values,
  );
  return (rows as { admissionNo: string }[]).map((row) => row.admissionNo);
}

/**
 * POST /api/dues-report
 *
 * body: { action: "record-advance" | "allocate-advance" | "reverse-advance", ... }
 *
 * Recording and allocating exist so the unapplied figure on the report is
 * produced by real movements rather than by someone typing a number.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role === "parent") {
    return NextResponse.json({ error: "Only staff can record or allocate advances." }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid payload." }, { status: 400 });

  const action = text(body.action, 20);
  const actor = user.email || user.name;

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      if (action === "record-advance") {
        const admissionNo = text(body.admissionNo, 32);
        const amount = money(body.amount);
        if (!admissionNo) throw new DuesError("A student is required.", 400);
        if (amount <= 0) throw new DuesError("The advance amount must be greater than zero.", 400);

        const [student] = await connection.query(`SELECT admission_no FROM students WHERE admission_no = ?`, [admissionNo]);
        if (!(student as unknown[]).length) throw new DuesError("Student not found.", 404);

        const [insert] = await connection.query(
          `INSERT INTO fee_advances (admission_no, amount, method, reference, received_by, received_at, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            admissionNo, amount.toFixed(2),
            text(body.method, 20) || "Cash",
            text(body.reference, 80), actor,
            text(body.receivedAt, 19).replace("T", " ") || new Date().toISOString().slice(0, 19).replace("T", " "),
            text(body.notes, 255),
          ],
        );
        await connection.commit();
        return NextResponse.json({ ok: true, id: Number((insert as { insertId?: number }).insertId), amount: moneyText(amount) }, { status: 201 });
      }

      if (action === "allocate-advance") {
        const advanceId = Number(body.advanceId);
        const invoiceId = Number(body.invoiceId);
        const amount = money(body.amount);
        if (!Number.isInteger(advanceId) || !Number.isInteger(invoiceId)) {
          throw new DuesError("An advance and an invoice are required.", 400);
        }
        if (amount <= 0) throw new DuesError("The amount to apply must be greater than zero.", 400);

        // Both rows are locked, so two staff applying the same advance at once
        // cannot both succeed — the second one waits and then sees the real
        // remaining balance.
        const [advances] = await connection.query(
          `SELECT id, amount, admission_no, status, COALESCE(refunded_amount, 0) AS refunded
              FROM fee_advances WHERE id = ? FOR UPDATE`,
          [advanceId],
        );
        if (!(advances as unknown[]).length) throw new DuesError("Advance not found.", 404);
        const advance = (advances as Record<string, unknown>[])[0];
        if (advance.status !== "Active") throw new DuesError("That advance has been reversed.", 409);

        const [invoices] = await connection.query(
          `SELECT id, invoice_no, admission_no, total, paid_amount AS paid, status FROM fee_invoices WHERE id = ? FOR UPDATE`,
          [invoiceId],
        );
        if (!(invoices as unknown[]).length) throw new DuesError("Invoice not found.", 404);
        const invoice = (invoices as Record<string, unknown>[])[0];
        if (invoice.status === "Void") throw new DuesError("That invoice is void.", 409);
        if (String(invoice.admission_no) !== String(advance.admission_no)) {
          throw new DuesError("That advance belongs to a different child.", 400);
        }

        const [allocatedRows] = await connection.query(
          `SELECT COALESCE(SUM(amount), 0) AS allocated FROM fee_advance_allocations WHERE advance_id = ?`,
          [advanceId],
        );
        const alreadyAllocated = money((allocatedRows as Record<string, unknown>[])[0]?.allocated);
        // refunds take their share out first: a refunded rupee never
        // becomes spendable credit again
        const remaining = money(money(advance.amount) - alreadyAllocated - money(advance.refunded));
        if (amount > remaining) {
          throw new DuesError(
            `Only ${moneyText(remaining)} of this advance is still unapplied. Allocating ${moneyText(amount)} would subtract it twice.`,
            409,
          );
        }

        const invoiceBalance = money(money(invoice.total) - money(invoice.paid));
        if (amount > invoiceBalance) {
          throw new DuesError(
            `That invoice only has ${moneyText(invoiceBalance)} outstanding. Applying more would push the balance negative.`,
            409,
          );
        }

        await connection.query(
          `INSERT INTO fee_advance_allocations (advance_id, invoice_id, amount, allocated_by, allocated_at, note)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE amount = VALUES(amount), allocated_by = VALUES(allocated_by), allocated_at = VALUES(allocated_at)`,
          [advanceId, invoiceId, amount.toFixed(2), actor, new Date().toISOString().slice(0, 19).replace("T", " "), text(body.note, 255)],
        );
        // paid_amount is the running total the report reads, so the invoice is
        // marked paid here and nowhere else.
        const newPaid = money(money(invoice.paid) + amount);
        await connection.query(
          `UPDATE fee_invoices SET paid_amount = ? WHERE id = ?`,
          [newPaid.toFixed(2), invoiceId],
        );
        await connection.query(
          `UPDATE fee_invoices SET status = ? WHERE id = ?`,
          [newPaid >= money(invoice.total) ? "Paid" : "Partially Paid", invoiceId],
        );
        await connection.commit();

        return NextResponse.json({
          ok: true,
          invoiceNo: invoice.invoice_no,
          applied: moneyText(amount),
          unappliedNow: moneyText(remaining - amount),
          note: `Applied ${moneyText(amount)} of the advance to ${invoice.invoice_no}. It is no longer unapplied, and the invoice is not reduced a second time.`,
        });
      }

      if (action === "reverse-advance") {
        const advanceId = Number(body.advanceId);
        const reason = text(body.reason, 255);
        if (!Number.isInteger(advanceId)) throw new DuesError("An advance is required.", 400);
        if (!reason) throw new DuesError("A reason is required to reverse an advance.", 400);

        const [allocated] = await connection.query(
          `SELECT COALESCE(SUM(amount), 0) AS allocated FROM fee_advance_allocations WHERE advance_id = ?`,
          [advanceId],
        );
        const [refundedRows] = await connection.query(
          `SELECT COALESCE(refunded_amount, 0) AS refunded FROM fee_advances WHERE id = ?`,
          [advanceId],
        );
        if (money((allocated as Record<string, unknown>[])[0]?.allocated) > 0) {
          throw new DuesError(
            "This advance is already applied to an invoice. Remove the allocation first, otherwise the invoice would keep the credit while the report says it was returned.",
            409,
          );
        }
        if (money((refundedRows as Record<string, unknown>[])[0]?.refunded) > 0) {
          throw new DuesError(
            "This advance has already been partly refunded. Reversing the receipt would leave the refund paid out with no receipt behind it.",
            409,
          );
        }

        await connection.query(
          `UPDATE fee_advances SET status = 'Reversed', reversed_at = NOW(), reversed_by = ?, reversal_reason = ? WHERE id = ?`,
          [actor, reason, advanceId],
        );
        await connection.commit();
        return NextResponse.json({ ok: true, status: "Reversed" });
      }

      throw new DuesError(`Unknown action "${action}".`, 400);
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    if (error instanceof DuesError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Dues report action failed:", error);
    return NextResponse.json({ error: "The action could not be completed." }, { status: 500 });
  }
}

function grandTotals(families: FamilySummary[]) {
  return {
    familyCount: families.length,
    invoiceTotal: money(families.reduce((sum, family) => sum + family.invoiceTotal, 0)),
    paidTotal: money(families.reduce((sum, family) => sum + family.paidTotal, 0)),
    balanceTotal: money(families.reduce((sum, family) => sum + family.balanceTotal, 0)),
    advanceHeld: money(families.reduce((sum, family) => sum + family.advanceHeld, 0)),
    overdueAmount: money(families.reduce((sum, family) => sum + family.overdueAmount, 0)),
  };
}

class DuesError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "DuesError";
  }
}