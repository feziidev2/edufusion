import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2, isBalanced, type LedgerEntry } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";
import { createHash } from "node:crypto";

/**
 * Bulk Fee Payment (PRD: accounting > bulk fee payment).
 *
 *   "Template columns: student/admission ID, invoice number, paid amount,
 *    date, method, receiving account, bank/external reference. Upload >
 *    match invoices > duplicates/overpayments/unmatched rows flag >
 *    preview totals > confirm valid rows > individual payments/receipts
 *    create. File batch aur row reference idempotent hon; error rows
 *    export. Posted rows rollback ke bajaye approved reversal."
 *
 * How that lives here:
 *
 *   - UPLOAD/PARSE: the file's rows are matched against real invoices.
 *     Every row lands in fee_bulk_payment_rows as Valid (postable),
 *     Warning (postable but flagged - overpayment, missing bank reference)
 *     or Error (unmatched invoice, student mismatch, bad amount/date/
 *     method, duplicate reference) with the reasons as JSON issues.
 *   - IDEMPOTENT FILE: batch_reference = hash of the file content, so the
 *     same file always resolves to the SAME batch - a re-upload returns
 *     the existing batch and can never post twice. A bank/external
 *     reference used twice (inside the file or already posted through a
 *     confirmed batch) is flagged, and only its FIRST row ever posts.
 *   - CONFIRM (admin): each Valid/Warning row becomes ONE receipt
 *     (fee_direct_payments) + ONE posted fee_payments row on the matched
 *     invoice, invoices refreshed, balanced fee_ledger_entries. Nothing
 *     posts twice: confirming is one-way and re-confirm 409s.
 *   - APPROVED REVERSAL (admin): a posted row is never deleted or rolled
 *     back - the batch's reversal action marks each receipt and posting
 *     Reversed with the reason, refreshes the invoices and writes the
 *     balancing ledger entries.
 *   - ERROR EXPORT: the screen exports every flagged row with its issues
 *     as CSV, so the operator fixes the file and re-uploads it fresh.
 */

const ROW_LIMIT = 500;

const METHODS: Record<string, string> = {
  Cash: "Cash",
  "Bank Transfer": "Bank Transfer",
  Card: "Card",
  Cheque: "Cheque",
  "Online Gateway": "Online",
  Online: "Online",
};

const METHOD_ALIASES: Record<string, string> = {
  cash: "Cash",
  bank: "Bank Transfer",
  "bank transfer": "Bank Transfer",
  banktransfer: "Bank Transfer",
  transfer: "Bank Transfer",
  card: "Card",
  cheque: "Cheque",
  check: "Cheque",
  online: "Online",
  "online gateway": "Online",
  gateway: "Online",
};

const OPEN_INVOICE_STATUSES = ["Issued", "Partially Paid", "Overdue"];

const COLUMN_MATCHERS: { key: keyof RawRow; aliases: string[]; required: boolean }[] = [
  { key: "admission", aliases: ["student id", "admission id", "admission no", "admission number", "student/admission id", "student id / admission id"], required: false },
  { key: "invoiceNo", aliases: ["invoice number", "invoice no", "invoice", "invoice #"], required: true },
  { key: "amount", aliases: ["paid amount", "amount", "amount paid"], required: true },
  { key: "date", aliases: ["date", "payment date", "received date"], required: true },
  { key: "method", aliases: ["method", "payment method"], required: true },
  { key: "receivingAccount", aliases: ["receiving account", "account", "bank account"], required: false },
  { key: "bankReference", aliases: ["bank/external reference", "bank reference", "external reference", "reference"], required: false },
];

type RawRow = {
  admission: string;
  invoiceNo: string;
  amount: string;
  date: string;
  method: string;
  receivingAccount: string;
  bankReference: string;
};

const TEMPLATE_HEADER = "Student/Admission ID,Invoice Number,Paid Amount,Date,Method,Receiving Account,Bank/External Reference";

type ParsedRow = RawRow & { rowNo: number };

/* ----------------------------- CSV parsing ------------------------------ */

/** A small RFC-4180-shaped CSV splitter: quotes, doubled quotes, commas. */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  const source = csvText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim().length));
}

function headerIndexFor(headerCells: string[], aliases: string[]): number {
  const normalized = headerCells.map((cell) => cell.trim().toLowerCase().replace(/^"|"$/g, ""));
  for (const alias of aliases) {
    const index = normalized.indexOf(alias);
    if (index >= 0) return index;
  }
  return -1;
}

