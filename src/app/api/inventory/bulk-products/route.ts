import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { IMPORT_UNITS, MAX_IMPORT_ROWS, reviewProductImport, skuKey, type ImportInput } from "@/lib/product-import";

/**
 * Stock & Inventory > Add Bulk Products (PRD).
 *
 *   "Template > SKU/name/category/unit/price/stock/store columns fill >
 *    upload/map > duplicate and numeric validation > preview > import.
 *    Existing SKU update ya skip explicit mode ho; repeated import
 *    opening stock dobara add na kare."
 *
 * Contract:
 *  - One transaction; every row is re-validated server-side, so a bad
 *    preview cannot become bad data.
 *  - New SKU -> product + stock-level row + ONE Opening movement for
 *    the file's stock number. The Opening movement is the only place
 *    the file's stock value enters the stock book.
 *  - Existing SKU + skip mode -> row is reported and untouched.
 *  - Existing SKU + update mode -> ONLY attributes (name, category,
 *    unit, cost, price, reorder level, supplier) are updated; stock is
 *    NEVER touched by an import, so a repeated import can never double
 *    the opening stock. Stock changes go through the movement form.
 *  - Duplicates inside one file (same SKU twice) are rejected up front.
 */

type Rejection = { row: number; sku: string; error: string };

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const q = (sql: string) => db.query(sql).then(([r]) => r);
    const stores = (await q("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name")) as { name: string }[];
    const categories = (await q("SELECT name FROM pos_categories WHERE is_active = 1 ORDER BY name")) as { name: string }[];
    const existingProducts = (await q("SELECT barcode AS sku, category FROM pos_products")) as { sku: string; category: string }[];
    const legacyUnits = (await q("SELECT DISTINCT unit FROM pos_products")) as { unit: string }[];
    return NextResponse.json({
      stores: stores.map((s) => s.name),
      categories: categories.map((c) => c.name),
      existingSkus: existingProducts.map(({ sku }) => sku),
      existingProducts,
      units: [...new Set([...IMPORT_UNITS, ...legacyUnits.map(({ unit }) => unit)])],
    });
  } catch (err) {
    console.error("bulk products GET failed", err);
    return NextResponse.json({ error: "The import template options could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { kind?: string; mode?: string; rows?: ImportInput[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (body?.kind !== "import") {
    return NextResponse.json({ error: `Unknown request kind "${body?.kind}".` }, { status: 400 });
  }

  const mode = body.mode === "update" ? "update" : "skip";
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) return NextResponse.json({ error: "No rows to import." }, { status: 400 });
  if (rows.length > MAX_IMPORT_ROWS) return NextResponse.json({ error: "Maximum " + MAX_IMPORT_ROWS + " rows per import." }, { status: 400 });

  const actor = user.name || user.email || "office";

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      const [storeRows] = await connection.query("SELECT name FROM campuses WHERE status = 'Active'");
      const [categoryRows] = await connection.query("SELECT name FROM pos_categories WHERE is_active = 1 ORDER BY id FOR UPDATE");
      const [unitRows] = await connection.query("SELECT DISTINCT unit FROM pos_products");
      const skuList = rows.map((row) => String(row?.sku ?? "").trim()).filter((sku) => sku.length > 0 && sku.length <= 40);
      let existing: { id: number; sku: string; category: string }[] = [];
      if (skuList.length) {
        const [matches] = await connection.query("SELECT id, barcode AS sku, category FROM pos_products WHERE barcode IN (?) FOR UPDATE", [skuList]);
        existing = matches as typeof existing;
      }
      const existingBySku = new Map(existing.map(({ id, sku }) => [skuKey(sku), id]));
      const reviewed = reviewProductImport(rows, {
        stores: (storeRows as { name: string }[]).map(({ name }) => name),
        categories: (categoryRows as { name: string }[]).map(({ name }) => name),
        units: [...IMPORT_UNITS, ...(unitRows as { unit: string }[]).map(({ unit }) => unit)],
        existingProducts: existing,
      }, mode);
      const rejected: Rejection[] = [];

      /* apply */
      let imported = 0;
      let updated = 0;
      let skipped = 0;
      const details: { row: number; sku: string; action: string }[] = [];

      for (const item of reviewed) {
        if (item.status === "skip") {
          skipped++;
          details.push({ row: item.row, sku: item.input.sku, action: "Skipped existing SKU." });
          continue;
        }
        if (!item.values) {
          rejected.push({ row: item.row, sku: item.input.sku, error: item.note });
          continue;
        }
        const { sku, name, category, unit, store, supplier, cost, sellingPrice, stock, reorderLevel } = item.values;
        const productId = existingBySku.get(skuKey(sku));
        if (productId) {
          await connection.query(
            "UPDATE pos_products SET name = ?, category = ?, unit = ?, cost_price = ?, selling_price = ?, reorder_level = ?, supplier = ? WHERE id = ?",
            [name, category, unit, cost, sellingPrice, reorderLevel, supplier, productId],
          );
          updated++;
          details.push({ row: item.row, sku, action: "Updated product details." });
          continue;
        }

        const [prodResult] = await connection.query(
          `INSERT INTO pos_products (barcode, name, category, unit, cost_price, selling_price, stock_qty, campus, reorder_level, supplier)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [sku, name, category, unit, Number(cost), Number(sellingPrice), Number(stock), store, Number(reorderLevel), supplier],
        );
        const newProductId = Number((prodResult as { insertId: number }).insertId);
        await connection.query("INSERT INTO pos_stock_levels (product_id, store, qty) VALUES (?, ?, ?)", [
          newProductId,
          store,
          Number(stock),
        ]);
        const movementNo = await nextBulkMovementNo(connection);
        await connection.query(
          `INSERT INTO pos_stock_movements
             (movement_no, product_id, product_name, barcode, movement_type, signed_qty, store_from, store_to, unit_cost, movement_date, reason, reference, created_by, is_demo)
           VALUES (?, ?, ?, ?, 'Opening', ?, '', ?, ?, CURDATE(), 'Initial stock on record (bulk import)', ?, ?, 0)`,
          [movementNo, newProductId, name, sku, Number(stock), store, Number(cost), `BULK-${movementNo}`, actor],
        );
        imported += 1;
        details.push({ row: item.row, sku, action: `Imported with opening stock ${stock} at ${store} (${movementNo}).` });
      }

      await connection.commit();

      const parts = [`Imported ${imported}`];
      if (updated) parts.push(`Updated ${updated} (attributes only)`);
      if (skipped) parts.push(`Skipped ${skipped} existing SKU(s)`);
      if (rejected.length) parts.push(`Rejected ${rejected.length} invalid row(s)`);
      return NextResponse.json({ message: `${parts.join(" · ")}. Mode: ${mode}.`, imported, updated, skipped, rejected, details });
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  } catch (err) {
    if (["ER_DUP_ENTRY", "ER_LOCK_DEADLOCK"].includes((err as { code?: string }).code ?? "")) {
      return NextResponse.json({ error: "Inventory changed during import. Refresh the catalogue and review the file again." }, { status: 409 });
    }
    console.error("bulk products POST failed", err);
    return NextResponse.json({ error: "The bulk import could not be completed." }, { status: 500 });
  }
}

async function nextBulkMovementNo(connection: { query: (sql: string, params?: unknown[]) => Promise<unknown[]> }) {
  const year = new Date().getFullYear();
  const [lastRows] = (await connection.query(
    "SELECT movement_no FROM pos_stock_movements WHERE movement_no LIKE ? ORDER BY id DESC LIMIT 1",
    [`MV-${year}-%`],
  )) as { movement_no: string }[][];
  const lastNo = String(lastRows[0]?.movement_no ?? "").match(/(\d+)$/)?.[1];
  return `MV-${year}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}
