"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight, CalendarDays, CheckCircle2, Download, Eye, FileText, MessageSquare, Phone, Plus,
  RefreshCw, Search, User, Users, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./admission-workspace.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import {
  CONTACT_CHANNELS,
  CONTACT_METHODS,
  INQUIRY_SOURCES,
  INQUIRY_STAGES,
  OFFICER_SETTABLE_STAGES,
  EXIT_STAGES,
  api,
  type PresentedInquiry,
} from "@/lib/admission-inquiries";

type InquiryEvent = {
  id: number;
  eventType: string;
  fromStatus: string;
  toStatus: string;
  outcome: string;
  note: string;
  actor: string;
  happenedAt: string;
};

type SmsMessage = {
  id: number;
  status: string;
  mobile: string;
  body: string;
  skipReason: string;
  error: string;
  createdAt: string;
  sentAt: string;
  batchNo: string;
  templateName: string;
};

type Boot = { classes: { name: string }[]; campuses: string[]; officers: string[] };

type Draft = {
  contactName: string;
  mobile: string;
  studentName: string;
  desiredClass: string;
  campus: string;
  source: string;
  email: string;
  preferredChannel: string;
  assignedOfficer: string;
  nextFollowUpAt: string;
  notes: string;
  smsConsent: boolean;
};

const emptyDraft: Draft = {
  contactName: "",
  mobile: "",
  studentName: "",
  desiredClass: "",
  campus: "",
  source: "Walk-In",
  email: "",
  preferredChannel: "Call",
  assignedOfficer: "",
  nextFollowUpAt: "",
  notes: "",
  smsConsent: true,
};

const statusClass = (status: string) => {
  switch (status) {
    case "New": return "info";
    case "Contacted": return "under review";
    case "Visit Scheduled": return "info";
    case "Assessment": return "under review";
    case "Application Started": return "draft";
    case "Converted": return "active";
    case "Not Interested": return "rejected";
    case "Closed": return "rejected";
    default: return "draft";
  }
};

const eventIcon = (eventType: string) => {
  switch (eventType) {
    case "Call": return <Phone size={14} />;
    case "Visit": return <Users size={14} />;
    case "Meeting": return <MessageSquare size={14} />;
    case "Converted": return <FileText size={14} />;
    default: return <CalendarDays size={14} />;
  }
};

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** True when an inquiry is still open and past its promised follow-up time. */
const isOverdue = (row: PresentedInquiry) =>
  Boolean(row.nextFollowUpAt) &&
  new Date(row.nextFollowUpAt).getTime() < Date.now() &&
  !["Converted", "Not Interested", "Closed"].includes(row.status);

