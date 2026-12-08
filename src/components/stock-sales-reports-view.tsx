"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeftRight, ArrowUpRight, Boxes, ChartNoAxesCombined, ChevronRight, CircleAlert, Download, ListFilter, Printer, ReceiptText, RefreshCw, RotateCcw, TriangleAlert, Wallet, X } from "lucide-react";
import { reportCsvCell, schoolReportDates } from "@/lib/report-format";
import shared from "./detailed-income-report-view.module.css";
import styles from "./stock-sales-reports-view.module.css";
import type { PageSpec } from "@/lib/data";

/**
 * Stock & Inventory > Stock And Sales Reports (PRD).
 *
 *   "Store/date/category/product select > current stock, stock
 *    movement, low stock, sales, returns aur gross margin where
 *    costing configured > drill-down > export. Stock transfer ko
 *    sale na count karein; margin reliable cost method se
 *    calculate ho."
 *
 * Six tabs over ONE stock book. Transfers show under Stock Movement
 * only (never a sale). Gross margin uses the weighted-average cost
 * method the API states; products without costing are excluded from
 * totals and flagged - not guessed. Export CSV is admin-only.
 */

export type ReportRow = Record<string, string | number | boolean | null>;

type ReportData = {
  report: string;
  rows: ReportRow[];
  totals: Record<string, number>;
  table: string;
  method?: string;
  summary: {
    products: number;
    stockValue: number;
    lowStock: number;
    salesTotal: number;
    returnsTotal: number;
    grossMargin: number;
  };
  options: {
    stores: string[];
    categories: string[];
    products: { id: number; name: string; barcode: string; category: string }[];
  };
  userRole: string;
};

const TABS = [
  { key: "current-stock", label: "Current Stock", icon: Boxes },
  { key: "stock-movement", label: "Stock Movement", icon: ArrowLeftRight },
  { key: "low-stock", label: "Low Stock", icon: TriangleAlert },
  { key: "sales", label: "Sales", icon: ReceiptText },
  { key: "returns", label: "Returns", icon: RotateCcw },
  { key: "margin", label: "Gross Margin", icon: ChartNoAxesCombined },
] as const;

type NumericColumn = { key: string; header: string; money?: boolean; pct?: boolean };
type ReportDef = {
  columns: { key: string; header: string }[];
  numerics?: NumericColumn[];
  drillable?: boolean;
};

const reportDefs: Record<string, ReportDef> = {
  "current-stock": {
    columns: [
      { key: "productName", header: "Product" },
      { key: "barcode", header: "Barcode" },
      { key: "category", header: "Category" },
      { key: "store", header: "Store" },
      { key: "qty", header: "Qty" },
      { key: "reorderLevel", header: "Reorder at" },
      { key: "costPrice", header: "Cost" },
      { key: "value", header: "Stock value" },
    ],
    numerics: [{ key: "value", header: "Stock value", money: true }, { key: "costPrice", header: "Cost", money: true }],
    drillable: true,
  },
  "stock-movement": {
    columns: [
      { key: "movementDate", header: "Date" },
      { key: "movementNo", header: "Movement" },
      { key: "movementType", header: "Type" },
      { key: "productName", header: "Product" },
      { key: "signedQty", header: "Signed qty" },
      { key: "storeMove", header: "Stores" },
      { key: "reason", header: "Reason" },
      { key: "reference", header: "Reference" },
    ],
    drillable: true,
  },
  "low-stock": {
    columns: [
      { key: "productName", header: "Product" },
      { key: "category", header: "Category" },
      { key: "store", header: "Store" },
      { key: "qty", header: "Qty" },
      { key: "reorderLevel", header: "Reorder at" },
      { key: "shortfall", header: "Shortfall" },
    ],
    drillable: true,
  },
  sales: {
    columns: [
      { key: "productName", header: "Product" },
      { key: "category", header: "Category" },
      { key: "soldQty", header: "Qty sold" },
      { key: "netQty", header: "Net qty" },
      { key: "netRevenue", header: "Net revenue" },
      { key: "salesCount", header: "Sale docs" },
    ],
    numerics: [{ key: "netRevenue", header: "Net revenue", money: true }],
    drillable: true,
  },
  returns: {
    columns: [
      { key: "createdAt", header: "Date" },
      { key: "returnNo", header: "Return" },
      { key: "saleNo", header: "Original sale" },
      { key: "productName", header: "Product" },
      { key: "qty", header: "Qty" },
      { key: "amount", header: "Refund" },
      { key: "reason", header: "Reason" },
    ],
    numerics: [{ key: "amount", header: "Refund", money: true }],
  },
  margin: {
    columns: [
      { key: "productName", header: "Product" },
      { key: "category", header: "Category" },
      { key: "soldQty", header: "Sold" },
      { key: "netQty", header: "Net qty" },
      { key: "netRevenue", header: "Net revenue" },
      { key: "avgCost", header: "Avg cost" },
      { key: "cogs", header: "COGS" },
      { key: "profit", header: "Profit" },
      { key: "marginPct", header: "Margin %" },
      { key: "costingState", header: "Costing" },
    ],
    numerics: [
      { key: "netRevenue", header: "Net revenue", money: true },
      { key: "avgCost", header: "Avg cost", money: true },
      { key: "cogs", header: "COGS", money: true },
      { key: "profit", header: "Profit", money: true },
      { key: "marginPct", header: "Margin %", pct: true },
    ],
    drillable: true,
  },
};

