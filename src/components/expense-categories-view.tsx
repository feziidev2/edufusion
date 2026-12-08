"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  BadgeCheck,
  BookOpenCheck,
  FolderPlus,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Search,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./student-vouchers-view.module.css";
import reportStyles from "./student-voucher-report-view.module.css";
import expenseStyles from "./add-manage-expense-view.module.css";
import categoryStyles from "./expense-categories-view.module.css";

/**
 * Expense Management > Expense Categories (PRD).
 *
 *   "Name, code, ledger mapping, campus scope aur Active status >
 *    Save > expense entry mein selectable. Used category archive only;
 *    category change past postings ko silently reclassify na kare."
 *
 * The master grid for the expense categories the expense entry picks
 * from. A USED category (expenses or ledger rows point at it) is
 * archive-only: its identity is frozen because a silent rename would
 * reclassify past postings - the API enforces it with 409 and the row
 * shows a lock chip. There is no delete anywhere: a row leaves the
 * selectable list through ARCHIVE and can come back.
 */

type Row = {
  id: number;
  name: string;
  code: string;
  ledgerAccount: string;
  campusScope: string;
  monthlyBudget: number | null;
  approvalThreshold: number | null;
  isActive: boolean;
  createdAt: string;
  expenseCount: number;
  ledgerCount: number;
  postedSpend: number;
  used: boolean;
};

type Listing = {
  rows: Row[];
  counters: { total: number; active: number; archived: number; used: number };
  userRole: string;
};

const EMPTY_FORM = {
  id: 0,
  name: "",
  code: "",
  ledgerAccount: "",
  campusScope: "All Campuses",
  monthlyBudget: "",
  approvalThreshold: "",
};

const CAMPUSES = ["All Campuses", "Main Campus"];

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error || "Request failed."), { payload: data });
  return data;
}

