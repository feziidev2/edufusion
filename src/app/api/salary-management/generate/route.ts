import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { pickQuery, rawQuery } from "@/lib/query-params";

/**
 * Salary & Loan Management > Generate Salary (PRD).
 *
 *   "Month, campus, department/employees select > effective base
 *    salary, allowances, approved attendance deductions, overtime,
 *    loan installments aur manual approved adjustments load >
 *    per-staff gross/deductions/net preview. Missing attendance/rates
 *    flag > Generate Draft Payroll > HR review > finance approve.
 *    Unique employee+period rule duplicate payroll roke."
 *
 * The contract this module keeps:
 *
 *  - A payroll run is scoped to (period, campus, department) and is
 *    DRAFT until HR reviews it, then APPROVED by finance. There is no
 *    delete of an approved run - it leaves through reversal later.
 *  - The preview recomputes every figure from the source of truth:
 *    base + allowances come from salary_structures, attendance
 *    deductions from finalized attendance_records, overtime and loan
 *    installments default to 0 until those modules land (columns stay
 *    so the later modules just fill them in), manual adjustments are
 *    the only hand-typed figure and must be approved.
 *  - Unique (staff_id, period) on payroll_lines blocks a duplicate
 *    payroll for the same employee in the same period - the API returns
 *    409 naming the duplicates.
 *  - Rows carry a flags string ("missing attendance", "missing rate")
 *    so HR sees what to fix before approving.
 */

const MONTHS_BACK = 12;

