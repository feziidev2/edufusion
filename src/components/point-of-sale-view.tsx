"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowDown, Barcode, Check, CircleAlert, CreditCard, Package, Plus, Printer,
  ReceiptText, RefreshCw, RotateCcw, ShoppingCart, Store, Trash2, X,
} from "lucide-react";
import { round2 } from "@/lib/fee-rules";
import { posRefunds } from "@/lib/pos-refund";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./point-of-sale-view.module.css";

type Product = { id: number; barcode: string; name: string; category: string; unit: string; sellingPrice: number; stockQty: number };
type CartItem = { product: Product; qty: number; discount: string };
type Sale = { id: number; saleNo: string; campus: string; cashier: string; buyerType: string; buyerId: string; buyerName: string; subtotal: number; discount: number; total: number; paymentMethod: string; paymentReference: string; status: string; ledgerInvoiceId: number | null; createdAt: string; itemCount: number };
type SaleItem = { id: number; productName: string; barcode: string; qty: number; returnedQty: number; unitPrice: number; discount: number; lineTotal: number };
type SaleDetail = { sale: Sale; items: SaleItem[] };
type Listing = {
  campus: string;
  options: { campuses: string[]; paymentMethods: string[]; buyerTypes: string[] };
  products: Product[];
  sales: Sale[];
  userRole: string;
};
type SaleResult = { message: string; saleId: number; saleNo: string; total: number; status: string; ledgerInvoiceId: number | null };

const numberFormat = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number) => numberFormat.format(value);
const lineGross = (item: CartItem) => round2(item.product.sellingPrice * item.qty);
const saleDate = (value: string) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("en-PK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" }) : "—";
};

async function api<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data as T;
}

const canDeleteSale = (status: string) => status === "Completed" || status === "Credit";

function Receipt({ detail }: { detail: SaleDetail }) {
  const { sale, items } = detail;
  return (
    <div className={styles.receipt}>
      <header>
        <ReceiptText size={20} />
        <h2>Sale receipt</h2>
        <strong>{sale.saleNo}</strong>
        <p>{sale.campus} · {saleDate(sale.createdAt)}</p>
      </header>
      <dl>
        <div><dt>Cashier</dt><dd>{sale.cashier}</dd></div>
        <div><dt>Buyer</dt><dd>{sale.buyerName || sale.buyerId || sale.buyerType}</dd></div>
        <div><dt>Payment</dt><dd>{sale.paymentMethod}</dd></div>
        {sale.paymentReference && <div><dt>Reference</dt><dd>{sale.paymentReference}</dd></div>}
        <div><dt>Status</dt><dd>{sale.status}</dd></div>
        {sale.ledgerInvoiceId && <div><dt>Student invoice</dt><dd>{sale.ledgerInvoiceId}</dd></div>}
      </dl>
      <table className={styles.receiptTable}>
        <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Price</th><th scope="col">Net (PKR)</th></tr></thead>
        <tbody>{items.map((item) => (
          <tr key={item.id}><td>{item.productName}</td><td>{item.qty}</td><td>{money(item.unitPrice)}</td><td>{money(item.lineTotal)}</td></tr>
        ))}</tbody>
      </table>
      <dl>
        <div><dt>Subtotal</dt><dd>{money(sale.subtotal)}</dd></div>
        <div><dt>Discount</dt><dd>{money(sale.discount)}</dd></div>
        <div className={styles.receiptTotal}><dt>Total (PKR)</dt><dd>{money(sale.total)}</dd></div>
      </dl>
    </div>
  );
}

