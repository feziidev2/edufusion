import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2, isBalanced, type LedgerEntry } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";

/**
 * Direct Payment - Custom Payment (PRD: accounting > direct payment > custom payment).
 *
 *   "Payer name*, purpose/fee head*, amount*, date*, payment account*,
 *    method* aur reference enter; student/family link optional.
 *    Preview accounting category > post > receipt. Agar existing
 *    invoice settle ho raha ho to usi invoice par allocate karein;
 *    custom income bana kar dues outstanding na chhorein. Nonstudent
 *    income separate reportable ho."
 *
 * How the route keeps the books straight:
 *
 *   - The purpose is a fee head (fee_types) and the preview shows its
 *     accounting category before anything is taken: which account the
 *     money credits, Revenue or Liability.
 *   - When an optional student is linked and they owe for that head, the
 *     money walks onto their oldest such invoice - it never becomes
 *     side income while a matching bill sits open.
 *   - Whatever stays income goes straight to the fee head's own
 *     account, and a receipt whose payer is not a student is kept apart
 *     in the day report - non-student income reads on its own.
 *   - A refund or reversal is admin-only, carries a reason, posts the
 *     money back out of the same accounts, and lets the invoices
 *     recalculate from the payments still Posted.
 */

const COLLECTION_METHODS: Record<string, string> = {
  Cash: "Cash",
  "Bank Transfer": "Bank Transfer",
  Card: "Card",
  Cheque: "Cheque",
  "Online Gateway": "Online",
};

const DECIDER_ROLES = ["admin"];

type FeeHeadRow = {
  id: number;
  name: string;
  code: string;
  category: string;
  account: string;
  accountType: string;
  refundable: boolean;
};

type StudentRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  familyCode: string;
};

type OpenInvoice = {
  id: number;
  invoiceNo: string;
  dueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
  heads: string[];
};

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The fee head the money is for, by id. */
async function loadHead(purposeId: number): Promise<FeeHeadRow | null> {
  const [rows] = await db.query(
    `SELECT id, name, COALESCE(code, '') AS code, COALESCE(category, '') AS category,
            account, account_type AS accountType, refundable
       FROM fee_types WHERE id = ? AND status = 'Active'`,
    [purposeId],
  );
  const row = (rows as Record<string, unknown>[])[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    name: String(row.name),
    code: String(row.code),
    category: String(row.category),
    account: String(row.account),
    accountType: String(row.accountType),
    refundable: Number(row.refundable) === 1,
  };
}

/** The student behind an optional link, by admission number or name. */
async function loadStudent(query: string): Promise<StudentRow | null> {
  if (!query) return null;
  const [rows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName,
            s.grade AS className, s.section AS sectionName, s.campus,
            COALESCE(s.family_code, '') AS familyCode
       FROM students s
      WHERE s.status = 'Active' AND s.admission_no = ?`,
    [query],
  );
  const found = (rows as StudentRow[])[0];
  if (found) return found;
  const [nameRows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName,
            s.grade AS className, s.section AS sectionName, s.campus,
            COALESCE(s.family_code, '') AS familyCode
       FROM students s
      WHERE s.status = 'Active' AND s.full_name LIKE ? LIMIT 8`,
    [`%${query}%`],
  );
  return (nameRows as StudentRow[])[0] ?? null;
}

