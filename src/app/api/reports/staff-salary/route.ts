import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { round2, text } from "@/lib/fee-rules";
import { reportCsvCell } from "@/lib/report-format";

type Department = { id: number; name: string; code: string; campus: string | null };
type PayrollLine = {
  lineId: number; runId: number; staffId: number; employeeId: string; employeeName: string; department: string;
  runDepartmentId: number | null; period: string; campus: string; runStatus: string; lineStatus: string; flags: string;
  baseSalary: string; allowances: string; overtime: string; attendanceDeduction: string; loanInstallment: string;
  manualAdjustment: string; arrears: string; gross: string; deductions: string; net: string;
  individualPaid: string; runPaid: string; payslipNo: string | null; payslipIssuedAt: string | null; payslipIssuedBy: string | null;
};

function bulkShares(lines: PayrollLine[]) {
  const shares = new Map<number, number>();
  const runs = new Map<number, PayrollLine[]>();
  for (const line of lines) {
    if (Number(line.runPaid) <= 0) continue;
    const run = runs.get(line.runId);
    if (run) run.push(line);
    else runs.set(line.runId, [line]);
  }
  for (const run of runs.values()) {
    const weights = run.sort((a, b) => a.lineId - b.lineId).map((line) => ({
      lineId: line.lineId,
      remaining: BigInt(Math.max(0, Math.round(Number(line.net) * 100) - Math.round(Number(line.individualPaid) * 100))),
    }));
    const remaining = weights.reduce((sum, entry) => sum + entry.remaining, BigInt(0));
    if (remaining === BigInt(0)) continue;
    const received = BigInt(Math.round(Number(run[0].runPaid) * 100));
    const payment = received > remaining ? remaining : received;
    let cumulative = BigInt(0);
    let allocated = BigInt(0);
    // The cumulative split preserves the full payment to the cent across all employees in the run.
    for (const entry of weights) {
      cumulative += entry.remaining;
      const next = (payment * cumulative + remaining / BigInt(2)) / remaining;
      shares.set(entry.lineId, Number(next - allocated) / 100);
      allocated = next;
    }
  }
  return shares;
}

