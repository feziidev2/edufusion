"use client";

import Image from "next/image";
import { ArrowDown, ArrowRight, Award, BadgeCheck, ClipboardCheck, FileDown, FileText, Plus, Printer, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCampusValue } from "@/lib/campus-context";
import {
  certificateTemplates, certificateTitles, certificateTypes, type CertificateDirectory, type CertificateDraft, type CertificateRecord,
  type CertificateSignatory, type CertificateSnapshot, type CertificateStudent,
} from "@/lib/student-certificates";
import { downloadMarksheets } from "./download-exam-marksheets";
import base from "./exam-grades-particular-view.module.css";
import theme from "./exam-tabulation-view.module.css";
import print from "./exam-print-marksheets-view.module.css";
import styles from "./student-certificates-view.module.css";

type Catalog = Omit<CertificateSnapshot, "signatory"> & { signatories: CertificateSignatory[] };
const endpoint = "/api/certification/student-certificates";
const defaultDraft = (today: string): CertificateDraft =>
  ({ studentId: 0, type: "Bonafide", issueDate: today, purpose: "", remarks: "", template: "Classic", signatory: "principal" });
const statuses = ["Draft", "Verified", "Approved", "Issued", "Revoked"] as const;

async function api<T>(signal: AbortSignal, params?: Record<string, string>, body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(endpoint + (params ? "?" + new URLSearchParams(params) : ""), {
    cache: "no-store", signal,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || "The certificate request failed.");
  return result;
}

export default function StudentCertificatesView() {
  const campus = useCampusValue();
  return <Workspace key={campus} campus={campus} />;
}

function Workspace({ campus }: { campus: string }) {
  const [directory, setDirectory] = useState<CertificateDirectory | null>(null);
  const [record, setRecord] = useState<CertificateRecord | null>(null);
  const [draft, setDraft] = useState<CertificateDraft | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [studentSearch, setStudentSearch] = useState("");
  const [students, setStudents] = useState<CertificateStudent[]>([]);
  const [studentError, setStudentError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [type, setType] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [share, setShare] = useState<{ code: string; url: string; qr: string } | null>(null);
  const current = useRef<AbortController | null>(null);
  const working = useRef<HTMLElement>(null);
  const printArea = useRef<HTMLDivElement>(null);
  const errorPanel = useRef<HTMLParagraphElement>(null);

  const run = useCallback(async (work: (signal: AbortSignal) => Promise<void>) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try { await work(signal); }
    catch (err) {
      if (!signal.aborted) {
        setError(err instanceof Error ? err.message : "The certificate action failed.");
        requestAnimationFrame(() => errorPanel.current?.focus());
      }
    } finally { if (!signal.aborted) setBusy(false); }
  }, []);
  const load = useCallback(async (signal: AbortSignal) => {
    const data = await api<CertificateDirectory>(signal);
    if (!signal.aborted) setDirectory(data);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void run(load);
    return () => current.current?.abort();
  }, [load, run]);

  const editing = Boolean(draft && (!record || record.status === "Draft"));
  useEffect(() => {
    if (!editing) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      void api<{ students: CertificateStudent[] }>(signal, { search: studentSearch }).then((result) => {
        if (!signal.aborted) { setStudents(result.students); setStudentError(""); }
      }).catch((err: Error) => { if (!signal.aborted) setStudentError(err.message); });
    }, 180);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [editing, studentSearch]);

  const code = record?.code;
  useEffect(() => {
    if (!code) return;
    let active = true;
    const url = new URL("/certification/verify#" + code, window.location.origin).href;
    void import("qrcode").then((module) => module.toDataURL(url, { margin: 2, width: 168, color: { dark: "#143b42", light: "#FFFFFF" } }))
      .catch(() => "").then((qr) => { if (active) setShare({ code, url, qr }); });
    return () => { active = false; };
  }, [code]);

  const currentShare = share?.code === code ? share : null;
  const focusWork = () => requestAnimationFrame(() => working.current?.focus());
  const leaveDraft = () => !dirty || window.confirm("Discard unsaved certificate changes?");
  const setRecordState = async (result: CertificateRecord, signal: AbortSignal) => {
    if (signal.aborted) return;
    setRecord(result);
    setDraft(result.form);
    setDirty(false);
    setRevokeOpen(false);
    setReason("");
    setCatalog(null);
    setStudentSearch("");
    if (result.status === "Draft") {
      const info = await api<Catalog>(signal, { studentId: String(result.form.studentId) });
      if (!signal.aborted) setCatalog(info);
    }
  };
  const open = (id: number) => {
    if (record?.id === id) { focusWork(); return; }
    if (!leaveDraft()) return;
    void run(async (signal) => {
      await setRecordState(await api<CertificateRecord>(signal, { id: String(id) }), signal);
      if (!signal.aborted) focusWork();
    });
  };
  const start = () => {
    if (!directory || !leaveDraft()) return;
    setRecord(null);
    setDraft(defaultDraft(directory.today));
    setCatalog(null);
    setDirty(false);
    setRevokeOpen(false);
    setStudentSearch("");
    setStudentError("");
    setError("");
    setNotice("");
    focusWork();
  };
  const refresh = () => {
    if (!leaveDraft()) return;
    void run(async (signal) => {
      await load(signal);
      if (record) await setRecordState(await api<CertificateRecord>(signal, { id: String(record.id) }), signal);
      else if (!signal.aborted) { setDraft(null); setCatalog(null); setDirty(false); }
    });
  };
  const update = <K extends keyof CertificateDraft,>(key: K, value: CertificateDraft[K]) => {
    setDraft((item) => item && { ...item, [key]: value });
    setDirty(true);
  };
  const choose = (id: string) => {
    update("studentId", Number(id));
    setCatalog(null);
    if (!id) return;
    void run(async (signal) => {
      const info = await api<Catalog>(signal, { studentId: id });
      if (!signal.aborted) {
        setCatalog(info);
        setDraft((item) => item && ({
          ...item, signatory: info.signatories.some((signatory) => signatory.key === item.signatory) ? item.signatory : "principal",
        }));
      }
    });
  };

  const changeStatus = (action: string, event?: FormEvent) => {
    event?.preventDefault();
    if (busy || !draft) return;
    if (action === "issue" && !window.confirm("Issue a numbered certificate and enable public verification?")) return;
    if (action === "reissue" && !window.confirm("Create a replacement draft for this revoked certificate?")) return;
    const messages: Record<string, string> = {
      save: "Draft saved.", verify: "Student and certificate details verified.", approve: "Certificate approved for signing.",
      issue: "Certificate issued.", reopen: "Draft reopened.", revoke: "Certificate revoked.", reissue: "Replacement draft created.",
    };
    void run(async (signal) => {
      const result = await api<CertificateRecord>(signal, undefined, { ...draft, action, id: record?.id, revision: record?.revision, reason });
      if (signal.aborted) return;
      await setRecordState(result, signal);
      await load(signal);
      if (!signal.aborted) { setNotice(messages[action]); focusWork(); }
    });
  };

  const output = (kind: "print" | "pdf") => {
    const area = printArea.current;
    if (!record || record.status !== "Issued" || !area) return;
    void run(async (signal) => {
      const latest = await api<CertificateRecord>(signal, { id: String(record.id) });
      if (signal.aborted) return;
      if (latest.status !== "Issued" || latest.revision !== record.revision) {
        await setRecordState(latest, signal);
        throw new Error("This certificate changed. Review the current status before printing.");
      }
      await Promise.all(Array.from(area.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
      if (signal.aborted || area !== printArea.current) return;
      if (kind === "print") window.print();
      else {
        await downloadMarksheets(area, latest.number + ".pdf", signal);
        if (!signal.aborted) setNotice("Certificate PDF downloaded.");
      }
    });
  };
  const copy = async () => {
    if (!currentShare) return;
    try { await navigator.clipboard.writeText(currentShare.url); setNotice("Verification link copied."); }
    catch { setError("Clipboard is unavailable. Use the verification link to copy its address."); }
  };
  const rows = directory?.records ?? [];
  const visible = rows.filter((row) => (!filter || row.status === filter) && (!type || row.type === type) &&
    [row.name, row.admission, row.number, row.campus].some((value) => value.toLowerCase().includes(search.trim().toLowerCase())));
  const metrics = [
    { label: "Drafts", count: rows.filter((row) => row.status === "Draft").length, icon: FileText },
    { label: "Awaiting approval or issue", count: rows.filter((row) => row.status === "Verified" || row.status === "Approved").length, icon: ClipboardCheck },
    { label: "Issued certificates", count: rows.filter((row) => row.status === "Issued").length, icon: Award },
    { label: "Revoked certificates", count: rows.filter((row) => row.status === "Revoked").length, icon: ShieldCheck },
  ];
  const selected = catalog?.student;
  const choices = selected && !students.some((student) => student.id === selected.id) ? [selected, ...students] : students;
  const signer = catalog?.signatories.find((signatory) => signatory.key === draft?.signatory);
  const previewData = record?.snapshot ?? (catalog && signer && draft ? {
    student: catalog.student, school: catalog.school, signatory: signer, leaving: draft.type === "Leaving" ? catalog.leaving : null,
  } : null);
  const replacement = Boolean(record?.replacesId);
  const state = record?.status ?? "Draft";

  return <section className={`${base.workspace} ${theme.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${theme.hero}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><Award size={17} /> Certification</p>
        <h1>Student Certificates</h1>
        <p>Prepare certificates from student records, confirm the details, and issue a numbered copy for signing and verification.</p>
        <div className={base.heroActions}>
          <button className={base.heroPrimary} type="button" disabled={busy || !directory} onClick={start}><Plus size={16} /> New certificate</button>
          <button className={`${base.secondary} ${theme.heroLink}`} type="button" disabled={busy} onClick={refresh}><RefreshCw size={15} className={busy ? base.spin : undefined} /> Refresh</button>
          <a href="#student-certificate-directory" className={`${base.secondary} ${theme.heroLink}`}>Certificate history <ArrowDown size={14} /></a>
        </div>
      </div>
      <div className={theme.art} aria-hidden="true"><div><FileText size={44} /></div><span><Award size={26} /></span></div>
    </header>
    {error && <p className={base.error} role="alert" ref={errorPanel} tabIndex={-1}>{error}</p>}
    {notice && <p className={base.notice} role="status">{notice}</p>}
    <div className={theme.metrics} aria-label="Student certificate totals">{metrics.map(({ label, count, icon: Icon }) =>
      <div key={label}><span><Icon size={17} aria-hidden="true" /></span><div><small>{label}</small><strong>{directory ? count : "—"}</strong></div></div>)}</div>
    <div className={styles.policy}><span className={base.icon}><ShieldCheck size={18} /></span><div>
      <b>Certificate and enrollment records</b><p>Leaving certificates use the completed Transfer / TC entry. Transfer / TC manages enrollment status.</p>
    </div></div>

    <section className={base.panel} id="student-certificate-directory" aria-labelledby="student-certificate-history-heading">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><Award size={18} /></span><div>
        <h2 id="student-certificate-history-heading">Certificate history</h2><p>Open a record to review its status, verification details and activity.</p>
      </div></div><span className={base.campus}>{campus || "All campuses"} · {visible.length} of {rows.length}</span></div>
      <div className={theme.filters}>
        <label className={base.search}><Search size={15} /><input type="search" aria-label="Search certificates" placeholder="Student, admission or certificate number" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <select aria-label="Filter certificate status" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="">All certificate statuses</option>{statuses.map((status) => <option key={status}>{status}</option>)}</select>
        <select aria-label="Filter certificate type" value={type} onChange={(event) => setType(event.target.value)}><option value="">All certificate types</option>{certificateTypes.map((item) => <option key={item}>{item}</option>)}</select>
      </div>
      {visible.length ? <ul className={theme.examList}>{visible.map((row) =>
        <li key={row.id}><button type="button" disabled={busy} aria-label={`Open certificate ${row.number || "draft " + row.id}`} aria-pressed={record?.id === row.id} onClick={() => open(row.id)}>
          <span><strong>{row.name || "Student record"}</strong><small>{[row.admission, row.campus].filter(Boolean).join(" · ")}</small></span>
          <span><strong>{row.type}</strong><small>{row.number || `Draft #${row.id}`} · {row.issueDate}</small></span>
          <span className={theme.rowBadges}><span className={base.badge} data-status={row.status === "Issued" ? "Published" : row.status}>{row.status}</span><ArrowRight size={14} /></span>
        </button></li>)}</ul> : <div className={base.empty}><p>{busy ? "Loading certificates…" : rows.length ? "No certificates match your filters." : directory ? "No student certificates have been saved in this campus." : "Refresh to load certificate history."}</p></div>}
    </section>

    {draft && <section className={base.panel} tabIndex={-1} ref={working} aria-labelledby="student-certificate-editor">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><BadgeCheck size={18} /></span><div>
        <h2 id="student-certificate-editor">{record?.number || (record ? `Certificate draft #${record.id}` : "Prepare a certificate")}</h2>
        <p>{record?.name || "Choose a student and review the certificate details."}</p>
      </div></div><span className={base.badge} data-status={state === "Issued" ? "Published" : state}>{dirty ? "Unsaved changes" : state}</span></div>

      {editing && <form onSubmit={(event) => changeStatus("save", event)}>
        <fieldset className={styles.fields} disabled={busy}>
          {!replacement && <label><span>Find a student</span><input type="search" placeholder="Student name or admission number" maxLength={160} value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} /></label>}
          <FieldSelect label="Student" value={draft.studentId || ""} disabled={replacement} change={choose}
            options={choices.map((person) => ({ value: person.id, text: `${person.name} (${person.admission})` }))} />
          <FieldSelect label="Certificate type" value={draft.type} disabled={replacement} change={(value) => update("type", value as CertificateDraft["type"])}
            options={certificateTypes.map((item) => ({ value: item, text: certificateTitles[item] }))} />
          <label><span>Issue date</span><input type="date" required value={draft.issueDate} onChange={(event) => update("issueDate", event.target.value)} /></label>
          <label><span>Purpose</span><input required maxLength={180} value={draft.purpose} onChange={(event) => update("purpose", event.target.value)} /></label>
          <FieldSelect label="Template" value={draft.template} change={(value) => update("template", value as CertificateDraft["template"])}
            options={certificateTemplates.map((item) => ({ value: item, text: item }))} />
          <FieldSelect label="Signatory" value={draft.signatory} change={(value) => update("signatory", value)}
            options={catalog?.signatories.map((person) => ({ value: person.key, text: [person.name, person.title].filter(Boolean).join(" · ") })) ?? []} />
          <label className={styles.remarks}><span>Certificate remarks</span><textarea maxLength={750} rows={3} value={draft.remarks} onChange={(event) => update("remarks", event.target.value)} /></label>
        </fieldset>
        {studentError && <p className={base.error} role="alert">{studentError}</p>}
        {!choices.length && !studentError && <p className={styles.note}>No students match this search in the selected campus.</p>}
        {draft.type === "Leaving" && catalog && <p className={theme.rule}>{catalog.leaving ? `Recorded ${catalog.leaving.type} · ${catalog.leaving.date}` : "A completed Transfer / TC entry is required to verify this certificate."}</p>}
        {(draft.type === "Character" || draft.type === "Achievement") && <p className={styles.note}>Provide the verified statement or achievement in certificate remarks.</p>}
        <div className={`${base.actions} ${styles.actions}`}>
          <button type="submit" disabled={busy || !catalog || !signer} className={theme.primary}><FileText size={15} /> Save draft</button>
          <button type="button" disabled={busy || !record || dirty} className={base.secondary} onClick={() => changeStatus("verify")}><BadgeCheck size={15} /> Verify details</button>
        </div>
      </form>}

      {!editing && record && <div className={`${base.actions} ${styles.actions}`}>
        {record.status === "Verified" && directory?.canIssue && <button className={theme.primary} type="button" disabled={busy} onClick={() => changeStatus("approve")}>Approve for signing</button>}
        {record.status === "Approved" && directory?.canIssue && <button className={theme.primary} type="button" disabled={busy} onClick={() => changeStatus("issue")}><Award size={15} /> Issue certificate</button>}
        {(record.status === "Verified" || (record.status === "Approved" && directory?.canIssue)) &&
          <button className={base.secondary} type="button" disabled={busy} onClick={() => changeStatus("reopen")}>Reopen draft</button>}
        {record.status === "Issued" && <>
          <button className={base.secondary} type="button" disabled={busy} onClick={() => output("print")}><Printer size={15} /> Print</button>
          <button className={base.secondary} type="button" disabled={busy} onClick={() => output("pdf")}><FileDown size={15} /> Download PDF</button>
          {directory?.canIssue && <button className={base.secondary} type="button" disabled={busy} onClick={() => setRevokeOpen(true)}>Revoke certificate</button>}
        </>}
        {currentShare && <><a className={base.secondary} href={currentShare.url} target="_blank" rel="noopener noreferrer">Open verification</a>
          <button className={base.secondary} type="button" onClick={() => void copy()}>Copy verification link</button></>}
        {record.status === "Revoked" && record.replacementId &&
          <button className={base.secondary} type="button" disabled={busy} onClick={() => open(record.replacementId!)}>Open replacement</button>}
        {record.status === "Revoked" && !record.replacementId && directory?.canIssue &&
          <button className={theme.primary} type="button" disabled={busy} onClick={() => changeStatus("reissue")}>Create replacement draft</button>}
      </div>}

      {revokeOpen && record?.status === "Issued" && <form className={styles.revoke} onSubmit={(event) => {
        event.preventDefault();
        if (window.confirm("Revoke this certificate and mark its verification code as revoked?")) changeStatus("revoke");
      }}>
        <label><span>Revocation reason</span><textarea required maxLength={320} value={reason} rows={2} onChange={(event) => setReason(event.target.value)} /></label>
        <div className={base.actions}><button className={theme.primary} type="submit" disabled={busy || !reason.trim()}>Confirm revocation</button>
          <button className={base.secondary} type="button" onClick={() => { setRevokeOpen(false); setReason(""); }}>Cancel</button></div>
      </form>}

      {previewData && <div className={state === "Issued" ? print.printArea : styles.preview} ref={printArea}>
        <CertificatePaper draft={draft} info={previewData} record={record} qr={currentShare?.qr || ""} />
      </div>}
      {record?.history.length ? <details className={styles.activity}>
        <summary>Certificate activity · {record.history.length}</summary>
        <ol>{record.history.map((item) => <li key={item.id}><strong>{item.event}</strong><small>{item.occurred} · {item.actor}</small>
          {item.note && <p>{item.note}</p>}</li>)}</ol>
      </details> : null}
    </section>}
  </section>;
}

