"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  Archive,
  ArchiveRestore,
  BookOpenCheck,
  CirclePlus,
  FileSpreadsheet,
  FileText,
  Landmark,
  List,
  Pencil,
  Plus,
  Printer,
  Scale,
  Search,
  ShieldCheck,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { buildPdf } from "@/lib/pdf-table";
import "./fee-types-view.css";

/**
 * Fee Types / Fee Heads (PRD module 17).
 *
 * "head name*, code*, category*, recurring/one-time*, revenue/liability
 *  account mapping*, refundable flag, optional/mandatory, late-fee
 *  applicability aur Active status. Save > fee structures mein available。
 *  Tuition, admission, transport, exam aur refundable security distinct
 *  heads hon. Used head archive ho; historical invoices apna
 *  label/version rakhein."
 *
 * The screen's two hard rules:
 *
 *   - A head any part of billing has used is archived, never deleted.
 *   - Saving a head never rewrites a past invoice: those keep the label
 *     and the head code they billed with.
 */

type Head = {
  id: number;
  name: string;
  code: string;
  campus: string;
  description: string;
  category: string;
  recurring: string;
  accountType: string;
  account: string;
  refundable: boolean;
  chargeScope: string;
  lateFeeApplicable: boolean;
  status: string;
  archivedAt: string;
  archivedBy: string;
  createdAt: string;
  isDemo: number;
  charges: number;
  structures: number;
  plans: number;
};

type Draft = {
  id: number | null;
  name: string;
  code: string;
  campus: string;
  description: string;
  category: string;
  recurring: string;
  accountType: string;
  account: string;
  refundable: boolean;
  chargeScope: string;
  lateFeeApplicable: boolean;
  status: string;
};

const CATEGORIES = ["Tuition", "Admission", "Transport", "Examination", "Library", "Security", "Activity", "Other"];

const ACCOUNTS: Record<string, string[]> = {
  Revenue: ["Fee Income", "Transport Income", "Exam Income", "Other Income"],
  Liability: ["Security Deposits Held", "Advances Payable", "Refundable Deposits"],
};

const PAGE_SIZES = [10, 25, 50, 100];

const emptyDraft: Draft = {
  id: null,
  name: "",
  code: "",
  campus: "Main Campus",
  description: "",
  category: "",
  recurring: "One-time",
  accountType: "Revenue",
  account: "Fee Income",
  refundable: false,
  chargeScope: "Mandatory",
  lateFeeApplicable: false,
  status: "Active",
};

/** Wraps fetch so every caller surfaces the server's error message. */
async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Escapes quotes so a name containing a comma can't break the CSV columns. */
const csvCell = (value: string | number | boolean) => `"${String(value ?? "").replaceAll('"', '""')}"`;

