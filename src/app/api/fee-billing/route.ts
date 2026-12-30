import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { money } from "@/lib/fee-payments";
import {
  advanceBalance,
  billingEntries,
  collectionEntries,
  computeLine,
  cutoffFor,
  deriveInvoiceStatus,
  duplicateKey,
  isBalanced,
  monthRange,
  outstandingFor,
  round2,
  text,
  type ChargeType,
} from "@/lib/fee-rules";

/**
 * Generate Monthly Fee (PRD module 17, the billing half).
 *
 * THE FLOW THE PRD SETS
 *
 *   1. campus / session, billing month, class-section OR selected students,
 *      issue and due dates
 *   2. load the active fee plan, the effective-date discount, the transport
 *      inclusion policy and the charges already generated, and show a
 *      per-student preview. Transferred and left students get the billing
 *      cutoff applied.
 *   3. fix the missing plan and the duplicates, then Generate Draft
 *      -> accountant review -> Issue.
 *
 *   The bulk job reports success and error counts, and a retry only touches
 *   the records that failed. Issued invoices appear in the portal and the
 *   voucher list; the notification is queued separately.
 *
 * WHAT THIS ROUTE WILL NOT DO
 *
 *   - It will not generate the same charge twice for a student, a fee head,
 *     a service period and a charge type. The rule is in the database, and
 *     the preview says so before the job is even run.
 *   - It will not issue a draft with an error in it. A record that cannot
 *     be built is an ERROR record, and the job stops short of Issue until
 *     the errors are gone.
 *   - It will not delete or overwrite a posted invoice. A correction is an
 *     adjustment or a reversal, with its own approval.
 */

type PlanRow = {
  id: number;
  campus: string;
  sessionName: string;
  className: string;
  sectionName: string;
  feeHead: string;
  chargeType: ChargeType;
  amount: number;
  frequency: string;
  effectiveFrom: string;
  effectiveTo: string;
  includeTransport: number;
  taxName: string;
  taxRate: number;
  isActive: number;
};

type StudentRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  rollNumber: string;
  familyCode: string;
  enrollmentId: number;
  sessionName: string;
  enrollmentStatus: string;
  enrollmentStart: string;
  enrollmentEnd: string;
};

/** The code of each head, so a charge carries the identity it billed with. */
async function headCodeMap() {
  const [rows] = await db.query("SELECT name, code FROM fee_types WHERE code IS NOT NULL AND code <> ''");
  return new Map((rows as { name: string; code: string }[]).map((row) => [row.name, row.code]));
}

function actorOf(user: { name?: string; email?: string } | null): string {  return text(user?.name, 120) || text(user?.email, 120) || "unknown";
}