/** The student's open bills, each with the fee heads it charges for. */
async function loadOpenInvoices(admissionNo: string): Promise<OpenInvoice[]> {
  const [rows] = await db.query(
    `SELECT i.id, i.invoice_no AS invoiceNo,
            DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
            i.total, i.paid_amount AS paid, i.status
       FROM fee_invoices i
      WHERE i.admission_no = ? AND i.total - i.paid_amount > 0.005
        AND i.status NOT IN ('Draft', 'Paid', 'Voided', 'Void')`,
    [admissionNo],
  );
  const base = (rows as Record<string, unknown>[]).map((row) => {
    const total = round2(Number(row.total));
    const paid = round2(Number(row.paid));
    return {
      id: Number(row.id),
      invoiceNo: String(row.invoiceNo),
      dueDate: String(row.dueDate),
      total,
      paid,
      outstanding: round2(total - paid),
      status: String(row.status),
      heads: [] as string[],
    };
  });
  if (!base.length) return base;
  const [items] = await db.query(
    `SELECT invoice_id, fee_type FROM fee_invoice_items WHERE invoice_id IN (?)`,
    [base.map((invoice) => invoice.id)],
  );
  const itemsById = new Map<number, string[]>();
  for (const item of items as { invoice_id: number; fee_type: string }[]) {
    const list = itemsById.get(Number(item.invoice_id)) ?? [];
    list.push(String(item.fee_type));
    itemsById.set(Number(item.invoice_id), list);
  }
  for (const invoice of base) invoice.heads = itemsById.get(invoice.id) ?? [];
  return base.sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.id - b.id);
}

/** The school's payment policy for the campus the student studies on. */
async function loadPolicy(campus: string): Promise<{ allowPartial: boolean; minimumPartAmount: number }> {
  const [rows] = await db.query(
    `SELECT allow_partial AS allowPartial, minimum_part_amount AS minimumPartAmount
       FROM fee_payment_settings
      WHERE is_active = 1 AND (campus = ? OR campus IS NULL OR campus = '')
      ORDER BY campus DESC LIMIT 1`,
    [campus],
  );
  const row = (rows as { allowPartial: number; minimumPartAmount: string }[])[0];
  if (!row) return { allowPartial: true, minimumPartAmount: 0 };
  return { allowPartial: Number(row.allowPartial) === 1, minimumPartAmount: Number(row.minimumPartAmount) || 0 };
}

/**
 * The plan: the money settling a matching bill first, the rest to the
 * head's own account. Nothing here writes - it is the preview.
 */
function buildPlan(
  candidates: OpenInvoice[],
  amount: number,
  mode: "invoice" | "income",
) {
  let left = round2(amount);
  const lines: { invoiceId: number; invoiceNo: string; dueDate: string; outstanding: number; allocated: number }[] = [];
  if (mode === "invoice") {
    for (const invoice of candidates) {
      if (left <= 0.005) break;
      const take = round2(Math.min(left, invoice.outstanding));
      left = round2(left - take);
      if (take <= 0.005) continue;
      lines.push({ invoiceId: invoice.id, invoiceNo: invoice.invoiceNo, dueDate: invoice.dueDate, outstanding: invoice.outstanding, allocated: take });
    }
  }
  const applied = round2(lines.reduce((sum, line) => sum + line.allocated, 0));
  const income = round2(Math.max(0, round2(amount) - applied));
  return { lines, applied, income };
}