/* --------------------------- row computation ---------------------------- */

type MatchResult = {
  rowStatus: "Valid" | "Warning" | "Error";
  issues: string[];
  method: string | null;
  matchedInvoiceId: number | null;
  matchedAdmissionNo: string | null;
  studentName: string | null;
  className: string | null;
  invoiceTotal: number | null;
  invoicePaid: number | null;
};

async function matchRow(
  campus: string,
  raw: ParsedRow,
  seenRefs: Map<string, number>,
  alreadyPending = 0,
): Promise<MatchResult> {
  const issues: string[] = [];
  const amount = round2(Number(raw.amount));
  const bankRef = raw.bankReference.trim();
  let status: MatchResult["rowStatus"] = "Valid";

  if (!raw.invoiceNo.trim()) {
    return {
      rowStatus: "Error",
      issues: ["Invoice number is empty - the template needs it on every row."],
      method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
      invoiceTotal: null, invoicePaid: null,
    };
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      rowStatus: "Error",
      issues: [`Paid amount must be a positive number (read: "${raw.amount.trim()}").`],
      method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
      invoiceTotal: null, invoicePaid: null,
    };
  }
  const paymentDate = /^\d{4}-\d{2}-\d{2}$/.test(raw.date.trim()) ? raw.date.trim() : "";
  if (!paymentDate) {
    return {
      rowStatus: "Error",
      issues: [`Payment date must be YYYY-MM-DD (read: "${raw.date.trim()}").`],
      method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
      invoiceTotal: null, invoicePaid: null,
    };
  }
  const methodKey = raw.method.trim().toLowerCase();
  const method = METHODS[methodKey] ?? METHOD_ALIASES[methodKey];
  if (!method) {
    return {
      rowStatus: "Error",
      issues: [`Unknown method "${raw.method.trim()}" - use one of: Cash, Bank Transfer, Card, Cheque, Online Gateway.`],
      method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
      invoiceTotal: null, invoicePaid: null,
    };
  }

  /* duplicate bank/external reference - inside this file */
  if (bankRef) {
    const seenRow = seenRefs.get(bankRef.toLowerCase());
    if (seenRow) {
      issues.push(`Duplicate bank/external reference: row ${seenRow} already carries it - only the first row posts.`);
      return {
        rowStatus: "Error", issues,
        method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
        invoiceTotal: null, invoicePaid: null,
      };
    }
    seenRefs.set(bankRef.toLowerCase(), raw.rowNo);
  } else if (method !== "Cash") {
    issues.push("No bank/external reference given for a non-cash method - post it, but the audit trail stays thin.");
    status = "Warning";
  }

  /* the invoice must exist, be open, and belong to the student quoted */
  const [invoiceRows] = await db.query(
    `SELECT i.id, i.invoice_no, i.admission_no, i.student_name, i.class_name, i.total, i.paid_amount, i.status,
            COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a
                       WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0) AS credits
       FROM fee_invoices i
      WHERE i.invoice_no = ?`,
    [raw.invoiceNo.trim()],
  );
  const invoice = (invoiceRows as {
    id: number; invoice_no: string; admission_no: string; student_name: string; class_name: string;
    total: string; paid_amount: string; status: string; credits: string;
  }[])[0];
  if (!invoice) {
    return {
      rowStatus: "Error",
      issues: [`Unmatched invoice: no invoice numbered "${raw.invoiceNo.trim()}" exists.`],
      method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
      invoiceTotal: null, invoicePaid: null,
    };
  }
  if (invoice.admission_no && raw.admission.trim() && invoice.admission_no !== raw.admission.trim()) {
    return {
      rowStatus: "Error",
      issues: [`Student mismatch: invoice ${invoice.invoice_no} belongs to ${invoice.admission_no}, the row says ${raw.admission.trim()}.`],
      method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
      invoiceTotal: null, invoicePaid: null,
    };
  }
  if (!OPEN_INVOICE_STATUSES.includes(invoice.status)) {
    return {
      rowStatus: "Error",
      issues: [`Invoice ${invoice.invoice_no} is ${invoice.status} - only Issued, Partially Paid or Overdue invoices can take a bulk payment.`],
      method: null, matchedInvoiceId: null, matchedAdmissionNo: null, studentName: null, className: null,
      invoiceTotal: null, invoicePaid: null,
    };
  }

  const invoiceTotal = round2(Number(invoice.total));
  const invoicePaid = round2(Number(invoice.paid_amount));
  const credits = round2(Number(invoice.credits));
  /* earlier postable rows of the SAME FILE already count towards the bill */
  const outstanding = round2(invoiceTotal - invoicePaid - credits - alreadyPending);
  if (outstanding < 0) {
    issues.push(
      alreadyPending
        ? `Invoice ${invoice.invoice_no} would be overpaid by PKR ${Math.abs(outstanding).toFixed(2)} once the earlier rows of this file post${invoicePaid - credits > 0.001 ? " (and it already carries PKR " + round2(invoicePaid).toFixed(2) + ")" : ""} - the extra posts as advance.`
        : `Invoice ${invoice.invoice_no} is already overpaid by PKR ${Math.abs(outstanding).toFixed(2)} - this payment adds more.`,
    );
    status = "Warning";
  } else if (amount > outstanding + 0.001) {
    issues.push(`Overpayment: PKR ${(amount - outstanding).toFixed(2)} more than the outstanding PKR ${outstanding.toFixed(2)}${alreadyPending ? ` (already ${alreadyPending.toFixed(2)} pending from this file)` : ""} - the extra posts as advance.`);
    status = "Warning";
  }

  /* duplicate bank/external reference - already posted through a confirmed batch */
  if (bankRef) {
    const [dupRows] = await db.query(
      `SELECT r.batch_id FROM fee_bulk_payment_rows r
         JOIN fee_bulk_payment_batches b ON b.id = r.batch_id
        WHERE r.bank_reference = ? AND b.status IN ('Completed', 'Completed With Errors') LIMIT 1`,
      [bankRef],
    );
    const dup = (dupRows as { batch_id: number }[])[0];
    if (dup) {
      return {
        rowStatus: "Error",
        issues: [...issues, `Already posted: bank/external reference "${bankRef}" settled in batch #${dup.batch_id} - posting again would double-count the money.`],
        method,
        matchedInvoiceId: invoice.id, matchedAdmissionNo: invoice.admission_no, studentName: invoice.student_name,
        className: invoice.class_name, invoiceTotal, invoicePaid,
      };
    }
  }

  return {
    rowStatus: status,
    issues,
    method,
    matchedInvoiceId: invoice.id,
    matchedAdmissionNo: invoice.admission_no || raw.admission.trim() || null,
    studentName: invoice.student_name,
    className: invoice.class_name,
    invoiceTotal,
    invoicePaid,
  };
}

