"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowDown, ArrowLeftRight, ArrowUpRight, Boxes, ClipboardList, PackagePlus, RefreshCw, Search, Store, TriangleAlert, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { schoolReportDates } from "@/lib/report-format";
import shared from "./detailed-income-report-view.module.css";
import styles from "./products-stock-view.module.css";

type Level = { store: string; qty: number };
type Product = {
  id: number; barcode: string; name: string; category: string; unit: string; costPrice: number;
  sellingPrice: number; stockQty: number; store: string; reorderLevel: number; supplier: string;
  isActive: boolean; levels: Level[];
};
type Movement = {
  id: number; movementNo: string; productName: string; barcode: string; type: string; qty: number;
  storeFrom: string; storeTo: string; unitCost: number; date: string; reason: string; reference: string;
  createdBy: string; isDemo: boolean;
};
type Listing = { products: Product[]; movements: Movement[]; options: { stores: string[]; categories: string[]; units: string[] } };

const EMPTY_PRODUCT = {
  barcode: "", name: "", category: "", unit: "pcs", costPrice: "", sellingPrice: "",
  openingStock: "", store: "", reorderLevel: "", supplier: "", reference: "",
};
const EMPTY_MOVE = {
  productId: "", type: "Receive", qty: "", date: "", reason: "", reference: "", unitCost: "",
  storeFrom: "", storeTo: "", adjustDirection: "-", damaged: false,
};
const movementLabels = { Receive: "Receive", Issue: "Issue", Transfer: "Transfer", Adjustment: "Adjustment" };
const money = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const endpoint = "/api/inventory/products-stock";
const maxQty = 2_147_483_647;
const maxPrice = 9_999_999_999.99;
const fallBackOptions = { stores: [], categories: [], units: ["pcs"] };

async function api<T>(params = "", body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + params, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The stock request could not be completed.");
  return data as T;
}

