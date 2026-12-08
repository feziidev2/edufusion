"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownRight, ArrowRight, CalendarDays, CheckCircle2, Clock, Download, Eye, FileText, Plus, RefreshCw,
  Search, Trash2, Upload, User, Users, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./admission-workspace.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import {
  GUARDIAN_RELATIONS, PENDING_STATUSES, REQUEST_DOC_TYPES, REQUEST_SOURCES, REQUEST_STATUSES, api,
  type PresentedRequest, type RequestDocument,
} from "@/lib/admission-requests";

type Draft = {
  studentName: string; dateOfBirth: string; gender: string; desiredClass: string; campus: string;
  previousSchool: string; guardianName: string; guardianRelation: string; guardianMobile: string;
  guardianEmail: string; address: string; source: string;
};

const emptyDraft: Draft = {
  studentName: "", dateOfBirth: "", gender: "Male", desiredClass: "",
  campus: "", previousSchool: "", guardianName: "", guardianRelation: "Father",
  guardianMobile: "", guardianEmail: "", address: "", source: "Walk-In",
};

const statusClass = (status: string) => {
  const clean = status.toLowerCase();
  if (clean === "approved") return "active";
  if (clean === "rejected") return "rejected";
  if (clean === "under review") return "under review";
  if (clean === "changes requested") return "changes requested";
  return "info";
};

