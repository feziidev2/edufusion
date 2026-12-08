"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowUpRight, Ban, CreditCard, Download, FileText, ListFilter, Printer, ReceiptText, RefreshCw, RotateCcw, Search, Wallet, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { posRefunds } from "@/lib/pos-refund";
import { reportCsvCell, schoolReportDates } from "@/lib/report-format";
import shared from "./detailed-income-report-view.module.css";
import styles from "./manage-sales-record-view.module.css";

type Listing = {
  sales: Sale[];
  summary: { count: number; gross: number; cash: number; credit: number; voided: number };
  options: { stores: string[]; cashiers: string[] };
  userRole: string;
};
type Sale = {
  id: number; saleNo: string; campus: string; cashier: string; buyerType: string; buyerId: string;
  buyerName: string; subtotal: number; discount: number; total: number; netTotal: number; paymentMethod: string;
  paymentReference: string; status: string; itemCount?: number; createdAt: string; ledgerInvoiceId: number | null;
};
type SaleDetail = {
  sale: Sale;
  invoice: { status: string | null; paid: number } | null;
  items: { id: number; productName: string; barcode: string; qty: number; unitPrice: number; discount: number; lineTotal: number; returnedQty: number; netQty: number }[];
  returns: { id: number; returnNo: string; reason: string; refundAmount: number; refundMethod: string; refundReference: string; createdBy: string; createdAt: string }[];
  voidInfo: { voidNo: string; reason: string; refundMethod: string; refundReference: string; reversedTotal: number; stockRestoredQty: number; voidedBy: string; voidedAt: string } | null;
  userRole: string;
};
const DEFAULT_FILTERS = { from: "", to: "", store: "", cashier: "", payment: "", status: "", q: "" };
const endpoint = "/api/inventory/manage-sales-record";
const paymentMethods = ["Cash", "Card", "Bank Transfer", "Mobile Wallet", "Credit"];
const statuses = ["Completed", "Credit", "Partial Return", "Returned", "Void"];
const amount = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" });
const money = (value: number) => amount.format(value);
const when = (value: string) => value ? dateFormat.format(new Date(value)) : "—";

async function api<T>(params = "", body?: object, signal?: AbortSignal) {
  const response = await fetch(endpoint + params, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The sales request failed.");
  return data as T;
}

function SaleReceipt({ detail }: { detail: SaleDetail }) {
  const { sale, items } = detail;
  return <article className={styles.receipt}>
    <div className={styles.receiptHeader}><ReceiptText size={22} /><h3>Sale receipt</h3><strong>{sale.saleNo}</strong><p>{sale.campus} · {when(sale.createdAt)}</p></div>
    <dl className={styles.receiptMeta}>
      <div><dt>Cashier</dt><dd>{sale.cashier || "—"}</dd></div>
      <div><dt>Buyer</dt><dd>{[sale.buyerName, sale.buyerId].filter(Boolean).join(" · ") || sale.buyerType}</dd></div>
      <div><dt>Payment</dt><dd>{sale.paymentMethod}{sale.paymentReference && " · " + sale.paymentReference}</dd></div>
      <div><dt>Status</dt><dd>{sale.status}</dd></div>
      {sale.ledgerInvoiceId && <div><dt>Student invoice</dt><dd>#{sale.ledgerInvoiceId}{detail.invoice?.status && " · " + detail.invoice.status}</dd></div>}
    </dl>
    <div className={styles.receiptTableWrap} role="region" aria-label="Receipt items table" tabIndex={0}>
      <table className={styles.receiptTable}><thead><tr><th>Product</th><th>Qty</th><th>Price</th><th>Discount</th><th>Total</th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.id}><td>{item.productName}</td><td>{item.qty}</td><td>{money(item.unitPrice)}</td><td>{money(item.discount)}</td><td>{money(item.lineTotal)}</td></tr>)}</tbody>
      </table>
    </div>
    <dl className={styles.receiptTotals}>
      <div><dt>Subtotal</dt><dd>{money(sale.subtotal)}</dd></div>
      <div><dt>Discount</dt><dd>{money(sale.discount)}</dd></div>
      <div><dt>Original total</dt><dd>PKR {money(sale.total)}</dd></div>
      {sale.netTotal !== sale.total && <div><dt>Net after reversals</dt><dd>PKR {money(sale.netTotal)}</dd></div>}
    </dl>
  </article>;
}