export default function ExpenseCategoriesView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 12000);
  };

  const [listing, setListing] = useState<Listing | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [status, setStatus] = useState("all");
  const [formOpen, setFormOpen] = useState(false);
  const formHeading = useRef<HTMLHeadingElement | null>(null);
  const formTrigger = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = (await api("/api/expense-categories", { cache: "no-store" })) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The categories could not be listed.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    if (formOpen) formHeading.current?.focus();
  }, [formOpen, form.id]);

  const query = searchText.trim().toLowerCase();
  const shown = (listing?.rows ?? []).filter((row) => {
    const matchesStatus = status === "all" || row.isActive === (status === "active");
    return matchesStatus && `${row.name} ${row.code} ${row.ledgerAccount} ${row.campusScope}`.toLowerCase().includes(query);
  });

  const setField = (key: keyof typeof EMPTY_FORM, value: string | number) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const startNew = () => setForm(EMPTY_FORM);

  const showNew = () => {
    if (form.id) startNew();
    setFormOpen(true);
    if (formOpen) formHeading.current?.focus();
  };

  const startEdit = (row: Row) => {
    if (row.used) {
      notify(`${row.name} is USED (${row.expenseCount} expenses, ${row.ledgerCount} ledger rows) - archive-only. Identity frozen.`);
      return;
    }
    setForm({
      id: row.id,
      name: row.name,
      code: row.code,
      ledgerAccount: row.ledgerAccount,
      campusScope: row.campusScope,
      monthlyBudget: row.monthlyBudget === null ? "" : String(row.monthlyBudget),
      approvalThreshold: row.approvalThreshold === null ? "" : String(row.approvalThreshold),
    });
    setFormOpen(true);
    if (formOpen) formHeading.current?.focus();
  };

  const save = async () => {
    if (!form.name.trim() || !form.code.trim() || !form.ledgerAccount.trim()) {
      notify("Enter a name, code, and ledger mapping.");
      return;
    }
    setBusy(true);
    try {
      const data = (await api("/api/expense-categories", {
        method: "POST",
        body: JSON.stringify({ kind: "save", ...form }),
      })) as { message?: string };
      notify(data.message || "Category saved.");
      startNew();
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The category could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (row: Row) => {
    setBusy(true);
    try {
      const data = (await api("/api/expense-categories", {
        method: "POST",
        body: JSON.stringify({ kind: "toggle", id: row.id }),
      })) as { message?: string };
      notify(data.message || "Category updated.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The category could not be updated.");
    } finally {
      setBusy(false);
    }
  };

  const metricIcons = [BookOpenCheck, BadgeCheck, Lock, Archive];
  const totals = listing
    ? [listing.counters.total, listing.counters.active, listing.counters.used, listing.counters.archived]
    : [];

  return (
    <section className={`dpv-page ${styles.page} ${expenseStyles.page} ${categoryStyles.page}`}>
      <header className={`${styles.hero} ${expenseStyles.hero}`}>
        <div>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>{page.title}</h1>
          <p>Organize expense categories, assign ledger accounts, and set budget limits.</p>
        </div>
        <div className={expenseStyles.heroAction}>
          <button className={`btn secondary ${expenseStyles.newButton}`} disabled={busy} aria-expanded={formOpen} aria-controls={formOpen ? "expense-category-form" : undefined} onClick={(event) => {
            formTrigger.current = event.currentTarget;
            showNew();
          }} type="button">
            <Plus size={18} />New Category
          </button>
        </div>
      </header>

      <section className={styles.metrics} aria-label="Category summary">
        {page.metrics.map((metric, index) => {
          const Icon = metricIcons[index];
          return (
            <article className={styles.metric} key={metric.label}>
              <span className={styles.metricIcon} data-tone={metric.tone}><Icon size={18} /></span>
              <div><span>{index === 2 ? "Locked categories" : metric.label}</span><strong>{totals[index] ?? "—"}</strong></div>
            </article>
          );
        })}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className="form-message saved" role="status">{toast}</div> : null}

      {/* -------- the category form -------- */}
      {formOpen ? (
        <section className={styles.register} id="expense-category-form" aria-labelledby="expense-category-form-heading">
          <div className={styles.sectionHead}>
            <div className={styles.headingGroup}>
              <span className={styles.sectionIcon}><FolderPlus size={19} /></span>
              <div>
                <h2 id="expense-category-form-heading" tabIndex={-1} ref={formHeading}>{form.id ? "Edit category" : "New expense category"}</h2>
                <p>Choose the ledger account and campus scope. Budget rules are optional.</p>
              </div>
            </div>
            <button className="btn secondary" disabled={busy} onClick={() => {
              setFormOpen(false);
              formTrigger.current?.focus();
            }} type="button">Hide form</button>
          </div>
          <div className={`dpv-grid ${expenseStyles.fields}`}>
            <label>
              <span>Name *</span>
              <input
                onChange={(e) => setField("name", e.target.value)}
                placeholder="e.g. Stationery, Maintenance, Rent"
                type="text"
                value={form.name}
              />
            </label>
            <label>
              <span>Code *</span>
              <input
                onChange={(e) => setField("code", e.target.value.toUpperCase())}
                placeholder="e.g. STA / MNT / RNT"
                type="text"
                value={form.code}
              />
            </label>
            <label>
              <span>Ledger mapping *</span>
              <input
                onChange={(e) => setField("ledgerAccount", e.target.value)}
                placeholder="e.g. 5003 · Stationery & Supplies"
                type="text"
                value={form.ledgerAccount}
              />
            </label>
            <label>
              <span>Campus scope *</span>
              <select onChange={(e) => setField("campusScope", e.target.value)} value={form.campusScope}>
                {CAMPUSES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Monthly budget (optional)</span>
              <input
                onChange={(e) => setField("monthlyBudget", e.target.value)}
                placeholder="0.00 - empty means no cap"
                type="number"
                value={form.monthlyBudget}
              />
            </label>
            <label>
              <span>Approval threshold (optional)</span>
              <input
                onChange={(e) => setField("approvalThreshold", e.target.value)}
                placeholder="0.00 - empty means no rule"
                type="number"
                value={form.approvalThreshold}
              />
            </label>
          </div>
          <div className={styles.filterActions}>
            <button className="btn primary" disabled={busy} onClick={() => void save()} type="button">
              <Save size={14} />
              {form.id ? "Update category" : "Save category"}
            </button>
            <button className="btn secondary" disabled={busy} onClick={startNew} type="button">
              Clear
            </button>
          </div>
        </section>
      ) : null}

      <section className={styles.register} aria-labelledby="expense-category-directory">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><BookOpenCheck size={19} /></span>
            <div>
              <h2 id="expense-category-directory">Category directory</h2>
              <p role="status">{loading ? "Loading categories…" : `${shown.length} ${shown.length === 1 ? "category" : "categories"} in this view`}</p>
            </div>
          </div>
          <button className="btn secondary" disabled={loading || busy} onClick={() => void load()} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
        <div className={`dpv-grid ${styles.filters} ${categoryStyles.filters}`}>
          <label className={reportStyles.searchField}>
            <span>Search categories</span>
            <span className={reportStyles.searchControl}>
              <Search size={15} />
              <input onChange={(e) => setSearchText(e.target.value)} placeholder="Name, code, ledger, or campus" type="search" value={searchText} />
            </span>
          </label>
          <label>
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="archived">Archived</option>
            </select>
          </label>
        </div>
        <div className={categoryStyles.directory} aria-busy={loading}>
          {shown.map((row) => (
            <article className={categoryStyles.card} data-archived={!row.isActive} key={row.id} aria-labelledby={`category-name-${row.id}`}>
              <div className={categoryStyles.cardHeading}>
                <div>
                  <span className={categoryStyles.code}>{row.code}</span>
                  <h3 id={`category-name-${row.id}`}>{row.name}</h3>
                </div>
                <span className={row.isActive ? "dpv-chip dpv-chip-green" : "dpv-chip dpv-chip-gray"}>
                  {row.isActive ? "Active" : "Archived"}
                </span>
              </div>
              <dl className={categoryStyles.mapping}>
                <div><dt>Ledger account</dt><dd>{row.ledgerAccount || "Unmapped"}</dd></div>
                <div><dt>Campus</dt><dd>{row.campusScope}</dd></div>
              </dl>
              <dl className={categoryStyles.rules}>
                <div><dt>Monthly budget</dt><dd>{row.monthlyBudget === null ? "No cap" : `PKR ${money(row.monthlyBudget)}`}</dd></div>
                <div><dt>Approval threshold</dt><dd>{row.approvalThreshold === null ? "No rule" : `PKR ${money(row.approvalThreshold)}`}</dd></div>
              </dl>
              <div className={categoryStyles.usage}>
                {row.used ? (
                  <>
                    <p><Lock size={13} /> Mapping locked</p>
                    <small>{row.expenseCount} {row.expenseCount === 1 ? "expense" : "expenses"} · {row.ledgerCount} ledger {row.ledgerCount === 1 ? "entry" : "entries"}</small>
                    <small>Net posted spend PKR {money(row.postedSpend)}</small>
                  </>
                ) : <small>No expenses recorded</small>}
              </div>
              <div className={categoryStyles.actions}>
                {!row.used ? (
                  <button className="btn secondary" disabled={busy} onClick={(event) => {
                    formTrigger.current = event.currentTarget;
                    startEdit(row);
                  }} type="button">Edit</button>
                ) : null}
                <button className={row.isActive ? "btn secondary" : "btn primary"} disabled={busy} onClick={() => void toggle(row)} type="button">
                  <Archive size={14} />{row.isActive ? "Archive" : "Re-activate"}
                </button>
              </div>
            </article>
          ))}
          {!shown.length ? (
            <div className={categoryStyles.empty}>
              <strong>{loading ? "Loading categories…" : listing ? "No matching categories" : "Category directory unavailable"}</strong>
              {listing && (query || status !== "all") ? (
                <button className={styles.reset} onClick={() => {
                  setSearchText("");
                  setStatus("all");
                }} type="button">Clear filters</button>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>
      <p className={styles.note}><Lock size={17} /><span>Used categories keep their original name, code, and ledger mapping. Archiving hides a category from expense entry and preserves its history.</span></p>
    </section>
  );
}
