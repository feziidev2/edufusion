"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  ClipboardList,
  FileText,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Stamp,
  Tag,
  Users,
  Wallet,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { api } from "@/lib/fee-payments";

/**
 * Generate Custom Fee (PRD module 17, the one-time charge).
 *
 * "Fee head*, reason/description*, amount*, one-time service/reference*,
 *  students*, issue/due dates* enter > preview > approval if required >
 *  issue. Misal field trip ya replacement card. Existing monthly charge
 *  duplicate na kare; taxable/refundable behavior fee head se aaye."
 *
 * Three things this screen refuses to do:
 *
 *   - It will not raise a charge that the student already has for the
 *     same period. A custom fee is for something EXTRA, not for the
 *     second copy of a monthly bill.
 *   - It does not let you choose whether a head is taxable or refundable.
 *     That behaviour comes from the head, and the screen shows where it
 *     came from.
 *   - It does not issue a run that has not been approved when the amount
 *     is above the school's threshold.
 */

type Head = {
  name: string;
  description: string;
  refundable: boolean;
  taxable: boolean;
  taxName: string;
  taxRate: number;
};

type Student = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  rollNumber: string;
};

type PreviewRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  rollNumber: string;
  enrollmentId: number | null;
  amount: number;
  taxAmount: number;
  netAmount: number;
  refundable: boolean;
  taxable: boolean;
  duplicate: boolean;
  errors: string[];
  status: "Ready" | "Error";
};

type Preview = {
  rows: PreviewRow[];
  head: Head;
  summary: { students: number; ready: number; errors: number; net: number; tax: number };
};

type Job = {
  id: number;
  jobKind: string;
  reference: string;
  feeHead: string;
  status: string;
  totalRecords: number;
  successCount: number;
  errorCount: number;
  approvalRequired: number;
  notes: string;
  createdBy: string;
  createdAt: string;
  issuedAt: string;
  issuedBy: string;
};

type JobRecord = {
  id: number;
  admissionNo: string;
  studentName: string;
  status: string;
  invoiceId: number | null;
  invoiceNo: string;
  errorMessage: string;
  attempt: number;
};