export default function InquiriesView({ page }: { page: PageSpec }) {
  const router = useRouter();
  const [rows, setRows] = useState<PresentedInquiry[]>([]);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("All");
  const [sourceFilter, setSourceFilter] = useState("All");
  const [officerFilter, setOfficerFilter] = useState("All");
  const [overdueOnly, setOverdueOnly] = useState(false);

  const [selected, setSelected] = useState<PresentedInquiry | null>(null);
  const [events, setEvents] = useState<InquiryEvent[]>([]);
  const [messages, setMessages] = useState<SmsMessage[]>([]);
  const [saving, setSaving] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [formError, setFormError] = useState("");

  const [contactOpen, setContactOpen] = useState(false);
  const [contactMethod, setContactMethod] = useState(CONTACT_METHODS[0]);
  const [contactOutcome, setContactOutcome] = useState("");
  const [contactNote, setContactNote] = useState("");
  const [contactFollowUp, setContactFollowUp] = useState("");
  const [stageOpen, setStageOpen] = useState(false);
  const [stageChoice, setStageChoice] = useState("Contacted");
  const [stageReason, setStageReason] = useState("");
  const [officerInput, setOfficerInput] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const data = (await api("/api/admission-inquiries")) as PresentedInquiry[];
      setRows(data);
      // Keeps the sidebar badge in step with the list.
      window.dispatchEvent(new Event("admission-inquiries-updated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Admission inquiries could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      api("/api/admission-inquiries"),
      api("/api/admission-applications/boot"),
    ])
      .then(([inquiryRows, bootData]) => {
        if (!active) return;
        setRows(inquiryRows as PresentedInquiry[]);
        const raw = bootData as { classes?: { name: string }[]; campuses?: string[] };
        setBoot({
          classes: raw.classes ?? [],
          campuses: raw.campuses ?? [],
          officers: [],
        });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Admission inquiries could not be loaded.");
        setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (stageFilter !== "All" && row.status !== stageFilter) return false;
      if (sourceFilter !== "All" && row.source !== sourceFilter) return false;
      if (officerFilter !== "All" && row.assignedOfficer !== officerFilter) return false;
      if (overdueOnly && !isOverdue(row)) return false;
      if (!needle) return true;
      return [row.contactName, row.studentName, row.mobile, row.inquiryNo, row.desiredClass, row.assignedOfficer]
        .some((value) => value.toLowerCase().includes(needle));
    });
  }, [rows, search, stageFilter, sourceFilter, officerFilter, overdueOnly]);

  const openCount = rows.filter((row) => !["Converted", "Not Interested", "Closed"].includes(row.status)).length;
  const newCount = rows.filter((row) => row.status === "New").length;
  const overdueCount = rows.filter(isOverdue).length;
  const convertedCount = rows.filter((row) => row.status === "Converted").length;
  const metricValues = [rows.length, openCount, newCount, overdueCount, convertedCount];

  const officerOptions = useMemo(
    () => [...new Set(rows.map((row) => row.assignedOfficer).filter(Boolean))].sort(),
    [rows],
  );

  const openDetail = async (row: PresentedInquiry) => {
    setSelected(row);
    setEvents([]);
    setMessages([]);
    setMessage("");
    setError("");
    setOfficerInput(row.assignedOfficer);
    setContactOutcome("");
    setContactNote("");
    setContactFollowUp(row.nextFollowUpAt);
    setStageChoice(OFFICER_SETTABLE_STAGES.includes(row.status as never) ? "Contacted" : row.status);
    setStageReason("");
    try {
      const data = (await api(`/api/admission-inquiries/${row.id}`)) as {
        inquiry: PresentedInquiry; events: InquiryEvent[]; messages: SmsMessage[];
      };
      setSelected(data.inquiry);
      setEvents(data.events);
      setMessages(data.messages ?? []);
      setContactFollowUp(data.inquiry.nextFollowUpAt);
      setOfficerInput(data.inquiry.assignedOfficer);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Inquiry details could not be loaded.");
    }
  };

  const closeDetail = useCallback(() => {
    if (saving) return;
    setSelected(null);
    setContactOpen(false);
    setStageOpen(false);
  }, [saving]);

  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeDetail();
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [selected, closeDetail]);

  const patch = async (body: Record<string, unknown>) => {
    if (!selected) return {} as Record<string, unknown>;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const data = (await api(`/api/admission-inquiries/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      })) as { inquiry: PresentedInquiry; events: InquiryEvent[]; messages: SmsMessage[] };
      setSelected(data.inquiry);
      setEvents(data.events);
      setMessages(data.messages ?? []);
      setOfficerInput(data.inquiry.assignedOfficer);
      await load();
      return data as Record<string, unknown>;
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action could not be completed.");
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const closeForm = useCallback(() => { setFormOpen(false); setFormError(""); }, []);

  useEffect(() => {
    if (!formOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") closeForm(); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [formOpen, closeForm]);

  const updateDraft = (key: keyof Draft, value: string | boolean) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submitNew = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!draft.contactName.trim() || !draft.mobile.trim() || !draft.desiredClass.trim()) {
      setFormError("Contact name, mobile and desired class are required.");
      return;
    }
    try {
      const created = (await api("/api/admission-inquiries", {
        method: "POST",
        body: JSON.stringify({ ...draft, campus: draft.campus || boot?.campuses[0] || "Main Campus" }),
      })) as { inquiryNo: string };
      setMessage(`Inquiry ${created.inquiryNo} created with status New.`);
      setFormOpen(false);
      setDraft(emptyDraft);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The inquiry could not be created.");
    }
  };

  const submitContact = async () => {
    if (!contactOutcome.trim()) {
      setError("An outcome for this contact is required.");
      return;
    }
    try {
      await patch({
        action: "log-contact",
        method: contactMethod,
        outcome: contactOutcome,
        note: contactNote,
        nextFollowUpAt: contactFollowUp,
      });
      setContactOpen(false);
      setContactOutcome("");
      setContactNote("");
      setMessage("Contact logged.");
    } catch { /* error already surfaced by patch */ }
  };

  const submitStage = async () => {
    try {
      await patch({ action: "set-stage", status: stageChoice, reason: stageReason });
      setStageOpen(false);
      setStageReason("");
      setMessage("Stage updated.");
    } catch { /* error already surfaced by patch */ }
  };

  const assignOfficer = async () => {
    try {
      await patch({ action: "assign", assignedOfficer: officerInput });
      setMessage(officerInput.trim() ? `Assigned to ${officerInput.trim()}.` : "Officer unassigned.");
    } catch { /* error already surfaced by patch */ }
  };

  /** PRD 03.3: conversion only opens the draft — Converted waits for activation. */
  const convert = async () => {
    if (!selected) return;
    if (!window.confirm(`Convert ${selected.inquiryNo} to an application? This opens the prefilled Admit Student wizard.`)) return;
    try {
      const result = await patch({ action: "convert" });
      const target = Number(result.applicationId ?? 0);
      setMessage("Draft application created — the inquiry stays at Application Started until the student is Active.");
      if (target) router.push(`/admissions/new?id=${target}`);
    } catch { /* error already surfaced by patch */ }
  };

  const toggleOptOut = async () => {
    if (!selected) return;
    try {
      await patch({ action: "opt-out", optOut: !selected.smsOptOut });
      setMessage(selected.smsOptOut ? "Contact opted back into SMS." : "Contact opted out of SMS.");
    } catch { /* error already surfaced by patch */ }
  };

  const exportCsv = () => {
    const header = ["Inquiry No", "Contact", "Mobile", "Student", "Desired Class", "Campus", "Source", "Channel", "Officer", "Stage", "Next Follow-Up", "Created"];
    const body = filtered.map((row) => [
      row.inquiryNo, row.contactName, row.mobile, row.studentName, row.desiredClass, row.campus,
      row.source, row.preferredChannel, row.assignedOfficer, row.status, row.nextFollowUpAt, row.createdAt,
    ].map(csvCell).join(","));
    downloadFile("admission-inquiries.csv", "text/csv", [header.join(","), ...body].join("\n"));
  };

  const terminal = selected ? ["Converted", "Not Interested", "Closed"].includes(selected.status) : false;

  /** Stage chip classes for the redesigned table (detail modal keeps the global badges). */
  const tagFor = (status: string) =>
    status === "Converted" ? styles.tagOk
    : status === "New" ? styles.tagInfo
    : status === "Application Started" ? styles.tagWarn
    : status === "Not Interested" || status === "Closed" ? styles.tagBad
    : styles.tagPurple;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${styles.workspaceFocus}`}>
      {/* ------------------------------------------------------------ hero */}
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <Users size={17} /> {page.module}
          </p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={loading} onClick={() => { setLoading(true); void load(); }} type="button">
              <RefreshCw size={15} className={loading ? styles.spin : undefined} /> {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button className={`${base.secondary} ${tabulation.heroLink}`} disabled={loading || !filtered.length} onClick={exportCsv} type="button">
              <Download size={15} /> Export CSV
            </button>
            <Link className={`${base.secondary} ${tabulation.heroLink}`} href="/admissions/inquiries/sms">
              <MessageSquare size={15} /> Send SMS
            </Link>
            <button className={`${base.secondary} ${tabulation.heroLink}`} onClick={() => { setDraft(emptyDraft); setFormError(""); setFormOpen(true); }} type="button">
              <Plus size={15} /> New inquiry
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div>
            <Phone size={44} />
          </div>
          <span>
            <MessageSquare size={25} />
          </span>
        </div>
      </header>

      {/* --------------------------------------------------------- metrics */}
      <div className={styles.metrics5} aria-label="Admission inquiries summary">
        <div>
          <span><Users size={17} aria-hidden="true" /></span>
          <div><small>Total inquiries</small><strong>{loading ? "—" : metricValues[0]}</strong></div>
        </div>
        <div>
          <span><MessageSquare size={17} aria-hidden="true" /></span>
          <div><small>Open</small><strong>{loading ? "—" : metricValues[1]}</strong></div>
        </div>
        <div>
          <span><Phone size={17} aria-hidden="true" /></span>
          <div><small>New</small><strong>{loading ? "—" : metricValues[2]}</strong></div>
        </div>
        <div>
          <span><CalendarDays size={17} aria-hidden="true" /></span>
          <div><small>Overdue follow-up</small><strong>{loading ? "—" : metricValues[3]}</strong></div>
        </div>
        <div>
          <span><CheckCircle2 size={17} aria-hidden="true" /></span>
          <div><small>Converted</small><strong>{loading ? "—" : metricValues[4]}</strong></div>
        </div>
      </div>

      {/* -------------------------------------------------------- channel */}
      <div className={styles.channel}>
        <span className={styles.channelIcon}><Phone size={17} /></span>
        <div className={styles.channelText}>
          <b>Every call, visit and meeting stays on the record</b>
          <div>Log a first contact and the inquiry moves out of New; convert the serious ones straight into the Admit Student wizard.</div>
        </div>
        <span className={styles.channelTag}>{overdueCount} overdue</span>
        <Link className={styles.channelLink} href="/admissions/inquiries/sms">
          Send SMS <ArrowRight size={14} />
        </Link>
      </div>

      {error ? (
        <div className={`${styles.toast} ${styles.toastBad}`} role="alert">
          <span>{error}</span>
          <button className={styles.toastX} onClick={() => setError("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {message ? (
        <div className={styles.toast} role="status">
          <span>{message}</span>
          <button className={styles.toastX} onClick={() => setMessage("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {/* ---------------------------------------------------- 01 filters */}
      <section className={styles.panel} id="inquiry-workspace">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Find an inquiry</h2>
              <p>Search by inquiry number, contact, student or mobile — then filter by stage, source, officer or overdue follow-ups.</p>
            </div>
          </div>
          <span className={styles.count}>Showing {filtered.length} of {rows.length}</span>
        </div>
        <div className={styles.controls}>
          <label className={styles.search}>
            <Search size={14} />
            <input
              aria-label="Search inquiries"
              type="search"
              placeholder="INQ-2026…, contact, student, mobile…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label className={styles.field}>
            <span>Stage</span>
            <select className={styles.select} onChange={(event) => setStageFilter(event.target.value)} value={stageFilter}>
              <option>All</option>
              {INQUIRY_STAGES.concat(EXIT_STAGES as never).map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Source</span>
            <select className={styles.select} onChange={(event) => setSourceFilter(event.target.value)} value={sourceFilter}>
              <option>All</option>
              {INQUIRY_SOURCES.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Assigned officer</span>
            <select className={styles.select} onChange={(event) => setOfficerFilter(event.target.value)} value={officerFilter}>
              <option>All</option>
              {officerOptions.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className={styles.check}>
            <input checked={overdueOnly} onChange={(event) => setOverdueOnly(event.target.checked)} type="checkbox" />
            Overdue follow-ups only
          </label>
          {search || stageFilter !== "All" || sourceFilter !== "All" || officerFilter !== "All" || overdueOnly ? (
            <button
              className={`${styles.btn} ${styles.btnSmall}`}
              type="button"
              onClick={() => { setSearch(""); setStageFilter("All"); setSourceFilter("All"); setOfficerFilter("All"); setOverdueOnly(false); }}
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
              <h2>Tracked inquiries</h2>
              <p>Parents who asked about admission but have not applied yet. Open one to log contact, change stage or convert.</p>
            </div>
          </div>
          <span className={styles.count}>Follow-up order</span>
        </div>

        {loading ? (
          <div className={styles.skeleton} aria-hidden="true">
            <i /><i /><i />
          </div>
        ) : filtered.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Inquiry</th>
                  <th scope="col">Contact</th>
                  <th scope="col">Student</th>
                  <th scope="col">Desired class</th>
                  <th scope="col">Officer</th>
                  <th scope="col">Next follow-up</th>
                  <th scope="col">Stage</th>
                  <th scope="col" style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row, index) => (
                  <tr key={row.id}>
                    <td className={styles.rowNo}>{index + 1}</td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong><span className={styles.mono}>{row.inquiryNo}</span></strong>
                        <small>{row.source}</small>
                      </div>
                    </td>
                    <td>
                      <div className={styles.who}>
                        <span className={styles.avatar}>{(row.contactName || "?").slice(0, 2).toUpperCase()}</span>
                        <span>
                          <strong>{row.contactName}</strong>
                          <small>{row.mobile}{row.email ? ` · ${row.email}` : ""}</small>
                        </span>
                      </div>
                    </td>
                    <td>{row.studentName || "—"}</td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong>{row.desiredClass}</strong>
                        <small>{row.campus}</small>
                      </div>
                    </td>
                    <td>{row.assignedOfficer || "Unassigned"}</td>
                    <td>
                      {row.nextFollowUpAt ? (
                        <div className={styles.cellStack}>
                          <strong>{row.nextFollowUpAt.replace("T", " ")}</strong>
                          <small>
                            {isOverdue(row)
                              ? <span className={`${styles.tag} ${styles.tagBad}`}>Overdue</span>
                              : "scheduled"}
                          </small>
                        </div>
                      ) : "—"}
                    </td>
                    <td><span className={`${styles.tag} ${tagFor(row.status)}`}>{row.status}</span></td>
                    <td>
                      <div className={styles.actions}>
                        <button
                          className={`${styles.btn} ${styles.btnSmall}`}
                          aria-label={`View ${row.inquiryNo}`}
                          onClick={() => openDetail(row)}
                          type="button"
                        >
                          <Eye size={14} /> View
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : rows.length ? (
          <div className={styles.state}>
            <span className={styles.stateIcon}><Search size={22} /></span>
            <h3>No inquiries match this filter</h3>
            <p>Try another stage or source, or clear the filters to see all {rows.length} inquiries.</p>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              type="button"
              onClick={() => { setSearch(""); setStageFilter("All"); setSourceFilter("All"); setOfficerFilter("All"); setOverdueOnly(false); }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className={styles.state}>
            <span className={styles.stateIcon}><Phone size={22} /></span>
            <h3>No admission inquiries yet</h3>
            <p>Record a parent who asked about admission — every call, visit and meeting is tracked from here until they apply.</p>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              type="button"
              onClick={() => { setDraft(emptyDraft); setFormError(""); setFormOpen(true); }}
            >
              <Plus size={15} /> New inquiry
            </button>
          </div>
        )}
      </section>

      {selected ? (
          <div className="xml-modal-backdrop" onClick={closeDetail}>
            <div className="xml-modal form-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Inquiry ${selected.inquiryNo}`}>
              <div className="xml-modal-head">
                <div>
                  <h2><FileText size={18} />{selected.inquiryNo}</h2>
                  <p>{selected.contactName} · {selected.mobile} · <b className={`status-badge ${statusClass(selected.status)}`}>{selected.status}</b></p>
                </div>
                <button aria-label="Close inquiry details" className="icon-btn" onClick={closeDetail} type="button"><X size={18} /></button>
              </div>
              <div className="student-form form-modal-body">
                {error ? <div className="form-message error">{error}</div> : null}
                {message ? <div className="form-message saved">{message}</div> : null}

                <section className="student-form-section">
                  <h3><User size={16} />Inquiry Details</h3>
                  <div className="student-field-grid">
                    <label><span>Contact</span><input readOnly value={selected.contactName} /></label>
                    <label><span>Mobile</span><input readOnly value={selected.mobile} /></label>
                    <label><span>Student</span><input readOnly value={selected.studentName || "—"} /></label>
                    <label><span>Desired Class</span><input readOnly value={selected.desiredClass} /></label>
                    <label><span>Campus</span><input readOnly value={selected.campus} /></label>
                    <label><span>Source</span><input readOnly value={selected.source} /></label>
                    <label><span>Email</span><input readOnly value={selected.email || "—"} /></label>
                    <label><span>Preferred Channel</span><input readOnly value={selected.preferredChannel} /></label>
                    <label><span>Next Follow-Up</span><input readOnly value={selected.nextFollowUpAt ? selected.nextFollowUpAt.replace("T", " ") : "Not scheduled"} /></label>
                    <label><span>SMS Consent</span><input readOnly value={selected.smsConsent ? (selected.smsOptOut ? "Opted out" : "Consented") : "Not given"} /></label>
                    {selected.applicationNo ? (
                      <label><span>Linked Application</span><input readOnly value={selected.applicationNo} /></label>
                    ) : null}
                    <label className="wide-field"><span>Notes</span><input readOnly value={selected.notes || "—"} /></label>
                  </div>
                </section>

                <section className="student-form-section">
                  <h3><Users size={16} />Assigned Officer</h3>
                  <div className="student-field-grid">
                    <label><span>Officer</span><input disabled={terminal} onChange={(event) => setOfficerInput(event.target.value)} placeholder="Officer name" value={officerInput} /></label>
                    <button className="btn secondary" disabled={saving || terminal} onClick={assignOfficer} type="button">{saving ? "Saving..." : "Assign Officer"}</button>
                  </div>
                </section>

                {!terminal ? (
                  <>
                    <section className="student-form-section">
                      <h3><Phone size={16} />Log Contact</h3>
                      {contactOpen ? (
                        <>
                          <div className="student-field-grid">
                            <label><span>Method</span><select onChange={(event) => setContactMethod(event.target.value)} value={contactMethod}>{CONTACT_METHODS.map((value) => <option key={value}>{value}</option>)}</select></label>
                            <label><span>Next Follow-Up</span><input onChange={(event) => setContactFollowUp(event.target.value)} type="datetime-local" value={contactFollowUp} /></label>
                            <label className="wide-field"><span>Outcome<b>*</b></span><input onChange={(event) => setContactOutcome(event.target.value)} placeholder="e.g. Spoke to father — sending fee details" value={contactOutcome} /></label>
                            <label className="wide-field"><span>Note</span><textarea onChange={(event) => setContactNote(event.target.value)} rows={2} value={contactNote} /></label>
                          </div>
                          <div className="record-actions">
                            <button className="btn secondary" disabled={saving} onClick={() => setContactOpen(false)} type="button">Cancel</button>
                            <button className="btn primary" disabled={saving || !contactOutcome.trim()} onClick={submitContact} type="button">{saving ? "Saving..." : "Save Contact Log"}</button>
                          </div>
                        </>
                      ) : (
                        <button className="btn secondary" onClick={() => setContactOpen(true)} type="button"><Phone size={15} />Log a Call / Visit / Meeting</button>
                      )}
                      <p className="form-hint">Logging a first contact automatically moves the inquiry from New to Contacted.</p>
                    </section>

                    <section className="student-form-section">
                      <h3><CalendarDays size={16} />Stage</h3>
                      {stageOpen ? (
                        <>
                          <div className="student-field-grid">
                            <label><span>Move to</span><select onChange={(event) => setStageChoice(event.target.value)} value={stageChoice}>
                              {OFFICER_SETTABLE_STAGES.map((value) => <option key={value}>{value}</option>)}
                            </select></label>
                            {(stageChoice === "Not Interested" || stageChoice === "Closed") ? (
                              <label><span>Reason<b>*</b></span><input onChange={(event) => setStageReason(event.target.value)} placeholder="Why is this inquiry being closed?" value={stageReason} /></label>
                            ) : null}
                          </div>
                          <div className="record-actions">
                            <button className="btn secondary" disabled={saving} onClick={() => setStageOpen(false)} type="button">Cancel</button>
                            <button className="btn primary" disabled={saving} onClick={submitStage} type="button">{saving ? "Saving..." : "Update Stage"}</button>
                          </div>
                        </>
                      ) : (
                        <button className="btn secondary" disabled={selected.status === "Application Started"} onClick={() => { setStageChoice(OFFICER_SETTABLE_STAGES.includes(selected.status as never) ? "Contacted" : selected.status); setStageOpen(true); }} type="button">
                          <CalendarDays size={15} />Change Stage
                        </button>
                      )}
                      <p className="form-hint">Converted cannot be set by hand — it is granted automatically once the linked application becomes an Active student.</p>
                    </section>
                  </>
                ) : null}

                {!terminal ? (
                  <div className="approval-note">
                    <span className="status-badge info">Convert to Application prefills the Admit Student wizard.</span>
                    <button className="btn primary" disabled={saving} onClick={convert} type="button"><FileText size={15} />{saving ? "Converting..." : "Convert to Application"}</button>
                  </div>
                ) : null}

                {terminal ? (
                  <div className="approval-note">
                    <span className={`status-badge ${statusClass(selected.status)}`}>{selected.status}{selected.closedReason ? ` — ${selected.closedReason}` : ""}</span>
                  </div>
                ) : null}

                <section className="student-form-section">
                  <h3><MessageSquare size={16} />SMS Consent</h3>
                  <button className="btn secondary" disabled={saving} onClick={toggleOptOut} type="button">
                    {selected.smsOptOut ? "Opt back into SMS" : "Opt out of SMS"}
                  </button>
                  <p className="form-hint">Opted-out contacts are skipped automatically by &quot;Send SMS To Inquiries&quot;.</p>
                </section>

                {messages.length ? (
                  <section className="student-form-section">
                    <h3><MessageSquare size={16} />SMS History <em className="form-counter">{messages.length}</em></h3>
                    <div className="request-timeline">
                      {messages.map((item) => (
                        <div className="timeline-entry" key={item.id}>
                          <strong>{item.templateName || item.batchNo} — <b className={`status-badge ${item.status === "Sent" || item.status === "Delivered" ? "active" : item.status === "Failed" ? "rejected" : item.status === "Skipped" ? "rejected" : "info"}`}>{item.status}</b></strong>
                          <span>{item.mobile} · queued {item.createdAt}{item.sentAt ? ` · sent ${item.sentAt}` : ""}</span>
                          {item.skipReason ? <small>Skipped: {item.skipReason}</small> : null}
                          {item.error ? <small className="form-message error">{item.error}</small> : null}
                          {item.body ? <p>{item.body}</p> : null}
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                <section className="student-form-section">
                  <h3><CalendarDays size={16} />Activity</h3>
                  {events.length ? (
                    <div className="request-timeline">
                      {events.map((item) => (
                        <div className="timeline-entry" key={item.id}>
                          <strong>{eventIcon(item.eventType)} {item.eventType}</strong>
                          <span>{item.actor} · {item.happenedAt}</span>
                          {item.fromStatus && item.toStatus && item.fromStatus !== item.toStatus ? (
                            <small>{item.fromStatus} → {item.toStatus}</small>
                          ) : null}
                          {item.outcome ? <small>{item.outcome}</small> : null}
                          {item.note ? <p>{item.note}</p> : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="issued-note">No activity recorded yet.</p>
                  )}
                </section>
              </div>
              <div className="student-form-actions form-modal-foot">
                {selected.applicationId ? (
                  <Link className="btn secondary" href={`/admissions/new?id=${selected.applicationId}`}>Open Draft Application</Link>
                ) : null}
                <button className="btn secondary" onClick={closeDetail} type="button">Close</button>
              </div>
            </div>
          </div>
        ) : null}

        {formOpen ? (
          <div className="xml-modal-backdrop" onClick={closeForm}>
            <div className="xml-modal form-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="New Admission Inquiry">
              <div className="xml-modal-head">
                <div>
                  <h2><Plus size={18} />New Admission Inquiry</h2>
                  <p>Record a parent who asked about admission. Saved inquiries start at stage New.</p>
                </div>
                <button aria-label="Close form" className="icon-btn" onClick={closeForm} type="button"><X size={18} /></button>
              </div>
              <form className="student-form form-modal-body" id="inquiry-form" onSubmit={submitNew}>
                {formError ? <div className="form-message error">{formError}</div> : null}
                <section className="student-form-section">
                  <h3><User size={16} />Contact</h3>
                  <div className="student-field-grid">
                    <label><span>Parent / Contact Name<b>*</b></span><input onChange={(event) => updateDraft("contactName", event.target.value)} value={draft.contactName} placeholder="e.g. Ahmed Raza" /></label>
                    <label><span>Mobile<b>*</b></span><input onChange={(event) => updateDraft("mobile", event.target.value)} placeholder="+92 300 1234567" value={draft.mobile} /></label>
                    <label><span>Student Name</span><input onChange={(event) => updateDraft("studentName", event.target.value)} value={draft.studentName} /></label>
                    <label><span>Email</span><input onChange={(event) => updateDraft("email", event.target.value)} type="email" value={draft.email} /></label>
                    <label><span>Source</span><select onChange={(event) => updateDraft("source", event.target.value)} value={draft.source}>{INQUIRY_SOURCES.map((value) => <option key={value}>{value}</option>)}</select></label>
                    <label><span>Preferred Channel</span><select onChange={(event) => updateDraft("preferredChannel", event.target.value)} value={draft.preferredChannel}>{CONTACT_CHANNELS.map((value) => <option key={value}>{value}</option>)}</select></label>
                  </div>
                </section>
                <section className="student-form-section">
                  <h3><FileText size={16} />Admission Interest</h3>
                  <div className="student-field-grid">
                    <label><span>Desired Class<b>*</b></span>
                      <select onChange={(event) => updateDraft("desiredClass", event.target.value)} value={draft.desiredClass}>
                        <option value="">Select Class</option>
                        {boot?.classes.map((item) => <option key={item.name}>{item.name}</option>)}
                      </select>
                    </label>
                    <label><span>Campus</span>
                      <select onChange={(event) => updateDraft("campus", event.target.value)} value={draft.campus}>
                        <option value="">Default Campus</option>
                        {boot?.campuses.map((item) => <option key={item}>{item}</option>)}
                      </select>
                    </label>
                    <label><span>Assigned Officer</span><input onChange={(event) => updateDraft("assignedOfficer", event.target.value)} value={draft.assignedOfficer} /></label>
                    <label><span>Next Follow-Up</span><input onChange={(event) => updateDraft("nextFollowUpAt", event.target.value)} type="datetime-local" value={draft.nextFollowUpAt} /></label>
                    <label className="wide-field"><span>Notes</span><textarea onChange={(event) => updateDraft("notes", event.target.value)} rows={2} value={draft.notes} /></label>
                    <label className="checkbox-row wide-field">
                      <input checked={draft.smsConsent} onChange={(event) => updateDraft("smsConsent", event.target.checked)} type="checkbox" />
                      <span>This contact agrees to receive SMS about admissions</span>
                    </label>
                  </div>
                </section>
              </form>
              <div className="student-form-actions form-modal-foot">
                <button className="btn secondary" onClick={closeForm} type="button">Cancel</button>
                <button className="btn primary" type="submit" form="inquiry-form">Create Inquiry</button>
              </div>
            </div>
          </div>
        ) : null}
    </section>
  );
}
