import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Salary & Loan Management > Generate Salary Increment (By Percentage) (PRD).
 *
 *   "Employees/components, percentage, effective date, reason > current/
 *    new salary preview > approval > salary version save. Example base
 *    par apply ho ya total salary par, selected base clearly show. Past
 *    paid payroll unchanged; authorized arrears next payroll line mein."
 *
 * Contract:
 *  - An increment is a VERSIONED change: a Draft row per selected
 *    employee with the current and the new figures, the percentage,
 *    whether it applies to the BASE or the TOTAL, the effective date
 *    and the reason. Nothing touches salary_structures until approval.
 *  - Past paid payroll is never rewritten - the payroll_lines already
 *    stored their base/allowances. An approved, back-dated increment
 *    creates an ARREARS record (monthly delta x elapsed months) that
 *    the next payroll line picks up. Authorized arrears never vanish.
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
          ${staffId ? "WHERE v.staff_id = ?" : ""}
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
    console.error("increment GET failed", err);
    return NextResponse.json({ error: "The increment screen could not be loaded." }, { status: 500 });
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

    /* --------------------------- preview --------------------------- */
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

      const rows = (staffRows as { id: number; employee_id: string; first_name: string; last_name: string }[]).map((s) => {
        const st = structMap[Number(s.id)] || { base: 0, allowances: 0 };
        const currentTotal = round2(st.base + st.allowances);
        const baseForIncrement = appliedOn === "Base" ? st.base : currentTotal;
        const increment = round2(baseForIncrement * (percentage / 100));
        const newBase = appliedOn === "Base" ? round2(st.base + increment) : st.base;
        const newAllowances = appliedOn === "Total" ? round2(st.allowances + increment) : st.allowances;
        const newTotal = round2(newBase + newAllowances);
        return {
          staffId: Number(s.id),
          employeeId: String(s.employee_id),
          name: `${s.first_name} ${s.last_name}`.trim(),
          currentBase: st.base,
          currentAllowances: st.allowances,
          currentTotal,
          appliedOn,
          baseForIncrement,
          increment,
          newBase,
          newAllowances,
          newTotal,
          delta: round2(newTotal - currentTotal),
        };
      });

      return NextResponse.json({ percentage, appliedOn, effectiveDate, reason, rows });
    }

    /* --------------------------- save --------------------------- */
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
          const baseForIncrement = appliedOn === "Base" ? st.base : currentTotal;
          const increment = round2(baseForIncrement * (percentage / 100));
          const newBase = appliedOn === "Base" ? round2(st.base + increment) : st.base;
          const newAllowances = appliedOn === "Total" ? round2(st.allowances + increment) : st.allowances;
          const monthlyDelta = round2((newBase + newAllowances) - currentTotal);

          const [res] = await connection.query(
            `INSERT INTO salary_structure_versions
               (staff_id, employee_id, employee_name, effective_date, base_salary, allowances,
                increment_type, increment_value, applied_on, reason, status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, 'Percentage', ?, ?, ?, 'Draft', ?)`,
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
          message: `Draft increment saved for ${ids.length} employee(s) - ${percentage}% on ${appliedOn}, effective ${effectiveDate}. Arrears created for back-dated months.`,
          ids,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    /* --------------------------- approve --------------------------- */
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
            `UPDATE salary_structures
                SET base_salary = ?, allowances = ?
              WHERE staff_id = ?`,
            [Number(v.base_salary), Number(v.allowances), Number(v.staff_id)],
          );
        }
        await connection.commit();
        return NextResponse.json({ message: `${versionIds.length} increment(s) APPROVED - salary structure updated; past payroll unchanged.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("increment POST failed", err);
    return NextResponse.json({ error: "The increment action could not be completed." }, { status: 500 });
  }
}