export default function ProductsStockView({ page }: { page: PageSpec }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [storeFilter, setStoreFilter] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [movementFilter, setMovementFilter] = useState("");
  const [filtered, setFiltered] = useState<{ id: string; rows: Movement[] } | null>(null);
  const [ledgerError, setLedgerError] = useState("");
  const [dialogMode, setDialogMode] = useState<"product" | "movement">("product");
  const [product, setProduct] = useState(EMPTY_PRODUCT);
  const [move, setMove] = useState(EMPTY_MOVE);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const ledger = useRef<HTMLElement>(null);
  const posting = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      setListing(await api<Listing>("", undefined, signal));
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "Could not load the stock register.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Fetch the register when the page mounts.
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!movementFilter || !listing) return;
    const controller = new AbortController();
    void api<Listing>("?productId=" + encodeURIComponent(movementFilter), undefined, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setFiltered({ id: movementFilter, rows: result.movements }); })
      .catch((err) => { if (!controller.signal.aborted) setLedgerError(err instanceof Error ? err.message : "Could not load movements."); });
    return () => controller.abort();
  }, [listing, movementFilter]);

  const options = listing?.options ?? fallBackOptions;
  const products = listing?.products ?? [];
  const moves = movementFilter ? (filtered?.id === movementFilter ? filtered.rows : []) : listing?.movements ?? [];
  const productLevels = (row: Product) => storeFilter ? row.levels.filter((level) => level.store === storeFilter) : row.levels;
  const isLow = (row: Product, levels = row.levels) => row.isActive && row.reorderLevel > 0 && levels.some(({ qty }) => qty <= row.reorderLevel);
  const catalogStores = [...new Set([...options.stores, ...products.flatMap((row) => row.levels.map((level) => level.store))])];
  const term = query.trim().toLowerCase();
  const visible = products.filter((row) => (!storeFilter || productLevels(row).length) &&
    (!lowOnly || isLow(row, productLevels(row))) &&
    [row.name, row.barcode, row.category, row.supplier].some((value) => value.toLowerCase().includes(term)));
  const selected = products.find((row) => String(row.id) === move.productId);
  const isTransfer = move.type === "Transfer";
  const isIssue = move.type === "Issue";
  const isAdjust = move.type === "Adjustment";
  const isReceive = move.type === "Receive";
  const needsFrom = isIssue || isTransfer;
  const subtracts = needsFrom || (isAdjust && (move.damaged || move.adjustDirection === "-"));
  const fromOptions = selected?.levels.map(({ store }) => store) ?? [];
  const toOptions = isAdjust
    ? [...new Set([...options.stores, ...fromOptions])]
    : options.stores.filter((store) => !isTransfer || store !== move.storeFrom);
  const activeStore = move.storeTo || (!isTransfer && selected && toOptions.includes(selected.store) ? selected.store : "");
  const debitedStore = needsFrom ? move.storeFrom : activeStore;
  const available = selected?.levels.find(({ store }) => store === debitedStore)?.qty ?? 0;
  const overStock = subtracts && Boolean(debitedStore) && Number(move.qty) > available;
  const productDialog = dialogMode === "product";

  function openProduct() {
    setDialogMode("product");
    setProduct({ ...EMPTY_PRODUCT, store: options.stores[0] ?? "" });
    setFormError("");
    dialog.current?.showModal();
  }

  function openMovement(row?: Product) {
    setDialogMode("movement");
    setMove({ ...EMPTY_MOVE, productId: row ? String(row.id) : "", date: schoolReportDates()?.toDate ?? "" });
    setFormError("");
    dialog.current?.showModal();
  }

  function filterLedger(id: string) {
    setLedgerError("");
    if (id !== movementFilter) setFiltered(null);
    setMovementFilter(id);
  }

  function showLedger(row: Product) {
    filterLedger(String(row.id));
    ledger.current?.focus({ preventScroll: true });
    ledger.current?.scrollIntoView({ block: "start" });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (posting.current || overStock && !productDialog) return;
    posting.current = true;
    setSaving(true);
    setFormError("");
    try {
      const data = await api<{ message: string }>("", productDialog ? { kind: "save-product", ...product } : {
        kind: "movement", ...move, storeTo: isIssue ? "" : activeStore,
      });
      setNotice(data.message);
      setLedgerError("");
      dialog.current?.close();
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save the stock change.");
    } finally {
      posting.current = false;
      setSaving(false);
    }
  }

  const productText = (key: keyof typeof EMPTY_PRODUCT, label: string, maxLength: number, required = false) => (
    <label>{label}<input required={required} maxLength={maxLength} value={product[key]} onChange={(event) => setProduct({ ...product, [key]: event.target.value })} /></label>
  );
  const productNumber = (key: keyof typeof EMPTY_PRODUCT, label: string, currency = false, required = false) => (
    <label>{label}<input required={required} type="number" min={0} max={currency ? maxPrice : maxQty} step={currency ? ".01" : "1"}
      placeholder={currency ? "0.00" : "0"} value={product[key]} onInput={(event) => {
        const value = event.currentTarget.value;
        setProduct((current) => ({ ...current, [key]: value }));
      }} /></label>
  );

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><Boxes size={16} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Track what’s in each store, add products, and record every stock movement.</p>
          <div className={shared.actions}>
            <button className={shared.jump} type="button" disabled={loading || saving || !listing} onClick={openProduct}><PackagePlus size={16} />Add product</button>
            <button className={shared.export} type="button" disabled={loading || saving || !products.length} onClick={() => openMovement()}><ArrowLeftRight size={15} />Record movement</button>
            <button className={shared.export} type="button" disabled={loading || saving} onClick={() => { setLedgerError(""); void load(); }}><RefreshCw size={15} />Refresh</button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}>
          <span className={shared.heroIcon}><Store size={18} /></span>
          <div><p>Inventory across stores</p><strong>{listing ? options.stores.length + " active stores" : "—"}</strong>
            <Link href="/inventory/manage-categories">Manage categories <ArrowUpRight size={14} /></Link></div>
        </div>
      </header>

      <section className={shared.metrics} aria-label="Stock summary" aria-busy={loading}>
        {[
          { label: "Products", value: products.length, icon: Boxes, tone: shared.blue },
          { label: "Active stores", value: options.stores.length, icon: Store, tone: shared.teal },
          { label: "Products to reorder", value: products.filter((row) => isLow(row)).length, icon: TriangleAlert, tone: shared.amber },
          { label: "Recent movements", value: listing?.movements.length, icon: ClipboardList, tone: shared.violet },
        ].map(({ label, value, icon: Icon, tone }) => (
          <article className={shared.metric + " " + tone} key={label}><div><span><Icon size={16} /></span><h2>{label}</h2></div><p><strong>{listing ? value : "—"}</strong></p></article>
        ))}
      </section>

      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}

      <section className={shared.transactions} aria-labelledby="stock-products">
        <div className={shared.tableHeading}>
          <div><h2 id="stock-products">Product register</h2><p>{visible.length} of {products.length} products</p></div>
          <a href="#stock-ledger" className={shared.receiptButton}><ArrowDown size={14} />Movement ledger</a>
        </div>
        <div className={styles.toolbar}>
          <label className={styles.search}><Search size={16} /><span className={shared.srOnly}>Search products</span><input type="search" value={query} placeholder="Name, barcode, category or supplier" onChange={(event) => setQuery(event.target.value)} /></label>
          <label className={styles.inline}>Store <select value={storeFilter} onChange={(event) => setStoreFilter(event.target.value)}>
            <option value="">All stores</option>{catalogStores.map((store) => <option key={store}>{store}</option>)}
          </select></label>
          <label className={styles.check}><input type="checkbox" checked={lowOnly} onChange={(event) => setLowOnly(event.target.checked)} />Reorder only</label>
        </div>
        {visible.length ? (
          <div className={shared.tableWrap} role="region" aria-label="Product stock table" tabIndex={0}>
            <table className={shared.table + " " + styles.products}>
              <thead><tr><th scope="col">Product</th><th scope="col">Cost / Price (PKR)</th><th scope="col">Stock by store</th><th scope="col">Reorder level</th><th scope="col">Actions</th></tr></thead>
              <tbody>{visible.map((row) => {
                const levels = productLevels(row);
                return <tr key={row.id}>
                  <td><strong>{row.name}</strong>{!row.isActive && <span className={styles.inactive}>Inactive</span>}<small>{[row.barcode, row.category, row.unit].filter(Boolean).join(" · ")}</small>{row.supplier && <small>{row.supplier}</small>}</td>
                  <td><span>{money.format(row.costPrice)} / <strong>{money.format(row.sellingPrice)}</strong></span></td>
                  <td><div className={styles.levels}>{levels.map((level) => <span className={styles.level} data-low={isLow(row, [level])} key={level.store}>{level.store} <b>{level.qty}</b></span>)}</div>
                    <small>{storeFilter ? "At selected store" : "Total across stores"} · {levels.reduce((sum, level) => sum + level.qty, 0)} {row.unit}</small></td>
                  <td>{row.reorderLevel || "—"}{isLow(row, levels) && <small className={styles.reorder}>Reorder</small>}</td>
                  <td><div className={styles.actions}>
                    <button className={shared.receiptButton} disabled={loading || saving} type="button" onClick={() => openMovement(row)}>Move stock</button>
                    <button className={shared.receiptButton} type="button" onClick={() => showLedger(row)}>History</button>
                  </div></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        ) : <p className={shared.empty}>{loading ? "Loading products…" : "No products match these filters."}</p>}
      </section>

      <section className={shared.transactions} id="stock-ledger" tabIndex={-1} ref={ledger} aria-labelledby="stock-ledger-heading">
        <div className={shared.tableHeading}>
          <div><h2 id="stock-ledger-heading">Stock movement ledger</h2><p>Up to 200 entries for the selected scope · Includes POS sales and returns</p></div>
          <label className={styles.inline}>Filter product <select value={movementFilter} onChange={(event) => filterLedger(event.target.value)}>
            <option value="">All products</option>{products.map((row) => <option key={row.id} value={String(row.id)}>{row.name} · {row.barcode}</option>)}
          </select></label>
        </div>
        {ledgerError && <p className={styles.error} role="alert">{ledgerError}</p>}
        {moves.length ? <div className={shared.tableWrap} role="region" aria-label="Stock movements table" tabIndex={0}>
          <table className={shared.table + " " + styles.ledger}>
            <thead><tr><th scope="col">Movement</th><th scope="col">Product</th><th scope="col">Type</th><th scope="col">Qty</th><th scope="col">Stores</th><th scope="col">Reason / Reference</th><th scope="col">By</th></tr></thead>
            <tbody>{moves.map((row) => <tr key={row.id}>
              <td><strong>{row.movementNo}</strong><small>{row.date}{row.isDemo ? " · Sample" : ""}</small></td>
              <td><strong>{row.productName}</strong><small>{row.barcode}</small></td>
              <td><span className={styles.movementType} data-type={row.type}>{row.type}</span></td>
              <td>{row.type === "Transfer" || row.qty <= 0 ? row.qty : "+" + row.qty}{row.unitCost > 0 && <small>PKR {money.format(row.unitCost)} / unit</small>}</td>
              <td>{[row.storeFrom, row.storeTo].filter(Boolean).join(" → ") || "—"}</td>
              <td>{row.reason}<small>{row.reference}</small></td><td>{row.createdBy || "—"}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p className={shared.empty}>{loading || (movementFilter && filtered?.id !== movementFilter && !ledgerError) ? "Loading movements…" : ledgerError ? "Movement history is unavailable." : "No stock movements for this selection."}</p>}
      </section>

      <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="stock-dialog-title" onCancel={(event) => { if (saving) event.preventDefault(); }}>
        <header className={shared.dialogHead}>
          <h2 id="stock-dialog-title">{productDialog ? "Add product" : "Record stock movement"}</h2>
          <button className={styles.close} disabled={saving} type="button" aria-label="Close" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <form onSubmit={submit}>
          <fieldset className={styles.fields} disabled={saving}>
            {productDialog ? <>
              <p className={styles.full}>Saving records the product and its opening stock in the ledger.</p>
              {productText("barcode", "SKU / Barcode", 40, true)}{productText("name", "Name", 120, true)}
              <label>Category<select required value={product.category} onChange={(event) => setProduct({ ...product, category: event.target.value })}>
                <option value="">Choose an active category</option>{options.categories.map((category) => <option key={category}>{category}</option>)}
              </select></label>
              <label>Unit<select required value={product.unit} onChange={(event) => setProduct({ ...product, unit: event.target.value })}>{options.units.map((unit) => <option key={unit}>{unit}</option>)}</select></label>
              {productNumber("costPrice", "Cost (PKR)", true)}{productNumber("sellingPrice", "Selling price (PKR)", true, true)}
              {productNumber("openingStock", "Opening stock")}
              <label>Store<select required value={product.store} onChange={(event) => setProduct({ ...product, store: event.target.value })}>
                <option value="">Choose a store</option>{options.stores.map((store) => <option key={store}>{store}</option>)}
              </select></label>
              {productNumber("reorderLevel", "Reorder level")}{productText("supplier", "Supplier", 120)}{productText("reference", "Opening reference", 80)}
            </> : <>
              <label>Product<select required value={move.productId} onChange={(event) => setMove({ ...move, productId: event.target.value, storeFrom: "", storeTo: "", qty: "" })}>
                <option value="">Choose a product</option>{products.map((row) => <option key={row.id} value={String(row.id)}>{row.name} · {row.barcode}</option>)}
              </select></label>
              <label>Movement type<select value={move.type} onChange={(event) => setMove({ ...move, type: event.target.value, storeFrom: "", storeTo: "", damaged: false })}>
                {Object.entries(movementLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>
              <label>Quantity<input required type="number" min={1} max={subtracts && debitedStore ? available : maxQty} step={1} value={move.qty} onInput={(event) => setMove({ ...move, qty: event.currentTarget.value })} /></label>
              <label>Movement date<input required type="date" min="1000-01-01" max="9999-12-31" value={move.date} onInput={(event) => setMove({ ...move, date: event.currentTarget.value })} /></label>
              {needsFrom && <label>From store<select required value={move.storeFrom} onChange={(event) => {
                const storeFrom = event.target.value;
                setMove({ ...move, storeFrom, storeTo: storeFrom === move.storeTo ? "" : move.storeTo });
              }}><option value="">Choose a source</option>{fromOptions.map((store) => <option key={store}>{store}</option>)}</select></label>}
              {!isIssue && <label>{isAdjust ? "Adjustment store" : "To store"}<select required value={activeStore} onChange={(event) => setMove({ ...move, storeTo: event.target.value })}>
                <option value="">Choose a store</option>{toOptions.map((store) => <option key={store}>{store}</option>)}
              </select></label>}
              {isReceive && <label>Unit cost (PKR, optional)<input type="number" min={0} max={maxPrice} step=".01" value={move.unitCost} onInput={(event) => setMove({ ...move, unitCost: event.currentTarget.value })} /></label>}
              {isAdjust && <>
                <label>Adjustment direction<select value={move.damaged ? "-" : move.adjustDirection} disabled={move.damaged} onChange={(event) => setMove({ ...move, adjustDirection: event.target.value })}>
                  <option value="-">Decrease stock</option><option value="+">Increase stock</option>
                </select></label>
                <label className={styles.check}><input type="checkbox" checked={move.damaged} onChange={(event) => setMove({ ...move, damaged: event.target.checked })} />Write off damaged stock</label>
              </>}
              <label>Reference<input required maxLength={80} value={move.reference} onChange={(event) => setMove({ ...move, reference: event.target.value })} /></label>
              <label className={styles.full}>Reason<input required maxLength={move.damaged ? 246 : 255} value={move.reason} onChange={(event) => setMove({ ...move, reason: event.target.value })} /></label>
              {subtracts && debitedStore && <p className={styles.full}>Available at {debitedStore} · {available} {selected?.unit}</p>}
              {overStock && <p className={styles.error + " " + styles.full} role="alert">Quantity exceeds the available stock.</p>}
            </>}
            {formError && <p className={styles.error + " " + styles.full} role="alert">{formError}</p>}
          </fieldset>
          <footer className={styles.dialogFoot}>
            <button className={shared.receiptButton} disabled={saving} type="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button className={shared.generate} disabled={saving || (!productDialog && overStock)} type="submit">{saving ? "Saving…" : productDialog ? "Save product" : "Record " + move.type.toLowerCase()}</button>
          </footer>
        </form>
      </dialog>
    </section>
  );
}
