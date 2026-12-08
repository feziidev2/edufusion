"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Bell, CheckCircle2, ClipboardCheck, ClipboardList, FileWarning, ListFilter, LockKeyhole, Plus,
  RefreshCw, Search, Send, ShieldCheck, ThumbsUp, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { schoolReportDates } from "@/lib/report-format";
import shared from "./detailed-income-report-view.module.css";
import styles from "./behavior-recording-view.module.css";

type Incident = {
  id: number; incidentNo: string; admissionNo: string; studentName: string; grade: string; section: string; campus: string;
  incidentDate: string; categoryName: string; tone: string; severity: string; description: string; location: string;
  points: number; actionTaken: string; attachmentName: string; canDownloadEvidence: boolean; hasAttachment: boolean;
  visibility: string; status: string; isSerious: boolean; reviewerName: string; reviewStatus: string; reviewNotes: string;
  reviewedBy: string; parentNotify: string; parentNotifyApprovedBy: string; recordedBy: string;
};
type Detail = {
  incident: Incident; events: { event: string; actor: string; note: string; createdAt: string }[]; userRole: string; canReview: boolean;
};
type Listing = {
  incidents: Incident[];
  summary: { positive: number; concern: number; seriousPendingReview: number; pendingNotifyApproval: number };
  options: {
    students: { id: number; admissionNo: string; name: string; grade: string; section: string; campus: string }[];
    categories: { id: number; name: string; tone: string; description: string; defaultSeverity: string; defaultPoints: number; followUp: boolean; recordable: boolean }[];
    reviewers: { id: number; name: string; role: string; campus: string }[];
  };
  userRole: string;
};
const endpoint = "/api/behavior/behavior-recording";
const severities = ["Low", "Medium", "High", "Critical"];
const visibilities = ["All teachers", "Class teachers", "Admin only"];
const statuses = ["Recorded", "Sent for review", "Reviewed", "Closed"];
const emptyFilters = { from: "", to: "", tone: "", severity: "", status: "", categoryId: "", q: "" };
const recordForm = () => ({
  studentId: "", incidentDate: schoolReportDates()?.toDate ?? "", categoryId: "", description: "",
  severity: "", location: "", points: "", actionTaken: "", visibility: "All teachers", reviewerId: "", parentNotifyRequested: false,
});