const money = (v: unknown) =>
  (Number(v) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function cellText(row: ReportRow, key: string, def: ReportDef): string {
  if (key === "storeMove") return [row.storeFrom, row.storeTo].filter(Boolean).join(" → ") || "—";
  if (key === "costingState") return row.costingConfigured ? "Configured" : "Cost unavailable";
  const value = row[key];
  if (value === null || value === undefined || value === "") return "—";
  if (key === "createdAt") {
    const date = new Date(String(value));
    if (Number.isFinite(date.getTime())) return date.toLocaleString("en-PK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" });
  }
  const numeric = def.numerics?.find((column) => column.key === key);
  if (numeric?.pct) return String(value) + "%";
  if (numeric?.money) return money(value);
  return String(value);
}

type ReportKey = typeof TABS[number]["key"];
type DrillKey = "movement-product" | "sales" | "margin-cost";
type DrillData = { rows: ReportRow[]; totals: Record<string, number>; table: string };
const EMPTY_FILTERS = { from: "", to: "", store: "", category: "", productId: "" };
const endpoint = "/api/inventory/stock-sales-reports";

const drillDefs: Record<DrillKey, ReportDef> = {
  "movement-product": reportDefs["stock-movement"],
  sales: {
    columns: [
      { key: "createdAt", header: "Date" }, { key: "saleNo", header: "Sale" }, { key: "buyer", header: "Buyer" },
      { key: "qty", header: "Sold" }, { key: "netQty", header: "Net qty" }, { key: "netAmount", header: "Net amount" }, { key: "status", header: "Status" },
    ],
    numerics: [{ key: "netAmount", header: "Net amount", money: true }],
  },
  "margin-cost": {
    columns: [
      { key: "movementDate", header: "Date" }, { key: "movementNo", header: "Movement" }, { key: "type", header: "Type" },
      { key: "store", header: "Store" }, { key: "qty", header: "Qty" }, { key: "unitCost", header: "Unit cost" }, { key: "lineValue", header: "Line value" },
    ],
    numerics: [{ key: "unitCost", header: "Unit cost", money: true }, { key: "lineValue", header: "Line value", money: true }],
  },
};

const descriptions: Record<ReportKey, string> = {
  "current-stock": "Live quantities and stock value at the recorded product cost.",
  "stock-movement": "Opening stock, receipts, issues, transfers and adjustments.",
  "low-stock": "Store quantities at or below each active product’s reorder level.",
  sales: "Net sales by original sale date, after discounts and returns through the end date.",
  returns: "Refunds by return date, including returns made before a later void.",
  margin: "Net sales less weighted average cost. Products without costing are excluded from margin totals.",
};
const totalLabels: Record<string, { label: string; format?: "money" | "percentage" }> = {
  units: { label: "Units" }, qty: { label: "Quantity" }, value: { label: "Value", format: "money" },
  low: { label: "Reorder alerts" }, inQty: { label: "Stock in" }, outQty: { label: "Stock out" },
  transfers: { label: "Transfers" }, netRevenue: { label: "Net revenue", format: "money" },
  amount: { label: "Amount", format: "money" }, salesCount: { label: "Sale documents" }, withCosting: { label: "With costing" },
  skipped: { label: "Without costing" }, cogs: { label: "COGS", format: "money" }, profit: { label: "Margin", format: "money" },
  marginPct: { label: "Margin rate", format: "percentage" }, avgCost: { label: "Weighted avg. cost", format: "money" },
};

