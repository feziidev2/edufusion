import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";

/**
 * Salary & Loan Management > Manage Salaries (PRD).
 *
 *   "Draft/Approved/Partially Paid/Paid payroll filter > payslip
 *    inspect > approve > record bank/cash payment with date/account/
 *    reference > issue payslip. Bulk bank export permission-based.
 *    Part-paid amount aur remaining payable show; generated salary
 *    automatically paid na ho. Posted payroll correction linked
 *    adjustment ho."
 *
 * Contract:
 *  - A generated (Approved) payroll is UNPAID until a payment is
 *    recorded against it - never auto-paid.
 *  - Payments can be partial: each payment row carries date, account,
 *    method, reference; the run shows paid / remaining and flips to
 *    Partially Paid or Paid.
 *  - A payslip is issued per (run, employee) and carries a payslip
 *    number; issuance is a separate act from payment.
 *  - Bulk bank export is permission-based (admin only).
 *  - A correction to a posted/paid run never edits the paid rows:
 *    it spawns a linked adjustment run (adjustment_of) in Draft that
 *    HR re-approves.
 */

const STATUSES = ["Draft", "Approved", "Partially Paid", "Paid", "HR Review"];

function runStatus(paid: number, total: number, base: string) {
  if (base === "Draft" || base === "HR Review") return base;
  if (paid <= 0) return "Approved";
  if (paid >= total - 0.005) return "Paid";
  return "Partially Paid";
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const status = text(url.searchParams.get("status"), 20);
  const campus = text(url.searchParams.get("campus"), 100);
  const period = text(url.searchParams.get("period"), 7);
  const detailId = Number(url.searchParams.get("detail"));
  const exportId = Number(url.searchParams.get("export"));

  /* --------------------------- bank export --------------------------- */
  if (exportId) {
    if (user.role !== "admin") {
      return NextResponse.json({ error: "Bulk bank export needs admin permission." }, { status: 403 });
    }
    const [lines] = await db.query(
      `SELECT l.employee_id, l.employee_name, l.department, l.net, r.period, r.campus
         FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
        WHERE l.run_id = ? ORDER BY l.employee_name`,
      [exportId],
    );
    const rows = lines as { employee_id: string; employee_name: string; department: string; net: string; period: string; campus: string }[];
    const header = "Employee ID,Name,Department,Period,Campus,Net Payable";
    const body = rows
      .map((r) => `${r.employee_id},"${r.employee_name}","${r.department}",${r.period},"${r.campus}",${Number(r.net).toFixed(2)}`)
      .join("\n");
    const csv = header + "\n" + body + "\n";
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="bank-export-run-${exportId}.csv"`,
      },
    });
  }

  /* ------------------------------ detail ------------------------------ */
  if (detailId) {
    try {
      const [runRows, lineRows, payRows, slipRows] = (await Promise.all([
        db.query("SELECT * FROM payroll_runs WHERE id = ?", [detailId]).then(([r]) => r),
        db.query("SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY employee_name", [detailId]).then(([r]) => r),
        db.query("SELECT * FROM payroll_payments WHERE run_id = ? ORDER BY payment_date, id", [detailId]).then(([r]) => r),
        db.query("SELECT * FROM payslips WHERE run_id = ? ORDER BY id", [detailId]).then(([r]) => r),
      ])) as [Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[]];

      const run = runRows[0];
      if (!run) return NextResponse.json({ error: "That payroll run no longer exists." }, { status: 404 });

      const paid = round2(payRows.reduce((a, p) => a + Number(p.amount), 0));
      const total = round2(lineRows.reduce((a, l) => a + Number(l.net), 0));
      const slipMap: Record<number, Record<string, unknown>> = {};
      for (const sl of slipRows) slipMap[Number(sl.staff_id)] = sl;

      return NextResponse.json({
        detail: {
          id: Number(run.id),
          period: String(run.period),
          campus: String(run.campus),
          departmentId: run.department_id === null ? null : Number(run.department_id),
          departmentName: String(run.department_name || ""),
          status: String(run.status),
          generatedBy: String(run.generated_by || ""),
          generatedAt: String(run.generated_at || ""),
          approvedBy: run.approved_by ? String(run.approved_by) : "",
          approvedAt: run.approved_at ? String(run.approved_at) : "",
          adjustmentOf: run.adjustment_of === null ? null : Number(run.adjustment_of),
          payslipIssued: Number(run.payslip_issued) === 1,
        },
        lines: lineRows.map((l) => ({
          id: Number(l.id),
          staffId: Number(l.staff_id),
          employeeId: String(l.employee_id),
          name: String(l.employee_name),
          department: String(l.department),
          baseSalary: round2(Number(l.base_salary) || 0),
          allowances: round2(Number(l.allowances) || 0),
          overtime: round2(Number(l.overtime) || 0),
          attendanceDeduction: round2(Number(l.attendance_deduction) || 0),
          loanInstallment: round2(Number(l.loan_installment) || 0),
          manualAdjustment: round2(Number(l.manual_adjustment) || 0),
          gross: round2(Number(l.gross) || 0),
          deductions: round2(Number(l.deductions) || 0),
          net: round2(Number(l.net) || 0),
          flags: String(l.flags || ""),
          status: String(l.status),
          payslip: slipMap[Number(l.staff_id)]
            ? {
                payslipNo: String(slipMap[Number(l.staff_id)].payslip_no),
                issuedAt: String(slipMap[Number(l.staff_id)].issued_at || ""),
                issuedBy: String(slipMap[Number(l.staff_id)].issued_by || ""),
              }
            : null,
        })),
        payments: payRows.map((p) => ({
          id: Number(p.id),
          staffId: p.staff_id === null ? null : Number(p.staff_id),
          amount: round2(Number(p.amount) || 0),
          paymentDate: String(p.payment_date),
          accountName: String(p.account_name || ""),
          method: String(p.method),
          reference: String(p.reference || ""),
          createdBy: String(p.created_by || ""),
          createdAt: String(p.created_at || ""),
        })),
        totals: { total: total, paid: paid, remaining: round2(total - paid) },
        userRole: user.role,
      });
    } catch (err) {
      console.error("manage salary detail failed", err);
      return NextResponse.json({ error: "The payroll detail could not be opened." }, { status: 500 });
    }
  }

  try {
    const where: string[] = [];
    const params: unknown[] = [];
    if (status) {
      where.push("r.status = ?");
      params.push(status);
    }
    if (campus) {
      where.push("r.campus = ?");
      params.push(campus);
    }
    if (period && /^\d{4}-\d{2}$/.test(period)) {
      where.push("r.period = ?");
      params.push(period);
    }

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [rows, counters, accounts, departments] = (await Promise.all([
      q(
        `SELECT r.id, r.period, r.campus, r.department_id, r.department_name, r.status, r.generated_by,
                DATE_FORMAT(r.generated_at, '%Y-%m-%d %H:%i') AS generatedAt,
                r.approved_by, DATE_FORMAT(r.approved_at, '%Y-%m-%d %H:%i') AS approvedAt,
                r.adjustment_of, r.payslip_issued,
                (SELECT COUNT(*) FROM payroll_lines l WHERE l.run_id = r.id) AS lineCount,
                (SELECT COALESCE(SUM(l.net), 0) FROM payroll_lines l WHERE l.run_id = r.id) AS netTotal,
                (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p WHERE p.run_id = r.id) AS paidAmount
           FROM payroll_runs r
          ${where.length ? "WHERE " + where.join(" AND ") : ""}
          ORDER BY r.period DESC, r.id DESC`,
        params,
      ),
      q(
        `SELECT
           (SELECT COUNT(*) FROM payroll_runs) AS total,
           (SELECT COUNT(*) FROM payroll_runs WHERE status = 'Draft') AS drafts,
           (SELECT COUNT(*) FROM payroll_runs WHERE status = 'Approved') AS approved,
           (SELECT COUNT(*) FROM payroll_runs WHERE status = 'Partially Paid') AS partial,
           (SELECT COUNT(*) FROM payroll_runs WHERE status = 'Paid') AS paid,
           (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p) AS paidTotal
           FROM DUAL`,
      ),
      q("SELECT id, name, account_type, account_reference FROM expense_accounts WHERE is_active = 1 ORDER BY name"),
      q("SELECT id, name, code, campus FROM departments WHERE status = 'Active' ORDER BY name"),
    ])) as [Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[]];

    const c0 = counters[0];
    return NextResponse.json({
      options: {
        accounts: accounts.map((a) => ({
          id: Number(a.id),
          name: String(a.name),
          accountType: String(a.account_type),
          accountReference: String(a.account_reference || ""),
        })),
        departments: departments.map((d) => ({
          id: Number(d.id),
          name: String(d.name),
          code: String(d.code || ""),
          campus: String(d.campus),
        })),
        campuses: ["Main Campus"],
        periods: [...new Set(rows.map((r) => String(r.period)))],
        statuses: STATUSES,
      },
      rows: rows.map((r) => {
        const netTotal = round2(Number(r.netTotal) || 0);
        const paidAmount = round2(Number(r.paidAmount) || 0);
        const base = String(r.status);
        const effective = runStatus(paidAmount, netTotal, base);
        return {
          id: Number(r.id),
          period: String(r.period),
          campus: String(r.campus),
          departmentId: r.department_id === null ? null : Number(r.department_id),
          departmentName: String(r.department_name || ""),
          status: effective,
          rawStatus: base,
          generatedBy: String(r.generated_by || ""),
          generatedAt: String(r.generatedAt || ""),
          approvedBy: r.approved_by ? String(r.approved_by) : "",
          approvedAt: String(r.approvedAt || ""),
          adjustmentOf: r.adjustment_of === null ? null : Number(r.adjustment_of),
          payslipIssued: Number(r.payslip_issued) === 1,
          lineCount: Number(r.lineCount) || 0,
          netTotal,
          paidAmount,
          remaining: round2(netTotal - paidAmount),
        };
      }),
      counters: {
        total: Number(c0?.total) || 0,
        drafts: Number(c0?.drafts) || 0,
        approved: Number(c0?.approved) || 0,
        partial: Number(c0?.partial) || 0,
        paid: Number(c0?.paid) || 0,
        paidTotal: round2(Number(c0?.paidTotal) || 0),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("manage salaries GET failed", err);
    return NextResponse.json({ error: "The salary management screen could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);

    /* --------------------------- payment --------------------------- */
    if (kind === "payment") {
      const runId = Number(body.runId);
      const amount = round2(Number(body.amount) || 0);
      const staffId = body.staffId === null || body.staffId === undefined || body.staffId === "" ? null : Number(body.staffId);
      const paymentDate = text(body.paymentDate, 10);
      const accountId = Number(body.accountId) || null;
      const method = text(body.method, 20) || "Bank Transfer";
      const reference = text(body.reference, 60);
      if (!runId) return NextResponse.json({ error: "No payroll run selected." }, { status: 400 });
      if (!(amount > 0)) return NextResponse.json({ error: "The payment amount must be greater than zero." }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
        return NextResponse.json({ error: "The payment date is required." }, { status: 400 });
      }

      const [runRows] = await db.query("SELECT id, status, period FROM payroll_runs WHERE id = ?", [runId]);
      const run = (runRows as { id: number; status: string; period: string }[])[0];
      if (!run) return NextResponse.json({ error: "That payroll run no longer exists." }, { status: 404 });
      if (run.status === "Draft" || run.status === "HR Review") {
        return NextResponse.json({ error: "Approve the payroll before recording a payment." }, { status: 409 });
      }

      const [totRows] = await db.query("SELECT COALESCE(SUM(net), 0) AS total FROM payroll_lines WHERE run_id = ?", [runId]);
      const total = round2(Number((totRows as { total: string }[])[0].total) || 0);
      const [paidRows] = await db.query("SELECT COALESCE(SUM(amount), 0) AS paid FROM payroll_payments WHERE run_id = ?", [runId]);
      const paidSoFar = round2(Number((paidRows as { paid: string }[])[0].paid) || 0);
      const remaining = round2(total - paidSoFar);
      if (amount > remaining + 0.005) {
        return NextResponse.json(
          { error: `Payment PKR ${amount.toFixed(2)} exceeds the remaining payable PKR ${remaining.toFixed(2)}.` },
          { status: 409 },
        );
      }

      let accountName = "";
      if (accountId) {
        const [accRows] = await db.query("SELECT name FROM expense_accounts WHERE id = ?", [accountId]);
        accountName = (accRows as { name: string }[])[0]?.name || "";
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          `INSERT INTO payroll_payments (run_id, staff_id, amount, payment_date, account_id, account_name, method, reference, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [runId, staffId, amount, paymentDate, accountId, accountName, method, reference, actor],
        );
        const [paidNow] = await connection.query("SELECT COALESCE(SUM(amount), 0) AS paid FROM payroll_payments WHERE run_id = ?", [runId]);
        const newPaid = round2(Number((paidNow as { paid: string }[])[0].paid) || 0);
        const newStatus = newPaid >= total - 0.005 ? "Paid" : newPaid > 0 ? "Partially Paid" : "Approved";
        await connection.query("UPDATE payroll_runs SET status = ? WHERE id = ?", [newStatus, runId]);
        await connection.commit();
        return NextResponse.json({
          message: `Payment of PKR ${amount.toFixed(2)} recorded (${newStatus}). Remaining PKR ${round2(total - newPaid).toFixed(2)}.`,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    /* ------------------------- issue payslip ------------------------- */
    if (kind === "issue-payslip" || kind === "issue-all-payslips") {
      const runId = Number(body.runId);
      if (!runId) return NextResponse.json({ error: "No payroll run selected." }, { status: 400 });
      const [runRows] = await db.query("SELECT id, period, status FROM payroll_runs WHERE id = ?", [runId]);
      const run = (runRows as { id: number; status: string; period: string }[])[0];
      if (!run) return NextResponse.json({ error: "That payroll run no longer exists." }, { status: 404 });
      if (run.status === "Draft" || run.status === "HR Review") {
        return NextResponse.json({ error: "Approve the payroll before issuing payslips." }, { status: 409 });
      }

      let staffIds: number[] = [];
      if (kind === "issue-all-payslips") {
        const [lines] = await db.query("SELECT staff_id FROM payroll_lines WHERE run_id = ?", [runId]);
        staffIds = (lines as { staff_id: number }[]).map((l) => Number(l.staff_id));
      } else {
        staffIds = [Number(body.staffId)];
      }
      if (!staffIds.length || staffIds.some((n) => !n)) {
        return NextResponse.json({ error: "No employee selected." }, { status: 400 });
      }

      let issued = 0;
      for (const sid of staffIds) {
        const [existing] = await db.query("SELECT id FROM payslips WHERE run_id = ? AND staff_id = ?", [runId, sid]);
        if ((existing as unknown[]).length) continue;
        const payslipNo = buildReceiptNo("PS", Number(run.id) * 1000 + sid, new Date().toISOString().slice(0, 10));
        await db.query(
          "INSERT INTO payslips (run_id, staff_id, payslip_no, issued_by) VALUES (?, ?, ?, ?)",
          [runId, sid, payslipNo, actor],
        );
        issued += 1;
      }
      const [totalLines] = await db.query("SELECT COUNT(*) AS n FROM payroll_lines WHERE run_id = ?", [runId]);
      const [issuedLines] = await db.query("SELECT COUNT(*) AS n FROM payslips WHERE run_id = ?", [runId]);
      if (Number((issuedLines as { n: number }[])[0].n) >= Number((totalLines as { n: number }[])[0].n)) {
        await db.query("UPDATE payroll_runs SET payslip_issued = 1 WHERE id = ?", [runId]);
      }
      return NextResponse.json({
        message: `${issued} payslip(s) issued for run #${runId}.`,
      });
    }

    /* ---------------------- linked adjustment ---------------------- */
    if (kind === "adjustment") {
      const runId = Number(body.runId);
      const note = text(body.note, 255);
      if (!runId) return NextResponse.json({ error: "No payroll run selected." }, { status: 400 });
      if (!note) return NextResponse.json({ error: "A correction note is required." }, { status: 400 });
      const [runRows] = await db.query("SELECT * FROM payroll_runs WHERE id = ?", [runId]);
      const run = (runRows as Record<string, unknown>[])[0];
      if (!run) return NextResponse.json({ error: "That payroll run no longer exists." }, { status: 404 });
      const [lineRows] = await db.query("SELECT * FROM payroll_lines WHERE run_id = ?", [runId]);
      if (!(lineRows as unknown[]).length) {
        return NextResponse.json({ error: "That run has no lines to adjust." }, { status: 400 });
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [adjResult] = await connection.query(
          `INSERT INTO payroll_runs (period, campus, department_id, department_name, status, generated_by, adjustment_of, note)
           VALUES (?, ?, ?, ?, 'Draft', ?, ?, ?)`,
          [String(run.period), String(run.campus), run.department_id, String(run.department_name || ""), actor, runId, note],
        );
        const adjId = Number((adjResult as { insertId: number }).insertId);
        for (const l of lineRows as Record<string, unknown>[]) {
          const net = round2(Number(l.net) || 0);
          await connection.query(
            `INSERT INTO payroll_lines
               (run_id, staff_id, employee_id, employee_name, department, period,
                base_salary, allowances, overtime, attendance_deduction, loan_installment,
                manual_adjustment, gross, deductions, net, flags, status)
             VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0, ?, ?, 'Draft')`,
            [adjId, Number(l.staff_id), String(l.employee_id), String(l.employee_name), String(l.department), String(l.period), round2(-net), round2(-net), `adjustment of run #${runId}: ${note}`],
          );
        }
        await connection.commit();
        return NextResponse.json({
          message: `Linked adjustment DRAFT #${adjId} created against run #${runId} - HR reviews and approves before posting.`,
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
    console.error("manage salaries POST failed", err);
    return NextResponse.json({ error: "The salary management action could not be completed." }, { status: 500 });
  }
}
