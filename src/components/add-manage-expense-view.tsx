"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRightLeft,
  BadgeCheck,
  Banknote,
  Ban,
  CheckCircle2,
  Info,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  ClipboardList,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./student-vouchers-view.module.css";
import reportStyles from "./student-voucher-report-view.module.css";
import expenseStyles from "./add-manage-expense-view.module.css";

/**
 * Expense Management > Add / Manage Expense (PRD).
 *
 * Fields: date, campus, category, payee/vendor, amount, description,
 * payment account, method, reference, invoice/receipt attachment aur
 * approval status. Flow: enter DRAFT > duplicate invoice/vendor check
 * on Submit > approver approve / reject > Record Payment/Post with the
 * expense ledger update. Unpaid approved bills and paid expenses are
 * DISTINCT states; a posted expense leaves only through
 * reversal/adjustment; the budget threshold is an optional approval
 * rule that needs the admin override.
 */

type Option = {
  categories: { id: number; name: string; code: string; monthlyBudget: number | null; approvalThreshold: number | null }[];
  accounts: { id: number; name: string; accountType: string; accountReference: string }[];
  campuses: string[];
  periods: string[];
  vendors: string[];
  methods: string[];
  statuses: string[];
};

type Row = {
  id: number;
  expenseNo: string;
  expenseDate: string;
  campus: string;
  categoryName: string;
  vendor: string;
  description: string;
  amount: number;
  accountName: string;
  method: string;
  reference: string;
  attachmentName: string;
  status: string;
  approvedBy: string;
  approvedAt: string;
  postedAt: string;
  rejectionReason: string;
  overBudgetFlag: boolean;
  adjustmentOf: number | null;
  createdBy: string;
};

type Detail = {
  id: number;
  expense_no: string;
  expenseDate: string;
  campus: string;
  categoryName: string;
  categoryCode: string;
  monthlyBudget: number | null;
  vendor: string;
  description: string;
  amount: number;
  accountName: string;
  accountType: string;
  method: string;
  reference: string;
  attachment_name: string;
  status: string;
  adjustment_of: number | null;
  approved_by: string | null;
  approvedAt: string;
  rejectionReason: string;
  postedAt: string;
  posted_by: string | null;
  reversedAt: string;
  reversed_by: string | null;
  reversalNote: string;
  overBudgetFlag: boolean;
  createdBy: string;
  createdAt: string;
  categorySpendThisMonth: number;
};

type LedgerLine = { entryType: string; amount: number; note: string; createdBy: string; createdAt: string };

type Listing = {
  options: Option;
  rows: Row[];
  counters: {
    drafts: number;
    pendingApproval: number;
    approvedUnpaid: number;
    unpaidAmount: number;
    rejected: number;
    reversed: number;
    postedThisMonth: number;
    postedAmountThisMonth: number;
    monthTotal: number;
  };
  budgets: { categoryId: number; name: string; monthlyBudget: number | null; spend: number }[];
  accountBalances: { id: number; name: string; accountType: string; balance: number }[];
  userRole: string;
};

const EMPTY_FORM = {
  id: 0,
  expenseDate: "",
  campus: "Main Campus",
  categoryId: 0,
  vendor: "",
  description: "",
  amount: "",
  accountId: 0,
  method: "Cash",
  reference: "",
  attachmentName: "",
  duplicateForce: false,
};
const EMPTY_FILTERS = { status: "", campus: "", category: "", period: "", search: "" };

function money(value: number | undefined) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error || "Request failed."), { payload: data });
  return data as unknown & { message?: string };
}

function statusChip(status: string) {
  if (status === "Posted") return "dpv-chip dpv-chip-green";
  if (status === "Approved") return "dpv-chip dpv-chip-blue";
  if (status === "Submitted") return "dpv-chip dpv-chip-orange";
  if (status === "Rejected") return "dpv-chip dpv-chip-red";
  if (status === "Reversed") return "dpv-chip dpv-chip-purple";
  return "dpv-chip dpv-chip-gray";
}