function salaries(lines: PayrollLine[], department?: Department) {
  const shares = bulkShares(lines);
  return lines.filter((line) => !department ||
    Number(line.runDepartmentId) === department.id ||
    (line.runDepartmentId === null && line.department.trim().toLowerCase() === department.name.trim().toLowerCase()
      && (!department.campus || department.campus === "All Campuses" || department.campus === line.campus)),
  ).map((line) => {
    const net = Number(line.net);
    const individualPaid = Number(line.individualPaid);
    const bulkPaid = shares.get(line.lineId) ?? 0;
    const paidAmount = round2(individualPaid + bulkPaid);
    return {
      lineId: line.lineId, runId: line.runId, staffId: line.staffId, employeeId: line.employeeId, employeeName: line.employeeName,
      department: line.department, period: line.period, campus: line.campus, runStatus: line.runStatus,
      baseSalary: Number(line.baseSalary), allowances: Number(line.allowances), overtime: Number(line.overtime),
      attendanceDeduction: Number(line.attendanceDeduction), loanInstallment: Number(line.loanInstallment),
      manualAdjustment: Number(line.manualAdjustment), arrears: Number(line.arrears),
      gross: Number(line.gross), deductions: Number(line.deductions), net, flags: line.flags, lineStatus: line.lineStatus,
      individualPaid, bulkPaid, paidAmount, outstanding: round2(net - paidAmount),
      payslipIssued: line.payslipIssuedAt !== null, payslipNo: line.payslipNo || "",
      payslipIssuedAt: line.payslipIssuedAt || "", payslipIssuedBy: line.payslipIssuedBy || "",
    };
  });
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const exportCsv = params.get("export") === "1";
  if (exportCsv && user.role !== "admin") {
    return NextResponse.json({ error: "Salary data export needs admin permission." }, { status: 403 });
  }
  if (user.role !== "admin" && user.role !== "staff") {
    return NextResponse.json({ error: "Payroll report access is restricted." }, { status: 403 });
  }
  const period = params.get("period")?.trim() || "";
  const campus = text(params.get("campus"), 100);
  const departmentId = Number(params.get("departmentId") || 0);
  if ((period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) || !Number.isSafeInteger(departmentId) || departmentId < 0) {
    return NextResponse.json({ error: "Select a valid payroll month and department." }, { status: 400 });
  }

  try {
    const allowedCampuses = user.role === "admin" ? null : (await query<{ campus: string }>(
      `SELECT DISTINCT a.campus FROM finance_accountants a JOIN staff s ON s.id = a.staff_id
        WHERE a.status = 'Active' AND s.status IN ('Active', 'Probation') AND a.campus = s.campus
          AND LOWER(COALESCE(NULLIF(a.email, ''), s.email)) = LOWER(?)
          AND JSON_EXTRACT(a.permissions_json, '$.reports') = TRUE AND JSON_EXTRACT(a.permissions_json, '$.payroll') = TRUE`,
      [user.email],
    )).map(({ campus }) => campus);
    if (allowedCampuses && (!allowedCampuses.length || (campus && !allowedCampuses.includes(campus)))) {
      return NextResponse.json({ error: "Payroll report access requires an active finance assignment with Payroll and Reports permission for this campus." }, { status: 403 });
    }

    const scope = allowedCampuses ? `campus IN (${allowedCampuses.map(() => "?").join(", ")})` : "";
    const campusValues = allowedCampuses ?? [];
    const departments = await query<Department>(
      `SELECT id, name, code, campus FROM departments ${scope ? `WHERE (${scope} OR campus IS NULL OR campus IN ('', 'All Campuses'))` : ""} ORDER BY name, campus, id`,
      campusValues,
    );
    const department = departments.find(({ id }) => Number(id) === departmentId);
    if (departmentId && !department) return NextResponse.json({ error: "That department is unavailable for this report." }, { status: 400 });
    const where: string[] = [];
    const values: string[] = [];
    if (scope) { where.push(`r.${scope}`); values.push(...campusValues); }
    if (period) { where.push("r.period = ?"); values.push(period); }
    if (campus) { where.push("r.campus = ?"); values.push(campus); }

    const lines = await query<PayrollLine>(
      `SELECT l.id AS lineId, l.run_id AS runId, l.staff_id AS staffId, l.employee_id AS employeeId,
              l.employee_name AS employeeName, l.department, r.department_id AS runDepartmentId,
              r.period, r.campus, r.status AS runStatus, l.status AS lineStatus, l.flags,
              l.base_salary AS baseSalary, l.allowances, l.overtime, l.attendance_deduction AS attendanceDeduction,
              l.loan_installment AS loanInstallment, l.manual_adjustment AS manualAdjustment, l.arrears,
              l.gross, l.deductions, l.net,
              (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p WHERE p.run_id = r.id AND p.staff_id = l.staff_id) AS individualPaid,
              (SELECT COALESCE(SUM(p.amount), 0) FROM payroll_payments p WHERE p.run_id = r.id AND p.staff_id IS NULL) AS runPaid,
              ps.payslip_no AS payslipNo, DATE_FORMAT(ps.issued_at, '%Y-%m-%d %H:%i') AS payslipIssuedAt, ps.issued_by AS payslipIssuedBy
         FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
         LEFT JOIN payslips ps ON ps.run_id = l.run_id AND ps.staff_id = l.staff_id
        ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY r.period DESC, l.employee_name, l.id`,
      values,
    );
    const rows = salaries(lines, department);
    if (exportCsv) {
      const header = "Period,Campus,Employee ID,Name,Department,Status,Base,Allowances,OT,Att Ded,Loan Inst,Manual Adj,Arrears,Gross,Deductions,Net,Paid,Outstanding,Direct Payments,Allocated Run Payments,Payslip No";
      const body = rows.map((row) => [
        ...[row.period, row.campus, row.employeeId, row.employeeName, row.department, row.runStatus].map(reportCsvCell),
        ...[row.baseSalary, row.allowances, row.overtime, row.attendanceDeduction, row.loanInstallment,
          row.manualAdjustment, row.arrears, row.gross, row.deductions, row.net, row.paidAmount, row.outstanding,
          row.individualPaid, row.bulkPaid].map((amount) => amount.toFixed(2)),
        reportCsvCell(row.payslipNo),
      ].join(","));
      return new NextResponse([header, ...body, ""].join("\r\n"), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="staff-salary-report.csv"' },
      });
    }

    const [campuses, periods] = await Promise.all([
      allowedCampuses ? Promise.resolve(allowedCampuses) : query<{ campus: string }>(
        "SELECT name AS campus FROM campuses WHERE status = 'Active' UNION SELECT campus FROM payroll_runs WHERE campus <> '' ORDER BY campus",
      ).then((result) => result.map(({ campus }) => campus)),
      query<{ period: string }>(`SELECT DISTINCT period FROM payroll_runs ${scope ? "WHERE " + scope : ""} ORDER BY period DESC`, campusValues),
    ]);
    const sum = (key: "gross" | "deductions" | "net" | "paidAmount" | "outstanding") => round2(rows.reduce((total, row) => total + row[key], 0));
    return NextResponse.json({
      filters: { period, campus, departmentId }, rows,
      options: { departments, campuses, periods: periods.map(({ period }) => period) },
      totals: { employees: new Set(rows.map(({ staffId }) => staffId)).size, gross: sum("gross"), deductions: sum("deductions"),
        net: sum("net"), paid: sum("paidAmount"), outstanding: sum("outstanding") },
      userRole: user.role,
    });
  } catch (err) {
    console.error("staff salary report failed", err);
    return NextResponse.json({ error: "The staff salary report could not be generated." }, { status: 500 });
  }
}
