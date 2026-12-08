import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { schoolReportDates } from "@/lib/report-format";

/**
 * Stock & Inventory > Products & Stock (PRD).
 *
 *   "SKU/barcode*, name*, category*, unit*, cost, selling price*,
 *    opening stock, store*, reorder level aur supplier. Add > initial
 *    stock movement record > Save. Subsequent receive/issue/transfer/
 *    adjustment mein quantity, date, reason/reference required. Stock
 *    quantity direct edit na ho; damaged stock separate adjustment."
 *
 * Contract:
 *  - pos_stock_levels is the canonical per (product, store) stock book.
 *    pos_products.stock_qty remains the home-store mirror the POS row
 *    lock uses; both are updated inside one transaction.
 *  - Stock NEVER changes outside the movement ledger: every change is a
 *    movement row (Opening / Receive / Issue / Transfer / Adjustment)
 *    with quantity, date, reason and reference. There is no direct
 *    edit endpoint and no delete - the ledger is append-only.
 *  - Damaged stock is only an Adjustment with direction "-", never a
 *    plain issue, so write-offs stay separable in reports.
 *  - Issue / Transfer / Adjustment(-) cannot push a store negative.
 */

type LevelRow = { store: string; qty: number };

const MOVEMENT_TYPES = ["Receive", "Issue", "Transfer", "Adjustment"] as const;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const productId = Number(url.searchParams.get("productId")) || 0;

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const products = (await q(
      `SELECT p.id, p.barcode, p.name, p.category, p.unit, p.cost_price, p.selling_price,
              p.stock_qty, p.campus, p.reorder_level, p.supplier, p.is_active
         FROM pos_products p
        ORDER BY p.name`,
    )) as Record<string, unknown>[];
    const levels = (await q(
      "SELECT product_id, store, qty FROM pos_stock_levels ORDER BY store",
    )) as { product_id: number; store: string; qty: number }[];
    const movements = (await q(
      `SELECT id, movement_no, product_id, product_name, barcode, movement_type, signed_qty,
              store_from, store_to, unit_cost, DATE_FORMAT(movement_date, '%Y-%m-%d') AS movement_date,
              reason, reference, created_by, is_demo
         FROM pos_stock_movements
        ${productId ? "WHERE product_id = ?" : ""}
        ORDER BY movement_date DESC, id DESC
        LIMIT 200`,
      productId ? [productId] : [],
    )) as Record<string, unknown>[];

    const levelsByProduct = new Map<number, LevelRow[]>();
    for (const l of levels) {
      const list = levelsByProduct.get(Number(l.product_id)) ?? [];
      list.push({ store: l.store, qty: Number(l.qty) });
      levelsByProduct.set(Number(l.product_id), list);
    }

    return NextResponse.json({
      products: products.map((p) => {
        const store = String(p.campus || "Main Campus");
        const levels = levelsByProduct.get(Number(p.id)) ?? [];
        const home = levels.find((level) => level.store === store);
        return {
          id: Number(p.id),
          barcode: String(p.barcode),
          name: String(p.name),
          category: String(p.category),
          unit: String(p.unit || "pcs"),
          costPrice: Number(p.cost_price) || 0,
          sellingPrice: Number(p.selling_price) || 0,
          stockQty: home?.qty ?? (Number(p.stock_qty) || 0),
          store,
          reorderLevel: Number(p.reorder_level) || 0,
          supplier: String(p.supplier || ""),
          isActive: Number(p.is_active) === 1,
          levels: home ? levels : [...levels, { store, qty: Number(p.stock_qty) || 0 }],
        };
      }),
      movements: movements.map((m) => ({
        id: Number(m.id),
        movementNo: String(m.movement_no),
        productId: Number(m.product_id),
        productName: String(m.product_name),
        barcode: String(m.barcode),
        type: String(m.movement_type),
        qty: Number(m.signed_qty),
        storeFrom: String(m.store_from || ""),
        storeTo: String(m.store_to || ""),
        unitCost: Number(m.unit_cost) || 0,
        date: String(m.movement_date).slice(0, 10),
        reason: String(m.reason || ""),
        reference: String(m.reference || ""),
        createdBy: String(m.created_by || ""),
        isDemo: Number(m.is_demo) === 1,
      })),
      options: {
        stores: ((await q("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name")) as { name: string }[]).map(
          (c) => c.name,
        ),
        categories: ((await q("SELECT name FROM pos_categories WHERE is_active = 1 ORDER BY name")) as { name: string }[]).map(
          (c) => c.name,
        ),
        units: ["pcs", "box", "pack", "dozen", "kg", "litre", "set"],
      },
    });
  } catch (err) {
    console.error("products stock GET failed", err);
    return NextResponse.json({ error: "The stock register could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind !== "save-product" && kind !== "movement") {
      return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      /* ---------------- new product + initial Opening movement ---------------- */
      if (kind === "save-product") {
        const barcode = text(body.barcode, 40).trim();
        const name = text(body.name, 120).trim();
        const category = text(body.category, 60).trim();
        const unit = text(body.unit, 20).trim() || "pcs";
        const cost = Number(body.costPrice ?? 0);
        const price = Number(body.sellingPrice);
        const costPrice = round2(cost);
        const sellingPrice = round2(price);
        const openingStock = Number(body.openingStock ?? 0);
        const storeName = text(body.store, 100).trim();
        const reorderLevel = Number(body.reorderLevel ?? 0);
        const supplier = text(body.supplier, 120).trim();

        if (!barcode) return json400("The SKU/barcode is required.");
        if (!name) return json400("The product name is required.");
        if (!category) return json400("The category is required.");
        if (!unit) return json400("The unit is required.");
        if (!storeName) return json400("The store is required.");
        if ((typeof body.sellingPrice !== "number" && !text(body.sellingPrice)) || !validPrice(price)) return json400("Enter a valid selling price.");
        if (!validPrice(cost)) return json400("Enter a valid cost.");
        if (!validQuantity(openingStock, 0) || !validQuantity(reorderLevel, 0)) return json400("Enter whole numbers for opening stock and reorder level.");

        const [stores] = await connection.query("SELECT name FROM campuses WHERE name = ? AND status = 'Active'", [storeName]);
        const store = (stores as { name: string }[])[0]?.name;
        if (!store) return json400("Choose an active store.");

        const [categoryRows] = await connection.query("SELECT name FROM pos_categories WHERE name = ? AND is_active = 1 FOR UPDATE", [category]);
        const activeCategory = (categoryRows as { name: string }[])[0];
        if (!activeCategory) {
          await connection.rollback();
          return NextResponse.json({ error: "Choose an active category before saving this product." }, { status: 409 });
        }

        const [dupRows] = await connection.query("SELECT id FROM pos_products WHERE barcode = ?", [barcode]);
        if ((dupRows as unknown[]).length) {
          await connection.rollback();
          return NextResponse.json({ error: `A product with barcode ${barcode} already exists.` }, { status: 409 });
        }

        const [prodResult] = await connection.query(
          `INSERT INTO pos_products (barcode, name, category, unit, cost_price, selling_price, stock_qty, campus, reorder_level, supplier)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [barcode, name, activeCategory.name, unit, costPrice, sellingPrice, openingStock, store, reorderLevel, supplier],
        );
        const productId = Number((prodResult as { insertId: number }).insertId);

        await connection.query("INSERT INTO pos_stock_levels (product_id, store, qty) VALUES (?, ?, ?)", [
          productId,
          store,
          openingStock,
        ]);

        const movementNo = await nextMovementNo(connection);
        await connection.query(
          `INSERT INTO pos_stock_movements
             (movement_no, product_id, product_name, barcode, movement_type, signed_qty, store_from, store_to, unit_cost, movement_date, reason, reference, created_by, is_demo)
           VALUES (?, ?, ?, ?, 'Opening', ?, '', ?, ?, CURDATE(), 'Initial stock on record', ?, ?, 0)`,
          [movementNo, productId, name, barcode, openingStock, store, costPrice, text(body.reference, 80).trim() || `ADD-${movementNo}`, actor],
        );

        await connection.commit();
        return NextResponse.json({
          message: `${name} saved at ${store} with opening stock ${openingStock} (Movement ${movementNo}).`,
          id: productId,
          movementNo,
        });
      }

      /* ---------------- subsequent movement ---------------- */
      const productId = Number(body.productId) || 0;
      const type = text(body.type, 20).trim();
      const qty = Number(body.qty);
      const date = text(body.date, 40);
      const damaged = body.damaged === true;
      const reason = text(body.reason, damaged ? 246 : 255).trim();
      const reference = text(body.reference, 80).trim();
      const unitCost = Number(body.unitCost ?? 0);
      let direction = text(body.adjustDirection, 2).trim() || "-";
      let storeFrom = text(body.storeFrom, 100).trim();
      let storeTo = text(body.storeTo, 100).trim();

      if (!MOVEMENT_TYPES.includes(type as (typeof MOVEMENT_TYPES)[number])) {
        return json400("The movement type must be Receive, Issue, Transfer or Adjustment.");
      }
      if (!Number.isSafeInteger(productId) || productId < 1) return json400("Choose the product.");
      if (!validQuantity(qty, 1)) return json400("Quantity must be a whole number greater than zero.");
      if (!date || !schoolReportDates(date, date)) return json400("A valid movement date is required.");
      if (!reference) return json400("A reference (GRN/challan/authorisation no.) is required.");
      if (!reason) return json400("A reason is required.");
      if (type === "Receive" && !validPrice(unitCost)) return json400("Enter a valid receive unit cost.");

      /* damaged stock: separate negative adjustment, never a plain issue */
      if (damaged) {
        if (type !== "Adjustment") return json400("Damaged stock is recorded as an Adjustment, not an issue/receive.");
        direction = "-";
      }

      const [prodRows] = await connection.query("SELECT id, name, barcode, stock_qty, campus FROM pos_products WHERE id = ? FOR UPDATE", [productId]);
      const product = (prodRows as { id: number; name: string; barcode: string; stock_qty: number; campus: string }[])[0];
      if (!product) {
        await connection.rollback();
        return NextResponse.json({ error: "That product no longer exists." }, { status: 404 });
      }
      const homeStore = product.campus || "Main Campus";

      const [levelRows] = await connection.query("SELECT store, qty FROM pos_stock_levels WHERE product_id = ? FOR UPDATE", [productId]);
      const levels = new Map((levelRows as LevelRow[]).map((level) => [level.store, Number(level.qty)]));
      const [storeRows] = await connection.query("SELECT name FROM campuses WHERE status = 'Active'");
      const activeStores = new Map((storeRows as { name: string }[]).map(({ name }) => [name.toLowerCase(), name]));
      const existingStores = new Map([...levels.keys(), homeStore].map((name) => [name.toLowerCase(), name]));
      const sourceStore = existingStores.get(storeFrom.toLowerCase());
      const destinationStore = activeStores.get((storeTo || homeStore).toLowerCase());

      let signedQty: number;
      if (type === "Receive") {
        storeFrom = "";
        if (!destinationStore) return json400("Choose an active receiving store.");
        storeTo = destinationStore;
        signedQty = qty;
      } else if (type === "Issue") {
        storeTo = "";
        if (!sourceStore) return json400("Choose a store that holds this product.");
        storeFrom = sourceStore;
        signedQty = -qty;
      } else if (type === "Transfer") {
        if (!sourceStore || !storeTo || !destinationStore) return json400("Choose a source store and an active destination.");
        storeFrom = sourceStore;
        storeTo = destinationStore;
        if (storeFrom === storeTo) return json400("Transfer needs two different stores.");
        signedQty = qty;
      } else {
        storeFrom = "";
        storeTo = destinationStore ?? existingStores.get((storeTo || homeStore).toLowerCase()) ?? "";
        if (!storeTo) return json400("Choose a store for the adjustment.");
        signedQty = direction === "-" ? -qty : qty;
        if (direction !== "-" && direction !== "+") return json400("The adjustment direction must be + or -.");
      }

      const decStores: string[] = [];
      const incStores: string[] = [];
      if (type === "Receive" || (type === "Adjustment" && direction === "+")) incStores.push(storeTo);
      if (type === "Issue") decStores.push(storeFrom);
      if (type === "Adjustment" && direction === "-") decStores.push(storeTo);
      if (type === "Transfer") {
        decStores.push(storeFrom);
        incStores.push(storeTo);
      }

      for (const store of new Set([...decStores, ...incStores])) {
        if (levels.has(store)) continue;
        const opening = store === homeStore ? Number(product.stock_qty) || 0 : 0;
        await connection.query("INSERT INTO pos_stock_levels (product_id, store, qty) VALUES (?, ?, ?)", [productId, store, opening]);
        levels.set(store, opening);
      }
      for (const store of decStores) {
        const have = levels.get(store) ?? 0;
        if (have < qty) {
          await connection.rollback();
          return NextResponse.json(
            { error: `Insufficient stock at ${store}: have ${have}, need ${qty}. Use a Receive first.` },
            { status: 409 },
          );
        }
        await connection.query("UPDATE pos_stock_levels SET qty = qty - ? WHERE product_id = ? AND store = ?", [
          qty,
          productId,
          store,
        ]);
      }
      for (const store of incStores) {
        if (!validQuantity((levels.get(store) ?? 0) + qty, 0)) {
          return json400("The resulting store quantity is too large.");
        }
        await connection.query("UPDATE pos_stock_levels SET qty = qty + ? WHERE product_id = ? AND store = ?", [
          qty,
          productId,
          store,
        ]);
      }

      /* keep the POS home-store mirror in step */
      const homeStoresTouched = [...decStores, ...incStores].filter((s) => s === homeStore);
      if (homeStoresTouched.length) {
        const [homeRows] = await connection.query(
          "SELECT COALESCE((SELECT SUM(qty) FROM pos_stock_levels WHERE product_id = ? AND store = ?), 0) q",
          [productId, homeStore],
        );
        const homeQty = Number((homeRows as { q: number }[])[0]?.q ?? 0);
        await connection.query("UPDATE pos_products SET stock_qty = ? WHERE id = ?", [homeQty, productId]);
      }

      const movementNo = await nextMovementNo(connection);
      await connection.query(
        `INSERT INTO pos_stock_movements
           (movement_no, product_id, product_name, barcode, movement_type, signed_qty, store_from, store_to, unit_cost, movement_date, reason, reference, created_by, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [
          movementNo,
          productId,
          product.name,
          product.barcode,
          type,
          signedQty,
          storeFrom,
          storeTo,
          type === "Receive" ? round2(unitCost) : 0,
          date,
          damaged ? `Damaged: ${reason}` : reason,
          reference,
          actor,
        ],
      );

      await connection.commit();
      const label =
        type === "Transfer"
          ? `Transfer ${qty} ${product.name}: ${storeFrom} → ${storeTo}`
          : type === "Adjustment"
            ? `Stock ${signedQty > 0 ? "increased" : damaged ? "damaged write-off" : "reduced"} ${qty} at ${storeTo}${storeFrom ? "" : ""}`
            : `${type} ${qty} ${signedQty > 0 ? "into" : "out of"} ${type === "Receive" ? storeTo : storeFrom}`;
      return NextResponse.json({ message: `${label} (Movement ${movementNo}).`, movementNo });
    } finally {
      await connection.rollback().catch(() => undefined);
      connection.release();
    }
  } catch (err) {
    console.error("products stock POST failed", err);
    return NextResponse.json({ error: "The stock action could not be completed." }, { status: 500 });
  }
}

function json400(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

const validPrice = (value: number) => Number.isFinite(value) && value >= 0 && value <= 9_999_999_999.99;
const validQuantity = (value: number, minimum: number) => Number.isInteger(value) && value >= minimum && value <= 2_147_483_647;

function round2(value: number) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

async function nextMovementNo(connection: { query: (sql: string, params?: unknown[]) => Promise<unknown[]> }) {
  const year = new Date().getFullYear();
  const [lastRows] = (await connection.query(
    "SELECT movement_no FROM pos_stock_movements WHERE movement_no LIKE ? ORDER BY id DESC LIMIT 1",
    [`MV-${year}-%`],
  )) as { movement_no: string }[][];
  const lastNo = String(lastRows[0]?.movement_no ?? "").match(/(\d+)$/)?.[1];
  return `MV-${year}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}