export default function AddManageExpenseView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 12000);
  };

  /* ---------------- the register ---------------- */
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [searchText, setSearchText] = useState("");
  const [loading, setLoading] = useState(false);
  const registerRequest = useRef(0);

  const load = useCallback(async (apply: typeof filters) => {
    const request = ++registerRequest.current;
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    Object.entries(apply).forEach(([key, value]) => {
      if (value && (key !== "status" || value !== "all")) params.set(key, value);
    });
    if (!apply.status) params.set("excludeReversed", "1");
    const query = params.toString();
    try {
      const data = (await api(`/api/expense-management${query ? `?${query}` : ""}`, { cache: "no-store" })) as Listing;
      if (request === registerRequest.current) setListing(data);
    } catch (err) {
      if (request === registerRequest.current) setError(err instanceof Error ? err.message : "The expense register could not be listed.");
    } finally {
      if (request === registerRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(EMPTY_FILTERS);
  }, [load]);

  const setFilter = (key: keyof typeof filters, value: string) => {
    const next = { ...filters, [key]: value };
    setFilters(next);
    void load(next);
  };

  const applySearch = () => {
    const next = { ...filters, search: searchText.trim() };
    setFilters(next);
    void load(next);
  };

  /* ---------------- the draft form ---------------- */
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const formHeading = useRef<HTMLHeadingElement | null>(null);
  const newExpenseButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (formOpen) formHeading.current?.focus();
  }, [formOpen, form.id]);

  const setField = (key: keyof typeof EMPTY_FORM, value: string | number | boolean) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const startNew = () => {
    setForm({ ...EMPTY_FORM, expenseDate: new Date().toISOString().slice(0, 10) });
  };

  const showForm = () => {
    if (form.id) {
      startNew();
    } else if (!form.expenseDate) {
      setField("expenseDate", new Date().toISOString().slice(0, 10));
    }
    setFormOpen(true);
    if (formOpen) formHeading.current?.focus();
  };

  const startEdit = (row: Row) => {
    void api(`/api/expense-management?detail=${row.id}`)
      .then((d) => {
        const det = d as unknown as { detail: Detail };
        if (det.detail.status !== "Draft") {
          notify(`${det.detail.expense_no} is ${det.detail.status} - edit is frozen; posted bills leave via reversal/adjustment.`);
          return;
        }
        setForm({
          id: det.detail.id,
          expenseDate: det.detail.expenseDate,
          campus: det.detail.campus,
          categoryId: listing?.options.categories.find((c) => c.name === det.detail.categoryName)?.id ?? 0,
          vendor: det.detail.vendor,
          description: det.detail.description,
          amount: String(det.detail.amount),
          accountId: listing?.options.accounts.find((a) => a.name === det.detail.accountName)?.id ?? 0,
          method: det.detail.method,
          reference: det.detail.reference,
          attachmentName: det.detail.attachment_name,
          duplicateForce: false,
        });
        setFormOpen(true);
        notify(`Editing draft ${det.detail.expense_no}.`);
      })
      .catch((err) => notify(err instanceof Error ? err.message : "The detail could not be opened."));
  };

  const saveDraft = async () => {
    if (!form.vendor || !form.amount || !form.categoryId || !form.accountId || !form.expenseDate) {
      notify("Date, category, vendor, amount and payment account are all required.");
      return;
    }
    setBusy(true);
    try {
      const data = (await api("/api/expense-management", {
        method: "POST",
        body: JSON.stringify({ kind: "save", ...form, amount: Number(form.amount) }),
      })) as { message?: string; id?: number };
      notify(data.message || "Draft saved.");
      startNew();
      await load(filters);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The draft could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- life-cycle actions ---------------- */
  const action = async (kind: string, row: Row, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const data = (await api("/api/expense-management", {
        method: "POST",
        body: JSON.stringify({ kind, id: row.id, ...extra }),
      })) as { message?: string };
      if (data.message) notify(data.message);
      await load(filters);
      return true;
    } catch (err) {
      if (err instanceof Error) {
        const payload = (err as {
          payload?: { duplicates?: unknown[]; overBudget?: boolean; overThreshold?: boolean };
        }).payload;
        if (payload?.duplicates && Array.isArray(payload.duplicates)) {
          const dup = payload.duplicates as { expenseNo?: string; vendor?: string; status?: string; amount?: number; expenseDate?: string }[];
          notify(
            `DUPLICATE CHECK - ${dup
              .map((d) => `${d.expenseNo} · ${d.vendor} · PKR ${money(d.amount)} · ${d.status} · ${d.expenseDate}`)
              .join(" | ")}. Confirm the bill is a separate one, then resubmit with the confirmation tick.`,
          );
        } else if (kind === "approve" && (payload?.overBudget || payload?.overThreshold)) {
          /* the budget rule caught it - hand the row to the admin override dialog */
          setOverrideNote(err.message);
          setOverrideRow(row);
        } else {
          notify(err.message);
        }
      } else notify("The action could not be completed.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitRow = async (row: Row, force = false) => {
    if (force) {
      await action("submit", row, { force: true });
      return;
    }
    /* the duplicate check runs BEFORE submit - the officer sees the doubles */
    try {
      const dup = (await api("/api/expense-management", {
        method: "POST",
        body: JSON.stringify({ kind: "dup-check", id: row.id }),
      })) as unknown as { duplicates?: { expenseNo: string; vendor: string; amount: number; status: string; expenseDate: string }[]; duplicatesExact?: boolean };
      if (dup.duplicates && dup.duplicates.length) {
        notify(
          `DUPLICATE CHECK - ${dup.duplicates
            .map((d) => `${d.expenseNo} · ${d.vendor} · PKR ${money(d.amount)} · ${d.status} · ${d.expenseDate}`)
            .join(" | ")}${dup.duplicatesExact ? " (same vendor + reference + amount)" : ""}. If this bill is genuinely separate, press Submit again to confirm.`,
        );
        setConfirmId(row.id);
        return;
      }
    } catch {
      /* the dup check failing never blocks the flow - submit decides */
    }
    await action("submit", row);
  };

  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [rejectRow, setRejectRow] = useState<Row | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [reverseRow, setReverseRow] = useState<Row | null>(null);
  const [reverseNote, setReverseNote] = useState("");
  const [reverseAdjust, setReverseAdjust] = useState(false);
  const [overrideRow, setOverrideRow] = useState<Row | null>(null);
  const [overrideNote, setOverrideNote] = useState("");
  const [deleteRow, setDeleteRow] = useState<Row | null>(null);
  const deleteHeading = useRef<HTMLHeadingElement | null>(null);
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const reverseHeading = useRef<HTMLHeadingElement | null>(null);
  const reverseTrigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (deleteRow) deleteHeading.current?.focus();
  }, [deleteRow]);

  useEffect(() => {
    if (reverseRow) reverseHeading.current?.focus();
  }, [reverseRow]);

  /* ---------------- detail drill-down ---------------- */
  const [detail, setDetail] = useState<{ detail: Detail; ledger: LedgerLine[]; adjustments: Record<string, unknown>[] } | "loading" | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const detailRequest = useRef(0);

  useEffect(() => {
    if (openId !== null) detailHeading.current?.focus();
  }, [openId]);

  const openDetail = (row: Row) => {
    const request = ++detailRequest.current;
    if (openId === row.id) {
      setOpenId(null);
      setDetail(null);
      detailTrigger.current?.focus();
      return;
    }
    setOpenId(row.id);
    setDetail("loading");
    void api(`/api/expense-management?detail=${row.id}`)
      .then((d) => {
        if (request === detailRequest.current) setDetail(d as { detail: Detail; ledger: LedgerLine[]; adjustments: Record<string, unknown>[] });
      })
      .catch((err) => {
        if (request !== detailRequest.current) return;
        notify(err instanceof Error ? err.message : "The detail could not be opened.");
        setDetail(null);
        setOpenId(null);
      });
  };

  const isAdmin = listing?.userRole === "admin";

  /* ------------- chips under the register head ------------- */
  const chip = (label: string, count: number, tone: string) => (
    <span className={`svr-chip svr-chip-${tone}`}>
      {label}
      <b>{count}</b>
    </span>
  );

  const rows = listing?.rows ?? [];
  const counters = listing?.counters;
  const metrics = counters ? [
    { value: counters.drafts + counters.pendingApproval, detail: `${counters.drafts} drafts · ${counters.pendingApproval} awaiting approval` },
    { value: money(counters.unpaidAmount), detail: `PKR · ${counters.approvedUnpaid} approved ${counters.approvedUnpaid === 1 ? "bill" : "bills"}` },
    { value: money(counters.postedAmountThisMonth), detail: `PKR · ${counters.postedThisMonth} ${counters.postedThisMonth === 1 ? "payment" : "payments"} posted` },
    { value: money(counters.monthTotal), detail: "Approved and posted" },
  ] : [];
  const metricIcons = [ClipboardList, BadgeCheck, Wallet, Banknote];

  return (
    <section className={`dpv-page ${styles.page} ${expenseStyles.page}`}>
      <header className={`${styles.hero} ${expenseStyles.hero}`}>
        <div>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>{page.title}</h1>
          <p>Track vendor bills from draft to approval and payment.</p>
        </div>
        <div className={expenseStyles.heroAction}>
          <button className={`btn secondary ${expenseStyles.newButton}`} aria-expanded={formOpen} aria-controls={formOpen ? "expense-draft-form" : undefined} ref={newExpenseButton} onClick={showForm} type="button">
            <Plus size={18} />New Expense
          </button>
        </div>
      </header>

      <section className={styles.metrics} aria-label="Expense summary">
        {page.metrics.map((metric, index) => {
          const Icon = metricIcons[index];
          return (
            <article className={`${styles.metric} ${expenseStyles.metric}`} key={metric.label}>
              <span className={styles.metricIcon} data-tone={metric.tone}><Icon size={18} /></span>
              <div><span>{metric.label}</span><strong>{metrics[index]?.value ?? "—"}</strong>{metrics[index] ? <small>{metrics[index].detail}</small> : null}</div>
            </article>
          );
        })}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className="form-message saved" role="status">{toast}</div> : null}

      {/* -------- the draft form -------- */}
      {formOpen ? (
        <section id="expense-draft-form" className={`${styles.register} ${expenseStyles.draft} no-print`} aria-labelledby="expense-draft-heading">
          <div className={styles.sectionHead}>
            <div className={styles.headingGroup}>
              <span className={styles.sectionIcon}><ClipboardList size={19} /></span>
              <div>
                <h2 id="expense-draft-heading" tabIndex={-1} ref={formHeading}>{form.id ? `Edit draft #${form.id}` : "New expense draft"}</h2>
                <p>Save the bill as a draft, then submit it from the register for approval.</p>
              </div>
            </div>
            <button className="btn secondary" onClick={() => {
              setFormOpen(false);
              newExpenseButton.current?.focus();
            }} type="button">Hide form</button>
          </div>
          <div className={`dpv-grid ${expenseStyles.fields}`}>
            <label>
              <span>Expense date *</span>
              <input onChange={(e) => setField("expenseDate", e.target.value)} type="date" value={form.expenseDate} />
            </label>
            <label>
              <span>Campus *</span>
              <select onChange={(e) => setField("campus", e.target.value)} value={form.campus}>
                {(listing?.options.campuses ?? ["Main Campus"]).map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Category *</span>
              <select onChange={(e) => setField("categoryId", Number(e.target.value) || 0)} value={form.categoryId}>
                <option value="">Choose category…</option>
                {(listing?.options.categories ?? []).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}{option.monthlyBudget !== null ? ` (budget PKR ${money(option.monthlyBudget)})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Payee / vendor *</span>
              <input
                list="ame-vendors"
                onChange={(e) => setField("vendor", e.target.value)}
                placeholder="Vendor name"
                type="text"
                value={form.vendor}
              />
              <datalist id="ame-vendors">
                {(listing?.options.vendors ?? []).map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </label>
            <label>
              <span>Amount (PKR) *</span>
              <input onChange={(e) => setField("amount", e.target.value)} placeholder="0.00" type="number" value={form.amount} />
            </label>
            <label>
              <span>Payment account *</span>
              <select onChange={(e) => setField("accountId", Number(e.target.value) || 0)} value={form.accountId}>
                <option value="">Choose account…</option>
                {(listing?.options.accounts ?? []).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name} · {option.accountType}
                    {option.accountReference ? ` (${option.accountReference})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Method *</span>
              <select onChange={(e) => setField("method", e.target.value)} value={form.method}>
                {(listing?.options.methods ?? ["Cash", "Bank Transfer", "Cheque", "Mobile Wallet"]).map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Invoice / receipt no.</span>
              <input onChange={(e) => setField("reference", e.target.value)} placeholder="Vendor's bill no." type="text" value={form.reference} />
            </label>
            <label>
              <span>Attachment (name)</span>
              <input onChange={(e) => setField("attachmentName", e.target.value)} placeholder="e.g. invoice-acme-001.pdf" type="text" value={form.attachmentName} />
            </label>
            <label>
              <span>Description</span>
              <input onChange={(e) => setField("description", e.target.value)} placeholder="What was bought and why" type="text" value={form.description} />
            </label>
          </div>
          <div className={styles.filterActions}>
            <button className="btn primary" disabled={busy} onClick={saveDraft} type="button">
              <CheckCircle2 size={14} />
              {form.id ? "Update draft" : "Save draft"}
            </button>
            <button className="btn secondary" disabled={busy} onClick={startNew} type="button">
              Clear
            </button>
          </div>
        </section>
      ) : null}

      {/* -------- budget watch -------- */}
      {listing && listing.budgets.length ? (
        <details className={`${styles.register} ${expenseStyles.budget} no-print`}>
          <summary><strong>Budget watch</strong><span>This month</span></summary>
          <p>Approvals that exceed a category budget require an admin override.</p>
          <div className="ame-budgetgrid">
            {listing.budgets.map((budget) => {
              const pct = budget.monthlyBudget ? Math.min(150, Math.round((budget.spend / budget.monthlyBudget) * 100)) : 0;
              const hot = budget.monthlyBudget !== null && budget.spend > budget.monthlyBudget;
              return (
                <div className={`ame-budget${hot ? " ame-overbudget" : ""}`} key={budget.categoryId}>
                  <div>
                    <b>{budget.name}</b>
                    <small>
                      spent <b>PKR {money(budget.spend)}</b>
                      {budget.monthlyBudget !== null ? <> of PKR {money(budget.monthlyBudget)}</> : " · no budget cap"}
                    </small>
                  </div>
                  {budget.monthlyBudget !== null ? (
                    <div className="ame-budgetbar" role="progressbar" aria-label={`${budget.name} budget used`} aria-valuenow={Math.max(0, Math.min(100, pct))} aria-valuetext={`PKR ${money(budget.spend)} spent of PKR ${money(budget.monthlyBudget)}`}>
                      <div className={hot ? "ame-budgetfill ame-overbudget" : "ame-budgetfill"} style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {listing.accountBalances.length ? (
            <div className="ame-accountsrow">
              {listing.accountBalances.map((account) => (
                <span className="svr-chip svr-chip-gray" key={account.id}>
                  {account.name} ({account.accountType})<b>PKR {money(account.balance)}</b>
                </span>
              ))}
            </div>
          ) : null}
        </details>
      ) : null}

      {/* -------- filters -------- */}
      <section className={`${styles.register} no-print`} aria-labelledby="expense-register-heading">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><Wallet size={20} /></span>
            <div>
              <h2 id="expense-register-heading">Expense register</h2>
              <p role="status">{loading ? "Loading expenses…" : `${rows.length} ${rows.length === 1 ? "expense" : "expenses"} in this view`}</p>
            </div>
          </div>
          <button className="btn secondary" disabled={loading} onClick={applySearch} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
        <div className={`svr-chiprow ${expenseStyles.statusCounts}`}>
            {chip("Drafts", listing?.counters.drafts ?? 0, "gray")}
            {chip("Awaiting approval", listing?.counters.pendingApproval ?? 0, "orange")}
            {chip("Approved · unpaid", listing?.counters.approvedUnpaid ?? 0, "blue")}
            {chip("Paid this month", listing?.counters.postedThisMonth ?? 0, "green")}
            {chip("Rejected", listing?.counters.rejected ?? 0, "red")}
            {chip("Reversed", listing?.counters.reversed ?? 0, "purple")}
        </div>
        <div className={`dpv-grid ${styles.filters} ${expenseStyles.filters}`}>
          <label>
            <span>Status</span>
            <select onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
              <option value="">All except reversed</option>
              <option value="all">All statuses</option>
              {(listing?.options.statuses ?? []).map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Campus</span>
            <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">All campuses</option>
              {(listing?.options.campuses ?? []).map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Category</span>
            <select onChange={(e) => setFilter("category", e.target.value)} value={filters.category}>
              <option value="">All categories</option>
              {(listing?.options.categories ?? []).map((option) => (
                <option key={option.id} value={option.name}>{option.name}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Month</span>
            <select onChange={(e) => setFilter("period", e.target.value)} value={filters.period}>
              <option value="">All months</option>
              {(listing?.options.periods ?? []).map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <label className={reportStyles.searchField}>
            <span>Search</span>
            <span className={reportStyles.searchControl}>
              <Search size={14} />
              <input
                onChange={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applySearch();
                }}
                placeholder="Vendor / reference / expense no…"
                type="text"
                value={searchText}
              />
            </span>
          </label>
        </div>
        <div className={styles.filterActions}>
          <button className="btn secondary" disabled={loading} onClick={applySearch} type="button">
            <Search size={14} />Search
          </button>
          {Object.values(filters).some(Boolean) || searchText ? (
            <button className={styles.reset} onClick={() => {
              setFilters(EMPTY_FILTERS);
              setSearchText("");
              void load(EMPTY_FILTERS);
            }} type="button">Clear filters</button>
          ) : null}
        </div>
        <div className={styles.tableWrap} aria-busy={loading}>
          <table className={`dpv-table ${styles.invoiceTable} ${expenseStyles.table}`} role="table" aria-label="Expenses">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Expense / date</th>
                <th scope="col" role="columnheader">Vendor · category</th>
                <th scope="col" role="columnheader">Amount (PKR)</th>
                <th scope="col" role="columnheader">Payment account</th>
                <th scope="col" role="columnheader">Status</th>
                <th scope="col" role="columnheader">Actions</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.length ? (
                rows.map((row) => (
                  <tr role="row" key={row.id} data-active={openId === row.id}>
                    <td role="cell" className={styles.invoiceCell}>
                      <b>{row.expenseNo}</b>
                      <small>{row.expenseDate} · {row.campus}</small>
                      {row.attachmentName ? <small>attachment: {row.attachmentName}</small> : null}
                    </td>
                    <td role="cell" className={styles.studentCell}>
                      <b>{row.vendor}</b>
                      <small>{row.categoryName}{row.description ? ` · ${row.description}` : ""}</small>
                      {row.reference ? <small>ref: {row.reference}</small> : null}
                      {row.overBudgetFlag ? <small className="svr-overdue">over budget (admin override)</small> : null}
                      {row.adjustmentOf ? <small>adjustment of #{row.adjustmentOf}</small> : null}
                    </td>
                    <td role="cell"><span className={styles.cellLabel}>Amount (PKR)</span><b>{money(row.amount)}</b></td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Payment account</span>
                      <small>{row.accountName}</small>
                      <small>{row.method}{row.reference ? ` · ${row.reference}` : ""}</small>
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Status</span>
                      <span className={statusChip(row.status)}>{row.status}</span>
                      <small>
                        {row.status === "Approved" && row.approvedAt ? `by ${row.approvedBy || "-"} ${row.approvedAt}` : null}
                        {row.status === "Posted" && row.postedAt ? `paid ${row.postedAt}` : null}
                        {row.status === "Rejected" ? row.rejectionReason : null}
                      </small>
                    </td>
                    <td role="cell" className={expenseStyles.actionCell}>
                      <div className="dpv-btnrow">
                        {row.status === "Draft" ? (
                          <>
                            <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => submitRow(row, confirmId === row.id)} type="button">
                              <Send size={12} />
                              {confirmId === row.id ? "Confirm submit" : "Submit"}
                            </button>
                            <button className="btn secondary dpv-smallbtn" onClick={() => startEdit(row)} type="button">
                              Edit
                            </button>
                            {isAdmin ? (
                              <button className="btn secondary danger-action dpv-smallbtn" disabled={busy} onClick={(event) => {
                                deleteTrigger.current = event.currentTarget;
                                setDeleteRow(row);
                              }} type="button">Remove</button>
                            ) : null}
                          </>
                        ) : null}
                        {row.status === "Submitted" ? (
                          <div className="ame-officeslot">
                            {isAdmin ? (
                              <>
                                <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void action("approve", row)} type="button">
                                  <BadgeCheck size={12} />
                                  Approve
                                </button>
                                <button className="btn secondary dpv-smallbtn" onClick={() => setRejectRow(row)} type="button">
                                  <Ban size={12} />
                                  Reject
                                </button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                        {row.status === "Approved" && isAdmin ? (
                          <div className="ame-officeslot">
                            <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void action("post", row)} type="button">
                              <Wallet size={12} />
                              Record Payment
                            </button>
                          </div>
                        ) : null}
                        {row.status === "Posted" && isAdmin ? (
                          <div className="ame-officeslot">
                            <button className="btn secondary danger-action dpv-smallbtn" disabled={busy} onClick={(event) => {
                              reverseTrigger.current = event.currentTarget;
                              setReverseNote("");
                              setReverseAdjust(false);
                              setReverseRow(row);
                            }} type="button">
                              <ArrowRightLeft size={12} />
                              Remove
                            </button>
                          </div>
                        ) : null}
                        <button className="btn secondary dpv-smallbtn" aria-expanded={openId === row.id} onClick={(event) => {
                          detailTrigger.current = event.currentTarget;
                          openDetail(row);
                        }} type="button">
                          {openId === row.id ? "Hide" : "Details"}
                        </button>
                      </div>
                      {!isAdmin && (row.status === "Submitted" || row.status === "Approved" || row.status === "Posted") ? (
                        <small className="dpv-warn"><Info size={12} />Approval / payment office of records - admin only.</small>
                      ) : null}
                    </td>
                  </tr>
                ))
              ) : (
                <tr role="row">
                  <td role="cell" colSpan={6} className={styles.empty}>{loading ? "Loading expenses…" : listing ? "No expenses match this view." : "Expense register unavailable."}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {deleteRow ? (
        <section className={`${styles.preview} no-print`} aria-labelledby="expense-delete-heading">
          <div className={styles.sectionHead}>
            <div className={styles.headingGroup}>
              <div>
                <h2 id="expense-delete-heading" tabIndex={-1} ref={deleteHeading}>Delete draft {deleteRow.expenseNo}?</h2>
                <p>{deleteRow.vendor} · PKR {money(deleteRow.amount)}. Deleting this draft permanently removes it from the register.</p>
              </div>
            </div>
          </div>
          <div className={styles.filterActions}>
            <button className="btn danger" disabled={busy} onClick={async () => {
              if (await action("delete", deleteRow)) {
                if (form.id === deleteRow.id) startNew();
                setDeleteRow(null);
                newExpenseButton.current?.focus();
              }
            }} type="button">Delete draft</button>
            <button className="btn secondary" disabled={busy} onClick={() => {
              setDeleteRow(null);
              deleteTrigger.current?.focus();
            }} type="button">Cancel</button>
          </div>
        </section>
      ) : null}

      {/* -------- reject dialog -------- */}
      {rejectRow ? (
        <div className="advanced-search no-print svr-detail">
          <div className="advanced-search-head">
            <h2>Reject {rejectRow.expenseNo}</h2>
            <small>the reason becomes the bill&rsquo;s record - the vendor hears it from the office</small>
          </div>
          <input
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Why is this bill rejected?"
            type="text"
            value={rejectReason}
          />
          <div className="dpv-btnrow">
            <button
              className="btn primary"
              disabled={busy || !rejectReason.trim()}
              onClick={async () => {
                const ok = await action("reject", rejectRow, { reason: rejectReason.trim() });
                if (ok) {
                  setRejectRow(null);
                  setRejectReason("");
                }
              }}
              type="button"
            >
              Confirm reject
            </button>
            <button className="btn secondary" onClick={() => setRejectRow(null)} type="button">
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {/* -------- reversal dialog -------- */}
      {reverseRow ? (
        <div className="advanced-search no-print svr-detail">
          <div className="advanced-search-head">
            <h2 tabIndex={-1} ref={reverseHeading}>Remove {reverseRow.expenseNo} · PKR {money(reverseRow.amount)}</h2>
            <small>Confirming creates a ledger reversal and moves this expense to Reversed history.</small>
          </div>
          <input
            aria-label="Reversal reason"
            onChange={(e) => setReverseNote(e.target.value)}
            placeholder="Reversal reason (wrong bill, wrong amount, duplicate)"
            type="text"
            value={reverseNote}
          />
          <label className="ame-checkrow">
            <input checked={reverseAdjust} onChange={(e) => setReverseAdjust(e.target.checked)} type="checkbox" />
            <span>Also create a linked adjustment draft to re-enter the corrected bill</span>
          </label>
          <div className="dpv-btnrow">
            <button
              className="btn danger"
              disabled={busy || !reverseNote.trim()}
              onClick={async () => {
                const ok = await action("reverse", reverseRow, { note: reverseNote.trim(), createAdjustment: reverseAdjust });
                if (ok) {
                  setReverseRow(null);
                  setReverseNote("");
                  setReverseAdjust(false);
                }
              }}
              type="button"
            >
              Confirm removal
            </button>
            <button className="btn secondary" disabled={busy} onClick={() => {
              setReverseRow(null);
              reverseTrigger.current?.focus();
            }} type="button">
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {/* -------- admin override dialog (budget rule) -------- */}
      {overrideRow ? (
        <div className="advanced-search no-print svr-detail">
          <div className="advanced-search-head">
            <h2>Admin override · approve {overrideRow.expenseNo} over budget</h2>
            <small>the optional budget rule - the sign-off note stays on the row</small>
          </div>
          <input
            onChange={(e) => setOverrideNote(e.target.value)}
            placeholder="Why is this over-budget approve allowed?"
            type="text"
            value={overrideNote}
          />
          <div className="dpv-btnrow">
            <button
              className="btn primary"
              disabled={busy || !overrideNote.trim()}
              onClick={async () => {
                const ok = await action("approve", overrideRow, { adminOverride: true, note: overrideNote.trim() });
                if (ok) {
                  setOverrideRow(null);
                  setOverrideNote("");
                }
              }}
              type="button"
            >
              Override &amp; approve
            </button>
            <button className="btn secondary" onClick={() => setOverrideRow(null)} type="button">
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {/* -------- detail block -------- */}
      {rows.map((row) =>
        openId === row.id ? (
          <section className={`${styles.preview} ${reportStyles.detail} no-print`} key={`d-${row.id}`} aria-labelledby="expense-detail-heading">
            <div className={styles.sectionHead}>
              <div className={styles.headingGroup}>
                <span className={styles.sectionIcon}><ClipboardList size={19} /></span>
                <div>
                  <h2 id="expense-detail-heading" tabIndex={-1} ref={detailHeading}>Expense details</h2>
                  <p>{row.expenseNo} · {row.vendor}</p>
                </div>
              </div>
              <button className="btn secondary" onClick={() => openDetail(row)} type="button">Close details</button>
            </div>
            {detail && detail !== "loading" ? (
              (() => {
                const d = detail.detail;
                return (
                  <>
                    <dl className="svr-infogrid">
                      <div><dt>Bill</dt><dd><b>{d.expense_no}</b><small>{d.expenseDate} · {d.campus}</small></dd></div>
                      <div><dt>Category</dt><dd>{d.categoryName} ({d.categoryCode})</dd></div>
                      <div><dt>Vendor</dt><dd><b>{d.vendor}</b></dd></div>
                      <div><dt>Amount</dt><dd><b>PKR {money(d.amount)}</b></dd></div>
                      <div><dt>Payment account</dt><dd>{d.accountName} ({d.accountType}) · {d.method}</dd></div>
                      <div><dt>Reference</dt><dd>{d.reference || "-"}</dd></div>
                      <div><dt>Attachment</dt><dd>{d.attachment_name || "-"}</dd></div>
                      <div><dt>Status</dt><dd><span className={statusChip(d.status)}>{d.status}</span></dd></div>
                      <div>
                        <dt>Approval</dt>
                        <dd>
                          {d.approved_by ? (
                            <>
                              approved by {d.approved_by} {d.approvedAt}
                              {d.overBudgetFlag ? <small className="svr-overdue" style={{ display: "block" }}>over budget - admin override</small> : null}
                            </>
                          ) : d.rejectionReason ? (
                            <>rejected: {d.rejectionReason}</>
                          ) : d.reversed_by ? (
                            <>reversed by {d.reversed_by} {d.reversedAt} · {d.reversalNote}</>
                          ) : (
                            "-"
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Budget context</dt>
                        <dd>
                          {d.monthlyBudget !== null ? (
                            <>
                              {d.categoryName} month: PKR {money(d.categorySpendThisMonth)} of PKR {money(d.monthlyBudget)}
                              {d.categorySpendThisMonth > d.monthlyBudget ? <small className="svr-overdue" style={{ display: "block" }}>over the monthly budget</small> : null}
                            </>
                          ) : (
                            "no monthly budget cap for this category"
                          )}
                        </dd>
                      </div>
                    </dl>
                    <div className={reportStyles.detailTable}>
                      <table className="dpv-table">
                        <thead>
                          <tr><th>Expense ledger</th><th>Type</th><th>Amount</th><th>Note</th><th>By · When</th></tr>
                        </thead>
                        <tbody>
                          {detail.ledger.length ? (
                            detail.ledger.map((line, index) => (
                              <tr key={index}>
                                <td><b>{new Date().getFullYear()}-EL</b></td>
                                <td><span className={line.entryType === "Post" ? "dpv-chip dpv-chip-green" : "dpv-chip dpv-chip-purple"}>{line.entryType}</span></td>
                                <td><b>PKR {money(line.amount)}</b></td>
                                <td>{line.note || "-"}</td>
                                <td>{line.createdBy} · {line.createdAt}</td>
                              </tr>
                            ))
                          ) : (
                            <tr><td colSpan={5}>No ledger yet - the bill is {d.status}; the ledger moves only when payment posts.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                );
              })()
            ) : (
              <p className="dpv-footnote">Opening the expense detail…</p>
            )}
          </section>
        ) : null,
      )}
      <p className={styles.note}><ShieldCheck size={17} /><span>Approved bills stay unpaid until payment is recorded. Posted expenses are corrected through a reversal or adjustment.</span></p>
    </section>
  );
}
