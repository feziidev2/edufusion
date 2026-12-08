import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Salary & Loan Management > Salary & Loan Reports (PRD).
 *
 *   "Month, campus, department, employee aur payment status filter >
 *    gross/net salary register, unpaid salaries, deduction summary,
 *    bank/cash payout aur loan outstanding/repayment schedule generate.
 *    Drill down payslip/disbursement > export with restricted salary-
 *    data access."
 *
 * Contract:
 *  - Read-only aggregation over payroll_runs/lines/payments and
 *    loan_requests/repayments. No new tables, no mutation.
 *  - Salary data export is RESTRICTED to admin (permission-based).
 *  - Drill-down hands off to the Manage Salaries / Loan Management
 *    screens via run/loan ids.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const period = text(url.searchParams.get("period"), 7);
  const campus = text(url.searchParams.get("campus"), 100);
  const departmentId = Number(url.searchParams.get("departmentId"));
  const staffId = Number(url.searchParams.get("staffId"));
  const paymentStatus = text(url.searchParams.get("paymentStatus"), 20);
  const exportCsv = url.searchParams.get("export") === "1";

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const where: string[] = [];
    const params: unknown[] = [];
    if (period && /^\d{4}-\d{2}$/.test(period)) { where.push("r.period = ?"); params.push(period); }
    if (campus) { where.push("r.campus = ?"); params.push(campus); }
    if (departmentId) { where.push("r.department_id = ?"); params.push(departmentId); }
    const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";

    /* --------------------------- export (restricted) --------------------------- */
    if (exportCsv) {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Salary data export needs admin permission." }, { status: 403 });
      }
      const lines = (await q(
        `SELECT l.employee_id, l.employee_name, l.department, r.period, r.campus, r.status,
                l.base_salary, l.allowances, l.overtime, l.attendance_deduction, l.loan_installment,
                l.manual_adjustment, l.arrears, l.gross, l.deductions, l.net
           FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
          ${whereSql ? whereSql.replace(/r\./g, "r.") : ""}
          ${staffId ? (where.length ? "AND" : "WHERE") + " l.staff_id = ?" : ""}
          ORDER BY r.period DESC, l.employee_name`,
        staffId ? [...params, staffId] : params,
      )) as Record<string, unknown>[];
      const rows = lines as Record<string, unknown>[];
      const header = "Period,Campus,Employee ID,Name,Department,Status,Base,Allowances,OT,Att Ded,Loan Inst,Manual Adj,Arrears,Gross,Deductions,Net";
      const body = rows
        .map((r) =>
          `${r.period},"${r.campus}","${r.employee_id}","${r.employee_name}","${r.department}",${r.status},` +
          `${Number(r.base_salary).toFixed(2)},${Number(r.allowances).toFixed(2)},${Number(r.overtime).toFixed(2)},` +
          `${Number(r.attendance_deduction).toFixed(2)},${Number(r.loan_installment).toFixed(2)},${Number(r.manual_adjustment).toFixed(2)},` +
          `${Number(r.arrears).toFixed(2)},${Number(r.gross).toFixed(2)},${Number(r.deductions).toFixed(2)},${Number(r.net).toFixed(2)}`,
        )
        .join("\n");
      const csv = header + "\n" + body + "\n";
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="salary-register${period ? "-" + period : ""}.csv"`,
        },
      });
    }

    /* --------------------------- salary register --------------------------- */
    const lineWhere = [...where];
    const lineParams = [...params];
    if (staffId) { lineWhere.push("l.staff_id = ?"); lineParams.push(staffId); }
    if (paymentStatus) {
      // filter by run-level paid status derived later; keep simple: filter by run status
      lineWhere.push("r.status = ?");
      lineParams.push(paymentStatus);
    }
    const lineWhereSql = lineWhere.length ? "WHERE " + lineWhere.join(" AND ") : "";

    const registerRows = (await q(
      `SELECT l.id AS lineId, l.run_id AS runId, l.staff_id AS staffId, l.employee_id AS employeeId,
              l.employee_name AS employeeName, l.department, r.period, r.campus, r.status AS runStatus,
              l.base_salary AS baseSalary, l.allowances, l.overtime, l.attendance_deduction AS attendanceDeduction,
              l.loan_installment AS loanInstallment, l.manual_adjustment AS manualAdjustment, l.arrears,
              l.gross, l.deductions, l.net, l.flags,
              (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p WHERE p.run_id = r.id) AS paidAmount,
              (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p WHERE p.run_id = r.id AND p.staff_id = l.staff_id) AS staffPaid
         FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
        ${lineWhereSql}
        ORDER BY r.period DESC, l.employee_name`,
      lineParams,
    )) as Record<string, unknown>[];

    const register = (registerRows as Record<string, unknown>[]).map((r) => {
      const net = round2(Number(r.net) || 0);
      const staffPaid = round2(Number(r.staffPaid) || 0);
      return {
        lineId: Number(r.lineId),
        runId: Number(r.runId),
        staffId: Number(r.staffId),
        employeeId: String(r.employeeId),
        employeeName: String(r.employeeName),
        department: String(r.department),
        period: String(r.period),
        campus: String(r.campus),
        runStatus: String(r.runStatus),
        baseSalary: round2(Number(r.baseSalary) || 0),
        allowances: round2(Number(r.allowances) || 0),
        overtime: round2(Number(r.overtime) || 0),
        attendanceDeduction: round2(Number(r.attendanceDeduction) || 0),
        loanInstallment: round2(Number(r.loanInstallment) || 0),
        manualAdjustment: round2(Number(r.manualAdjustment) || 0),
        arrears: round2(Number(r.arrears) || 0),
        gross: round2(Number(r.gross) || 0),
        deductions: round2(Number(r.deductions) || 0),
        net,
        flags: String(r.flags || ""),
        paidAmount: round2(Number(r.paidAmount) || 0),
        staffPaid,
        remaining: round2(net - staffPaid),
      };
    });

    /* --------------------------- unpaid salaries --------------------------- */
    const unpaidRows = (await q(
      `SELECT r.id, r.period, r.campus, r.department_name AS departmentName, r.status,
              (SELECT COALESCE(SUM(l.net), 0) FROM payroll_lines l WHERE l.run_id = r.id) AS netTotal,
              (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p WHERE p.run_id = r.id) AS paidAmount
         FROM payroll_runs r
        ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY r.period DESC, r.id DESC`,
      params,
    )) as Record<string, unknown>[];
    const unpaid = (unpaidRows as Record<string, unknown>[])
      .map((r) => {
        const netTotal = round2(Number(r.netTotal) || 0);
        const paidAmount = round2(Number(r.paidAmount) || 0);
        return {
          runId: Number(r.id),
          period: String(r.period),
          campus: String(r.campus),
          department: String(r.departmentName || ""),
          status: String(r.status),
          netTotal,
          paidAmount,
          remaining: round2(netTotal - paidAmount),
        };
      })
      .filter((r) => r.remaining > 0.005);

    /* --------------------------- deduction summary --------------------------- */
    const dedRows = (await q(
      `SELECT
         COALESCE(SUM(l.attendance_deduction), 0) AS attendanceDeduction,
         COALESCE(SUM(l.loan_installment), 0) AS loanInstallment,
         COALESCE(SUM(l.manual_adjustment), 0) AS manualAdjustment,
         COALESCE(SUM(l.arrears), 0) AS arrears,
         COALESCE(SUM(l.deductions), 0) AS totalDeductions,
         COALESCE(SUM(l.gross), 0) AS totalGross,
         COALESCE(SUM(l.net), 0) AS totalNet,
         COUNT(*) AS lineCount
         FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
        ${lineWhereSql}`,
      lineParams,
    )) as Record<string, unknown>[];
    const d = (dedRows as Record<string, unknown>[])[0] || {};
    const deductionSummary = {
      attendanceDeduction: round2(Number(d.attendanceDeduction) || 0),
      loanInstallment: round2(Number(d.loanInstallment) || 0),
      manualAdjustment: round2(Number(d.manualAdjustment) || 0),
      arrears: round2(Number(d.arrears) || 0),
      totalDeductions: round2(Number(d.totalDeductions) || 0),
      totalGross: round2(Number(d.totalGross) || 0),
      totalNet: round2(Number(d.totalNet) || 0),
      lineCount: Number(d.lineCount) || 0,
    };

    /* --------------------------- bank / cash payout --------------------------- */
    const payWhere: string[] = [];
    const payParams: unknown[] = [];
    if (period && /^\d{4}-\d{2}$/.test(period)) { payWhere.push("DATE_FORMAT(p.payment_date, '%Y-%m') = ?"); payParams.push(period); }
    if (campus) { payWhere.push("r.campus = ?"); payParams.push(campus); }
    const payWhereSql = payWhere.length ? "WHERE " + payWhere.join(" AND ") : "";
    const payRows = (await q(
      `SELECT p.method, p.account_name AS accountName,
              COUNT(*) AS paymentCount, COALESCE(SUM(p.amount), 0) AS totalAmount
         FROM payroll_payments p JOIN payroll_runs r ON r.id = p.run_id
        ${payWhereSql}
        GROUP BY p.method, p.account_name
        ORDER BY totalAmount DESC`,
      payParams,
    )) as Record<string, unknown>[];
    const payout = (payRows as Record<string, unknown>[]).map((p) => ({
      method: String(p.method),
      accountName: String(p.accountName || ""),
      paymentCount: Number(p.paymentCount) || 0,
      totalAmount: round2(Number(p.totalAmount) || 0),
    }));

    /* --------------------------- loan outstanding --------------------------- */
    const loanRows = (await q(
      `SELECT l.id, l.staff_id AS staffId, l.employee_id AS employeeId, l.employee_name AS employeeName,
              l.department, l.campus, l.amount, l.principal, l.disbursed_amount AS disbursedAmount,
              l.repaid_amount AS repaidAmount, l.remaining_amount AS remainingAmount, l.status,
              l.installment_amount AS installmentAmount, l.repayment_start AS repaymentStart
         FROM loan_requests l
        WHERE l.status IN ('Disbursed', 'Active')
        ORDER BY l.remaining_amount DESC`,
    )) as Record<string, unknown>[];
    const loanOutstanding = (loanRows as Record<string, unknown>[]).map((l) => ({
      id: Number(l.id),
      staffId: Number(l.staffId),
      employeeId: String(l.employeeId),
      employeeName: String(l.employeeName),
      department: String(l.department),
      campus: String(l.campus),
      amount: round2(Number(l.amount) || 0),
      principal: round2(Number(l.principal) || 0),
      disbursed: round2(Number(l.disbursedAmount) || 0),
      repaid: round2(Number(l.repaidAmount) || 0),
      remaining: round2(Number(l.remainingAmount) || 0),
      status: String(l.status),
      installmentAmount: round2(Number(l.installmentAmount) || 0),
      repaymentStart: String(l.repaymentStart),
    }));

    /* --------------------------- repayment schedule --------------------------- */
    const schedRows = (await q(
      `SELECT r.id, r.loan_id AS loanId, r.staff_id AS staffId, r.amount, r.repayment_date AS repaymentDate,
              r.repayment_type AS repaymentType, r.status, l.employee_name AS employeeName, l.installment_amount AS installmentAmount
         FROM loan_repayments r JOIN loan_requests l ON l.id = r.loan_id
        ORDER BY r.repayment_date ASC, r.id ASC
        LIMIT 200`,
    )) as Record<string, unknown>[];
    const schedule = (schedRows as Record<string, unknown>[]).map((r) => ({
      id: Number(r.id),
      loanId: Number(r.loanId),
      staffId: Number(r.staffId),
      employeeName: String(r.employeeName),
      amount: round2(Number(r.amount) || 0),
      repaymentDate: String(r.repaymentDate).slice(0, 10),
      repaymentType: String(r.repaymentType),
      status: String(r.status),
      installmentAmount: round2(Number(r.installmentAmount) || 0),
    }));

    /* --------------------------- counters --------------------------- */
    const counters = (await q(
      `SELECT
         (SELECT COUNT(*) FROM payroll_runs) AS totalRuns,
         (SELECT COUNT(*) FROM payroll_runs WHERE status IN ('Approved','Partially Paid')) AS unpaidRuns,
         (SELECT COALESCE(SUM(l.net), 0) FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id) AS totalNet,
         (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p) AS totalPaid,
         (SELECT COUNT(*) FROM loan_requests WHERE status IN ('Disbursed','Active')) AS activeLoans,
         (SELECT COALESCE(SUM(remaining_amount), 0) FROM loan_requests WHERE status IN ('Disbursed','Active')) AS loanOutstandingTotal
         FROM DUAL`,
    )) as Record<string, unknown>[];
    const c0 = (counters as Record<string, unknown>[])[0] || {};

    const departments = (await q("SELECT id, name, code FROM departments WHERE status = 'Active' ORDER BY name")) as Record<string, unknown>[];
    const staffRows = (await q("SELECT id, employee_id, first_name, last_name FROM staff WHERE status IN ('Active','Probation') ORDER BY first_name, last_name")) as Record<string, unknown>[];

    return NextResponse.json({
      filters: { period, campus, departmentId, staffId, paymentStatus },
      options: {
        campuses: ["Main Campus"],
        departments: (departments as Record<string, unknown>[]).map((d) => ({ id: Number(d.id), name: String(d.name), code: String(d.code || "") })),
        staff: (staffRows as Record<string, unknown>[]).map((s) => ({ id: Number(s.id), employeeId: String(s.employee_id), name: `${s.first_name} ${s.last_name}`.trim() })),
        periods: [...new Set((registerRows as Record<string, unknown>[]).map((r) => String(r.period)))],
        paymentStatuses: ["Draft", "Approved", "Partially Paid", "Paid", "HR Review"],
      },
      register,
      unpaid,
      deductionSummary,
      payout,
      loanOutstanding,
      schedule,
      counters: {
        totalRuns: Number(c0.totalRuns) || 0,
        unpaidRuns: Number(c0.unpaidRuns) || 0,
        totalNet: round2(Number(c0.totalNet) || 0),
        totalPaid: round2(Number(c0.totalPaid) || 0),
        totalRemaining: round2((Number(c0.totalNet) || 0) - (Number(c0.totalPaid) || 0)),
        activeLoans: Number(c0.activeLoans) || 0,
        loanOutstandingTotal: round2(Number(c0.loanOutstandingTotal) || 0),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("salary reports GET failed", err);
    return NextResponse.json({ error: "The salary & loan reports could not be loaded." }, { status: 500 });
  }
}