/** The students a billing run covers, with their enrollment. */
async function loadStudents(scope: {
  campus: string;
  sessionName: string;
  className: string;
  sectionName: string;
  admissionNos: string[];
}): Promise<StudentRow[]> {
  const where = ["s.status IN ('Active', 'On Leave')"];
  const values: string[] = [];
  const campus = "COALESCE(e.campus, s.campus)";
  const className = "e.class_name";
  const sectionName = "e.section_name";

  if (scope.campus) {
    where.push(`${campus} = ?`);
    values.push(scope.campus);
  }
  if (scope.className) {
    where.push(`${className} = ?`);
    values.push(scope.className);
  }
  if (scope.sectionName) {
    where.push(`${sectionName} = ?`);
    values.push(scope.sectionName);
  }
  if (scope.admissionNos.length) {
    where.push(`s.admission_no IN (${scope.admissionNos.map(() => "?").join(",")})`);
    values.push(...scope.admissionNos);
  }
  const [rows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, ${className} AS className,
            ${sectionName} AS sectionName, ${campus} AS campus, COALESCE(e.roll_number,'') AS rollNumber,
            COALESCE(s.family_code, '') AS familyCode,
            e.id AS enrollmentId, e.session_name AS sessionName,
            e.status AS enrollmentStatus,
            DATE_FORMAT(e.created_at, '%Y-%m-%d') AS enrollmentStart,
            '' AS enrollmentEnd
       FROM students s
       JOIN student_enrollments e
              ON e.admission_no = s.admission_no AND e.session_name = ?
             AND e.status IN ('Active', 'Completed')
      WHERE ${where.join(" AND ")}
      ORDER BY s.full_name, s.admission_no`,
    [scope.sessionName, ...values],
  );
  return rows as StudentRow[];
}

/** The fee plans that apply to a scope and a date. */
async function loadPlans(scope: { campus: string; sessionName: string; onDate: string }): Promise<PlanRow[]> {
  const [rows] = await db.query(
    `SELECT id, campus, session_name AS sessionName, class_name AS className,
            COALESCE(section_name, '') AS sectionName, fee_head AS feeHead, charge_type AS chargeType,
            amount, frequency, DATE_FORMAT(effective_from, '%Y-%m-%d') AS effectiveFrom,
            COALESCE(DATE_FORMAT(effective_to, '%Y-%m-%d'), '') AS effectiveTo,
            include_transport AS includeTransport, COALESCE(tax_name, '') AS taxName, tax_rate AS taxRate,
            is_active AS isActive
       FROM fee_plans
      WHERE is_active = 1
        AND (campus = ? OR ? = '')
        AND (session_name = ? OR ? = '')
        AND effective_from <= ?
        AND (effective_to IS NULL OR effective_to >= ?)
      ORDER BY class_name, fee_head`,
    [scope.campus, scope.campus, scope.sessionName, scope.sessionName, scope.onDate, scope.onDate],
  );
  return rows as unknown as PlanRow[];
}

/** The charges already generated for a month, so duplicates are caught. */
async function loadExistingCharges(scope: { campus: string; sessionName: string; month: string }) {
  const [rows] = await db.query(
    `SELECT c.id, c.admission_no AS admissionNo, c.fee_head AS feeHead, c.charge_type AS chargeType,
            DATE_FORMAT(c.service_period_start, '%Y-%m-%d') AS servicePeriodStart,
            DATE_FORMAT(c.service_period_end, '%Y-%m-%d') AS servicePeriodEnd,
            c.dup_key AS dupKey, c.unique_reference AS uniqueReference, c.amount
       FROM fee_charges c
       JOIN fee_invoices i ON i.id = c.invoice_id
      WHERE c.service_month = ?
        AND (i.session_name = ? OR ? = '')
        AND (i.campus = ? OR ? = '')
        AND i.status <> 'Voided'`,
    [scope.month, scope.sessionName, scope.sessionName, scope.campus, scope.campus],
  );
  return rows as unknown as {
    id: number;
    admissionNo: string;
    feeHead: string;
    chargeType: string;
    servicePeriodStart: string;
    servicePeriodEnd: string;
    dupKey: string;
    uniqueReference: string;
    amount: number;
  }[];
}

/** The fee heads, so the missing-plan error can say what is missing. */
async function loadFeeHeads() {
  const [rows] = await db.query(
    "SELECT name FROM fee_types WHERE status = 'Active' ORDER BY name",
  );
  return (rows as { name: string }[]).map((row) => row.name);
}

/**
 * THE PER-STUDENT PREVIEW.
 *
 * Every student gets a line, and every line says one of three things:
 * ready, a warning, or an error. An error is something the accountant has
 * to fix before a draft can be issued.
 */
/** Approved overrides: per student, per head name, the amount that wins. */
async function loadApprovedOverrides(campus: string) {
  const [rows] = await db.query(
    `SELECT o.admission_no AS admissionNo, o.head_name AS headName, o.amount, o.reason
       FROM fee_structure_overrides o
       JOIN students s ON s.admission_no = o.admission_no
      WHERE o.status = 'Approved' AND s.campus = ?`,
    [campus],
  );
  const map = new Map<string, Map<string, { amount: number; reason: string }>>();
  for (const row of rows as { admissionNo: string; headName: string; amount: string | number; reason: string }[]) {
    const perStudent = map.get(row.admissionNo) ?? new Map<string, { amount: number; reason: string }>();
    perStudent.set(row.headName, { amount: Number(row.amount) || 0, reason: row.reason });
    map.set(row.admissionNo, perStudent);
  }
  return map;
}

/**
 * Approved family discounts in force on a date: one rule per family -
 * the family discount is taken once, never stacked with a second rule.
 */
async function loadApprovedFamilyDiscounts(campus: string, sessionName: string, onDate: string) {
  const [rules] = await db.query(
    `SELECT r.id, r.family_code AS familyCode, r.rule_name AS ruleName, r.discount_type AS discountType,
            r.discount_value AS discountValue
       FROM fee_family_discount_rules r
      WHERE r.campus = ? AND r.session_name = ? AND r.status = 'Approved'
        AND r.effective_from <= ?
        AND (r.effective_to IS NULL OR r.effective_to >= ?)
      ORDER BY r.effective_from DESC, r.id DESC`,
    [campus, sessionName, onDate, onDate],
  );
  const map = new Map<string, { ruleName: string; discountType: string; discountValue: number; heads: { headCode: string; headName: string }[] }>();
  for (const rule of rules as {
    id: number;
    familyCode: string;
    ruleName: string;
    discountType: string;
    discountValue: string;
  }[]) {
    // the first rule wins for its family - one discount at a time
    if (map.has(rule.familyCode)) continue;
    const [heads] = await db.query(
      "SELECT head_code, head_name FROM fee_family_discount_heads WHERE rule_id = ? ORDER BY priority, id",
      [rule.id],
    );
    map.set(rule.familyCode, {
      ruleName: rule.ruleName,
      discountType: rule.discountType,
      discountValue: Number(rule.discountValue) || 0,
      heads: (heads as { head_code: string; head_name: string }[]).map((head) => ({
        headCode: head.head_code,
        headName: head.head_name,
      })),
    });
  }
  return map;
}

/**
 * Approved student concessions in force on a date, in approval order.
 *
 * Stacking rule, exactly as the Discounted Students screen previews it:
 * ONE discount per head, never summed - the family discount (applied
 * first) wins its heads, a concession fills the heads the family rule
 * did not discount, and where two concessions claim the same head the
 * first approved wins. Only status = 'Approved' is ever read, so a
 * draft, rejected or cancelled concession never reaches a bill, and an
 * expired one (effective_to passed) stops being read on its own - paid
 * history is never touched.
 */
async function loadApprovedStudentConcessions(campus: string, sessionName: string, onDate: string) {
  const [rows] = await db.query(
    `SELECT c.id, c.admission_no AS admissionNo, c.discount_type AS discountType, c.discount_value AS discountValue
       FROM fee_concessions c
      WHERE c.campus = ? AND c.session_name = ? AND c.status = 'Approved'
        AND c.effective_from <= ?
        AND (c.effective_to IS NULL OR c.effective_to >= ?)
      ORDER BY c.approved_at, c.id`,
    [campus, sessionName, onDate, onDate],
  );
  const map = new Map<string, { id: number; discountType: string; discountValue: number; heads: { headName: string }[] }[]>();
  for (const row of rows as { id: number; admissionNo: string; discountType: string; discountValue: string }[]) {
    const [heads] = await db.query(
      "SELECT head_name FROM fee_concession_heads WHERE concession_id = ? ORDER BY priority, id",
      [row.id],
    );
    const list = map.get(row.admissionNo) ?? [];
    list.push({
      id: row.id,
      discountType: row.discountType,
      discountValue: Number(row.discountValue) || 0,
      heads: (heads as { head_name: string }[]).map((head) => ({ headName: head.head_name })),
    });
    map.set(row.admissionNo, list);
  }
  return map;
}

async function buildPreview(input: {
  campus: string;
  sessionName: string;
  billingMonth: string;
  className: string;
  sectionName: string;
  admissionNos: string[];
  issueDate: string;
  dueDate: string;
  includeTransport: boolean;
  transportRouteId: number;
}) {
  const period = monthRange(input.billingMonth);
  let selectedRoute: { id: number; name: string; monthlyFee: number } | null = null;
  if (input.transportRouteId) {
    const [routes] = await db.query(
      "SELECT id, name, monthly_fee AS monthlyFee FROM transport_routes WHERE id = ? AND campus = ? AND status = 'Active'",
      [input.transportRouteId, input.campus],
    );
    selectedRoute = (routes as { id: number; name: string; monthlyFee: number }[])[0] ?? null;
    if (!selectedRoute) throw new Error("The selected transport route is unavailable for this campus.");
  }
  const plans = await loadPlans({
    campus: input.campus,
    sessionName: input.sessionName,
    onDate: input.issueDate,
  });
  const students = await loadStudents({
    campus: input.campus,
    sessionName: input.sessionName,
    className: input.className,
    sectionName: input.sectionName,
    admissionNos: input.admissionNos,
  });
  const existing = await loadExistingCharges({
    campus: input.campus,
    sessionName: input.sessionName,
    month: input.billingMonth,
  });
  const feeHeads = await loadFeeHeads();
  const overrides = await loadApprovedOverrides(input.campus);
  const familyRules = await loadApprovedFamilyDiscounts(input.campus, input.sessionName, input.issueDate);
  const studentConcessions = await loadApprovedStudentConcessions(input.campus, input.sessionName, input.issueDate);

  const existingKeys = new Set(existing.map((row) => `${row.dupKey}|${row.uniqueReference}`));

  const rows = students.map((student) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const lines: {
      feeHead: string;
      chargeType: ChargeType;
      amount: number;
      discountAmount: number;
      taxName: string;
      taxRate: number;
      taxAmount: number;
      netAmount: number;
      dueDate: string;
      duplicate: boolean;
      concessionId: number | null;
    }[] = [];

    const cutoff = cutoffFor(
      {
        startDate: student.enrollmentStart,
        endDate: student.enrollmentEnd,
        status: student.enrollmentStatus,
      },
      period.start,
      period.end,
    );
    if (!cutoff.billable) errors.push(cutoff.reason);
    if (cutoff.billable && cutoff.reason) warnings.push(cutoff.reason);

    // The plans that fit this student's class and section. The monthly
    // bill only carries the recurring rate - one-time heads bill through
    // their own flows, or a structure's opening year.
    const studentPlans = plans.filter(
      (plan) =>
        plan.frequency === "Monthly" &&
        (!plan.className || plan.className === student.className) &&
        (!plan.sectionName || plan.sectionName === student.sectionName) &&
        (plan.chargeType !== "Transport" || selectedRoute !== null || input.includeTransport),
    );

    if (selectedRoute && !studentPlans.some((plan) => plan.chargeType === "Transport")) {
      errors.push("No active monthly transport fee plan is configured for this class and session.");
    }

    if (!studentPlans.length) {
      errors.push(
        feeHeads.length
          ? "No active fee plan for this class in this session."
          : "No fee head is configured yet.",
      );
    }

    const overriddenHeads = new Set<string>();
    for (const plan of studentPlans) {
      const periodEnd = cutoff.billable ? cutoff.periodEnd : period.end;
      const key = duplicateKey({
        admissionNo: student.admissionNo,
        feeHead: plan.feeHead,
        servicePeriodStart: period.start,
        servicePeriodEnd: periodEnd,
        chargeType: plan.chargeType,
      });
      const duplicate = existingKeys.has(`${key}|`);
      if (duplicate) {
        errors.push(
          `${plan.feeHead} was already charged for ${input.billingMonth}. A second charge needs an explicit unique reference.`,
        );
      }
      // an approved override of this student supersedes the plan's amount
      const override = overrides.get(student.admissionNo)?.get(plan.feeHead);
      const unitAmount = plan.chargeType === "Transport" && selectedRoute
        ? Number(selectedRoute.monthlyFee) || 0
        : override ? override.amount : Number(plan.amount) || 0;
      const money = computeLine({
        quantity: 1,
        unitAmount,
        discountAmount: 0,
        taxRate: Number(plan.taxRate) || 0,
      });
      if (override && !(plan.chargeType === "Transport" && selectedRoute)) {
        overriddenHeads.add(plan.feeHead);
        warnings.push(
          `Fee override on ${plan.feeHead}: amount ${unitAmount.toFixed(2)} (reason: ${override.reason}).`,
        );
      }
      lines.push({
        feeHead: plan.feeHead,
        chargeType: plan.chargeType,
        amount: money.amount,
        discountAmount: 0,
        taxName: plan.taxName,
        taxRate: Number(plan.taxRate) || 0,
        taxAmount: money.taxAmount,
        netAmount: money.netAmount,
        dueDate: input.dueDate,
        duplicate,
        concessionId: null,
      });
    }

    // The family discount applies from its approved effective date,
    // once per head: never against a second rule, never where an
    // individual override already fixed the amount.
    const familyRule = student.familyCode ? familyRules.get(student.familyCode) : undefined;
    if (familyRule) {
      let fixedPool = familyRule.discountType === "Fixed" ? round2(familyRule.discountValue) : 0;
      for (const head of familyRule.heads) {
        const line = lines.find((entry) => entry.feeHead === head.headName);
        if (!line || line.duplicate || overriddenHeads.has(head.headName) || line.discountAmount > 0) continue;
        let discount = 0;
        if (familyRule.discountType === "Percent") {
          discount = round2((line.amount * familyRule.discountValue) / 100);
        } else {
          discount = Math.min(round2(fixedPool), line.amount);
          fixedPool = round2(fixedPool - discount);
        }
        discount = Math.min(discount, line.amount);
        if (discount <= 0) continue;
        const money = computeLine({ quantity: 1, unitAmount: line.amount, discountAmount: discount, taxRate: Number(line.taxRate) });
        line.discountAmount = discount;
        line.taxAmount = money.taxAmount;
        line.netAmount = money.netAmount;
        warnings.push(
          `Family discount on ${head.headName} (rule: ${familyRule.ruleName}): -${discount.toFixed(2)}.`,
        );
      }
    }

    // The student concession applies from its approved effective date.
    // Stacking rule, exactly as the Discounted Students screen previews
    // it: ONE discount per head, never summed - the family discount
    // already won its heads, this fills the rest, and where two
    // concessions claim the same head the first approved wins. Never
    // against an override or a duplicate charge. The stamped concession
    // id lets the report measure the real concession money per bill.
    for (const concession of studentConcessions.get(student.admissionNo) ?? []) {
      let fixedPool = concession.discountType === "Fixed" ? round2(concession.discountValue) : 0;
      for (const head of concession.heads) {
        const line = lines.find((entry) => entry.feeHead === head.headName);
        if (!line || line.duplicate || overriddenHeads.has(head.headName) || line.discountAmount > 0) continue;
        let discount = 0;
        if (concession.discountType === "Percent") {
          discount = round2((line.amount * concession.discountValue) / 100);
        } else {
          discount = Math.min(round2(fixedPool), line.amount);
          fixedPool = round2(fixedPool - discount);
        }
        discount = Math.min(discount, line.amount);
        if (discount <= 0) continue;
        const money = computeLine({ quantity: 1, unitAmount: line.amount, discountAmount: discount, taxRate: Number(line.taxRate) });
        line.discountAmount = discount;
        line.taxAmount = money.taxAmount;
        line.netAmount = money.netAmount;
        line.concessionId = concession.id;
        warnings.push(
          `Concession on ${head.headName} (ref CONC-${String(concession.id).padStart(4, "0")}): -${discount.toFixed(2)}.`,
        );
      }
    }

    const net = round2(lines.reduce((sum, line) => sum + line.netAmount, 0));

    return {
      admissionNo: student.admissionNo,
      studentName: student.studentName,
      className: student.className,
      sectionName: student.sectionName,
      campus: student.campus,
      rollNumber: student.rollNumber,
      enrollmentId: student.enrollmentId || null,
      cutoffNote: cutoff.reason,
      lines,
      net,
      errors,
      warnings,
      status: errors.length ? "Error" : "Ready",
    };
  });

  return {
    rows,
    plans: plans.map((plan) => ({
      id: plan.id,
      className: plan.className,
      sectionName: plan.sectionName,
      feeHead: plan.feeHead,
      chargeType: plan.chargeType,
      amount: Number(plan.amount) || 0,
      frequency: plan.frequency,
      effectiveFrom: plan.effectiveFrom,
      effectiveTo: plan.effectiveTo,
      taxName: plan.taxName,
      taxRate: Number(plan.taxRate) || 0,
    })),
    feeHeads,
    summary: {
      students: rows.length,
      ready: rows.filter((row) => row.status === "Ready").length,
      errors: rows.filter((row) => row.status === "Error").length,
      net: round2(rows.reduce((sum, row) => sum + row.net, 0)),
      existingCharges: existing.length,
    },
  };
}

/* ------------------------------------------------------------------ *
 * The custom fee: a one-time charge.
 *
 * "Existing monthly charge duplicate na kare; taxable/refundable
 *  behavior fee head se aaye."
 *
 * So the head carries the behaviour (refundable from its structure, tax
 * from the tax rules), and the run refuses to raise a charge that a
 * student already has for the same period.
 * ------------------------------------------------------------------ */

/** Every fee head the school can charge, with the behaviour it carries. */
async function loadFeeHeadsWithBehaviour(campus: string) {
  const [types] = await db.query(
    "SELECT name, campus, COALESCE(description, '') AS description FROM fee_types WHERE status = 'Active' AND (campus = ? OR ? = '') ORDER BY name",
    [campus, campus],
  );
  const [structures] = await db.query(
    "SELECT fee_type AS feeHead, MAX(refundable) AS refundable FROM fee_structures WHERE status = 'Active' GROUP BY fee_type",
  );
  const [taxes] = await db.query(
    "SELECT fee_head AS feeHead, tax_name AS taxName, tax_rate AS taxRate FROM fee_tax_rules WHERE is_active = 1",
  );
  const [plans] = await db.query(
    "SELECT fee_head AS feeHead, tax_name AS taxName, tax_rate AS taxRate FROM fee_plans WHERE is_active = 1",
  );

  const refundable = new Map<string, number>();
  for (const row of structures as { feeHead: string; refundable: number }[]) {
    refundable.set(row.feeHead, Number(row.refundable) === 1 ? 1 : 0);
  }
  const tax = new Map<string, { name: string; rate: number }>();
  for (const row of [...(taxes as { feeHead: string; taxName: string; taxRate: number }[]), ...(plans as { feeHead: string; taxName: string; taxRate: number }[])]) {
    if (!row.taxName) continue;
    tax.set(row.feeHead, { name: row.taxName, rate: Number(row.taxRate) || 0 });
  }

  const names = new Set<string>();
  for (const row of types as { name: string }[]) names.add(row.name);
  for (const row of structures as { feeHead: string }[]) names.add(row.feeHead);
  for (const row of plans as { feeHead: string }[]) names.add(row.feeHead);

  return [...names].sort().map((name) => {
    const rule = tax.get(name);
    const type = (types as { name: string; description: string }[]).find((row) => row.name === name);
    return {
      name,
      description: type?.description ?? "",
      refundable: Number(refundable.get(name)) === 1,
      taxable: Boolean(rule && rule.rate > 0),
      taxName: rule?.name ?? "",
      taxRate: rule?.rate ?? 0,
    };
  });
}

/** The per-student preview of a custom fee. */
async function buildCustomPreview(input: {
  campus: string;
  sessionName: string;
  feeHead: string;
  amount: number;
  reference: string;
  serviceDate: string;
  issueDate: string;
  dueDate: string;
  admissionNos: string[];
}) {
  const head = (await loadFeeHeadsWithBehaviour(input.campus)).find((row) => row.name === input.feeHead);
  const students = await loadStudents({
    campus: input.campus,
    sessionName: input.sessionName,
    className: "",
    sectionName: "",
    admissionNos: input.admissionNos,
  });
  const [existing] = await db.query(
    `SELECT c.admission_no AS admissionNo, c.fee_head AS feeHead, i.invoice_no AS invoiceNo, c.amount
       FROM fee_charges c JOIN fee_invoices i ON i.id = c.invoice_id
      WHERE c.admission_no IN (${input.admissionNos.length ? input.admissionNos.map(() => "?").join(",") : "0"})
        AND c.fee_head = ?
        AND c.service_period_start = ?
        AND i.status <> 'Voided'`,
    [...input.admissionNos, input.feeHead, input.serviceDate],
  );
  const existingByStudent = new Map<string, { invoiceNo: string; amount: number }>();
  for (const row of existing as { admissionNo: string; invoiceNo: string; amount: number }[]) {
    existingByStudent.set(row.admissionNo, { invoiceNo: row.invoiceNo, amount: Number(row.amount) || 0 });
  }

  const taxRate = head?.taxRate ?? 0;
  const amount = round2(input.amount);
  const money = computeLine({ quantity: 1, unitAmount: amount, discountAmount: 0, taxRate });

  const rows = students.map((student) => {
    const errors: string[] = [];
    const clash = existingByStudent.get(student.admissionNo);
    if (clash) {
      errors.push(
        `${student.studentName} already has a ${input.feeHead} charge for this period on ${clash.invoiceNo}. A custom fee cannot duplicate a charge that already exists.`,
      );
    }
    return {
      admissionNo: student.admissionNo,
      studentName: student.studentName,
      className: student.className,
      sectionName: student.sectionName,
      campus: student.campus,
      rollNumber: student.rollNumber,
      enrollmentId: student.enrollmentId || null,
      amount: money.amount,
      taxAmount: money.taxAmount,
      netAmount: money.netAmount,
      refundable: head?.refundable ?? false,
      taxable: money.taxAmount > 0,
      duplicate: Boolean(clash),
      errors,
      status: errors.length ? "Error" : "Ready",
    };
  });

  return {
    rows,
    head: head ?? { name: input.feeHead, description: "", refundable: false, taxable: false, taxName: "", taxRate: 0 },
    summary: {
      students: rows.length,
      ready: rows.filter((row) => row.status === "Ready").length,
      errors: rows.filter((row) => row.status === "Error").length,
      net: round2(rows.reduce((sum, row) => sum + row.netAmount, 0)),
      tax: round2(rows.reduce((sum, row) => sum + row.taxAmount, 0)),
    },
  };
}

/* ------------------------------------------------------------------ *
 * The transport fee: monthly service, priced by route or plan.
 *
 * "Month/date range*, routes/stops*, active riders*, fee basis aur due
 *  date choose > pickup start/end aur partial month policy calculate >
 *  preview > generate/issue. Monthly fee already transport charge include
 *  karti ho to yahan duplicate block. Route change effective date se
 *  pricing apply ho."
 *
 * A rider's month is split into LEGS: every assignment that overlaps the
 * service window contributes one leg, priced by ITS route or plan and
 * prorated to the days it actually ran. That is how a route that changed
 * on the 16th prices the month in two halves.
 * ------------------------------------------------------------------ */

/** A one-way rider pays only part of the route's monthly fee. */
const ONE_WAY_FACTOR = 0.6;

type TransportLeg = {
  routeId: number;
  routeName: string;
  stopName: string;
  direction: string;
  start: string;
  end: string;
  days: number;
  fullFee: number;
  factor: number;
  amount: number;
  taxRate: number;
  source: string;
  skipped: boolean;
  skipNote: string;
};

const dayCount = (start: string, end: string) =>
  Math.max(1, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000) + 1);

/** Every assignment that overlaps the window, with its route and stop. */
async function loadRiders(input: { campus: string; start: string; end: string; routeIds: number[]; admissionNos: string[] }) {
  const where = [
    "a.status <> 'Cancelled'",
    "(a.effective_from <= ? AND (a.effective_to IS NULL OR a.effective_to >= ?))",
  ];
  const values: (string | number)[] = [input.end, input.start];
  if (input.campus) {
    where.push("a.campus = ?");
    values.push(input.campus);
  }
  if (input.routeIds.length) {
    where.push(`a.route_id IN (${input.routeIds.map(() => "?").join(",")})`);
    values.push(...input.routeIds);
  }
  if (input.admissionNos.length) {
    where.push(`a.admission_no IN (${input.admissionNos.map(() => "?").join(",")})`);
    values.push(...input.admissionNos);
  }

  const [rows] = await db.query(
    `SELECT a.id, a.admission_no AS admissionNo, a.student_name AS studentName,
            COALESCE(a.class_name, '') AS className, COALESCE(a.section_name, '') AS sectionName,
            a.campus, a.route_id AS routeId, a.stop_id AS stopId, a.direction,
            DATE_FORMAT(a.effective_from, '%Y-%m-%d') AS effectiveFrom,
            COALESCE(DATE_FORMAT(a.effective_to, '%Y-%m-%d'), '') AS effectiveTo,
            a.status AS assignmentStatus,
            r.name AS routeName, r.code AS routeCode, r.monthly_fee AS routeFee, r.is_demo AS routeDemo,
            s.name AS stopName
       FROM transport_assignments a
       JOIN transport_routes r ON r.id = a.route_id
       LEFT JOIN transport_stops s ON s.id = a.stop_id
      WHERE ${where.join(" AND ")}
      ORDER BY a.admission_no, a.effective_from`,
    values,
  );
  return rows as unknown as {
    id: number;
    admissionNo: string;
    studentName: string;
    className: string;
    sectionName: string;
    campus: string;
    routeId: number;
    stopId: number | null;
    direction: string;
    effectiveFrom: string;
    effectiveTo: string;
    assignmentStatus: string;
    routeName: string;
    routeCode: string;
    routeFee: string;
    stopName: string;
  }[];
}

/** The transport plan of one class, live on a date. */
async function loadClassTransportPlan(campus: string, sessionName: string, className: string, onDate: string) {
  const [rows] = await db.query(
    `SELECT fee_head AS feeHead, amount, COALESCE(tax_name, '') AS taxName, tax_rate AS taxRate
       FROM fee_plans
      WHERE is_active = 1 AND charge_type = 'Transport'
        AND (campus = ? OR ? = '')
        AND (session_name = ? OR ? = '')
        AND (class_name = ? OR ? = '')
        AND effective_from <= ?
        AND (effective_to IS NULL OR effective_to >= ?)
      ORDER BY id DESC
      LIMIT 1`,
    [campus, campus, sessionName, sessionName, className, className, onDate, onDate],
  );
  return ((rows as unknown as { feeHead: string; amount: number; taxName: string; taxRate: number }[])[0]) ?? null;
}

/** The transport charges already on file for the month. */
async function loadExistingTransportCharges(month: string, admissionNos: string[]) {
  const [rows] = await db.query(
    `SELECT c.admission_no AS admissionNo, c.dup_key AS dupKey, c.amount,
            DATE_FORMAT(c.service_period_start, '%Y-%m-%d') AS servicePeriodStart,
            DATE_FORMAT(c.service_period_end, '%Y-%m-%d') AS servicePeriodEnd,
            i.invoice_no AS invoiceNo
       FROM fee_charges c JOIN fee_invoices i ON i.id = c.invoice_id
      WHERE c.service_month = ?
        AND c.charge_type = 'Transport'
        AND i.status <> 'Voided'`,
    [month],
  );
  const list = (rows as unknown as {
    admissionNo: string;
    dupKey: string;
    amount: number;
    servicePeriodStart: string;
    servicePeriodEnd: string;
    invoiceNo: string;
  }[]).filter((row) => !admissionNos.length || admissionNos.includes(row.admissionNo));
  return list;
}

/** The per-rider preview of a transport fee run. */
async function buildTransportPreview(input: {
  campus: string;
  sessionName: string;
  month: string;
  pickupStart: string;
  pickupEnd: string;
  basis: string;
  policy: string;
  routeIds: number[];
  admissionNos: string[];
}) {
  const monthStart = `${input.month}-01`;
  const monthEndDate = new Date(Number(input.month.slice(0, 4)), Number(input.month.slice(5, 7)), 0);
  const monthEnd = `${input.month}-${String(monthEndDate.getDate()).padStart(2, "0")}`;
  const daysInMonth = dayCount(monthStart, monthEnd);
  const start = input.pickupStart || monthStart;
  const end = input.pickupEnd || monthEnd;
  const riders = await loadRiders({ campus: input.campus, start, end, routeIds: input.routeIds, admissionNos: input.admissionNos });
  const existing = await loadExistingTransportCharges(input.month, riders.map((r) => r.admissionNo));

  // group the assignments into riders
  const byStudent = new Map<string, typeof riders>();
  for (const row of riders) {
    const list = byStudent.get(row.admissionNo) ?? [];
    list.push(row);
    byStudent.set(row.admissionNo, list);
  }

  const rows: Array<{
    admissionNo: string;
    studentName: string;
    className: string;
    sectionName: string;
    campus: string;
    routes: string;
    legs: TransportLeg[];
    netAmount: number;
    taxAmount: number;
    paused: boolean;
    errors: string[];
    status: "Ready" | "Error";
  }> = [];

  for (const [admissionNo, assignments] of byStudent) {
    const errors: string[] = [];
    const first = assignments[0];

    /* the legs of this month */
    const legs: TransportLeg[] = [];
    for (const a of assignments) {
      const legStart = a.effectiveFrom > start ? a.effectiveFrom : start;
      const legEnd = a.effectiveTo && a.effectiveTo < end ? a.effectiveTo : end;
      if (legStart > legEnd) continue;

      /* the price of this leg */
      const factor = a.direction === "Pickup & Drop" ? 1 : ONE_WAY_FACTOR;
      let fullFee = 0;
      let taxRate = 0;
      let source = "";
      if (input.basis === "Plan" && !a.className) {
        errors.push(`${first.studentName} is a standalone rider without a class. Choose Route fee to bill this rider.`);
      } else if (input.basis === "Plan") {
        const plan = await loadClassTransportPlan(input.campus, input.sessionName, a.className, legStart);
        if (plan && Number(plan.amount) > 0) {
          fullFee = Number(plan.amount);
          taxRate = Number(plan.taxRate) || 0;
          source = `${a.className} transport plan`;
        } else {
          errors.push(
            `No active transport plan for ${a.className} on ${legStart}. Add one to the fee plans before billing.`,
          );
        }
      } else {
        fullFee = Number(a.routeFee) || 0;
        taxRate = 0;
        source = `Route ${a.routeCode} - ${a.routeName}`;
        if (!fullFee) {
          errors.push(`Route ${a.routeName} has no monthly fee set, so the charge cannot be priced.`);
        }
      }

      /* the partial-month policy */
      const days = dayCount(legStart, legEnd);
      const coversWindow = legStart <= start && legEnd >= end;
      const skipped = input.policy === "Skip" && !coversWindow;
      const amount = skipped ? 0 : input.policy === "Prorate" ? round2(fullFee * factor * (days / daysInMonth)) : round2(fullFee * factor);
      const skipNote = skipped ? `Partial coverage (${days} day(s)) skipped by policy.` : "";

      legs.push({
        routeId: a.routeId,
        routeName: `${a.routeCode} - ${a.routeName}`,
        stopName: a.stopName || "-",
        direction: a.direction,
        start: legStart,
        end: legEnd,
        days,
        fullFee,
        factor,
        amount,
        taxRate,
        source,
        skipped,
        skipNote,
      });
    }

    if (!legs.length) {
      errors.push(`${first.studentName} did not ride at all in this window, so there is nothing to bill.`);
    }

    /* the duplicates */
    let netAmount = 0;
    let taxAmount = 0;
    for (const leg of legs) {
      if (leg.skipped) continue;
      const key = duplicateKey({
        admissionNo,
        feeHead: "Transport Fee",
        servicePeriodStart: leg.start,
        servicePeriodEnd: leg.end,
        chargeType: "Transport",
      });
      const exact = existing.find((row) => row.admissionNo === admissionNo && row.dupKey === key);
      const coversMonth = leg.start === start && leg.end === end && start === monthStart && end === monthEnd;
      const monthly = existing.find((row) => row.admissionNo === admissionNo);
      if (exact) {
        leg.amount = 0;
        leg.skipped = true;
        leg.skipNote = `Already charged for ${leg.start} to ${leg.end} on ${exact.invoiceNo}.`;
        errors.push(
          `${first.studentName} already has a transport charge for ${leg.start} to ${leg.end} on ${exact.invoiceNo}. A run cannot charge the same period twice.`,
        );
        continue;
      }
      if (coversMonth && monthly) {
        errors.push(
          `${first.studentName} already has a transport charge for ${input.month} on ${monthly.invoiceNo} - the monthly bill already included the transport charge, so this run would bill it twice.`,
        );
        continue;
      }
      const line = computeLine({ quantity: 1, unitAmount: leg.amount, discountAmount: 0, taxRate: leg.taxRate });
      netAmount += line.netAmount;
      taxAmount += line.taxAmount;
    }

    netAmount = round2(netAmount);
    taxAmount = round2(taxAmount);

    const routeLabel = [...new Set(assignments.map((a) => `${a.routeCode} - ${a.routeName}`))].join(" → ");
    rows.push({
      admissionNo,
      studentName: first.studentName,
      className: first.className,
      sectionName: first.sectionName,
      campus: first.campus,
      routes: routeLabel,
      legs,
      netAmount,
      taxAmount,
      paused: false,
      errors,
      status: errors.length ? "Error" : "Ready",
    });
  }

  return {
    rows,
    window: { start, end, monthStart, monthEnd, daysInMonth },
    summary: {
      riders: rows.length,
      legs: rows.reduce((sum, row) => sum + row.legs.filter((leg) => !leg.skipped).length, 0),
      ready: rows.filter((row) => row.status === "Ready").length,
      errors: rows.filter((row) => row.status === "Error").length,
      net: round2(rows.reduce((sum, row) => sum + row.netAmount, 0)),
      tax: round2(rows.reduce((sum, row) => sum + row.taxAmount, 0)),
    },
  };
}

/* ------------------------------------------------------------------ *
 * GET
 * ------------------------------------------------------------------ */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const action = pickQuery(query, "action");

    if (action === "monthly-students") {
      const campus = text(pickQuery(query, "campus"), 100);
      const sessionName = text(pickQuery(query, "sessionName"), 32);
      if (!campus || !sessionName) {
        return NextResponse.json({ error: "Choose a campus and academic session to find students." }, { status: 400 });
      }

      const students = await loadStudents({
        campus,
        sessionName,
        className: text(pickQuery(query, "className"), 60),
        sectionName: text(pickQuery(query, "sectionName"), 32),
        admissionNos: [],
      });
      const selectedClass = text(pickQuery(query, "className"), 60);
      const selectedSection = text(pickQuery(query, "sectionName"), 32);
      const [otherSessionRows] = selectedClass && !students.length
        ? await db.query(
            `SELECT e.session_name AS sessionName, COUNT(DISTINCT s.admission_no) AS studentCount,
                    MAX(y.id IS NOT NULL) AS configured
               FROM students s
               JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
               LEFT JOIN academic_years y ON y.name = e.session_name
              WHERE s.status IN ('Active', 'On Leave') AND COALESCE(e.campus, s.campus) = ?
                AND e.class_name = ? AND (? = '' OR e.section_name = ?)
                AND e.session_name <> ?
              GROUP BY e.session_name ORDER BY studentCount DESC, e.session_name DESC LIMIT 3`,
            [campus, selectedClass, selectedSection, selectedSection, sessionName],
          )
        : [[]];
      return NextResponse.json({
        students: students.map(({ admissionNo, studentName, className, sectionName, campus, rollNumber }) =>
          ({ admissionNo, studentName, className, sectionName, campus, rollNumber })),
        otherSessions: otherSessionRows,
      });
    }

    if (action === "custom-options") {
      const campus = pickQuery(query, "campus");
      const [campuses, sessions, students, heads, settingsRows] = await Promise.all([
        db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
        db.query("SELECT name FROM academic_years ORDER BY id DESC").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
        db
          .query(
            `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, s.grade AS className,
                    s.section AS sectionName, s.campus, s.roll_number AS rollNumber
               FROM students s WHERE s.status = 'Active' ORDER BY s.grade, s.section, s.full_name`,
          )
          .then(([r]) => r as unknown[]),
        loadFeeHeadsWithBehaviour(campus),
        db.query("SELECT COALESCE(custom_fee_approval_threshold, 10000.00) AS threshold FROM fee_payment_settings WHERE is_active = 1 LIMIT 1"),
      ]);

      return NextResponse.json({
        options: { campuses, sessions, students, heads },
        approvalThreshold: Number((settingsRows as unknown as { threshold: number }[])[0]?.threshold ?? 10000),
      });
    }

    if (action === "custom-preview") {
      const draft = {
        campus: pickQuery(query, "campus"),
        sessionName: pickQuery(query, "sessionName"),
        feeHead: pickQuery(query, "feeHead"),
        amount: round2(Number(pickQuery(query, "amount")) || 0),
        reference: pickQuery(query, "reference"),
        serviceDate: pickQuery(query, "serviceDate") || pickQuery(query, "issueDate"),
        issueDate: pickQuery(query, "issueDate"),
        dueDate: pickQuery(query, "dueDate"),
        admissionNos: pickQuery(query, "admissionNos")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
      };
      if (!draft.feeHead || draft.amount <= 0 || !draft.reference) {
        return NextResponse.json({ error: "The fee head, the amount and the service reference are required." }, { status: 400 });
      }
      const preview = await buildCustomPreview(draft);
      return NextResponse.json({ preview });
    }

    if (action === "transport-options") {
      const campus = pickQuery(query, "campus");
      const [routes, sessions, riders] = await Promise.all([
        db
          .query(
            `SELECT r.id, r.campus, r.name, r.code, COALESCE(r.vehicle_no, '') AS vehicleNo, r.monthly_fee AS monthlyFee,
                    COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT('id', s.id, 'name', s.name,
                                    'pickupTime', COALESCE(s.pickup_time, ''), 'dropTime', COALESCE(s.drop_time, '')))
                               FROM transport_stops s WHERE s.route_id = r.id AND s.status = 'Active' ORDER BY s.sort_order),
                             JSON_ARRAY()) AS stops
               FROM transport_routes r
              WHERE r.status = 'Active' AND (? = '' OR r.campus = ?)
              ORDER BY r.code`,
            [campus, campus],
          )
          .then(([r]) => r as unknown[]),
        db
          .query("SELECT name FROM academic_years ORDER BY id DESC")
          .then(([r]) => (r as { name: string }[]).map((x) => x.name)),
        db
          .query(
            `SELECT a.id, a.admission_no AS admissionNo, a.student_name AS studentName,
                    COALESCE(RIGHT(a.national_id, 4), '') AS nationalIdLast4,
                    COALESCE(a.class_name, '') AS className, COALESCE(a.section_name, '') AS sectionName,
                    a.campus, a.route_id AS routeId, a.direction,
                    DATE_FORMAT(a.effective_from, '%Y-%m-%d') AS effectiveFrom,
                    COALESCE(DATE_FORMAT(a.effective_to, '%Y-%m-%d'), '') AS effectiveTo,
                    r.name AS routeName, r.code AS routeCode, s.name AS stopName
               FROM transport_assignments a
               JOIN transport_routes r ON r.id = a.route_id
               LEFT JOIN transport_stops s ON s.id = a.stop_id
              WHERE a.status = 'Active'
                AND (? = '' OR a.campus = ?)
              ORDER BY a.student_name`,
            [campus, campus],
          )
          .then(([r]) => r as unknown[]),
      ]);

      return NextResponse.json({ options: { campuses: (await db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name))), sessions: sessions.length ? sessions : ["2026 - 2027"], routes, riders } });
    }

    if (action === "transport-preview") {
      const preview = await buildTransportPreview({
        campus: pickQuery(query, "campus"),
        sessionName: pickQuery(query, "sessionName"),
        month: pickQuery(query, "month"),
        pickupStart: pickQuery(query, "pickupStart"),
        pickupEnd: pickQuery(query, "pickupEnd"),
        basis: pickQuery(query, "basis") || "Route",
        policy: pickQuery(query, "policy") || "Prorate",
        routeIds: pickQuery(query, "routeIds")
          .split(",")
          .map((value) => Number(value.trim()))
          .filter(Boolean),
        admissionNos: pickQuery(query, "admissionNos")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
      });
      return NextResponse.json({ preview });
    }

    if (action === "options") {
      const [campuses, sessions, classes, sections, plans, heads, routes] = await Promise.all([
        db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
        db.query(
          `SELECT name FROM (
             SELECT e.session_name AS name, 0 AS source_order
               FROM student_enrollments e JOIN students s ON s.admission_no = e.admission_no
              WHERE e.status = 'Active' AND s.status IN ('Active', 'On Leave')
             UNION ALL
             SELECT name, 1 AS source_order FROM academic_years
           ) sessions GROUP BY name ORDER BY MIN(source_order), name DESC`,
        ).then(([r]) => (r as { name: string }[]).map((x) => x.name)),
        db.query(
          `SELECT name FROM (
             SELECT name, id AS sort_order FROM classes WHERE status = 'Active'
             UNION ALL
             SELECT DISTINCT e.class_name AS name, 999999 AS sort_order
               FROM student_enrollments e JOIN students s ON s.admission_no = e.admission_no
              WHERE e.status = 'Active' AND s.status IN ('Active', 'On Leave')
           ) class_names GROUP BY name ORDER BY MIN(sort_order), name`,
        ).then(([r]) => (r as { name: string }[]).map((x) => x.name)),
        db
          .query(
            `SELECT className, sectionName FROM (
               SELECT c.name AS className, s.name AS sectionName FROM sections s
                 JOIN classes c ON c.id = s.class_id WHERE s.status = 'Active'
               UNION
               SELECT e.class_name AS className, e.section_name AS sectionName
                 FROM student_enrollments e JOIN students st ON st.admission_no = e.admission_no
                WHERE e.status = 'Active' AND st.status IN ('Active', 'On Leave')
             ) roster_sections ORDER BY className, sectionName`,
          )
          .then(([r]) => r as { className: string; sectionName: string }[]),
        db
          .query(
            `SELECT id, campus, session_name AS sessionName, class_name AS className, COALESCE(section_name,'') AS sectionName,
                    fee_head AS feeHead, charge_type AS chargeType, amount, frequency,
                    DATE_FORMAT(effective_from,'%Y-%m-%d') AS effectiveFrom, COALESCE(DATE_FORMAT(effective_to,'%Y-%m-%d'),'') AS effectiveTo,
                    include_transport AS includeTransport, COALESCE(tax_name,'') AS taxName, tax_rate AS taxRate, is_active AS isActive
               FROM fee_plans ORDER BY class_name, fee_head`,
          )
          .then(([r]) => r as unknown[]),
        db.query("SELECT name FROM fee_types WHERE status = 'Active' ORDER BY name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
        db.query("SELECT id, campus, name, code, monthly_fee AS monthlyFee FROM transport_routes WHERE status = 'Active' ORDER BY campus, name").then(([r]) => r as { id: number; campus: string; name: string; code: string; monthlyFee: number }[]),
      ]);

      const [jobs] = await db.query(
        `SELECT id, campus, session_name AS sessionName, billing_month AS billingMonth,
                DATE_FORMAT(issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(due_date, '%Y-%m-%d') AS dueDate,
                COALESCE(class_name, '') AS className, COALESCE(section_name, '') AS sectionName,
                COALESCE(job_kind, 'Monthly') AS jobKind, COALESCE(reference, '') AS reference, COALESCE(fee_head, '') AS feeHead,
                status, total_records AS totalRecords, success_count AS successCount, error_count AS errorCount,
                retry_count AS retryCount, created_by AS createdBy, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt,
                DATE_FORMAT(issued_at, '%Y-%m-%d %H:%i') AS issuedAt
           FROM fee_billing_jobs ORDER BY id DESC LIMIT 30`,
      );

      return NextResponse.json({
        options: { campuses, sessions, classes, sections, plans, heads, routes },
        jobs,
        today: new Date().toISOString().slice(0, 10),
      });
    }

    if (action === "preview") {
      const campus = pickQuery(query, "campus");
      const sessionName = pickQuery(query, "sessionName");
      const billingMonth = pickQuery(query, "billingMonth");
      const className = pickQuery(query, "className");
      const sectionName = pickQuery(query, "sectionName");
      const issueDate = pickQuery(query, "issueDate");
      const dueDate = pickQuery(query, "dueDate");
      const admissionNos = pickQuery(query, "admissionNos")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      const includeTransport = pickQuery(query, "includeTransport") === "1";
      const transportRouteId = Number(pickQuery(query, "transportRouteId")) || 0;

      if (!billingMonth || !issueDate || !dueDate) {
        return NextResponse.json({ error: "The billing month, issue date and due date are required." }, { status: 400 });
      }

      const preview = await buildPreview({
        campus,
        sessionName,
        billingMonth,
        className,
        sectionName,
        admissionNos,
        issueDate,
        dueDate,
        includeTransport,
        transportRouteId,
      });
      return NextResponse.json({ preview });
    }

    if (action === "job") {
      const jobId = Number(pickQuery(query, "jobId"));
      if (!jobId) return NextResponse.json({ error: "No job selected." }, { status: 400 });
      const [jobs] = await db.query(
        `SELECT id, campus, session_name AS sessionName, billing_month AS billingMonth,
                DATE_FORMAT(issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(due_date, '%Y-%m-%d') AS dueDate,
                COALESCE(class_name, '') AS className, COALESCE(section_name, '') AS sectionName,
                COALESCE(job_kind, 'Monthly') AS jobKind, COALESCE(reference, '') AS reference, COALESCE(fee_head, '') AS feeHead,
                status, total_records AS totalRecords, success_count AS successCount, error_count AS errorCount,
                retry_count AS retryCount, created_by AS createdBy, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt,
                DATE_FORMAT(issued_at, '%Y-%m-%d %H:%i') AS issuedAt, COALESCE(notes, '') AS notes
           FROM fee_billing_jobs WHERE id = ?`,
        [jobId],
      );
      const [records] = await db.query(
        `SELECT id, admission_no AS admissionNo, student_name AS studentName, status,
                invoice_id AS invoiceId, COALESCE(invoice_no, '') AS invoiceNo,
                COALESCE(error_message, '') AS errorMessage, attempt, is_retry AS isRetry
           FROM fee_billing_job_records WHERE job_id = ? ORDER BY status, student_name`,
        [jobId],
      );
      const [invoices] = await db.query(
        `SELECT id, invoice_no AS invoiceNo, admission_no AS admissionNo, student_name AS studentName,
                total, tax_amount AS taxAmount, status, DATE_FORMAT(due_date, '%Y-%m-%d') AS dueDate
           FROM fee_invoices WHERE id IN (SELECT invoice_id FROM fee_billing_job_records WHERE job_id = ? AND invoice_id IS NOT NULL)`,
        [jobId],
      );
      return NextResponse.json({ job: (jobs as unknown[])[0] ?? null, records, invoices });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("Fee billing load failed:", error);
    return NextResponse.json({ error: "The billing data could not be loaded." }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ *
 * POST
 * ------------------------------------------------------------------ */

type Body = Record<string, unknown>;

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const action = text(body.action, 40);
    const actor = actorOf(user);

    /* ---------------- generate the draft ---------------- */
    if (action === "generate-draft") {
      const headCodes = await headCodeMap();
      const campus = text(body.campus, 100);
      const sessionName = text(body.sessionName, 32);
      const billingMonth = text(body.billingMonth, 7);
      const className = text(body.className, 60);
      const sectionName = text(body.sectionName, 32);
      const issueDate = text(body.issueDate, 10);
      const dueDate = text(body.dueDate, 10);
      const admissionNos = (Array.isArray(body.admissionNos) ? (body.admissionNos as unknown[]) : [])
        .map((value) => text(value, 32))
        .filter(Boolean);
      const includeTransport = body.includeTransport === true;
      const transportRouteId = Number(body.transportRouteId) || 0;

      if (!campus || !sessionName || !billingMonth || !issueDate || !dueDate) {
        return NextResponse.json({ error: "Campus, session, billing month, issue date and due date are required." }, { status: 400 });
      }

      const preview = await buildPreview({
        campus,
        sessionName,
        billingMonth,
        className,
        sectionName,
        admissionNos,
        issueDate,
        dueDate,
        includeTransport,
        transportRouteId,
      });

      if (!preview.rows.length) {
        return NextResponse.json({ error: "No students are enrolled in this class and academic session." }, { status: 400 });
      }

      const [jobResult] = await db.query(
        `INSERT INTO fee_billing_jobs
           (campus, session_name, billing_month, issue_date, due_date, class_name, section_name,
            include_transport, transport_route_id, status, total_records, success_count, error_count, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, 0, 0, ?)`,
        [
          campus,
          sessionName,
          billingMonth,
          issueDate,
          dueDate,
          className || null,
          sectionName || null,
          includeTransport ? 1 : 0,
          transportRouteId || null,
          preview.rows.length,
          actor,
        ],
      );
      const jobId = Number((jobResult as { insertId: number }).insertId);

      let success = 0;
      let errors = 0;
      const period = monthRange(billingMonth);

      for (const row of preview.rows) {
        if (row.status === "Error") {
          errors += 1;
          await db.query(
            `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, error_message, attempt, is_retry)
             VALUES (?, ?, ?, 'Error', ?, 1, 0)`,
            [jobId, row.admissionNo, row.studentName, row.errors.join(" ")],
          );
          continue;
        }

        try {
          const net = round2(row.lines.reduce((sum, line) => sum + line.netAmount, 0));
          const tax = round2(row.lines.reduce((sum, line) => sum + line.taxAmount, 0));
          const [invoiceResult] = await db.query(
            `INSERT INTO fee_invoices
               (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date,
                subtotal, discount, total, paid_amount, status, tax_amount, notes, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 0.00, 'Draft', ?, ?, ?)`,
            [
              "PENDING",
              row.admissionNo,
              row.studentName,
              row.className,
              sessionName,
              row.campus,
              issueDate,
              dueDate,
              net - tax,
              net,
              tax,
              `Monthly fee ${billingMonth} - draft, awaiting review`,
              actor,
            ],
          );
          const invoiceId = Number((invoiceResult as { insertId: number }).insertId);
          const invoiceNo = `INV-${billingMonth.replace("-", "")}-${String(invoiceId).padStart(5, "0")}`;
          await db.query(`UPDATE fee_invoices SET invoice_no = ? WHERE id = ?`, [invoiceNo, invoiceId]);

          for (const line of row.lines) {
            const key = duplicateKey({
              admissionNo: row.admissionNo,
              feeHead: line.feeHead,
              servicePeriodStart: period.start,
              servicePeriodEnd: period.end,
              chargeType: line.chargeType,
            });
            await db.query(
              `INSERT INTO fee_charges
                 (invoice_id, admission_no, student_name, class_name, section_name, campus, session_name, enrollment_id,
                  fee_head, charge_type, service_period_start, service_period_end, service_month,
                  quantity, unit_amount, amount, discount_amount, tax_name, tax_rate, tax_amount, net_amount, due_date,
                  dup_key, unique_reference, head_code, concession_id, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1.00, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`,
              [
                invoiceId,
                row.admissionNo,
                row.studentName,
                row.className,
                row.sectionName,
                row.campus,
                sessionName,
                row.enrollmentId,
                line.feeHead,
                line.chargeType,
                period.start,
                period.end,
                billingMonth,
                line.amount,
                line.amount,
                line.discountAmount,
                line.taxName,
                line.taxRate,
                line.taxAmount,
                line.netAmount,
                dueDate,
                key,
                headCodes.get(line.feeHead) ?? null,
                line.concessionId ?? null,
                actor,
              ],
            );
          }

          // The billing transaction leaves balanced ledger entries.
          const entries = billingEntries(net, tax);
          if (isBalanced(entries)) {
            for (const entry of entries) {
              await db.query(
                `INSERT INTO fee_ledger_entries
                   (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
                 VALUES ('Billing', ?, ?, ?, ?, ?, ?, ?, ?)`,
                [invoiceNo, entry.accountCode, entry.debit, entry.credit, invoiceId, row.admissionNo, entry.description, actor],
              );
            }
          }

          success += 1;
          await db.query(
            `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, invoice_id, invoice_no, attempt, is_retry)
             VALUES (?, ?, ?, 'Success', ?, ?, 1, 0)`,
            [jobId, row.admissionNo, row.studentName, invoiceId, invoiceNo],
          );
        } catch (error) {
          errors += 1;
          await db.query(
            `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, error_message, attempt, is_retry)
             VALUES (?, ?, ?, 'Error', ?, 1, 0)`,
            [jobId, row.admissionNo, row.studentName, error instanceof Error ? error.message.slice(0, 250) : "The invoice could not be created."],
          );
        }
      }

      await db.query(
        `UPDATE fee_billing_jobs SET success_count = ?, error_count = ?, status = ? WHERE id = ?`,
        [success, errors, errors ? "Draft" : "Review", jobId],
      );

      return NextResponse.json({
        jobId,
        success,
        errors,
        message: `Draft generated: ${success} invoice(s) created, ${errors} record(s) need attention.`,
      });
    }

    /* ---------------- retry only the failures ---------------- */
    if (action === "retry-failed") {
      const jobId = Number(body.jobId);
      if (!jobId) return NextResponse.json({ error: "No job selected." }, { status: 400 });

      const [jobs] = await db.query(
        `SELECT campus, session_name AS sessionName, billing_month AS billingMonth,
                DATE_FORMAT(issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(due_date, '%Y-%m-%d') AS dueDate,
                COALESCE(class_name, '') AS className, COALESCE(section_name, '') AS sectionName,
                include_transport AS includeTransport, transport_route_id AS transportRouteId
           FROM fee_billing_jobs WHERE id = ?`,
        [jobId],
      );
      const job = (jobs as {
        campus: string;
        sessionName: string;
        billingMonth: string;
        issueDate: string;
        dueDate: string;
        className: string;
        sectionName: string;
        includeTransport: number;
        transportRouteId: number | null;
      }[])[0];
      if (!job) return NextResponse.json({ error: "That job no longer exists." }, { status: 404 });

      const [failed] = await db.query(
        `SELECT admission_no AS admissionNo FROM fee_billing_job_records WHERE job_id = ? AND status <> 'Success'`,
        [jobId],
      );
      const admissionNos = (failed as { admissionNo: string }[]).map((row) => row.admissionNo);
      if (!admissionNos.length) {
        return NextResponse.json({ message: "There is no failed record to retry." });
      }

      const preview = await buildPreview({
        campus: job.campus,
        sessionName: job.sessionName,
        billingMonth: job.billingMonth,
        className: job.className,
        sectionName: job.sectionName,
        admissionNos,
        issueDate: job.issueDate,
        dueDate: job.dueDate,
        includeTransport: Number(job.includeTransport) === 1,
        transportRouteId: Number(job.transportRouteId) || 0,
      });

      const period = monthRange(job.billingMonth);
      let fixed = 0;
      let stillFailing = 0;

      for (const row of preview.rows) {
        if (row.status === "Error") {
          stillFailing += 1;
          await db.query(
            `UPDATE fee_billing_job_records SET status = 'Error', error_message = ?, attempt = attempt + 1, is_retry = 1
              WHERE job_id = ? AND admission_no = ?`,
            [row.errors.join(" "), jobId, row.admissionNo],
          );
          continue;
        }

        const net = round2(row.lines.reduce((sum, line) => sum + line.netAmount, 0));
        const tax = round2(row.lines.reduce((sum, line) => sum + line.taxAmount, 0));
        const [invoiceResult] = await db.query(
          `INSERT INTO fee_invoices
             (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date,
              subtotal, discount, total, paid_amount, status, tax_amount, notes, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 0.00, 'Draft', ?, ?, ?)`,
          [
            "PENDING",
            row.admissionNo,
            row.studentName,
            row.className,
            job.sessionName,
            row.campus,
            job.issueDate,
            job.dueDate,
            net - tax,
            net,
            tax,
            `Monthly fee ${job.billingMonth} - draft, retry`,
            actor,
          ],
        );
        const invoiceId = Number((invoiceResult as { insertId: number }).insertId);
        const invoiceNo = `INV-${job.billingMonth.replace("-", "")}-${String(invoiceId).padStart(5, "0")}`;
        await db.query(`UPDATE fee_invoices SET invoice_no = ? WHERE id = ?`, [invoiceNo, invoiceId]);

        for (const line of row.lines) {
          const key = duplicateKey({
            admissionNo: row.admissionNo,
            feeHead: line.feeHead,
            servicePeriodStart: period.start,
            servicePeriodEnd: period.end,
            chargeType: line.chargeType,
          });
          await db.query(
            `INSERT INTO fee_charges
               (invoice_id, admission_no, student_name, class_name, section_name, campus, session_name, enrollment_id,
                fee_head, charge_type, service_period_start, service_period_end, service_month,
                quantity, unit_amount, amount, discount_amount, tax_name, tax_rate, tax_amount, net_amount, due_date,
                dup_key, unique_reference, concession_id, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1.00, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
            [
              invoiceId,
              row.admissionNo,
              row.studentName,
              row.className,
              row.sectionName,
              row.campus,
              job.sessionName,
              row.enrollmentId,
              line.feeHead,
              line.chargeType,
              period.start,
              period.end,
              job.billingMonth,
              line.amount,
              line.amount,
              line.discountAmount,
              line.taxName,
              line.taxRate,
              line.taxAmount,
              line.netAmount,
              job.dueDate,
              key,
              line.concessionId ?? null,
              actor,
            ],
          );
        }

        const entries = billingEntries(net, tax);
        if (isBalanced(entries)) {
          for (const entry of entries) {
            await db.query(
              `INSERT INTO fee_ledger_entries
                 (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
               VALUES ('Billing', ?, ?, ?, ?, ?, ?, ?, ?)`,
              [invoiceNo, entry.accountCode, entry.debit, entry.credit, invoiceId, row.admissionNo, entry.description, actor],
            );
          }
        }

        fixed += 1;
        await db.query(
          `UPDATE fee_billing_job_records
              SET status = 'Success', invoice_id = ?, invoice_no = ?, error_message = '',
                  attempt = attempt + 1, is_retry = 1
            WHERE job_id = ? AND admission_no = ?`,
          [invoiceId, invoiceNo, jobId, row.admissionNo],
        );
      }

      const [counts] = await db.query(
        `SELECT SUM(status = 'Success') AS ok, SUM(status <> 'Success') AS bad FROM fee_billing_job_records WHERE job_id = ?`,
        [jobId],
      );
      const ok = Number((counts as { ok: number; bad: number }[])[0]?.ok ?? 0);
      const bad = Number((counts as { ok: number; bad: number }[])[0]?.bad ?? 0);
      await db.query(
        `UPDATE fee_billing_jobs SET success_count = ?, error_count = ?, retry_count = retry_count + 1, status = ? WHERE id = ?`,
        [ok, bad, bad ? "Draft" : "Review", jobId],
      );

      return NextResponse.json({
        message: `Retry finished: ${fixed} record(s) recovered, ${stillFailing} still failing.`,
        fixed,
        stillFailing,
      });
    }

    /* ---------------- generate a custom fee draft ---------------- */
    if (action === "generate-custom-draft") {
      const headCodes = await headCodeMap();
      const campus = text(body.campus, 100);
      const sessionName = text(body.sessionName, 32);
      const feeHead = text(body.feeHead, 120);
      const amount = round2(Number(body.amount) || 0);
      const reference = text(body.reference, 60);
      const serviceDate = text(body.serviceDate, 10) || text(body.issueDate, 10);
      const issueDate = text(body.issueDate, 10);
      const dueDate = text(body.dueDate, 10);
      const reason = text(body.reason, 255);
      const admissionNos = (Array.isArray(body.admissionNos) ? (body.admissionNos as unknown[]) : [])
        .map((value) => text(value, 32))
        .filter(Boolean);

      if (!campus || !sessionName || !feeHead) {
        return NextResponse.json({ error: "Campus, session and fee head are required." }, { status: 400 });
      }
      if (amount <= 0) return NextResponse.json({ error: "The amount must be more than zero." }, { status: 400 });
      if (!reference) return NextResponse.json({ error: "A one-time service reference is required." }, { status: 400 });
      if (!reason) return NextResponse.json({ error: "A reason is required, so the charge can be explained." }, { status: 400 });
      if (!issueDate || !dueDate) return NextResponse.json({ error: "The issue date and the due date are required." }, { status: 400 });
      if (!admissionNos.length) return NextResponse.json({ error: "Choose at least one student." }, { status: 400 });

      const preview = await buildCustomPreview({
        campus,
        sessionName,
        feeHead,
        amount,
        reference,
        serviceDate,
        issueDate,
        dueDate,
        admissionNos,
      });

      // Is an approval needed? A custom fee above the school's threshold
      // is not issued on one signature.
      const [thresholdRows] = await db.query(
        "SELECT COALESCE(custom_fee_approval_threshold, 10000.00) AS threshold FROM fee_payment_settings WHERE is_active = 1 LIMIT 1",
      );
      const threshold = Number((thresholdRows as unknown as { threshold: number }[])[0]?.threshold ?? 10000);
      const approvalRequired = amount > threshold;

      const [jobResult] = await db.query(
        `INSERT INTO fee_billing_jobs
           (campus, session_name, billing_month, issue_date, due_date, job_kind, reference, fee_head,
            status, total_records, success_count, error_count, approval_required, notes, created_by)
         VALUES (?, ?, ?, ?, ?, 'Custom', ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
        [
          campus,
          sessionName,
          issueDate.slice(0, 7),
          issueDate,
          dueDate,
          reference,
          feeHead,
          approvalRequired ? "Pending Approval" : "Review",
          preview.rows.length,
          approvalRequired ? 1 : 0,
          reason,
          actor,
        ],
      );
      const jobId = Number((jobResult as { insertId: number }).insertId);

      let success = 0;
      let errors = 0;

      for (const row of preview.rows) {
        if (row.status === "Error") {
          errors += 1;
          await db.query(
            `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, error_message, attempt, is_retry)
             VALUES (?, ?, ?, 'Error', ?, 1, 0)`,
            [jobId, row.admissionNo, row.studentName, row.errors.join(" ")],
          );
          continue;
        }

        const [invoiceResult] = await db.query(
          `INSERT INTO fee_invoices
             (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date,
              subtotal, discount, total, paid_amount, status, tax_amount, notes, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 0.00, 'Draft', ?, ?, ?)`,
          [
            "PENDING",
            row.admissionNo,
            row.studentName,
            row.className,
            sessionName,
            row.campus,
            issueDate,
            dueDate,
            row.amount,
            row.netAmount,
            row.taxAmount,
            `Custom fee: ${reason} (${reference})`,
            actor,
          ],
        );
        const invoiceId = Number((invoiceResult as { insertId: number }).insertId);
        const invoiceNo = `INV-CUS-${String(invoiceId).padStart(5, "0")}`;
        await db.query(`UPDATE fee_invoices SET invoice_no = ? WHERE id = ?`, [invoiceNo, invoiceId]);
        // Itemise the bill so the fee head shows on the invoice, the student
        // profile and every payment screen that lists what a bill contains.
        await db.query(
          `INSERT INTO fee_invoice_items (invoice_id, fee_type, description, amount, refundable)
           VALUES (?, ?, ?, ?, ?)`,
          [invoiceId, feeHead, reason || "Custom fee", row.amount, row.refundable ? 1 : 0],
        );

        const key = duplicateKey({
          admissionNo: row.admissionNo,
          feeHead,
          servicePeriodStart: serviceDate,
          servicePeriodEnd: serviceDate,
          chargeType: preview.head.name === "Tuition Fee" ? "Tuition" : "Other",
        });
        await db.query(
          `INSERT INTO fee_charges
             (invoice_id, admission_no, student_name, class_name, section_name, campus, session_name, enrollment_id,
              fee_head, charge_type, service_period_start, service_period_end, service_month,
              quantity, unit_amount, amount, discount_amount, tax_name, tax_rate, tax_amount, net_amount, due_date,
              dup_key, unique_reference, head_code, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1.00, ?, ?, 0.00, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            invoiceId,
            row.admissionNo,
            row.studentName,
            row.className,
            row.sectionName,
            row.campus,
            sessionName,
            row.enrollmentId,
            feeHead,
            preview.head.name === "Tuition Fee" ? "Tuition" : "Other",
            serviceDate,
            serviceDate,
            row.amount,
            row.amount,
            preview.head.taxName || null,
            preview.head.taxRate,
            row.taxAmount,
            row.netAmount,
            dueDate,
            key,
            reference,
            headCodes.get(feeHead) ?? null,
            actor,
          ],
        );

        const entries = billingEntries(row.netAmount, row.taxAmount);
        if (isBalanced(entries)) {
          for (const entry of entries) {
            await db.query(
              `INSERT INTO fee_ledger_entries
                 (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
               VALUES ('Billing', ?, ?, ?, ?, ?, ?, ?, ?)`,
              [invoiceNo, entry.accountCode, entry.debit, entry.credit, invoiceId, row.admissionNo, entry.description, actor],
            );
          }
        }

        success += 1;
        await db.query(
          `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, invoice_id, invoice_no, attempt, is_retry)
           VALUES (?, ?, ?, 'Success', ?, ?, 1, 0)`,
          [jobId, row.admissionNo, row.studentName, invoiceId, invoiceNo],
        );
      }

      await db.query(
        `UPDATE fee_billing_jobs SET success_count = ?, error_count = ? WHERE id = ?`,
        [success, errors, jobId],
      );

      return NextResponse.json({
        jobId,
        success,
        errors,
        approvalRequired,
        message: errors
          ? `Draft generated with ${errors} error(s). A custom fee cannot duplicate a charge that already exists.`
          : approvalRequired
            ? `Draft generated and sent for approval: ${money(amount, "PKR")} is above the approval threshold.`
            : `Draft generated: ${success} invoice(s) ready for the accountant.`,
      });
    }

    /* ---------------- generate a transport fee draft ---------------- */
    if (action === "generate-transport-draft") {
      const headCodes = await headCodeMap();
      const campus = text(body.campus, 100);
      const sessionName = text(body.sessionName, 32);
      const month = text(body.month, 7);
      const pickupStart = text(body.pickupStart, 10);
      const pickupEnd = text(body.pickupEnd, 10);
      const basis = text(body.basis, 20) || "Route";
      const policy = text(body.policy, 20) || "Prorate";
      const issueDate = text(body.issueDate, 10);
      const dueDate = text(body.dueDate, 10);
      const routeIds = (Array.isArray(body.routeIds) ? (body.routeIds as unknown[]) : [])
        .map((value) => Number(value))
        .filter(Boolean);
      const admissionNos = (Array.isArray(body.admissionNos) ? (body.admissionNos as unknown[]) : [])
        .map((value) => text(value, 32))
        .filter(Boolean);

      if (!campus || !sessionName) return NextResponse.json({ error: "Campus and session are required." }, { status: 400 });
      if (!/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ error: "A billing month is required." }, { status: 400 });
      if (!basis && !["Route", "Plan"].includes(basis)) return NextResponse.json({ error: "Choose the fee basis." }, { status: 400 });
      if (!issueDate || !dueDate) return NextResponse.json({ error: "The issue date and the due date are required." }, { status: 400 });

      const preview = await buildTransportPreview({ campus, sessionName, month, pickupStart, pickupEnd, basis, policy, routeIds, admissionNos });
      if (!preview.rows.length) {
        return NextResponse.json({ error: "No active rider falls in this window. Nothing to bill." }, { status: 400 });
      }

      const [jobResult] = await db.query(
        `INSERT INTO fee_billing_jobs
           (campus, session_name, billing_month, issue_date, due_date, job_kind, fee_head,
            status, total_records, success_count, error_count, notes, created_by)
         VALUES (?, ?, ?, ?, ?, 'Transport', 'Transport Fee', 'Review', ?, 0, 0, ?, ?)`,
        [
          campus,
          sessionName,
          month,
          issueDate,
          dueDate,
          preview.rows.length,
          `Basis ${basis} - policy ${policy} - window ${preview.window.start} to ${preview.window.end}`,
          actor,
        ],
      );
      const jobId = Number((jobResult as { insertId: number }).insertId);

      let success = 0;
      let errors = 0;

      for (const row of preview.rows) {
        if (row.status === "Error") {
          errors += 1;
          await db.query(
            `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, error_message, attempt, is_retry)
             VALUES (?, ?, ?, 'Error', ?, 1, 0)`,
            [jobId, row.admissionNo, row.studentName, row.errors.join(" ")],
          );
          continue;
        }

        const [invoiceResult] = await db.query(
          `INSERT INTO fee_invoices
             (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date,
              subtotal, discount, total, paid_amount, status, tax_amount, notes, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 0.00, 'Draft', ?, ?, ?)`,
          [
            "PENDING",
            row.admissionNo,
            row.studentName,
            row.className,
            sessionName,
            row.campus,
            issueDate,
            dueDate,
            row.legs.reduce((sum, leg) => sum + leg.amount, 0),
            row.netAmount,
            row.taxAmount,
            `Transport fee for ${month}: ${row.routes} (${preview.window.start} to ${preview.window.end})`,
            actor,
          ],
        );
        const invoiceId = Number((invoiceResult as { insertId: number }).insertId);
        const invoiceNo = `INV-TRN-${String(invoiceId).padStart(5, "0")}`;
        await db.query(`UPDATE fee_invoices SET invoice_no = ? WHERE id = ?`, [invoiceNo, invoiceId]);

        for (const leg of row.legs) {
          if (leg.skipped || leg.amount <= 0) continue;
          const key = duplicateKey({
            admissionNo: row.admissionNo,
            feeHead: "Transport Fee",
            servicePeriodStart: leg.start,
            servicePeriodEnd: leg.end,
            chargeType: "Transport",
          });
          await db.query(
            `INSERT INTO fee_charges
               (invoice_id, admission_no, student_name, class_name, section_name, campus, session_name, enrollment_id,
                fee_head, charge_type, service_period_start, service_period_end, service_month,
                quantity, unit_amount, amount, discount_amount, tax_name, tax_rate, tax_amount, net_amount, due_date,
                dup_key, unique_reference, head_code, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1.00, ?, ?, 0.00, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              invoiceId,
              row.admissionNo,
              row.studentName,
              row.className,
              row.sectionName,
              row.campus,
              sessionName,
              null,
              "Transport Fee",
              "Transport",
              leg.start,
              leg.end,
              month,
              leg.amount,
              leg.amount,
              leg.taxRate,
              leg.amount * (leg.taxRate / 100),
              leg.amount + leg.amount * (leg.taxRate / 100),
              dueDate,
              key,
              "",
              headCodes.get("Transport Fee") ?? null,
              actor,
            ],
          );
        }

        const entries = billingEntries(row.netAmount, row.taxAmount);
        if (isBalanced(entries)) {
          for (const entry of entries) {
            await db.query(
              `INSERT INTO fee_ledger_entries
                 (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
               VALUES ('Billing', ?, ?, ?, ?, ?, ?, ?, ?)`,
              [invoiceNo, entry.accountCode, entry.debit, entry.credit, invoiceId, row.admissionNo, entry.description, actor],
            );
          }
        }

        success += 1;
        await db.query(
          `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, invoice_id, invoice_no, attempt, is_retry)
           VALUES (?, ?, ?, 'Success', ?, ?, 1, 0)`,
          [jobId, row.admissionNo, row.studentName, invoiceId, invoiceNo],
        );
      }

      await db.query(
        `UPDATE fee_billing_jobs SET success_count = ?, error_count = ? WHERE id = ?`,
        [success, errors, jobId],
      );

      return NextResponse.json({
        jobId,
        success,
        errors,
        message: errors
          ? `Draft generated with ${errors} error(s) - the riders with problems are on the run's record.`
          : `Draft generated: ${success} invoice(s) ready for the accountant.`,
      });
    }

    /* ---------------- approve a custom run ---------------- */
    if (action === "approve-job") {
      const jobId = Number(body.jobId);
      if (!jobId) return NextResponse.json({ error: "No job selected." }, { status: 400 });
      const [rows] = await db.query(
        "SELECT id, status, approval_required AS approvalRequired FROM fee_billing_jobs WHERE id = ?",
        [jobId],
      );
      const job = (rows as { id: number; status: string; approvalRequired: number }[])[0];
      if (!job) return NextResponse.json({ error: "That job no longer exists." }, { status: 404 });
      if (job.status !== "Pending Approval") {
        return NextResponse.json({ error: "Only a run waiting for approval can be approved." }, { status: 409 });
      }
      await db.query(
        "UPDATE fee_billing_jobs SET status = 'Approved', approved_at = NOW(), approved_by = ? WHERE id = ?",
        [actor, jobId],
      );
      return NextResponse.json({ message: "Approved. The invoices can now be issued." });
    }

    /* ---------------- accountant review -> issue ---------------- */
    if (action === "issue") {
      const jobId = Number(body.jobId);
      if (!jobId) return NextResponse.json({ error: "No job selected." }, { status: 400 });

      const [jobs] = await db.query(
        `SELECT id, status, error_count AS errorCount, approval_required AS approvalRequired FROM fee_billing_jobs WHERE id = ?`,
        [jobId],
      );
      const job = (jobs as { id: number; status: string; errorCount: number; approvalRequired: number }[])[0];
      if (!job) return NextResponse.json({ error: "That job no longer exists." }, { status: 404 });
      if (job.status === "Issued") return NextResponse.json({ error: "This job has already been issued." }, { status: 409 });
      if (Number(job.errorCount) > 0) {
        return NextResponse.json(
          { error: "This job still has failed records. Retry them before issuing." },
          { status: 409 },
        );
      }
      if (Number(job.approvalRequired) === 1 && job.status !== "Approved") {
        return NextResponse.json(
          { error: "This run needs an approval before it can be issued." },
          { status: 409 },
        );
      }

      const [records] = await db.query(
        `SELECT invoice_id AS invoiceId, invoice_no AS invoiceNo FROM fee_billing_job_records
          WHERE job_id = ? AND invoice_id IS NOT NULL`,
        [jobId],
      );
      let issued = 0;
      for (const record of records as { invoiceId: number; invoiceNo: string }[]) {
        await db.query(
          `UPDATE fee_invoices SET status = 'Issued', issued_at = NOW(), issued_by = ? WHERE id = ? AND status = 'Draft'`,
          [actor, record.invoiceId],
        );
        issued += 1;
      }

      await db.query(
        `UPDATE fee_billing_jobs SET status = 'Issued', issued_at = NOW(), issued_by = ? WHERE id = ?`,
        [actor, jobId],
      );

      // The notification is queued separately from the issuing, so a failed
      // message never holds a bill back. Attribution names each active linked
      // guardian directly, so the unified inbox can show the bill without a
      // receipt join; invoices without a linked guardian stay unnotified
      // rather than being written to an address nobody reads.
      await db.query(
        `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
         SELECT DISTINCT 0, l.parent_id, 'App',
                CONCAT('A new fee invoice of ', i.total, ' has been issued for ', i.student_name, '.'), 'Queued'
           FROM fee_invoices i
           JOIN fee_billing_job_records r ON r.invoice_id = i.id
           JOIN parent_student_links l ON l.admission_no = i.admission_no
           JOIN parent_accounts p ON p.id = l.parent_id AND p.status = 'Active'
          WHERE r.job_id = ? AND i.status = 'Issued'`,
        [jobId],
      );

      return NextResponse.json({
        message: `${issued} invoice(s) issued. They are in the portal and the voucher list; the notification is queued separately.`,
        issued,
      });
    }

    /* ---------------- opening dues import ---------------- */
    if (action === "import-opening-dues") {
      const headCodes = await headCodeMap();
      const migrationReference = text(body.migrationReference, 60);
      const admissionNo = text(body.admissionNo, 32);
      const amount = round2(Number(body.amount) || 0);
      const dueDate = text(body.dueDate, 10);
      const feeHead = text(body.feeHead, 120) || "Opening Dues";
      if (!migrationReference) {
        return NextResponse.json({ error: "A migration reference is required for opening dues." }, { status: 400 });
      }
      if (!admissionNo || amount <= 0 || !dueDate) {
        return NextResponse.json({ error: "The student, the amount and the due date are required." }, { status: 400 });
      }

      const [studentRows] = await db.query(
        "SELECT admission_no AS admissionNo, full_name AS studentName, grade AS className, section AS sectionName, campus FROM students WHERE admission_no = ? LIMIT 1",
        [admissionNo],
      );
      const student = (studentRows as { admissionNo: string; studentName: string; className: string; sectionName: string; campus: string }[])[0];
      if (!student) return NextResponse.json({ error: "That student could not be found." }, { status: 404 });

      const [existing] = await db.query(
        "SELECT id FROM fee_charges WHERE migration_reference = ? AND admission_no = ?",
        [migrationReference, admissionNo],
      );
      if ((existing as unknown[]).length) {
        return NextResponse.json({ error: "This migration reference has already been imported." }, { status: 409 });
      }

      const [invoiceResult] = await db.query(
        `INSERT INTO fee_invoices
           (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date,
            subtotal, discount, total, paid_amount, status, migration_reference, is_opening, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 0.00, 'Issued', ?, 1, ?, ?)`,
        [
          "PENDING",
          admissionNo,
          student.studentName,
          student.className,
          text(body.sessionName, 32) || "",
          student.campus,
          dueDate,
          dueDate,
          amount,
          amount,
          migrationReference,
          `Opening dues imported - ${migrationReference}`,
          actor,
        ],
      );
      const invoiceId = Number((invoiceResult as { insertId: number }).insertId);
      const invoiceNo = `INV-OPEN-${String(invoiceId).padStart(5, "0")}`;
      await db.query(`UPDATE fee_invoices SET invoice_no = ? WHERE id = ?`, [invoiceNo, invoiceId]);

      const key = duplicateKey({
        admissionNo,
        feeHead,
        servicePeriodStart: dueDate,
        servicePeriodEnd: dueDate,
        chargeType: "Opening Dues",
      });
      await db.query(
        `INSERT INTO fee_charges
           (invoice_id, admission_no, student_name, class_name, section_name, campus, session_name, enrollment_id,
            fee_head, charge_type, service_period_start, service_period_end, service_month,
            quantity, unit_amount, amount, discount_amount, tax_name, tax_rate, tax_amount, net_amount, due_date,
            dup_key, unique_reference, head_code, is_opening, migration_reference, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'Opening Dues', ?, ?, NULL, 1.00, ?, ?, 0.00, NULL, 0.000, 0.00, ?, ?, ?, '', ?, 1, ?, ?)`,
        [
          invoiceId,
          admissionNo,
          student.studentName,
          student.className,
          student.sectionName,
          student.campus,
          text(body.sessionName, 32) || "",
          feeHead,
          dueDate,
          dueDate,
          amount,
          amount,
          amount,
          dueDate,
          key,
          migrationReference,
          headCodes.get(feeHead) ?? null,
          actor,
        ],
      );

      for (const entry of billingEntries(amount, 0)) {
        await db.query(
          `INSERT INTO fee_ledger_entries
             (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
           VALUES ('Billing', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [invoiceNo, entry.accountCode, entry.debit, entry.credit, invoiceId, admissionNo, entry.description, actor],
        );
      }

      return NextResponse.json({ message: `Opening dues imported as ${invoiceNo} (${migrationReference}).`, invoiceNo });
    }

    /* ---------------- advance: a liability until it is applied ---------------- */
    if (action === "apply-advance") {
      const advanceId = Number(body.advanceId);
      const invoiceId = Number(body.invoiceId);
      const amount = round2(Number(body.amount) || 0);
      if (!advanceId || !invoiceId || amount <= 0) {
        return NextResponse.json({ error: "The advance, the invoice and the amount are required." }, { status: 400 });
      }

      const [advances] = await db.query(
        "SELECT id, amount, COALESCE((SELECT SUM(amount) FROM fee_advance_allocations WHERE advance_id = fee_advances.id), 0) AS allocated FROM fee_advances WHERE id = ? LIMIT 1",
        [advanceId],
      );
      const advance = (advances as { id: number; amount: number; allocated: number }[])[0];
      if (!advance) return NextResponse.json({ error: "That advance could not be found." }, { status: 404 });

      const free = advanceBalance({ amount: Number(advance.amount), allocated: Number(advance.allocated) });
      if (amount > free.unallocated + 0.001) {
        return NextResponse.json(
          { error: `Only ${free.unallocated.toFixed(2)} of that advance is unallocated.` },
          { status: 400 },
        );
      }

      const [invoices] = await db.query(
        "SELECT id, invoice_no AS invoiceNo, total, paid_amount AS paidAmount, admission_no AS admissionNo, status FROM fee_invoices WHERE id = ? LIMIT 1",
        [invoiceId],
      );
      const invoice = (invoices as { id: number; invoiceNo: string; total: number; paidAmount: number; admissionNo: string; status: string }[])[0];
      if (!invoice) return NextResponse.json({ error: "That invoice could not be found." }, { status: 404 });
      if (invoice.status === "Voided" || invoice.status === "Draft") {
        return NextResponse.json({ error: "An advance can only be applied to an issued invoice." }, { status: 409 });
      }

      await db.query(
        "INSERT INTO fee_advance_allocations (advance_id, invoice_id, amount, allocated_by, note) VALUES (?, ?, ?, ?, ?)",
        [advanceId, invoiceId, amount, actor, `Applied by ${actor}`],
      );

      // The advance leaves the liability and becomes a payment on the bill.
      await db.query(
        `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by, status, posted_at, posted_by, notes)
         VALUES (?, ?, 'Cash', ?, ?, 'Posted', NOW(), ?, ?)`,
        [invoiceId, amount, `ADV-${advanceId}`, actor, actor, `Advance ${advanceId} applied`],
      );

      const [sumRows] = await db.query(
        "SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = ? AND status = 'Posted'",
        [invoiceId],
      );
      const paid = round2(Number((sumRows as { paid: number }[])[0]?.paid) || 0);
      const total = round2(Number(invoice.total) || 0);
      const status = paid <= 0.001 ? "Issued" : paid + 0.001 >= total ? "Paid" : "Partially Paid";
      await db.query("UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = ?", [paid, status, invoiceId]);

      for (const entry of collectionEntries(amount, "Cash")) {
        await db.query(
          `INSERT INTO fee_ledger_entries
             (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
           VALUES ('Collection', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [`ADV-${advanceId}`, entry.accountCode, entry.debit, entry.credit, invoiceId, invoice.admissionNo, entry.description, actor],
        );
      }

      return NextResponse.json({
        message: `${amount.toFixed(2)} of the advance applied to ${invoice.invoiceNo}. The dues are reduced now.`,
        remaining: round2(free.unallocated - amount),
      });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("Fee billing action failed:", error);
    const sql = (error as { sql?: string }).sql;
    if (sql) console.error("Failing SQL:", sql);
    return NextResponse.json({ error: "The billing action could not be completed." }, { status: 500 });
  }
}

export { deriveInvoiceStatus, outstandingFor, collectionEntries };
