"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Building2,
  CalendarClock,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Globe2,
  KeyRound,
  Copy,
  MapPin,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import type { FormEvent } from "react";
import { notifyCampusListChanged, setCampus as persistCampus, useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import { buildPdf } from "@/lib/pdf-table";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./campuses-view.module.css";

/**
 * Manage Campuses (PRD module 38).
 *
 * The campus registry: address, timezone, contacts, principal and the users
 * allowed to work against each campus. Every number on this page comes from the
 * registry API, and every button either writes to it or is deliberately absent:
 *
 *   - Campus list    read-only registry with live staff, student and invoice counts.
 *   - Make current   sets the campus scope every screen filters by.
 *   - Add / Edit     real create and update calls, with the allowed-user list.
 *   - Archive        soft archive with a dependency checklist before it runs.
 */

type CampusUser = { id: number; name: string; email: string; role: string };

type Campus = {
  id: number;
  code: string;
  name: string;
  address: string;
  timezone: string;
  contactPhone: string;
  contactEmail: string;
  principal: string;
  principalEmail: string;
  principalUserId: number | null;
  status: string;
  sortOrder: number;
  createdAt: string;
  staffCount: number;
  studentCount: number;
  openInvoices: number;
  allowedUsers: CampusUser[];
  allowedUserIds: number[];
};

type Account = { id: number; name: string; email: string; role: string; campusCount: number };

type Stats = {
  total: number;
  active: number;
  archived: number;
  students: number;
  staff: number;
  assignedUsers: number;
};

type Payload = { canEdit: boolean; isCampusPrincipal?: boolean; campuses: string[]; records: Campus[]; stats: Stats };

type GeneratedCredentials = { name: string; email: string; password: string; campus: string };

type Draft = {
  id: number | null;
  code: string;
  name: string;
  address: string;
  timezone: string;
  contactPhone: string;
  contactEmail: string;
  principal: string;
  principalEmail: string;
  status: string;
  sortOrder: number;
  allowedUserIds: number[];
};

type Toast = { text: string; tone: "ok" | "bad" };

const TIMEZONES = [
  "Asia/Karachi",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Dhaka",
  "Asia/Kabul",
  "Europe/London",
  "America/New_York",
  "UTC",
];

const STATUSES = ["Active", "Archived"];

const EMPTY: Draft = {
  id: null,
  code: "",
  name: "",
  address: "",
  timezone: "Asia/Karachi",
  contactPhone: "",
  contactEmail: "",
  principal: "",
  principalEmail: "",
  status: "Active",
  sortOrder: 0,
  allowedUserIds: [],
};

/** Wraps fetch so every caller surfaces the server's own error message. */
async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const contentType = response.headers.get("content-type") ?? "";
  const raw = contentType.includes("application/json")
    ? await response.json().catch(() => ({}) as Record<string, unknown>)
    : ({} as Record<string, unknown>);
  if (!response.ok) {
    const error = new Error(String(raw.error ?? "The request could not be completed.")) as Error & {
      needsConfirmation?: boolean;
      checklist?: { staff: number; students: number; openInvoices: number };
    };
    error.needsConfirmation = Boolean(raw.needsConfirmation);
    error.checklist = raw.checklist as { staff: number; students: number; openInvoices: number } | undefined;
    throw error;
  }
  return raw as Promise<Record<string, unknown>>;
}

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Escapes quotes so a value containing a comma cannot break the CSV columns. */
const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