async function getReport<T>(report: ReportKey, filters: typeof EMPTY_FILTERS, signal?: AbortSignal, drill?: { kind: DrillKey; id: number }) {
  const params = new URLSearchParams({ ...filters, report });
  if (drill) { params.set("drill", drill.kind); params.set("drillId", String(drill.id)); }
  const response = await fetch(endpoint + "?" + params, { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The report could not be generated.");
  return data as T;
}

function Totals({ totals }: { totals: Record<string, number> }) {
  return <dl className={styles.totals}>{Object.entries(totals).map(([key, value]) => {
    const metric = totalLabels[key];
    if (!metric) return null;
    return <div key={key}><dt>{metric.label}</dt><dd>{metric.format === "money" ? "PKR " + money(value) : metric.format === "percentage" ? value + "%" : value.toLocaleString("en-PK")}</dd></div>;
  })}</dl>;
}

function ReportTable({ rows, def, label, onDrill }: {
  rows: ReportRow[]; def: ReportDef; label: string; onDrill?: (row: ReportRow) => void;
}) {
  return (
    <div className={shared.tableWrap + " " + styles.tableWrap} role="region" aria-label={label} tabIndex={0}>
      <table className={shared.table + " " + styles.table}>
        <thead><tr>{def.columns.map((column) => <th scope="col" key={column.key}>{column.header}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>
          {def.columns.map((column) => <td key={column.key} data-numeric={!!def.numerics?.find(({ key }) => key === column.key)}>
            {column.key === "productName" && onDrill
              ? <button type="button" className={styles.drillLink} onClick={() => onDrill(row)}>{cellText(row, column.key, def)}<ChevronRight size={14} /></button>
              : column.key === "movementType" || column.key === "costingState" ? <span className={styles.badge} data-value={String(row[column.key] ?? row.costingConfigured)}>{cellText(row, column.key, def)}</span>
              : cellText(row, column.key, def)}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
  );
}

export default function StockSalesReportsView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<ReportKey>("current-stock");
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [applied, setApplied] = useState(EMPTY_FILTERS);
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [drill, setDrill] = useState<{ label: string; kind: DrillKey; data?: DrillData; error?: string } | null>(null);
  const [printing, setPrinting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const drillRequest = useRef<AbortController | null>(null);
  const reportView = TABS.find(({ key }) => key === tab)!;

  const load = useCallback(async (nextTab: ReportKey, nextFilters: typeof EMPTY_FILTERS, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const payload = await getReport<ReportData>(nextTab, nextFilters, signal);
      if (!signal?.aborted) {
        setData(payload);
        setApplied(nextFilters);
        setTab(nextTab);
      }
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : "Could not load this report.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the opening report.
    void load("current-stock", EMPTY_FILTERS, controller.signal);
    return () => { controller.abort(); drillRequest.current?.abort(); };
  }, [load]);

  const def = reportDefs[tab];
  const rows = data?.rows ?? [];
  const summary = data?.summary;
  const dirty = (Object.keys(filters) as (keyof typeof EMPTY_FILTERS)[]).some((key) => filters[key] !== applied[key]);
  const live = tab === "current-stock" || tab === "low-stock";
  const products = data?.options.products.filter((product) => !filters.category || product.category === filters.category);
  const period = applied.from || applied.to ? [applied.from || "Any start", applied.to || "Any end"].join(" – ") : "All dates";
  const scope = [applied.store || "All stores", applied.category || "All categories",
    applied.productId ? data?.options.products.find((item) => String(item.id) === applied.productId)?.name : null].filter(Boolean).join(" · ");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ([filters.from, filters.to].some((date) => date && !schoolReportDates(date, date)) ||
        (filters.from && filters.to && filters.from > filters.to)) {
      setError("From date must be on or before To date.");
      return;
    }
    void load(tab, filters);
  }

  function reset() {
    setFilters(EMPTY_FILTERS);
    void load(tab, EMPTY_FILTERS);
  }

  async function openDrill(row: ReportRow) {
    const kind: DrillKey = tab === "sales" ? "sales" : tab === "margin" ? "margin-cost" : "movement-product";
    const label = String(row.productName);
    const controller = new AbortController();
    drillRequest.current?.abort();
    drillRequest.current = controller;
    setDrill({ label, kind });
    dialog.current?.showModal();
    try {
      const details = await getReport<DrillData>(tab, applied, controller.signal, { kind, id: Number(row.productId) });
      if (!controller.signal.aborted) setDrill({ label, kind, data: details });
    } catch (failure) {
      if (!controller.signal.aborted) setDrill({ label, kind, error: failure instanceof Error ? failure.message : "Could not load details." });
    }
  }

  function exportCsv(detail = false) {
    if (data?.userRole !== "admin") return;
    const selectedDef = detail && drill ? drillDefs[drill.kind] : def;
    const selectedRows = detail ? drill?.data?.rows ?? [] : rows;
    if (!selectedRows.length) return;
    const csv = [selectedDef.columns.map(({ header }) => reportCsvCell(header)).join(","),
      ...selectedRows.map((row) => selectedDef.columns.map(({ key }) => {
        if (typeof row[key] === "number") return String(row[key]);
        const display = cellText(row, key, selectedDef);
        return reportCsvCell(display === "—" ? "" : display);
      }).join(","))].join("\r\n");
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.href = url;
    link.download = tab + (detail ? "-details" : "-report") + "-" + schoolReportDates()?.toDate + ".csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function printDetails() {
    setPrinting(true);
    window.setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 0);
  }

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><ChartNoAxesCombined size={16} />{page.module}</p>
          <h1>Stock and Sales Reports</h1>
          <p className={shared.intro}>Track stock, review POS sales and returns, and see the cost behind each product’s margin.</p>
          <div className={shared.actions}>
            {data?.userRole === "admin" && <button className={shared.jump} type="button" disabled={loading || !rows.length} onClick={() => exportCsv()}><Download size={15} />Export CSV</button>}
            <button className={shared.export} type="button" disabled={loading || !rows.length} onClick={() => window.print()}><Printer size={15} />Print report</button>
            <button className={shared.export} type="button" disabled={loading} onClick={() => void load(tab, applied)}><RefreshCw size={15} />Refresh</button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}>
          <span className={shared.heroIcon}><reportView.icon size={18} /></span>
          <div><p>Selected report</p><strong>{reportView.label}</strong><small>{scope}</small>
            <Link href="/inventory/products-and-stock">Open stock register <ArrowUpRight size={14} /></Link>
          </div>
        </div>
      </header>

      <nav className={styles.tabs} aria-label="Inventory reports">
        {TABS.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-pressed={tab === key} disabled={loading} onClick={() => { if (key !== tab) void load(key, applied); }}>
          <Icon size={17} />{label}
        </button>)}
      </nav>

      <form className={shared.filters} onSubmit={submit} aria-labelledby="stock-report-filter">
        <div className={shared.filterHeader}><h2 id="stock-report-filter"><ListFilter size={17} />Report filters</h2></div>
        <fieldset className={styles.fields} disabled={loading}>
          {(["from", "to"] as const).map((key) => <label key={key}>{key === "from" ? "From date" : "To date"}
            <input type="date" min="1000-01-01" max="9999-12-31" value={filters[key]} onInput={(event) => {
              const value = event.currentTarget.value;
              setFilters((current) => ({ ...current, [key]: value }));
            }} /></label>)}
          <label>Store<select value={filters.store} onChange={(event) => setFilters({ ...filters, store: event.target.value })}>
            <option value="">All stores</option>{data?.options.stores.map((value) => <option key={value}>{value}</option>)}
          </select></label>
          <label>Category<select value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value, productId: "" })}>
            <option value="">All categories</option>{data?.options.categories.map((value) => <option key={value}>{value}</option>)}
          </select></label>
          <label>Product<select value={filters.productId} onChange={(event) => setFilters({ ...filters, productId: event.target.value })}>
            <option value="">All products</option>{products?.map((value) => <option value={value.id} key={value.id}>{value.name} · {value.barcode}</option>)}
          </select></label>
        </fieldset>
        <div className={shared.filterFoot}>
          <p role="status">{loading ? "Loading report…" : dirty ? "Run report to apply your changes."
            : live ? "This table shows live stock. Dates apply to the sales summary and movement history." : "Dates use Pakistan time."}</p>
          <div className={styles.actions}><button className={shared.receiptButton} disabled={loading} type="button" onClick={reset}><RotateCcw size={14} />Clear</button>
            <button className={shared.generate} disabled={loading} type="submit">Run report</button></div>
        </div>
        {error && <p className={styles.error} role="alert"><CircleAlert size={15} />{error}</p>}
      </form>

      <section className={shared.metrics + " " + styles.metrics} aria-label="Report summary" aria-busy={loading}>
        {[
          { label: "Products in stock scope", value: summary?.products, hint: "Unique products across stores", icon: Boxes, tone: shared.blue },
          { label: "Stock value", value: summary && "PKR " + money(summary.stockValue), hint: "Live quantity × cost price", icon: Wallet, tone: shared.teal },
          { label: "Net sales", value: summary && "PKR " + money(summary.salesTotal), hint: "After returns and voids", icon: ReceiptText, tone: shared.violet },
          { label: "Gross margin", value: summary && "PKR " + money(summary.grossMargin), hint: "Products with a cost basis", icon: ChartNoAxesCombined, tone: shared.amber },
        ].map(({ label, value, hint, icon: Icon, tone }) => <article className={shared.metric + " " + tone} key={label}>
          <div><span><Icon size={16} /></span><h2>{label}</h2></div>
          <p><strong>{value ?? "—"}</strong></p><span>{hint}</span>
        </article>)}
      </section>

      <section className={shared.transactions + " " + styles.results} aria-labelledby="stock-report-results" aria-busy={loading}>
        <div className={shared.tableHeading}>
          <div><h2 id="stock-report-results">{data?.table || reportView.label}</h2><p>{descriptions[tab]}</p>
            <p className={styles.printScope}>{scope} · {live ? "Live stock" : period}</p></div>
          {data?.method && <details className={shared.basisNotes}><summary>How margin is calculated</summary><p>{data.method}</p></details>}
        </div>
        {data && <p className={styles.rowCount}>{rows.length === data.totals.rows ? rows.length + (rows.length === 1 ? " row" : " rows") : "Showing " + rows.length + " of " + data.totals.rows + " rows"}{tab === "stock-movement" ? " · Latest 500 movements" : ""}</p>}
        {rows.length > 0 ? <ReportTable rows={rows} def={def} label="Report results table" onDrill={def.drillable && !loading ? (row) => void openDrill(row) : undefined} />
          : <p className={shared.empty}>{loading ? "Loading report…" : data ? "No data matches these filters." : "The report is unavailable."}</p>}
        {data && rows.length > 0 && <Totals totals={data.totals} />}
      </section>

      <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="stock-drill-heading" onClose={() => {
        drillRequest.current?.abort();
        setDrill(null);
      }}>
        <header className={shared.dialogHead}><div><h2 id="stock-drill-heading">{drill?.label || "Product details"}</h2><p>{drill?.data?.table || "Report drill-down"}</p></div>
          <button className={styles.close} type="button" aria-label="Close" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        {drill?.error && <p className={styles.error} role="alert">{drill.error}</p>}
        {drill?.data && drill.data.rows.length > 0 ? <>
          <ReportTable rows={drill.data.rows} def={drillDefs[drill.kind]} label="Drill-down table" /><Totals totals={drill.data.totals} />
          <footer className={styles.dialogFoot}>
            <button type="button" className={shared.receiptButton} onClick={printDetails}><Printer size={14} />Print details</button>
            {data?.userRole === "admin" && <button type="button" className={shared.generate} onClick={() => exportCsv(true)}><Download size={14} />Export details</button>}
          </footer>
        </> : !drill?.error && <p className={shared.empty}>{drill?.data ? "No entries match this product and report scope." : "Loading product details…"}</p>}
      </dialog>
      {printing && drill?.data && <div className={styles.printDrill} aria-hidden="true">
        <div className={shared.tableHeading}><div><h2>{drill.label} · {drill.data.table}</h2><p>{scope} · {period}</p></div></div>
        <ReportTable rows={drill.data.rows} def={drillDefs[drill.kind]} label="Drill-down print table" /><Totals totals={drill.data.totals} />
      </div>}
    </section>
  );
}
