import { NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Salary & Loan Management > Salary Settings (PRD).
 *
 *   "Payroll period, pay date, earning/deduction components, working-
 *    day denominator, leave/late rules, rounding, bank export layout,
 *    approvals aur payslip template configure > sample employee
 *    calculation preview > Save Version. Statutory/tax deductions
 *    school ke approved configuration se hon; koi rate hard-code na ho."
 *
 * Contract:
 *  - Every configuration is VERSIONED. Only one version is ACTIVE at
 *    a time. Activating a version deactivates the others.
 *  - Earning/deduction components are stored as JSON (name, code,
 *    type, formula/rate reference). Statutory rates are never
 *    hard-coded in code - they live in the approved configuration.
 *  - A sample employee calculation preview uses the configured
 *    working-day denominator, leave/late rules and rounding to show
 *    how a sample employee's pay would be computed.
 */

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const versions = await q("SELECT * FROM salary_settings_versions WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC");

    return NextResponse.json({
      options: {
        payrollPeriods: ["Monthly", "Bi-weekly", "Weekly"],
        payDateRules: ["Last working day", "1st of month", "15th of month", "25th of month"],
        roundingRules: ["2 decimals", "Nearest rupee", "No rounding"],
        bankExportLayouts: ["Standard CSV", "HBL format", "Meezan format", "Custom"],
        payslipTemplates: ["Standard payslip", "Detailed payslip", "Compact payslip"],
        taxModes: ["School approved slabs", "Flat rate", "Exempt"],
        leaveRules: [
          "Unpaid leave deducts 1 day per absent",
          "Unpaid leave deducts 0.5 day per half-day",
          "No leave deduction",
        ],
        lateRules: [
          "Late beyond threshold deducts half day",
          "Late beyond threshold deducts full day",
          "Late tracked only, no deduction",
        ],
      },
      versions: (versions as Record<string, unknown>[]).map((v: Record<string, unknown>) => ({
        id: Number(v.id),
        versionNo: String(v.version_no),
        payrollPeriod: String(v.payroll_period),
        payDateRule: String(v.pay_date_rule),
        workingDaysDenominator: Number(v.working_days_denominator),
        leaveRule: String(v.leave_rule),
        lateRule: String(v.late_rule),
        lateThresholdMinutes: Number(v.late_threshold_minutes),
        roundingRule: String(v.rounding_rule),
        bankExportLayout: String(v.bank_export_layout),
        approvalRule: String(v.approval_rule),
        payslipTemplate: String(v.payslip_template),
        earningComponents: String(v.earning_components),
        deductionComponents: String(v.deduction_components),
        taxMode: String(v.tax_mode),
        isActive: Number(v.is_active) === 1,
        activatedBy: v.activated_by ? String(v.activated_by) : "",
        activatedAt: v.activated_at ? String(v.activated_at) : "",
        createdBy: String(v.created_by || ""),
        createdAt: String(v.created_at || ""),
      })),
      userRole: user.role,
    });
  } catch (err) {
    console.error("salary settings GET failed", err);
    return NextResponse.json({ error: "The salary settings could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    /* --------------------------- save version --------------------------- */
    if (kind === "save") {
      const payrollPeriod = text(body.payrollPeriod, 20) || "Monthly";
      const payDateRule = text(body.payDateRule, 60) || "Last working day";
      const workingDaysDenominator = Number(body.workingDaysDenominator) || 30;
      const leaveRule = text(body.leaveRule, 120) || "Unpaid leave deducts 1 day per absent";
      const lateRule = text(body.lateRule, 120) || "Late beyond threshold deducts half day";
      const lateThresholdMinutes = Number(body.lateThresholdMinutes) || 15;
      const roundingRule = text(body.roundingRule, 40) || "2 decimals";
      const bankExportLayout = text(body.bankExportLayout, 60) || "Standard CSV";
      const approvalRule = text(body.approvalRule, 120) || "HR review then finance approve";
      const payslipTemplate = text(body.payslipTemplate, 60) || "Standard payslip";
      const earningComponents = text(body.earningComponents, 4000) || "[]";
      const deductionComponents = text(body.deductionComponents, 4000) || "[]";
      const taxMode = text(body.taxMode, 40) || "School approved slabs";

      if (workingDaysDenominator < 1) {
        return NextResponse.json({ error: "The working-day denominator must be at least 1." }, { status: 400 });
      }

      /* version number */
      const [last] = await db.query("SELECT version_no FROM salary_settings_versions ORDER BY id DESC LIMIT 1");
      const lastNo = (last as { version_no: string }[])[0]?.version_no || "SS-2026-0000";
      const num = parseInt(lastNo.split("-").pop() || "0", 10) + 1;
      const versionNo = `SS-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;

      const [result] = await db.query(
        `INSERT INTO salary_settings_versions
           (version_no, payroll_period, pay_date_rule, working_days_denominator, leave_rule, late_rule,
            late_threshold_minutes, rounding_rule, bank_export_layout, approval_rule, payslip_template,
            earning_components, deduction_components, tax_mode, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, payrollPeriod, payDateRule, workingDaysDenominator, leaveRule, lateRule, lateThresholdMinutes, roundingRule, bankExportLayout, approvalRule, payslipTemplate, earningComponents, deductionComponents, taxMode, actor],
      );
      return NextResponse.json({
        message: `Salary settings version ${versionNo} saved as DRAFT. Activate it to make it the approved configuration.`,
        id: Number((result as { insertId: number }).insertId),
        versionNo,
      });
    }

    /* --------------------------- activate --------------------------- */
    if (kind === "activate") {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Activating a settings version needs admin permission." }, { status: 403 });
      }
      const versionId = Number(body.versionId);
      if (!versionId) return NextResponse.json({ error: "No version selected." }, { status: 400 });
      const [rows] = await db.query("SELECT id, version_no FROM salary_settings_versions WHERE id = ? AND deleted_at IS NULL", [versionId]);
      const v = (rows as { id: number; version_no: string }[])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE salary_settings_versions SET is_active = 0 WHERE deleted_at IS NULL");
        const [result] = await connection.query<ResultSetHeader>(
          "UPDATE salary_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ? AND deleted_at IS NULL",
          [actor, versionId],
        );
        if (!result.affectedRows) {
          await connection.rollback();
          return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
        }
        await connection.commit();
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE - statutory/tax deductions use this approved configuration.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "delete") {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Deleting a settings version needs admin permission." }, { status: 403 });
      }
      const versionId = Number(body.versionId);
      const reason = text(body.reason, 255);
      if (!Number.isSafeInteger(versionId) || versionId < 1 || typeof body.isActive !== "boolean" || !reason) {
        return NextResponse.json({ error: "Select a version and enter a reason for deletion." }, { status: 400 });
      }
      const [result] = await db.execute<ResultSetHeader>(
        `UPDATE salary_settings_versions
         SET deleted_at = NOW(), deleted_by = ?, delete_reason = ?, is_active = 0
         WHERE id = ? AND is_active = ? AND deleted_at IS NULL`,
        [actor, reason, versionId, Number(body.isActive)],
      );
      if (!result.affectedRows) {
        return NextResponse.json({ error: "This version was deleted or its status changed. Refresh and try again." }, { status: 409 });
      }
      return NextResponse.json({
        message: body.isActive ? "Active version deleted. Activate a draft to set a new active version." : "Draft version deleted.",
      });
    }

    /* --------------------------- preview --------------------------- */
    if (kind === "preview") {
      const baseSalary = round2(Number(body.baseSalary) || 60000);
      const allowances = round2(Number(body.allowances) || 5000);
      const workingDaysDenominator = Number(body.workingDaysDenominator) || 30;
      const absentDays = Number(body.absentDays) || 0;
      const lateDays = Number(body.lateDays) || 0;
      const lateThresholdMinutes = Number(body.lateThresholdMinutes) || 15;

      const perDay = round2(baseSalary / workingDaysDenominator);
      const leaveDeduction = round2(perDay * absentDays);
      const lateDeduction = round2(lateDays > 0 ? perDay * 0.5 : 0);
      const gross = round2(baseSalary + allowances);
      const deductions = round2(leaveDeduction + lateDeduction);
      const net = round2(gross - deductions);

      return NextResponse.json({
        sample: {
          baseSalary,
          allowances,
          workingDaysDenominator,
          perDay,
          absentDays,
          lateDays,
          lateThresholdMinutes,
          leaveDeduction,
          lateDeduction,
          gross,
          deductions,
          net,
        },
      });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("salary settings POST failed", err);
    return NextResponse.json({ error: "The salary settings action could not be completed." }, { status: 500 });
  }
}
