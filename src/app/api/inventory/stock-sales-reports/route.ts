import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { round2, text } from "@/lib/fee-rules";
import { posRefunds } from "@/lib/pos-refund";
import { schoolReportDates } from "@/lib/report-format";

const reports = ["current-stock", "stock-movement", "low-stock", "sales", "returns", "margin"];
const drills = ["movement-product", "sales", "margin-cost"];
const schoolMidnight = (date: string) => Date.parse(date + "T00:00:00+05:00") / 1000;
const saleTime = (seconds: unknown) => seconds == null ? "" : new Date(Number(seconds) * 1000).toISOString();

type Rows = Record<string, unknown>[];
type Filters = { conds: string[]; params: unknown[] };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) {
    return NextResponse.json({ error: "Inventory report access is restricted." }, { status: 403 });
  }

  const url = new URL(request.url);
  const report = text(url.searchParams.get("report"), 30) || "current-stock";
  const drill = text(url.searchParams.get("drill"), 20);
  const from = text(url.searchParams.get("from"), 40);
  const to = text(url.searchParams.get("to"), 40);
  const store = text(url.searchParams.get("store"), 100);
  const category = text(url.searchParams.get("category"), 100);
  const productId = Number(url.searchParams.get("productId") || 0);
  const drillId = Number(url.searchParams.get("drillId") || productId);
  if (!reports.includes(report) || (drill && (!drills.includes(drill) || !Number.isSafeInteger(drillId) || drillId < 1)) ||
      !Number.isSafeInteger(productId) || productId < 0) {
    return NextResponse.json({ error: "Choose a valid report and product." }, { status: 400 });
  }
  if ([from, to].some((date) => date && !schoolReportDates(date, date)) || (from && to && from > to)) {
    return NextResponse.json({ error: "Enter valid dates. From date must be on or before To date." }, { status: 400 });
  }

  try {
    const q = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([rows]) => rows as Rows);
    const assigned = user.role === "admin" ? null : (await q(
      "SELECT c.name FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ?", [user.id],
    )).map((row) => String(row.name));
    const authorizedStore = store && assigned && !assigned.includes(store);
    if (authorizedStore) return NextResponse.json({ error: "This store is outside your assigned campuses." }, { status: 403 });

    function storeScope(filters: Filters, columns: string[], useSelected = true) {
      const stores = useSelected && store ? [store] : assigned;
      if (stores === null) return;
      if (!stores.length) {
        filters.conds.push("1 = 0");
        return;
      }
      filters.conds.push("(" + columns.map((column) => column + " IN (" + stores.map(() => "?").join(",") + ")").join(" OR ") + ")");
      filters.params.push(...columns.flatMap(() => stores));
    }

    function dateScope(filters: Filters, column: string, dateOnly = false) {
      if (from) {
        filters.conds.push(dateOnly ? column + " >= ?" : "UNIX_TIMESTAMP(" + column + ") >= ?");
        filters.params.push(dateOnly ? from : schoolMidnight(from));
      }
      if (to) {
        filters.conds.push(dateOnly ? column + " <= ?" : "UNIX_TIMESTAMP(" + column + ") < ?");
        filters.params.push(dateOnly ? to : schoolMidnight(to) + 86_400);
      }
    }

    function productScope(filters: Filters, column: string, id = productId) {
      if (category) { filters.conds.push("p.category = ?"); filters.params.push(category); }
      if (id) { filters.conds.push(column + " = ?"); filters.params.push(id); }
    }

    const where = ({ conds }: Filters) => conds.length ? "WHERE " + conds.join(" AND ") : "";
    const stockFilter: Filters = { conds: [], params: [] };
    storeScope(stockFilter, ["l.store"]);
    productScope(stockFilter, "p.id");
    const stockPromise = q(
      "SELECT p.id, p.name, p.barcode, p.category, p.unit, p.reorder_level, p.cost_price, p.is_active, l.store, l.qty " +
      "FROM pos_stock_levels l JOIN pos_products p ON p.id = l.product_id " + where(stockFilter) + " ORDER BY p.name, l.store",
      stockFilter.params,
    ).then((rows) => rows.map((r) => ({
      productId: Number(r.id), productName: String(r.name), barcode: String(r.barcode ?? ""), category: String(r.category ?? ""),
      unit: String(r.unit ?? ""), store: String(r.store), qty: Number(r.qty), reorderLevel: Number(r.reorder_level),
      costPrice: Number(r.cost_price), value: round2(Number(r.qty) * Number(r.cost_price)),
      low: Number(r.is_active) === 1 && Number(r.reorder_level) > 0 && Number(r.qty) <= Number(r.reorder_level),
      shortfall: Math.max(0, Number(r.reorder_level) - Number(r.qty)),
    })));

    const salesFilter: Filters = { conds: ["s.status <> 'Void'"], params: [] };
    storeScope(salesFilter, ["s.campus"]);
    dateScope(salesFilter, "s.created_at");
    // Allocate the order discount using every line on each sale before applying product filters.
    const saleLinesPromise = q(
      "SELECT s.id AS sale_id, s.sale_no, s.total, s.buyer_name, s.cashier, s.campus, s.status, " +
      "UNIX_TIMESTAMP(s.created_at) AS created_seconds, i.id, i.product_id, i.product_name, p.category, i.qty, i.line_total, " +
      "COALESCE(r.qty, 0) AS returned_qty, COALESCE(r.amount, 0) AS returned_amount " +
      "FROM pos_sales s JOIN pos_sale_items i ON i.sale_id = s.id LEFT JOIN pos_products p ON p.id = i.product_id " +
      "LEFT JOIN (SELECT ri.sale_item_id, SUM(ri.qty) AS qty, SUM(ri.amount) AS amount FROM pos_return_items ri " +
      "JOIN pos_returns rt ON rt.id = ri.return_id " + (to ? "WHERE UNIX_TIMESTAMP(rt.created_at) < ? " : "") +
      "GROUP BY ri.sale_item_id) r ON r.sale_item_id = i.id " + where(salesFilter) + " ORDER BY s.created_at DESC, s.id DESC, i.id",
      [...(to ? [schoolMidnight(to) + 86_400] : []), ...salesFilter.params],
    ).then((rows) => {
      const groups = new Map<number, Rows>();
      for (const row of rows) {
        const id = Number(row.sale_id);
        const group = groups.get(id) ?? [];
        group.push(row);
        groups.set(id, group);
      }
      return [...groups.values()].flatMap((group) => {
        const all = group.map((row) => ({ id: Number(row.id), qty: Number(row.qty), lineTotal: Number(row.line_total) }));
        const afterDiscount = posRefunds(all, Number(group[0].total), new Map(all.map((item) => [item.id, { returned: 0, requested: item.qty }])));
        return group.filter((row) => !category || String(row.category ?? "").toLowerCase() === category.toLowerCase()).map((row) => {
          const qty = Number(row.qty);
          const returnedQty = Number(row.returned_qty);
          const revenue = afterDiscount.get(Number(row.id)) ?? 0;
          return {
            saleId: Number(row.sale_id), saleNo: String(row.sale_no), createdAt: saleTime(row.created_seconds),
            buyer: String(row.buyer_name ?? ""), campus: String(row.campus), status: String(row.status),
            productId: Number(row.product_id), productName: String(row.product_name), category: String(row.category ?? ""),
            qty, returnedQty, netQty: Math.max(0, qty - returnedQty),
            netAmount: round2(Math.max(0, revenue - Number(row.returned_amount))),
          };
        });
      });
    });

    const returnFilter: Filters = { conds: [], params: [] };
    storeScope(returnFilter, ["s.campus"]);
    dateScope(returnFilter, "r.created_at");
    productScope(returnFilter, "ri.product_id");
    const returnRowsPromise = q(
      "SELECT r.return_no, s.sale_no, UNIX_TIMESTAMP(r.created_at) AS created_seconds, s.campus, r.reason, " +
      "i.product_name, ri.qty, ri.amount FROM pos_return_items ri JOIN pos_returns r ON r.id = ri.return_id " +
      "JOIN pos_sales s ON s.id = r.sale_id LEFT JOIN pos_sale_items i ON i.id = ri.sale_item_id " +
      "LEFT JOIN pos_products p ON p.id = ri.product_id " + where(returnFilter) + " ORDER BY r.created_at DESC, r.id DESC, ri.id",
      returnFilter.params,
    ).then((rows) => rows.map((r) => ({
      returnNo: String(r.return_no), saleNo: String(r.sale_no), createdAt: saleTime(r.created_seconds),
      campus: String(r.campus), reason: String(r.reason), productName: String(r.product_name ?? ""),
      qty: Number(r.qty), amount: Number(r.amount),
    })));

    function costScope(id: number) {
      const filters: Filters = { conds: [
        "m.movement_type IN ('Opening', 'Receive')", "m.signed_qty > 0", "m.unit_cost > 0",
        "COALESCE(m.reference, '') NOT REGEXP '^(RET|VD)-[0-9]{4}-[0-9]+$'",
      ], params: [] };
      storeScope(filters, ["m.store_to"], false);
      if (to) { filters.conds.push("m.movement_date <= ?"); filters.params.push(to); }
      if (id) { filters.conds.push("m.product_id = ?"); filters.params.push(id); }
      return filters;
    }

    const costFilter = costScope(productId);
    const averagePromise = q(
      "SELECT m.product_id, SUM(m.signed_qty * m.unit_cost) / SUM(m.signed_qty) AS avg_cost FROM pos_stock_movements m " +
      where(costFilter) + " GROUP BY m.product_id", costFilter.params,
    ).then((rows) => new Map(rows.map((r) => [Number(r.product_id), Number(r.avg_cost)])));

    async function stockMovement() {
      const filters: Filters = { conds: [], params: [] };
      dateScope(filters, "m.movement_date", true);
      storeScope(filters, ["m.store_from", "m.store_to"]);
      productScope(filters, "m.product_id", drill === "movement-product" ? drillId : productId);
      const records = await q(
        "SELECT m.movement_no, m.product_id, m.product_name, m.movement_type, m.signed_qty, m.store_from, m.store_to, " +
        "DATE_FORMAT(m.movement_date, '%Y-%m-%d') AS movement_day, m.reason, m.reference FROM pos_stock_movements m " +
        "LEFT JOIN pos_products p ON p.id = m.product_id " + where(filters) + " ORDER BY m.movement_date DESC, m.id DESC LIMIT 500",
        filters.params,
      );
      const rows = records.map((m) => ({
        movementNo: String(m.movement_no), productId: Number(m.product_id), productName: String(m.product_name),
        movementType: String(m.movement_type), signedQty: Number(m.signed_qty), storeFrom: String(m.store_from ?? ""),
        storeTo: String(m.store_to ?? ""), movementDate: String(m.movement_day), reason: String(m.reason ?? ""), reference: String(m.reference ?? ""),
      }));
      return { rows, totals: {
        rows: rows.length, transfers: rows.filter((row) => row.movementType === "Transfer").length,
        inQty: rows.filter((row) => row.movementType !== "Transfer" && row.signedQty > 0).reduce((n, row) => n + row.signedQty, 0),
        outQty: -rows.filter((row) => row.movementType !== "Transfer" && row.signedQty < 0).reduce((n, row) => n + row.signedQty, 0),
      }, table: "Stock movement ledger" };
    }

    async function marginDrill() {
      const filters = costScope(drillId);
      const records = await q(
        "SELECT m.movement_no, m.movement_type, m.signed_qty, m.unit_cost, m.store_to, " +
        "DATE_FORMAT(m.movement_date, '%Y-%m-%d') AS movement_day, m.reference FROM pos_stock_movements m " +
        where(filters) + " ORDER BY m.movement_date DESC, m.id DESC",
        filters.params,
      );
      const all = records.map((r) => ({
        movementNo: String(r.movement_no), type: String(r.movement_type), qty: Number(r.signed_qty), unitCost: Number(r.unit_cost),
        lineValue: round2(Number(r.signed_qty) * Number(r.unit_cost)), movementDate: String(r.movement_day),
        store: String(r.store_to ?? ""), reference: String(r.reference ?? ""),
      }));
      const qty = all.reduce((sum, row) => sum + row.qty, 0);
      const value = round2(all.reduce((sum, row) => sum + row.lineValue, 0));
      return { rows: all.slice(0, 500), totals: { rows: all.length, qty, value, avgCost: qty ? round2(value / qty) : 0 }, table: "Weighted average cost basis" };
    }

    const [stock, allSaleLines, returnRows, avgCosts, optionStores, optionProducts] = await Promise.all([
      stockPromise, saleLinesPromise, returnRowsPromise, averagePromise,
      assigned ? Promise.resolve(assigned.map((name) => ({ store: name }))) : q(
        "SELECT name AS store FROM campuses WHERE status = 'Active' UNION SELECT store FROM pos_stock_levels ORDER BY store",
      ),
      q("SELECT id, name, barcode, category FROM pos_products ORDER BY name, id"),
    ]);
    const saleLines = allSaleLines.filter((row) => !productId || row.productId === productId);
    const groups = new Map<number, { productId: number; productName: string; category: string; soldQty: number; netQty: number; revenue: number; sales: Set<number> }>();
    for (const line of saleLines) {
      const group = groups.get(line.productId) ?? {
        productId: line.productId, productName: line.productName, category: line.category, soldQty: 0, netQty: 0, revenue: 0, sales: new Set<number>(),
      };
      group.soldQty += line.qty;
      group.netQty += line.netQty;
      group.revenue = round2(group.revenue + line.netAmount);
      group.sales.add(line.saleId);
      groups.set(line.productId, group);
    }
    const sales = Array.from(groups.values(), ({ sales, revenue, ...row }) => ({ ...row, salesCount: sales.size, netRevenue: revenue }))
      .sort((a, b) => b.netRevenue - a.netRevenue || a.productName.localeCompare(b.productName));
    const margin = sales.map((row) => {
      const cost = avgCosts.get(row.productId);
      const cogs = cost === undefined ? null : round2(cost * row.netQty);
      const profit = cogs === null ? null : round2(row.netRevenue - cogs);
      return {
        ...row, avgCost: cost === undefined ? null : round2(cost), costingConfigured: cost !== undefined, cogs, profit,
        marginPct: profit === null || row.netRevenue <= 0 ? null : Math.round((profit / row.netRevenue) * 1000) / 10,
      };
    });
    const costed = margin.filter((row) => row.costingConfigured);
    const low = stock.filter((row) => row.low).sort((a, b) => a.qty / a.reorderLevel - b.qty / b.reorderLevel);
    const sum = <T,>(rows: T[], value: (row: T) => number) => round2(rows.reduce((total, row) => total + value(row), 0));
    const stockValue = sum(stock, (row) => row.value);
    const salesTotal = sum(sales, (row) => row.netRevenue);
    const returnsTotal = sum(returnRows, (row) => row.amount);
    const grossMargin = sum(costed, (row) => row.profit ?? 0);
    const costedRevenue = sum(costed, (row) => row.netRevenue);
    const reportsByKey = {
      "current-stock": { rows: stock.slice(0, 1000), totals: { rows: stock.length, units: sum(stock, (row) => row.qty), value: stockValue, low: low.length }, table: "Current stock by store" },
      "low-stock": { rows: low.slice(0, 500), totals: { rows: low.length }, table: "Products at or below reorder level" },
      sales: { rows: sales.slice(0, 500), totals: { rows: sales.length, units: sum(sales, (row) => row.netQty), netRevenue: salesTotal, salesCount: new Set(saleLines.map((row) => row.saleId)).size }, table: "Net sales by product" },
      returns: { rows: returnRows.slice(0, 500), totals: { rows: returnRows.length, qty: sum(returnRows, (row) => row.qty), amount: returnsTotal }, table: "Returns linked to original sales" },
      margin: { rows: margin.slice(0, 500), totals: { rows: margin.length, withCosting: costed.length, skipped: margin.length - costed.length, netRevenue: costedRevenue, cogs: sum(costed, (row) => row.cogs ?? 0), profit: grossMargin, marginPct: costedRevenue > 0 ? round2(grossMargin / costedRevenue * 100) : 0 }, method: "Weighted average of opening stock and purchase receipts through the end date. Returns reduce sales quantities and revenue.", table: "Gross margin by product" },
    };
    const details = allSaleLines.filter((line) => line.productId === drillId && (!productId || line.productId === productId));
    const result = drill === "sales"
      ? { rows: details.slice(0, 500), totals: { rows: details.length, qty: sum(details, (row) => row.netQty), amount: sum(details, (row) => row.netAmount) }, table: "Sale lines for this product" }
      : drill === "margin-cost" ? await marginDrill()
      : drill === "movement-product" || report === "stock-movement" ? await stockMovement()
      : reportsByKey[report as keyof typeof reportsByKey];

    return NextResponse.json({
      report, filters: { from, to, store, category, productId, drill }, ...result,
      summary: { products: new Set(stock.map((row) => row.productId)).size, stockValue, lowStock: low.length, salesTotal, returnsTotal, grossMargin },
      options: {
        stores: optionStores.map((row) => String(row.store)),
        categories: [...new Set(optionProducts.map((row) => String(row.category ?? "")).filter(Boolean))].sort(),
        products: optionProducts.map((row) => ({ id: Number(row.id), name: String(row.name), barcode: String(row.barcode ?? ""), category: String(row.category ?? "") })),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("stock-sales-reports GET failed", err);
    return NextResponse.json({ error: "The report could not be generated." }, { status: 500 });
  }
}
