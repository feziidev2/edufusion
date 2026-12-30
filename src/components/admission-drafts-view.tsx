"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  FileText,
  GraduationCap,
  Inbox,
  LayoutGrid,
  Paperclip,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  Send,
  Trash2,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { api } from "@/lib/admission-requests";
import styles from "./admission-drafts-view.module.css";

/**
 * Admission Management > Admission Draft.
 *
 * Every value here comes from /api/admission-applications?status=Draft —
 * counts, class filter options and the table/cards are all derived from the
 * live rows, nothing is hard-coded. Delete is confirmed in a real dialog and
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
  return Math.max(0, Math.floor((Date.now() - date.getTime()) / 86_400_000));
}

function relativeAge(value?: string) {
  const days = daysSince(value);
  if (!Number.isFinite(days)) return "—";
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${days}d ago`;
}

export default function AdmissionDraftsView({ page }: { page: PageSpec }) {
  const [rows, setRows] = useState<AdmissionDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState("all");
  const [view, setView] = useState<"table" | "cards">("table");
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

  const updatedThisWeek = useMemo(
    () => rows.filter((row) => daysSince(row.updatedAt) <= 7).length,
    [rows],
  );
  const totalDocs = useMemo(
    () => rows.reduce((sum, row) => sum + (Number(row.documentCount) || 0), 0),
    [rows],
  );

  const metrics = [
    {
      label: "Saved Drafts",
      value: rows.length,
      detail: "Private until submitted",
      tone: "teal" as const,
      icon: FileText,
    },
    {
      label: "Updated This Week",
      value: updatedThisWeek,
      detail: "Active in last 7 days",
      tone: "blue" as const,
      icon: CalendarClock,
    },
    {
      label: "Classes Touched",
      value: classes.length,
      detail: "Across open grades",
      tone: "amber" as const,
      icon: GraduationCap,
    },
    {
      label: "Documents Attached",
      value: totalDocs,
      detail: "Uploaded files ready",
      tone: "emerald" as const,
      icon: Paperclip,
    },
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

  const isFiltered = Boolean(search.trim()) || classFilter !== "all";
  const noMatch = !loading && rows.length > 0 && filtered.length === 0;

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------ hero */}
      <header className={styles.hero}>
        <div className={styles.heroTop}>
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              {page.module}
            </p>
            <h1 className={styles.heroTitle}>Admission drafts</h1>
            <p className={styles.heroLead}>{page.subtitle}</p>
            <div className={styles.heroActions}>
              <Link className={styles.heroBtnPrimary} href="/admissions/new">
                <Plus size={15} /> New draft
              </Link>
              <button
                className={styles.heroBtnGhost}
                disabled={refreshing || loading}
                onClick={() => void refresh()}
                type="button"
              >
                <RefreshCw size={14} className={refreshing ? styles.spin : undefined} />
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
              <Link className={styles.heroBtnGhost} href="/admissions/requests">
                <Send size={14} /> Requests queue
              </Link>
            </div>
          </div>

          <aside className={styles.heroPipeline} aria-label="Admission workflow stages">
            <span className={styles.pipelineLabel}>Workflow</span>
            <ol className={styles.pipelineSteps}>
              <li className={styles.pipelineStepActive}>
                <FileText size={14} />
                <div>
                  <strong>Draft</strong>
                  <small>{loading ? "—" : rows.length} saved</small>
                </div>
              </li>
              <li className={styles.pipelineStep}>
                <Send size={14} />
                <div>
                  <strong>Requests</strong>
                  <small>Office review</small>
                </div>
              </li>
              <li className={styles.pipelineStep}>
                <CheckCircle2 size={14} />
                <div>
                  <strong>Active</strong>
                  <small>Student profile</small>
                </div>
              </li>
            </ol>
          </aside>
        </div>
      </header>

      {/* --------------------------------------------------------- metrics */}
      <div className={styles.metrics} aria-label="Draft summary">
        {metrics.map(({ label, value, detail, tone, icon: Icon }) => (
          <div className={styles.metric} key={label}>
            <span className={styles.metricIcon} data-tone={tone}>
              <Icon size={18} aria-hidden="true" />
            </span>
            <div className={styles.metricText}>
              <span className={styles.metricLabel}>{label}</span>
              <strong className={styles.metricValue}>{loading ? "—" : value}</strong>
              <small className={styles.metricDetail}>{detail}</small>
            </div>
          </div>
        ))}
      </div>

      {/* --------------------------------------------------------- notices */}
      <div className={styles.channel}>
        <span className={styles.channelIcon}>
          <Inbox size={16} aria-hidden="true" />
        </span>
        <div className={styles.channelText}>
          <strong>Drafts stay private until submitted.</strong>{" "}
          <span>
            They only move into the office queue after you click <b>Submit for Approval</b> inside the Admit Student wizard.
          </span>
        </div>
        <span className={styles.channelTag}>Draft only</span>
        <Link className={styles.channelLink} href="/admissions/requests">
          View requests <ArrowRight size={13} />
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

      {/* ------------------------------------------------------- workspace */}
      <section className={styles.panel} id="draft-workspace">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.stepBadge}>01</span>
            <div>
              <h2>Saved drafts</h2>
              <p>Applications saved from the Admit Student wizard waiting to be completed and submitted.</p>
            </div>
          </div>
          <div className={styles.panelAside}>
            <span className={styles.resultChip}>
              Showing <b>{filtered.length}</b> of <b>{rows.length}</b>
            </span>
            <div className={styles.viewToggle} role="group" aria-label="Change view">
              <button
                type="button"
                aria-pressed={view === "table"}
                onClick={() => setView("table")}
              >
                <Rows3 size={13} /> Table
              </button>
              <button
                type="button"
                aria-pressed={view === "cards"}
                onClick={() => setView("cards")}
              >
                <LayoutGrid size={13} /> Cards
              </button>
            </div>
          </div>
        </div>

        <div className={styles.toolbar}>
          <label className={styles.search}>
            <Search size={15} aria-hidden="true" />
            <input
              aria-label="Search drafts"
              type="search"
              placeholder="Search APP no., student name, class, session, campus or father…"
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
          {isFiltered ? (
            <button
              className={styles.btnGhost}
              type="button"
              onClick={() => {
                setSearch("");
                setClassFilter("all");
              }}
            >
              Clear filters
            </button>
          ) : null}
          <span className={styles.sortHint}>Newest edit first</span>
        </div>

        {loading ? (
          <div className={styles.skeleton} aria-label="Loading drafts" role="status">
            <i />
            <i />
            <i />
            <i />
          </div>
        ) : filtered.length ? (
          view === "table" ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col" className={styles.colNo}>#</th>
                    <th scope="col">Application</th>
                    <th scope="col">Student</th>
                    <th scope="col">Class &amp; Campus</th>
                    <th scope="col">Session</th>
                    <th scope="col">Last Updated</th>
                    <th scope="col">Docs</th>
                    <th scope="col" className={styles.colActions}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row, index) => (
                    <tr key={row.id}>
                      <td className={styles.rowNo}>{index + 1}</td>
                      <td>
                        <code className={styles.appNo}>{row.applicationNo}</code>
                      </td>
                      <td>
                        <div className={styles.who}>
                          <span className={styles.avatar}>{initials(displayName(row))}</span>
                          <div className={styles.whoMeta}>
                            <strong>{displayName(row)}</strong>
                            <small>
                              {row.fatherName ? `Father: ${row.fatherName}` : row.campus || "—"}
                            </small>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className={styles.cellStack}>
                          <strong>{row.className || "Unassigned"}</strong>
                          <small>
                            {row.sectionName ? `Section ${row.sectionName}` : "No section"}
                            {row.campus ? ` · ${row.campus}` : ""}
                          </small>
                        </div>
                      </td>
                      <td>
                        <span className={styles.sessionText}>{row.sessionName || "—"}</span>
                      </td>
                      <td>
                        <div className={styles.cellStack}>
                          <strong>{formatStamp(row.updatedAt)}</strong>
                          <small className={styles.agePill} data-fresh={daysSince(row.updatedAt) <= 1}>
                            {relativeAge(row.updatedAt)}
                          </small>
                        </div>
                      </td>
                      <td>
                        <span className={styles.docs} data-zero={!Number(row.documentCount)}>
                          <Paperclip size={11} aria-hidden="true" />
                          {Number(row.documentCount) || 0}
                        </span>
                      </td>
                      <td>
                        <div className={styles.actions}>
                          <Link className={styles.openBtn} href={`/admissions/new?id=${row.id}`}>
                            Open <ArrowRight size={13} />
                          </Link>
                          <button
                            className={styles.deleteBtn}
                            type="button"
                            onClick={() => openDelete(row)}
                            aria-label={`Delete draft ${row.applicationNo}`}
                            title="Delete draft"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className={styles.cardGrid}>
              {filtered.map((row) => (
                <article className={styles.draftCard} key={row.id}>
                  <div className={styles.draftCardTop}>
                    <span className={styles.avatarLg}>{initials(displayName(row))}</span>
                    <div className={styles.draftCardTitle}>
                      <code className={styles.appNo}>{row.applicationNo}</code>
                      <h3>{displayName(row)}</h3>
                      <p>{row.fatherName ? `Father: ${row.fatherName}` : row.campus || "—"}</p>
                    </div>
                  </div>
                  <div className={styles.draftCardMeta}>
                    <span className={styles.metaPill}>{row.className || "Unassigned"}</span>
                    {row.sectionName ? <span className={styles.metaPillSoft}>Sec {row.sectionName}</span> : null}
                    {row.sessionName ? <span className={styles.metaPillSoft}>{row.sessionName}</span> : null}
                    <span className={styles.docs} data-zero={!Number(row.documentCount)}>
                      <Paperclip size={11} aria-hidden="true" /> {Number(row.documentCount) || 0}
                    </span>
                  </div>
                  <div className={styles.draftCardFoot}>
                    <span className={styles.cardStamp}>
                      {formatStamp(row.updatedAt)} · {relativeAge(row.updatedAt)}
                    </span>
                    <div className={styles.actions}>
                      <button
                        className={styles.deleteBtn}
                        type="button"
                        onClick={() => openDelete(row)}
                        aria-label={`Delete draft ${row.applicationNo}`}
                        title="Delete draft"
                      >
                        <Trash2 size={14} />
                      </button>
                      <Link className={styles.openBtn} href={`/admissions/new?id=${row.id}`}>
                        Open <ArrowRight size={13} />
                      </Link>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )
        ) : noMatch ? (
          <div className={styles.state}>
            <span className={styles.stateIcon}>
              <Search size={22} />
            </span>
            <h3>No drafts match this filter</h3>
            <p>Try a different name or class, or clear the filters to view all {rows.length} drafts.</p>
            <button
              className={styles.btnPrimary}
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
              Start a new admission and click <b>Save Draft</b> in the wizard — it will appear here until it is
              submitted for approval.
            </p>
            <Link className={styles.btnPrimary} href="/admissions/new">
              <Plus size={15} /> Create first draft
            </Link>
          </div>
        )}
      </section>

      {/* ------------------------------------------------------- workflow */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.stepBadge}>02</span>
            <div>
              <h2>How a draft becomes an admission</h2>
              <p>Each draft moves through the same connected admissions pipeline.</p>
            </div>
          </div>
        </div>
        <div className={styles.flow}>
          <article className={styles.flowCard}>
            <div className={styles.flowTop}>
              <span className={styles.flowNum}>01</span>
              <span className={styles.flowIcon}><FileText size={16} /></span>
            </div>
            <h3>Continue in the wizard</h3>
            <p>Open any draft to finish parents, documents and the fee plan right where you left off.</p>
            <Link href="/admissions/new">
              Admit Student <ArrowRight size={13} />
            </Link>
          </article>
          <article className={styles.flowCard}>
            <div className={styles.flowTop}>
              <span className={styles.flowNum}>02</span>
              <span className={styles.flowIcon}><Send size={16} /></span>
            </div>
            <h3>Submit for approval</h3>
            <p>The draft leaves this list and enters the Admission Requests queue with a request number.</p>
            <Link href="/admissions/requests">
              Admission Requests <ArrowRight size={13} />
            </Link>
          </article>
          <article className={styles.flowCard}>
            <div className={styles.flowTop}>
              <span className={styles.flowNum}>03</span>
              <span className={styles.flowIcon}><CheckCircle2 size={16} /></span>
            </div>
            <h3>Approved → activated</h3>
            <p>Approval reserves the student ID, enrollment and invoice; activation opens the student profile.</p>
            <Link href="/admission-management/admission-reports">
              Admission Reports <ArrowRight size={13} />
            </Link>
          </article>
        </div>
      </section>

      {/* --------------------------------------------------------- delete */}
      <dialog
        className={styles.dialog}
        ref={dialogRef}
        onCancel={(event) => {
          event.preventDefault();
          cancelDelete();
        }}
      >
        <div className={styles.dialogHead}>
          <span className={styles.dialogIcon}>
            <Trash2 size={16} />
          </span>
          <div>
            <h3>Delete this draft?</h3>
            <p>This action cannot be undone.</p>
          </div>
        </div>
        <div className={styles.dialogBody}>
          <p>
            Draft <b>{pendingDelete?.applicationNo}</b> will be permanently removed. Submitted applications can never
            be deleted from this screen.
          </p>
          {pendingDelete ? (
            <div className={styles.dialogTarget}>
              <span className={styles.avatar}>{initials(displayName(pendingDelete))}</span>
              <div className={styles.whoMeta}>
                <strong>{displayName(pendingDelete)}</strong>
                <small>
                  {[pendingDelete.className, pendingDelete.sectionName, pendingDelete.campus]
                    .filter(Boolean)
                    .join(" · ") || "No class yet"}
                </small>
              </div>
            </div>
          ) : null}
        </div>
        <div className={styles.dialogActions}>
          <button className={styles.btnGhost} type="button" disabled={deleting} onClick={cancelDelete}>
            Cancel
          </button>
          <button
            className={styles.btnDangerSolid}
            type="button"
            disabled={deleting}
            onClick={() => void confirmDelete()}
          >
            {deleting ? "Deleting…" : "Delete draft"}
          </button>
        </div>
      </dialog>
    </section>
  );
}