/* ================================ GET ===================================== */

const BATCH_SELECT = `
  SELECT b.id, b.batch_reference AS batchReference, b.campus, COALESCE(b.file_name, '') AS fileName, b.status,
         b.total_rows AS totalRows, b.valid_rows AS validRows, b.warning_rows AS warningRows,
         b.error_rows AS errorRows, b.posted_rows AS postedRows, b.reversed_rows AS reversedRows,
         b.total_amount AS totalAmount, b.posted_amount AS postedAmount, b.reversed_amount AS reversedAmount,
         COALESCE(b.notes, '') AS notes, COALESCE(b.created_by, '') AS createdBy,
         COALESCE(DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i'), '') AS createdAt,
         COALESCE(DATE_FORMAT(b.confirmed_at, '%Y-%m-%d %H:%i'), '') AS confirmedAt,
         COALESCE(b.confirmed_by, '') AS confirmedBy,
         COALESCE(b.reverse_reason, '') AS reverseReason
    FROM fee_bulk_payment_batches b`;

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [campusList, batchRows, counterRows] = await Promise.all([
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db.query(`${BATCH_SELECT} ORDER BY b.id DESC LIMIT 30`).then(([r]) => r as Record<string, unknown>[]),
    db.query(
      `SELECT
         (SELECT COUNT(*) FROM fee_bulk_payment_batches) AS batches,
         (SELECT COUNT(*) FROM fee_bulk_payment_batches WHERE status = 'Pending Confirmation') AS pending,
         (SELECT COUNT(*) FROM fee_bulk_payment_rows WHERE payment_no IS NOT NULL AND reversed_at IS NULL) AS receipts,
         (SELECT COALESCE(SUM(amount), 0) FROM fee_bulk_payment_rows WHERE payment_no IS NOT NULL AND reversed_at IS NULL) AS postedAmount,
         (SELECT COALESCE(SUM(amount), 0) FROM fee_bulk_payment_rows WHERE payment_no IS NOT NULL AND reversed_at IS NOT NULL) AS reversedAmount`,
    ).then(([r]) => (r as unknown as { batches: number; pending: number; receipts: number; postedAmount: number; reversedAmount: number }[])[0]),
  ]);

  const batches = [];
  for (const batch of batchRows) {
    const [rows] = await db.query(
      `SELECT id, row_no AS rowNo, external_reference AS externalReference,
              admission_no_in AS admissionIn, invoice_no_in AS invoiceIn, amount,
              DATE_FORMAT(payment_date, '%Y-%m-%d') AS paymentDate, method_in AS methodIn,
              COALESCE(receiving_account, '') AS receivingAccount, COALESCE(bank_reference, '') AS bankReference,
              matched_admission_no AS matchedAdmissionNo, student_name AS studentName, class_name AS className,
              invoice_total AS invoiceTotal, invoice_paid AS invoicePaid,
              row_status AS rowStatus, issues, payment_no AS paymentNo, payment_id AS paymentId,
              COALESCE(DATE_FORMAT(processed_at, '%Y-%m-%d %H:%i'), '') AS processedAt,
              COALESCE(DATE_FORMAT(reversed_at, '%Y-%m-%d %H:%i'), '') AS reversedAt
         FROM fee_bulk_payment_rows WHERE batch_id = ? ORDER BY row_no`,
      [batch.id],
    );
    batches.push({ ...batch, rows });
  }

  return NextResponse.json({
    options: {
      campuses: campusList,
      methods: Object.keys(METHODS),
      templateHeader: TEMPLATE_HEADER,
    },
    batches,
    counters: {
      batches: Number(counterRows.batches),
      pending: Number(counterRows.pending),
      receipts: Number(counterRows.receipts),
      postedAmount: round2(Number(counterRows.postedAmount)),
      reversedAmount: round2(Number(counterRows.reversedAmount)),
    },
    userRole: user.role,
  });
}

