import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Family Fee Calculator (PRD: accounting > family fee calculator).
 *
 *   "Family select > active children/class fees load > sibling discount
 *    rule, eligible heads aur priority order choose > before/after
 *    totals preview > Save Quote ya Submit Discount Approval.
 *    Calculation apne aap ledger/payment create na kare. Approval ke
 *    baad student fee plans par effective date se discount attach;
 *    family discount do baar apply na ho."
 *
 * How that lives here:
 *
 *   - A rule belongs to one family (a family code with its active
 *     children), one session. It carries a Percent or Fixed discount
 *     and the eligible heads in priority order.
 *   - The calculator is read-only: every number it shows is computed
 *     from the children's class fee plans. It never writes a ledger
 *     entry or a payment.
 *   - Two endings: Save Quote (kept as a quote) or Submit Discount
 *     Approval. An admin approves or rejects; on approval the rule
 *     takes an effective date.
 *   - The billing engine then carries the discount on the children's
 *     monthly charges from that date. A head is discounted once: never
 *     stacked with a second rule, and not where an individual override
 *     already applies.
 */

type ChildFee = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  beforeMonthly: number;
  afterMonthly: number;
  lines: { headName: string; headCode: string; amount: number; discount: number; priority: number | null }[];
};

/** The active children of each family, with the heads their classes pay. */
async function loadFamilies() {
  const [students] = await db.query(
    `SELECT s.family_code AS familyCode, s.admission_no AS admissionNo, s.full_name AS studentName,
            s.grade AS className, s.section AS sectionName, s.campus
       FROM students s WHERE s.status = 'Active' AND s.family_code <> ''
      ORDER BY s.family_code, s.grade, s.full_name`,
  );
  const rows = students as {
    familyCode: string;
    admissionNo: string;
    studentName: string;
    className: string;
    sectionName: string;
    campus: string;
  }[];

  const families = new Map<string, { familyCode: string; campus: string; students: typeof rows; payableHeads: { headCode: string; headName: string }[] }>();
  for (const row of rows) {
    const family = families.get(row.familyCode) ?? { familyCode: row.familyCode, campus: row.campus, students: [], payableHeads: [] };
    family.students.push(row);
    families.set(row.familyCode, family);
  }

  for (const family of families.values()) {
    const classNames = family.students.map((student) => student.className);
    if (!classNames.length) continue;
    const placeholders = classNames.map(() => "?").join(",");
    const [plans] = await db.query(
      `SELECT p.fee_head AS feeHead, COALESCE(t.code, '') AS headCode
         FROM fee_plans p LEFT JOIN fee_types t ON t.name = p.fee_head
        WHERE p.class_name IN (${placeholders}) AND p.is_active = 1
        ORDER BY p.fee_head`,
      classNames,
    );
    const seen = new Set<string>();
    for (const plan of plans as { feeHead: string; headCode: string }[]) {
      const key = `${plan.headCode}|${plan.feeHead}`;
      if (seen.has(key)) continue;
      seen.add(key);
      family.payableHeads.push({ headCode: plan.headCode, headName: plan.feeHead });
    }
  }
  return Array.from(families.values());
}