const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const money = (value: number) => (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function GenerateCustomFeeView({ page }: { page: PageSpec }) {
  const [step, setStep] = useState(0);
  const [options, setOptions] = useState<{
    campuses: string[];
    sessions: string[];
    students: Student[];
    heads: Head[];
  } | null>(null);
  const [approvalThreshold, setApprovalThreshold] = useState(10000);
  const [form, setForm] = useState({
    campus: "",
    sessionName: "",
    feeHead: "",
    reason: "",
    amount: "",
    reference: "",
    serviceDate: todayIso(),
    issueDate: todayIso(),
    dueDate: "",
  });
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobRecords, setJobRecords] = useState<JobRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const payload = (await api(`/api/fee-billing?action=custom-options&campus=${encodeURIComponent(form.campus)}`)) as {
        options: { campuses: string[]; sessions: string[]; students: Student[]; heads: Head[] };
        approvalThreshold: number;
      };
      setOptions(payload.options);
      setApprovalThreshold(payload.approvalThreshold);
      setForm((current) => ({
        ...current,
        campus: current.campus || payload.options.campuses[0] || "",
        sessionName: current.sessionName || payload.options.sessions[0] || "",
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The options could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, [form.campus]);

  useEffect(() => {
    let active = true;
    api("/api/fee-billing?action=custom-options")
      .then((payload) => {
        if (!active) return;
        const result = payload as {
          options: { campuses: string[]; sessions: string[]; students: Student[]; heads: Head[] };
          approvalThreshold: number;
        };
        setOptions(result.options);
        setApprovalThreshold(result.approvalThreshold);
        setForm((current) => ({
          ...current,
          campus: current.campus || result.options.campuses[0] || "",
          sessionName: current.sessionName || result.options.sessions[0] || "",
        }));
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "The options could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  const head = useMemo(
    () => (options?.heads ?? []).find((row) => row.name === form.feeHead) ?? null,
    [options, form.feeHead],
  );

  const students = useMemo(() => {
    const list = options?.students ?? [];
    const term = search.trim().toLowerCase();
    return list
      .filter((student) => {
        if (form.campus && student.campus !== form.campus) return false;
        if (!term) return true;
        return `${student.studentName} ${student.admissionNo} ${student.className} ${student.sectionName}`.toLowerCase().includes(term);
      })
      .slice(0, 40);
  }, [options, form.campus, search]);

  const amount = Number(form.amount) || 0;
  const needsApproval = amount > approvalThreshold;

  const runPreview = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const params = new URLSearchParams({
        action: "custom-preview",
        campus: form.campus,
        sessionName: form.sessionName,
        feeHead: form.feeHead,
        amount: String(amount),
        reference: form.reference,
        serviceDate: form.serviceDate,
        issueDate: form.issueDate,
        dueDate: form.dueDate,
        admissionNos: selected.join(","),
      });
      const result = (await api(`/api/fee-billing?${params.toString()}`)) as { preview: Preview };
      setPreview(result.preview);
      setStep(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The preview could not be built.");
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({
          action: "generate-custom-draft",
          ...form,
          amount,
          admissionNos: selected,
        }),
      })) as { jobId: number; success: number; errors: number; approvalRequired: boolean; message: string };
      setMessage(result.message);
      await openJob(result.jobId);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The draft could not be generated.");
    } finally {
      setBusy(false);
    }
  };

  const openJob = async (jobId: number) => {
    setBusy(true);
    try {
      const result = (await api(`/api/fee-billing?action=job&jobId=${jobId}`)) as {
        job: Job;
        records: JobRecord[];
      };
      setJob(result.job);
      setJobRecords(result.records);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That run could not be opened.");
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!job) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({ action: "approve-job", jobId: job.id }),
      })) as { message: string };
      setMessage(result.message);
      await openJob(job.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The run could not be approved.");
    } finally {
      setBusy(false);
    }
  };

  const issue = async () => {
    if (!job) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({ action: "issue", jobId: job.id }),
      })) as { message: string };
      setMessage(result.message);
      await openJob(job.id);
      setStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invoices could not be issued.");
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setStep(0);
    setPreview(null);
    setJob(null);
    setJobRecords([]);
    setSelected([]);
    setForm((current) => ({ ...current, reason: "", amount: "", reference: "" }));
  };

  return (
    <div className="cf-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Generate Custom Fee</h1>
          <p>
            A one-time charge for something extra - a field trip, a replacement card, a lost item. The behaviour comes
            from the fee head, and a charge that already exists is never raised twice.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={() => load()} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
      </section>

      {error ? (
        <div className="notice ar-notice-error">
          <AlertTriangle size={16} />
          {error}
          <button className="ar-dismiss" onClick={() => setError("")} type="button">
            <X size={14} />
          </button>
        </div>
      ) : null}
      {message ? (
        <div className="notice success">
          <CheckCircle2 size={16} />
          {message}
        </div>
      ) : null}

      <ol className="fm-steps">
        {["Details", "Preview", "Draft & approval", "Issued"].map((label, index) => (
          <li className={`fm-step ${index < step ? "done" : index === step ? "on" : ""}`} key={label}>
            <span>{index < step ? <CheckCircle2 size={15} /> : index + 1}</span>
            <b>{label}</b>
          </li>
        ))}
      </ol>

      <div className="fm-layout">
        <div className="fm-main">
          {/* ---------------- 1. details ---------------- */}
          {step === 0 ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <Stamp size={18} />
                </span>
                <div>
                  <h2>What is being charged</h2>
                  <p>One fee head, one amount, one reference, for the students you pick.</p>
                </div>
              </header>

              <div className="fm-grid">
                <label>
                  Campus *
                  <select
                    value={form.campus}
                    onChange={(event) => {
                      setForm((current) => ({ ...current, campus: event.target.value }));
                      setSelected([]);
                    }}
                  >
                    {(options?.campuses ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Session *
                  <select value={form.sessionName} onChange={(event) => setForm((current) => ({ ...current, sessionName: event.target.value }))}>
                    {(options?.sessions ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Fee head *
                  <select value={form.feeHead} onChange={(event) => setForm((current) => ({ ...current, feeHead: event.target.value }))}>
                    <option value="">Select a fee head</option>
                    {(options?.heads ?? []).map((row) => (
                      <option key={row.name} value={row.name}>
                        {row.name}
                        {row.taxable ? ` (taxable ${row.taxRate}%)` : ""}
                        {row.refundable ? " (refundable)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Amount *
                  <input
                    type="number"
                    step="0.01"
                    value={form.amount}
                    onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value }))}
                    placeholder="0.00"
                  />
                </label>
                <label>
                  One-time service reference *
                  <input
                    value={form.reference}
                    onChange={(event) => setForm((current) => ({ ...current, reference: event.target.value }))}
                    placeholder="Field trip to Karachi - 2026-10"
                  />
                </label>
                <label>
                  Service date *
                  <input
                    type="date"
                    value={form.serviceDate}
                    onChange={(event) => setForm((current) => ({ ...current, serviceDate: event.target.value }))}
                  />
                </label>
                <label>
                  Issue date *
                  <input
                    type="date"
                    value={form.issueDate}
                    onChange={(event) => setForm((current) => ({ ...current, issueDate: event.target.value }))}
                  />
                </label>
                <label>
                  Due date *
                  <input
                    type="date"
                    value={form.dueDate}
                    onChange={(event) => setForm((current) => ({ ...current, dueDate: event.target.value }))}
                  />
                </label>
                <label className="cf-wide">
                  Reason / description *
                  <input
                    value={form.reason}
                    onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))}
                    placeholder="Replacement of the lost identity card"
                  />
                </label>
              </div>

              {head ? (
                <div className="cf-head-card">
                  <div className="cf-head-title">
                    <Tag size={15} />
                    <b>{head.name}</b>
                    {head.description ? <span>{head.description}</span> : null}
                  </div>
                  <div className="cf-head-traits">
                    <span className={head.taxable ? "on" : "off"}>
                      {head.taxable ? `Taxable - ${head.taxName} ${head.taxRate}%` : "Not taxable"}
                    </span>
                    <span className={head.refundable ? "on" : "off"}>
                      {head.refundable ? "Refundable" : "Not refundable"}
                    </span>
                    <em>Behaviour comes from the fee head, not from this form.</em>
                  </div>
                </div>
              ) : null}

              {needsApproval ? (
                <div className="cf-approval-note">
                  <ShieldCheck size={15} />
                  <span>
                    {money(amount)} is above the approval threshold of {money(approvalThreshold)}, so this run is sent for
                    approval before it can be issued.
                  </span>
                </div>
              ) : null}

              <div className="fm-students">
                <div className="fm-students-head">
                  <div>
                    <h3>
                      <Users size={15} /> Students *
                    </h3>
                    <p>{selected.length ? `${selected.length} student(s) chosen.` : "Pick the students this charge is for."}</p>
                  </div>
                  <label className="fm-search">
                    <Search size={15} />
                    <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search a student" />
                  </label>
                  <button className="btn secondary" onClick={() => setSelected([])} type="button">
                    Clear the selection
                  </button>
                </div>
                <div className="fm-student-list">
                  {students.map((student) => {
                    const on = selected.includes(student.admissionNo);
                    return (
                      <button
                        className={`fm-student ${on ? "on" : ""}`}
                        key={student.admissionNo}
                        onClick={() =>
                          setSelected((current) =>
                            current.includes(student.admissionNo)
                              ? current.filter((value) => value !== student.admissionNo)
                              : [...current, student.admissionNo],
                          )
                        }
                        type="button"
                      >
                        <b>{student.studentName}</b>
                        <small>
                          {student.className}
                          {student.sectionName ? ` - ${student.sectionName}` : ""} · {student.admissionNo}
                        </small>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="fm-actions">
                <button
                  className="btn primary"
                  disabled={busy || !form.feeHead || amount <= 0 || !form.reference || !form.reason || !selected.length}
                  onClick={runPreview}
                  type="button"
                >
                  {busy ? <Loader2 size={15} /> : <Sparkles size={15} />}Preview the charge
                </button>
              </div>
            </section>
          ) : null}

          {/* ---------------- 2. preview ---------------- */}
          {step === 1 && preview ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <ClipboardList size={18} />
                </span>
                <div>
                  <h2>Preview: {preview.head.name}</h2>
                  <p>
                    {form.reason} &middot; reference {form.reference}
                  </p>
                </div>
                <div className="fm-summary">
                  <span className="ok">{preview.summary.ready} ready</span>
                  <span className={preview.summary.errors ? "bad" : "ok"}>{preview.summary.errors} with errors</span>
                  <span>{money(preview.summary.net)} to bill</span>
                </div>
              </header>

              {preview.summary.errors ? (
                <div className="fm-errors">
                  <h3>
                    <CircleAlert size={15} /> These charges would duplicate an existing one
                  </h3>
                  {preview.rows
                    .filter((row) => row.status === "Error")
                    .map((row) => (
                      <div className="fm-error" key={row.admissionNo}>
                        <b>
                          {row.studentName} · {row.className} {row.sectionName}
                        </b>
                        <ul>
                          {row.errors.map((problem) => (
                            <li key={problem}>{problem}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                </div>
              ) : (
                <div className="fm-ok">
                  <CheckCircle2 size={15} /> No student in this list already has this fee head for this period.
                </div>
              )}

              <div className="fm-table-wrap">
                <table className="fm-table">
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Class</th>
                      <th>Amount</th>
                      <th>Tax</th>
                      <th>Total</th>
                      <th>Refundable</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => (
                      <tr className={row.status === "Error" ? "bad" : ""} key={row.admissionNo}>
                        <td>
                          <b>{row.studentName}</b>
                          <small>{row.admissionNo}</small>
                        </td>
                        <td>
                          {row.className} {row.sectionName}
                        </td>
                        <td className="fm-right">{money(row.amount)}</td>
                        <td className="fm-right">{row.taxAmount ? money(row.taxAmount) : "-"}</td>
                        <td className="fm-right">{money(row.netAmount)}</td>
                        <td>{row.refundable ? "Yes" : "No"}</td>
                        <td>
                          <span className={`ar-chip ar-${row.status === "Ready" ? "green" : "red"}`}>{row.status}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="fm-actions">
                <button className="btn secondary" onClick={() => setStep(0)} type="button">
                  <ArrowLeft size={15} />Back to the details
                </button>
                <button
                  className="btn primary"
                  disabled={busy || preview.summary.errors > 0 || preview.summary.ready === 0}
                  onClick={generate}
                  type="button"
                >
                  {busy ? <Loader2 size={15} /> : <Package size={15} />}Generate the draft
                </button>
              </div>
            </section>
          ) : null}

          {/* ---------------- 3. draft and approval ---------------- */}
          {step === 2 && job ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <Wallet size={18} />
                </span>
                <div>
                  <h2>
                    {job.feeHead || form.feeHead} &middot; {job.reference || form.reference}
                  </h2>
                  <p>
                    {job.totalRecords} record(s) &middot; {job.successCount} created &middot; {job.errorCount} with errors
                    &middot; {job.status}
                  </p>
                </div>
                <div className="fm-job-actions">
                  {job.status === "Pending Approval" ? (
                    <button className="btn primary" disabled={busy} onClick={approve} type="button">
                      <ShieldCheck size={14} />Approve this run
                    </button>
                  ) : null}
                  <button className="btn primary" disabled={busy || job.errorCount > 0 || job.status === "Pending Approval"} onClick={issue} type="button">
                    {busy ? <Loader2 size={15} /> : <Send size={15} />}Issue the invoices
                  </button>
                </div>
              </header>

              {job.status === "Pending Approval" ? (
                <div className="cf-approval-note">
                  <ShieldCheck size={15} />
                  <span>
                    This run is above the approval threshold, so it waits for an approval. It cannot be issued before that.
                  </span>
                </div>
              ) : null}

              <div className="fm-table-wrap">
                <table className="fm-table">
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Result</th>
                      <th>Invoice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jobRecords.map((record) => (
                      <tr className={record.status !== "Success" ? "bad" : ""} key={record.id}>
                        <td>
                          <b>{record.studentName}</b>
                          <small>{record.admissionNo}</small>
                        </td>
                        <td>
                          <span className={`ar-chip ar-${record.status === "Success" ? "green" : "red"}`}>{record.status}</span>
                          {record.errorMessage ? <small className="fm-err-msg">{record.errorMessage}</small> : null}
                        </td>
                        <td>{record.invoiceNo || "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="fm-actions">
                <button className="btn secondary" onClick={() => setStep(1)} type="button">
                  <ArrowLeft size={15} />Back to the preview
                </button>
              </div>
            </section>
          ) : null}

          {/* ---------------- 4. issued ---------------- */}
          {step === 3 && job ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <CheckCircle2 size={18} />
                </span>
                <div>
                  <h2>Issued</h2>
                  <p>
                    {job.successCount} invoice(s) issued for {job.feeHead || form.feeHead}. The notification was queued separately.
                  </p>
                </div>
              </header>
              <div className="fm-issued">
                {jobRecords.map((record) => (
                  <div key={record.id}>
                    <FileText size={15} />
                    <b>{record.invoiceNo}</b>
                    <span>{record.studentName}</span>
                    <em>Issued</em>
                  </div>
                ))}
              </div>
              <div className="fm-actions">
                <button className="btn secondary" onClick={reset} type="button">
                  <Plus size={15} />Raise another custom fee
                </button>
              </div>
            </section>
          ) : null}
        </div>

        <aside className="fm-rail">
          <div className="fm-rail-card">
            <h3>
              <Tag size={15} /> Fee heads
            </h3>
            <ul className="cf-heads">
              {(options?.heads ?? []).map((row) => (
                <li key={row.name} className={row.name === form.feeHead ? "on" : ""}>
                  <b>{row.name}</b>
                  <span>
                    {row.taxable ? `tax ${row.taxRate}%` : "no tax"} &middot; {row.refundable ? "refundable" : "not refundable"}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="fm-rail-card fm-rules">
            <h3>
              <ShieldCheck size={15} /> What this screen will not do
            </h3>
            <ul>
              <li>It will not raise a charge a student already has for the same period.</li>
              <li>It does not let you choose whether a head is taxable or refundable - that comes from the head.</li>
              <li>A run above the approval threshold waits for an approval before it is issued.</li>
              <li>A draft is not a bill. It becomes one only after it is issued.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
