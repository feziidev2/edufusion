"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Archive, ArrowLeftRight, ArrowUpRight, CheckCircle2, Layers3, Package, Pencil, Plus, RefreshCw, Search, Tag, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./manage-categories-view.module.css";

type Category = { id: number; name: string; code: string; description: string; isActive: boolean; productCount: number; used: boolean };
type Product = { id: number; barcode: string; name: string; category: string; sellingPrice: number; stockQty: number; isActive: boolean };
type Listing = { categories: Category[]; products: Product[] };
type Action = { kind: "create" | "move" } | { kind: "edit" | "status"; category: Category };
const EMPTY = { name: "", code: "", description: "" };
const endpoint = "/api/inventory/categories";
const price = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function request<T>(body?: object, signal?: AbortSignal) {
  const response = await fetch(endpoint, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

export default function ManageCategoriesView({ page }: { page: PageSpec }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("All");
  const [productCategory, setProductCategory] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const productsSection = useRef<HTMLElement>(null);
  const posting = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      setListing(await request<Listing>(undefined, signal));
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : "Could not load categories.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the catalogue on mount.
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const categories = listing?.categories ?? [];
  const products = listing?.products ?? [];
  const selected = categories.find((row) => String(row.id) === productCategory);
  const categoryName = selected?.name;
  const displayProducts = categoryName ? products.filter((product) =>
    product.category.localeCompare(categoryName, "en", { sensitivity: "base" }) === 0,
  ) : products;
  const term = query.trim().toLowerCase();
  const matches = categories.filter((row) => (status === "All" || row.isActive === (status === "Active")) &&
    [row.name, row.code, row.description].some((value) => value.toLowerCase().includes(term)));
  const active = categories.filter((row) => row.isActive);
  const linked = categories.filter((row) => row.used);
  const sourceRow = linked.find((row) => row.name === source);
  const destinations = active.filter((row) => row.name !== source);
  const canMove = linked.some((row) => active.some((other) => row.id !== other.id));
  const editing = action?.kind === "edit" ? action.category : null;
  const statusRow = action?.kind === "status" ? action.category : null;
  const moving = action?.kind === "move";
  const dialogTitle = moving ? "Reassign products"
    : statusRow ? (statusRow.isActive ? "Archive " : "Reactivate ") + statusRow.name
    : editing ? "Edit " + editing.name : "New category";

  function open(next: Action, from = "") {
    setAction(next);
    if (next.kind === "edit") {
      const { name, code, description } = next.category;
      setForm({ name, code, description });
    } else {
      setForm(EMPTY);
    }
    setSource(from);
    setTarget("");
    setFormError("");
    dialog.current?.showModal();
  }

  function showProducts(row: Category) {
    setProductCategory(String(row.id));
    productsSection.current?.focus({ preventScroll: true });
    productsSection.current?.scrollIntoView({ block: "start" });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || posting.current) return;
    if (moving ? !source || !target : !statusRow && !form.name.trim()) return;
    posting.current = true;
    setSaving(true);
    setFormError("");
    try {
      const body = moving ? { kind: "reassign", fromCategory: source, toCategory: target }
        : statusRow ? { kind: "toggle", id: statusRow.id, isActive: !statusRow.isActive }
        : { kind: "save", id: editing?.id ?? 0, ...form };
      const data = await request<{ message: string }>(body);
      setNotice(data.message);
      if (action.kind === "create") {
        setQuery("");
        setStatus("All");
      }
      dialog.current?.close();
      await load();
    } catch (failure) {
      setFormError(failure instanceof Error ? failure.message : "Could not save this change.");
    } finally {
      posting.current = false;
      setSaving(false);
    }
  }

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><Layers3 size={16} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Organize the product catalogue and control which categories are available when adding stock.</p>
          <div className={shared.actions}>
            <button className={shared.jump} type="button" disabled={loading || saving} onClick={() => open({ kind: "create" })}><Plus size={16} />New category</button>
            <button className={shared.export} type="button" disabled={loading || saving} onClick={() => void load()}><RefreshCw size={15} />Refresh</button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}>
          <span className={shared.heroIcon}><Package size={19} /></span>
          <div><p>Inventory catalogue</p><strong>{listing ? active.length + " active categories" : "—"}</strong>
            <Link href="/inventory/products-and-stock">Products &amp; Stock <ArrowUpRight size={14} /></Link>
          </div>
        </div>
      </header>

      <section className={shared.metrics} aria-label="Category summary" aria-busy={loading}>
        {[
          { label: "Categories", value: categories.length, icon: Layers3, tone: shared.blue },
          { label: "Active", value: active.length, icon: CheckCircle2, tone: shared.teal },
          { label: "Archived", value: categories.length - active.length, icon: Archive, tone: shared.amber },
          { label: "Products", value: products.length, icon: Package, tone: shared.violet },
        ].map(({ label, value, icon: Icon, tone }) => (
          <article className={shared.metric + " " + tone} key={label}>
            <div><span><Icon size={16} /></span><h2>{label}</h2></div>
            <p><strong>{listing ? value : "—"}</strong></p>
          </article>
        ))}
      </section>

      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status"><CheckCircle2 size={16} />{notice}</p>}

      <section className={shared.transactions} aria-labelledby="category-register">
        <div className={shared.tableHeading}>
          <div><h2 id="category-register">Category register</h2><p>{matches.length} of {categories.length} categories</p></div>
          <button className={shared.receiptButton} disabled={loading || saving || !canMove} type="button" onClick={() => open({ kind: "move" })}><ArrowLeftRight size={15} />Reassign products</button>
        </div>
        <div className={styles.toolbar}>
          <label className={styles.search}><Search size={16} /><span className={shared.srOnly}>Search categories</span><input type="search" placeholder="Search by name, code or description" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <label className={styles.inlineField}>Status <select value={status} onChange={(event) => setStatus(event.target.value)}><option value="All">All statuses</option><option>Active</option><option>Archived</option></select></label>
        </div>
        <div className={styles.cards} aria-busy={loading}>
          {matches.map((row) => (
            <article className={styles.card} key={row.id}>
              <div className={styles.cardHead}>
                <span className={styles.cardIcon} data-active={row.isActive}><Tag size={17} /></span>
                <div><h3>{row.name}</h3>{row.code && <p>{row.code}</p>}</div>
                <span className={styles.status} data-active={row.isActive}>{row.isActive ? "Active" : "Archived"}</span>
              </div>
              {row.description && <p className={styles.description}>{row.description}</p>}
              <button className={styles.productLink} type="button" onClick={() => showProducts(row)}><Package size={14} />{row.productCount} {row.productCount === 1 ? "product" : "products"}<ArrowUpRight size={13} /></button>
              <div className={styles.cardActions}>
                <button className={shared.receiptButton} disabled={loading || saving} type="button" onClick={() => open({ kind: "edit", category: row })}><Pencil size={13} />Edit</button>
                <button className={shared.receiptButton} disabled={loading || saving} type="button" onClick={() => open({ kind: "status", category: row })}><Archive size={13} />{row.isActive ? "Archive" : "Reactivate"}</button>
              </div>
            </article>
          ))}
        </div>
        {!matches.length && <p className={shared.empty}>{loading ? "Loading categories…" : listing ? "No categories match your filters." : "The category register is unavailable."}</p>}
      </section>

      <section className={shared.transactions} ref={productsSection} tabIndex={-1} aria-labelledby="category-products">
        <div className={shared.tableHeading}>
          <div><h2 id="category-products">Products by category</h2><p>{displayProducts.length} {displayProducts.length === 1 ? "product" : "products"}</p></div>
          <label className={styles.inlineField}>Category <select value={categoryName ? productCategory : ""} onChange={(event) => setProductCategory(event.target.value)}>
            <option value="">All categories</option>
            {categories.map((row) => <option value={String(row.id)} key={row.id}>{row.name}</option>)}
          </select></label>
        </div>
        {displayProducts.length ? (
          <div className={shared.tableWrap} aria-label="Products table" role="region" tabIndex={0}>
            <table className={shared.table + " " + styles.productsTable}>
              <thead><tr><th scope="col">Product</th><th scope="col">Barcode</th><th scope="col">Category</th><th scope="col">Price (PKR)</th><th scope="col">Stock</th><th scope="col">Status</th></tr></thead>
              <tbody>{displayProducts.map((product) => (
                <tr key={product.id}><td><strong>{product.name}</strong></td><td>{product.barcode}</td><td>{product.category || "—"}</td><td>{price.format(product.sellingPrice)}</td><td>{product.stockQty}</td>
                  <td><span className={styles.status} data-active={product.isActive}>{product.isActive ? "Active" : "Inactive"}</span></td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className={shared.empty}>{loading ? "Loading products…" : "No products to show."}</p>}
      </section>

      <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="category-dialog-title" onCancel={(event) => { if (saving) event.preventDefault(); }}>
        <header className={shared.dialogHead}>
          <h2 id="category-dialog-title">{dialogTitle}</h2>
          <button type="button" aria-label="Close" className={styles.close} disabled={saving} onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <form onSubmit={submit}>
          <fieldset className={styles.dialogFields} disabled={saving}>
            {moving ? <>
              <label>From category<select value={source} required onChange={(event) => { setSource(event.target.value); setTarget(""); }}>
                <option value="">Choose a category with products</option>
                {linked.map((row) => <option value={row.name} key={row.id}>{row.name} ({row.productCount})</option>)}
              </select></label>
              <label>To category<select value={target} required disabled={!source || saving} onChange={(event) => setTarget(event.target.value)}>
                <option value="">Choose an active destination</option>
                {destinations.map((row) => <option value={row.name} key={row.id}>{row.name}</option>)}
              </select></label>
              {sourceRow && <p>All {sourceRow.productCount} linked products will move to the selected category.</p>}
            </> : statusRow ? (
              <p>{statusRow.isActive ? "This category will be hidden when adding products. Existing products keep their category." : "This category will be available again when adding products."}</p>
            ) : <>
              <label>Category name<input type="text" value={form.name} required readOnly={editing?.used} aria-describedby={editing?.used ? "category-name-hint" : undefined} maxLength={60} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
              {editing?.used && <p id="category-name-hint">Move the linked products before renaming this category.</p>}
              <label>Code <small>(optional)</small><input value={form.code} maxLength={16} onChange={(event) => setForm({ ...form, code: event.target.value.toUpperCase() })} /></label>
              <label>Description <small>(optional)</small><textarea value={form.description} rows={3} maxLength={255} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
            </>}
            {formError && <p className={styles.formError} role="alert">{formError}</p>}
          </fieldset>
          <footer className={styles.dialogFoot}>
            <button className={shared.receiptButton} type="button" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
            <button className={shared.generate} type="submit" disabled={saving || (moving ? !source || !target : !statusRow && !form.name.trim())}>
              {saving ? "Saving…" : moving ? "Move products" : statusRow ? (statusRow.isActive ? "Archive category" : "Reactivate category") : (editing ? "Save changes" : "Create category")}
            </button>
          </footer>
        </form>
      </dialog>
    </section>
  );
}