/** The saved rules, with their eligible heads in priority order. */
async function loadRules() {
  const [rules] = await db.query(
    `SELECT id, family_code AS familyCode, campus, session_name AS sessionName, rule_name AS ruleName,
            discount_type AS discountType, discount_value AS discountValue,
            COALESCE(DATE_FORMAT(effective_from, '%Y-%m-%d'), '') AS effectiveFrom,
            COALESCE(DATE_FORMAT(effective_to, '%Y-%m-%d'), '') AS effectiveTo,
            status, COALESCE(notes, '') AS notes, is_demo AS isDemo,
            COALESCE(requested_by, '') AS requestedBy,
            COALESCE(DATE_FORMAT(submitted_at, '%Y-%m-%d'), '') AS submittedAt,
            COALESCE(DATE_FORMAT(approved_at, '%Y-%m-%d'), '') AS approvedAt,
            COALESCE(approved_by, '') AS approvedBy
       FROM fee_family_discount_rules
      ORDER BY FIELD(status, 'Pending Approval', 'Quote', 'Approved', 'Rejected'), updated_at DESC`,
  );
  const out = [];
  for (const rule of rules as {
    id: number;
    familyCode: string;
    campus: string;
    sessionName: string;
    ruleName: string;
    discountType: string;
    discountValue: string;
    effectiveFrom: string;
    effectiveTo: string;
    status: string;
    notes: string;
    isDemo: number;
    requestedBy: string;
    submittedAt: string;
    approvedAt: string;
    approvedBy: string;
  }[]) {
    const [heads] = await db.query(
      `SELECT head_code AS headCode, head_name AS headName, priority FROM fee_family_discount_heads WHERE rule_id = ? ORDER BY priority, id`,
      [rule.id],
    );
    out.push({
      ...rule,
      discountValue: Number(rule.discountValue),
      isDemo: Number(rule.isDemo) === 1,
      heads: heads as { headCode: string; headName: string; priority: number }[],
    });
  }
  return out;
}

/**
 * The numbers, and nothing else: a family's active children, the
 * monthly fee heads their classes charge, and what the rule would
 * leave them. Reads fee plans only - no ledger, no payment row.
 */