/** The ledger write: balanced entries under one transaction reference. */
async function writeLedger(
  executor: {
    query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>;
  },
  entries: LedgerEntry[],
  txnType: string,
  txnRef: string,
  options: { invoiceId?: number | null; admissionNo?: string | null; description?: string; actor: string },
) {
  if (!isBalanced(entries)) return false;
  for (const entry of entries) {
    await executor.query(
      `INSERT INTO fee_ledger_entries
         (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        txnType,
        txnRef,
        entry.accountCode,
        entry.debit,
        entry.credit,
        options.invoiceId ?? null,
        options.admissionNo ?? null,
        options.description ?? entry.description,
        options.actor,
      ],
    );
  }
  return true;
}

/** The invoice status, recalculated from the payments actually posted for it. */
async function refreshInvoice(executor: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> }, invoiceId: number) {
  const [sumRows] = await executor.query(
    `SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = ? AND status = 'Posted'`,
    [invoiceId],
  );
  const paid = round2(Number((sumRows as { paid: number }[])[0]?.paid) || 0);
  const [invoiceRows] = await executor.query(`SELECT total FROM fee_invoices WHERE id = ?`, [invoiceId]);
  const total = round2(Number((invoiceRows as { total: number }[])[0]?.total) || 0);
  const status = paid <= 0.001 ? "Issued" : paid + 0.001 >= total ? "Paid" : "Partially Paid";
  await executor.query(`UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = ?`, [paid, status, invoiceId]);
  return { paid, total, status };
}

async function loadReport(date: string) {
  const [rows] = await db.query(
    `SELECT c.id, c.payment_no AS paymentNo, c.payer_name AS payerName,
            COALESCE(c.payer_contact, '') AS payerContact, c.purpose, COALESCE(c.purpose_code, '') AS purposeCode,
            COALESCE(c.purpose_category, '') AS purposeCategory, c.purpose_account AS purposeAccount, c.account_type AS accountType,
            c.amount, COALESCE(c.invoice_no, '') AS invoiceNo,
            COALESCE(c.student_no, '') AS studentNo, COALESCE(c.student_name, '') AS studentName,
            COALESCE(c.method, '') AS method, COALESCE(c.payment_account, '') AS paymentAccount,
            COALESCE(c.reference, '') AS reference, c.status,
            COALESCE(c.reverse_reason, '') AS reverseReason,
            COALESCE(c.reversed_by, '') AS reversedBy,
            COALESCE(DATE_FORMAT(c.reversed_at, '%Y-%m-%d %H:%i'), '') AS reversedAt,
            COALESCE(c.received_by, '') AS receivedBy, COALESCE(c.note, '') AS note
       FROM fee_custom_payments c
      WHERE DATE(c.received_at) = ?
      ORDER BY c.id DESC`,
    [date],
  );
  const receipts = (rows as Record<string, unknown>[]).map((row) => ({
    ...row,
    amount: round2(Number(row.amount)),
    settlement: row.invoiceNo ? true : false,
    nonStudent: !row.studentNo,
  }));
  const [totalRows] = await db.query(
    `SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount
       FROM fee_custom_payments
      WHERE DATE(received_at) = ? AND status = 'Posted'
      GROUP BY method`,
    [date],
  );
  const totals = (totalRows as { method: string; count: number; amount: string }[]).map((row) => ({
    method: row.method,
    count: Number(row.count),
    amount: round2(Number(row.amount)),
  }));
  const [headRows] = await db.query(
    `SELECT purpose, COALESCE(purpose_account, '') AS account, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount
       FROM fee_custom_payments
      WHERE DATE(received_at) = ? AND status = 'Posted' AND invoice_id IS NULL
      GROUP BY purpose, purpose_account`,
    [date],
  );
  const incomeByHead = (headRows as { purpose: string; account: string; count: number; amount: string }[]).map((row) => ({
    purpose: row.purpose,
    account: row.account,
    count: Number(row.count),
    amount: round2(Number(row.amount)),
  }));
  return { date, receipts, totals, incomeByHead };
}

/* ================================================================
 *  GET  -  the heads, the optional student's bills, the day report
 * ================================================================ */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);

  /* ---------------- the fee heads for the purpose select ---------------- */
  if (url.searchParams.get("heads")) {
    const [rows] = await db.query(
      `SELECT id, name, COALESCE(code, '') AS code, COALESCE(category, '') AS category,
              account, account_type AS accountType, refundable
         FROM fee_types
        WHERE status = 'Active'
        ORDER BY name`,
    );
    const heads = (rows as Record<string, unknown>[]).map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      code: String(row.code),
      category: String(row.category),
      account: String(row.account),
      accountType: String(row.accountType),
      refundable: Number(row.refundable) === 1,
    }));
    return NextResponse.json({ heads });
  }

  /* ---------------- the optional student link with bills ---------------- */
  const search = text(url.searchParams.get("search") || "", 120);
  if (search) {
    const student = await loadStudent(search);
    if (!student) return NextResponse.json({ error: `No active student matches "${search}".` }, { status: 404 });
    const invoices = await loadOpenInvoices(student.admissionNo);
    const arrears = round2(invoices.reduce((sum, invoice) => sum + invoice.outstanding, 0));
    return NextResponse.json({ student, invoices, arrears });
  }

  /* ---------------- the day report ---------------- */
  const date = text(url.searchParams.get("date") || "", 10) || todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "The report date must be YYYY-MM-DD." }, { status: 400 });
  }
  const report = await loadReport(date);
  return NextResponse.json({ canDecide: DECIDER_ROLES.includes(user.role), today: todayIso(), ...report });
}

/* ================================================================
 *  POST  -  the category preview and the posted receipt
 * ================================================================ */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;

    /* ---------------- the accounting category preview ---------------- */
    if (body.kind === "category-preview") {
      const purposeId = Number(body.purposeId);
      const amount = round2(Number(body.amount) || 0);
      if (!purposeId) return NextResponse.json({ error: "Choose the purpose / fee head." }, { status: 400 });
      if (amount <= 0) return NextResponse.json({ error: "Enter the amount." }, { status: 400 });
      const head = await loadHead(purposeId);
      if (!head) return NextResponse.json({ error: "That fee head is not active." }, { status: 404 });

      const student = await loadStudent(text(body.studentNo, 120));
      const candidates = student ? (await loadOpenInvoices(student.admissionNo)).filter((invoice) => invoice.heads.includes(head.name)) : [];
      const plan = buildPlan(candidates, amount, candidates.length ? "invoice" : "income");

      const ledgerPlan = [
        { account: "Cash / Bank", side: "debit", amount },
        ...(plan.applied > 0.005
          ? plan.lines.map((line) => ({ account: "Fee Receivable", side: "credit", amount: line.allocated, note: line.invoiceNo }))
          : []),
        ...(plan.income > 0.005 ? [{ account: head.account, side: "credit", amount: plan.income, note: `${head.name} income` }] : []),
      ];
      return NextResponse.json({
        head,
        mode: candidates.length ? "invoice" : "income",
        allocation: plan,
        candidateInvoices: candidates.map((invoice) => ({ id: invoice.id, invoiceNo: invoice.invoiceNo, dueDate: invoice.dueDate, outstanding: invoice.outstanding })),
        ledgerPlan,
      });
    }

    /* ---------------- post the receipt ---------------- */
    if (body.kind === "collect") {
      const payerName = text(body.payerName, 160);
      const payerContact = text(body.payerContact, 60);
      const purposeId = Number(body.purposeId);
      const amount = round2(Number(body.amount) || 0);
      const receivedAt = text(body.date, 10) || todayIso();
      const method = text(body.method, 40);
      const paymentAccount = text(body.paymentAccount, 80);
      const reference = text(body.reference, 80);
      const note = text(body.note, 255);

      if (!payerName) return NextResponse.json({ error: "The payer name is required." }, { status: 400 });
      if (!purposeId) return NextResponse.json({ error: "Choose the purpose / fee head." }, { status: 400 });
      if (amount <= 0) return NextResponse.json({ error: "Enter the amount." }, { status: 400 });
      if (!COLLECTION_METHODS[method]) {
        return NextResponse.json({ error: `The method must be one of: ${Object.keys(COLLECTION_METHODS).join(", ")}.` }, { status: 400 });
      }
      if (method !== "Cash" && !paymentAccount) {
        return NextResponse.json({ error: `Name the account the ${method.toLowerCase()} was received into.` }, { status: 400 });
      }
      if (method !== "Cash" && !reference) {
        return NextResponse.json({ error: "A reference is required for a non-cash payment." }, { status: 400 });
      }
      if (receivedAt > todayIso()) {
        return NextResponse.json({ error: "The date cannot be in the future." }, { status: 400 });
      }

      const head = await loadHead(purposeId);
      if (!head) return NextResponse.json({ error: "That fee head is not active." }, { status: 400 });

      const student = await loadStudent(text(body.studentNo, 120));
      let candidates: OpenInvoice[] = [];
      if (student) candidates = (await loadOpenInvoices(student.admissionNo)).filter((invoice) => invoice.heads.includes(head.name));

      const mode = candidates.length ? "invoice" : "income";
      const plan = buildPlan(candidates, amount, mode);

      // the school's own underpayment policy, on the invoice path
      if (mode === "invoice" && plan.applied < amount - 0.005) {
        return NextResponse.json(
          { error: `${round2(amount - plan.applied).toFixed(2)} would overflow what this student owes for ${head.name}. Take the extra from Manage Advance Fee.` },
          { status: 400 },
        );
      }
      const candidatesTotal = round2(candidates.reduce((sum, invoice) => sum + invoice.outstanding, 0));
      if (mode === "invoice" && plan.applied > 0.005 && plan.applied < candidatesTotal - 0.005) {
        const policy = await loadPolicy(student!.campus);
        if (!policy.allowPartial) {
          return NextResponse.json({ error: "This school only accepts full payments." }, { status: 400 });
        }
        if (plan.applied < Math.min(policy.minimumPartAmount, candidatesTotal) - 0.005) {
          return NextResponse.json(
            { error: `A part payment must be at least ${policy.minimumPartAmount.toFixed(2)}.` },
            { status: 400 },
          );
        }
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        const [insertHeader] = await connection.query(
          `INSERT INTO fee_custom_payments
             (payment_no, payer_name, payer_contact, purpose, purpose_code, purpose_category,
              purpose_account, account_type, amount, student_no, student_name, class_name,
              family_code, campus, invoice_id, invoice_no, method, payment_account, reference,
              received_at, received_by, note)
           VALUES ('PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            payerName,
            payerContact || null,
            head.name,
            head.code || null,
            head.category || null,
            head.account,
            head.accountType,
            amount,
            student?.admissionNo || null,
            student?.studentName || null,
            student?.className || null,
            student?.familyCode || null,
            student?.campus || null,
            plan.lines[0]?.invoiceId || null,
            plan.lines[0]?.invoiceNo || null,
            method,
            method === "Cash" ? null : paymentAccount,
            reference || null,
            receivedAt,
            actor,
            note || null,
          ],
        );
        const paymentId = Number((insertHeader as { insertId: number }).insertId);
        const paymentNo = buildReceiptNo("CUS", paymentId, receivedAt);
        await connection.query(`UPDATE fee_custom_payments SET payment_no = ? WHERE id = ?`, [paymentNo, paymentId]);

        const allocationLines = plan.lines;
        const breakdown = [];
        if (allocationLines.length) {
          breakdown.push(`settles ${allocationLines.map((line) => `${line.invoiceNo} ${line.allocated.toFixed(2)}`).join(" | ")}`);
          for (const line of allocationLines) {
            await connection.query(
              `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by, received_at, status, posted_at, posted_by, notes)
               VALUES (?, ?, ?, ?, ?, ?, 'Posted', NOW(), ?, ?)`,
              [
                line.invoiceId,
                line.allocated,
                COLLECTION_METHODS[method],
                paymentNo,
                actor,
                receivedAt,
                actor,
                `Custom payment ${paymentNo} by ${payerName} for ${head.name}`,
              ],
            );
            await refreshInvoice(connection, line.invoiceId);
          }
        }
        if (plan.income > 0.005) {
          breakdown.push(`${plan.income.toFixed(2)} income to ${head.account} (${head.name}${head.code ? ` ${head.code}` : ""})`);
        }
        await connection.query(`UPDATE fee_custom_payments SET breakdown = ? WHERE id = ?`, [breakdown.join("; ") || null, paymentId]);

        const entries: LedgerEntry[] = [
          { accountCode: method === "Cash" ? "Cash" : "Bank", debit: amount, credit: 0, description: `Custom payment ${paymentNo} received from ${payerName}` },
          ...(allocationLines.map((line) => ({
            accountCode: "Fee Receivable",
            debit: 0,
            credit: line.allocated,
            description: `Custom payment ${paymentNo} settled ${line.invoiceNo}`,
          }))),
          ...(plan.income > 0.005
            ? [{ accountCode: head.account, debit: 0, credit: plan.income, description: `Custom income ${paymentNo} for ${head.name}` }]
            : []),
        ];
        const posted = await writeLedger(connection, entries, "Collection", paymentNo, {
          invoiceId: allocationLines[0]?.invoiceId || null,
          admissionNo: student?.admissionNo || null,
          description: `Custom payment ${paymentNo} from ${payerName} for ${head.name}`,
          actor,
        });
        if (!posted) {
          await connection.rollback();
          return NextResponse.json({ error: "The ledger entries would not balance - the payment was not taken." }, { status: 400 });
        }

        // The guardian's app notification, only for a student-linked receipt.
        // Attribution is written directly so the unified inbox can show it;
        // every active linked guardian of the student is notified.
        if (student) {
          const message = `Payment of ${amount.toFixed(2)} received from ${payerName} for ${student.studentName} (${head.name}). Receipt ${paymentNo}.`;
          const [linkRows] = await connection.query(
            "SELECT DISTINCT l.parent_id FROM parent_student_links l JOIN parent_accounts p ON p.id = l.parent_id AND p.status = 'Active' WHERE l.admission_no = ?",
            [student.admissionNo],
          );
          const parentIds = (linkRows as { parent_id: number }[]).map((l) => Number(l.parent_id));
          if (parentIds.length) {
            await connection.query(
              `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
               VALUES ${parentIds.map(() => "(?, ?, 'App', ?, 'Queued')").join(", ")}`,
              parentIds.flatMap((parentId) => [paymentId, parentId, message]),
            );
          } else {
            await connection.query(
              `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
               VALUES (?, NULL, 'App', ?, 'Queued')`,
              [paymentId, message],
            );
          }
        }

        await connection.commit();

        return NextResponse.json({
          receipt: {
            id: paymentId,
            paymentNo,
            payerName,
            purpose: head.name,
            purposeCategory: head.category || "",
            purposeAccount: head.account,
            amount,
            mode,
            breakdown: breakdown.join("; "),
            headLines: allocationLines.map((line) => ({ invoiceNo: line.invoiceNo, allocated: line.allocated })),
            income: plan.income,
            studentName: student?.studentName || "",
            receivedAt,
            method,
            paymentAccount: method === "Cash" ? "Cash counter" : paymentAccount,
            reference: reference || null,
          },
          message: `Receipt ${paymentNo} of ${amount.toFixed(2)} posted${allocationLines.length ? `; settles ${allocationLines.map((line) => line.invoiceNo).join(", ")}` : ` as ${head.account} income`}.`,
        });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    /* ---------------- the receipt queued to the parent's app ---------------- */
    if (body.kind === "send") {
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
      const [rows] = await db.query(
        `SELECT payment_no, student_no, student_name, amount, status, payer_name FROM fee_custom_payments WHERE id = ?`,
        [id],
      );
      const payment = (rows as { payment_no: string; student_no: string | null; student_name: string | null; amount: string; status: string; payer_name: string }[])[0];
      if (!payment) return NextResponse.json({ error: "That receipt no longer exists." }, { status: 404 });
      if (!payment.student_no) {
        return NextResponse.json({ error: `${payment.payer_name} is not linked to a family - there is nobody to send it to.` }, { status: 400 });
      }
      if (payment.status !== "Posted") {
        return NextResponse.json({ error: `Receipt ${payment.payment_no} is ${payment.status.toLowerCase()} - it cannot be re-sent.` }, { status: 409 });
      }
      await db.query(
        `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
         VALUES (?, NULL, 'App', ?, 'Queued')`,
        [id, `${payment.student_name}: receipt ${payment.payment_no} of ${round2(Number(payment.amount)).toFixed(2)} stands posted.`],
      );
      return NextResponse.json({ message: `Receipt ${payment.payment_no} queued to the parent's app.` });
    }
    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("Custom payment failed:", error);
    return NextResponse.json({ error: "The payment could not be saved." }, { status: 500 });
  }
}

