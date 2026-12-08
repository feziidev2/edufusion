"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowRight,
  FileText,
  Inbox,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { api } from "@/lib/admission-requests";
import styles from "./admission-drafts-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

/**
 * Admission Management > Admission Draft.
 *
 * Every value here comes from /api/admission-applications?status=Draft —
 * counts, class filter options and the table are all derived from the live
 * rows, nothing is hard-coded. Delete is confirmed in a real dialog and the
 * server rules (drafts only, admin only) surface as toasts.
 */

type AdmissionDraft = {
  id: number;
  applicationNo: string;
  status: string;
  fullName: string;
  firstName?: string;
  lastName?: string;
  fatherName?: string;
  className: string;
  sectionName: string;
  sessionName: string;
  campus: string;
  documentCount?: number;
  updatedAt?: string;
  createdAt?: string;
};

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "?"
  );
}

function displayName(row: AdmissionDraft) {
  // The server already joins first + last into full_name — only fall back to
  // the parts when the joined column is empty, or the name renders twice.
  const full = (row.fullName || "").trim() || [row.firstName, row.lastName].filter(Boolean).join(" ").trim();
  return full || "Unnamed draft";
}

/** School-local stamp: "15 Nov 2026 · 20:14". */
function formatStamp(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date
    .toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replace(",", " ·");
}

function daysSince(value?: string) {
  if (!value) return Number.POSITIVE_INFINITY;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return Number.POSITIVE_INFINITY;
  return Math.floor((Date.now() - date.getTime()) / 86_400_000);
}

