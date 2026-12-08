import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { posRefunds } from "@/lib/pos-refund";
import { schoolReportDates } from "@/lib/report-format";

/**
 * Stock & Inventory > Manage Sales Record (PRD).
 *
 *   "Date/store/cashier/payment filters > sale items, totals, buyer
 *    aur receipt > view/print > authorized return/void with reason.
 *    Paid sale delete nahi; original aur reversal linked. Return
 *    quantity original net sold quantity se zyada na ho."
 *
 * Contract:
 *  - There is NO delete for a sale, anywhere, ever.
 *  - Return (admin only, reason required): per item the quantity may
 *    not exceed the NET sold quantity (sold minus already-returned);
 *    stock is restored to the sale's store, movements are posted, the
 *    sale becomes Returned / Partial Return.
 *  - Void (admin only, reason required): restores ALL un-returned
 *    stock, voids the linked unpaid credit invoice (if any - if it has
 *    payments the void is refused 409), marks the original sale as
 *    Void and writes ONE linked pos_voids reversal document
 *    (void_no <-> original_sale_id). Reversals reference the original.
 *  - Cash sales are refunded by method chosen on the void/return form;
 *    records are linked, never removed.
 */

type DbConn = { query: (sql: string, params?: unknown[]) => Promise<unknown[]> };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Sales record access is restricted." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);
    const scope = user.role === "admin" ? "" : "EXISTS (SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? AND c.name = s.campus)";
    const scopeParams = scope ? [user.id] : [];

    const saleId = Number(url.searchParams.get("saleId")) || 0;

    /* ------------- detail mode ------------- */
    if (saleId) {
      const sales = (await q(
        `SELECT s.*, UNIX_TIMESTAMP(s.created_at) AS created_seconds, f.total AS invoice_total,
                f.paid_amount AS invoice_paid, f.status AS invoice_status
           FROM pos_sales s LEFT JOIN fee_invoices f ON f.id = s.ledger_invoice_id
          WHERE s.id = ? ${scope ? "AND " + scope : ""}`,
        [saleId, ...scopeParams],
      )) as Record<string, unknown>[];
      const s = sales[0];
      if (!s) return NextResponse.json({ error: "That sale no longer exists." }, { status: 404 });

      const items = (await q(
        "SELECT * FROM pos_sale_items WHERE sale_id = ? ORDER BY id",
        [saleId],
      )) as Record<string, unknown>[];
      const returned = (await q(
        `SELECT ri.sale_item_id, COALESCE(SUM(ri.qty), 0) AS returned_qty
           FROM pos_return_items ri
           JOIN pos_returns r ON r.id = ri.return_id
          WHERE r.sale_id = ?
          GROUP BY ri.sale_item_id`,
        [saleId],
      )) as { sale_item_id: number; returned_qty: number }[];
      const returnedMap = new Map<number, number>();
      for (const row of returned) returnedMap.set(Number(row.sale_item_id), Number(row.returned_qty));

      const returns = (await q(
        `SELECT id, return_no, reason, refund_amount, refund_method, refund_reference, created_by, UNIX_TIMESTAMP(created_at) AS created_seconds
           FROM pos_returns WHERE sale_id = ? ORDER BY id`,
        [saleId],
      )) as Record<string, unknown>[];
      const voids = (await q(
        "SELECT void_no, reason, refund_method, refund_reference, reversed_total, stock_restored_qty, voided_by, UNIX_TIMESTAMP(voided_at) AS voided_seconds FROM pos_voids WHERE original_sale_id = ?",
        [saleId],
      )) as Record<string, unknown>[];

      return NextResponse.json({
        sale: mapSale({ ...s, refunded_total: returns.reduce((sum, r) => sum + Number(r.refund_amount), 0) }),
        invoice: s.ledger_invoice_id ? { status: s.invoice_status ?? null, paid: Number(s.invoice_paid) || 0 } : null,
        items: items.map((it) => {
          const soldQty = Number(it.qty);
          const retQty = returnedMap.get(Number(it.id)) ?? 0;
          return {
            id: Number(it.id),
            productId: Number(it.product_id),
            productName: String(it.product_name),
            barcode: String(it.barcode),
            qty: soldQty,
            unitPrice: Number(it.unit_price) || 0,
            discount: Number(it.discount) || 0,
            lineTotal: Number(it.line_total) || 0,
            returnedQty: retQty,
            netQty: Math.max(0, soldQty - retQty),
          };
        }),
        returns: returns.map((r) => ({
          id: Number(r.id),
          returnNo: String(r.return_no),
          reason: String(r.reason || ""),
          refundAmount: Number(r.refund_amount) || 0,
          refundMethod: String(r.refund_method),
          refundReference: String(r.refund_reference || ""),
          createdBy: String(r.created_by || ""),
          createdAt: saleTime(r.created_seconds),
        })),
        voidInfo: voids[0]
          ? {
              voidNo: String(voids[0].void_no),
              reason: String(voids[0].reason),
              refundMethod: String(voids[0].refund_method),
              refundReference: String(voids[0].refund_reference || ""),
              reversedTotal: Number(voids[0].reversed_total) || 0,
              stockRestoredQty: Number(voids[0].stock_restored_qty) || 0,
              voidedBy: String(voids[0].voided_by),
              voidedAt: saleTime(voids[0].voided_seconds),
            }
          : null,
        userRole: user.role,
      });
    }

    /* ------------- list mode ------------- */
    const from = text(url.searchParams.get("from"), 40);
    const to = text(url.searchParams.get("to"), 40);
    const store = text(url.searchParams.get("store") || "", 100);
    const cashier = text(url.searchParams.get("cashier") || "", 120);
    const payment = text(url.searchParams.get("payment") || "", 20);
    const status = text(url.searchParams.get("status") || "", 20);
    const qtext = text(url.searchParams.get("q") || "", 80);

    if ([from, to].some((date) => date && !schoolReportDates(date, date)) || (from && to && from > to)) {
      return bad400("Enter valid dates. From date must be on or before To date.");
    }
    const where: string[] = scope ? [scope] : [];
    const params: unknown[] = [...scopeParams];
    if (from) {
      where.push("UNIX_TIMESTAMP(s.created_at) >= ?");
      params.push(schoolMidnight(from));
    }
    if (to) {
      where.push("UNIX_TIMESTAMP(s.created_at) < ?");
      params.push(schoolMidnight(to) + 86_400);
    }
    if (store) {
      where.push("s.campus = ?");
      params.push(store);
    }
    if (cashier) {
      where.push("s.cashier = ?");
      params.push(cashier);
    }
    if (payment) {
      if (!["Cash", "Card", "Bank Transfer", "Mobile Wallet", "Credit"].includes(payment)) {
        return bad400("Unknown payment method.");
      }
      where.push("s.payment_method = ?");
      params.push(payment);
    }
    if (status) {
      if (!["Completed", "Credit", "Partial Return", "Returned", "Void"].includes(status)) {
        return bad400("Unknown status.");
      }
      where.push("s.status = ?");
      params.push(status);
    }
    if (qtext) {
      where.push("(s.sale_no LIKE ? OR s.buyer_name LIKE ? OR s.buyer_id LIKE ?)");
      const like = `%${qtext}%`;
      params.push(like, like, like);
    }

    const sql = `
      SELECT s.id, s.sale_no, s.campus, s.cashier, s.buyer_type, s.buyer_id, s.buyer_name,
             s.subtotal, s.discount, s.total, s.payment_method, s.payment_reference, s.status,
             UNIX_TIMESTAMP(s.created_at) AS created_seconds, s.ledger_invoice_id,
             (SELECT COUNT(*) FROM pos_sale_items i WHERE i.sale_id = s.id) AS item_count,
             (SELECT COALESCE(SUM(r.refund_amount), 0) FROM pos_returns r WHERE r.sale_id = s.id) AS refunded_total,
             f.total AS invoice_total, f.paid_amount AS invoice_paid, f.status AS invoice_status
        FROM pos_sales s
        LEFT JOIN fee_invoices f ON f.id = s.ledger_invoice_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 500`;

    const sales = (await q(sql, params)) as Record<string, unknown>[];
    const mapped = sales.map(mapSale);
    const summary = {
      count: mapped.length,
      gross: mapped.reduce((acc, s) => acc + s.netTotal, 0),
      cash: mapped.filter((s) => s.paymentMethod === "Cash").reduce((acc, s) => acc + s.netTotal, 0),
      credit: mapped.reduce((acc, s) => acc + s.creditDue, 0),
      voided: mapped.filter((s) => s.status === "Void").length,
    };

    const stores = (await q(
      `SELECT DISTINCT s.campus
         FROM (SELECT name AS campus FROM campuses WHERE status = 'Active'
               UNION SELECT campus FROM pos_sales WHERE campus <> '') s
        ${scope ? "WHERE " + scope : ""} ORDER BY s.campus`, scopeParams,
    )) as { campus: string }[];
    const cashiers = (await q(
      `SELECT DISTINCT s.cashier FROM pos_sales s WHERE s.cashier <> '' ${scope ? "AND " + scope : ""} ORDER BY s.cashier`, scopeParams,
    )) as { cashier: string }[];

    return NextResponse.json({
      sales: mapped,
      summary: {
        count: summary.count,
        gross: round2(summary.gross),
        cash: round2(summary.cash),
        credit: round2(summary.credit),
        voided: summary.voided,
      },
      options: { stores: stores.map((s) => s.campus), cashiers: cashiers.map((c) => c.cashier) },
      userRole: user.role,
    });
  } catch (err) {
    console.error("manage sales GET failed", err);
    return NextResponse.json({ error: "The sales record could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  /* authorized actions only: recording a reversal is never a cashier task */
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only an administrator may record a return or a void." }, { status: 403 });
  }
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind !== "return" && kind !== "void") {
      return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
    }

    const saleId = Number(body.saleId) || 0;
    const reason = text(body.reason, 255).trim();
    const refundMethod = text(body.refundMethod, 20).trim() || "Cash";
    const refundReference = text(body.refundReference, 80).trim();
    const expectedStatus = text(body.expectedStatus, 20);
    if (!saleId) return bad400("No sale selected.");
    if (!reason) return bad400("A reason is required for a reversal.");
    if (!["Cash", "Card", "Bank Transfer", "Mobile Wallet", "Credit Reversal"].includes(refundMethod)) {
      return bad400("Unknown refund method.");
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      const [saleRows] = await connection.query(
        "SELECT * FROM pos_sales WHERE id = ? FOR UPDATE",
        [saleId],
      );
      const sale = (saleRows as Record<string, unknown>[])[0];
      if (!sale) {
        await connection.rollback();
        return NextResponse.json({ error: "That sale no longer exists." }, { status: 404 });
      }
      const saleNo = String(sale.sale_no);
      const saleStore = String(sale.campus || "Main Campus");

      if (sale.status === "Void" || sale.status === "Returned") {
        await connection.rollback();
        return NextResponse.json({ error: "This sale has already been fully reversed." }, { status: 409 });
      }
      if (expectedStatus && sale.status !== expectedStatus) {
        await connection.rollback();
        return NextResponse.json({ error: "The sale has changed. Refresh the sales list before trying again." }, { status: 409 });
      }
      const isCredit = sale.payment_method === "Credit";
      if (isCredit !== (refundMethod === "Credit Reversal")) {
        await connection.rollback();
        return bad400(isCredit ? "Use Credit Reversal for this sale." : "Choose a payment refund method.");
      }

      const linkedInvoiceId = Number(sale.ledger_invoice_id) || 0;
      if (linkedInvoiceId) {
        const [invoices] = await connection.query(
          "SELECT status, paid_amount FROM fee_invoices WHERE id = ? FOR UPDATE", [linkedInvoiceId],
        );
        const invoice = (invoices as { status: string; paid_amount: number }[])[0];
        if (!invoice || !["Issued", "Overdue"].includes(invoice.status) || Number(invoice.paid_amount) > 0) {
          await connection.rollback();
          return NextResponse.json({ error: "The linked invoice must be unpaid and open. Review it in Accounting before reversing this sale." }, { status: 409 });
        }
      }

      const [itemRows] = await connection.query(
        "SELECT * FROM pos_sale_items WHERE sale_id = ? FOR UPDATE",
        [saleId],
      );
      const saleItems = (itemRows as Record<string, unknown>[]).map((it) => ({
        id: Number(it.id),
        productId: Number(it.product_id),
        productName: String(it.product_name),
        barcode: String(it.barcode),
        qty: Number(it.qty),
        unitPrice: Number(it.unit_price) || 0,
        discount: Number(it.discount) || 0,
        lineTotal: Number(it.line_total) || 0,
      }));
      const itemById = new Map(saleItems.map((it) => [it.id, it]));

      const [returnedRows] = await connection.query(
        `SELECT ri.sale_item_id, COALESCE(SUM(ri.qty), 0) AS returned_qty
           FROM pos_return_items ri
           JOIN pos_returns r ON r.id = ri.return_id
          WHERE r.sale_id = ?
          GROUP BY ri.sale_item_id`,
        [saleId],
      );
      const returnedMap = new Map<number, number>();
      for (const row of returnedRows as { sale_item_id: number; returned_qty: number }[]) {
        returnedMap.set(Number(row.sale_item_id), Number(row.returned_qty));
      }

      /* ============ RETURN (partial) ============ */
      if (kind === "return") {
        const rawItems = Array.isArray(body.items) ? body.items as { saleItemId: number; qty: number }[] : [];
        const requested = rawItems
          .map((it) => ({ saleItemId: Number(it?.saleItemId), qty: Number(it?.qty) }));
        if (!requested.length || new Set(requested.map((row) => row.saleItemId)).size !== requested.length ||
            requested.some((row) => !Number.isSafeInteger(row.qty) || row.qty < 1)) {
          await connection.rollback();
          return bad400("Choose unique items and enter whole quantities greater than zero.");
        }
        for (const req of requested) {
          const item = itemById.get(req.saleItemId);
          if (!item) {
            await connection.rollback();
            return bad400("One of the selected items does not belong to this sale.");
          }
          const available = item.qty - (returnedMap.get(item.id) ?? 0);
          if (req.qty > available) {
            await connection.rollback();
            return NextResponse.json(
              { error: `Cannot return ${req.qty} of ${item.productName}: only the net sold quantity of ${available} is available (sold ${item.qty}, already returned ${item.qty - available}).` },
              { status: 409 },
            );
          }
        }
        const remaining = saleItems.reduce((sum, item) => sum + item.qty - (returnedMap.get(item.id) ?? 0), 0);
        const quantity = requested.reduce((sum, item) => sum + item.qty, 0);
        if (linkedInvoiceId && remaining !== quantity) {
          await connection.rollback();
          return NextResponse.json({ error: "Return all remaining items together to reverse the linked student invoice." }, { status: 409 });
        }

        const returnNo = await nextDocumentNo(connection, "pos_returns", "return_no", "RET");
        const refunds = posRefunds(saleItems, Number(sale.total), new Map(requested.map(({ saleItemId, qty }) =>
          [saleItemId, { returned: returnedMap.get(saleItemId) ?? 0, requested: qty }],
        )));
        const lines = requested.map((req) => ({ ...req, amount: refunds.get(req.saleItemId) ?? 0 }));
        const refundTotal = round2(lines.reduce((sum, line) => sum + line.amount, 0));

        const [retResult] = await connection.query(
          `INSERT INTO pos_returns (return_no, sale_id, reason, refund_amount, refund_method, refund_reference, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [returnNo, saleId, reason, refundTotal, refundMethod, refundReference, actor],
        );
        const returnId = Number((retResult as { insertId: number }).insertId);

        for (const line of lines) {
          await connection.query(
            "INSERT INTO pos_return_items (return_id, sale_item_id, product_id, qty, amount) VALUES (?, ?, ?, ?, ?)",
            [returnId, line.saleItemId, itemById.get(line.saleItemId)!.productId, line.qty, line.amount],
          );
          await restoreStock(connection, {
            productId: itemById.get(line.saleItemId)!.productId,
            productName: itemById.get(line.saleItemId)!.productName,
            barcode: itemById.get(line.saleItemId)!.barcode,
            qty: line.qty,
            store: saleStore,
            reason: `POS return ${returnNo}`,
            reference: returnNo,
            actor,
          });
        }

        await connection.query("UPDATE pos_sales SET status = ? WHERE id = ?", [remaining === quantity ? "Returned" : "Partial Return", saleId]);
        if (linkedInvoiceId) await voidInvoice(connection, linkedInvoiceId, actor, reason);
        await connection.commit();
        return NextResponse.json({
          message: `Return ${returnNo} recorded. PKR ${refundTotal.toFixed(2)} reversed and stock restored to ${saleStore}.`,
          returnNo,
        });
      }

      /* ============ VOID (full reversal) ============ */
      const [refundRows] = await connection.query(
        "SELECT COALESCE(SUM(refund_amount), 0) AS refunded_total FROM pos_returns WHERE sale_id = ?", [saleId],
      );
      const reversedTotal = round2(Math.max(0, Number(sale.total) - Number((refundRows as { refunded_total: number }[])[0].refunded_total)));
      const voidNo = await nextDocumentNo(connection, "pos_voids", "void_no", "VD");
      let restored = 0;
      let remainingSubtotal = 0;
      for (const item of saleItems) {
        const available = item.qty - (returnedMap.get(item.id) ?? 0);
        if (available <= 0) continue;
        await restoreStock(connection, {
          productId: item.productId,
          productName: item.productName,
          barcode: item.barcode,
          qty: available,
          store: saleStore,
          reason: `Void of ${saleNo} (${reason.slice(0, 80)})`,
          reference: voidNo,
          actor,
        });
        restored += available;
        remainingSubtotal = round2(remainingSubtotal + item.unitPrice * available);
      }
      const reversedSubtotal = Math.max(remainingSubtotal, reversedTotal);

      await connection.query(
        `INSERT INTO pos_voids
           (void_no, original_sale_id, sale_no, campus, reason, refund_method, refund_reference,
            reversed_subtotal, reversed_discount, reversed_total, stock_restored_qty, voided_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          voidNo,
          saleId,
          saleNo,
          saleStore,
          reason,
          refundMethod,
          refundReference,
          reversedSubtotal,
          round2(reversedSubtotal - reversedTotal),
          reversedTotal,
          restored,
          actor,
        ],
      );

      await connection.query(
        "UPDATE pos_sales SET status = 'Void', void_reason = ?, voided_by = ?, voided_at = NOW() WHERE id = ?",
        [reason, actor, saleId],
      );

      if (linkedInvoiceId) await voidInvoice(connection, linkedInvoiceId, actor, reason);

      await connection.commit();
      return NextResponse.json({
        message: `Void ${voidNo} recorded against ${saleNo}. PKR ${reversedTotal.toFixed(2)} reversed and ${restored} units restocked.`,
        voidNo,
      });
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  } catch (err) {
    console.error("manage sales POST failed", err);
    return NextResponse.json({ error: "The reversal could not be recorded." }, { status: 500 });
  }
}

function bad400(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function round2(value: number) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

const schoolMidnight = (date: string) => Date.parse(date + "T00:00:00+05:00") / 1000;
const saleTime = (seconds: unknown) => seconds == null ? "" : new Date(Number(seconds) * 1000).toISOString();

function mapSale(s: Record<string, unknown>) {
  const total = Number(s.total) || 0;
  const netTotal = s.status === "Void" ? 0 : round2(Math.max(0, total - (Number(s.refunded_total) || 0)));
  const invoiceBalance = s.invoice_status === "Voided" ? 0 : Math.max(0, Number(s.invoice_total) - Number(s.invoice_paid));
  return {
    id: Number(s.id),
    saleNo: String(s.sale_no),
    campus: String(s.campus || "Main Campus"),
    cashier: String(s.cashier || ""),
    buyerType: String(s.buyer_type || "External"),
    buyerId: String(s.buyer_id || ""),
    buyerName: String(s.buyer_name || ""),
    subtotal: Number(s.subtotal) || 0,
    discount: Number(s.discount) || 0,
    total,
    netTotal,
    creditDue: s.payment_method === "Credit" && s.status !== "Void"
      ? round2(s.invoice_total == null ? netTotal : invoiceBalance) : 0,
    paymentMethod: String(s.payment_method),
    paymentReference: String(s.payment_reference || ""),
    status: String(s.status),
    itemCount: s.item_count !== undefined ? Number(s.item_count) : undefined,
    createdAt: saleTime(s.created_seconds),
    ledgerInvoiceId: s.ledger_invoice_id ? Number(s.ledger_invoice_id) : null,
    voidReason: String(s.void_reason || ""),
    voidedBy: String(s.voided_by || ""),
    voidedAt: s.voided_at ? String(s.voided_at).slice(0, 19).replace("T", " ") : "",
  };
}

async function restoreStock(
  connection: DbConn,
  args: {
    productId: number;
    productName: string;
    barcode: string;
    qty: number;
    store: string;
    reason: string;
    reference: string;
    actor: string;
  },
) {
  const [rows] = await connection.query("SELECT campus, stock_qty, cost_price FROM pos_products WHERE id = ? FOR UPDATE", [args.productId]);
  const product = (rows as { campus: string; stock_qty: number; cost_price: string }[])[0];
  if (!product) throw new Error("The product being restored is missing.");
  const openingLevel = product.campus === args.store ? product.stock_qty : 0;
  await connection.query("INSERT IGNORE INTO pos_stock_levels (product_id, store, qty) VALUES (?, ?, ?)", [
    args.productId,
    args.store,
    openingLevel,
  ]);
  await connection.query("UPDATE pos_stock_levels SET qty = qty + ? WHERE product_id = ? AND store = ?", [
    args.qty,
    args.productId,
    args.store,
  ]);
  await connection.query(
    "UPDATE pos_products p JOIN pos_stock_levels l ON l.product_id = p.id AND l.store = p.campus SET p.stock_qty = l.qty WHERE p.id = ? AND p.campus = ?",
    [args.productId, args.store],
  );

  const movementNo = await nextDocumentNo(connection, "pos_stock_movements", "movement_no", "MV");
  await connection.query(
    `INSERT INTO pos_stock_movements
       (movement_no, product_id, product_name, barcode, movement_type, signed_qty, store_from, store_to, unit_cost, movement_date, reason, reference, created_by, is_demo)
     VALUES (?, ?, ?, ?, 'Receive', ?, '', ?, ?, CURDATE(), ?, ?, ?, 0)`,
    [movementNo, args.productId, args.productName, args.barcode, args.qty, args.store, product.cost_price, args.reason.slice(0, 255), args.reference.slice(0, 80), args.actor],
  );
}

async function voidInvoice(connection: DbConn, id: number, actor: string, reason: string) {
  await connection.query(
    "UPDATE fee_invoices SET status = 'Voided', voided_at = NOW(), voided_by = ?, void_reason = ? WHERE id = ?",
    [actor, reason, id],
  );
}

async function nextDocumentNo(
  connection: DbConn,
  table: string,
  column: string,
  prefix: string,
): Promise<string> {
  const year = new Date().getFullYear();
  const pattern = `${prefix}-${year}-%`;
  const [rows] = (await connection.query(
    `SELECT ${column} AS doc_no FROM ${table} WHERE ${column} LIKE ? ORDER BY id DESC LIMIT 1`,
    [pattern],
  )) as { doc_no: string }[][];
  const lastNo = String(rows[0]?.doc_no ?? "").match(/(\d+)$/)?.[1];
  return `${prefix}-${year}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}