const csvCell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function AdmissionRequestsView({ page }: { page: PageSpec }) {
  const router = useRouter();
  const [rows, setRows] = useState<PresentedRequest[]>([]);
  const [boot, setBoot] = useState<{ classes: { name: string }[]; campuses: string[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [sourceFilter, setSourceFilter] = useState("All");

  const [selected, setSelected] = useState<PresentedRequest | null>(null);
  const [documents, setDocuments] = useState<RequestDocument[]>([]);
  const [events, setEvents] = useState<{ id?: number; actor: string; event: string; note: string | null; createdAt: string; fromStatus?: string | null; toStatus?: string | null }[]>([]);
  const [saving, setSaving] = useState(false);
  const [assessmentWhen, setAssessmentWhen] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const [reviewerInput, setReviewerInput] = useState("");
  const [parentNote, setParentNote] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [formError, setFormError] = useState("");
  const [message, setMessage] = useState("");

  const [docType, setDocType] = useState(REQUEST_DOC_TYPES[0]);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [userRole, setUserRole] = useState("");

  // Document preview viewport — the file is streamed from the API into an
  // image tag or an embedded PDF frame; the blob URL is revoked on close.
  const [previewDoc, setPreviewDoc] = useState<RequestDocument | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [requestRows, bootData, me] = await Promise.all([
        api("/api/admission-requests"),
        api("/api/admission-applications/boot"),
        api("/api/auth/me").catch(() => ({ user: { role: "" } })),
      ]);
      setRows(requestRows as PresentedRequest[]);
      setBoot(bootData as { classes: { name: string }[]; campuses: string[] });
      setUserRole(String((me as { user?: { role?: string } })?.user?.role ?? ""));
      window.dispatchEvent(new Event("admission-requests-updated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Admission requests could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter !== "All" && row.status !== statusFilter) return false;
      if (sourceFilter !== "All" && row.source !== sourceFilter) return false;
      if (!needle) return true;
      return [row.studentName, row.guardianName, row.guardianMobile, row.requestNo, row.desiredClass]
        .some((v) => String(v ?? "").toLowerCase().includes(needle));
    });
  }, [rows, search, statusFilter, sourceFilter]);

  const counts = useMemo(() => {
    let total = 0, pending = 0, approved = 0, rejected = 0;
    for (const row of rows) {
      total++;
      if (PENDING_STATUSES.includes(row.status as (typeof PENDING_STATUSES)[number])) pending++;
      if (row.status === "Approved") approved++;
      if (row.status === "Rejected") rejected++;
    }
    return { total, pending, approved, rejected };
  }, [rows]);

  const openDetail = useCallback(async (row: PresentedRequest) => {
    setSelected(row);
    setAssessmentWhen(row.assessmentDate);
    setInternalNote(row.internalNote);
    setReviewerInput(row.reviewer);
    setParentNote(row.parentNote);
    setDocuments([]);
    setEvents([]);
    setError("");
    setMessage("");
    try {
      const data = (await api(`/api/admission-requests/${row.id}`)) as {
        request: PresentedRequest;
        events: { id?: number; actor: string; event: string; note: string | null; createdAt: string; fromStatus?: string | null; toStatus?: string | null }[];
        documents: RequestDocument[];
      };
      setSelected(data.request);
      setEvents(data.events ?? []);
      setDocuments(data.documents ?? []);
      setAssessmentWhen(data.request.assessmentDate);
      setInternalNote(data.request.internalNote);
      setReviewerInput(data.request.reviewer);
      setParentNote(data.request.parentNote);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request details could not be loaded.");
    }
  }, []);

  const closeDetail = useCallback(() => { setSelected(null); setDocuments([]); if (previewUrl) URL.revokeObjectURL(previewUrl); setPreviewUrl(""); setPreviewDoc(null); }, [previewUrl]);

  const patch = useCallback(async (body: Record<string, unknown>) => {
    if (!selected) return;
    setSaving(true);
    setError("");
    try {
      const data = (await api(`/api/admission-requests/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      })) as { request: PresentedRequest; events: { id?: number; actor: string; event: string; note: string | null; createdAt: string; fromStatus?: string | null; toStatus?: string | null }[]; documents?: RequestDocument[] };
      setSelected(data.request);
      setEvents(data.events ?? []);
      if (data.documents) setDocuments(data.documents);
      setInternalNote(data.request.internalNote);
      setReviewerInput(data.request.reviewer);
      setParentNote(data.request.parentNote);
      setAssessmentWhen(data.request.assessmentDate);
      await load();
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action could not be completed.");
      return null;
    } finally {
      setSaving(false);
    }
  }, [selected, load]);

  const runAction = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
    if (!selected) return null;
    const terminal = selected.status === "Approved" || selected.status === "Rejected";
    // An approved request can still be completed into a student record.
    if (terminal && action !== "updated" && action !== "create-student") {
      setError(`This request is ${selected.status} and can no longer be changed.`);
      return null;
    }
    return await patch({ action, ...extra });
  }, [selected, patch]);

  const terminal = selected ? selected.status === "Approved" || selected.status === "Rejected" : false;
  const canVerify = userRole === "admin";

  const saveReviewer = async () => {
    try { await patch({ reviewer: reviewerInput }); setMessage("Reviewer assigned."); } catch { /* surfaced */ }
  };
  const scheduleAssessment = async () => {
    if (!assessmentWhen) { setError("Pick an assessment date and time."); return; }
    await runAction("schedule-assessment", { assessmentDate: assessmentWhen });
  };
  const submitAssessment = scheduleAssessment;
  const requestChanges = async () => {
    const note = window.prompt("Parent-visible note — what should the parent change or provide?");
    if (note) await runAction("request-changes", { parentNote: note });
  };
  const rejectRequest = async () => {
    const reason = window.prompt("Internal rejection reason (required):");
    if (!reason) return;
    const parentMsg = window.prompt("Optional parent-visible message:") ?? "";
    await runAction("reject", { decisionReason: reason, parentNote: parentMsg });
  };
  /**
   * Approving a request completes the application: the session, section, fee
   * plan and due date come from the school setup. When the birth certificate
   * was manually verified the student is created without any waiver; only an
   * unverified document needs an authorized exception note.
   */
  const approveAndCreateStudent = async () => {
    if (!window.confirm("Approve this request and create the student record now?")) return;
    let exceptionReason = "";
    if (!requiredDocsVerified()) {
      const entered = window.prompt("Birth certificate is not verified for this inquiry. Record an authorized exception? Enter the reason (Cancel to stop):");
      if (!entered) return;
      exceptionReason = entered;
    }
    const result = (await runAction("approve", { activate: true, exceptionReason })) as { student?: { admissionNo: string; invoiceAmount: number } } | null;
    if (result?.student) {
      window.dispatchEvent(new Event("students-updated"));
      setMessage(`Approved — student ${result.student.admissionNo} created (invoice ${Number(result.student.invoiceAmount).toFixed(2)}). It is now in Student Information.`);
    } else if (result) {
      setMessage("Approved — draft application opened in the Admit Student wizard.");
    }
  };
  /** Completes an already approved request into the student record. */
  const createStudent = async () => {
    let exceptionReason = "";
    if (!requiredDocsVerified()) {
      const entered = window.prompt("Record an authorized exception for the unverified birth certificate? Enter the reason (Cancel to stop):");
      if (!entered) return;
      exceptionReason = entered;
    }
    const result = (await runAction("create-student", { exceptionReason })) as { student?: { admissionNo: string; invoiceAmount: number } } | null;
    if (result?.student) {
      window.dispatchEvent(new Event("students-updated"));
      setMessage(`Student ${result.student.admissionNo} created (invoice ${Number(result.student.invoiceAmount).toFixed(2)}) — now in Student Information.`);
    }
  };

  const uploadDocument = async () => {
    if (!pendingFile) { setError("Choose a file to upload first."); return; }
    try {
      const fileData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("The file could not be read."));
        reader.readAsDataURL(pendingFile);
      });
      await patch({ action: "upload-document", docType, fileName: pendingFile.name, fileType: pendingFile.type, fileSize: pendingFile.size, fileData });
      setPendingFile(null);
      setMessage("Document uploaded.");
    } catch { /* surfaced */ }
  };
  const verifyDocument = async (docId: number, verification: "Verified" | "Rejected") => {
    let note = "";
    if (verification === "Rejected") {
      const entered = window.prompt("Why is this document rejected?");
      if (!entered) return;
      note = entered;
    }
    try {
      await patch({ action: "verify-document", docId, verification, note });
      setMessage(verification === "Verified" ? "Document verified — the school record now counts it as checked." : "Document rejected.");
    } catch { /* surfaced */ }
  };
  const deleteDocument = async (doc: RequestDocument) => {
    if (!window.confirm(`Delete ${doc.docType} — ${doc.fileName}? This cannot be undone.`)) return;
    try {
      await patch({ action: "delete-document", docId: doc.id });
      setMessage("Document deleted.");
    } catch { /* surfaced */ }
  };

  /** Streams the file into the preview viewport (image or embedded PDF). */
  const openPreview = useCallback(async (doc: RequestDocument) => {
    if (!selected) return;
    setPreviewDoc(doc);
    setPreviewUrl("");
    try {
      const response = await fetch(`/api/admission-requests/${selected.id}/documents/${doc.id}`);
      if (!response.ok) throw new Error("The document could not be loaded.");
      setPreviewUrl(URL.createObjectURL(await response.blob()));
    } catch (err) {
      setPreviewDoc(null);
      setError(err instanceof Error ? err.message : "The document could not be loaded.");
    }
  }, [selected]);
  const closePreview = useCallback(() => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl("");
    setPreviewDoc(null);
  }, [previewUrl]);

  /** The required document a complete admission must show (client-side mirror of the server gate). */
  const REQUIRED_DOC_TYPE = "Birth Certificate / B-Form";
  /** True when the required document type has a manually verified file. */
  const requiredDocsVerified = () =>
    documents.some((doc) => doc.docType === REQUIRED_DOC_TYPE && doc.verification === "Verified");
  const submitNotes = async () => {
    try {
      await patch({ internalNote, parentNote });
      setMessage("Notes saved.");
    } catch { /* surfaced */ }
  };

  const exportCsv = () => {
    const header = ["Request No", "Student", "Desired Class", "Campus", "Guardian", "Relation", "Mobile", "Source", "Status", "Reviewer", "Received"];
    const body = filtered.map((row) => [
      row.requestNo, row.studentName, row.desiredClass, row.campus, row.guardianName,
      row.guardianRelation, row.guardianMobile, row.source, row.status, row.reviewer, row.createdAt,
    ].map(csvCell).join(","));
    downloadFile("admission-requests.csv", [header.join(","), ...body].join("\n"));
  };

  const closeForm = useCallback(() => { setFormOpen(false); setFormError(""); }, []);
  useEffect(() => {
    if (!formOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") closeForm(); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => { document.body.style.overflow = ""; window.removeEventListener("keydown", onKeyDown); };
  }, [formOpen, closeForm]);

  const updateDraft = (key: keyof Draft, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const submitNew = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!draft.studentName.trim() || !draft.desiredClass.trim() || !draft.guardianName.trim() || !draft.guardianMobile.trim()) {
      setFormError("Student name, desired class, guardian name and guardian mobile are required.");
      return;
    }
    try {
      const created = (await api("/api/admission-requests", {
        method: "POST",
        body: JSON.stringify({ ...draft, campus: draft.campus || boot?.campuses[0] || "Main Campus" }),
      })) as { requestNo: string };
      setMessage(`Request ${created.requestNo} created.`);
      setFormOpen(false);
      setDraft(emptyDraft);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The request could not be created.");
    }
  };

  const fileSizeLabel = (bytes: number) =>
    bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  void router;

  /** Status chip classes for the redesigned table (modals keep the global badges). */
  const tagFor = (status: string) =>
    status === "Approved" ? styles.tagOk
    : status === "Rejected" ? styles.tagBad
    : status === "Under Review" ? styles.tagInfo
    : status === "Changes Requested" ? styles.tagWarn
    : styles.tagSlate;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${styles.workspaceFocus}`}>
      {/* ------------------------------------------------------------ hero */}
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <FileText size={17} /> {page.module}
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
            <button className={`${base.secondary} ${tabulation.heroLink}`} onClick={() => { setDraft(emptyDraft); setFormError(""); setFormOpen(true); }} type="button">
              <Plus size={15} /> New request
            </button>
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#request-workspace">
              Workspace <ArrowDownRight size={15} />
            </a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div>
            <FileText size={44} />
          </div>
          <span>
            <Users size={25} />
          </span>
        </div>
      </header>

      {/* --------------------------------------------------------- metrics */}
      <div className={tabulation.metrics} aria-label="Admission requests summary">
        <div>
          <span><FileText size={17} aria-hidden="true" /></span>
          <div><small>Total requests</small><strong>{loading ? "—" : counts.total}</strong></div>
        </div>
        <div>
          <span><Clock size={17} aria-hidden="true" /></span>
          <div><small>Pending review</small><strong>{loading ? "—" : counts.pending}</strong></div>
        </div>
        <div>
          <span><CheckCircle2 size={17} aria-hidden="true" /></span>
          <div><small>Approved</small><strong>{loading ? "—" : counts.approved}</strong></div>
        </div>
        <div>
          <span><X size={17} aria-hidden="true" /></span>
          <div><small>Rejected</small><strong>{loading ? "—" : counts.rejected}</strong></div>
        </div>
      </div>

      {/* -------------------------------------------------------- channel */}
      <div className={styles.channel}>
        <span className={styles.channelIcon}><Users size={17} /></span>
        <div className={styles.channelText}>
          <b>Requests feed the Admit Student wizard</b>
          <div>Approve a request and its draft application opens pre-filled; the student record is created from the same queue.</div>
        </div>
        <span className={styles.channelTag}>{counts.pending} awaiting decision</span>
        <Link className={styles.channelLink} href="/admissions/new">
          Admit Student <ArrowRight size={14} />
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
      <section className={styles.panel} id="request-workspace">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Find a request</h2>
              <p>Search by request number, student, guardian or mobile — then narrow by status and source.</p>
            </div>
          </div>
          <span className={styles.count}>Showing {filtered.length} of {rows.length}</span>
        </div>
        <div className={styles.controls}>
          <label className={styles.search}>
            <Search size={14} />
            <input
              aria-label="Search requests"
              type="search"
              placeholder="REQ-2026…, student, guardian, mobile…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label className={styles.field}>
            <span>Status</span>
            <select className={styles.select} onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option>All</option>
              {REQUEST_STATUSES.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Source</span>
            <select className={styles.select} onChange={(event) => setSourceFilter(event.target.value)} value={sourceFilter}>
              <option>All</option>
              {REQUEST_SOURCES.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          {search || statusFilter !== "All" || sourceFilter !== "All" ? (
            <button
              className={`${styles.btn} ${styles.btnSmall}`}
              type="button"
              onClick={() => { setSearch(""); setStatusFilter("All"); setSourceFilter("All"); }}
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
              <h2>Submitted requests</h2>
              <p>From the public admission form, parent portal and walk-in intake. Open one to triage documents and decide.</p>
            </div>
          </div>
          <span className={styles.count}>Newest received first</span>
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
                  <th scope="col">Request</th>
                  <th scope="col">Student</th>
                  <th scope="col">Desired class</th>
                  <th scope="col">Guardian</th>
                  <th scope="col">Source</th>
                  <th scope="col">Received</th>
                  <th scope="col">Status</th>
                  <th scope="col" style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row, index) => (
                  <tr key={row.id}>
                    <td className={styles.rowNo}>{index + 1}</td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong><span className={styles.mono}>{row.requestNo}</span></strong>
                        <small>{row.applicationNo ? `App: ${row.applicationNo}` : row.reviewer || "Unassigned"}</small>
                      </div>
                    </td>
                    <td>
                      <div className={styles.who}>
                        <span className={styles.avatar}>{(row.studentName || "?").slice(0, 2).toUpperCase()}</span>
                        <span>
                          <strong>{row.studentName}</strong>
                          <small>{row.dateOfBirth ? `DOB ${row.dateOfBirth}` : "DOB not provided"}</small>
                        </span>
                      </div>
                    </td>
                    <td>{row.desiredClass}</td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong>{row.guardianName}</strong>
                        <small>{row.guardianRelation} · {row.guardianMobile}</small>
                      </div>
                    </td>
                    <td>{row.source}</td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong>{row.createdAt ? String(row.createdAt).slice(0, 10) : "—"}</strong>
                        <small>{row.createdAt ? String(row.createdAt).slice(11, 16) : ""}</small>
                      </div>
                    </td>
                    <td><span className={`${styles.tag} ${tagFor(row.status)}`}>{row.status}</span></td>
                    <td>
                      <div className={styles.actions}>
                        <button
                          className={`${styles.btn} ${styles.btnSmall}`}
                          aria-label={`View ${row.requestNo}`}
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
            <h3>No requests match this filter</h3>
            <p>Try another status or source, or clear the filters to see all {rows.length} requests.</p>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              type="button"
              onClick={() => { setSearch(""); setStatusFilter("All"); setSourceFilter("All"); }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className={styles.state}>
            <span className={styles.stateIcon}><Users size={22} /></span>
            <h3>No admission requests yet</h3>
            <p>Requests arrive from the public admission form and the parent portal — or record a walk-in or phone request yourself.</p>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              type="button"
              onClick={() => { setDraft(emptyDraft); setFormError(""); setFormOpen(true); }}
            >
              <Plus size={15} /> New request
            </button>
          </div>
        )}
      </section>

      {selected ? (
          <div className="xml-modal-backdrop" onClick={closeDetail}>
            <div className="xml-modal form-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Admission request ${selected.requestNo}`}>
              <div className="xml-modal-head">
                <div>
                  <h2><FileText size={18} />{selected.requestNo}</h2>
                  <p>{selected.studentName} · {selected.desiredClass} · <b className={`status-badge ${statusClass(selected.status)}`}>{selected.status}</b></p>
                </div>
                <button aria-label="Close request details" className="icon-btn" onClick={closeDetail} type="button"><X size={18} /></button>
              </div>
              <div className="student-form form-modal-body">
                {error ? <div className="form-message error">{error}</div> : null}
                {message ? <div className="form-message saved">{message}</div> : null}

                <section className="student-form-section">
                  <h3><User size={16} />Request Details</h3>
                  <div className="student-field-grid">
                    <label><span>Student</span><input readOnly value={selected.studentName} /></label>
                    <label><span>Date of Birth</span><input readOnly value={selected.dateOfBirth || "Not provided"} /></label>
                    <label><span>Gender</span><input readOnly value={selected.gender || "—"} /></label>
                    <label><span>Desired Class</span><input readOnly value={selected.desiredClass} /></label>
                    <label><span>Campus</span><input readOnly value={selected.campus} /></label>
                    <label><span>Previous School</span><input readOnly value={selected.previousSchool || "—"} /></label>
                    <label><span>Guardian</span><input readOnly value={`${selected.guardianName} (${selected.guardianRelation})`} /></label>
                    <label><span>Guardian Mobile</span><input readOnly value={selected.guardianMobile} /></label>
                    <label><span>Guardian Email</span><input readOnly value={selected.guardianEmail || "—"} /></label>
                    <label><span>Source</span><input readOnly value={selected.source} /></label>
                    <label><span>Reviewer</span><input readOnly value={selected.reviewer || "Unassigned"} /></label>
                    <label><span>Received</span><input readOnly value={selected.createdAt} /></label>
                    <label className="wide-field"><span>Address</span><input readOnly value={selected.address || "—"} /></label>
                    {selected.decisionReason ? (
                      <label className="wide-field"><span>Internal Decision Reason</span><input readOnly value={selected.decisionReason} /></label>
                    ) : null}
                  </div>
                </section>

                <section className="student-form-section">
                  <h3><User size={16} />Assigned Reviewer</h3>
                  <div className="student-field-grid">
                    <label>
                      <span>Reviewer / Officer</span>
                      <input disabled={terminal} onChange={(event) => setReviewerInput(event.target.value)} placeholder="Officer name" value={reviewerInput} />
                    </label>
                    <button
                      className="btn secondary"
                      disabled={saving || terminal || reviewerInput.trim() === (selected.reviewer || "").trim()}
                      onClick={saveReviewer}
                      type="button"
                    >
                      {saving ? "Saving..." : "Assign Reviewer"}
                    </button>
                  </div>
                </section>

                <section className="student-form-section">
                  <h3><FileText size={16} />Documents {documents.length ? <em className="form-counter">{documents.length}</em> : null}</h3>
                  {documents.length ? (
                    <div className="request-documents">
                      {documents.map((doc) => (
                        <div className="document-file" key={doc.id}>
                          <div className="document-file-main">
                            <span className="document-file-name">{doc.docType} — {doc.fileName}</span>
                            <span className="document-file-meta">
                              {fileSizeLabel(doc.fileSize)}{doc.fileType ? ` · ${doc.fileType}` : ""} · uploaded {doc.uploadedAt}{doc.reviewedBy ? ` · reviewed by ${doc.reviewedBy}` : ""}
                            </span>
                            {doc.reviewNote ? <small className="muted">Review note: {doc.reviewNote}</small> : null}
                          </div>
                          <span className={`doc-status-badge ${doc.verification.toLowerCase()}`}>{doc.verification}</span>
                          <span className="record-actions document-file-actions">
                            <button className="btn secondary small" onClick={() => { void openPreview(doc); }} type="button"><Eye size={14} />View</button>
                            {canVerify && !terminal && doc.verification !== "Verified" ? (
                              <button className="btn primary small" disabled={saving} onClick={() => { void verifyDocument(doc.id, "Verified"); }} type="button"><CheckCircle2 size={14} />Verify</button>
                            ) : null}
                            {canVerify && !terminal && doc.verification !== "Rejected" ? (
                              <button className="btn danger small" disabled={saving} onClick={() => { void verifyDocument(doc.id, "Rejected"); }} type="button">Reject</button>
                            ) : null}
                            {canVerify && !terminal ? (
                              <button aria-label={`Delete ${doc.fileName}`} className="btn danger small icon-only" disabled={saving} onClick={() => { void deleteDocument(doc); }} title="Delete document" type="button"><Trash2 size={14} /></button>
                            ) : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="issued-note">No documents attached yet. Upload the file, open it with View, check it yourself, then press Verify — a verified document is what lets the admission go through.</p>
                  )}
                  {!terminal ? (
                    <div className="student-field-grid">
                      <label>
                        <span>Document Type</span>
                        <select onChange={(event) => setDocType(event.target.value)} value={docType}>
                          {REQUEST_DOC_TYPES.map((value) => <option key={value}>{value}</option>)}
                        </select>
                      </label>
                      <label>
                        <span>File (image or PDF, max 5 MB)</span>
                        <input accept="image/*,application/pdf" onChange={(event) => setPendingFile(event.target.files?.[0] ?? null)} type="file" />
                      </label>
                      <button className="btn secondary" disabled={saving || !pendingFile} onClick={uploadDocument} type="button">
                        <Upload size={15} />{saving ? "Uploading..." : "Upload Document"}
                      </button>
                    </div>
                  ) : null}
                </section>

                {selected.status !== "Approved" && selected.status !== "Rejected" ? (
                  <>
                    <section className="student-form-section">
                      <h3><CalendarDays size={16} />Assessment / Interview</h3>
                      <div className="student-field-grid">
                        <label>
                          <span>Date &amp; Time</span>
                          <input onChange={(event) => setAssessmentWhen(event.target.value)} type="datetime-local" value={assessmentWhen} />
                        </label>
                        <button className="btn secondary" disabled={saving} onClick={submitAssessment} type="button">{saving ? "Saving..." : "Schedule Assessment"}</button>
                      </div>
                    </section>

                    <section className="student-form-section">
                      <h3><FileText size={16} />Notes</h3>
                      <label><span>Parent-visible note</span><textarea onChange={(event) => setParentNote(event.target.value)} rows={2} value={parentNote} placeholder="Shown to the parent in the portal / messages" /></label>
                      <label><span>Internal note (staff only)</span><textarea onChange={(event) => setInternalNote(event.target.value)} rows={2} value={internalNote} placeholder="Never shared with the parent" /></label>
                      <button className="btn secondary" disabled={saving} onClick={submitNotes} type="button">{saving ? "Saving..." : "Save Notes"}</button>
                    </section>
                  </>
                ) : null}

                {selected.status === "Approved" && selected.applicationId ? (
                  <div className="approval-note">
                    <span className="status-badge info">Approved — application {selected.applicationNo} is ready.</span>
                    <button className="btn primary" disabled={saving} onClick={createStudent} type="button">{saving ? "Creating..." : "Create Student"}</button>
                    <Link className="btn secondary" href={`/admissions/new?id=${selected.applicationId}`}>Open Draft Application</Link>
                  </div>
                ) : null}
                {selected.status === "Rejected" ? (
                  <div className="approval-note">
                    <span className="status-badge rejected">Rejected — {selected.decisionReason}</span>
                  </div>
                ) : null}

                <section className="student-form-section">
                  <h3><Clock size={16} />Activity</h3>
                  {events.length ? (
                    <div className="request-timeline">
                      {events.map((item) => (
                        <div className="timeline-entry" key={item.id ?? item.createdAt}>
                          <strong>{item.event}</strong>
                          <span>{item.actor} · {item.createdAt}</span>
                          {item.fromStatus && item.toStatus && item.fromStatus !== item.toStatus ? (
                            <small>{item.fromStatus} → {item.toStatus}</small>
                          ) : null}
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
                {selected.status !== "Approved" && selected.status !== "Rejected" ? (
                  <>
                    <button className="btn secondary" disabled={saving || selected.status === "Under Review"} onClick={() => runAction("start-review")} type="button">Start Review</button>
                    <button className="btn secondary" disabled={saving} onClick={requestChanges} type="button">Request Changes</button>
                    <button className="btn secondary" disabled={saving} onClick={rejectRequest} type="button">Reject</button>
                    <button className="btn primary" disabled={saving} onClick={approveAndCreateStudent} type="button">{saving ? "Saving..." : "Approve & Create Student"}</button>
                  </>
                ) : (
                  <span className="issued-note">Decision recorded — this request is closed.</span>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {previewDoc ? (
          <div className="xml-modal-backdrop doc-preview-backdrop" onClick={closePreview}>
            <div className="doc-preview-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Document preview — ${previewDoc.fileName}`}>
              <div className="xml-modal-head">
                <div>
                  <h2><FileText size={18} />{previewDoc.docType}</h2>
                  <p>{previewDoc.fileName} · {fileSizeLabel(previewDoc.fileSize)} · <b className={`doc-status-badge ${previewDoc.verification.toLowerCase()}`}>{previewDoc.verification}</b></p>
                </div>
                <div className="doc-preview-head-actions">
                  {canVerify && !terminal && previewDoc.verification !== "Verified" ? (
                    <button className="btn primary small" disabled={saving} onClick={() => { void verifyDocument(previewDoc.id, "Verified"); }} type="button"><CheckCircle2 size={14} />Verify</button>
                  ) : null}
                  {canVerify && !terminal && previewDoc.verification !== "Rejected" ? (
                    <button className="btn danger small" disabled={saving} onClick={() => { void verifyDocument(previewDoc.id, "Rejected"); }} type="button">Reject</button>
                  ) : null}
                  {previewUrl ? <a className="btn secondary small" download={previewDoc.fileName} href={previewUrl}><Download size={14} />Download</a> : null}
                  <button aria-label="Close preview" className="icon-btn" onClick={closePreview} type="button"><X size={18} /></button>
                </div>
              </div>
              <div className="doc-preview-body">
                {previewUrl ? (
                  previewDoc.fileType.startsWith("image/")
                    ? <img alt={previewDoc.fileName} src={previewUrl} />
                    : <iframe src={previewUrl} title={previewDoc.fileName} />
                ) : (
                  <p className="issued-note">Loading document…</p>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {formOpen ? (
          <div className="xml-modal-backdrop" onClick={closeForm}>
            <div className="xml-modal form-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="New Admission Request">
              <div className="xml-modal-head">
                <div>
                  <h2><Plus size={18} />New Admission Request</h2>
                  <p>Record a walk-in or phone request from a parent before starting the admission wizard.</p>
                </div>
                <button aria-label="Close form" className="icon-btn" onClick={closeForm} type="button"><X size={18} /></button>
              </div>
              <form className="student-form form-modal-body" id="admission-request-form" onSubmit={submitNew}>
                {formError ? <div className="form-message error">{formError}</div> : null}
                <section className="student-form-section">
                  <h3><User size={16} />Student</h3>
                  <div className="student-field-grid">
                    <label><span>Student Name<b>*</b></span><input onChange={(event) => updateDraft("studentName", event.target.value)} value={draft.studentName} placeholder="e.g. Ahmed Ali" /></label>
                    <label><span>Date of Birth</span><input onChange={(event) => updateDraft("dateOfBirth", event.target.value)} type="date" value={draft.dateOfBirth} /></label>
                    <label><span>Gender</span><select onChange={(event) => updateDraft("gender", event.target.value)} value={draft.gender}><option>Male</option><option>Female</option><option>Other</option></select></label>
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
                    <label><span>Previous School</span><input onChange={(event) => updateDraft("previousSchool", event.target.value)} value={draft.previousSchool} /></label>
                  </div>
                </section>
                <section className="student-form-section">
                  <h3><Users size={16} />Guardian</h3>
                  <div className="student-field-grid">
                    <label><span>Guardian Name<b>*</b></span><input onChange={(event) => updateDraft("guardianName", event.target.value)} value={draft.guardianName} /></label>
                    <label><span>Relation</span><select onChange={(event) => updateDraft("guardianRelation", event.target.value)} value={draft.guardianRelation}>{GUARDIAN_RELATIONS.map((value) => <option key={value}>{value}</option>)}</select></label>
                    <label><span>Mobile<b>*</b></span><input onChange={(event) => updateDraft("guardianMobile", event.target.value)} placeholder="+92 300 1234567" value={draft.guardianMobile} /></label>
                    <label><span>Email</span><input onChange={(event) => updateDraft("guardianEmail", event.target.value)} type="email" value={draft.guardianEmail} /></label>
                    <label><span>Source</span><select onChange={(event) => updateDraft("source", event.target.value)} value={draft.source}>{REQUEST_SOURCES.map((value) => <option key={value}>{value}</option>)}</select></label>
                    <label className="wide-field"><span>Address</span><input onChange={(event) => updateDraft("address", event.target.value)} value={draft.address} /></label>
                  </div>
                </section>
              </form>
              <div className="student-form-actions form-modal-foot">
                <button className="btn secondary" onClick={closeForm} type="button">Cancel</button>
                <button className="btn primary" type="submit" form="admission-request-form">Create Request</button>
              </div>
            </div>
          </div>
        ) : null}
    </section>
  );
}
