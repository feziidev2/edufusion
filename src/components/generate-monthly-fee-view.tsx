"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  CircleAlert,
  ClipboardList,
  Coins,
  FileText,
  Layers,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { monthRange } from "@/lib/fee-rules";
import { api } from "@/lib/fee-payments";

/**
 * Generate Monthly Fee (PRD module 17, the billing half).
 *
 * The PRD gives the job in one line:
 *
 *   "Campus/session, billing month*, class/section ya selected students*,
 *    issue/due dates* choose. Active fee plan, effective-date discount,
 *    transport inclusion policy aur already generated charges load > per
 *    student preview; transferred/left students ka billing cutoff apply.
 *    Missing fee plan/duplicates errors fix > Generate Draft > accountant
 *    review > Issue. Bulk job success/error counts de; retry failed records
 *    only. Issued invoices portal aur voucher list mein aayein; notification
 *    separately queue ho."
 *
 * The screen is those four steps, and the wording on it is the wording of
 * the rules:
 *
 *   - a student with no fee plan is an ERROR, and the job cannot be issued
 *     while an error is standing;
 *   - a charge that already exists for the month is an ERROR, because the
 *     same charge cannot be generated twice;
 *   - a student who has left is billed up to the day they left, and the
 *     preview says so on their line;
 *   - the retry touches the failed records only, and the counts are shown
 *     before and after.
 */

type Plan = {
  id: number;
  campus: string;
  sessionName: string;
  className: string;
  sectionName: string;
  feeHead: string;
  chargeType: string;
  amount: number;
  frequency: string;
  effectiveFrom: string;
  effectiveTo: string;
  includeTransport: number;
  taxName: string;
  taxRate: number;
  isActive: number;
};

type Student = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  rollNumber: string;
};

type TransportRoute = { id: number; campus: string; name: string; code: string; monthlyFee: number };

type PreviewLine = {
  feeHead: string;
  chargeType: string;
  amount: number;
  discountAmount: number;
  taxName: string;
  taxRate: number;
  taxAmount: number;
  netAmount: number;
  dueDate: string;
  duplicate: boolean;
};

type PreviewRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  rollNumber: string;
  enrollmentId: number | null;
  cutoffNote: string;
  lines: PreviewLine[];
  net: number;
  errors: string[];
  warnings: string[];
  status: "Ready" | "Error";
};

type Preview = {
  rows: PreviewRow[];
  plans: {
    id: number;
    className: string;
    sectionName: string;
    feeHead: string;
    chargeType: string;
    amount: number;
    frequency: string;
    effectiveFrom: string;
    effectiveTo: string;
    taxName: string;
    taxRate: number;
  }[];
  feeHeads: string[];
  summary: { students: number; ready: number; errors: number; net: number; existingCharges: number };
};

type Job = {
  id: number;
  campus: string;
  sessionName: string;
  billingMonth: string;
  issueDate: string;
  dueDate: string;
  className: string;
  sectionName: string;
  status: string;
  totalRecords: number;
  successCount: number;
  errorCount: number;
  retryCount: number;
  createdBy: string;
  createdAt: string;
  issuedAt: string;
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
  isRetry: number;
};

