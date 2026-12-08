import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Salary & Loan Management > Loan Management (PRD).
 *
 *   "Employee, request amount, purpose, issue date, repayment start,
 *    installment amount/count, terms aur attachment > request >
 *    approval > actual disbursement record > employee loan balance
 *    create. Payroll monthly installment allocate kare, remaining
 *    principal reduce ho. Skip/extra repayment/prepayment separately
 *    approved. Employee exit par settlement preview; outstanding
 *    balance disappear na ho."
 *
 * Contract:
 *  - A loan is REQUESTED, then APPROVED, then DISBURSED (the moment
 *    the balance is created). It is never auto-paid on request.
 *  - The running principal/repaid/remaining lives on the loan row and
 *    is never deleted - a closed/settled loan keeps its history.
 *  - Installments, skips, extras and prepayments are separate
 *    repayment rows that must be APPROVED before they post and touch
 *    the balance.
 *  - Employee exit produces a SETTLEMENT PREVIEW (read-only) and a
 *    settlement record; the outstanding balance never disappears
 *    silently.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const status = text(url.searchParams.get("status"), 20);
  const staffId = Number(url.searchParams.get("staffId"));
  const loanId = Number(url.searchParams.get("loanId"));
  const settlementPreview = url.searchParams.get("settlementPreview") === "1";
  const exitDate = text(url.searchParams.get("exitDate"), 10) || new Date().toISOString().slice(0, 10);

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    if (settlementPreview) {
      if (!staffId) return NextResponse.json({ error: "No employee selected." }, { status: 400 });
      const [loans, staffRows] = await Promise.all([
        q(
          `SELECT id, amount, principal, disbursed_amount, repaid_amount, remaining_amount, status, purpose, issue_date
             FROM loan_requests WHERE staff_id = ? AND status IN ('Disbursed','Active')`,
          [staffId],
        ),
        q("SELECT id, first_name, last_name, employee_id, department_id, campus, status FROM staff WHERE id = ?", [staffId]),
      ]) as [Record<string, unknown>[], Record<string, unknown>[]];
      const staff = staffRows[0];
      const outstanding = round2(loans.reduce((a: number, l: Record<string, unknown>) => a + Number(l.remaining_amount), 0));
      return NextResponse.json({
        staff: staff
          ? { id: Number(staff.id), name: `${staff.first_name} ${staff.last_name}`.trim(), employeeId: String(staff.employee_id), campus: String(staff.campus), status: String(staff.status) }
          : null,
        exitDate,
        loans: loans.map((l: Record<string, unknown>) => ({
          id: Number(l.id),
          amount: round2(Number(l.amount) || 0),
          principal: round2(Number(l.principal) || 0),
          disbursed: round2(Number(l.disbursed_amount) || 0),
          repaid: round2(Number(l.repaid_amount) || 0),
          remaining: round2(Number(l.remaining_amount) || 0),
          status: String(l.status),
          purpose: String(l.purpose),
          issueDate: String(l.issueDateFmt || l.issue_date).slice(0, 10),
        })),
        outstanding,
        userRole: user.role,
      });
    }

    const where: string[] = [];
    const params: unknown[] = [];
    if (status) { where.push("lr.status = ?"); params.push(status); }
    if (staffId) { where.push("lr.staff_id = ?"); params.push(staffId); }

    const [loans, repayments, staffRows, settlements] = (await Promise.all([
      q(
        `SELECT lr.*, DATE_FORMAT(lr.issue_date, '%Y-%m-%d') AS issueDateFmt,
                (SELECT COUNT(*) FROM loan_repayments r WHERE r.loan_id = lr.id) AS repaymentCount
           FROM loan_requests lr
          ${where.length ? "WHERE " + where.join(" AND ") : ""}
          ORDER BY lr.created_at DESC, lr.id DESC`,
        params,
      ),
      q(
        `SELECT r.*, DATE_FORMAT(r.repayment_date, '%Y-%m-%d') AS repaymentDateFmt, l.employee_name, l.amount AS loanAmount
           FROM loan_repayments r JOIN loan_requests l ON l.id = r.loan_id
          ${loanId ? "WHERE r.loan_id = ?" : staffId ? "WHERE r.staff_id = ?" : ""}
          ORDER BY r.repayment_date DESC, r.id DESC`,
        loanId ? [loanId] : staffId ? [staffId] : [],
      ),
      q("SELECT id, employee_id, first_name, last_name, department_id, campus, status FROM staff WHERE status IN ('Active','Probation') ORDER BY first_name, last_name"),
      q(
        `SELECT s.*, DATE_FORMAT(s.exit_date, '%Y-%m-%d') AS exitDateFmt, st.first_name, st.last_name, st.employee_id
           FROM loan_settlements s JOIN staff st ON st.id = s.staff_id
          ORDER BY s.created_at DESC LIMIT 50`,
      ),
    ])) as [Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[]];

    const departments = (await q("SELECT id, name, code FROM departments WHERE status = 'Active' ORDER BY name")) as Record<string, unknown>[];

    return NextResponse.json({
      loans: loans.map((l) => ({
        id: Number(l.id),
        staffId: Number(l.staff_id),
        employeeId: String(l.employee_id),
        employeeName: String(l.employee_name),
        department: String(l.department),
        campus: String(l.campus),
        amount: round2(Number(l.amount) || 0),
        purpose: String(l.purpose),
        issueDate: String(l.issueDateFmt || l.issue_date).slice(0, 10),
        repaymentStart: String(l.repayment_start),
        installmentAmount: round2(Number(l.installment_amount) || 0),
        installmentCount: Number(l.installment_count) || 0,
        terms: String(l.terms || ""),
        attachmentName: String(l.attachment_name || ""),
        status: String(l.status),
        approvedBy: l.approved_by ? String(l.approved_by) : "",
        approvedAt: l.approved_at ? String(l.approved_at) : "",
        rejectionReason: String(l.rejection_reason || ""),
        disbursedBy: l.disbursed_by ? String(l.disbursed_by) : "",
        disbursedAt: l.disbursed_at ? String(l.disbursed_at) : "",
        disbursementReference: String(l.disbursement_reference || ""),
        principal: round2(Number(l.principal) || 0),
        disbursedAmount: round2(Number(l.disbursed_amount) || 0),
        repaidAmount: round2(Number(l.repaid_amount) || 0),
        remainingAmount: round2(Number(l.remaining_amount) || 0),
        repaymentCount: Number(l.repaymentCount) || 0,
        createdBy: String(l.created_by || ""),
        createdAt: String(l.created_at || ""),
      })),
      repayments: repayments.map((r) => ({
        id: Number(r.id),
        loanId: Number(r.loan_id),
        staffId: Number(r.staff_id),
        employeeName: String(r.employee_name),
        loanAmount: round2(Number(r.loanAmount) || 0),
        amount: round2(Number(r.amount) || 0),
        repaymentDate: String(r.repaymentDateFmt || r.repayment_date).slice(0, 10),
        repaymentType: String(r.repayment_type),
        status: String(r.status),
        approvedBy: r.approved_by ? String(r.approved_by) : "",
        approvedAt: r.approved_at ? String(r.approved_at) : "",
        note: String(r.note || ""),
        createdBy: String(r.created_by || ""),
        createdAt: String(r.created_at || ""),
      })),
      options: {
        staff: staffRows.map((s) => ({
          id: Number(s.id),
          employeeId: String(s.employee_id),
          name: `${s.first_name} ${s.last_name}`.trim(),
          campus: String(s.campus),
          status: String(s.status),
        })),
        departments: departments.map((d: Record<string, unknown>) => ({ id: Number(d.id), name: String(d.name), code: String(d.code || "") })),
        campuses: ["Main Campus"],
      },
      settlements: settlements.map((s) => ({
        id: Number(s.id),
        staffId: Number(s.staff_id),
        employeeName: `${s.first_name} ${s.last_name}`.trim(),
        employeeId: String(s.employee_id),
        exitDate: String(s.exitDateFmt || s.exit_date).slice(0, 10),
        outstanding: round2(Number(s.outstanding) || 0),
        settlementAmount: round2(Number(s.settlement_amount) || 0),
        note: String(s.note || ""),
        createdAt: String(s.created_at || ""),
      })),
      counters: {
        total: loans.length,
        requested: loans.filter((l) => String(l.status) === "Requested").length,
        approved: loans.filter((l) => String(l.status) === "Approved").length,
        active: loans.filter((l) => String(l.status) === "Disbursed" || String(l.status) === "Active").length,
        closed: loans.filter((l) => String(l.status) === "Closed" || String(l.status) === "Settled").length,
        rejected: loans.filter((l) => String(l.status) === "Rejected").length,
        outstandingTotal: round2(loans.filter((l) => String(l.status) === "Disbursed" || String(l.status) === "Active").reduce((a, l) => a + Number(l.remaining_amount), 0)),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("loan management GET failed", err);
    return NextResponse.json({ error: "The loan management screen could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);

    /* --------------------------- request --------------------------- */
    if (kind === "request") {
      const staffId = Number(body.staffId);
      const amount = round2(Number(body.amount) || 0);
      const purpose = text(body.purpose, 255);
      const issueDate = text(body.issueDate, 10) || new Date().toISOString().slice(0, 10);
      const repaymentStart = text(body.repaymentStart, 7);
      const installmentAmount = round2(Number(body.installmentAmount) || 0);
      const installmentCount = Number(body.installmentCount) || 0;
      const terms = text(body.terms, 500);
      const attachmentName = text(body.attachmentName, 160);
      const attachmentUrl = text(body.attachmentUrl, 255);
      if (!staffId) return NextResponse.json({ error: "Choose the employee." }, { status: 400 });
      if (!(amount > 0)) return NextResponse.json({ error: "The request amount must be greater than zero." }, { status: 400 });
      if (!purpose) return NextResponse.json({ error: "The purpose is required." }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) return NextResponse.json({ error: "The issue date is required." }, { status: 400 });
      if (!/^\d{4}-\d{2}$/.test(repaymentStart)) return NextResponse.json({ error: "The repayment start month is required (YYYY-MM)." }, { status: 400 });
      if (!(installmentAmount > 0)) return NextResponse.json({ error: "The installment amount must be greater than zero." }, { status: 400 });
      if (!(installmentCount > 0)) return NextResponse.json({ error: "The installment count must be greater than zero." }, { status: 400 });

      const [staffRows] = await db.query("SELECT id, employee_id, first_name, last_name, department_id, campus FROM staff WHERE id = ?", [staffId]);
      const staff = (staffRows as { id: number; employee_id: string; first_name: string; last_name: string; department_id: number | null; campus: string }[])[0];
      if (!staff) return NextResponse.json({ error: "That employee does not exist." }, { status: 404 });
      const [deptRows] = staff.department_id
        ? await db.query("SELECT name FROM departments WHERE id = ?", [staff.department_id])
        : [[]];
      const department = (deptRows as { name: string }[])[0]?.name || "";

      const [result] = await db.query(
        `INSERT INTO loan_requests
           (staff_id, employee_id, employee_name, department, campus, amount, purpose, issue_date,
            repayment_start, installment_amount, installment_count, terms, attachment_name, attachment_url,
            status, principal, remaining_amount, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Requested', ?, ?, ?)`,
        [
          staffId, staff.employee_id, `${staff.first_name} ${staff.last_name}`.trim(), department, staff.campus,
          amount, purpose, issueDate, repaymentStart, installmentAmount, installmentCount, terms, attachmentName, attachmentUrl,
          amount, amount, actor,
        ],
      );
      return NextResponse.json({
        message: `Loan request of PKR ${amount.toFixed(2)} submitted for ${staff.first_name} ${staff.last_name} - approval pending.`,
        id: Number((result as { insertId: number }).insertId),
      });
    }

    /* --------------------------- approve --------------------------- */
    if (kind === "approve") {
      const loanId = Number(body.loanId);
      if (!loanId) return NextResponse.json({ error: "No loan selected." }, { status: 400 });
      const [rows] = await db.query("SELECT id, status, employee_name, amount FROM loan_requests WHERE id = ?", [loanId]);
      const loan = (rows as { id: number; status: string; employee_name: string; amount: string }[])[0];
      if (!loan) return NextResponse.json({ error: "That loan no longer exists." }, { status: 404 });
      if (loan.status !== "Requested") {
        return NextResponse.json({ error: `Only a Requested loan can be approved - this one is ${loan.status}.` }, { status: 409 });
      }
      await db.query(
        "UPDATE loan_requests SET status = 'Approved', approved_by = ?, approved_at = NOW() WHERE id = ?",
        [actor, loanId],
      );
      return NextResponse.json({ message: `Loan for ${loan.employee_name} APPROVED - disbursement pending.` });
    }

    /* --------------------------- reject --------------------------- */
    if (kind === "reject") {
      const loanId = Number(body.loanId);
      const reason = text(body.reason, 255);
      if (!loanId) return NextResponse.json({ error: "No loan selected." }, { status: 400 });
      if (!reason) return NextResponse.json({ error: "A rejection reason is required." }, { status: 400 });
      const [rows] = await db.query("SELECT id, status, employee_name FROM loan_requests WHERE id = ?", [loanId]);
      const loan = (rows as { id: number; status: string; employee_name: string }[])[0];
      if (!loan) return NextResponse.json({ error: "That loan no longer exists." }, { status: 404 });
      if (loan.status !== "Requested" && loan.status !== "Approved") {
        return NextResponse.json({ error: `This loan cannot be rejected in its current state (${loan.status}).` }, { status: 409 });
      }
      await db.query(
        "UPDATE loan_requests SET status = 'Rejected', rejection_reason = ? WHERE id = ?",
        [reason, loanId],
      );
      return NextResponse.json({ message: `Loan for ${loan.employee_name} rejected: ${reason}` });
    }

    /* ------------------------- disburse ------------------------- */
    if (kind === "disburse") {
      const loanId = Number(body.loanId);
      const disbursementDate = text(body.disbursementDate, 10) || new Date().toISOString().slice(0, 10);
      const reference = text(body.reference, 60);
      const amount = body.amount === undefined ? null : round2(Number(body.amount));
      if (!loanId) return NextResponse.json({ error: "No loan selected." }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(disbursementDate)) {
        return NextResponse.json({ error: "The disbursement date is required." }, { status: 400 });
      }
      const [rows] = await db.query("SELECT * FROM loan_requests WHERE id = ?", [loanId]);
      const loan = (rows as Record<string, unknown>[])[0];
      if (!loan) return NextResponse.json({ error: "That loan no longer exists." }, { status: 404 });
      if (loan.status !== "Approved") {
        return NextResponse.json({ error: `Only an Approved loan can be disbursed - this one is ${loan.status}.` }, { status: 409 });
      }
      const disbursedAmount = amount && amount > 0 ? amount : round2(Number(loan.amount));
      if (disbursedAmount > Number(loan.amount)) {
        return NextResponse.json({ error: "The disbursement cannot exceed the approved amount." }, { status: 409 });
      }
      await db.query(
        `UPDATE loan_requests
            SET status = 'Active', disbursed_by = ?, disbursed_at = NOW(),
                disbursement_reference = ?, disbursed_amount = ?, principal = ?,
                remaining_amount = ?, repaid_amount = 0.00
          WHERE id = ?`,
        [actor, reference, disbursedAmount, disbursedAmount, disbursedAmount, loanId],
      );
      return NextResponse.json({
        message: `Loan DISBURSED - PKR ${disbursedAmount.toFixed(2)} to ${loan.employee_name}. Balance created; payroll installments will now allocate.`,
      });
    }

    /* ------------------------- repayment ------------------------- */
    if (kind === "repayment") {
      const loanId = Number(body.loanId);
      const amount = round2(Number(body.amount) || 0);
      const repaymentDate = text(body.repaymentDate, 10) || new Date().toISOString().slice(0, 10);
      const repaymentType = text(body.repaymentType, 20) || "Installment";
      const note = text(body.note, 255);
      if (!loanId) return NextResponse.json({ error: "No loan selected." }, { status: 400 });
      if (!(amount > 0) && repaymentType !== "Skip") {
        return NextResponse.json({ error: "The repayment amount must be greater than zero." }, { status: 400 });
      }
      if (!["Installment", "Skip", "Extra", "Prepayment"].includes(repaymentType)) {
        return NextResponse.json({ error: "Unknown repayment type." }, { status: 400 });
      }
      const [rows] = await db.query("SELECT id, staff_id, employee_name, status, remaining_amount FROM loan_requests WHERE id = ?", [loanId]);
      const loan = (rows as { id: number; staff_id: number; employee_name: string; status: string; remaining_amount: string }[])[0];
      if (!loan) return NextResponse.json({ error: "That loan no longer exists." }, { status: 404 });
      if (loan.status !== "Disbursed" && loan.status !== "Active") {
        return NextResponse.json({ error: "Repayments can only be recorded against an active loan." }, { status: 409 });
      }
      const [result] = await db.query(
        `INSERT INTO loan_repayments (loan_id, staff_id, amount, repayment_date, repayment_type, status, note, created_by)
         VALUES (?, ?, ?, ?, ?, 'Pending', ?, ?)`,
        [loanId, loan.staff_id, repaymentType === "Skip" ? 0 : amount, repaymentDate, repaymentType, note, actor],
      );
      return NextResponse.json({
        message: `${repaymentType} repayment of PKR ${(repaymentType === "Skip" ? 0 : amount).toFixed(2)} recorded as PENDING approval for ${loan.employee_name}.`,
        id: Number((result as { insertId: number }).insertId),
      });
    }

    /* --------------------- approve repayment --------------------- */
    if (kind === "approve-repayment") {
      const repaymentId = Number(body.repaymentId);
      if (!repaymentId) return NextResponse.json({ error: "No repayment selected." }, { status: 400 });
      const [rows] = await db.query(
        `SELECT r.id, r.loan_id, r.staff_id, r.amount, r.repayment_type, r.status, l.remaining_amount, l.employee_name
           FROM loan_repayments r JOIN loan_requests l ON l.id = r.loan_id
          WHERE r.id = ?`,
        [repaymentId],
      );
      const rep = (rows as { id: number; loan_id: number; staff_id: number; amount: string; repayment_type: string; status: string; remaining_amount: string; employee_name: string }[])[0];
      if (!rep) return NextResponse.json({ error: "That repayment no longer exists." }, { status: 404 });
      if (rep.status !== "Pending") {
        return NextResponse.json({ error: `Only a Pending repayment can be approved - this one is ${rep.status}.` }, { status: 409 });
      }
      const amount = round2(Number(rep.amount) || 0);
      const remaining = round2(Number(rep.remaining_amount) || 0);
      if (rep.repayment_type !== "Skip" && amount > remaining + 0.005) {
        return NextResponse.json({ error: "The repayment exceeds the outstanding balance." }, { status: 409 });
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          "UPDATE loan_repayments SET status = 'Posted', approved_by = ?, approved_at = NOW() WHERE id = ?",
          [actor, repaymentId],
        );
        if (rep.repayment_type !== "Skip") {
          const newRemaining = round2(remaining - amount);
          await connection.query(
            `UPDATE loan_requests
                SET repaid_amount = repaid_amount + ?, remaining_amount = ?,
                    status = CASE WHEN ? <= 0.005 THEN 'Closed' ELSE 'Active' END
              WHERE id = ?`,
            [amount, newRemaining, newRemaining, rep.loan_id],
          );
        }
        await connection.commit();
        return NextResponse.json({
          message:
            rep.repayment_type === "Skip"
              ? `Skip approved for ${rep.employee_name} - installment skipped, balance unchanged.`
              : `Repayment of PKR ${amount.toFixed(2)} approved and posted - remaining PKR ${round2(remaining - amount).toFixed(2)}.`,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    /* --------------------- settlement preview/record --------------------- */
    if (kind === "settlement-preview") {
      const staffId = Number(body.staffId);
      const exitDate = text(body.exitDate, 10) || new Date().toISOString().slice(0, 10);
      if (!staffId) return NextResponse.json({ error: "No employee selected." }, { status: 400 });
      const [loans] = await db.query(
        "SELECT id, amount, remaining_amount, status, purpose FROM loan_requests WHERE staff_id = ? AND status IN ('Disbursed','Active')",
        [staffId],
      ) as [Record<string, unknown>[], unknown];
      const outstanding = round2(loans.reduce((a: number, l: Record<string, unknown>) => a + Number(l.remaining_amount), 0));
      return NextResponse.json({
        staffId,
        exitDate,
        loans: loans.map((l: Record<string, unknown>) => ({
          id: Number(l.id),
          amount: round2(Number(l.amount) || 0),
          remaining: round2(Number(l.remaining_amount) || 0),
          status: String(l.status),
          purpose: String(l.purpose),
        })),
        outstanding,
      });
    }

    if (kind === "settle") {
      const staffId = Number(body.staffId);
      const loanId = body.loanId === null || body.loanId === undefined || body.loanId === "" ? null : Number(body.loanId);
      const exitDate = text(body.exitDate, 10) || new Date().toISOString().slice(0, 10);
      const settlementAmount = round2(Number(body.settlementAmount) || 0);
      const note = text(body.note, 255);
      if (!staffId) return NextResponse.json({ error: "No employee selected." }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(exitDate)) {
        return NextResponse.json({ error: "The exit date is required." }, { status: 400 });
      }
      const [loans] = await db.query(
        "SELECT id, remaining_amount FROM loan_requests WHERE staff_id = ? AND status IN ('Disbursed','Active')",
        [staffId],
      ) as [Record<string, unknown>[], unknown];
      const targetLoans = loanId ? loans.filter((l: Record<string, unknown>) => Number(l.id) === loanId) : loans;
      if (!targetLoans.length) {
        return NextResponse.json({ error: "No active loan to settle for this employee." }, { status: 404 });
      }
      const targetOutstanding = round2(targetLoans.reduce((a, l) => a + Number(l.remaining_amount), 0));
      const amount = settlementAmount > 0 ? settlementAmount : targetOutstanding;

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          "INSERT INTO loan_settlements (staff_id, loan_id, exit_date, outstanding, settlement_amount, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [staffId, loanId, exitDate, targetOutstanding, amount, note, actor],
        );
        if (amount >= targetOutstanding - 0.005) {
          for (const l of targetLoans) {
            await connection.query(
              "UPDATE loan_requests SET status = 'Settled', remaining_amount = 0.00, repaid_amount = principal WHERE id = ?",
              [Number(l.id)],
            );
          }
        } else {
          for (const l of targetLoans) {
            const share = targetOutstanding > 0 ? (Number(l.remaining_amount) / targetOutstanding) * amount : 0;
            const newRem = round2(Number(l.remaining_amount) - share);
            await connection.query(
              "UPDATE loan_requests SET remaining_amount = ?, repaid_amount = repaid_amount + ? WHERE id = ?",
              [newRem, round2(share), Number(l.id)],
            );
          }
        }
        await connection.commit();
        return NextResponse.json({
          message: `Settlement recorded for ${targetLoans.length} loan(s) - PKR ${amount.toFixed(2)} against PKR ${targetOutstanding.toFixed(2)} outstanding. Outstanding balance never disappears silently.`,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("loan management POST failed", err);
    return NextResponse.json({ error: "The loan action could not be completed." }, { status: 500 });
  }
}