async function computeBeforeAfter(input: {
  familyCode: string;
  discountType: string;
  discountValue: number;
  heads: { headCode: string; headName: string }[];
  issueDate: string;
}): Promise<{ children: ChildFee[]; beforeTotal: number; afterTotal: number }> {
  const [children] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, s.grade AS className, s.section AS sectionName
       FROM students s
      WHERE s.family_code = ? AND s.status = 'Active'
      ORDER BY s.grade, s.full_name`,
    [input.familyCode],
  );
  const childRows = children as { admissionNo: string; studentName: string; className: string; sectionName: string }[];

  const result: ChildFee[] = [];
  let beforeTotal = 0;
  let afterTotal = 0;
  let fixedPool = input.discountType === "Fixed" ? round2(input.discountValue) : 0;

  // the fixed pool sits with the family: the first child's eligible
  // heads consume it, in priority order, then the next child draws what
  // remains - the discount is taken once per family, never re-applied
  for (const child of childRows) {
    const [plans] = await db.query(
      `SELECT p.fee_head AS feeHead, COALESCE(t.code, '') AS headCode, p.amount
         FROM fee_plans p LEFT JOIN fee_types t ON t.name = p.fee_head
        WHERE p.class_name = ? AND p.is_active = 1 AND p.frequency = 'Monthly'
          AND p.effective_from <= ?
          AND (p.effective_to IS NULL OR p.effective_to >= ?)
          AND p.charge_type <> 'Transport'
        ORDER BY p.fee_head`,
      [child.className, input.issueDate, input.issueDate],
    );
    const linePlans = plans as { feeHead: string; headCode: string; amount: string }[];

    const lines: ChildFee["lines"] = [];
    let childBefore = 0;
    let childAfter = 0;
    for (const plan of linePlans) {
      const amount = Number(plan.amount) || 0;
      const priority = input.heads.findIndex((head) => head.headName === plan.feeHead);
      let discount = 0;
      if (priority >= 0 && amount > 0) {
        discount = input.discountType === "Percent"
          ? round2((amount * round2(input.discountValue)) / 100)
          : Math.min(round2(fixedPool), amount);
        if (input.discountType === "Fixed") fixedPool = round2(fixedPool - discount);
      }
      discount = Math.min(discount, amount);
      lines.push({
        headName: plan.feeHead,
        headCode: plan.headCode,
        amount,
        discount,
        priority: priority >= 0 ? priority + 1 : null,
      });
      childBefore += amount;
      childAfter += amount - discount;
    }
    beforeTotal = round2(beforeTotal + childBefore);
    afterTotal = round2(afterTotal + childAfter);
    result.push({ ...child, beforeMonthly: round2(childBefore), afterMonthly: round2(childAfter), lines });
  }

  return { children: result, beforeTotal, afterTotal };
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [families, rules] = await Promise.all([loadFamilies(), loadRules()]);
  return NextResponse.json({ families, rules });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    /* ---------------- a quote (also reused for submit) ---------------- */
    if (kind === "rule" || kind === "submit") {
      const familyCode = text(body.familyCode, 32);
      const campus = text(body.campus, 100) || "Main Campus";
      const sessionName = text(body.sessionName, 32) || "2026 - 2027";
      const ruleName = text(body.ruleName, 120);
      const discountType = text(body.discountType, 20);
      const discountValue = round2(Number(body.discountValue) || 0);
      const effectiveFrom = text(body.effectiveFrom, 10);
      const notes = text(body.notes, 255);
      const rawHeads = (Array.isArray(body.heads) ? (body.heads as Record<string, unknown>[]) : [])
        .filter((head) => text(head.headName, 120));

      if (!familyCode) return NextResponse.json({ error: "Choose the family." }, { status: 400 });
      if (!ruleName) return NextResponse.json({ error: "Name the rule." }, { status: 400 });
      if (!["Percent", "Fixed"].includes(discountType)) {
        return NextResponse.json({ error: "The discount is a Percent or a Fixed amount." }, { status: 400 });
      }
      if (discountValue <= 0 || (discountType === "Percent" && discountValue > 100)) {
        return NextResponse.json({ error: "A Percent sits between 0 and 100; a Fixed amount is positive." }, { status: 400 });
      }
      if (!rawHeads.length) {
        return NextResponse.json({ error: "Pick at least one eligible head." }, { status: 400 });
      }

      const update = body.id !== undefined && body.id !== null && kind === "rule" && Number(body.id);
      if (!update) {
        // a family holds one live rule per name; no doubles
        const [clash] = await db.query(
          "SELECT id FROM fee_family_discount_rules WHERE family_code = ? AND session_name = ? AND rule_name = ?",
          [familyCode, sessionName, ruleName],
        );
        if ((clash as unknown[]).length) {
          return NextResponse.json({ error: `The family already has a rule named "${ruleName}" for this session.` }, { status: 409 });
        }
      }

      let ruleId = update ? Number(body.id) : 0;
      if (update) {
        const [existing] = await db.query("SELECT status FROM fee_family_discount_rules WHERE id = ?", [ruleId]);
        const current = (existing as { status: string }[])[0];
        if (!current) return NextResponse.json({ error: "That rule no longer exists." }, { status: 404 });
        if (current.status === "Approved") {
          return NextResponse.json({ error: "An approved rule is settled - take a new quote to change it." }, { status: 409 });
        }
        await db.query(
          `UPDATE fee_family_discount_rules
              SET family_code = ?, campus = ?, session_name = ?, rule_name = ?, discount_type = ?,
                  discount_value = ?, notes = ?, requested_by = COALESCE(requested_by, ?)
            WHERE id = ?`,
          [familyCode, campus, sessionName, ruleName, discountType, discountValue, notes, actor, ruleId],
        );
        await db.query("DELETE FROM fee_family_discount_heads WHERE rule_id = ?", [ruleId]);
      } else {
        const [result] = await db.query(
          `INSERT INTO fee_family_discount_rules
             (family_code, campus, session_name, rule_name, discount_type, discount_value, status, effective_from, notes, requested_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            familyCode,
            campus,
            sessionName,
            ruleName,
            discountType,
            discountValue,
            kind === "submit" ? "Pending Approval" : "Quote",
            kind === "submit" && effectiveFrom ? effectiveFrom : null,
            notes,
            actor,
          ],
        );
        ruleId = Number((result as { insertId: number }).insertId);
      }

      let priority = 0;
      for (const head of rawHeads) {
        await db.query(
          `INSERT INTO fee_family_discount_heads (rule_id, head_code, head_name, priority) VALUES (?, ?, ?, ?)`,
          [ruleId, text(head.headCode, 30).toUpperCase(), text(head.headName, 120), priority],
        );
        priority += 1;
      }

      if (update) {
        return NextResponse.json({ id: ruleId, message: `Quote "${ruleName}" updated with ${rawHeads.length} eligible head(s).` });
      }
      if (kind === "submit") {
        return NextResponse.json({
          id: ruleId,
          message: `${ruleName} submitted for discount approval${effectiveFrom ? `, effective ${effectiveFrom}` : ""}.`,
        });
      }
      return NextResponse.json({ id: ruleId, message: `Quote "${ruleName}" saved for ${familyCode}. Nothing is billed by it yet.` });
    }

    /* ---------------- the before/after preview, read-only ---------------- */
    if (kind === "calc" || kind === "before") {
      const familyCode = text(body.familyCode, 32);
      const issueDate = text(body.issueDate, 10) || new Date().toISOString().slice(0, 10);
      let discountType = text(body.discountType, 20);
      let discountValue = round2(Number(body.discountValue) || 0);
      let heads = (Array.isArray(body.heads) ? (body.heads as { headCode?: unknown; headName?: unknown }[]) : [])
        .map((head) => ({ headCode: text(head.headCode, 30).toUpperCase(), headName: text(head.headName, 120) }))
        .filter((head) => head.headName);

      // or compute straight from a saved rule
      const ruleId = Number(body.ruleId) || 0;
      if (ruleId) {
        const [rules] = await db.query(
          "SELECT discount_type AS discountType, discount_value AS discountValue FROM fee_family_discount_rules WHERE id = ?",
          [ruleId],
        );
        const rule = (rules as { discountType: string; discountValue: string }[])[0];
        if (!rule) return NextResponse.json({ error: "That rule no longer exists." }, { status: 404 });
        discountType = rule.discountType;
        discountValue = Number(rule.discountValue);
        const [ruleHeads] = await db.query(
          "SELECT head_code, head_name FROM fee_family_discount_heads WHERE rule_id = ? ORDER BY priority, id",
          [ruleId],
        );
        heads = (ruleHeads as { head_code: string; head_name: string }[]).map((head) => ({ headCode: head.head_code, headName: head.head_name }));
      }

      if (!familyCode) return NextResponse.json({ error: "Choose the family." }, { status: 400 });
      // a "before" look needs no rule at all - just the family's fees
      if (kind === "calc" && !heads.length) {
        return NextResponse.json({ error: "Pick at least one eligible head." }, { status: 400 });
      }
      if (kind === "before") {
        discountType = "Percent";
        discountValue = 0;
        heads = [];
      }

      const preview = await computeBeforeAfter({ familyCode, discountType, discountValue, heads, issueDate });
      return NextResponse.json({
        preview,
        note: kind === "before" ? "The family's fees as they stand today." : "A preview only - no ledger, no payment, no charge is created.",
      });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (error) {
    console.error("Family fee calculator failed:", error);
    return NextResponse.json({ error: "The request could not be saved." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const id = Number(body.id);
    if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });

    /* ---------------- approval, with the date it starts ---------------- */
    if (kind === "approve") {
      const effFrom = text(body.effectiveFrom, 10);
      if (!effFrom) {
        return NextResponse.json({ error: "An approval needs the date the discount becomes effective." }, { status: 400 });
      }
      const [existing] = await db.query(
        "SELECT family_code, rule_name, status FROM fee_family_discount_rules WHERE id = ?",
        [id],
      );
      const rule = (existing as { family_code: string; rule_name: string; status: string }[])[0];
      if (!rule) return NextResponse.json({ error: "That rule no longer exists." }, { status: 404 });
      if (rule.status === "Approved") return NextResponse.json({ error: "Already approved." }, { status: 409 });
      if (rule.status === "Rejected") return NextResponse.json({ error: "A rejected rule stays rejected - quote it again." }, { status: 409 });
      if (rule.status !== "Pending Approval") {
        return NextResponse.json({ error: "Submit the quote for approval before approving it." }, { status: 400 });
      }
      // family discount applies once: the rules that already sit approved
      // for this family would stack with this one
      const [already] = await db.query(
        `SELECT rule_name FROM fee_family_discount_rules
          WHERE family_code = ? AND status = 'Approved' AND id <> ?`,
        [rule.family_code, id],
      );
      if ((already as { rule_name: string }[]).length) {
        const live = (already as { rule_name: string }[])[0].rule_name;
        return NextResponse.json(
          { error: `${rule.family_code} already gets the family discount "${live}". Retire or reject that one first - the discount must never apply twice.` },
          { status: 409 },
        );
      }
      await db.query(
        `UPDATE fee_family_discount_rules
            SET status = 'Approved', effective_from = ?, approved_at = NOW(), approved_by = ?, decided_at = NOW()
          WHERE id = ?`,
        [effFrom, actor, id],
      );
      return NextResponse.json({
        message: `${rule.rule_name} approved. ${rule.family_code}'s bills carry the discount from ${effFrom} onward; already-issued invoices are unchanged.`,
      });
    }

    if (kind === "reject") {
      const [existing] = await db.query("SELECT rule_name, status FROM fee_family_discount_rules WHERE id = ?", [id]);
      const rule = (existing as { rule_name: string; status: string }[])[0];
      if (!rule) return NextResponse.json({ error: "That rule no longer exists." }, { status: 404 });
      if (rule.status === "Approved") return NextResponse.json({ error: "An approved rule cannot be rejected." }, { status: 409 });
      if (rule.status === "Rejected") return NextResponse.json({ error: "Already rejected." }, { status: 409 });
      await db.query("UPDATE fee_family_discount_rules SET status = 'Rejected', decided_at = NOW() WHERE id = ?", [id]);
      return NextResponse.json({ message: `${rule.rule_name} rejected. The family keeps its standard fees.` });
    }

    if (kind === "submit") {
      const [existing] = await db.query("SELECT rule_name, status FROM fee_family_discount_rules WHERE id = ?", [id]);
      const rule = (existing as { rule_name: string; status: string }[])[0];
      if (!rule) return NextResponse.json({ error: "That rule no longer exists." }, { status: 404 });
      if (rule.status !== "Quote") {
        return NextResponse.json({ error: "Only a saved quote can be submitted." }, { status: 409 });
      }
      await db.query("UPDATE fee_family_discount_rules SET status = 'Pending Approval', submitted_at = NOW() WHERE id = ?", [id]);
      return NextResponse.json({ message: `${rule.rule_name} submitted for discount approval.` });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (error) {
    console.error("Family fee calculator update failed:", error);
    return NextResponse.json({ error: "The request could not be saved." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
    const [existing] = await db.query(
      "SELECT rule_name, status FROM fee_family_discount_rules WHERE id = ?",
      [id],
    );
    const rule = (existing as { rule_name: string; status: string }[])[0];
    if (!rule) return NextResponse.json({ error: "That rule no longer exists." }, { status: 404 });
    if (rule.status === "Approved") {
      return NextResponse.json({ error: "An approved rule is part of billing history - reject future use by quoting a new rule instead." }, { status: 409 });
    }
    await db.query("DELETE FROM fee_family_discount_rules WHERE id = ?", [id]);
    return NextResponse.json({ message: `${rule.rule_name} deleted.` });
  } catch (error) {
    console.error("Family fee calculator delete failed:", error);
    return NextResponse.json({ error: "The rule could not be deleted." }, { status: 500 });
  }
}