export default function AdmissionDraftsView({ page }: { page: PageSpec }) {
  const [rows, setRows] = useState<AdmissionDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState("all");
  const [pendingDelete, setPendingDelete] = useState<AdmissionDraft | null>(null);
  const [deleting, setDeleting] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 10000);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const load = useCallback(async () => {
    try {
      const data = await api("/api/admission-applications?status=Draft");
      setRows(Array.isArray(data) ? (data as AdmissionDraft[]) : []);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Admission drafts could not be loaded.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    void load();
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    notify("Draft list refreshed.");
  };

  const classes = useMemo(() => {
    const seen = new Set<string>();
    rows.forEach((row) => {
      const name = (row.className || "").trim();
      if (name) seen.add(name);
    });
    return [...seen].sort();
  }, [rows]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((row) => {
      const inClass = classFilter === "all" || (row.className || "") === classFilter;
      if (!inClass) return false;
      if (!needle) return true;
      return [row.applicationNo, displayName(row), row.className, row.sessionName, row.campus, row.fatherName]
        .some((value) => String(value ?? "").toLowerCase().includes(needle));
    });
  }, [rows, search, classFilter]);

  const metrics = [
    { label: "Drafts", value: rows.length },
    { label: "Updated this week", value: rows.filter((row) => daysSince(row.updatedAt) <= 7).length },
    { label: "Classes touched", value: classes.length },
    { label: "Documents attached", value: rows.reduce((sum, row) => sum + (Number(row.documentCount) || 0), 0) },
  ];

  const openDelete = (row: AdmissionDraft) => {
    setPendingDelete(row);
    setDeleting(false);
    dialogRef.current?.showModal();
  };

  const cancelDelete = () => {
    if (deleting) return;
    setPendingDelete(null);
    dialogRef.current?.close();
  };

  /** The server refuses anything that is not a draft — that reason becomes the toast. */
  const confirmDelete = async () => {
    const row = pendingDelete;
    if (!row || deleting) return;
    setDeleting(true);
    try {
      await api(`/api/admission-applications/${row.id}`, { method: "DELETE" });
      dialogRef.current?.close();
      setPendingDelete(null);
      setDeleting(false);
      notify(`Draft ${row.applicationNo} deleted.`);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The draft could not be deleted.", "bad");
      setDeleting(false);
    }
  };

  const noMatch = !loading && rows.length > 0 && filtered.length === 0;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${styles.workspaceFocus}`}>
      {/* ------------------------------------------------------------ hero */}
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <FileText size={17} /> {page.module}
          </p>
          <h1>Admission drafts</h1>
          <p>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={refreshing || loading} onClick={() => void refresh()} type="button">
              <RefreshCw size={15} className={refreshing ? styles.spin : undefined} />
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
            <Link className={`${base.secondary} ${tabulation.heroLink}`} href="/admissions/new">
              <Plus size={15} /> New draft
            </Link>
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#draft-workspace">
              Draft workspace <ArrowDownRight size={15} />
            </a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div>
            <FileText size={44} />
          </div>
          <span>
            <ArrowRight size={25} />
          </span>
        </div>
      </header>

      {/* --------------------------------------------------------- metrics */}
      <div className={tabulation.metrics} aria-label="Draft summary">
        {metrics.map(({ label, value }) => (
          <div key={label}>
            <span>
              <FileText size={17} aria-hidden="true" />
            </span>
            <div>
              <small>{label}</small>
              <strong>{loading ? "—" : value}</strong>
            </div>
          </div>
        ))}
      </div>

      {/* --------------------------------------------------------- channel */}
      <div className={styles.channel}>
        <span className={styles.channelIcon}>
          <Inbox size={17} />
        </span>
        <div className={styles.channelText}>
          <b>Drafts stay private until submitted</b>
          <div>
            A draft is only visible in this list — it enters the office queue after{" "}
            <b>Submit for Approval</b> inside the Admit Student wizard.
          </div>
        </div>
        <span className={styles.channelTag}>Draft only</span>
        <Link className={styles.channelLink} href="/admissions/requests">
          Admission Requests <ArrowRight size={14} />
        </Link>
      </div>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">
            ×
          </button>
        </div>
      ) : null}

      {error ? (
        <div className={`${styles.toast} ${styles.toastBad}`} role="alert">
          <span>{error}</span>
          <button className={styles.toastX} onClick={() => setError("")} type="button" aria-label="Dismiss">
            ×
          </button>
        </div>
      ) : null}

      {/* ---------------------------------------------------- 01 controls */}
      <section className={styles.panel} id="draft-workspace">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Find a draft</h2>
              <p>Search by application number, student, class, session, campus or father’s name.</p>
            </div>
          </div>
          <span className={styles.count}>
            <Search size={13} /> Showing {filtered.length} of {rows.length}
          </span>
        </div>
        <div className={styles.controls}>
          <label className={styles.search}>
            <Search size={14} />
            <input
              aria-label="Search drafts"
              type="search"
              placeholder="APP-2026…, student name, class…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <select
            aria-label="Filter by class"
            className={styles.classSelect}
            value={classFilter}
            onChange={(event) => setClassFilter(event.target.value)}
          >
            <option value="all">All classes</option>
            {classes.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {search || classFilter !== "all" ? (
            <button
              className={`${styles.btn} ${styles.btnSmall}`}
              type="button"
              onClick={() => {
                setSearch("");
                setClassFilter("all");
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>
      </section>

      {/* --------------------------------------------------------- 02 list */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Saved drafts</h2>
              <p>Applications saved from the Admit Student wizard that are still waiting to be submitted.</p>
            </div>
          </div>
          <span className={styles.count}>Newest edit first</span>
        </div>

        {loading ? (
          <div className={styles.skeleton} aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        ) : filtered.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Application</th>
                  <th scope="col">Student</th>
                  <th scope="col">Class</th>
                  <th scope="col">Session</th>
                  <th scope="col">Updated</th>
                  <th scope="col">Docs</th>
                  <th scope="col" style={{ textAlign: "right" }}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row, index) => (
                  <tr key={row.id}>
                    <td className={styles.rowNo}>{index + 1}</td>
                    <td className={styles.appNo}>
                      <code>{row.applicationNo}</code>
                    </td>
                    <td>
                      <div className={styles.who}>
                        <span className={styles.avatar}>{initials(displayName(row))}</span>
                        <span>
                          <strong>{displayName(row)}</strong>
                          <small>
                            {row.fatherName ? `Father: ${row.fatherName}` : row.campus || "—"}
                          </small>
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong>{row.className || "—"}</strong>
                        <small>
                          {row.sectionName ? `Section ${row.sectionName}` : "No section"}
                          {row.campus ? ` · ${row.campus}` : ""}
                        </small>
                      </div>
                    </td>
                    <td>{row.sessionName || "—"}</td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong>{formatStamp(row.updatedAt)}</strong>
                        <small>{daysSince(row.updatedAt) === 0 ? "Today" : `${daysSince(row.updatedAt)}d ago`}</small>
                      </div>
                    </td>
                    <td>
                      <span className={styles.docs} data-zero={!Number(row.documentCount)}>
                        {Number(row.documentCount) || 0} file
                        {Number(row.documentCount) === 1 ? "" : "s"}
                      </span>
                    </td>
                    <td>
                      <div className={styles.actions}>
                        <Link className={styles.linkBtn} href={`/admissions/new?id=${row.id}`}>
                          Open
                        </Link>
                        <button
                          className={`${styles.btn} ${styles.btnSmall} ${styles.btnDanger}`}
                          type="button"
                          onClick={() => openDelete(row)}
                          aria-label={`Delete draft ${row.applicationNo}`}
                        >
                          <Trash2 size={14} /> Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : noMatch ? (
          <div className={styles.state}>
            <span className={styles.stateIcon}>
              <Search size={22} />
            </span>
            <h3>No drafts match this filter</h3>
            <p>Try a different name or class, or clear the filters to see all {rows.length} drafts.</p>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              type="button"
              onClick={() => {
                setSearch("");
                setClassFilter("all");
              }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className={styles.state}>
            <span className={styles.stateIcon}>
              <Inbox size={22} />
            </span>
            <h3>No admission drafts yet</h3>
            <p>
              Start a new admission and press <b>Save Draft</b> in the wizard — it will appear here until it is
              submitted for approval.
            </p>
            <Link className={`${styles.btn} ${styles.btnPrimary}`} href="/admissions/new">
              <Plus size={15} /> New draft
            </Link>
          </div>
        )}
      </section>

      {/* ---------------------------------------------------------- 03 flow */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>How a draft becomes an admission</h2>
              <p>The draft is one step of the same connected admissions workflow.</p>
            </div>
          </div>
        </div>
        <div className={styles.flow}>
          <article className={styles.flowCard}>
            <span>1</span>
            <b>Continue in the wizard</b>
            <p>Open a draft to finish parents, documents and the fee plan exactly where you left off.</p>
            <Link href="/admissions/new">
              Admit Student <ArrowRight size={13} />
            </Link>
          </article>
          <article className={styles.flowCard}>
            <span>2</span>
            <b>Submit for approval</b>
            <p>The draft leaves this list and enters the Admission Requests queue with a request number.</p>
            <Link href="/admissions/requests">
              Admission Requests <ArrowRight size={13} />
            </Link>
          </article>
          <article className={styles.flowCard}>
            <span>3</span>
            <b>Approved → activated</b>
            <p>Approval reserves the student ID, enrollment and invoice; activation opens the student profile.</p>
            <Link href="/admission-management/admission-reports">
              Admission Reports <ArrowRight size={13} />
            </Link>
          </article>
        </div>
      </section>

      {/* ---------------------------------------------------------- delete */}
      <dialog className={styles.dialog} ref={dialogRef} onCancel={(event) => { event.preventDefault(); cancelDelete(); }}>
        <div className={styles.dialogHead}>
          <Trash2 size={17} />
          <h3>Delete this draft?</h3>
        </div>
        <div className={styles.dialogBody}>
          <p>
            This permanently removes <b>{pendingDelete?.applicationNo}</b> and cannot be undone. Submitted
            applications can never be deleted from here.
          </p>
          {pendingDelete ? (
            <div className={styles.dialogTarget}>
              <span className={styles.avatar}>{initials(displayName(pendingDelete))}</span>
              <span>
                <strong>{displayName(pendingDelete)}</strong>
                <small>
                  {[pendingDelete.className, pendingDelete.sectionName, pendingDelete.campus]
                    .filter(Boolean)
                    .join(" · ") || "No class yet"}
                </small>
              </span>
            </div>
          ) : null}
        </div>
        <div className={styles.dialogActions}>
          <button className={styles.btn} type="button" disabled={deleting} onClick={cancelDelete}>
            Cancel
          </button>
          <button className={`${styles.btn} ${styles.btnDanger}`} type="button" disabled={deleting} onClick={() => void confirmDelete()}>
            {deleting ? "Deleting…" : "Delete draft"}
          </button>
        </div>
      </dialog>
    </section>
  );
}