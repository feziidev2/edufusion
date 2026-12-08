"use client";

import Image from "next/image";
import {
  Award, BadgeCheck, ClipboardCheck, Copy, FileDown, FileText, Printer, RefreshCw, Search,
  ShieldCheck, Stamp, UserRound,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import {
  money, salaryAuthorizedTypes, serviceTenure, staffCertificateTemplates, staffCertificateTitles,
  staffCertificateTypes, type StaffCertificateDirectory, type StaffCertificateDraft,
  type StaffCertificateRecord, type StaffCertificateSnapshot, type StaffMember, type StaffSignatory,
} from "@/lib/staff-certificates";
import { downloadMarksheets } from "./download-exam-marksheets";
import styles from "./staff-certificates-view.module.css";

type Catalog = {
  staff: StaffMember;
  school: { name: string; logo: string };
  signatories: StaffSignatory[];
  salaryAvailable: boolean;
  salary: { base: string; allowances: string; total: string; currency: string } | null;
  canQuoteSalary: boolean;
  authorizedTypes: string[];
};

const endpoint = "/api/certification/staff-certificates";
const statuses = ["Draft", "Verified", "Approved", "Issued", "Revoked"] as const;
const statusLabels: Record<string, string> = {
  Draft: "Draft", Verified: "HR verified", Approved: "Approved", Issued: "Issued", Revoked: "Revoked",
};
const defaultDraft = (today: string): StaffCertificateDraft => ({
  staffId: 0, type: "Employment", template: "Classic", issueDate: today, purpose: "", remarks: "",
  signatory: "principal", includeSalary: false,
});

async function api<T>(signal: AbortSignal, params?: Record<string, string>, body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(endpoint + (params ? "?" + new URLSearchParams(params) : ""), {
    cache: "no-store", signal,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || "The certificate request failed.");
  return result;
}

export default function StaffCertificatesView() {
  const campus = useCampusValue();
  return <Workspace key={campus} />;
}

function Workspace() {
  const [directory, setDirectory] = useState<StaffCertificateDirectory | null>(null);
  const [record, setRecord] = useState<StaffCertificateRecord | null>(null);
  const [draft, setDraft] = useState<StaffCertificateDraft | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [roster, setRoster] = useState<StaffMember[]>([]);
  const [staffSearch, setStaffSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [qrLink, setQrLink] = useState<{ code: string; url: string; qr: string } | null>(null);
  const current = useRef<AbortController | null>(null);
  const printArea = useRef<HTMLDivElement>(null);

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
      if (!signal.aborted) setError(err instanceof Error ? err.message : "The certificate action failed.");
    } finally { if (!signal.aborted) setBusy(false); }
  }, []);

  const load = useCallback(async (signal: AbortSignal) => {
    const data = await api<StaffCertificateDirectory>(signal);
    if (!signal.aborted) setDirectory(data);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void run(load);
    return () => current.current?.abort();
  }, [load, run]);

  const editing = Boolean(draft && (!record || record.status === "Draft"));

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      void api<{ staff: StaffMember[] }>(signal, { search: staffSearch }).then((result) => {
        if (!signal.aborted) setRoster(result.staff);
      }).catch(() => { if (!signal.aborted) setRoster([]); });
    }, 190);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [staffSearch]);

  const code = record?.code;
  useEffect(() => {
    if (!code) return;
    let active = true;
    const url = new URL("/certification/verify#" + code, window.location.origin).href;
    void import("qrcode").then((module) => module.toDataURL(url, { margin: 2, width: 150, color: { dark: "#21201c", light: "#FBF7EF" } }))
      .catch(() => "").then((qr) => { if (active) setQrLink({ code, url, qr }); });
    return () => { active = false; };
  }, [code]);
  const share = qrLink && qrLink.code === code ? qrLink : null;

  const leaveDraft = () => !dirty || window.confirm("Discard unsaved certificate changes?");
  const applyRecord = (result: StaffCertificateRecord) => {
    setRecord(result);
    setDraft(result.form);
    setDirty(false);
    setRevokeOpen(false);
    setReason("");
    setCatalog(null);
    if (result.status === "Draft") {
      void api<Catalog>(new AbortController().signal, { staffId: String(result.form.staffId) })
        .then((info) => setCatalog(info)).catch(() => undefined);
    }
  };
  const open = (id: number) => {
    if (record?.id === id) return;
    if (!leaveDraft()) return;
    void run(async (signal) => {
      const result = await api<StaffCertificateRecord>(signal, { id: String(id) });
      if (signal.aborted) return;
      applyRecord(result);
    });
  };
  const start = () => {
    if (!directory || !leaveDraft()) return;
    setRecord(null);
    setDraft(defaultDraft(directory.today));
    setCatalog(null);
    setDirty(false);
    setRevokeOpen(false);
    setNotice("");
    setError("");
  };
  const refresh = () => {
    if (!leaveDraft()) return;
    void run(async (signal) => {
      await load(signal);
      if (record) {
        const latest = await api<StaffCertificateRecord>(signal, { id: String(record.id) });
        if (!signal.aborted) applyRecord(latest);
      }
    });
  };
  const update = <K extends keyof StaffCertificateDraft,>(key: K, value: StaffCertificateDraft[K]) => {
    setDraft((item) => item && { ...item, [key]: value });
    setDirty(true);
  };
  const choose = (id: string) => {
    if (!id) { update("staffId", 0); setCatalog(null); return; }
    if (record && record.status !== "Draft") { setError("Reopen a draft or start a new certificate before changing the staff member."); return; }
    // Picking a person also opens a draft, so the desk never sits empty.
    setDraft((item) => item
      ? { ...item, staffId: Number(id) }
      : { ...defaultDraft(directory?.today || new Date().toISOString().slice(0, 10)), staffId: Number(id) });
    setDirty(true);
    setCatalog(null);
    void run(async (signal) => {
      const info = await api<Catalog>(signal, { staffId: id });
      if (signal.aborted) return;
      setCatalog(info);
      setDraft((item) => item && ({
        ...item,
        includeSalary: item.includeSalary && info.authorizedTypes.includes(item.type),
        signatory: info.signatories.some((person) => person.key === item.signatory) ? item.signatory : "principal",
      }));
    });
  };

  const changeStatus = (action: string) => {
    if (busy || !draft) return;
    if (action === "issue" && !window.confirm("Issue this numbered certificate and enable public verification?")) return;
    if (action === "reissue" && !window.confirm("Create a replacement draft for this revoked certificate?")) return;
    if (action === "revoke" && !window.confirm("Revoke this certificate and mark its verification code as revoked?")) return;
    const messages: Record<string, string> = {
      save: "Draft saved.", verify: "HR verified the service history, designation and signatory.",
      approve: "Certificate approved for signing.", issue: "Certificate issued with a verification code.",
      reopen: "Draft reopened for editing.", revoke: "Certificate revoked.", reissue: "Replacement draft created.",
    };
    void run(async (signal) => {
      const result = await api<StaffCertificateRecord>(signal, undefined, { ...draft, action, id: record?.id, revision: record?.revision, reason });
      if (signal.aborted) return;
      applyRecord(result);
      await load(signal);
      if (!signal.aborted) setNotice(messages[action]);
    });
  };

  const output = async (kind: "print" | "pdf") => {
    const area = printArea.current;
    if (!record || record.status !== "Issued" || !area) return;
    void run(async (signal) => {
      const latest = await api<StaffCertificateRecord>(signal, { id: String(record.id) });
      if (signal.aborted) return;
      if (latest.status !== "Issued" || latest.revision !== record.revision) {
        applyRecord(latest);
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
    if (!share) return;
    try { await navigator.clipboard.writeText(share.url); setNotice("Verification link copied."); }
    catch { setError("Clipboard is unavailable. Copy the verification link manually."); }
  };

  const rows = useMemo(() => directory?.records ?? [], [directory]);
  const visible = rows.filter((row) => (!filter || row.status === filter) && (!typeFilter || row.type === typeFilter) &&
    [row.name, row.employeeId, row.number, row.campus].some((value) => value.toLowerCase().includes(search.trim().toLowerCase())));
  const metrics = useMemo(() => ([
    { label: "In draft", count: rows.filter((row) => row.status === "Draft").length, icon: FileText },
    { label: "Awaiting signatory", count: rows.filter((row) => row.status === "Verified" || row.status === "Approved").length, icon: ClipboardCheck },
    { label: "Issued", count: rows.filter((row) => row.status === "Issued").length, icon: Award },
    { label: "Revoked", count: rows.filter((row) => row.status === "Revoked").length, icon: ShieldCheck },
  ]), [rows]);

  const signatures = catalog?.signatories ?? [];
  const signer = signatures.find((person) => person.key === draft?.signatory);
  const preview = record?.snapshot ?? (catalog && signer && draft ? {
    staff: catalog.staff, school: catalog.school, signatory: signer,
    salary: draft.includeSalary && catalog.salary ? catalog.salary : null,
  } : null);
  const state = record?.status ?? "Draft";
  const salaryAllowed = Boolean(draft && catalog?.authorizedTypes.includes(draft.type) && catalog.canQuoteSalary && catalog.salaryAvailable);
  const tenure = catalog && draft?.issueDate ? serviceTenure(catalog.staff.joiningDate, draft.issueDate) : "—";

  return <section className={styles.workspace}>
    <header className={styles.hero}>
      <div className={styles.heroCopy}>
        <p className={styles.eyebrow}><Stamp size={16} /> Certification · HR desk</p>
        <h1>Staff Certificates</h1>
        <p className={styles.lede}>Every employment, experience and service letter is drafted from the staff register, verified against
          service history, signed by an authorised signatory and issued with a verifiable number.</p>
        <div className={styles.heroActions}>
          <button className={styles.btnPrimary ? styles.btn : ""} type="button" disabled={busy || !directory} onClick={start}><FileText size={15} /> New certificate</button>
          <button className={styles.btnGhost ? styles.btn : ""} type="button" disabled={busy} onClick={refresh}>
            <RefreshCw size={15} className={busy ? styles.spin : undefined} /> Refresh</button>
        </div>
      </div>
      <div className={styles.emblem} aria-hidden="true">
        <div className={styles.emblemRing}><Award size={34} strokeWidth={1.4} /></div>
        <div className={styles.emblemSheet}><i /><i /><i /></div>
      </div>
    </header>

    {error && <p className={styles.alert} role="alert">{error}</p>}
    {notice && <p className={styles.alert} data-tone="ok" role="status">{notice}</p>}

    <div className={styles.metrics} aria-label="Staff certificate totals">
      {metrics.map(({ label, count, icon: Icon }) =>
        <div className={styles.metric} key={label}><span className={styles.metricIcon}><Icon size={17} /></span>
          <div><small>{label}</small><strong>{directory ? count : "—"}</strong></div></div>)}
    </div>

    <div className={styles.rail} aria-label="Certification pipeline">
      {(["Draft", "Verified", "Approved", "Issued"] as const).map((step, index) => {
        const count = rows.filter((row) => row.status === step).length;
        const tone = count ? (step === "Issued" ? "done" : "wait") : "idle";
        return <div className={styles.railStep} data-tone={tone} key={step}>
          <span>0{index + 1} · {statusLabels[step]}</span>
          <strong>{directory ? `${count} certificate${count === 1 ? "" : "s"}` : "—"}</strong>
        </div>;
      })}
    </div>

    <div className={styles.grid}>
      <section className={styles.panel} aria-labelledby="staff-roster-heading">
        <div className={styles.panelHead}>
          <div className={styles.heading}><span className={styles.headingIcon}><UserRound size={17} /></span>
            <div><h2 id="staff-roster-heading">Staff register</h2>
              <p>Pick the person the certificate belongs to. Only that person’s record is printed on it.</p></div></div>
        </div>
        <div className={styles.searchRow}>
          <label className={styles.search}><Search size={15} /><input type="search" aria-label="Search staff" placeholder="Name, employee ID or designation"
            value={staffSearch} onChange={(event) => setStaffSearch(event.target.value)} /></label>
        </div>
        {roster.length ? <ul className={styles.roster}>
          {roster.map((person) => <li key={person.id}>
            <button className={styles.rosterItem} type="button" disabled={busy} aria-pressed={draft?.staffId === person.id}
              onClick={() => choose(String(person.id))}>
              <span className={styles.avatar}>{person.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")}</span>
              <span><strong>{person.name}</strong><small>{person.employeeId} · {person.designation}{person.department ? ` · ${person.department}` : ""}</small></span>
              <span className={styles.tag} data-status={person.status}>{person.status}</span>
            </button></li>)}
        </ul> : <div className={styles.empty}><p>{staffSearch ? "No staff member matches this search." : "No staff member is available in the selected campus."}</p></div>}
      </section>

      <section className={styles.panel} aria-labelledby="staff-certificate-composer">
        <div className={styles.panelHead}>
          <div className={styles.heading}><span className={styles.headingIcon}><BadgeCheck size={17} /></span>
            <div><h2 id="staff-certificate-composer">{record?.number || (record ? `Draft #${record.id}` : "Prepare a certificate")}</h2>
              <p>{record?.name || "Choose a staff member, then complete the certificate details."}</p></div></div>
          <span className={styles.status} data-state={state}>{state === "Issued" ? "Issued" : statusLabels[state]}</span>
        </div>

        {catalog && <div className={styles.facts}>
          <div><small>Employee ID</small><strong>{catalog.staff.employeeId}</strong><em>{catalog.staff.employmentType}</em></div>
          <div><small>Joined</small><strong>{catalog.staff.joiningDate}</strong><em>Service {tenure}</em></div>
          <div><small>Current record</small><strong>{catalog.staff.status}</strong><em>{catalog.staff.campus}</em></div>
        </div>}

        {editing && draft && <div className={styles.fields}>
          <label><span>Certificate type</span><select aria-label="Certificate type" value={draft.type}
            onChange={(event) => { update("type", event.target.value as StaffCertificateDraft["type"]); update("includeSalary", false); }}>
            {staffCertificateTypes.map((item) => <option key={item} value={item}>{staffCertificateTitles[item]}</option>)}
          </select></label>
          <label><span>Template</span><select aria-label="Template" value={draft.template}
            onChange={(event) => update("template", event.target.value as StaffCertificateDraft["template"])}>
            {staffCertificateTemplates.map((item) => <option key={item} value={item}>{item}</option>)}
          </select></label>
          <label><span>Issue date</span><input type="date" required aria-label="Issue date" value={draft.issueDate}
            onChange={(event) => update("issueDate", event.target.value)} /></label>
          <label><span>Signatory</span><select aria-label="Signatory" value={draft.signatory}
            onChange={(event) => update("signatory", event.target.value)}>
            {signatures.map((person) => <option key={person.key} value={person.key}>{[person.name, person.title].filter(Boolean).join(" · ")}</option>)}
          </select></label>
          <label className={styles.full}><span>Purpose</span><input required maxLength={180} aria-label="Purpose" placeholder="Bank loan, visa, official record…" value={draft.purpose}
            onChange={(event) => update("purpose", event.target.value)} /></label>
          <label className={styles.full}><span>Certificate remarks</span><textarea rows={3} maxLength={750} aria-label="Certificate remarks"
            placeholder={draft.type === "Experience" ? "Verified experience and responsibilities…" : "Verified service statement…"} value={draft.remarks}
            onChange={(event) => update("remarks", event.target.value)} /></label>
          <label className={`${styles.checkField} ${styles.full}`}>
            <input type="checkbox" checked={draft.includeSalary} disabled={!salaryAllowed}
              onChange={(event) => update("includeSalary", event.target.checked)} />
            <span>Include salary details<small>
              {salaryAllowed ? "The active salary structure will be frozen into the signed snapshot."
                : !catalog?.canQuoteSalary ? "Salary figures are restricted to administrators."
                  : !catalog?.salaryAvailable ? "No active salary structure is recorded for this staff member."
                    : `Only ${salaryAuthorizedTypes.join(", ")} certificates may quote salary figures.`}
            </small></span>
          </label>
        </div>}

        {draft && <div className={styles.actions}>
          <button className={`${styles.btn} ${styles.btnInk}`} type="button" disabled={busy || !draft.staffId || !dirty && Boolean(record)}
            onClick={() => changeStatus("save")}><FileText size={15} /> Save draft</button>
          {record?.status === "Draft" && <button className={`${styles.btn} ${styles.btnFlat}`} type="button" disabled={busy || dirty} onClick={() => changeStatus("verify")}>
            <BadgeCheck size={15} /> HR verify</button>}
          {record?.status === "Verified" && directory?.canIssue && <button className={`${styles.btn} ${styles.btnPrimary}`} type="button" disabled={busy} onClick={() => changeStatus("approve")}>
            <Stamp size={15} /> Approve for signing</button>}
          {record?.status === "Approved" && directory?.canIssue && <button className={`${styles.btn} ${styles.btnPrimary}`} type="button" disabled={busy} onClick={() => changeStatus("issue")}>
            <Award size={15} /> Issue certificate</button>}
          {(record?.status === "Verified" || (record?.status === "Approved" && directory?.canIssue)) &&
            <button className={`${styles.btn} ${styles.btnFlat}`} type="button" disabled={busy} onClick={() => changeStatus("reopen")}>Reopen draft</button>}
          {record?.status === "Issued" && <>
            <button className={`${styles.btn} ${styles.btnFlat}`} type="button" disabled={busy} onClick={() => void output("print")}><Printer size={15} /> Print</button>
            <button className={`${styles.btn} ${styles.btnFlat}`} type="button" disabled={busy} onClick={() => void output("pdf")}><FileDown size={15} /> Download PDF</button>
            {directory?.canIssue && <button className={`${styles.btn} ${styles.btnFlat}`} type="button" disabled={busy} onClick={() => setRevokeOpen(true)}>Revoke</button>}
          </>}
          {record?.status === "Revoked" && record.replacementId &&
            <button className={`${styles.btn} ${styles.btnFlat}`} type="button" disabled={busy} onClick={() => open(record.replacementId!)}>Open replacement</button>}
          {record?.status === "Revoked" && !record.replacementId && directory?.canIssue &&
            <button className={`${styles.btn} ${styles.btnPrimary}`} type="button" disabled={busy} onClick={() => changeStatus("reissue")}>Create replacement</button>}
        </div>}

        {revokeOpen && record?.status === "Issued" && <form className={styles.revoke} onSubmit={(event) => { event.preventDefault(); changeStatus("revoke"); }}>
          <label><span>Revocation reason</span><textarea required maxLength={320} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
          <div className={styles.actions}>
            <button className={`${styles.btn} ${styles.btnFlat}`} type="submit" disabled={busy || !reason.trim()}>Confirm revocation</button>
            <button className={`${styles.btn} ${styles.btnFlat}`} type="button" onClick={() => { setRevokeOpen(false); setReason(""); }}>Cancel</button>
          </div>
        </form>}

        {draft?.staffId && !draft.purpose && <p className={styles.rule}>A purpose is required before the certificate can be verified and signed.</p>}
        {draft?.type === "Experience" && !draft.remarks && <p className={styles.rule} data-tone="bad">Experience certificates need the verified experience in the remarks.</p>}
        {catalog?.staff.status === "Resigned" && !draft?.remarks && <p className={styles.rule} data-tone="bad">This staff member has left the school — record the confirmed service statement in the remarks.</p>}

        {preview && draft && <div className={`${styles.paperStage} ${styles.printArea}`} ref={printArea}>
          <CertificatePaper draft={draft} info={preview} record={record} qr={share?.qr || ""} />
        </div>}

        {record?.code && share && <div className={styles.share}>
          <span>Verification</span><code>{share.url}</code>
          <button className={`${styles.btn} ${styles.btnFlat}`} type="button" onClick={() => void copy()}><Copy size={14} /> Copy link</button>
          <a className={`${styles.btn} ${styles.btnFlat}`} href={share.url} target="_blank" rel="noopener noreferrer">Open verification</a>
        </div>}

        {record?.history.length ? <ol className={styles.timeline}>
          {record.history.map((item) => <li key={item.id}><strong>{item.event}</strong><small>{item.occurred} · {item.actor}</small>
            {item.note && <p>{item.note}</p>}</li>)}
        </ol> : null}
      </section>
    </div>

    <section className={styles.panel} aria-labelledby="staff-certificate-ledger">
      <div className={styles.panelHead}>
        <div className={styles.heading}><span className={styles.headingIcon}><ClipboardCheck size={17} /></span>
          <div><h2 id="staff-certificate-ledger">Certificate ledger</h2>
            <p>Every draft, issued, revoked and replaced certificate in this scope.</p></div></div>
        <span className={styles.countNote}>{visible.length} of {rows.length}</span>
      </div>
      <div className={styles.searchRow}>
        <label className={styles.search}><Search size={15} /><input type="search" aria-label="Search certificates" placeholder="Name, employee ID or certificate number"
          value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <select aria-label="Filter status" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="">All statuses</option>{statuses.map((item) => <option key={item} value={item}>{statusLabels[item]}</option>)}
        </select>
        <select aria-label="Filter type" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
          <option value="">All types</option>{staffCertificateTypes.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </div>
      {visible.length ? <table className={styles.ledger}>
        <thead><tr><th>Staff member</th><th>Type</th><th>Issue date</th><th>Number</th><th>Status</th></tr></thead>
        <tbody>{visible.map((row) => <tr key={row.id} aria-selected={record?.id === row.id} onClick={() => open(row.id)}>
          <td><strong>{row.name || "Staff record"}</strong><small>{row.employeeId} · {row.campus}</small></td>
          <td>{row.type}</td><td>{row.issueDate}</td>
          <td>{row.number || `Draft #${row.id}`}</td>
          <td><span className={styles.status} data-state={row.status}>{statusLabels[row.status]}</span></td>
        </tr>)}</tbody>
      </table> : <div className={styles.empty}><p>{busy ? "Loading certificates…" : rows.length ? "No certificate matches these filters." : "No staff certificate has been issued in this campus yet."}</p></div>}
    </section>
  </section>;
}

function CertificatePaper({ draft, info, record, qr }: {
  draft: StaffCertificateDraft; info: StaffCertificateSnapshot; record: StaffCertificateRecord | null; qr: string;
}) {
  const granted = record?.status === "Issued";
  const revoked = record?.status === "Revoked";
  const tenure = serviceTenure(info.staff.joiningDate, draft.issueDate);
  const opening = draft.type === "Employment"
    ? `This is to certify that ${info.staff.name} is employed by ${info.school.name} as ${info.staff.designation} on a ${info.staff.employmentType} basis.`
    : draft.type === "Experience"
      ? `This is to certify that ${info.staff.name} holds the experience recorded in the remarks below, gained as ${info.staff.designation}.`
      : `This is to certify that ${info.staff.name} has served this institution as ${info.staff.designation} and remains ${info.staff.status.toLowerCase()} in the school register.`;
  return <article className={styles.paper} data-style={draft.template} data-state={record?.status ?? "Draft"}>
    <div className={styles.paperFrame}>
      <header className={styles.paperHead}>
        {info.school.logo && <Image src={info.school.logo} width={46} height={46} loading="eager" unoptimized alt="" />}
        <strong>{info.school.name}</strong>
        <small>{info.staff.campus}</small>
      </header>
      <p className={styles.seal} aria-hidden="true"><Award size={22} strokeWidth={1.4} /></p>
      <h3>{staffCertificateTitles[draft.type]}</h3>
      <p className={styles.person}>{info.staff.name}</p>
      <p className={styles.meta}>Employee {info.staff.employeeId} · {info.staff.designation}{info.staff.department ? ` · ${info.staff.department}` : ""}</p>
      <div className={styles.letter}>
        <p>{opening}</p>
        <p><b>Service</b> {info.staff.joiningDate} to {draft.issueDate || "—"} · {tenure}</p>
        <p><b>Purpose</b> {draft.purpose || "—"}</p>
        {draft.remarks && <p>{draft.remarks}</p>}
        {info.salary && <div className={styles.salary}>
          <div><small>Base</small><strong>{info.salary.currency} {money(info.salary.base)}</strong></div>
          <div><small>Allowances</small><strong>{info.salary.currency} {money(info.salary.allowances)}</strong></div>
          <div><small>Gross</small><strong>{info.salary.currency} {money(info.salary.total)}</strong></div>
        </div>}
      </div>
      <footer className={styles.paperFooter}>
        <div className={styles.signLine}>
          <strong>{info.signatory.name || info.signatory.title}</strong>
          {info.signatory.name && <small>{info.signatory.title}</small>}
          <small>Authorised signature · {draft.issueDate || "Issue date pending"}</small>
        </div>
        {granted && <div className={styles.verifyBlock}>
          <div><small>Certificate number</small><strong>{record?.number}</strong><small>Verification code</small><code>{record?.code}</code></div>
          {qr && <Image src={qr} width={58} height={58} loading="eager" unoptimized alt="Scan to verify this certificate" />}
        </div>}
      </footer>
      {!granted && <p className={styles.watermark}>{revoked ? "REVOKED CERTIFICATE" : "PREVIEW · NOT YET ISSUED"}</p>}
    </div>
  </article>;
}