export default function FeeTypesView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"list" | "add">("list");
  const [heads, setHeads] = useState<Head[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; type: string } | null>(null);
  const [statusFilter, setStatusFilter] = useState("All");
  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);

  // Form state. draft.id null means "creating a new head".
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const notify = useCallback((text: string, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3600);
  }, []);

  const load = useCallback(async () => {
    try {
      const data = (await api("/api/fee-types")) as { heads: Head[] };
      setHeads(data.heads);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Fee heads could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial mount fetch. `loading` already starts true, so this only settles state.
  useEffect(() => {
    let active = true;
    api("/api/fee-types")
      .then((data) => {
        if (!active) return;
        setHeads((data as { heads: Head[] }).heads);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Fee heads could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return heads.filter((head) => {
      if (statusFilter !== "All" && head.status !== statusFilter) return false;
      if (!term) return true;
      return `${head.id} ${head.name} ${head.code} ${head.category} ${head.campus} ${head.account}`.toLowerCase().includes(term);
    });
  }, [heads, statusFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageNo = Math.min(currentPage, totalPages);
  const rows = filtered.slice((pageNo - 1) * pageSize, pageNo * pageSize);

  const update = (key: keyof Draft, value: string | boolean) => setDraft((current) => ({ ...current, [key]: value }));

  const openCreate = () => {
    setDraft(emptyDraft);
    setFormError("");
    setTab("add");
  };

  const openEdit = (head: Head) => {
    setDraft({
      id: head.id,
      name: head.name,
      code: head.code,
      campus: head.campus,
      description: head.description,
      category: head.category,
      recurring: head.recurring,
      accountType: head.accountType,
      account: head.account,
      refundable: head.refundable,
      chargeScope: head.chargeScope,
      lateFeeApplicable: head.lateFeeApplicable,
      status: head.status,
    });
    setFormError("");
    setTab("add");
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!draft.name.trim()) {
      setFormError("The head name is required.");
      return;
    }
    if (!draft.code.trim()) {
      setFormError("The head code is required.");
      return;
    }
    setSaving(true);
    try {
      if (draft.id !== null) {
        const result = (await api("/api/fee-types", { method: "PUT", body: JSON.stringify(draft) })) as { message: string };
        notify(result.message);
      } else {
        const result = (await api("/api/fee-types", { method: "POST", body: JSON.stringify(draft) })) as { message: string };
        notify(result.message);
      }
      setDraft(emptyDraft);
      setTab("list");
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The fee head could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const archive = async (head: Head) => {
    if (!window.confirm(`Archive "${head.name}"? It stays in place but is no longer offered to new bills. Its past invoices keep their label.`)) return;
    try {
      const result = (await api("/api/fee-types", {
        method: "PUT",
        body: JSON.stringify({ ...head, status: "Archived", id: head.id }),
      })) as { message: string };
      notify(result.message);
      load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The head could not be archived.", "error");
    }
  };

  const restore = async (head: Head) => {
    try {
      const result = (await api("/api/fee-types", {
        method: "PUT",
        body: JSON.stringify({ ...head, status: "Active", id: head.id }),
      })) as { message: string };
      notify(result.message);
      load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The head could not be restored.", "error");
    }
  };

  const remove = async (head: Head) => {
    if (!window.confirm(`Delete "${head.name}"? Only a head that has never been used on a bill can be deleted.`)) return;
    try {
      const result = (await api(`/api/fee-types?id=${head.id}`, { method: "DELETE" })) as { message: string };
      notify(result.message);
      load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The head could not be deleted.", "error");
    }
  };

  const exportHeader = ["Code", "Head Name", "Campus", "Category", "Type", "Books Against", "Account", "Refundable", "Scope", "Late Fee", "Status", "Usage", "Description"];
  const exportRows = filtered.map((head) => [
    head.code,
    head.name,
    head.campus,
    head.category,
    head.recurring,
    head.accountType,
    head.account,
    head.refundable ? "Yes" : "No",
    head.chargeScope,
    head.lateFeeApplicable ? "Yes" : "No",
    head.status,
    `${head.charges} charges, ${head.structures} structures, ${head.plans} plans`,
    head.description,
  ]);

  const exportCsv = () => {
    const lines = [exportHeader.join(","), ...exportRows.map((row) => row.map(csvCell).join(","))];
    downloadFile("fee-types.csv", "text/csv", lines.join("\n"));
  };

  const exportExcel = () => {
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1"><thead><tr>${exportHeader
      .map((cell) => `<th>${cell}</th>`)
      .join("")}</tr></thead><tbody>${exportRows
      .map((row) => `<tr>${row.map((cell) => `<td>${String(cell ?? "")}</td>`).join("")}</tr>`)
      .join("")}</tbody></table></body></html>`;
    downloadFile("fee-types.xls", "application/vnd.ms-excel", html);
  };

  const exportPdf = () => {
    const pdf = buildPdf({
      title: "Fee Types / Fee Heads",
      subtitle: `Exported from EduFusion Suite - ${exportRows.length} record(s)`,
      columns: exportHeader,
      rows: exportRows,
    });
    downloadFile("fee-types.pdf", "application/pdf", pdf);
  };

  const usedTotal = (head: Head) => head.charges + head.structures + head.plans;

  return (
    <section className="fh-page fh-refresh">
      <section className="page-head fh-hero">
        <div className="fh-hero-copy">
          <p className="eyebrow"><span className="fh-hero-dot" />{page.module} / Billing setup</p>
          <h1>{page.title}</h1>
          <p>Define what your school bills for, where it is recorded, and when it applies.</p>
          <span className="fh-hero-hint">Used heads stay in your history when archived.</span>
        </div>
        <div className="head-actions">
          <button className="btn primary" onClick={openCreate} type="button">
            <Plus size={15} />Add Fee Head
          </button>
        </div>
      </section>

      <section className="metric-grid" aria-label="Fee heads summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon">
              {index === 0 ? <List size={18} /> : index === 1 ? <ShieldCheck size={18} /> : index === 2 ? <BookOpenCheck size={18} /> : <Archive size={18} />}
            </div>
            <span>{metric.label}</span>
            <strong>
              {index === 0
                ? heads.length
                : index === 1
                  ? heads.filter((head) => head.status === "Active").length
                  : index === 2
                    ? heads.filter((head) => head.charges + head.structures + head.plans > 0).length
                    : heads.filter((head) => head.status === "Archived").length}
            </strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      {error && !loading ? <div className="form-message error">{error}</div> : null}

      <div className="tabs" role="tablist" aria-label="Fee head management sections">
        <button className={tab === "list" ? "active" : ""} onClick={() => setTab("list")} type="button">
          <List size={14} /> Fee Heads
        </button>
        <button className={tab === "add" ? "active" : ""} onClick={openCreate} type="button">
          <CirclePlus size={14} /> {draft.id !== null ? "Edit Fee Head" : "Add A Fee Head"}
        </button>
      </div>

      {tab === "add" ? (
        <form className="advanced-search fh-form" onSubmit={submit}>
          <div className="advanced-search-head">
            <h2>{draft.id !== null ? `Edit fee head - ${draft.name || draft.code}` : "Add a fee head"}</h2>
            <button
              className="btn secondary"
              onClick={() => {
                setDraft(emptyDraft);
                setTab("list");
              }}
              type="button"
            >
              <X size={15} />Cancel
            </button>
          </div>
          {formError ? <div className="form-message error">{formError}</div> : null}

          <div className="fh-grid">
            <label>
              <span>Head name <b>*</b></span>
              <input onChange={(event) => update("name", event.target.value)} placeholder="e.g. Tuition Fee" value={draft.name} />
            </label>
            <label>
              <span>Head code <b>*</b></span>
              <input maxLength={30} onChange={(event) => update("code", event.target.value.toUpperCase())} placeholder="e.g. TUI" value={draft.code} />
            </label>
            <label>
              <span>Campus</span>
              <input disabled={draft.id !== null} onChange={(event) => update("campus", event.target.value)} placeholder="e.g. Main Campus" value={draft.campus} />
            </label>
            <label>
              <span>Category <b>*</b></span>
              <select onChange={(event) => update("category", event.target.value)} value={draft.category}>
                <option value="">Select a category</option>
                {CATEGORIES.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Recurring / one-time <b>*</b></span>
              <select onChange={(event) => update("recurring", event.target.value)} value={draft.recurring}>
                <option value="Recurring">Recurring (billed each month)</option>
                <option value="One-time">One-time (billed once)</option>
              </select>
            </label>
            <label>
              <span>Books against <b>*</b></span>
              <select
                onChange={(event) => {
                  const accountType = event.target.value;
                  update("accountType", accountType);
                  update("account", (ACCOUNTS[accountType] ?? [])[0] ?? "");
                }}
                value={draft.accountType}
              >
                <option value="Revenue">Revenue (earned income)</option>
                <option value="Liability">Liability (held, refundable)</option>
              </select>
            </label>
            <label>
              <span>Account mapping <b>*</b></span>
              <select onChange={(event) => update("account", event.target.value)} value={draft.account}>
                {(ACCOUNTS[draft.accountType] ?? []).map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Charge scope</span>
              <select onChange={(event) => update("chargeScope", event.target.value)} value={draft.chargeScope}>
                <option value="Mandatory">Mandatory (every student)</option>
                <option value="Optional">Optional (as applicable)</option>
              </select>
            </label>
            <label className="wide-field fh-note">
              <span>Description</span>
              <input onChange={(event) => update("description", event.target.value)} placeholder="Optional description shown on invoices" value={draft.description} />
            </label>
          </div>

          <div className="fh-toggles">
            <label className="fh-toggle">
              <input disabled={draft.accountType !== "Liability"} onChange={(event) => update("refundable", event.target.checked)} type="checkbox" checked={draft.refundable} />
              <ShieldCheck size={14} />
              <span>Refundable{draft.accountType !== "Liability" ? " - needs a liability account" : ""}</span>
            </label>
            <label className="fh-toggle">
              <input onChange={(event) => update("lateFeeApplicable", event.target.checked)} type="checkbox" checked={draft.lateFeeApplicable} />
              <Scale size={14} />
              <span>Late-fee applicable</span>
            </label>
          </div>

          {draft.refundable ? (
            <div className="fh-liability-note">
              <Landmark size={14} />
              <span>
                A refundable head is a liability: the money is held for the student and returned, not earned. It books
                against {draft.account || "the liability account"}.
              </span>
            </div>
          ) : null}

          {draft.id !== null && draft.status === "Archived" ? (
            <div className="fh-liability-note">
              <Archive size={14} />
              <span>
                This head is archived. Restore it to Active before it is offered to new bills; its past invoices keep
                the label they billed with.
              </span>
            </div>
          ) : null}

          <div className="student-form-actions">
            <button className="btn primary" disabled={saving} type="submit">
              {saving ? "Saving..." : draft.id !== null ? "Update Fee Head" : "Create Fee Head"}
            </button>
          </div>
        </form>
      ) : (
        <article className="records-table-card">
          <div className="promotion-table-head fh-toolbar print-hide">
            <div className="fh-toolbar-intro">
              <div>
                <h2>Fee head directory</h2>
                <p>Find, review, and manage billing categories.</p>
              </div>
              <label className="records-search-box">
                <Search size={16} />
                <input aria-label="Search fee heads" onChange={(event) => { setSearch(event.target.value); setCurrentPage(1); }} placeholder="Search name, code, account..." value={search} />
              </label>
            </div>
            <div className="fh-toolbar-controls">
              <div className="fh-status-filter" aria-label="Filter by status">
                {["All", "Active", "Inactive", "Archived"].map((value) => (
                  <button aria-pressed={statusFilter === value} className={`fh-chip ${statusFilter === value ? "on" : ""}`} key={value} onClick={() => { setStatusFilter(value); setCurrentPage(1); }} type="button">
                    {value}
                  </button>
                ))}
              </div>
              <div className="fh-toolbar-end">
            <label className="records-page-size">
              <select
                onChange={(event) => {
                  setPageSize(Number(event.target.value));
                  setCurrentPage(1);
                }}
                value={pageSize}
              >
                {PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
              <span>entries per page</span>
            </label>
            <div className="records-export-actions">
              <button className="btn export" disabled={loading || !filtered.length} onClick={exportExcel} type="button"><FileSpreadsheet size={14} />Excel</button>
              <button className="btn export csv" disabled={loading || !filtered.length} onClick={exportCsv} type="button"><FileText size={14} />CSV</button>
              <button className="btn export pdf" disabled={loading || !filtered.length} onClick={exportPdf} type="button"><FileText size={14} />PDF</button>
              <button className="btn export print" disabled={loading || !filtered.length} onClick={() => window.print()} type="button"><Printer size={14} />Print</button>
            </div>
              </div>
            </div>
          </div>

          <div className="fh-table-wrap">
            <table className="fh-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Head</th>
                  <th>Category</th>
                  <th>Type</th>
                  <th>Accounting</th>
                  <th>Flags</th>
                  <th>Status</th>
                  <th>Used by</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={9}>Loading fee heads...</td></tr>
                ) : rows.length ? (
                  rows.map((head) => (
                    <tr className={head.status === "Archived" ? "archived" : ""} key={head.id}>
                      <td data-label="Code"><b>{head.code}</b></td>
                      <td data-label="Head">
                        <b>{head.name}</b>
                        <small>
                          {head.description || head.campus}
                          {head.isDemo ? " · sample" : ""}
                        </small>
                      </td>
                      <td data-label="Category">{head.category}</td>
                      <td data-label="Type">{head.recurring}</td>
                      <td data-label="Accounting">
                        <span className={`ar-chip ar-${head.accountType === "Liability" ? "amber" : "blue-chip"}`}>{head.accountType}</span>
                        <small className="fh-account">{head.account}</small>
                      </td>
                      <td data-label="Flags">
                        <div className="fh-flags">
                          {head.refundable ? <em className="on">Refundable</em> : null}
                          {head.chargeScope === "Optional" ? <em>Optional</em> : null}
                          {head.lateFeeApplicable ? <em className="late">Late fee</em> : null}
                          {!head.refundable && head.chargeScope !== "Optional" && !head.lateFeeApplicable ? <span>-</span> : null}
                        </div>
                      </td>
                      <td data-label="Status">
                        <b className={`status ${head.status === "Active" ? "present" : head.status === "Archived" ? "absent" : ""}`}>{head.status}</b>
                        {head.archivedAt ? <small className="fh-account">archived {head.archivedAt}</small> : null}
                      </td>
                      <td data-label="Used by">
                        {usedTotal(head) ? (
                          <small className="fh-usage">
                            {head.charges} charge(s) · {head.structures} structure(s) · {head.plans} plan(s)
                          </small>
                        ) : (
                          <small className="fh-usage unused">never used</small>
                        )}
                      </td>
                      <td className="record-actions" data-label="Actions">
                        <button className="btn secondary" onClick={() => openEdit(head)} type="button"><Pencil size={13} />Edit</button>
                        {head.status === "Archived" ? (
                          <button className="btn secondary" onClick={() => restore(head)} type="button"><ArchiveRestore size={13} />Restore</button>
                        ) : (
                          <button className="btn secondary" onClick={() => archive(head)} type="button"><Archive size={13} />Archive</button>
                        )}
                        <button aria-label={`Delete ${head.name}`} className="btn secondary" disabled={usedTotal(head) > 0} onClick={() => remove(head)} title={usedTotal(head) ? "A used head is archived, not deleted" : "Delete fee head"} type="button"><Trash2 size={13} /></button>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={9}>{search || statusFilter !== "All" ? "No heads match." : "No fee heads yet."}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="promotion-table-head print-hide">
            <span className="records-total">
              {loading ? "" : filtered.length ? `Showing ${(pageNo - 1) * pageSize + 1} to ${Math.min(pageNo * pageSize, filtered.length)} of ${filtered.length} entries` : "No records available."}
            </span>
            <span className="student-form-actions">
              <button className="btn secondary" disabled={pageNo <= 1} onClick={() => setCurrentPage(pageNo - 1)} type="button">Previous</button>
              <button className="btn secondary" disabled={pageNo >= totalPages} onClick={() => setCurrentPage(pageNo + 1)} type="button">Next</button>
            </span>
          </div>
        </article>
      )}

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}

      <p className="fh-footnote">
        <Tag size={13} />
        A used head is archived, never deleted. Saving a new name does not rewrite the past - every historical invoice
        keeps the label and the head code it billed with.
      </p>
    </section>
  );
}
