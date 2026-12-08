import { NextResponse } from "next/server";
import { db, query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import type { SessionUser } from "@/lib/session";
import { posRefunds } from "@/lib/pos-refund";

const paymentMethods = ["Cash", "Card", "Bank Transfer", "Mobile Wallet", "Credit"];
const buyerTypes = ["External", "Student", "Staff"];
const refundMethods = [...paymentMethods.slice(0, -1), "Credit Reversal"];

async function storesFor(user: SessionUser) {
  if (user.role === "admin") {
    return (await query<{ name: string }>(
      "SELECT name FROM campuses WHERE status = 'Active' UNION SELECT campus FROM pos_products WHERE campus <> '' UNION SELECT store FROM pos_stock_levels WHERE store <> '' UNION SELECT campus FROM pos_sales WHERE campus <> '' ORDER BY name",
    )).map(({ name }) => name);
  }
  return (await query<{ name: string }>(
    "SELECT c.name FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? ORDER BY c.name",
    [user.id],
  )).map(({ name }) => name);
}

function validItems<T>(items: T[], id: (item: T) => number, qty: (item: T) => number) {
  return Array.isArray(items) && items.length > 0 && new Set(items.map(id)).size === items.length &&
    items.every((item) => Number.isSafeInteger(id(item)) && id(item) > 0 && Number.isSafeInteger(qty(item)) && qty(item) > 0);
}

class PosError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

/**
 * Stock & Inventory > Point of Sale (PRD).
 *
 *   "Cashier campus/store select > product barcode/search > quantity >
 *    stock/price check > buyer student/staff/external optional >
 *    permitted discount > payment method > confirm sale > receipt aur
 *    stock deduction. Credit sale sirf enabled/approved ho; student
 *    ledger invoice ek martaba create ho. Concurrent sale stock
 *    negative na kare. Return original sale se link ho, refund aur
 *    stock restoration condition check kare."
 *
 * Contract:
 *  - A sale is confirmed inside a transaction that locks each product
 *    row (SELECT ... FOR UPDATE) so concurrent sales cannot push
 *    stock negative. Insufficient stock -> 409 with the shortfall.
 *  - Credit sales are allowed only for admin (or when explicitly
 *    approved) and, for a student buyer, create ONE fee invoice
 *    (ledger_invoice_id) so the sale appears in the student ledger
 *    exactly once.
 *  - A return is linked to the original sale, validates that the
 *    returned qty does not exceed (sold - already returned), restores
 *    stock, and records the refund method/reference.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Point of Sale access is restricted." }, { status: 403 });

  const url = new URL(request.url);
  const campus = text(url.searchParams.get("campus"), 100);
  const search = text(url.searchParams.get("search"), 80);
  const barcode = text(url.searchParams.get("barcode"), 40);
  const saleId = Number(url.searchParams.get("saleId"));

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);
    const campuses = await storesFor(user);
    if (campus && !campuses.includes(campus)) throw new PosError("This store is unavailable to your account.", 403);
    const selected = campus || (campuses.includes("Main Campus") ? "Main Campus" : campuses[0]);

    if (saleId) {
      const saleRows = await q("SELECT * FROM pos_sales WHERE id = ?", [saleId]);
      const sale = (saleRows as Record<string, unknown>[])[0];
      if (!sale) return NextResponse.json({ error: "That sale no longer exists." }, { status: 404 });
      if (user.role !== "admin" && !campuses.includes(String(sale.campus))) throw new PosError("This sale is outside your assigned stores.", 403);
      const items = await q(
        `SELECT i.*, COALESCE(SUM(r.qty), 0) AS returned_qty
           FROM pos_sale_items i LEFT JOIN pos_return_items r ON r.sale_item_id = i.id
          WHERE i.sale_id = ? GROUP BY i.id ORDER BY i.id`,
        [saleId],
      );
      const returns = await q("SELECT * FROM pos_returns WHERE sale_id = ?", [saleId]);
      return NextResponse.json({
        sale: {
          id: Number(sale.id),
          saleNo: String(sale.sale_no),
          campus: String(sale.campus),
          cashier: String(sale.cashier),
          buyerType: String(sale.buyer_type),
          buyerId: String(sale.buyer_id),
          buyerName: String(sale.buyer_name),
          subtotal: round2(Number(sale.subtotal) || 0),
          discount: round2(Number(sale.discount) || 0),
          total: round2(Number(sale.total) || 0),
          paymentMethod: String(sale.payment_method),
          paymentReference: String(sale.payment_reference || ""),
          status: String(sale.status),
          ledgerInvoiceId: sale.ledger_invoice_id === null ? null : Number(sale.ledger_invoice_id),
          createdAt: String(sale.created_at || ""),
        },
        items: (items as Record<string, unknown>[]).map((i) => ({
          id: Number(i.id),
          productId: Number(i.product_id),
          productName: String(i.product_name),
          barcode: String(i.barcode),
          qty: Number(i.qty),
          returnedQty: Number(i.returned_qty),
          unitPrice: round2(Number(i.unit_price) || 0),
          discount: round2(Number(i.discount) || 0),
          lineTotal: round2(Number(i.line_total) || 0),
        })),
        returns: (returns as Record<string, unknown>[]).map((r) => ({
          id: Number(r.id),
          returnNo: String(r.return_no),
          reason: String(r.reason || ""),
          refundAmount: round2(Number(r.refund_amount) || 0),
          refundMethod: String(r.refund_method),
          refundReference: String(r.refund_reference || ""),
          createdBy: String(r.created_by || ""),
          createdAt: String(r.created_at || ""),
        })),
      });
    }

    /* products */
    let productSql = `SELECT p.*, COALESCE(l.qty, p.stock_qty) AS store_qty
      FROM pos_products p LEFT JOIN pos_stock_levels l ON l.product_id = p.id AND l.store = ?
      WHERE p.is_active = 1 AND (p.campus = ? OR l.qty > 0)`;
    const productParams: unknown[] = [selected, selected];
    if (barcode) { productSql += " AND p.barcode = ?"; productParams.push(barcode); }
    if (search) { productSql += " AND (p.name LIKE ? OR p.barcode LIKE ?)"; productParams.push(`%${search}%`, `%${search}%`); }
    const products = selected ? await q(productSql + " ORDER BY p.name, p.id", productParams) : [];

    /* recent sales */
    const sales = selected ? await q(
      `SELECT s.*, (SELECT COUNT(*) FROM pos_sale_items i WHERE i.sale_id = s.id) AS itemCount
         FROM pos_sales s WHERE s.campus = ? ORDER BY s.id DESC LIMIT 30`,
      [selected],
    ) : [];

    return NextResponse.json({
      options: {
        campuses,
        paymentMethods: user.role === "admin" ? paymentMethods : paymentMethods.slice(0, -1),
        buyerTypes,
      },
      campus: selected || "",
      products: (products as Record<string, unknown>[]).map((p) => ({
        id: Number(p.id),
        barcode: String(p.barcode),
        name: String(p.name),
        category: String(p.category),
        unit: String(p.unit),
        costPrice: round2(Number(p.cost_price) || 0),
        sellingPrice: round2(Number(p.selling_price) || 0),
        stockQty: Number(p.store_qty) || 0,
        campus: selected,
      })),
      sales: (sales as Record<string, unknown>[]).map((s) => ({
        id: Number(s.id),
        saleNo: String(s.sale_no),
        campus: String(s.campus),
        cashier: String(s.cashier),
        buyerType: String(s.buyer_type),
        buyerId: String(s.buyer_id),
        buyerName: String(s.buyer_name),
        subtotal: round2(Number(s.subtotal) || 0),
        discount: round2(Number(s.discount) || 0),
        total: round2(Number(s.total) || 0),
        paymentMethod: String(s.payment_method),
        paymentReference: String(s.payment_reference || ""),
        status: String(s.status),
        ledgerInvoiceId: s.ledger_invoice_id === null ? null : Number(s.ledger_invoice_id),
        createdAt: String(s.created_at || ""),
        itemCount: Number(s.itemCount) || 0,
      })),
      userRole: user.role,
    });
  } catch (err) {
    if (err instanceof PosError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("pos GET failed", err);
    return NextResponse.json({ error: "The POS screen could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Point of Sale access is restricted." }, { status: 403 });
  const actor = user.name || user.email || "cashier";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    /* --------------------------- sale --------------------------- */
    if (kind === "sale") {
      const campus = text(body.campus, 100) || "Main Campus";
      const items = (body.items as { productId: number; qty: number; unitPrice?: number; discount?: number }[]) || [];
      const buyerType = text(body.buyerType, 20) || "External";
      const buyerId = text(body.buyerId, 40);
      let buyerName = text(body.buyerName, 160);
      const paymentMethod = text(body.paymentMethod, 20) || "Cash";
      const paymentReference = text(body.paymentReference, 80);
      const discount = round2(Number(body.discount) || 0);
      if (!validItems(items, (item) => Number(item?.productId), (item) => Number(item?.qty))) {
        throw new PosError("Add unique products with whole quantities greater than zero.", 400);
      }
      if (!paymentMethods.includes(paymentMethod)) {
        return NextResponse.json({ error: "Unknown payment method." }, { status: 400 });
      }
      if (!buyerTypes.includes(buyerType)) throw new PosError("Unknown buyer type.", 400);
      if (!(await storesFor(user)).includes(campus)) throw new PosError("This store is unavailable to your account.", 403);
      if (paymentMethod === "Credit" && (user.role !== "admin" || body.creditApproved !== true)) {
        return NextResponse.json({ error: "Credit sale needs admin approval." }, { status: 403 });
      }
      if (discount < 0 || !Number.isFinite(discount)) throw new PosError("Enter a valid sale discount.", 400);

      let studentClass = "";
      let studentSession = "";
      if (buyerType === "Student" || buyerType === "Staff") {
        if (!buyerId) throw new PosError("Enter the buyer ID.", 400);
        const buyers = buyerType === "Student"
          ? await query<{ name: string; className: string; sessionName: string }>(
            `SELECT s.full_name AS name, s.grade AS className,
                    (SELECT a.session_name FROM admissions a WHERE a.admission_no = s.admission_no
                      ORDER BY a.id DESC LIMIT 1) AS sessionName
               FROM students s WHERE s.admission_no = ? AND s.campus = ?`,
            [buyerId, campus],
          )
          : await query<{ name: string; className?: string; sessionName?: string }>(
            "SELECT CONCAT_WS(' ', first_name, NULLIF(last_name, '')) AS name FROM staff WHERE employee_id = ? AND campus = ?",
            [buyerId, campus],
          );
        if (!buyers.length) throw new PosError("That buyer ID was not found in the selected store's campus.", 400);
        buyerName = buyers[0].name;
        studentClass = buyers[0].className ?? "";
        studentSession = buyers[0].sessionName ?? "";
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        // lock + check stock
        type LockedProduct = { name: string; barcode: string; selling_price: string; stock_qty: number; campus: string; cost_price: string };
        const lockedProducts: Record<number, LockedProduct> = {};
        for (const it of [...items].sort((a, b) => a.productId - b.productId)) {
          const [rows] = await connection.query(
            "SELECT name, barcode, selling_price, stock_qty, campus, cost_price FROM pos_products WHERE id = ? AND is_active = 1 FOR UPDATE",
            [Number(it.productId)],
          );
          const p = (rows as LockedProduct[])[0];
          if (!p) throw new PosError(`Product ${it.productId} is no longer available.`);
          const [levels] = await connection.query("SELECT qty FROM pos_stock_levels WHERE product_id = ? AND store = ? FOR UPDATE", [it.productId, campus]);
          const qty = Number((levels as { qty: number }[])[0]?.qty ?? (p.campus === campus ? p.stock_qty : 0));
          if (qty < Number(it.qty)) {
            throw new PosError(`Insufficient stock for ${p.name}. Available quantity is ${qty}.`);
          }
          if (!(levels as unknown[]).length) {
            await connection.query("INSERT INTO pos_stock_levels (product_id, store, qty) VALUES (?, ?, ?)", [it.productId, campus, qty]);
          }
          lockedProducts[Number(it.productId)] = p;
        }

        // compute totals
        let subtotal = 0;
        const lineData: { productId: number; productName: string; barcode: string; qty: number; unitPrice: number; discount: number; lineTotal: number }[] = [];
        for (const it of items) {
          const p = lockedProducts[Number(it.productId)];
          const qty = Number(it.qty);
          const unitPrice = round2(Number(p.selling_price));
          if (it.unitPrice !== undefined && round2(Number(it.unitPrice)) !== unitPrice) {
            throw new PosError(`Price changed for ${p.name}. Refresh the products before confirming.`);
          }
          const lineDiscount = round2(Number(it.discount) || 0);
          const lineTotal = round2(unitPrice * qty - lineDiscount);
          if (!Number.isFinite(lineDiscount) || lineDiscount < 0 || lineTotal < 0) throw new PosError(`Invalid discount for ${p.name}.`, 400);
          subtotal = round2(subtotal + unitPrice * qty);
          lineData.push({ productId: Number(it.productId), productName: p.name, barcode: p.barcode, qty, unitPrice, discount: lineDiscount, lineTotal });
        }
        const totalDiscount = round2(discount + lineData.reduce((a, l) => a + l.discount, 0));
        const total = round2(subtotal - totalDiscount);
        if (total < 0) throw new PosError("Sale total cannot be negative.", 400);

        // sale number
        const [lastRows] = await connection.query("SELECT sale_no FROM pos_sales WHERE sale_no LIKE ? ORDER BY id DESC LIMIT 1", [`POS-${new Date().getFullYear()}-%`]);
        const lastNo = String((lastRows as { sale_no: string }[])[0]?.sale_no ?? "").match(/(\d+)$/)?.[1];
        const saleNo = `POS-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(5, "0")}`;

        const status = paymentMethod === "Credit" ? "Credit" : "Completed";

        const [saleResult] = await connection.query(
          `INSERT INTO pos_sales (sale_no, campus, cashier, buyer_type, buyer_id, buyer_name, subtotal, discount, total, payment_method, payment_reference, status, credit_approved_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [saleNo, campus, actor, buyerType, buyerId, buyerName, subtotal, totalDiscount, total, paymentMethod, paymentReference, status, paymentMethod === "Credit" ? actor : null],
        );
        const saleId = Number((saleResult as { insertId: number }).insertId);

        for (const ld of lineData) {
          await connection.query(
            `INSERT INTO pos_sale_items (sale_id, product_id, product_name, barcode, qty, unit_price, discount, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [saleId, ld.productId, ld.productName, ld.barcode, ld.qty, ld.unitPrice, ld.discount, ld.lineTotal],
          );
          await connection.query("UPDATE pos_stock_levels SET qty = qty - ? WHERE product_id = ? AND store = ?", [ld.qty, ld.productId, campus]);
          await connection.query(
            "UPDATE pos_products p JOIN pos_stock_levels l ON l.product_id = p.id AND l.store = p.campus SET p.stock_qty = l.qty WHERE p.id = ? AND p.campus = ?",
            [ld.productId, campus],
          );
          const mvNo = await nextPosMovementNo(connection);
          await connection.query(
            `INSERT INTO pos_stock_movements
               (movement_no, product_id, product_name, barcode, movement_type, signed_qty, store_from, store_to, unit_cost, movement_date, reason, reference, created_by, is_demo)
             VALUES (?, ?, ?, ?, 'Issue', ?, ?, '', ?, CURDATE(), ?, ?, ?, 0)`,
            [mvNo, ld.productId, ld.productName, ld.barcode, -ld.qty, campus, lockedProducts[ld.productId].cost_price, `POS sale ${saleNo}`, saleNo, actor],
          );
        }

        // student ledger invoice (once) for credit sales to students
        let ledgerInvoiceId: number | null = null;
        if (buyerType === "Student" && buyerId && paymentMethod === "Credit") {
          const [invResult] = await connection.query(
            `INSERT INTO fee_invoices (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date, subtotal, discount, total, paid_amount, status, notes, created_by, issued_at, issued_by)
             VALUES (?, ?, ?, ?, ?, ?, CURDATE(), CURDATE(), ?, 0, ?, 0, 'Issued', ?, ?, NOW(), ?)`,
            [`POS-${saleNo}`, buyerId, buyerName, studentClass, studentSession, campus, total, total, `POS credit sale ${saleNo}`, actor, actor],
          );
          ledgerInvoiceId = Number((invResult as { insertId: number }).insertId);
          await connection.query("INSERT INTO fee_invoice_items (invoice_id, fee_type, description, amount, refundable) VALUES (?, 'POS Sale', ?, ?, 0)", [ledgerInvoiceId, `Point of sale ${saleNo}`, total]);
          await connection.query("UPDATE pos_sales SET ledger_invoice_id = ? WHERE id = ?", [ledgerInvoiceId, saleId]);
        }

        await connection.commit();
        return NextResponse.json({
          message: `Sale ${saleNo} confirmed.`,
          saleId,
          saleNo,
          total,
          status,
          ledgerInvoiceId,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    /* --------------------------- return --------------------------- */
    if (kind === "return") {
      if (user.role !== "admin") throw new PosError("Only an administrator may record a return.", 403);
      const saleId = Number(body.saleId);
      const reason = text(body.reason, 255);
      const refundMethod = text(body.refundMethod, 20) || "Cash";
      const refundReference = text(body.refundReference, 80);
      const returnItems = (body.items as { saleItemId: number; qty: number }[]) || [];
      if (!saleId) return NextResponse.json({ error: "No sale selected." }, { status: 400 });
      if (!reason) return NextResponse.json({ error: "A return reason is required." }, { status: 400 });
      if (!refundMethods.includes(refundMethod) || !validItems(returnItems, (item) => Number(item?.saleItemId), (item) => Number(item?.qty))) {
        throw new PosError("Select a refund method and unique items with whole quantities.", 400);
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [saleRows] = await connection.query("SELECT * FROM pos_sales WHERE id = ? FOR UPDATE", [saleId]);
        const sale = (saleRows as Record<string, unknown>[])[0];
        if (!sale) throw new PosError("That sale no longer exists.", 404);
        if (sale.status === "Returned" || sale.status === "Void") throw new PosError("This sale has already been reversed.");
        const isCredit = sale.payment_method === "Credit";
        if (isCredit !== (refundMethod === "Credit Reversal")) {
          throw new PosError(isCredit ? "Use Credit Reversal for this sale." : "Choose a refund method other than Credit Reversal.", 400);
        }

        // fetch sale items
        const [saleItemRows] = await connection.query("SELECT * FROM pos_sale_items WHERE sale_id = ?", [saleId]);
        const saleItemMap: Record<number, Record<string, unknown>> = {};
        for (const si of saleItemRows as Record<string, unknown>[]) saleItemMap[Number(si.id)] = si;

        // already returned qty per sale_item
        const [returnedRows] = await connection.query(
          `SELECT sale_item_id, COALESCE(SUM(qty), 0) AS returnedQty FROM pos_return_items
            WHERE sale_item_id IN (SELECT id FROM pos_sale_items WHERE sale_id = ?) GROUP BY sale_item_id`,
          [saleId],
        );
        const returnedMap: Record<number, number> = {};
        for (const rr of returnedRows as { sale_item_id: number; returnedQty: number }[]) {
          returnedMap[Number(rr.sale_item_id)] = Number(rr.returnedQty) || 0;
        }

        const soldLines = Object.values(saleItemMap).map((item) => ({
          id: Number(item.id), qty: Number(item.qty), lineTotal: Number(item.line_total),
        }));
        const remaining = soldLines.reduce((sum, item) => sum + item.qty - (returnedMap[item.id] || 0), 0);
        const requestQty = returnItems.reduce((sum, item) => sum + Number(item.qty), 0);
        if (sale.ledger_invoice_id) {
          if (requestQty !== remaining) throw new PosError("Return all remaining items together to reverse the linked student invoice.");
          const [invoiceRows] = await connection.query("SELECT paid_amount FROM fee_invoices WHERE id = ? FOR UPDATE", [sale.ledger_invoice_id]);
          const invoice = (invoiceRows as { paid_amount: string }[])[0];
          if (!invoice || Number(invoice.paid_amount) > 0) {
            throw new PosError("Resolve the linked invoice payments in Accounting before returning this sale.");
          }
        }
        const amounts = posRefunds(soldLines, Number(sale.total), new Map(returnItems.map((item) =>
          [Number(item.saleItemId), { returned: returnedMap[item.saleItemId] || 0, requested: Number(item.qty) }],
        )));
        let refundAmount = 0;
        const returnItemsData: { saleItemId: number; productId: number; productName: string; productBarcode: string; qty: number; amount: number }[] = [];
        for (const ri of returnItems) {
          const si = saleItemMap[Number(ri.saleItemId)];
          if (!si) throw new PosError("A selected item does not belong to this sale.", 400);
          const soldQty = Number(si.qty);
          const alreadyReturned = returnedMap[Number(ri.saleItemId)] || 0;
          const available = soldQty - alreadyReturned;
          if (Number(ri.qty) > available) {
            throw new PosError(`Cannot return ${ri.qty} of ${si.product_name}. Available to return: ${available}.`);
          }
          const amount = amounts.get(Number(ri.saleItemId)) ?? 0;
          refundAmount = round2(refundAmount + amount);
          returnItemsData.push({
            saleItemId: Number(ri.saleItemId),
            productId: Number(si.product_id),
            productName: String(si.product_name || ""),
            productBarcode: String(si.barcode || ""),
            qty: Number(ri.qty),
            amount,
          });
        }

        // return number
        const [lastRows] = await connection.query("SELECT return_no FROM pos_returns WHERE return_no LIKE ? ORDER BY id DESC LIMIT 1", [`RET-${new Date().getFullYear()}-%`]);
        const lastNo = String((lastRows as { return_no: string }[])[0]?.return_no ?? "").match(/(\d+)$/)?.[1];
        const returnNo = `RET-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(5, "0")}`;

        const [retResult] = await connection.query(
          `INSERT INTO pos_returns (return_no, sale_id, reason, refund_amount, refund_method, refund_reference, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [returnNo, saleId, reason, refundAmount, refundMethod, refundReference, actor],
        );
        const returnId = Number((retResult as { insertId: number }).insertId);

        for (const ri of returnItemsData) {
          await connection.query(
            "INSERT INTO pos_return_items (return_id, sale_item_id, product_id, qty, amount) VALUES (?, ?, ?, ?, ?)",
            [returnId, ri.saleItemId, ri.productId, ri.qty, ri.amount],
          );
          const retCampus = String(sale.campus || "Main Campus");
          const [products] = await connection.query("SELECT campus, stock_qty, cost_price FROM pos_products WHERE id = ? FOR UPDATE", [ri.productId]);
          const product = (products as { campus: string; stock_qty: number; cost_price: string }[])[0];
          if (!product) throw new PosError("The product being returned is missing.");
          const openingLevel = product.campus === retCampus ? product.stock_qty : 0;
          await connection.query("INSERT IGNORE INTO pos_stock_levels (product_id, store, qty) VALUES (?, ?, ?)", [ri.productId, retCampus, openingLevel]);
          await connection.query("UPDATE pos_stock_levels SET qty = qty + ? WHERE product_id = ? AND store = ?", [ri.qty, ri.productId, retCampus]);
          await connection.query(
            "UPDATE pos_products p JOIN pos_stock_levels l ON l.product_id = p.id AND l.store = p.campus SET p.stock_qty = l.qty WHERE p.id = ? AND p.campus = ?",
            [ri.productId, retCampus],
          );
          const mvNo = await nextPosMovementNo(connection);
          await connection.query(
            `INSERT INTO pos_stock_movements
               (movement_no, product_id, product_name, barcode, movement_type, signed_qty, store_from, store_to, unit_cost, movement_date, reason, reference, created_by, is_demo)
             VALUES (?, ?, ?, ?, 'Receive', ?, '', ?, ?, CURDATE(), ?, ?, ?, 0)`,
            [mvNo, ri.productId, ri.productName, ri.productBarcode, ri.qty, retCampus, product.cost_price, `POS return ${returnNo}`, returnNo, actor],
          );
        }

        // update sale status
        const newStatus = requestQty === remaining ? "Returned" : "Partial Return";
        await connection.query("UPDATE pos_sales SET status = ? WHERE id = ?", [newStatus, saleId]);

        // if credit sale to student, reverse the ledger invoice (mark voided)
        if (sale.ledger_invoice_id) {
          await connection.query("UPDATE fee_invoices SET status = 'Voided', voided_at = NOW(), voided_by = ?, void_reason = ? WHERE id = ?", [actor, `POS return ${returnNo}`, Number(sale.ledger_invoice_id)]);
        }

        await connection.commit();
        return NextResponse.json({
          message: `Return ${returnNo} recorded - refund PKR ${refundAmount.toFixed(2)}, stock restored.`,
          returnId,
          returnNo,
          refundAmount,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    if (err instanceof PosError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("pos POST failed", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "The POS action could not be completed." }, { status: 500 });
  }
}

async function nextPosMovementNo(connection: { query: (sql: string, params?: unknown[]) => Promise<unknown[]> }) {
  const year = new Date().getFullYear();
  const [lastRows] = (await connection.query(
    "SELECT movement_no FROM pos_stock_movements WHERE movement_no LIKE ? ORDER BY id DESC LIMIT 1",
    [`MV-${year}-%`],
  )) as { movement_no: string }[][];
  const lastNo = String(lastRows[0]?.movement_no ?? "").match(/(\d+)$/)?.[1];
  return `MV-${year}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}