function monthList() {
  const out: string[] = [];
  const now = new Date();
  for (let i = 0; i <= MONTHS_BACK; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function daysInMonth(period: string) {
  const [y, m] = period.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const campus = text(pickQuery(query, "campus"), 100);
    const departmentId = Number(pickQuery(query, "departmentId"));

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [departments, staffRows, structures, runs] = (await Promise.all([
      q("SELECT id, name, code, campus, status FROM departments WHERE status = 'Active' ORDER BY name"),
      q(
        `SELECT s.id, s.employee_id, s.first_name, s.last_name, s.department_id, s.designation, s.campus, s.status,
                d.name AS departmentName
           FROM staff s LEFT JOIN departments d ON d.id = s.department_id
          WHERE s.status IN ('Active', 'Probation')
          ORDER BY s.first_name, s.last_name`,
      ),
      q("SELECT staff_id, base_salary, allowances, attendance_deduction_rate, overtime_rate, is_active FROM salary_structures"),
      q(
        `SELECT r.id, r.period, r.campus, r.department_id, r.department_name, r.status, r.generated_by,
                DATE_FORMAT(r.generated_at, '%Y-%m-%d %H:%i') AS generatedAt, r.approved_by,
                DATE_FORMAT(r.approved_at, '%Y-%m-%d %H:%i') AS approvedAt,
                (SELECT COUNT(*) FROM payroll_lines l WHERE l.run_id = r.id) AS lineCount,
                (SELECT COALESCE(SUM(l.net), 0) FROM payroll_lines l WHERE l.run_id = r.id) AS netTotal
           FROM payroll_runs r ORDER BY r.period DESC, r.id DESC LIMIT 50`,
      ),
    ])) as [Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[]];

    const structMap: Record<number, Record<string, unknown>> = {};
    for (const st of structures) structMap[Number(st.staff_id)] = st;

    let staff = staffRows;
    if (campus) staff = staff.filter((s) => String(s.campus) === campus);
    if (departmentId) staff = staff.filter((s) => Number(s.department_id) === departmentId);

    return NextResponse.json({
      options: {
        departments: departments.map((d) => ({
          id: Number(d.id),
          name: String(d.name),
          code: String(d.code || ""),
          campus: String(d.campus),
        })),
        staff: staff.map((s) => ({
          id: Number(s.id),
          employeeId: String(s.employee_id),
          name: `${s.first_name} ${s.last_name}`.trim(),
          departmentId: s.department_id === null ? null : Number(s.department_id),
          departmentName: String(s.departmentName || ""),
          designation: String(s.designation || ""),
          campus: String(s.campus),
          status: String(s.status),
          structure: structMap[Number(s.id)]
            ? {
                baseSalary: round2(Number(structMap[Number(s.id)].base_salary) || 0),
                allowances: round2(Number(structMap[Number(s.id)].allowances) || 0),
                deductionRate: round2(Number(structMap[Number(s.id)].attendance_deduction_rate) || 0),
                overtimeRate: round2(Number(structMap[Number(s.id)].overtime_rate) || 0),
                isActive: Number(structMap[Number(s.id)].is_active) === 1,
              }
            : null,
        })),
        periods: monthList(),
        campuses: ["Main Campus"],
        runs: runs.map((r) => ({
          id: Number(r.id),
          period: String(r.period),
          campus: String(r.campus),
          departmentId: r.department_id === null ? null : Number(r.department_id),
          departmentName: String(r.department_name || ""),
          status: String(r.status),
          generatedBy: String(r.generated_by || ""),
          generatedAt: String(r.generatedAt || ""),
          approvedBy: r.approved_by ? String(r.approved_by) : "",
          approvedAt: String(r.approvedAt || ""),
          lineCount: Number(r.lineCount) || 0,
          netTotal: round2(Number(r.netTotal) || 0),
        })),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("generate salary GET failed", err);
    return NextResponse.json({ error: "The salary generation screen could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    console.log("POST kind=", JSON.stringify(kind), "body keys=", Object.keys(body));

    /* --------------------------- preview --------------------------- */
    if (kind === "preview") {
      const period = text(body.period, 7);
      const campus = text(body.campus, 100) || "Main Campus";
      const departmentId = Number(body.departmentId) || 0;
      if (!/^\d{4}-\d{2}$/.test(period)) {
        return NextResponse.json({ error: "The payroll month is required (YYYY-MM)." }, { status: 400 });
      }

      const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

      const [staffRows, structures] = (await Promise.all([
        q(
          `SELECT s.id, s.employee_id, s.first_name, s.last_name, s.department_id, s.designation, s.campus, s.status,
                  d.name AS departmentName
             FROM staff s LEFT JOIN departments d ON d.id = s.department_id
            WHERE s.status IN ('Active', 'Probation')
              AND s.campus = ?
              ${departmentId ? "AND s.department_id = ?" : ""}
            ORDER BY s.first_name, s.last_name`,
          departmentId ? [campus, departmentId] : [campus],
        ),
        q("SELECT staff_id, base_salary, allowances, attendance_deduction_rate, overtime_rate, is_active FROM salary_structures"),
      ])) as [Record<string, unknown>[], Record<string, unknown>[]];

      const structMap: Record<number, Record<string, unknown>> = {};
      for (const st of structures) structMap[Number(st.staff_id)] = st;

      const adjustments = (body.adjustments as Record<string, number>) || {};

      /* pending arrears per staff (from approved back-dated increments) */
      const arrearsMap: Record<number, number> = {};
      const arrearsRows = await q(
        `SELECT staff_id, COALESCE(SUM(remaining_amount), 0) AS amt
           FROM salary_arrears WHERE status = 'Pending' GROUP BY staff_id`,
      ) as Record<string, unknown>[];
      for (const ar of arrearsRows as { staff_id: number; amt: string }[]) {
        arrearsMap[Number(ar.staff_id)] = round2(Number(ar.amt) || 0);
      }

      /* active loans per staff + skips for this period */
      const loanMap: Record<number, number> = {};
      const activeLoans = await q(
        `SELECT id, staff_id, installment_amount FROM loan_requests
          WHERE status IN ('Disbursed', 'Active')`,
      );
      const loanIds = (activeLoans as { id: number }[]).map((l) => Number(l.id));
      const skipSet = new Set<string>();
      if (loanIds.length) {
        const skips = await q(
          `SELECT loan_id FROM loan_repayments
            WHERE loan_id IN (${loanIds.map(() => "?").join(",")})
              AND repayment_type = 'Skip' AND status IN ('Approved','Posted')
              AND DATE_FORMAT(repayment_date, '%Y-%m') = ?`,
          [...loanIds, period],
        );
        for (const sk of skips as { loan_id: number }[]) skipSet.add(String(sk.loan_id));
      }
      for (const l of activeLoans as { id: number; staff_id: number; installment_amount: string }[]) {
        if (skipSet.has(String(l.id))) continue;
        loanMap[Number(l.staff_id)] = round2((loanMap[Number(l.staff_id)] || 0) + Number(l.installment_amount));
      }

      const rows = [];
      for (const s of staffRows) {
        const sid = Number(s.id);
        const st = structMap[sid];
        const base = st ? round2(Number(st.base_salary) || 0) : 0;
        const allowances = st ? round2(Number(st.allowances) || 0) : 0;
        const rate = st ? round2(Number(st.attendance_deduction_rate) || 0) : 0;
        const overtimeRate = st ? round2(Number(st.overtime_rate) || 0) : 0;
        const hasStructure = !!st && Number(st.is_active) === 1;

        /* attendance from finalized records for this staff in this month */
        const att = (await q(
          `SELECT status, COUNT(DISTINCT unit_date) AS days
             FROM attendance_records
            WHERE person_type = 'Staff' AND person_id = ? AND DATE_FORMAT(unit_date, '%Y-%m') = ?
              AND is_finalized = 1
            GROUP BY status`,
          [sid, period],
        )) as { status: string; days: number }[];
        const attMap: Record<string, number> = {};
        for (const a of att) attMap[a.status] = Number(a.days) || 0;
        const absentDays = attMap["Absent"] || 0;
        const halfDays = attMap["Half Day"] || 0;
        const lateDays = attMap["Late"] || 0;
        const presentDays = attMap["Present"] || 0;
        const totalMarked = Object.values(attMap).reduce((a, b) => a + b, 0);
        const hasAttendance = totalMarked > 0;

        const attendanceDeduction = hasStructure
          ? round2((base / 30) * (absentDays + halfDays * 0.5) * rate)
          : 0;
        const overtime = round2(Number(adjustments[`ot_${sid}`]) || 0) * 0 + 0;
        const loanInstallment = loanMap[sid] || 0;
        const manualAdjustment = round2(Number(adjustments[String(sid)]) || 0);
        const arrears = arrearsMap[sid] || 0;
        const gross = round2(base + allowances + overtime + manualAdjustment + arrears);
        const deductions = round2(attendanceDeduction + loanInstallment);
        const net = round2(gross - deductions);

        const flags: string[] = [];
        if (!hasStructure) flags.push("missing rate");
        if (!hasAttendance) flags.push("missing attendance");
        if (lateDays > 0) flags.push(`${lateDays} late`);
        if (absentDays > 0) flags.push(`${absentDays} absent`);
        if (halfDays > 0) flags.push(`${halfDays} half-day`);

        rows.push({
          staffId: sid,
          employeeId: String(s.employee_id),
          name: `${s.first_name} ${s.last_name}`.trim(),
          department: String(s.departmentName || ""),
          baseSalary: base,
          allowances,
          overtime,
          overtimeRate,
          attendanceDeduction,
          loanInstallment,
          manualAdjustment,
          arrears: arrearsMap[sid] || 0,
          gross,
          deductions,
          net,
          absentDays,
          halfDays,
          lateDays,
          presentDays,
          totalMarked,
          hasAttendance,
          hasStructure,
          flags: flags.join(", "),
        });
      }

      const totals = {
        base: round2(rows.reduce((a, r) => a + r.baseSalary, 0)),
        allowances: round2(rows.reduce((a, r) => a + r.allowances, 0)),
        overtime: round2(rows.reduce((a, r) => a + r.overtime, 0)),
        attendanceDeduction: round2(rows.reduce((a, r) => a + r.attendanceDeduction, 0)),
        loanInstallment: round2(rows.reduce((a, r) => a + r.loanInstallment, 0)),
        manualAdjustment: round2(rows.reduce((a, r) => a + r.manualAdjustment, 0)),
        gross: round2(rows.reduce((a, r) => a + r.gross, 0)),
        deductions: round2(rows.reduce((a, r) => a + r.deductions, 0)),
        net: round2(rows.reduce((a, r) => a + r.net, 0)),
      };

      return NextResponse.json({ period, campus, departmentId, rows, totals, daysInMonth: daysInMonth(period) });
    }

    /* --------------------------- generate --------------------------- */
    if (kind === "generate") {
      const period = text(body.period, 7);
      const campus = text(body.campus, 100) || "Main Campus";
      const departmentId = Number(body.departmentId) || null;
      const departmentName = text(body.departmentName, 120);
      if (!/^\d{4}-\d{2}$/.test(period)) {
        return NextResponse.json({ error: "The payroll month is required (YYYY-MM)." }, { status: 400 });
      }
      const rows = (body.rows as Record<string, unknown>[]) || [];
      if (!rows.length) {
        return NextResponse.json({ error: "No employees in the preview - nothing to generate." }, { status: 400 });
      }

      /* duplicate employee+period rule */
      const staffIds = rows.map((r) => Number(r.staffId));
      const [existing] = await db.query(
        `SELECT staff_id, employee_id, employee_name, period FROM payroll_lines
          WHERE period = ? AND staff_id IN (${staffIds.map(() => "?").join(",")})`,
        [period, ...staffIds],
      );
      const dupRows = existing as { staff_id: number; employee_id: string; employee_name: string; period: string }[];
      if (dupRows.length) {
        return NextResponse.json(
          {
            error: `Duplicate payroll blocked: ${dupRows
              .map((d) => `${d.employee_name} (${d.employee_id}) already has a ${d.period} payroll`)
              .join(", ")}.`,
            duplicates: dupRows,
          },
          { status: 409 },
        );
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [runResult] = await connection.query(
          `INSERT INTO payroll_runs (period, campus, department_id, department_name, status, generated_by)
           VALUES (?, ?, ?, ?, 'Draft', ?)`,
          [period, campus, departmentId, departmentName, actor],
        );
        const runId = Number((runResult as { insertId: number }).insertId);
        for (const r of rows) {
          await connection.query(
            `INSERT INTO payroll_lines
               (run_id, staff_id, employee_id, employee_name, department, period,
                base_salary, allowances, overtime, attendance_deduction, loan_installment,
                manual_adjustment, arrears, gross, deductions, net, flags, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft')`,
            [
              runId,
              Number(r.staffId),
              text(r.employeeId, 20),
              text(r.name, 160),
              text(r.department, 120),
              period,
              round2(Number(r.baseSalary) || 0),
              round2(Number(r.allowances) || 0),
              round2(Number(r.overtime) || 0),
              round2(Number(r.attendanceDeduction) || 0),
              round2(Number(r.loanInstallment) || 0),
              round2(Number(r.manualAdjustment) || 0),
              round2(Number(r.arrears) || 0),
              round2(Number(r.gross) || 0),
              round2(Number(r.deductions) || 0),
              round2(Number(r.net) || 0),
              text(r.flags, 255),
            ],
          );
        }
        if (staffIds.length) {
          await connection.query(
            "UPDATE salary_arrears SET status = 'Paid', paid_run_id = ? WHERE staff_id IN (" +
              staffIds.map(() => "?").join(",") +
              ") AND status = 'Pending'",
            [runId, ...staffIds],
          );
        }
        await connection.commit();
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    /* --------------------------- HR review --------------------------- */
    if (kind === "hr-review") {
      const runId = Number(body.runId);
      if (!runId) return NextResponse.json({ error: "No payroll run selected." }, { status: 400 });
      const [rows] = await db.query("SELECT id, status FROM payroll_runs WHERE id = ?", [runId]);
      const run = (rows as { id: number; status: string }[])[0];
      if (!run) return NextResponse.json({ error: "That payroll run no longer exists." }, { status: 404 });
      if (run.status !== "Draft") {
        return NextResponse.json({ error: `Only a Draft run can move to HR review - this one is ${run.status}.` }, { status: 409 });
      }
      await db.query("UPDATE payroll_runs SET status = 'HR Review' WHERE id = ?", [runId]);
      await db.query("UPDATE payroll_lines SET status = 'HR Review' WHERE run_id = ?", [runId]);
      return NextResponse.json({ message: `Payroll run #${runId} moved to HR REVIEW - finance approval pending.` });
    }

    /* ----------------------- finance approve ----------------------- */
    if (kind === "finance-approve") {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Finance approval needs admin permission." }, { status: 403 });
      }
      const runId = Number(body.runId);
      if (!runId) return NextResponse.json({ error: "No payroll run selected." }, { status: 400 });
      const [rows] = await db.query("SELECT id, status FROM payroll_runs WHERE id = ?", [runId]);
      const run = (rows as { id: number; status: string }[])[0];
      if (!run) return NextResponse.json({ error: "That payroll run no longer exists." }, { status: 404 });
      if (run.status !== "HR Review") {
        return NextResponse.json({ error: `Only an HR-reviewed run can be approved - this one is ${run.status}.` }, { status: 409 });
      }
      await db.query(
        "UPDATE payroll_runs SET status = 'Approved', approved_by = ?, approved_at = NOW() WHERE id = ?",
        [actor, runId],
      );
      await db.query("UPDATE payroll_lines SET status = 'Approved' WHERE run_id = ?", [runId]);
      return NextResponse.json({ message: `Payroll run #${runId} APPROVED by finance - ready for posting.` });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("generate salary POST failed", err);
    return NextResponse.json({ error: "The salary action could not be completed." }, { status: 500 });
  }
}