const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const monthLabel = (value: string) => {
  if (!value) return "";
  const [year, month] = value.split("-").map(Number);
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[month - 1] || value} ${year}`;
};

const money = (value: number) => (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function GenerateMonthlyFeeView({ page, reviewJobId }: { page: PageSpec; reviewJobId?: number }) {
  const [step, setStep] = useState(0);
  const [options, setOptions] = useState<{
    campuses: string[];
    sessions: string[];
    classes: string[];
    sections: { className: string; sectionName: string }[];
    plans: Plan[];
    heads: string[];
    routes: TransportRoute[];
  } | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [scope, setScope] = useState({
    campus: "",
    sessionName: "",
    billingMonth: todayIso().slice(0, 7),
    className: "",
    sectionName: "",
    issueDate: todayIso(),
    dueDate: "",
    transportRouteId: "",
  });
  const [selectedStudents, setSelectedStudents] = useState<Student[]>([]);
  const [studentLookup, setStudentLookup] = useState<{
    key: string;
    students: Student[];
    otherSessions?: { sessionName: string; studentCount: number; configured: number }[];
    error?: string;
  } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobRecords, setJobRecords] = useState<JobRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const loadOptions = useCallback(async () => {
    setBusy(true);
    try {
      const payload = (await api("/api/fee-billing?action=options")) as {
        options: {
          campuses: string[];
          sessions: string[];
          classes: string[];
          sections: { className: string; sectionName: string }[];
          plans: Plan[];
          heads: string[];
          routes: TransportRoute[];
        };
        jobs: Job[];
      };
      setOptions(payload.options);
      setJobs(payload.jobs);
      setScope((current) => ({
        ...current,
        campus: current.campus || payload.options.campuses[0] || "",
        sessionName: current.sessionName || payload.options.sessions[0] || "",
        className: current.className || payload.options.classes[0] || "",
        dueDate: current.dueDate || monthRange(current.billingMonth).end,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The billing options could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api("/api/fee-billing?action=options")
      .then((payload) => {
        if (!active) return;
        const result = payload as {
          options: {
            campuses: string[];
            sessions: string[];
            classes: string[];
            sections: { className: string; sectionName: string }[];
            plans: Plan[];
            heads: string[];
            routes: TransportRoute[];
          };
          jobs: Job[];
        };
        setOptions(result.options);
        setJobs(result.jobs);
        setScope((current) => ({
          ...current,
          campus: current.campus || result.options.campuses[0] || "",
          sessionName: current.sessionName || result.options.sessions[0] || "",
          className: current.className || result.options.classes[0] || "",
          dueDate: current.dueDate || monthRange(current.billingMonth).end,
        }));
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "The billing options could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  const sections = useMemo(
    () => (options?.sections ?? []).filter((entry) => entry.className === scope.className),
    [options, scope.className],
  );

  const lookupKey = scope.campus && scope.sessionName ? new URLSearchParams({
    action: "monthly-students",
    campus: scope.campus,
    sessionName: scope.sessionName,
    className: scope.className,
    sectionName: scope.sectionName,
  }).toString() : "";
  useEffect(() => {
    if (!lookupKey || step !== 0) return;
    const controller = new AbortController();
    async function loadStudents() {
      try {
        const result = await api(`/api/fee-billing?${lookupKey}`, {
          cache: "no-store",
          signal: controller.signal,
        }) as { students: Student[]; otherSessions: { sessionName: string; studentCount: number; configured: number }[] };
        if (!controller.signal.aborted) setStudentLookup({ key: lookupKey, ...result });
      } catch (err) {
        if (!controller.signal.aborted) {
          setStudentLookup({ key: lookupKey, students: [],
            error: err instanceof Error ? err.message : "Students could not be loaded." });
        }
      }
    }
    void loadStudents();
    return () => controller.abort();
  }, [lookupKey, step]);
  const lookup = studentLookup?.key === lookupKey ? studentLookup : null;
  const admissionNos = selectedStudents.map((student) => student.admissionNo);
  const availableStudents = lookup?.students.filter((student) => !admissionNos.includes(student.admissionNo)) ?? [];
  const canPreview = !!lookup?.students.length;

  const plansForScope = useMemo(
    () =>
      (options?.plans ?? []).filter(
        (plan) =>
          plan.isActive === 1 &&
          (!plan.className || plan.className === scope.className) &&
          plan.sessionName === scope.sessionName,
      ),
    [options, scope],
  );

  const runPreview = async () => {
    if (!canPreview) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const params = new URLSearchParams({
        action: "preview",
        campus: scope.campus,
        sessionName: scope.sessionName,
        billingMonth: scope.billingMonth,
        className: scope.className,
        sectionName: scope.sectionName,
        issueDate: scope.issueDate,
        dueDate: scope.dueDate,
        transportRouteId: scope.transportRouteId,
        admissionNos: admissionNos.join(","),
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

  const generateDraft = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({
          action: "generate-draft",
          ...scope,
          admissionNos,
        }),
      })) as { jobId: number; success: number; errors: number; message: string };
      setMessage(result.message);
      await openJob(result.jobId);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The draft could not be generated.");
    } finally {
      setBusy(false);
    }
  };

  const openJob = useCallback(async (jobId: number) => {
    setBusy(true);
    try {
      const result = (await api(`/api/fee-billing?action=job&jobId=${jobId}`)) as {
        job: Job;
        records: JobRecord[];
      };
      setJob(result.job);
      setJobRecords(result.records);
      setStep(result.job.status === "Issued" ? 3 : 2);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That job could not be opened.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!reviewJobId || !Number.isSafeInteger(reviewJobId) || reviewJobId < 1) return;
    const start = window.setTimeout(() => void openJob(reviewJobId), 0);
    return () => window.clearTimeout(start);
  }, [openJob, reviewJobId]);

  const retryFailed = async () => {
    if (!job) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({ action: "retry-failed", jobId: job.id }),
      })) as { message: string };
      setMessage(result.message);
      await openJob(job.id);
      await loadOptions();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The failed records could not be retried.");
    } finally {
      setBusy(false);
    }
  };

  const issueJob = async () => {
    if (!job) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({ action: "issue", jobId: job.id }),
      })) as { message: string; issued: number };
      setMessage(result.message);
      await openJob(job.id);
      await loadOptions();
      setStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invoices could not be issued.");
    } finally {
      setBusy(false);
    }
  };

  const failedRecords = jobRecords.filter((record) => record.status !== "Success");
  const readyRows = preview?.rows.filter((row) => row.status === "Ready") ?? [];
  const errorRows = preview?.rows.filter((row) => row.status === "Error") ?? [];

  return (
    <div className="fm-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Generate Monthly Fee</h1>
          <p>
            Bill a month for a class or for chosen students. Every line is checked against the fee plan, the discount in
            force and the charges already generated, and a draft is only issued after an accountant has looked at it.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={() => loadOptions()} type="button">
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
        {["Scope", "Preview", "Draft & review", "Issued"].map((label, index) => (
          <li className={`fm-step ${index < step ? "done" : index === step ? "on" : ""}`} key={label}>
            <span>{index < step ? <CheckCircle2 size={15} /> : index + 1}</span>
            <b>{label}</b>
          </li>
        ))}
      </ol>

      <div className="fm-layout">
        <div className="fm-main">
          {/* ---------------- 1. scope ---------------- */}
          {step === 0 ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <CalendarDays size={18} />
                </span>
                <div>
                  <h2>What is being billed</h2>
                  <p>The month, the class and the dates. Everything else follows from this.</p>
                </div>
              </header>

              <div className="fm-grid">
                <label>
                  Campus *
                  <select value={scope.campus} onChange={(event) => {
                    setScope((current) => ({ ...current, campus: event.target.value, transportRouteId: "" }));
                    setSelectedStudents([]);
                  }}>
                    {(options?.campuses ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Session *
                  <select value={scope.sessionName} onChange={(event) => {
                    setScope((current) => ({ ...current, sessionName: event.target.value }));
                    setSelectedStudents([]);
                  }}>
                    {(options?.sessions ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Billing month *
                  <input
                    type="month"
                    value={scope.billingMonth}
                    onChange={(event) => {
                      const value = event.target.value;
                      setScope((c) => ({ ...c, billingMonth: value, dueDate: value ? monthRange(value).end : "" }));
                    }}
                  />
                </label>
                <label>
                  Class
                  <select
                    value={scope.className}
                    onChange={(event) => {
                      setScope((current) => ({ ...current, className: event.target.value, sectionName: "" }));
                      setSelectedStudents([]);
                    }}
                  >
                    <option value="">All classes</option>
                    {(options?.classes ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Section
                  <select value={scope.sectionName} onChange={(event) => {
                    setScope((current) => ({ ...current, sectionName: event.target.value }));
                    setSelectedStudents([]);
                  }}>
                    <option value="">All sections</option>
                    {sections.map((entry) => (
                      <option key={entry.sectionName} value={entry.sectionName}>
                        {entry.sectionName}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Issue date *
                  <input type="date" value={scope.issueDate} onChange={(event) => setScope((c) => ({ ...c, issueDate: event.target.value }))} />
                </label>
                <label>
                  Due date *
                  <input type="date" value={scope.dueDate} onChange={(event) => setScope((c) => ({ ...c, dueDate: event.target.value }))} />
                </label>
                <label>
                  Transport route
                  <select value={scope.transportRouteId} onChange={(event) => setScope((current) => ({ ...current, transportRouteId: event.target.value }))}>
                    <option value="">No transport charge</option>
                    {(options?.routes ?? []).filter((route) => route.campus === scope.campus).map((route) => (
                      <option key={route.id} value={route.id}>{route.name} ({route.code}) · {money(route.monthlyFee)}/month</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="fm-students">
                <div className="fm-students-head">
                  <div>
                    <h3>
                      <Users size={15} /> Students
                    </h3>
                    <p>
                      Pick students from Student Information for this session, class and section, or bill the whole scope.
                    </p>
                  </div>
                  <select className="fm-student-picker" aria-label="Add a student" value="" disabled={busy || !availableStudents.length}
                    onChange={(event) => {
                      const student = availableStudents.find((item) => item.admissionNo === event.target.value);
                      if (student) setSelectedStudents((current) => [...current, student]);
                    }}>
                    <option value="">{lookupKey && !lookup ? "Loading students…" : "Add a student"}</option>
                    {availableStudents.map((student) => (
                      <option key={student.admissionNo} value={student.admissionNo}>
                        {student.studentName} · {student.admissionNo}{student.className ? ` · ${student.className}` : ""}
                        {student.sectionName ? ` - ${student.sectionName}` : ""}
                      </option>
                    ))}
                  </select>
                  <button className="btn secondary" onClick={() => setSelectedStudents([])} type="button" disabled={busy}>
                    Use the whole scope
                  </button>
                </div>
                <div role="status">
                  {lookupKey && !lookup && <p className="tt-muted">Finding students…</p>}
                  {lookup?.error && <p className="tt-muted">{lookup.error}</p>}
                  {lookup && !lookup.error && !lookup.students.length && <div className="tt-muted">
                    <p>No students are enrolled in {scope.className || "this scope"}{scope.sectionName ? ` ${scope.sectionName}` : ""} for {scope.sessionName}.</p>
                    {lookup.otherSessions?.map((entry) => (
                      <p key={entry.sessionName}>
                        {entry.studentCount} student(s) are enrolled in {entry.sessionName} instead.
                        {!entry.configured ? " Select that session to see the roster, then set up its fee plan before billing." : " Select that session to bill its class."}
                      </p>
                    ))}
                    <p>Students come from Student Information; monthly billing uses their class recorded for the selected session.</p>
                  </div>}
                </div>
                {selectedStudents.length ? (
                  <>
                    <p className="fm-hint"><Sparkles size={13} /> Billing {selectedStudents.length} selected student(s).</p>
                    <div className="fm-student-list">
                      {selectedStudents.map((student) => (
                        <button className="fm-student on" type="button" key={student.admissionNo} disabled={busy}
                          aria-label={`Remove ${student.studentName} from billing selection`}
                          onClick={() => setSelectedStudents((current) => current.filter((item) => item.admissionNo !== student.admissionNo))}>
                          <b>{student.studentName} <X size={12} /></b><small>{student.admissionNo}</small>
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>

              <div className="fm-actions">
                <button className="btn primary" disabled={busy || !canPreview} onClick={runPreview} type="button">
                  {busy ? <Loader2 size={15} /> : <Sparkles size={15} />}Load the plan and preview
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
                  <h2>Preview for {monthLabel(scope.billingMonth)}</h2>
                  <p>Every student, every line, and every reason something is not ready.</p>
                </div>
                <div className="fm-summary">
                  <span className="ok">{preview.summary.ready} ready</span>
                  <span className={preview.summary.errors ? "bad" : "ok"}>{preview.summary.errors} with errors</span>
                  <span>{money(preview.summary.net)} to bill</span>
                </div>
              </header>

              {errorRows.length ? (
                <div className="fm-errors">
                  <h3>
                    <CircleAlert size={15} /> Fix these before a draft can be issued
                  </h3>
                  {errorRows.map((row) => (
                    <div className="fm-error" key={row.admissionNo}>
                      <b>
                        {row.studentName} Ã‚Â· {row.className} {row.sectionName}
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
                  <CheckCircle2 size={15} /> Every student in this scope has a fee plan, and no charge is a duplicate.
                </div>
              )}

              <div className="fm-table-wrap">
                <table className="fm-table">
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Class</th>
                      <th>Lines</th>
                      <th>Cutoff</th>
                      <th>Net</th>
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
                        <td>
                          <div className="fm-lines">
                            {row.lines.map((line) => (
                              <span className={line.duplicate ? "dup" : ""} key={line.feeHead}>
                                {line.feeHead} <b>{money(line.netAmount)}</b>
                                {line.taxAmount > 0 ? <em> tax {money(line.taxAmount)}</em> : null}
                                {line.duplicate ? <em> duplicate</em> : null}
                              </span>
                            ))}
                            {!row.lines.length ? <span className="muted">No plan</span> : null}
                          </div>
                        </td>
                        <td>
                          <small>{row.cutoffNote || "-"}</small>
                        </td>
                        <td className="fm-right">{money(row.net)}</td>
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
                  <ArrowLeft size={15} />Back to the scope
                </button>
                <button className="btn primary" disabled={busy || preview.summary.errors > 0 || preview.summary.ready === 0} onClick={generateDraft} type="button">
                  {busy ? <Loader2 size={15} /> : <Package size={15} />}Generate Draft ({readyRows.length} student(s))
                </button>
              </div>
              {preview.summary.errors > 0 ? (
                <p className="fm-hint bad">
                  <AlertTriangle size={13} /> The draft is blocked while {preview.summary.errors} record(s) have errors.
                  Fix the plan or the duplicate, then load the preview again.
                </p>
              ) : null}
            </section>
          ) : null}

          {/* ---------------- 3. draft and review ---------------- */}
          {step === 2 && job ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <Coins size={18} />
                </span>
                <div>
                  <h2>Draft for {monthLabel(job.billingMonth)}</h2>
                  <p>
                    {job.totalRecords} record(s) Ã‚Â· {job.successCount} created Ã‚Â· {job.errorCount} with errors
                    {job.retryCount ? ` Ã‚Â· ${job.retryCount} retry` : ""}
                  </p>
                </div>
                <div className="fm-job-actions">
                  {failedRecords.length ? (
                    <button className="btn secondary" disabled={busy} onClick={retryFailed} type="button">
                      <RotateCcw size={14} />Retry the {failedRecords.length} failed record(s)
                    </button>
                  ) : null}
                  <button className="btn primary" disabled={busy || job.errorCount > 0} onClick={issueJob} type="button">
                    {busy ? <Loader2 size={15} /> : <Send size={15} />}Issue the invoices
                  </button>
                </div>
              </header>

              <div className="fm-table-wrap">
                <table className="fm-table">
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Result</th>
                      <th>Invoice</th>
                      <th>Attempt</th>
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
                        <td>
                          {record.attempt}
                          {record.isRetry ? " (retry)" : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {job.errorCount > 0 ? (
                <p className="fm-hint bad">
                  <AlertTriangle size={13} /> {job.errorCount} record(s) still fail. Issuing is refused until they are
                  recovered.
                </p>
              ) : (
                <p className="fm-hint">
                  <ShieldCheck size={13} /> The draft is clean. Issuing posts the invoices; the notification is queued
                  separately and never holds a bill back.
                </p>
              )}

              <div className="fm-actions">
                <button className="btn secondary" onClick={() => setStep(preview ? 1 : 0)} type="button">
                  <ArrowLeft size={15} />{preview ? "Back to the preview" : "Back to billing setup"}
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
                  <h2>Issued for {monthLabel(job.billingMonth)}</h2>
                  <p>
                    {job.successCount} invoice(s) issued. They are in the portal and the voucher list. The notification
                    was queued separately.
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
                <button className="btn secondary" onClick={() => setStep(0)} type="button">
                  <Plus size={15} />Bill another month
                </button>
              </div>
            </section>
          ) : null}
        </div>

        {/* ---------------- rail ---------------- */}
        <aside className="fm-rail">
          <div className="fm-rail-card">
            <h3>
              <Layers size={15} /> Fee plan in force
            </h3>
            {plansForScope.length ? (
              <ul className="fm-plans">
                {plansForScope.map((plan) => (
                  <li key={plan.id}>
                    <b>{plan.feeHead}</b>
                    <span>
                      {money(plan.amount)} Ã‚Â· {plan.frequency} Ã‚Â· from {plan.effectiveFrom}
                    </span>
                    {plan.taxRate > 0 ? <em>{plan.taxName} {plan.taxRate}%</em> : null}
                    {plan.includeTransport === 1 ? <em>transport included</em> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tt-muted">No active plan for this class and session.</p>
            )}
          </div>

          <div className="fm-rail-card">
            <h3>
              <Wallet size={15} /> Billing runs
            </h3>
            {jobs.length ? (
              <ul className="fm-jobs">
                {jobs.map((entry) => (
                  <li key={entry.id}>
                    <button onClick={() => openJob(entry.id)} type="button">
                      <b>
                        {monthLabel(entry.billingMonth)} Ã‚Â· {entry.className || "All classes"}
                      </b>
                      <span>
                        {entry.successCount} ok / {entry.errorCount} failed Ã‚Â· {entry.status}
                      </span>
                      <em>{entry.createdAt}</em>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tt-muted">No billing run yet.</p>
            )}
          </div>

          <div className="fm-rail-card fm-rules">
            <h3>
              <ShieldCheck size={15} /> The rules in force
            </h3>
            <ul>
              <li>The same charge cannot be generated twice for a student, a fee head, a service period and a charge type.</li>
              <li>A student who has left is billed up to the day they left.</li>
              <li>A missing fee plan is an error, and the job cannot be issued while it stands.</li>
              <li>A draft becomes Issued only after an accountant reviews it. A posted invoice is never deleted.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