export default function CampusesView({ page }: { page: PageSpec }) {
  const selectedCampus = useCampusValue();

  const [records, setRecords] = useState<Campus[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [isCampusPrincipal, setIsCampusPrincipal] = useState(false);
  const [credentials, setCredentials] = useState<GeneratedCredentials | null>(null);
  const credentialsRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [sortKey, setSortKey] = useState<keyof Campus>("sortOrder");
  const [sortAsc, setSortAsc] = useState(true);
  const [busy, setBusy] = useState<string | null>("load");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [formError, setFormError] = useState("");

  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setBusy("load");
    setError("");
    try {
      const payload = (await api("/api/campuses")) as unknown as Payload;
      setRecords(Array.isArray(payload.records) ? payload.records : []);
      if (payload.stats) setStats(payload.stats);
      setCanEdit(Boolean(payload.canEdit));
      setIsCampusPrincipal(Boolean(payload.isCampusPrincipal));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The campus registry could not be loaded.");
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    void load();
    // The account list fills the allowed-user picker. It is admin-only, so a
    // non-admin simply gets no picker instead of an error banner.
    void (async () => {
      try {
        const users = (await api("/api/users")) as unknown as { users?: Account[] };
        setAccounts(Array.isArray(users.users) ? users.users : []);
      } catch {
        setAccounts([]);
      }
    })();
  }, [load]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return records.filter((row) => {
      if (statusFilter !== "All" && row.status !== statusFilter) return false;
      if (!term) return true;
      return `${row.code} ${row.name} ${row.address} ${row.principal} ${row.contactPhone} ${row.contactEmail}`
        .toLowerCase()
        .includes(term);
    });
  }, [records, search, statusFilter]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      const first = a[sortKey];
      const second = b[sortKey];
      const result =
        typeof first === "number" && typeof second === "number"
          ? first - second
          : String(first).localeCompare(String(second));
      return sortAsc ? result : -result;
    });
    return list;
  }, [filtered, sortKey, sortAsc]);

  const sortBy = (key: keyof Campus) => {
    if (sortKey === key) setSortAsc((current) => !current);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const openCreate = () => {
    setDraft(EMPTY);
    setFormError("");
    setBusy(null);
  };

  const openEdit = (row: Campus) => {
    setDraft({
      id: row.id,
      code: row.code,
      name: row.name,
      address: row.address,
      timezone: row.timezone,
      contactPhone: row.contactPhone,
      contactEmail: row.contactEmail,
      principal: row.principal,
      principalEmail: row.principalEmail ?? "",
      status: row.status,
      sortOrder: row.sortOrder,
      allowedUserIds: row.allowedUserIds,
    });
    setFormError("");
  };

  const toggleUser = (userId: number) =>
    setDraft((current) => ({
      ...current,
      allowedUserIds: current.allowedUserIds.includes(userId)
        ? current.allowedUserIds.filter((id) => id !== userId)
        : [...current.allowedUserIds, userId],
    }));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setBusy("save");
    try {
      let generatedCredentials: GeneratedCredentials | null = null;
      if (draft.id !== null) {
        await api(`/api/campuses/${draft.id}`, { method: "PUT", body: JSON.stringify(draft) });
        notify(`Campus "${draft.name}" updated.`);
      } else {
        const created = await api("/api/campuses", { method: "POST", body: JSON.stringify(draft) });
        const generated = created.principal as { name?: string; email?: string; password?: string } | undefined;
        if (generated?.email && generated.password) {
          generatedCredentials = {
            name: generated.name || `${draft.name} Principal`,
            email: generated.email,
            password: generated.password,
            campus: draft.name,
          };
          notify(`Campus "${draft.name}" created. Principal login ${generated.email} generated.`);
        } else {
          notify(`Campus "${draft.name}" created.`);
        }
      }
      setDraft(EMPTY);
      // Re-read the switcher so the new campus is selectable right away.
      notifyCampusListChanged();
      await load(true);
      // Show the one-time credentials only after the list has settled so the
      // generated panel is scrolled into view at its final position.
      if (generatedCredentials) setCredentials(generatedCredentials);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The campus could not be saved.");
    } finally {
      setBusy(null);
    }
  }

  /**
   * PRD 38: closing a campus archives it (the history is retained) after the
   * admin has seen what still depends on it.
   */
  const archive = async (row: Campus, confirmed = false) => {
    setBusy(`archive-${row.id}`);
    try {
      await api(`/api/campuses/${row.id}${confirmed ? "?confirm=1" : ""}`, { method: "DELETE" });
      notifyCampusListChanged();
      notify(`"${row.name}" archived. Historical records are retained.`);
      await load(true);
    } catch (err) {
      const failure = err as Error & { needsConfirmation?: boolean; checklist?: { staff: number; students: number; openInvoices: number } };
      if (failure.needsConfirmation && failure.checklist) {
        const checklist = failure.checklist;
        const summary = [
          checklist.staff && `${checklist.staff} active staff`,
          checklist.students && `${checklist.students} active enrollments`,
          checklist.openInvoices && `${checklist.openInvoices} open invoices`,
        ]
          .filter(Boolean)
          .join(", ");
        const ok = window.confirm(
          `Archiving "${row.name}" affects: ${summary || "nothing active"}.\n\nThese records keep their campus name, but the campus leaves the switcher and stays out of new work. Archive anyway?`,
        );
        if (ok) await archive(row, true);
        return;
      }
      notify(failure.message || "The campus could not be archived.", "bad");
    } finally {
      setBusy(null);
    }
  };

  /** Permanently removes an empty campus (and its principal login). */
  const remove = async (row: Campus) => {
    const ok = window.confirm(
      `Permanently delete "${row.name}"?\n\nThis removes the campus and its principal login. It cannot be undone. Campuses with existing records cannot be deleted — archive those instead.`,
    );
    if (!ok) return;
    setBusy(`delete-${row.id}`);
    try {
      await api(`/api/campuses/${row.id}?permanent=1`, { method: "DELETE" });
      if (draft.id === row.id) setDraft(EMPTY);
      if (selectedCampus === row.name) persistCampus("");
      notifyCampusListChanged();
      notify(`"${row.name}" permanently deleted.`);
      await load(true);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The campus could not be deleted.", "bad");
    } finally {
      setBusy(null);
    }
  };

  // The form sits below the fold; bring the freshly generated principal login
  // into view the moment a campus is created so it is never missed.
  useEffect(() => {
    if (credentials) credentialsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [credentials]);

  const copyCredentials = async () => {
    if (!credentials) return;
    const text = `Principal login (${credentials.campus})\nName: ${credentials.name}\nEmail: ${credentials.email}\nPassword: ${credentials.password}`;
    try {
      await navigator.clipboard.writeText(text);
      notify("Principal credentials copied.");
    } catch {
      notify("Copy failed. Select and copy the credentials manually.", "bad");
    }
  };

  /** Making a campus current sets the global scope every screen filters by. */
  const makeCurrent = (row: Campus) => {
    if (row.status !== "Active") {
      notify("Archived campuses cannot be selected.", "bad");
      return;
    }
    persistCampus(row.name);
    notify(`Now viewing "${row.name}". Every screen filters to this campus.`);
  };

  const exportHeader = ["Code", "Name", "Address", "Timezone", "Contact", "Principal", "Staff", "Students", "Open invoices", "Status"];
  const exportRows = sorted.map((row) => [
    row.code,
    row.name,
    row.address,
    row.timezone,
    [row.contactPhone, row.contactEmail].filter(Boolean).join(" / "),
    row.principal,
    row.staffCount,
    row.studentCount,
    row.openInvoices,
    row.status,
  ]);

  const exportCsv = () =>
    downloadFile(
      "campuses.csv",
      "text/csv;charset=utf-8",
      `\uFEFF${[exportHeader.join(","), ...exportRows.map((row) => row.map(csvCell).join(","))].join("\n")}`,
    );

  const exportExcel = () => {
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1"><thead><tr>${exportHeader
      .map((cell) => `<th>${cell}</th>`)
      .join("")}</tr></thead><tbody>${exportRows
      .map((row) => `<tr>${row.map((cell) => `<td>${String(cell ?? "")}</td>`).join("")}</tr>`)
      .join("")}</tbody></table></body></html>`;
    downloadFile("campuses.xls", "application/vnd.ms-excel", html);
  };

  const exportPdf = () =>
    downloadFile(
      "campuses.pdf",
      "application/pdf",
      buildPdf({
        title: "Campuses",
        subtitle: `Exported from EduFusion Suite - ${exportRows.length} record(s)`,
        columns: exportHeader,
        rows: exportRows,
      }),
    );

  const metrics = [
    { label: "Total campuses", value: stats?.total, icon: Building2 },
    { label: "Active", value: stats?.active, icon: Globe2 },
    { label: "Students covered", value: stats?.students, icon: Users },
    { label: "Staff covered", value: stats?.staff, icon: UserCheck },
  ];

  const editing = draft.id !== null;
  const assignedNames = draft.allowedUserIds
    .map((id) => accounts.find((account) => account.id === id)?.name)
    .filter(Boolean)
    .join(", ");

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Building2 size={17} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>
            The campus registry: address, timezone, contacts, principal and the users allowed to work against
            each campus. Coverage counts come straight from the records, so an empty campus shows zero rather
            than a guess.
          </p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={busy !== null} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            {canEdit ? (
              <button className={base.primary} onClick={openCreate} type="button">
                <Plus size={15} /> Add campus
              </button>
            ) : null}
            <button className={base.secondary} disabled={!sorted.length} onClick={exportCsv} type="button">
              <FileSpreadsheet size={15} /> Export CSV
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><Building2 size={44} /></div><span><MapPin size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {error ? <div className={styles.notice} role="alert">{error}</div> : null}
      {!canEdit && !loading && !error ? (
        <div className={styles.notice}>
          {isCampusPrincipal
            ? "You can view your campus record. Only the main administrator can add, change or archive a campus."
            : "You can read the registry. Only admins can add, change or archive a campus."}
        </div>
      ) : null}

      {credentials ? (
        <div className={local.credentials} ref={credentialsRef} role="status">
          <div className={local.credentialsHead}>
            <span className={local.credentialsIcon}><KeyRound size={16} /></span>
            <div>
              <b>Principal login generated for {credentials.campus}</b>
              <small>Share these credentials with the principal. This password is shown only once.</small>
            </div>
          </div>
          <dl className={local.credentialsGrid}>
            <div><dt>Name</dt><dd>{credentials.name}</dd></div>
            <div><dt>Email</dt><dd>{credentials.email}</dd></div>
            <div><dt>Password</dt><dd>{credentials.password}</dd></div>
          </dl>
          <div className={local.credentialsActions}>
            <button className={styles.miniBtn} onClick={() => void copyCredentials()} type="button"><Copy size={13} /> Copy credentials</button>
            <button className={styles.miniBtn} onClick={() => setCredentials(null)} type="button"><X size={13} /> Dismiss</button>
          </div>
        </div>
      ) : null}

      <div className={tabulation.metrics} aria-label="Campus summary">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value ?? "—"}</strong></div>
          </div>
        ))}
      </div>

      <div className={local.scope}>
        <ShieldCheck size={16} />
        <div>
          <b>Campus scope.</b>
          <span>
            The campus switcher in the top bar filters every screen. Right now:
            <strong> {selectedCampus || "All campuses"}</strong>. The allowed-user list below scopes staff on the
            screens that already enforce it (behaviour, inventory, POS and the admission-date report).
          </span>
        </div>
      </div>

      <div className={local.split}>
        <section className={styles.panel} id="campus-registry">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>01</span>
              <div>
                <h2>Campus registry</h2>
                <p>{sorted.length} of {records.length} campuses shown</p>
              </div>
            </div>
            <div className={styles.controls}>
              <label className={styles.search}>
                <Search size={14} />
                <input
                  aria-label="Search campuses"
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Code, name, address, principal"
                  type="search"
                  value={search}
                />
              </label>
              <label className={styles.search}>
                <Globe2 size={14} />
                <select
                  aria-label="Filter by status"
                  onChange={(event) => setStatusFilter(event.target.value)}
                  value={statusFilter}
                >
                  {["All", ...STATUSES].map((value) => <option key={value}>{value}</option>)}
                </select>
              </label>
            </div>
          </div>

          {!sorted.length ? (
            <p className={styles.empty}>
              {busy === "load"
                ? "Loading the registry…"
                : records.length
                  ? "No campus matches your filters."
                  : "No campus is registered yet."}
            </p>
          ) : (
            <ul className={local.list}>
              {sorted.map((row) => {
                const current = selectedCampus === row.name;
                return (
                  <li className={`${local.row} ${current ? local.rowCurrent : ""}`} key={row.id}>
                    <div className={local.rowMain}>
                      <span className={local.code}>{row.code}</span>
                      <div className={local.rowInfo}>
                        <strong>{row.name}</strong>
                        <small>{row.address || "No address recorded"} · {row.timezone}</small>
                        <small className={local.principalLine}>
                          <KeyRound size={11} />
                          {row.principal || "No principal named"}
                          {row.principalEmail ? ` · ${row.principalEmail}` : ""}
                        </small>
                      </div>
                    </div>

                    <div className={local.rowStats}>
                      <span title="Active enrollments"><Users size={13} /> {row.studentCount} students</span>
                      <span title="Non-resigned staff"><UserCheck size={13} /> {row.staffCount} staff</span>
                      <span title="Invoices still open"><FileText size={13} /> {row.openInvoices} open invoices</span>
                      <span title="Users allowed on this campus"><ShieldCheck size={13} /> {row.allowedUserIds.length} user(s)</span>
                    </div>

                    <div className={local.rowSide}>
                      <span className={`${styles.tag} ${row.status === "Active" ? styles.tagGreen : styles.tagSlate}`}>
                        {row.status}
                      </span>
                      <button
                        className={current ? styles.btnPrimary : styles.miniBtn}
                        disabled={row.status !== "Active"}
                        onClick={() => makeCurrent(row)}
                        title={current ? "This is the campus every screen is filtering by" : "Filter every screen by this campus"}
                        type="button"
                      >
                        {current ? "Current" : "Make current"}
                      </button>
                      {canEdit ? (
                        <button className={styles.miniBtn} onClick={() => openEdit(row)} type="button">
                          <Pencil size={13} /> Edit
                        </button>
                      ) : null}
                      {canEdit && row.status === "Active" ? (
                        <button
                          className={styles.miniBtn}
                          disabled={busy === `archive-${row.id}`}
                          onClick={() => void archive(row)}
                          title="Archive the campus (history is retained)"
                          type="button"
                        >
                          <Archive size={13} /> Archive
                        </button>
                      ) : null}
                      {canEdit ? (
                        <button
                          className={`${styles.miniBtn} ${local.dangerBtn}`}
                          disabled={busy === `delete-${row.id}`}
                          onClick={() => void remove(row)}
                          title="Permanently delete the campus (only when no records reference it)"
                          type="button"
                        >
                          <Trash2 size={13} /> Delete
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className={local.footRow}>
            <span className={styles.counter}>{sorted.length ? `${sorted.length} record(s)` : "No records"}</span>
            <div className={local.exportRow}>
              <button className={styles.miniBtn} disabled={!sorted.length} onClick={exportExcel} type="button">
                <FileSpreadsheet size={13} /> Excel
              </button>
              <button className={styles.miniBtn} disabled={!sorted.length} onClick={exportCsv} type="button">
                <FileText size={13} /> CSV
              </button>
              <button className={styles.miniBtn} disabled={!sorted.length} onClick={exportPdf} type="button">
                <FileText size={13} /> PDF
              </button>
              <button className={styles.miniBtn} disabled={!sorted.length} onClick={() => window.print()} type="button">
                <Printer size={13} /> Print
              </button>
            </div>
          </div>
        </section>

        <aside className={styles.panel} >
          <form className={local.form} onSubmit={submit}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>{editing ? `Edit campus · ${draft.name || "—"}` : "Add a campus"}</h2>
                <p>{editing ? "Changes apply as soon as you save." : "Create the campus, then assign the users who work on it."}</p>
              </div>
            </div>
          </div>

          {!canEdit ? (
            <p className={local.hint}>Sign in as an admin to add or change a campus. You can still read every field below.</p>
          ) : null}

          {formError ? <div className={styles.notice} role="alert">{formError}</div> : null}

          <label className={local.field}>
            <span>Campus name *</span>
            <input
              className={local.input}
              disabled={!canEdit}
              maxLength={100}
              onChange={(event) => update("name", event.target.value)}
              placeholder="e.g. Main Campus"
              value={draft.name}
            />
          </label>

          <div className={local.grid2}>
            <label className={local.field}>
              <span>Campus code *</span>
              <input
                className={local.input}
                disabled={!canEdit}
                maxLength={20}
                onChange={(event) => update("code", event.target.value.toUpperCase())}
                placeholder="e.g. MAIN"
                value={draft.code}
              />
            </label>
            <label className={local.field}>
              <span>Timezone *</span>
              <select
                className={local.input}
                disabled={!canEdit}
                onChange={(event) => update("timezone", event.target.value)}
                value={draft.timezone}
              >
                {TIMEZONES.map((zone) => <option key={zone}>{zone}</option>)}
              </select>
            </label>
          </div>

          <label className={local.field}>
            <span>Address *</span>
            <input
              className={local.input}
              disabled={!canEdit}
              maxLength={255}
              onChange={(event) => update("address", event.target.value)}
              placeholder="e.g. 12 Garden Town, Lahore"
              value={draft.address}
            />
          </label>

          <div className={local.grid2}>
            <label className={local.field}>
              <span>Contact phone</span>
              <input
                className={local.input}
                disabled={!canEdit}
                maxLength={30}
                onChange={(event) => update("contactPhone", event.target.value)}
                placeholder="e.g. +92 300 1234567"
                value={draft.contactPhone}
              />
            </label>
            <label className={local.field}>
              <span>Contact email</span>
              <input
                className={local.input}
                disabled={!canEdit}
                maxLength={150}
                onChange={(event) => update("contactEmail", event.target.value)}
                placeholder="e.g. main@school.edu"
                type="email"
                value={draft.contactEmail}
              />
            </label>
          </div>

          <div className={local.grid2}>
            <label className={local.field}>
              <span>Principal</span>
              <input
                className={local.input}
                disabled={!canEdit}
                maxLength={120}
                onChange={(event) => update("principal", event.target.value)}
                placeholder="e.g. Dr. Ayesha Khan"
                value={draft.principal}
              />
            </label>
            <label className={local.field}>
              <span>Status</span>
              <select
                className={local.input}
                disabled={!canEdit}
                onChange={(event) => update("status", event.target.value)}
                value={draft.status}
              >
                {STATUSES.map((value) => <option key={value}>{value}</option>)}
              </select>
            </label>
          </div>

          <label className={local.field}>
            <span>Principal login email</span>
            <input
              className={local.input}
              disabled
              placeholder="Generated automatically when the campus is created"
              readOnly
              value={editing ? draft.principalEmail : ""}
            />
            <small>
              {editing
                ? "The principal signs in with this email and can only access this campus."
                : "A unique login email and password are generated when you create the campus."}
            </small>
          </label>

          <label className={local.field}>
            <span>Sort order</span>
            <input
              className={local.input}
              disabled={!canEdit}
              min={0}
              onChange={(event) => update("sortOrder", Number(event.target.value))}
              type="number"
              value={draft.sortOrder}
            />
            <small>Lower numbers come first in the campus switcher.</small>
          </label>

          <div className={local.field}>
            <span>Allowed users</span>
            {accounts.length ? (
              <div className={local.users}>
                {accounts.map((account) => (
                  <label className={local.user} key={account.id}>
                    <input
                      checked={draft.allowedUserIds.includes(account.id)}
                      disabled={!canEdit}
                      onChange={() => toggleUser(account.id)}
                      type="checkbox"
                    />
                    <span>
                      <b>{account.name}</b>
                      <small>{account.email} · {account.role}</small>
                    </span>
                    <em>{account.campusCount} campus(es)</em>
                  </label>
                ))}
              </div>
            ) : (
              <p className={local.hint}>No account is available to assign.</p>
            )}
            <small>
              {assignedNames
                ? `Assigned: ${assignedNames}.`
                : "Nobody is assigned yet. Staff in this list can work on this campus."}
            </small>
          </div>

          <div className={local.footRow}>
            <span className={styles.counter}>
              <CalendarClock size={13} /> {editing ? "Editing an existing campus" : "New campus"}
            </span>
            {canEdit ? (
              <div className={local.exportRow}>
                {editing ? (
                  <button className={styles.miniBtn} onClick={openCreate} type="button">
                    <X size={13} /> Cancel edit
                  </button>
                ) : null}
                <button className={local.saveBtn} disabled={busy === "save"} type="submit">
                  <span className={local.saveIcon}><Save size={15} /></span>
                  <span className={local.saveLabel}>{editing ? "Save changes" : "Create campus"}</span>
                  <span aria-hidden="true" className={local.saveSweep} />
                </button>
              </div>
            ) : null}
          </div>
          </form>
        </aside>
      </div>
    </section>
  );
}