async function api<T>(query = "", body?: object | FormData, signal?: AbortSignal) {
  const options = body instanceof FormData ? { method: "POST", body }
    : body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { signal };
  const response = await fetch(endpoint + query, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

export default function BehaviorRecordingView({ page }: { page: PageSpec }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(emptyFilters);
  const [applied, setApplied] = useState(emptyFilters);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(recordForm);
  const [file, setFile] = useState<File | null>(null);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailNotice, setDetailNotice] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [action, setAction] = useState<"" | "review" | "approve-notify" | "close">("");
  const [decision, setDecision] = useState("Approved");
  const [notes, setNotes] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const evidenceInput = useRef<HTMLInputElement>(null);
  const posting = useRef(false);

  const load = useCallback(async (next: typeof emptyFilters, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const payload = await api<Listing>("?" + new URLSearchParams(next), undefined, signal);
      if (!signal?.aborted) { setListing(payload); setApplied(next); }
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : "Could not load behavior records.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  const openDetail = useCallback(async (id: number) => {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setDetail(null);
    setDetailError("");
    setDetailNotice("");
    setAction("");
    setDetailLoading(true);
    if (!dialog.current?.open) dialog.current?.showModal();
    try {
      const payload = await api<Detail>("?incidentId=" + id, undefined, controller.signal);
      if (!controller.signal.aborted) setDetail(payload);
    } catch (failure) {
      if (!controller.signal.aborted) setDetailError(failure instanceof Error ? failure.message : "Could not load incident details.");
    } finally {
      if (!controller.signal.aborted) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load records for the initial view.
    void load(emptyFilters, controller.signal);
    const id = Number(new URLSearchParams(location.search).get("incidentId"));
    if (Number.isSafeInteger(id) && id > 0) void openDetail(id);
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [load, openDetail]);

  const today = schoolReportDates()?.toDate ?? "";
  const categories = listing?.options.categories ?? [];
  const category = categories.find((row) => String(row.id) === draft.categoryId);
  const student = listing?.options.students.find((row) => String(row.id) === draft.studentId);
  const severity = draft.severity || category?.defaultSeverity || "Low";
  const serious = severity === "High" || severity === "Critical";
  const reviewers = [...new Map(listing?.options.reviewers.filter((row) =>
    row.role === "admin" || (row.role === "staff" && draft.visibility !== "Admin only" && student && row.campus === student.campus),
  ).map((row) => [row.id, row])).values()];
  const dirty = (Object.keys(filters) as (keyof typeof emptyFilters)[]).some((key) => filters[key] !== applied[key]);
  const incident = detail?.incident;
  const pendingReview = incident?.reviewStatus === "Pending";
  const pendingNotice = incident?.parentNotify === "Pending approval";
  const canNotify = !!incident && pendingNotice && (!incident.isSerious || incident.reviewStatus === "Approved");
  const admin = detail?.userRole === "admin";
  const rows = listing?.incidents ?? [];

  const setField = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  function clearRecord() {
    setDraft(recordForm());
    setFile(null);
    setFormError("");
    if (evidenceInput.current) evidenceInput.current.value = "";
  }

  function filterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (filters.from && filters.to && filters.from > filters.to) {
      setError("From date must be on or before To date.");
      return;
    }
    void load(filters);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (posting.current || !category || draft.description.trim().length < 10 || (category.followUp && !draft.actionTaken.trim())) {
      if (!posting.current) setFormError("Complete the required fields and enter at least 10 characters in the description.");
      return;
    }
    posting.current = true;
    setSaving(true);
    setFormError("");
    setNotice("");
    try {
      const payload = { ...draft, kind: "record", tone: category.tone };
      const data = new FormData();
      if (file) { data.set("record", JSON.stringify(payload)); data.set("evidence", file); }
      const result = await api<{ message: string }>("", file ? data : payload);
      clearRecord();
      setNotice(result.message);
      await load(applied);
    } catch (failure) {
      setFormError(failure instanceof Error ? failure.message : "The incident could not be saved.");
    } finally {
      posting.current = false;
      setSaving(false);
    }
  }

  function startAction(value: typeof action) {
    setAction(value);
    setDecision("Approved");
    setNotes("");
    setDetailNotice("");
    setDetailError("");
  }

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!incident || !action || posting.current || (action === "review" && decision === "Rejected" && !notes.trim())) return;
    posting.current = true;
    setSaving(true);
    setDetailError("");
    try {
      const result = await api<{ message: string }>("", { kind: action, incidentId: incident.id, decision, notes, note: notes });
      setAction("");
      setDetailNotice(result.message);
      await Promise.all([load(applied), api<Detail>("?incidentId=" + incident.id).then(setDetail)]);
    } catch (failure) {
      setDetailError(failure instanceof Error ? failure.message : "The action could not be recorded.");
    } finally {
      posting.current = false;
      setSaving(false);
    }
  }

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><ShieldCheck size={16} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Recognize positive behavior, document concerns, and follow incidents through review.</p>
          <div className={shared.actions}>
            <a className={shared.jump} href="#record-incident"><Plus size={16} />Record incident</a>
            <a className={shared.export} href="#behavior-register"><ClipboardList size={15} />Incident register</a>
            <button className={shared.export} type="button" disabled={loading || saving} onClick={() => void load(applied)}><RefreshCw size={15} />Refresh</button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}>
          <span className={shared.heroIcon}><ClipboardCheck size={19} /></span>
          <div><p>Review queue</p><strong>{listing ? listing.summary.seriousPendingReview + " pending" : "—"}</strong><small>High and critical incidents in this view</small></div>
        </div>
      </header>

      <section className={shared.metrics} aria-label="Behavior summary" aria-busy={loading}>
        {[
          { label: "Positive records", value: listing?.summary.positive, tone: shared.teal, icon: ThumbsUp },
          { label: "Concern records", value: listing?.summary.concern, tone: shared.amber, icon: FileWarning },
          { label: "Reviews pending", value: listing?.summary.seriousPendingReview, tone: shared.blue, icon: ClipboardCheck },
          { label: "Parent approvals pending", value: listing?.summary.pendingNotifyApproval, tone: shared.violet, icon: Bell },
        ].map(({ label, value, tone, icon: Icon }) => <article className={shared.metric + " " + tone} key={label}>
          <div><span><Icon size={16} /></span><h2>{label}</h2></div><p><strong>{value ?? "—"}</strong></p>
        </article>)}
      </section>

      <section className={shared.transactions} id="record-incident" aria-labelledby="record-heading">
        <div className={shared.tableHeading}><div><h2 id="record-heading">Record an incident</h2><p>Describe what happened and who was involved. Keep other students’ names out of the notes.</p></div>
          <span className={styles.badge} data-tone={category?.tone}>{category?.tone || "Choose a category"}</span></div>
        <form onSubmit={submit}>
          <fieldset className={styles.recordFields} disabled={!listing || saving}>
            <label>Student<select required value={draft.studentId} onChange={(event) => setDraft({ ...draft, studentId: event.target.value, reviewerId: "" })}>
              <option value="">Choose an active student</option>{listing?.options.students.map((row) => <option key={row.id} value={row.id}>
                {row.name} · {row.admissionNo} · {[row.grade, row.section, row.campus].filter(Boolean).join(" / ")}
              </option>)}</select></label>
            <label>Incident date<input type="date" required min="1000-01-01" max={today} value={draft.incidentDate} onInput={(event) => setField("incidentDate", event.currentTarget.value)} /></label>
            <label>Category<select required value={draft.categoryId} onChange={(event) => setDraft({ ...draft, categoryId: event.target.value, severity: "", points: "", reviewerId: "" })}>
              <option value="">Choose a category</option>{categories.filter((row) => row.recordable).map((row) => <option value={row.id} key={row.id}>{row.name} · {row.tone}</option>)}
            </select></label>
            <label>Severity<select value={draft.severity} onChange={(event) => setDraft({ ...draft, severity: event.target.value, reviewerId: "" })}>
              <option value="">Category default{category ? " (" + category.defaultSeverity + ")" : ""}</option>
              {severities.map((value) => <option key={value}>{value}</option>)}</select></label>
            {category?.description && <p className={styles.full + " " + styles.hint}>{category.description}</p>}
            <label className={styles.full}>Factual description<textarea required minLength={10} maxLength={4000} rows={3} value={draft.description}
              placeholder="Describe the observed behavior, when it happened, and the context." onChange={(event) => setField("description", event.target.value)} /></label>
            <label>Location <small>(optional)</small><input maxLength={120} value={draft.location} onChange={(event) => setField("location", event.target.value)} /></label>
            <label>Points<input type="number" min={-100} max={100} step={1} value={draft.points} placeholder={category ? String(category.defaultPoints) : "Category default"}
              onInput={(event) => setField("points", event.currentTarget.value)} /></label>
            <label>Action taken {!category?.followUp && <small>(optional)</small>}<input required={category?.followUp} maxLength={255} value={draft.actionTaken} onChange={(event) => setField("actionTaken", event.target.value)} /></label>
            <label>Visibility<select value={draft.visibility} onChange={(event) => setDraft({ ...draft, visibility: event.target.value, reviewerId: "" })}>
              {visibilities.map((value) => <option key={value}>{value}</option>)}</select></label>
            <label>Evidence file <small>(optional)</small><input ref={evidenceInput} type="file" accept=".pdf,.png,.jpg,.jpeg" aria-describedby="behavior-evidence-help"
              onChange={(event) => {
                const picked = event.target.files?.[0];
                if (picked && (!/\.(pdf|png|jpe?g)$/i.test(picked.name) || !picked.size || picked.size > 5 * 1024 * 1024)) {
                  event.target.value = "";
                  setFile(null);
                  setFormError("Choose a PDF, PNG or JPEG file up to 5 MB.");
                } else { setFile(picked ?? null); setFormError(""); }
              }} /></label>
            {serious && <label>Designated reviewer<select value={draft.reviewerId} onChange={(event) => setField("reviewerId", event.target.value)}>
              <option value="">Default administrator</option>{reviewers.map((row) => <option key={row.id} value={row.id}>{row.name} · {row.role}</option>)}</select></label>}
            <p className={styles.full + " " + styles.hint} id="behavior-evidence-help"><LockKeyhole size={13} />PDF, PNG or JPEG · Up to 5 MB · Visible to the recorder and administrators</p>
            {serious && <p className={styles.full + " " + styles.reviewHint}>This incident will be sent to the designated reviewer.</p>}
            <label className={styles.full + " " + styles.check}><input type="checkbox" checked={draft.parentNotifyRequested} onChange={(event) => setField("parentNotifyRequested", event.target.checked)} />Request parent notification for administrator approval</label>
          </fieldset>
          <div className={styles.formFoot}>
            <div aria-live="polite">{notice && <p className={styles.notice}><CheckCircle2 size={15} />{notice}</p>}</div>
            <button className={shared.receiptButton} disabled={saving} type="button" onClick={() => { setNotice(""); clearRecord(); }}>Clear form</button>
            <button className={shared.generate} disabled={saving || !listing} type="submit"><Send size={15} />Submit incident</button>
          </div>
          {formError && <p className={styles.error} role="alert">{formError}</p>}
        </form>
      </section>

      <section className={shared.transactions} id="behavior-register" aria-labelledby="register-heading">
        <div className={shared.tableHeading}><div><h2 id="register-heading">Incident register</h2>
          <p>{listing?.userRole === "staff" ? "Incidents you recorded or were assigned to review." : "Recent behavior records and their review status."}</p></div></div>
        <form className={styles.filters} onSubmit={filterSubmit} aria-label="Incident filters">
          <fieldset className={styles.filterFields} disabled={loading}>
            {(["from", "to"] as const).map((key) => <label key={key}>{key === "from" ? "From date" : "To date"}<input type="date" value={filters[key]} onInput={(event) => {
              const value = event.currentTarget.value;
              setFilters((current) => ({ ...current, [key]: value }));
            }} /></label>)}
            {([
              ["tone", "Tone", ["Positive", "Concern"]], ["severity", "Severity", severities], ["status", "Status", statuses],
            ] as const).map(([key, label, values]) => <label key={key}>{label}<select value={filters[key]} onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}>
              <option value="">All</option>{values.map((value) => <option key={value}>{value}</option>)}</select></label>)}
            <label>Category<select value={filters.categoryId} onChange={(event) => setFilters({ ...filters, categoryId: event.target.value })}>
              <option value="">All categories</option>{categories.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
            <label className={styles.full}>Search<input type="search" placeholder="Incident number, student or description" maxLength={80} value={filters.q} onChange={(event) => setFilters({ ...filters, q: event.target.value })} /></label>
          </fieldset>
          <div className={shared.filterFoot}><p role="status">{loading ? "Loading incidents…" : dirty ? "Apply filters to update the register." : rows.length + (rows.length === 1 ? " incident" : " incidents") + " shown"}</p>
            <div className={styles.actions}>
              <button className={shared.receiptButton} type="button" disabled={loading} onClick={() => { setFilters(emptyFilters); void load(emptyFilters); }}>Clear filters</button>
              <button className={shared.generate} type="submit" disabled={loading}><ListFilter size={14} />Apply filters</button>
            </div></div>
        </form>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {rows.length ? <div className={shared.tableWrap} role="region" aria-label="Behavior incidents table" tabIndex={0}>
          <table className={shared.table + " " + styles.table}><thead><tr><th scope="col">Incident</th><th scope="col">Student</th><th scope="col">Category</th><th scope="col">Severity</th><th scope="col">Status</th><th scope="col">Points</th><th scope="col">Parent notice</th><th scope="col">Action</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.id}>
              <td><strong>{row.incidentNo}</strong><small>{row.incidentDate}</small></td>
              <td><strong>{row.studentName}</strong><small>{[row.admissionNo, row.grade, row.section].filter(Boolean).join(" · ")}</small></td>
              <td><span className={styles.badge} data-tone={row.tone}>{row.tone}</span><small>{row.categoryName}</small></td>
              <td><span className={styles.badge} data-tone={row.severity}>{row.severity}</span></td>
              <td>{row.status}{row.reviewerName && <small>{row.reviewStatus} · {row.reviewerName}</small>}</td>
              <td>{row.points}</td><td>{row.parentNotify}</td>
              <td><button className={shared.receiptButton} type="button" onClick={() => void openDetail(row.id)}><Search size={14} />View</button></td>
            </tr>)}</tbody></table>
        </div> : <p className={shared.empty}>{loading ? "Loading records…" : listing ? "No incidents match these filters." : "The register is unavailable."}</p>}
      </section>

      <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="behavior-detail-heading"
        onClose={() => { detailRequest.current?.abort(); setDetail(null); }} onCancel={(event) => { if (saving) event.preventDefault(); }}>
        <header className={shared.dialogHead}><div><h2 id="behavior-detail-heading">{incident?.incidentNo ?? "Incident details"}</h2>{incident && <p>{incident.status} · {incident.incidentDate}</p>}</div>
          <button className={styles.close} type="button" aria-label="Close" disabled={saving} onClick={() => dialog.current?.close()}><X size={18} /></button></header>
        {detailLoading && <p className={shared.empty}>Loading incident…</p>}
        {detailError && <p className={styles.error} role="alert">{detailError}</p>}
        {detailNotice && <p className={styles.dialogNotice} role="status">{detailNotice}</p>}
        {incident && <>
          <div className={styles.details}>
            <dl>
              {[
                ["Student", incident.studentName + " · " + incident.admissionNo], ["Campus", incident.campus],
                ["Category", incident.categoryName + " · " + incident.tone], ["Severity", incident.severity],
                ["Location", incident.location], ["Points", incident.points], ["Visibility", incident.visibility],
                ["Recorded by", incident.recordedBy], ["Review", incident.isSerious ? [incident.reviewStatus, incident.reviewerName, incident.reviewedBy].filter(Boolean).join(" · ") : "No review required"],
                ["Parent notice", [incident.parentNotify, incident.parentNotifyApprovedBy].filter(Boolean).join(" · ")],
              ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value === "" ? "—" : value}</dd></div>)}
            </dl>
            <h3>Description</h3><p className={styles.description}>{incident.description}</p>
            {incident.actionTaken && <><h3>Action taken</h3><p>{incident.actionTaken}</p></>}
            {incident.reviewNotes && <><h3>Review notes</h3><p>{incident.reviewNotes}</p></>}
            {incident.hasAttachment && <><h3>Evidence</h3>{incident.canDownloadEvidence
              ? <a className={shared.receiptButton} href={endpoint + "?incidentId=" + incident.id + "&evidence=1"} download>Download {incident.attachmentName || "evidence"}</a>
              : <p>{incident.attachmentName || "Restricted evidence"}</p>}</>}
          </div>
          <details className={styles.audit}><summary>Audit trail</summary><ol>{detail?.events.map((event, index) => <li key={index}>
            <strong>{event.event}</strong><small>{[event.actor, event.createdAt].filter(Boolean).join(" · ")}</small>{event.note && <p>{event.note}</p>}
          </li>)}</ol></details>
          {pendingNotice && !canNotify && <p className={styles.actionHint}>{incident.reviewStatus === "Rejected" ? "Parent notification is blocked because the review was rejected." : "Approve the review before authorizing a parent notification."}</p>}
          {!action && <footer className={styles.dialogFoot}>
            {detail?.canReview && pendingReview && <button className={shared.generate} disabled={saving} type="button" onClick={() => startAction("review")}>Record review</button>}
            {admin && canNotify && <button className={shared.receiptButton} disabled={saving} type="button" onClick={() => startAction("approve-notify")}>Approve parent notification</button>}
            {admin && !pendingReview && incident.status !== "Closed" && <button className={shared.receiptButton} disabled={saving} type="button" onClick={() => startAction("close")}>Close incident</button>}
          </footer>}
          {action && <form className={styles.actionForm} onSubmit={submitAction}>
            <fieldset className={styles.recordFields} disabled={saving}>
              {action === "review" && <label>Decision<select value={decision} onChange={(event) => setDecision(event.target.value)}><option>Approved</option><option>Rejected</option></select></label>}
              {action === "approve-notify" && <p className={styles.full}>Send a brief in-app notice to the active parent accounts linked to this student. The incident description and evidence stay private.</p>}
              {action === "close" && <p className={styles.full}>Mark this incident closed and record the action in its audit trail.</p>}
              <label>Notes<input required={action === "review" && decision === "Rejected"} maxLength={255} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
            </fieldset>
            <footer className={styles.dialogFoot}><button className={shared.receiptButton} type="button" disabled={saving} onClick={() => startAction("")}>Cancel</button>
              <button className={shared.generate} type="submit" disabled={saving || (action === "review" && decision === "Rejected" && !notes.trim())}>
                {action === "review" ? "Save review" : action === "close" ? "Confirm close" : "Approve and notify"}</button></footer>
          </form>}
        </>}
      </dialog>
    </section>
  );
}