/* ================================================================
 *  PUT  -  admin refund / reversal with a reason
 * ================================================================ */
export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";
  if (!DECIDER_ROLES.includes(user.role)) {
    return NextResponse.json({ error: "Refunds and reversals need the admin permission - this is a cashier terminal." }, { status: 403 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const id = Number(body.id);
    const reason = text(body.reason, 255);
    if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
    if (!reason) return NextResponse.json({ error: "A reason is required." }, { status: 400 });
    if (kind !== "refund" && kind !== "reverse") {
      return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query(
        `SELECT id, payment_no, payer_name, purpose, purpose_account, account_type, amount,
                student_no, invoice_id, invoice_no, method, status
           FROM fee_custom_payments WHERE id = ? FOR UPDATE`,
        [id],
      );
      const payment = (rows as {
        id: number;
        payment_no: string;
        payer_name: string;
        purpose: string;
        purpose_account: string;
        account_type: string;
        amount: string;
        student_no: string | null;
        invoice_id: number | null;
        invoice_no: string | null;
        method: string;
        status: string;
      }[])[0];
      if (!payment) {
        await connection.rollback();
        return NextResponse.json({ error: "That receipt no longer exists." }, { status: 404 });
      }
      if (payment.status !== "Posted") {
        await connection.rollback();
        return NextResponse.json({ error: `Receipt ${payment.payment_no} is already ${payment.status.toLowerCase()}.` }, { status: 409 });
      }

      const label = kind === "refund" ? "Refund" : "Reversal";
      const amount = round2(Number(payment.amount));

      // where the money goes back from: the bill it settled, or the
      // head's own account it went down as income
      const entries: LedgerEntry[] = [];
      if (payment.invoice_id) {
        entries.push({ accountCode: "Fee Receivable", debit: amount, credit: 0, description: `${label} of ${payment.payment_no}` });
      } else {
        entries.push({ accountCode: payment.purpose_account, debit: amount, credit: 0, description: `${label} of ${payment.payment_no} (${payment.purpose})` });
      }
      entries.push({ accountCode: payment.method === "Cash" ? "Cash" : "Bank", debit: 0, credit: amount, description: `${label} of ${payment.payment_no}` });
      const posted = await writeLedger(connection, entries, label, payment.payment_no, {
        invoiceId: payment.invoice_id,
        admissionNo: payment.student_no,
        description: `${label} of ${payment.payment_no}: ${reason}`,
        actor,
      });
      if (!posted) {
        await connection.rollback();
        return NextResponse.json({ error: "The ledger entries would not balance - nothing was posted." }, { status: 400 });
      }

      // the settlement row leaves the posted set on its own
      await connection.query(
        `UPDATE fee_payments SET status = ? WHERE reference = ? AND status = 'Posted'`,
        [kind === "refund" ? "Refunded" : "Reversed", payment.payment_no],
      );
      if (payment.invoice_id) {
        await refreshInvoice(connection, payment.invoice_id);
      }

      await connection.query(
        `UPDATE fee_custom_payments SET status = ?, reverse_reason = ?, reversed_by = ?, reversed_at = NOW() WHERE id = ?`,
        [kind === "refund" ? "Refunded" : "Reversed", reason, actor, id],
      );
      await connection.commit();

      return NextResponse.json({
        message: `Receipt ${payment.payment_no} ${kind === "refund" ? "refunded" : "reversed"}: ${amount.toFixed(2)} leaves the books. ${reason}`,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Custom payment decision failed:", error);
    return NextResponse.json({ error: "The decision could not be saved." }, { status: 500 });
  }
}
