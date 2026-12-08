import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Salary & Loan Management > Generate Salary Decrement (By Percentage) (PRD).
 *
 *   "Selection, percentage, effective date aur reason > nonnegative
 *    salary preview > HR/finance approval > future version. Loan
 *    deduction ya one-off penalty ko salary rate decrement ke taur
 *    par mix na karein."
 *
 * Contract:
 *  - A decrement is a VERSIONED change like an increment, but the
 *    salary only ever goes DOWN. The preview is nonnegative: if the
 *    decrement would push base or total below zero it is rejected.
 *  - Loan deductions and one-off penalties are NEVER mixed into a
 *    rate decrement - those live in the payroll line's deduction
 *    columns, not in the salary structure.
 *  - Past paid payroll is never rewritten; a back-dated decrement
 *    creates a NEGATIVE arrears record (recovery) that the next
 *    payroll line picks up.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const staffId = Number(url.searchParams.get("staffId"));

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [staffRows, structures, versions] = (await Promise.all([
      q("SELECT id, employee_id, first_name, last_name, department_id, campus, status FROM staff WHERE status IN ('Active','Probation') ORDER BY first_name, last_name"),
      q("SELECT staff_id, base_salary, allowances, attendance_deduction_rate, overtime_rate, is_active FROM salary_structures"),
      q(
        `SELECT v.*, s.first_name, s.last_name
           FROM salary_structure_versions v LEFT JOIN staff s ON s.id = v.staff_id
          WHERE v.increment_type = 'Decrement-Percentage' ${staffId ? "AND v.staff_id = ?" : ""}
          ORDER BY v.created_at DESC, v.id DESC LIMIT 100`,
        staffId ? [staffId] : [],
      ),
    ])) as [Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[]];

    const structMap: Record<number, Record<string, unknown>> = {};
    for (const st of structures) structMap[Number(st.staff_id)] = st;

    return NextResponse.json({
      options: {
        staff: staffRows.map((s) => ({
          id: Number(s.id),
          employeeId: String(s.employee_id),
          name: `${s.first_name} ${s.last_name}`.trim(),
          campus: String(s.campus),
          status: String(s.status),
          structure: structMap[Number(s.id)]
            ? {
                baseSalary: round2(Number(structMap[Number(s.id)].base_salary) || 0),
                allowances: round2(Number(structMap[Number(s.id)].allowances) || 0),
                isActive: Number(structMap[Number(s.id)].is_active) === 1,
              }
            : null,
        })),
      },
      versions: versions.map((v) => ({
        id: Number(v.id),
        staffId: Number(v.staff_id),
        employeeId: String(v.employee_id),
        employeeName: String(v.employee_name || `${v.first_name || ""} ${v.last_name || ""}`.trim()),
        effectiveDate: String(v.effective_date).slice(0, 10),
        baseSalary: round2(Number(v.base_salary) || 0),
        allowances: round2(Number(v.allowances) || 0),
        incrementType: String(v.increment_type),
        incrementValue: round2(Number(v.increment_value) || 0),
        appliedOn: String(v.applied_on),
        reason: String(v.reason || ""),
        status: String(v.status),
        approvedBy: v.approved_by ? String(v.approved_by) : "",
        approvedAt: v.approved_at ? String(v.approved_at) : "",
        createdAt: String(v.created_at || ""),
      })),
      userRole: user.role,
    });
  } catch (err) {
    console.error("decrement GET failed", err);
    return NextResponse.json({ error: "The decrement screen could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    const staffIds = (body.staffIds as number[]) || [];
    const percentage = round2(Number(body.percentage) || 0);
    const appliedOn = text(body.appliedOn, 10) === "Total" ? "Total" : "Base";
    const effectiveDate = text(body.effectiveDate, 10);
    const reason = text(body.reason, 255);

    if (kind === "preview") {
      if (!staffIds.length) return NextResponse.json({ error: "Select at least one employee." }, { status: 400 });
      if (!(percentage > 0)) return NextResponse.json({ error: "The percentage must be greater than zero." }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
        return NextResponse.json({ error: "The effective date is required." }, { status: 400 });
      }
      if (!reason) return NextResponse.json({ error: "The reason is required." }, { status: 400 });

      const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);
      const structures = await q(
        `SELECT staff_id, base_salary, allowances FROM salary_structures WHERE staff_id IN (${staffIds.map(() => "?").join(",")})`,
        staffIds,
      );
      const structMap: Record<number, { base: number; allowances: number }> = {};
      for (const st of structures as { staff_id: number; base_salary: string; allowances: string }[]) {
        structMap[Number(st.staff_id)] = { base: round2(Number(st.base_salary) || 0), allowances: round2(Number(st.allowances) || 0) };
      }
      const staffRows = await q(
        `SELECT id, employee_id, first_name, last_name FROM staff WHERE id IN (${staffIds.map(() => "?").join(",")})`,
        staffIds,
      );

      const rows: Record<string, unknown>[] = [];
      for (const s of staffRows as { id: number; employee_id: string; first_name: string; last_name: string }[]) {
        const st = structMap[Number(s.id)] || { base: 0, allowances: 0 };
        const currentTotal = round2(st.base + st.allowances);
        const baseForDecrement = appliedOn === "Base" ? st.base : currentTotal;
        const decrement = round2(baseForDecrement * (percentage / 100));
        const newBase = appliedOn === "Base" ? round2(st.base - decrement) : st.base;
        const newAllowances = appliedOn === "Total" ? round2(st.allowances - decrement) : st.allowances;
        if (newBase < 0 || newAllowances < 0 || newBase + newAllowances < 0) {
          return NextResponse.json({ error: `Decrement would make ${s.first_name} ${s.last_name}'s salary negative - blocked.` }, { status: 409 });
        }
        const newTotal = round2(newBase + newAllowances);
        rows.push({
          staffId: Number(s.id),
          employeeId: String(s.employee_id),
          name: `${s.first_name} ${s.last_name}`.trim(),
          currentBase: st.base,
          currentAllowances: st.allowances,
          currentTotal,
          appliedOn,
          baseForDecrement,
          decrement,
          newBase,
          newAllowances,
          newTotal,
          delta: round2(newTotal - currentTotal),
        });
      }

      return NextResponse.json({ percentage, appliedOn, effectiveDate, reason, rows });
    }

    if (kind === "save") {
      if (!staffIds.length) return NextResponse.json({ error: "Select at least one employee." }, { status: 400 });
      if (!(percentage > 0)) return NextResponse.json({ error: "The percentage must be greater than zero." }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
        return NextResponse.json({ error: "The effective date is required." }, { status: 400 });
      }
      if (!reason) return NextResponse.json({ error: "The reason is required." }, { status: 400 });

      const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);
      const structures = await q(
        `SELECT staff_id, base_salary, allowances FROM salary_structures WHERE staff_id IN (${staffIds.map(() => "?").join(",")})`,
        staffIds,
      );
      const structMap: Record<number, { base: number; allowances: number }> = {};
      for (const st of structures as { staff_id: number; base_salary: string; allowances: string }[]) {
        structMap[Number(st.staff_id)] = { base: round2(Number(st.base_salary) || 0), allowances: round2(Number(st.allowances) || 0) };
      }
      const staffRows = await q(
        `SELECT id, employee_id, first_name, last_name FROM staff WHERE id IN (${staffIds.map(() => "?").join(",")})`,
        staffIds,
      );

      const today = new Date().toISOString().slice(0, 10);
      const effDate = new Date(effectiveDate);
      const monthsElapsed = effDate < new Date(today)
        ? Math.max(0, (new Date(today).getFullYear() - effDate.getFullYear()) * 12 + (new Date(today).getMonth() - effDate.getMonth()))
        : 0;

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const ids: number[] = [];
        for (const s of staffRows as { id: number; employee_id: string; first_name: string; last_name: string }[]) {
          const st = structMap[Number(s.id)] || { base: 0, allowances: 0 };
          const currentTotal = round2(st.base + st.allowances);
          const baseForDecrement = appliedOn === "Base" ? st.base : currentTotal;
          const decrement = round2(baseForDecrement * (percentage / 100));
          const newBase = appliedOn === "Base" ? round2(st.base - decrement) : st.base;
          const newAllowances = appliedOn === "Total" ? round2(st.allowances - decrement) : st.allowances;
          if (newBase < 0 || newAllowances < 0 || newBase + newAllowances < 0) {
            throw new Error(`Decrement would make ${s.first_name} ${s.last_name}'s salary negative - blocked.`);
          }
          const monthlyDelta = round2((newBase + newAllowances) - currentTotal);

          const [res] = await connection.query(
            `INSERT INTO salary_structure_versions
               (staff_id, employee_id, employee_name, effective_date, base_salary, allowances,
                increment_type, increment_value, applied_on, reason, status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, 'Decrement-Percentage', ?, ?, ?, 'Draft', ?)`,
            [
              Number(s.id), String(s.employee_id), `${s.first_name} ${s.last_name}`.trim(), effectiveDate,
              newBase, newAllowances, percentage, appliedOn, reason, actor,
            ],
          );
          const versionId = Number((res as { insertId: number }).insertId);
          ids.push(versionId);

          if (monthsElapsed > 0 && monthlyDelta !== 0) {
            await connection.query(
              `INSERT INTO salary_arrears (staff_id, version_id, monthly_delta, months, total_amount, remaining_amount, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [Number(s.id), versionId, monthlyDelta, monthsElapsed, round2(monthlyDelta * monthsElapsed), round2(monthlyDelta * monthsElapsed), actor],
            );
          }
        }
        await connection.commit();
        return NextResponse.json({
          message: `Draft decrement saved for ${ids.length} employee(s) - ${percentage}% on ${appliedOn}, effective ${effectiveDate}.`,
          ids,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "approve") {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Approval needs admin permission." }, { status: 403 });
      }
      const versionIds = (body.versionIds as number[]) || [];
      if (!versionIds.length) return NextResponse.json({ error: "No version selected." }, { status: 400 });

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        for (const vid of versionIds) {
          const [rows] = await connection.query("SELECT * FROM salary_structure_versions WHERE id = ?", [vid]);
          const v = (rows as Record<string, unknown>[])[0];
          if (!v) continue;
          if (String(v.status) !== "Draft") continue;
          await connection.query(
            "UPDATE salary_structure_versions SET status = 'Approved', approved_by = ?, approved_at = NOW() WHERE id = ?",
            [actor, vid],
          );
          await connection.query(
            `UPDATE salary_structures SET base_salary = ?, allowances = ? WHERE staff_id = ?`,
            [Number(v.base_salary), Number(v.allowances), Number(v.staff_id)],
          );
        }
        await connection.commit();
        return NextResponse.json({ message: `${versionIds.length} decrement(s) APPROVED - salary structure updated.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("decrement POST failed", err);
    return NextResponse.json({ error: "The decrement action could not be completed." }, { status: 500 });
  }
}