/* ================================ POST ==================================== */

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 12);

    /* ---------------- parse: upload + match + flag ---------------- */
    if (kind === "parse") {
      const campus = text(body.campus, 100);
      if (!campus) return NextResponse.json({ error: "Choose the campus this file belongs to." }, { status: 400 });
      const csvText = String(body.csvText ?? "");
      const fileName = text(body.fileName, 255);
      if (!csvText.trim()) return NextResponse.json({ error: "Upload an Excel or CSV file with the template columns, or paste CSV text." }, { status: 400 });

      const grid = parseCsvRows(csvText);
      if (grid.length < 2) {
        return NextResponse.json(
          { error: `The file needs a header row plus at least one payment row. Header must read: ${TEMPLATE_HEADER}` },
          { status: 400 },
        );
      }
      const mapping = COLUMN_MATCHERS.map(({ key, aliases, required }) => ({ key, index: headerIndexFor(grid[0], aliases), required }));
      const missing = mapping.filter((m) => m.required && m.index < 0).map((m) => String(m.key));
      if (missing.length) {
        return NextResponse.json(
          { error: `Template columns missing (${missing.join(", ")}). Header must read: ${TEMPLATE_HEADER}` },
          { status: 400 },
        );
      }
      const cell = (raw: string[], key: keyof RawRow) => {
        const map = mapping.find((m) => m.key === key)!;
        return map.index >= 0 ? String(raw[map.index] ?? "").trim() : "";
      };

      const dataRows = grid.slice(1).filter((r) => r.some((c) => c.trim().length));
      if (!dataRows.length) return NextResponse.json({ error: "The file carries no payment rows under the header." }, { status: 400 });
      if (dataRows.length > ROW_LIMIT) {
        return NextResponse.json({ error: `Too many rows (${dataRows.length}) - the file limit is ${ROW_LIMIT} rows per batch.` }, { status: 400 });
      }

      /* IDEMPOTENT FILE: the same content always resolves to the same batch */
      const normalized = `${campus}\n${grid[0].join(",")}\n${dataRows.map((r) => r.map((c) => c.trim()).join(",")).join("\n")}`;
      const batchReference = `BPB-${createHash("sha256").update(normalized).digest("hex").slice(0, 10).toUpperCase()}`;
      const [existing] = await db.query(`${BATCH_SELECT} WHERE b.batch_reference = ?`, [batchReference]);
      const existingBatch = (existing as Record<string, unknown>[])[0];
      if (existingBatch) {
        const [rows] = await db.query(
          `SELECT row_no AS rowNo, row_status AS rowStatus, issues FROM fee_bulk_payment_rows WHERE batch_id = ? ORDER BY row_no`,
          [Number(existingBatch.id)],
        );
        return NextResponse.json({
          message: `This file was already uploaded - the same batch came back, nothing was parsed twice.`,
          batchId: Number(existingBatch.id),
          batchReference,
          alreadyExists: true,
          rows,
        });
      }

      const seenRefs = new Map<string, number>();
      const pendingByInvoice = new Map<string, number>();
      const computed: (MatchResult & { rowNo: number; raw: ParsedRow })[] = [];
      for (let i = 0; i < dataRows.length; i++) {
        const raw: ParsedRow = {
          admission: cell(dataRows[i], "admission"),
          invoiceNo: cell(dataRows[i], "invoiceNo"),
          amount: cell(dataRows[i], "amount"),
          date: cell(dataRows[i], "date"),
          method: cell(dataRows[i], "method"),
          receivingAccount: cell(dataRows[i], "receivingAccount"),
          bankReference: cell(dataRows[i], "bankReference"),
          rowNo: i + 1,
        };
        const invoiceKey = raw.invoiceNo.trim().toUpperCase();
        const result = await matchRow(campus, raw, seenRefs, pendingByInvoice.get(invoiceKey) ?? 0);
        computed.push({ ...result, rowNo: raw.rowNo, raw });
        /* postable rows of this file accumulate on the invoice they settle */
        if (result.rowStatus !== "Error" && result.matchedInvoiceId) {
          pendingByInvoice.set(invoiceKey, round2((pendingByInvoice.get(invoiceKey) ?? 0) + round2(Number(raw.amount))));
        }
      }

      const counts = {
        valid: computed.filter((r) => r.rowStatus === "Valid").length,
        warning: computed.filter((r) => r.rowStatus === "Warning").length,
        error: computed.filter((r) => r.rowStatus === "Error").length,
      };
      const postableAmount = round2(computed.filter((r) => r.rowStatus !== "Error").reduce((sum, r) => sum + round2(Number(r.raw.amount)), 0));

      const [res] = await db.query(
        `INSERT INTO fee_bulk_payment_batches
           (batch_reference, campus, file_name, status, total_rows, valid_rows, warning_rows, error_rows,
            total_amount, notes, created_by)
         VALUES (?, ?, ?, 'Pending Confirmation', ?, ?, ?, ?, ?, ?, ?)`,
        [batchReference, campus, fileName || null, dataRows.length, counts.valid, counts.warning, counts.error, postableAmount, text(body.notes, 255) || null, actor],
      );
      const batchId = Number((res as { insertId: number }).insertId);
      for (const row of computed) {
        await db.query(
          `INSERT INTO fee_bulk_payment_rows
             (batch_id, row_no, external_reference, admission_no_in, invoice_no_in, amount, payment_date,
              method_in, receiving_account, bank_reference, matched_invoice_id, matched_admission_no,
              student_name, class_name, invoice_total, invoice_paid, row_status, issues)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            batchId, row.raw.rowNo, row.raw.bankReference || null, row.raw.admission || null, row.raw.invoiceNo || null,
            round2(Number(row.raw.amount)), /^\d{4}-\d{2}-\d{2}$/.test(row.raw.date) ? row.raw.date : null,
            row.method || row.raw.method || null, row.raw.receivingAccount || null, row.raw.bankReference || null,
            row.matchedInvoiceId, row.matchedAdmissionNo, row.studentName, row.className, row.invoiceTotal, row.invoicePaid,
            row.rowStatus, JSON.stringify(row.issues),
          ],
        );
      }
      return NextResponse.json({
        message: `File parsed: ${dataRows.length} row(s) - ${counts.valid} valid, ${counts.warning} flagged, ${counts.error} error. Confirm to post the ${counts.valid + counts.warning} postable row(s) (PKR ${postableAmount.toFixed(2)}).`,
        batchId,
        batchReference,
        counts,
        postableAmount,
      });
    }

    if (kind === "confirm" || kind === "reverse" || kind === "discard") {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Confirming and reversing bulk batches needs admin permission." }, { status: 403 });
      }
      const batchId = Number(body.batchId) || 0;
      if (!batchId) return NextResponse.json({ error: "Choose a batch to act on." }, { status: 400 });

      const [batchRows] = await db.query(
        `SELECT id, batch_reference AS batchReference, campus, status
           FROM fee_bulk_payment_batches WHERE id = ?`,
        [batchId],
      );
      const batch = (batchRows as { id: number; batchReference: string; campus: string; status: string }[])[0];
      if (!batch) return NextResponse.json({ error: "That bulk payment batch does not exist." }, { status: 404 });

      if (kind === "discard") {
        if (batch.status !== "Pending Confirmation") {
          return NextResponse.json({ error: "Only a batch that never posted can be discarded." }, { status: 409 });
        }
        await db.query("DELETE FROM fee_bulk_payment_rows WHERE batch_id = ?", [batchId]);
        await db.query("DELETE FROM fee_bulk_payment_batches WHERE id = ?", [batchId]);
        return NextResponse.json({ message: `Batch ${batch.batchReference} discarded - nothing was posted.` });
      }

      const [rowRows] = await db.query(
        `SELECT id, row_no AS rowNo, external_reference, invoice_no_in AS invoiceIn,
                matched_invoice_id AS invoiceId, amount,
                DATE_FORMAT(payment_date, '%Y-%m-%d') AS paymentDate, method_in AS methodIn,
                COALESCE(receiving_account, '') AS receivingAccount, COALESCE(bank_reference, '') AS bankReference,
                matched_admission_no AS admissionNo, student_name AS studentName, class_name AS className,
                row_status AS rowStatus, payment_no AS paymentNo, COALESCE(processed_at IS NOT NULL, 0) AS processed,
                COALESCE(reversed_at IS NOT NULL, 0) AS reversed
           FROM fee_bulk_payment_rows WHERE batch_id = ? ORDER BY row_no`,
        [batchId],
      );
      const rows = rowRows as {
        id: number; rowNo: number; external_reference: string | null; invoiceIn: string;
        invoiceId: number | null; amount: string; paymentDate: string; methodIn: string;
        receivingAccount: string; bankReference: string; admissionNo: string | null;
        studentName: string | null; className: string | null; rowStatus: string;
        paymentNo: string | null; processed: number; reversed: number;
      }[];

      if (kind === "confirm") {
        if (batch.status !== "Pending Confirmation") {
          return NextResponse.json(
            { error: batch.status.startsWith("Completed") ? `Batch ${batch.batchReference} already posted - posting again is blocked by design.` : `Batch ${batch.batchReference} is ${batch.status.toLowerCase()}.` },
            { status: 409 },
          );
        }
        if (!rows.some((r) => r.rowStatus !== "Error" && !r.processed)) {
          return NextResponse.json({ error: "No valid rows in this batch - fix the flagged rows and upload a fresh file." }, { status: 409 });
        }

        const connection = await db.getConnection();
        let posted = 0;
        let postedAmount = 0;
        try {
          await connection.beginTransaction();
          for (const row of rows) {
            if (row.rowStatus === "Error" || row.processed || !row.invoiceId) continue;
            const amount = round2(Number(row.amount));
            const receivedAt = `${row.paymentDate} 12:00:00`;
            const [headerRes] = await connection.query(
              `INSERT INTO fee_direct_payments
                 (payment_no, admission_no, student_name, class_name, campus, amount, applied_amount,
                  method, receiving_account, reference, status, received_at, received_by, note)
               VALUES ('', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Posted', ?, ?, ?)`,
              [
                row.admissionNo || "", row.studentName || "", row.className || null, batch.campus,
                amount, amount, row.methodIn, row.receivingAccount || null, row.bankReference || null,
                receivedAt, actor, `Bulk batch ${batch.batchReference} row ${row.rowNo}`,
              ],
            );
            const paymentId = Number((headerRes as { insertId: number }).insertId);
            const [settingsRows] = await connection.query(
              `SELECT receipt_prefix AS receiptPrefix FROM fee_payment_settings WHERE is_active = 1 ORDER BY campus DESC LIMIT 1`,
            );
            const settingsRow = (settingsRows as { receiptPrefix: string }[])[0];
            const prefix = text(settingsRow?.receiptPrefix, 8) || "RCP";
            const paymentNo = buildReceiptNo(prefix === "RCP" ? "BULK" : `${prefix}-B`, paymentId, row.paymentDate);
            await connection.query(`UPDATE fee_direct_payments SET payment_no = ? WHERE id = ?`, [paymentNo, paymentId]);

            await connection.query(
              `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by, received_at, status, posted_at, posted_by, notes)
               VALUES (?, ?, ?, ?, ?, ?, 'Posted', NOW(), ?, ?)`,
              [
                row.invoiceId, amount, row.methodIn, paymentNo, actor, receivedAt, actor,
                `Bulk batch ${batch.batchReference} row ${row.rowNo}${row.bankReference ? `; bank ref ${row.bankReference}` : ""}`,
              ],
            );
            await connection.query(
              `UPDATE fee_bulk_payment_rows SET payment_no = ?, payment_id = ?, processed_at = NOW() WHERE id = ?`,
              [paymentNo, paymentId, row.id],
            );
            /* the invoice refreshes exactly like every other collection */
            const [sumRows] = await connection.query(
              `SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = ? AND status = 'Posted'`,
              [row.invoiceId],
            );
            const paid = round2(Number((sumRows as { paid: number }[])[0]?.paid) || 0);
            const [invoiceRows] = await connection.query(`SELECT total FROM fee_invoices WHERE id = ?`, [row.invoiceId]);
            const total = round2(Number((invoiceRows as { total: number }[])[0]?.total) || 0);
            const invoiceStatus = paid + 0.001 >= total ? "Paid" : "Partially Paid";
            await connection.query(`UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = ?`, [paid, invoiceStatus, row.invoiceId]);

            /* balanced ledger: cash/bank in, receivable out, extra as advance */
            const [creditRows] = await connection.query(
              `SELECT COALESCE(SUM(a.amount), 0) AS credits FROM fee_adjustments a
                 WHERE a.invoice_id = ? AND a.status = 'Applied' AND a.type = 'Credit Adjustment'`,
              [row.invoiceId],
            );
            const credits = round2(Number((creditRows as { credits: number }[])[0]?.credits) || 0);
            const outstandingBefore = round2(total - (paid - amount) - credits);
            const applied = round2(Math.min(amount, Math.max(0, outstandingBefore)));
            const advancePart = round2(amount - applied);
            const entries: LedgerEntry[] = [
              { accountCode: row.methodIn === "Cash" ? "Cash" : "Bank", debit: amount, credit: 0, description: `Bulk collection ${paymentNo} received` },
              ...(applied > 0.005 ? [{ accountCode: "Fee Receivable", debit: 0, credit: applied, description: `Bulk collection ${paymentNo} settled invoice ${row.invoiceIn}` }] : []),
              ...(advancePart > 0.005 ? [{ accountCode: "Advance Liability", debit: 0, credit: advancePart, description: `Bulk collection ${paymentNo} overpayment held as advance` }] : []),
            ];
            const ledgerOk = await writeLedger(connection, entries, "Collection", paymentNo, {
              invoiceId: row.invoiceId,
              admissionNo: row.admissionNo,
              description: `Bulk batch ${batch.batchReference} row ${row.rowNo}`,
              actor,
            });
            if (!ledgerOk) {
              await connection.rollback();
              connection.release();
              return NextResponse.json({ error: `Row ${row.rowNo} would unbalance the ledger - nothing was posted.` }, { status: 400 });
            }
            posted += 1;
            postedAmount = round2(postedAmount + amount);
          }
          await connection.query(
            `UPDATE fee_bulk_payment_batches
                SET status = ?, confirmed_at = NOW(), confirmed_by = ?, posted_rows = ?, posted_amount = ?
              WHERE id = ?`,
            [rows.some((r) => r.rowStatus === "Error") ? "Completed With Errors" : "Completed", actor, posted, postedAmount, batchId],
          );
          await connection.commit();
        } catch (error) {
          await connection.rollback();
          throw error;
        } finally {
          connection.release();
        }
        return NextResponse.json({
          message: `Batch ${batch.batchReference} confirmed: ${posted} receipt(s) posted (PKR ${round2(postedAmount).toFixed(2)}), invoices updated. ${rows.filter((r) => r.rowStatus === "Error").length} error row(s) stayed out - export them, fix and upload fresh.`,
        });
      }

      /* kind === reverse: the APPROVED REVERSAL, never a delete */
      const reason = text(body.reason, 255);
      if (!reason) return NextResponse.json({ error: "Write the reason - every approved reversal must carry one." }, { status: 400 });
      if (!rows.some((r) => r.paymentNo && !r.reversed)) {
        return NextResponse.json({ error: "No posted receipt left on this batch to reverse." }, { status: 409 });
      }
      if (batch.status === "Reversed") return NextResponse.json({ error: `Batch ${batch.batchReference} is already fully reversed.` }, { status: 409 });

      const connection = await db.getConnection();
      let reversed = 0;
      let reversedAmount = 0;
      try {
        await connection.beginTransaction();
        for (const row of rows) {
          if (!row.paymentNo || row.reversed) continue;
          await connection.query(
            `UPDATE fee_direct_payments SET status = 'Reversed', reverse_reason = ?, reversed_by = ?, reversed_at = NOW() WHERE id = (SELECT payment_id FROM fee_bulk_payment_rows WHERE id = ?) AND status = 'Posted'`,
            [`Bulk batch ${batch.batchReference} approved reversal: ${reason}`, actor, row.id],
          );
          await connection.query(
            `UPDATE fee_payments SET status = 'Reversed' WHERE reference = ? AND status = 'Posted'`,
            [row.paymentNo],
          );
          await connection.query(
            `UPDATE fee_bulk_payment_rows SET reversed_at = NOW() WHERE id = ?`,
            [row.id],
          );
          /* refresh the invoice */
          const [sumRows] = await connection.query(
            `SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = (SELECT matched_invoice_id FROM fee_bulk_payment_rows WHERE id = ?) AND status = 'Posted'`,
            [row.id],
          );
          const paid = round2(Number((sumRows as { paid: number }[])[0]?.paid) || 0);
          const [invoiceRows] = await connection.query(
            `SELECT i.total, i.status FROM fee_invoices i WHERE i.id = (SELECT matched_invoice_id FROM fee_bulk_payment_rows WHERE id = ?)`,
            [row.id],
          );
          const invoice = (invoiceRows as { total: string; status: string }[])[0];
          if (invoice) {
            const total = round2(Number(invoice.total));
            const invoiceStatus = invoice.status === "Voided" || invoice.status === "Draft" ? invoice.status : paid <= 0.001 ? "Issued" : paid + 0.001 >= total ? "Paid" : "Partially Paid";
            await connection.query(
              `UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = (SELECT matched_invoice_id FROM fee_bulk_payment_rows WHERE id = ?)`,
              [paid, invoiceStatus, row.id],
            );
          }
          const amount = round2(Number(row.amount));
          const entries: LedgerEntry[] = [
            { accountCode: row.methodIn === "Cash" ? "Cash" : "Bank", debit: 0, credit: amount, description: `Reversal of ${row.paymentNo}` },
            { accountCode: "Fee Receivable", debit: amount, credit: 0, description: `Reversal of ${row.paymentNo}` },
          ];
          const ledgerOk = await writeLedger(connection, entries, "Reversal", row.paymentNo, {
            invoiceId: row.invoiceId,
            admissionNo: row.admissionNo,
            description: `Bulk batch ${batch.batchReference} approved reversal: ${reason}`,
            actor,
          });
          if (!ledgerOk) {
            await connection.rollback();
            connection.release();
            return NextResponse.json({ error: `Reversal of ${row.paymentNo} would unbalance the ledger - nothing changed.` }, { status: 400 });
          }
          reversed += 1;
          reversedAmount = round2(reversedAmount + amount);
        }
        const [leftRows] = await connection.query(
          `SELECT COUNT(*) n FROM fee_bulk_payment_rows WHERE batch_id = ? AND payment_no IS NOT NULL AND reversed_at IS NULL`,
          [batchId],
        );
        const left = Number((leftRows as { n: number }[])[0].n);
        await connection.query(
          `UPDATE fee_bulk_payment_batches
              SET reversed_rows = COALESCE(reversed_rows, 0) + ?, reversed_amount = COALESCE(reversed_amount, 0) + ?,
                  status = ?, reversed_at = NOW(), reversed_by = ?, reverse_reason = ?
            WHERE id = ?`,
          [reversed, reversedAmount, left ? "Completed" : "Reversed", actor, reason, batchId],
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
      return NextResponse.json({
        message: `Approved reversal on ${batch.batchReference}: ${reversed} receipt(s) reversed (PKR ${round2(reversedAmount).toFixed(2)} leaves the books); invoices re-stated from the live postings.`,
      });
    }

    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("Bulk fee payment action failed:", error);
    return NextResponse.json(
      { error: `The action could not be completed${error instanceof Error ? `: ${error.message}` : "."}` },
      { status: 500 },
    );
  }
}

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