function FieldSelect({ label, value, disabled, options, change }: {
  label: string; value: string | number; disabled?: boolean; options: { value: string | number; text: string }[]; change: (value: string) => void;
}) {
  return <label><span>{label}</span><select aria-label={label} value={value} disabled={disabled} required onChange={(event) => change(event.target.value)}>
    <option value="">Select {label.toLowerCase()}</option>
    {options.map((option) => <option key={option.value} value={option.value}>{option.text}</option>)}
  </select></label>;
}

function CertificatePaper({ draft, info, record, qr }: { draft: CertificateDraft; info: CertificateSnapshot; record: CertificateRecord | null; qr: string }) {
  const granted = record?.status === "Issued";
  const revoked = record?.status === "Revoked";
  const description = draft.type === "Leaving" && info.leaving ?
    `The school register records a ${info.leaving.type === "TC" ? "transfer certificate" : "transfer"} on ${info.leaving.date}.` :
    draft.type === "Leaving" ? "A completed Transfer / TC entry is needed to certify the departure." :
      "The student details below are recorded in the school register.";
  return <article className={`${print.sheet} ${styles.paper}`} data-style={draft.template}>
    <div className={styles.paperFrame}>
      <header className={styles.paperHead}>
        {info.school.logo && <Image src={info.school.logo} width={56} height={56} loading="eager" unoptimized alt="" />}
        <p>{info.school.name}</p>
        {info.student.campus && <small>{info.student.campus}</small>}
      </header>
      <p className={styles.seal} aria-hidden="true"><Award size={31} strokeWidth={1.5} /></p>
      <h3>{certificateTitles[draft.type]}</h3>
      <p className={styles.person}>{info.student.name}</p>
      <p className={styles.metadata}>{[`Admission ${info.student.admission}`, info.student.className, info.student.section && `Section ${info.student.section}`].filter(Boolean).join(" · ")}</p>
      <div className={styles.letter}><p>{description}</p>
        <p><strong>Purpose</strong> {draft.purpose || "—"}</p>
        {draft.remarks && <p className={styles.statement}>{draft.remarks}</p>}
      </div>
      <footer className={styles.paperFooter}>
        <div><strong>{info.signatory.name || info.signatory.title}</strong>{info.signatory.name && <small>{info.signatory.title}</small>}
          <small>Authorized signature · {draft.issueDate || "Issue date pending"}</small></div>
        {granted && <div className={styles.verification}>
          <div><strong>{record.number}</strong><small>Verification code</small><span>{record.code}</span></div>
          {qr && <Image src={qr} width={62} height={62} loading="eager" unoptimized alt="Scan to verify certificate" />}
        </div>}
      </footer>
      {!granted && <p className={styles.watermark}>{revoked ? "REVOKED CERTIFICATE" : "PREVIEW · AWAITING ISSUE"}</p>}
      {revoked && record.number && <p className={styles.metadata}>{record.number}</p>}
    </div>
  </article>;
}