export default function PointOfSaleView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Listing | null>(null);
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [buyerType, setBuyerType] = useState("External");
  const [buyerId, setBuyerId] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [paymentReference, setPaymentReference] = useState("");
  const [discount, setDiscount] = useState("");
  const [creditApproved, setCreditApproved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [checkoutError, setCheckoutError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastSale, setLastSale] = useState<SaleResult | null>(null);

  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [detailMode, setDetailMode] = useState<"receipt" | "return" | "delete">("receipt");
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [returnQty, setReturnQty] = useState<Record<number, string>>({});
  const [returnReason, setReturnReason] = useState("");
  const [refundMethod, setRefundMethod] = useState("Cash");
  const [refundReference, setRefundReference] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const posting = useRef(false);
  const campus = data?.campus ?? "";

  const load = useCallback(async (store = "", signal?: AbortSignal) => {
    setLoading(true);
    setCatalogError("");
    try {
      const result = await api<Listing>("/api/pos?campus=" + encodeURIComponent(store), undefined, signal);
      setData(result);
      setCart((current) => current.map((item) => {
        const product = result.products.find((entry) => entry.id === item.product.id);
        return { ...item, product: product ?? { ...item.product, stockQty: 0 } };
      }));
    } catch (error) {
      if (!signal?.aborted) setCatalogError(error instanceof Error ? error.message : "Could not load this store.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Fetch the initial catalog on mount.
    void load("", controller.signal);
    return () => controller.abort();
  }, [load]);

  const term = search.trim().toLowerCase();
  const products = (data?.products ?? []).filter((product) => [product.name, product.barcode, product.category].some((value) => value.toLowerCase().includes(term)));
  const subtotal = round2(cart.reduce((sum, item) => sum + lineGross(item), 0));
  const totalDiscount = round2(cart.reduce((sum, item) => sum + round2(Number(item.discount)), round2(Number(discount))));
  const total = round2(subtotal - totalDiscount);
  const pieceCount = cart.reduce((sum, item) => sum + item.qty, 0);
  const isCredit = paymentMethod === "Credit";
  const invalidCart = cart.some((item) => !Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > item.product.stockQty || Number(item.discount) < 0 || Number(item.discount) > lineGross(item));
  const cartInvalid = invalidCart || Number(discount) < 0 || total < 0;
  const selection = new Map(detail?.items.map((item) => [
    item.id, { returned: item.returnedQty, requested: Number(returnQty[item.id] || 0) },
  ]));
  const amounts = detail ? posRefunds(detail.items, detail.sale.total, selection) : new Map<number, number>();
  const refundTotal = round2([...amounts.values()].reduce((sum, value) => sum + value, 0));
  const selectedQty = [...selection.values()].reduce((sum, entry) => sum + entry.requested, 0);
  const remainingQty = detail?.items.reduce((sum, item) => sum + item.qty - item.returnedQty, 0) ?? 0;
  const creditReturn = detail?.sale.paymentMethod === "Credit";
  const invalidReturn = detail?.items.some((item) => {
    const requested = Number(returnQty[item.id] || 0);
    return !Number.isSafeInteger(requested) || requested < 0 || requested > item.qty - item.returnedQty;
  });
  const controlsBusy = busy || loading || !campus;
  const deleting = detailMode === "delete";
  const reversalDisabled = busy || !returnReason.trim() || (
    deleting ? !detail || !canDeleteSale(detail.sale.status)
      : !selectedQty || invalidReturn || (!!detail?.sale.ledgerInvoiceId && selectedQty !== remainingQty)
  );

  function changeStore(store: string) {
    setSearch("");
    setBuyerId("");
    setBuyerName("");
    setCheckoutError("");
    setNotice("");
    setLastSale(null);
    void load(store);
  }

  function add(product: Product) {
    setCheckoutError("");
    setCart((current) => {
      const existing = current.find((item) => item.product.id === product.id);
      if ((existing?.qty ?? 0) >= product.stockQty) return current;
      return existing
        ? current.map((item) => item === existing ? { ...item, qty: item.qty + 1 } : item)
        : [...current, { product, qty: 1, discount: "" }];
    });
  }

  function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!term || controlsBusy) return;
    const product = products.find((entry) => entry.barcode.toLowerCase() === term) ?? (products.length === 1 ? products[0] : undefined);
    if (!product) return;
    if ((cart.find((item) => item.product.id === product.id)?.qty ?? 0) < product.stockQty) {
      add(product);
      setSearch("");
    }
  }

  async function confirmSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (posting.current || controlsBusy || !cart.length || cartInvalid) return;
    posting.current = true;
    setBusy(true);
    setCheckoutError("");
    setNotice("");
    try {
      const result = await api<SaleResult>("/api/pos", {
        kind: "sale", campus, buyerType, buyerId: buyerType === "External" ? "" : buyerId,
        buyerName: buyerType === "External" ? buyerName : "", paymentMethod, paymentReference,
        discount: Number(discount), creditApproved,
        items: cart.map((item) => ({
          productId: item.product.id, qty: item.qty, unitPrice: item.product.sellingPrice, discount: Number(item.discount),
        })),
      });
      setLastSale(result);
      setNotice(result.message);
      setCart([]);
      setDiscount("");
      setBuyerType("External");
      setBuyerId("");
      setBuyerName("");
      setPaymentMethod("Cash");
      setPaymentReference("");
      setCreditApproved(false);
      await load(campus);
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Could not confirm the sale.");
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }

  async function openDetail(saleId: number, mode: typeof detailMode) {
    setDetailMode(mode);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    setReturnQty({});
    setReturnReason("");
    setRefundReference("");
    dialog.current?.showModal();
    try {
      const result = await api<SaleDetail>("/api/pos?saleId=" + saleId);
      setDetail(result);
      if (mode === "delete" && !canDeleteSale(result.sale.status)) {
        setDetailError("This sale has already been returned or voided.");
      }
      setRefundMethod(result.sale.paymentMethod === "Credit" ? "Credit Reversal" : result.sale.paymentMethod);
      if (mode === "return" && result.sale.ledgerInvoiceId) {
        setReturnQty(Object.fromEntries(result.items.map((item) => [item.id, String(item.qty - item.returnedQty)])));
      }
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Could not open this sale.");
    } finally {
      setDetailLoading(false);
    }
  }

  async function submitReversal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || reversalDisabled || posting.current) return;
    posting.current = true;
    setBusy(true);
    setDetailError("");
    try {
      const fields = { saleId: detail.sale.id, reason: returnReason, refundMethod, refundReference };
      const result = await api<{ message: string }>(
        deleting ? "/api/inventory/manage-sales-record" : "/api/pos",
        deleting ? { ...fields, kind: "void", expectedStatus: detail.sale.status } : {
        ...fields, kind: "return",
        items: [...selection].filter(([, entry]) => entry.requested > 0).map(([saleItemId, entry]) => ({ saleItemId, qty: entry.requested })),
      });
      if (lastSale?.saleId === detail.sale.id) setLastSale(null);
      dialog.current?.close();
      setNotice(result.message);
      await load(campus);
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Could not reverse the sale.");
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><Store size={15} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Scan or find products, build a cart, and record sales at the selected store.</p>
          <div className={shared.actions}>
            <a className={shared.jump} href="#pos-sales"><ArrowDown size={15} />Recent sales</a>
            <button className={shared.export} type="button" disabled={loading || busy} onClick={() => void load(campus)}><RefreshCw size={15} />Refresh</button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.heroStore}>
          <span className={shared.heroIcon}><Store size={19} /></span>
          <label><span>Campus / store</span>
            <select value={campus} disabled={busy || loading || !data?.options.campuses.length || !!cart.length} onChange={(event) => changeStore(event.target.value)}>
              {!campus && <option value="">{loading ? "Loading stores…" : "No store available"}</option>}
              {data?.options.campuses.map((store) => <option key={store}>{store}</option>)}
            </select>
            {cart.length > 0 && <small>Clear the cart to switch stores.</small>}
          </label>
        </div>
      </header>

      {catalogError && <p className={styles.error} role="alert"><CircleAlert size={16} />{catalogError}</p>}
      {notice && <p className={styles.notice} role="status"><Check size={16} />{notice}</p>}

      <div className={styles.workspace}>
        <section className={styles.panel} aria-labelledby="pos-products">
          <div className={styles.heading}>
            <div><h2 id="pos-products"><Package size={17} />Products</h2><p>{products.length} matching products</p></div>
          </div>
          <form className={styles.search} onSubmit={scan}>
            <Barcode size={19} />
            <label className={shared.srOnly} htmlFor="pos-search">Search products or barcode</label>
            <input id="pos-search" type="search" placeholder="Search products or scan barcode" value={search} onChange={(event) => setSearch(event.target.value)} disabled={!campus || busy} />
          </form>
          <ul className={styles.products} aria-label="Products in selected store" aria-busy={loading}>
            {products.map((product) => {
              const inCart = cart.find((item) => item.product.id === product.id)?.qty ?? 0;
              return (
                <li key={product.id}>
                  <span className={styles.productIcon}><Package size={17} /></span>
                  <div className={styles.productName}>
                    <strong>{product.name}</strong>
                    <small>{product.category || product.unit} · {product.barcode}</small>
                    <span className={styles.stock} data-level={product.stockQty <= 5 ? "low" : "enough"}>{product.stockQty > 0 ? product.stockQty + " in stock" : "Out of stock"}</span>
                  </div>
                  <div className={styles.productAction}>
                    <strong>PKR {money(product.sellingPrice)}</strong>
                    <button className={shared.receiptButton} type="button" aria-label={"Add " + product.name} disabled={controlsBusy || inCart >= product.stockQty} onClick={() => add(product)}><Plus size={15} />Add</button>
                  </div>
                </li>
              );
            })}
            {!products.length && <li className={styles.empty}>{loading ? "Loading products…" : "No products found for this store and search."}</li>}
          </ul>
        </section>

        <section className={styles.panel} aria-labelledby="pos-cart">
          <div className={styles.heading}>
            <div><h2 id="pos-cart"><ShoppingCart size={17} />Cart</h2><p>{pieceCount} {pieceCount === 1 ? "item" : "items"}</p></div>
            {!!cart.length && <button className={shared.receiptButton} disabled={busy} type="button" onClick={() => { setCart([]); setDiscount(""); setCheckoutError(""); }}><Trash2 size={14} />Clear cart</button>}
          </div>
          <form onSubmit={confirmSale}>
            <fieldset className={styles.form} disabled={busy}>
              {cart.length ? (
                <div className={styles.cartLines}>
                  {cart.map((item) => (
                    <div className={styles.cartLine} key={item.product.id}>
                      <div><strong>{item.product.name}</strong><small>PKR {money(item.product.sellingPrice)} each</small></div>
                      <label>Qty<input aria-label={"Quantity for " + item.product.name} type="number" min={1} max={item.product.stockQty} step={1} required value={item.qty || ""} onInput={(event) => {
                        const qty = event.currentTarget.valueAsNumber || 0;
                        setCart((current) => current.map((line) => line.product.id === item.product.id ? { ...line, qty } : line));
                      }} /></label>
                      <label>Discount<input aria-label={"Discount for " + item.product.name} type="number" min={0} max={lineGross(item)} step=".01" value={item.discount} placeholder="0.00" onInput={(event) => {
                        const value = event.currentTarget.value;
                        setCart((current) => current.map((line) => line.product.id === item.product.id ? { ...line, discount: value } : line));
                      }} /></label>
                      <div className={styles.lineTotal}><small>Line total</small><strong>{money(lineGross(item) - Number(item.discount))}</strong></div>
                      <button className={styles.iconButton} type="button" aria-label={"Remove " + item.product.name} onClick={() => setCart((current) => current.filter((line) => line.product.id !== item.product.id))}><Trash2 size={16} /></button>
                    </div>
                  ))}
                </div>
              ) : <p className={styles.emptyCart}><ShoppingCart size={23} />Add products to start a sale.</p>}

              <div className={styles.checkout}>
                <h3><CreditCard size={16} />Buyer and payment</h3>
                <div className={styles.inputs}>
                  <label>Buyer type<select value={buyerType} onChange={(event) => { setBuyerType(event.target.value); setBuyerId(""); setBuyerName(""); }}>
                    {(data?.options.buyerTypes ?? ["External"]).map((type) => <option key={type}>{type}</option>)}
                  </select></label>
                  {buyerType === "External"
                    ? <label>Buyer name <small>(optional)</small><input value={buyerName} maxLength={160} onChange={(event) => setBuyerName(event.target.value)} /></label>
                    : <label>{buyerType === "Student" ? "Admission ID" : "Employee ID"}<input required value={buyerId} maxLength={40} onChange={(event) => setBuyerId(event.target.value)} /></label>}
                  <label>Payment method<select value={paymentMethod} onChange={(event) => { setPaymentMethod(event.target.value); setPaymentReference(""); setCreditApproved(false); }}>
                    {(data?.options.paymentMethods ?? ["Cash"]).map((method) => <option key={method}>{method}</option>)}
                  </select></label>
                  <label>Payment reference <small>(optional)</small><input value={paymentReference} maxLength={80} onChange={(event) => setPaymentReference(event.target.value)} /></label>
                  <label>Sale discount (PKR)<input type="number" min={0} step=".01" placeholder="0.00" value={discount} onInput={(event) => setDiscount(event.currentTarget.value)} /></label>
                </div>
                {isCredit && <label className={styles.check}><input type="checkbox" checked={creditApproved} required onChange={(event) => setCreditApproved(event.target.checked)} />Approve credit sale{buyerType === "Student" ? " and create the student invoice" : ""}</label>}
              </div>
              <div className={styles.total}>
                <dl aria-live="polite">
                  <div><dt>Subtotal</dt><dd>{money(subtotal)}</dd></div>
                  <div><dt>Discount</dt><dd>{money(totalDiscount)}</dd></div>
                  <div><dt>Amount due</dt><dd>PKR {money(total)}</dd></div>
                </dl>
                <button className={shared.generate} type="submit" disabled={controlsBusy || !cart.length || cartInvalid || (isCredit && !creditApproved)}><Check size={17} />{busy ? "Processing…" : "Confirm sale"}</button>
                {cartInvalid && <p className={styles.inlineError} role="alert">Check quantities against stock and make sure discounts stay within the sale amount.</p>}
                {checkoutError && <p className={styles.inlineError} role="alert">{checkoutError}</p>}
              </div>
            </fieldset>
          </form>
          {lastSale && <div className={styles.lastSale}><span><strong>{lastSale.saleNo}</strong> · PKR {money(lastSale.total)}</span><button className={shared.receiptButton} disabled={busy} onClick={() => void openDetail(lastSale.saleId, "receipt")} type="button"><ReceiptText size={15} />View receipt</button></div>}
        </section>
      </div>

      <section className={styles.panel} id="pos-sales" aria-labelledby="pos-sales-heading">
        <div className={styles.heading}><div><h2 id="pos-sales-heading"><ReceiptText size={17} />Recent sales</h2><p>{campus || "Selected store"} · Latest 30 sales</p></div></div>
        <div className={shared.tableWrap} role="region" aria-label="Recent sales table" tabIndex={0}>
          <table className={shared.table + " " + styles.salesTable}>
            <thead><tr><th>Sale</th><th>Buyer</th><th>Lines</th><th>Total (PKR)</th><th>Payment</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {data?.sales.map((sale) => (
                <tr key={sale.id}>
                  <td><strong>{sale.saleNo}</strong><small>{saleDate(sale.createdAt)}</small></td>
                  <td>{sale.buyerName || sale.buyerId || sale.buyerType}<small>{sale.buyerName || sale.buyerId ? sale.buyerType : ""}</small></td>
                  <td>{sale.itemCount}</td><td><strong>{money(sale.total)}</strong></td><td>{sale.paymentMethod}</td>
                  <td><span className={styles.status} data-status={sale.status}>{sale.status}</span></td>
                  <td><div className={styles.rowActions}>
                    <button className={shared.receiptButton} disabled={busy} onClick={() => void openDetail(sale.id, "receipt")} type="button"><ReceiptText size={14} />Receipt</button>
                    {data.userRole === "admin" && !["Returned", "Void"].includes(sale.status) && <button className={shared.receiptButton} disabled={busy} onClick={() => void openDetail(sale.id, "return")} type="button"><RotateCcw size={14} />Return</button>}
                    {data.userRole === "admin" && canDeleteSale(sale.status) && <button className={shared.receiptButton + " " + styles.deleteButton} disabled={busy} onClick={() => void openDetail(sale.id, "delete")} type="button"><Trash2 size={14} />Delete</button>}
                  </div></td>
                </tr>
              ))}
              {!data?.sales.length && <tr><td colSpan={7}>{loading ? "Loading recent sales…" : "No sales for this store yet."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="pos-dialog-title" onClose={() => setDetail(null)} onCancel={(event) => { if (busy || detailLoading) event.preventDefault(); }}>
        <header className={shared.dialogHead}>
          <h2 id="pos-dialog-title">{detailMode === "receipt" ? "Receipt" : deleting ? "Delete sale" : "Return items"}{detail && " · " + detail.sale.saleNo}</h2>
          <button className={styles.iconButton} type="button" aria-label="Close" disabled={busy || detailLoading} onClick={() => dialog.current?.close()}><X size={19} /></button>
        </header>
        {detailLoading && <p className={styles.empty}>Loading sale…</p>}
        {detailError && <p className={styles.dialogError} role="alert">{detailError}</p>}
        {detail && detailMode === "receipt" && <>
          <Receipt detail={detail} />
          <footer className={styles.dialogFoot}><button type="button" className={shared.generate} onClick={() => window.print()}><Printer size={16} />Print receipt</button></footer>
        </>}
        {detail && detailMode !== "receipt" && (
          <form className={styles.returnForm} onSubmit={submitReversal}>
            <fieldset className={styles.form} disabled={busy}>
              {deleting ? <p className={styles.returnHint}>The sale will be marked Void. Stock will be restored to {detail.sale.campus}, and the original receipt will stay in sales history.</p>
                : detail.sale.ledgerInvoiceId && <p className={styles.returnHint}>Return all remaining items together to reverse the linked unpaid student invoice.</p>}
              {!deleting && <div className={shared.tableWrap} role="region" aria-label="Return items table" tabIndex={0}>
                <table className={shared.table + " " + styles.returnTable}>
                  <thead><tr><th>Product</th><th>Sold</th><th>Returned</th><th>Return qty</th><th>Refund (PKR)</th></tr></thead>
                  <tbody>{detail.items.map((item) => (
                    <tr key={item.id}>
                      <td><strong>{item.productName}</strong><small>{item.barcode}</small></td>
                      <td>{item.qty}</td><td>{item.returnedQty}</td>
                      <td><input aria-label={"Return quantity for " + item.productName} type="number" min={0} max={item.qty - item.returnedQty} step={1} value={returnQty[item.id] ?? ""} placeholder="0" disabled={item.qty <= item.returnedQty} onInput={(event) => {
                        const value = event.currentTarget.value;
                        setReturnQty((current) => ({ ...current, [item.id]: value }));
                      }} /></td>
                      <td>{money(amounts.get(item.id) ?? 0)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>}
              <div className={styles.inputs}>
                <label>{deleting ? "Reason for deletion" : "Return reason"}<input value={returnReason} required maxLength={255} onChange={(event) => setReturnReason(event.target.value)} /></label>
                <label>Refund method<select value={refundMethod} onChange={(event) => setRefundMethod(event.target.value)}>
                  {(creditReturn ? ["Credit Reversal"] : ["Cash", "Card", "Bank Transfer", "Mobile Wallet"]).map((method) => <option key={method}>{method}</option>)}
                </select></label>
                <label>Refund reference <small>(optional)</small><input maxLength={80} value={refundReference} onChange={(event) => setRefundReference(event.target.value)} /></label>
              </div>
              <footer className={styles.dialogFoot}>
                <strong>{deleting ? "Reversal" : "Refund"} PKR {money(deleting ? detail.sale.total : refundTotal)}</strong>
                {deleting && <button className={shared.receiptButton} type="button" onClick={() => dialog.current?.close()}>Cancel</button>}
                <button className={shared.generate + (deleting ? " " + styles.deleteConfirm : "")} type="submit" disabled={reversalDisabled}>
                  {deleting ? <><Trash2 size={15} />Confirm delete</> : <><RotateCcw size={15} />Confirm return</>}
                </button>
              </footer>
            </fieldset>
          </form>
        )}
      </dialog>
      {detail && detailMode === "receipt" && <div className={styles.printCopy} aria-hidden="true"><Receipt detail={detail} /></div>}
    </section>
  );
}