export default function ManageSalesRecordView({ page }: { page: PageSpec }) {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [applied, setApplied] = useState(DEFAULT_FILTERS);
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [opening, setOpening] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailNotice, setDetailNotice] = useState("");
  const [mode, setMode] = useState<"receipt" | "return" | "void">("receipt");
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState("Cash");
  const [reference, setReference] = useState("");
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const posting = useRef(false);

  const load = useCallback(async (next: typeof DEFAULT_FILTERS, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const result = await api<Listing>("?" + new URLSearchParams(next), undefined, signal);
      if (!signal?.aborted) { setListing(result); setApplied(next); }
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : "Could not load sales.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the first sales view.
    void load(DEFAULT_FILTERS, controller.signal);
    return () => controller.abort();
  }, [load]);

  const sales = listing?.sales ?? [];
  const summary = listing?.summary;
  const dirty = (Object.keys(filters) as (keyof typeof DEFAULT_FILTERS)[]).some((key) => filters[key] !== applied[key]);
  const isReturn = mode === "return";
  const isCredit = detail?.sale.paymentMethod === "Credit";
  const available = detail?.items.reduce((sum, row) => sum + row.netQty, 0) ?? 0;
  const reversible = !!detail && detail.userRole === "admin" && available > 0 && !["Returned", "Void"].includes(detail.sale.status);
  const creditBlocked = !!detail?.invoice && (detail.invoice.paid > 0 || !["Issued", "Overdue"].includes(detail.invoice.status ?? ""));
  const selected = new Map(detail?.items.map((item) => [item.id, { returned: item.returnedQty, requested: Number(quantities[item.id] || 0) }]));
  const picked = [...selected.values()].reduce((sum, row) => sum + row.requested, 0);
  const invalidQty = detail?.items.some((item) => {
    const value = selected.get(item.id)?.requested ?? 0;
    return !Number.isSafeInteger(value) || value < 0 || value > item.netQty;
  });
  const refunds = detail ? posRefunds(detail.items, detail.sale.total, selected) : new Map<number, number>();
  const reversalTotal = isReturn ? [...refunds.values()].reduce((sum, value) => sum + value, 0) : detail?.sale.netTotal ?? 0;
  const reversalDisabled = saving || !reversible || creditBlocked || !reason.trim() ||
    (isReturn && (!picked || invalidQty || (!!detail?.sale.ledgerInvoiceId && picked !== available)));

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ([filters.from, filters.to].some((date) => date && !schoolReportDates(date, date)) ||
        (filters.from && filters.to && filters.from > filters.to)) {
      setError("From date must be on or before To date.");
      return;
    }
    void load(filters);
  }

  function reset() {
    setFilters(DEFAULT_FILTERS);
    void load(DEFAULT_FILTERS);
  }

  async function openSale(id: number) {
    setMode("receipt");
    setDetail(null);
    setOpening(true);
    setDetailError("");
    setDetailNotice("");
    dialog.current?.showModal();
    try {
      setDetail(await api<SaleDetail>("?saleId=" + id));
    } catch (failure) {
      setDetailError(failure instanceof Error ? failure.message : "Could not load this sale.");
    } finally {
      setOpening(false);
    }
  }

  function startReversal(next: "return" | "void") {
    if (!detail) return;
    setMode(next);
    setDetailError("");
    setDetailNotice("");
    setQuantities(next === "return" && detail.sale.ledgerInvoiceId
      ? Object.fromEntries(detail.items.map((item) => [item.id, String(item.netQty)])) : {});
    setReason("");
    setReference("");
    setMethod(detail.sale.paymentMethod === "Credit" ? "Credit Reversal" : detail.sale.paymentMethod);
  }

  async function submitReversal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || reversalDisabled || posting.current) return;
    posting.current = true;
    setSaving(true);
    setDetailError("");
    try {
      const result = await api<{ message: string }>("", {
        kind: mode, saleId: detail.sale.id, expectedStatus: detail.sale.status, reason, refundMethod: method, refundReference: reference,
        items: [...selected].filter(([, row]) => row.requested > 0).map(([saleItemId, row]) => ({ saleItemId, qty: row.requested })),
      });
      setMode("receipt");
      setDetailNotice(result.message);
      await Promise.all([load(applied), api<SaleDetail>("?saleId=" + detail.sale.id).then(setDetail)]);
    } catch (failure) {
      setDetailError(failure instanceof Error ? failure.message : "Could not record the reversal.");
    } finally {
      setSaving(false);
      posting.current = false;
    }
  }

  function exportCsv() {
    const columns = ["Date (PKT)", "Sale No", "Store", "Cashier", "Buyer", "Payment", "Items", "Subtotal", "Discount", "Original Total", "Net Total", "Status"];
    const values = sales.map((sale) => [
      when(sale.createdAt), sale.saleNo, sale.campus, sale.cashier, [sale.buyerType, sale.buyerId, sale.buyerName].filter(Boolean).join(" · "),
      sale.paymentMethod, sale.itemCount ?? "", sale.subtotal.toFixed(2), sale.discount.toFixed(2), sale.total.toFixed(2), sale.netTotal.toFixed(2), sale.status,
    ]);
    const csv = [columns, ...values].map((row) => row.map((cell) => reportCsvCell(String(cell))).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "sales-record-" + schoolReportDates()?.toDate + ".csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className={shared.page + " " + styles.page}>
    <header className={shared.hero + " " + styles.hero}>
      <div>
        <p className={shared.eyebrow}><ReceiptText size={16} />{page.module}</p>
        <h1>{page.title}</h1>
        <p className={shared.intro}>Find POS transactions, review receipts, and record returns or voids against the original sale.</p>
        <div className={shared.actions}>
          {listing?.userRole === "admin" && <button className={shared.jump} disabled={loading || !sales.length} type="button" onClick={exportCsv}><Download size={15} />Export CSV</button>}
          <button className={shared.export} disabled={loading} type="button" onClick={() => void load(applied)}><RefreshCw size={15} />Refresh</button>
        </div>
      </div>
      <div className={shared.heroSummary + " " + styles.scope}>
        <span className={shared.heroIcon}><FileText size={18} /></span>
        <div><p>Sales record</p><strong>{applied.store || "All stores"}</strong>
          <small>{applied.from || applied.to ? [applied.from || "Any start date", applied.to || "Any end date"].join(" – ") : "All dates"}</small>
          <Link href="/inventory/point-of-sale">Open Point of Sale <ArrowUpRight size={14} /></Link>
        </div>
      </div>
    </header>

    <form className={shared.filters} onSubmit={apply} aria-labelledby="sales-filter-heading">
      <div className={shared.filterHeader}><h2 id="sales-filter-heading"><ListFilter size={17} />Filter sales</h2></div>
      <fieldset className={styles.fields} disabled={loading}>
        {(["from", "to"] as const).map((key) => <label key={key}>{key === "from" ? "From date" : "To date"}
          <input type="date" min="1000-01-01" max="9999-12-31" value={filters[key]} onInput={(event) => {
            const value = event.currentTarget.value;
            setFilters((current) => ({ ...current, [key]: value }));
          }} /></label>)}
        {([
          ["store", "Store", "All stores", listing?.options.stores],
          ["cashier", "Cashier", "All cashiers", listing?.options.cashiers],
          ["payment", "Payment", "All methods", paymentMethods],
          ["status", "Status", "All statuses", statuses],
        ] as const).map(([key, label, all, options]) => <label key={key}>{label}
          <select value={filters[key]} onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}>
            <option value="">{all}</option>{options?.map((option) => <option key={option}>{option}</option>)}
          </select></label>)}
        <label className={styles.searchLabel}>Sale or buyer <span><Search size={15} /><input type="search" maxLength={80} value={filters.q} placeholder="Sale number, buyer name or ID" onChange={(event) => setFilters({ ...filters, q: event.target.value })} /></span></label>
      </fieldset>
      <div className={shared.filterFoot}><p role="status">{loading ? "Loading sales…" : dirty ? "Apply filters to update the list and export." : "Dates use Pakistan time."}</p>
        <div className={styles.actions}><button className={shared.receiptButton} type="button" disabled={loading} onClick={reset}><RotateCcw size={14} />Reset</button>
          <button className={shared.generate} type="submit" disabled={loading}>Apply filters</button></div>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </form>

    <section className={shared.metrics} aria-label="Sales summary" aria-busy={loading}>
      {[
        { label: "Sales records", value: summary?.count, detail: (summary?.voided ?? 0) + " voided", icon: ReceiptText, tone: shared.blue },
        { label: "Net sales", value: summary ? "PKR " + money(summary.gross) : undefined, detail: "After returns and voids", icon: Wallet, tone: shared.teal },
        { label: "Net cash sales", value: summary ? "PKR " + money(summary.cash) : undefined, detail: "Cash sale amounts after reversals", icon: Wallet, tone: shared.violet },
        { label: "Credit outstanding", value: summary ? "PKR " + money(summary.credit) : undefined, detail: "From unpaid sales and linked invoices", icon: CreditCard, tone: shared.amber },
      ].map(({ label, value, detail: hint, icon: Icon, tone }) => <article className={shared.metric + " " + tone} key={label}>
        <div><span><Icon size={16} /></span><h2>{label}</h2></div><p><strong>{value ?? "—"}</strong></p><span>{hint}</span>
      </article>)}
    </section>

    <section className={shared.transactions} aria-labelledby="sales-register" aria-busy={loading}>
      <div className={shared.tableHeading}><div><h2 id="sales-register">Sales register</h2><p>{sales.length} records · Latest 500 matching sales</p></div></div>
      {sales.length ? <div className={shared.tableWrap} role="region" aria-label="Sales table" tabIndex={0}>
        <table className={shared.table + " " + styles.sales}><thead><tr><th scope="col">Sale</th><th scope="col">Store / Cashier</th><th scope="col">Buyer</th><th scope="col">Payment</th><th scope="col">Lines</th><th scope="col">Net total (PKR)</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
          <tbody>{sales.map((sale) => <tr key={sale.id}>
            <td><strong>{sale.saleNo}</strong><small>{when(sale.createdAt)}</small></td>
            <td>{sale.campus}<small>{sale.cashier}</small></td><td>{sale.buyerName || sale.buyerId || sale.buyerType}<small>{sale.buyerName || sale.buyerId ? sale.buyerType : ""}</small></td>
            <td>{sale.paymentMethod}</td><td>{sale.itemCount}</td><td><strong>{money(sale.netTotal)}</strong>{sale.netTotal !== sale.total && <small>Original {money(sale.total)}</small>}</td>
            <td><span className={styles.status} data-status={sale.status}>{sale.status}</span></td>
            <td><button className={shared.receiptButton} type="button" onClick={() => void openSale(sale.id)}><ReceiptText size={14} />View sale</button></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className={shared.empty}>{loading ? "Loading sales…" : listing ? "No sales match these filters." : "The sales register is unavailable."}</p>}
    </section>

    <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="sale-dialog-title"
      onClose={() => setDetail(null)} onCancel={(event) => { if (saving || opening) event.preventDefault(); }}>
      <header className={shared.dialogHead}>
        <h2 id="sale-dialog-title">{mode === "receipt" ? "Sale details" : isReturn ? "Return items" : "Void sale"}{detail && " · " + detail.sale.saleNo}</h2>
        <button type="button" className={styles.close} aria-label="Close" disabled={saving || opening} onClick={() => dialog.current?.close()}><X size={18} /></button>
      </header>
      {opening && <p className={shared.empty}>Loading sale…</p>}
      {detailError && <p className={styles.dialogError} role="alert">{detailError}</p>}
      {detailNotice && <p className={styles.notice} role="status">{detailNotice}</p>}
      {detail && mode === "receipt" && <>
        <SaleReceipt detail={detail} />
        {(detail.returns.length > 0 || detail.voidInfo) && <section className={styles.history} aria-label="Reversal history">
          <h3>Reversal history</h3>
          {detail.returns.map((row) => <div key={row.id}>
            <strong>{row.returnNo} · PKR {money(row.refundAmount)}</strong><p>{row.reason}</p>
            <small>{[row.refundMethod, row.refundReference, row.createdBy, when(row.createdAt)].filter(Boolean).join(" · ")}</small>
          </div>)}
          {detail.voidInfo && <div><strong>{detail.voidInfo.voidNo} · PKR {money(detail.voidInfo.reversedTotal)}</strong><p>{detail.voidInfo.reason}</p>
            <small>{[detail.voidInfo.refundMethod, detail.voidInfo.refundReference, detail.voidInfo.voidedBy, when(detail.voidInfo.voidedAt)].filter(Boolean).join(" · ")}</small></div>}
        </section>}
        {reversible && creditBlocked && <p className={styles.hint}>Review the linked invoice in Accounting before reversing this sale.</p>}
        <footer className={styles.dialogFoot}>
          {reversible && !creditBlocked && <div className={styles.actions}>
            <button className={shared.receiptButton} type="button" disabled={saving} onClick={() => startReversal("return")}><RotateCcw size={14} />Return items</button>
            <button className={shared.receiptButton + " " + styles.danger} disabled={saving} type="button" onClick={() => startReversal("void")}><Ban size={14} />Void sale</button>
          </div>}
          <button className={shared.generate} type="button" disabled={saving} onClick={() => window.print()}><Printer size={15} />Print receipt</button>
        </footer>
      </>}
      {detail && mode !== "receipt" && <form onSubmit={submitReversal}>
        <fieldset className={styles.reversalForm} disabled={saving}>
          {isReturn ? <>
            {detail.sale.ledgerInvoiceId && <p className={styles.hint}>Return all remaining items together to reverse the linked unpaid invoice.</p>}
            <div className={shared.tableWrap} role="region" aria-label="Items available to return" tabIndex={0}>
              <table className={shared.table + " " + styles.returns}><thead><tr><th>Product</th><th>Sold</th><th>Returned</th><th>Return qty</th><th>Amount (PKR)</th></tr></thead>
                <tbody>{detail.items.map((item) => <tr key={item.id}><td><strong>{item.productName}</strong><small>{item.barcode}</small></td><td>{item.qty}</td><td>{item.returnedQty}</td>
                  <td><input type="number" aria-label={"Return quantity for " + item.productName} min={0} max={item.netQty} step={1} placeholder="0" disabled={!item.netQty}
                    value={quantities[item.id] ?? ""} onInput={(event) => {
                      const value = event.currentTarget.value;
                      setQuantities((current) => ({ ...current, [item.id]: value }));
                    }} /></td><td>{money(refunds.get(item.id) ?? 0)}</td></tr>)}</tbody>
              </table>
            </div>
          </> : <p className={styles.hint}>Void reverses the remaining balance and restores {available} remaining {available === 1 ? "item" : "items"} to {detail.sale.campus}. The original sale and any prior returns stay in the record.</p>}
          <div className={styles.reversalFields}>
            <label>Reason<input required maxLength={255} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <label>Refund method<select value={method} onChange={(event) => setMethod(event.target.value)}>
              {(isCredit ? ["Credit Reversal"] : paymentMethods.slice(0, -1)).map((option) => <option key={option}>{option}</option>)}
            </select></label>
            <label>Refund reference (optional)<input maxLength={80} value={reference} onChange={(event) => setReference(event.target.value)} /></label>
          </div>
          <p className={styles.hint}>The refund method is recorded here. For cash, card, or bank payments, complete the refund using that method.</p>
          <footer className={styles.dialogFoot}>
            <strong>Reversal PKR {money(reversalTotal)}</strong>
            <div className={styles.actions}><button className={shared.receiptButton} type="button" onClick={() => { setMode("receipt"); setDetailError(""); }}>Cancel</button>
              <button className={shared.generate + (isReturn ? "" : " " + styles.voidConfirm)} type="submit" disabled={reversalDisabled}>{isReturn ? "Confirm return" : "Confirm void"}</button></div>
          </footer>
        </fieldset>
      </form>}
    </dialog>
    {detail && mode === "receipt" && <div className={styles.printCopy} aria-hidden="true"><SaleReceipt detail={detail} /></div>}
  </section>;
}
