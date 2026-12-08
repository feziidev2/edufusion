"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BadgePercent,
  Banknote,
  CheckCircle2,
  ClipboardList,
  History,
  Layers,
  Percent,
  RotateCcw,
  Send,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  UsersRound,
  UserX,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import FeeIncrementExclusionDialog from "@/components/fee-increment-exclusion-dialog";
import styles from "./fee-increment-view.module.css";

/**
 * Generate Fee Increment By Percentage (PRD: accounting > generate fee
 * increment > increment by percentage).
 *
 *   "Campus/class/fee heads*, base version*, percentage*, rounding*,
 *    effective date* enter > old/new per-student rate preview > excluded
 *    students/discount treatment check > approval > publish new fee-plan
 *    version. Misal PKR 5,000 par 10% increment se PKR 5,500 base rate.
 *    Issued invoices change na hon."
 *
 * Configure the lift, preview it STUDENT BY STUDENT (old -> new, with every
 * discount/override/exclusion marked where it can bite), submit it for
 * approval, and an admin publishes it as a new version of the fee plan.
 * Publishing installs fresh billing plans from the effective date only -
 * every issued invoice stays exactly as it was issued.
 */

type LiftLine = {
  className: string;
  feeHead: string;
  baseVersionNo: number | null;
  oldAmount: number;
  newAmount: number;
  frequency: string;
  affectedStudents: number;
};

type LiftStudent = {
  admissionNo: string;
  studentName: string;
  className: string;
  linesOldNew: { feeHead: string; oldAmount: number; newAmount: number }[];
  totalOld: number;
  totalNew: number;
  discountName: string;
  discountNote: string;
  overrideHeads: string[];
  excluded: boolean;
};

type Preview = {
  lines: LiftLine[];
  blocked: { className: string; reason: string }[];
  duplicates?: { className: string; feeHead: string; reason: string }[];
  students: LiftStudent[];
  discountTreatment: string;
};

type BatchItem = {
  className: string;
  feeHead: string;
  baseVersionNo: number | null;
  oldAmount: number;
  newAmount: number;
  affectedStudents: number;
};

type BatchExclusion = { admissionNo: string; studentName: string; className: string; reason: string };

type Batch = {
  id: number;
  campus: string;
  sessionName: string;
  percentage: number;
  amountPerHead?: number;
  basis?: string;
  rounding: string;
  effectiveFrom: string;
  status: string;
  affectedStudents: number;
  excludedStudents: number;
  publishedVersionNos: string;
  notes: string;
  createdBy: string;
  createdAt: string;
  approvedAt: string;
  approvedBy: string;
  publishedAt: string;
  publishedBy: string;
  items: BatchItem[];
  exclusions: BatchExclusion[];
};

type Listing = {
  options: {
    campuses: string[];
    sessions: string[];
    classes: string[];
    feeHeads: string[];
    publishedVersions: { id: number; campus: string; sessionName: string; className: string; versionNo: number; effectiveFrom: string; effectiveTo: string; status: string }[];
  };
  batches: Batch[];
  counters: { batches: number; pending: number; published: number; studentsLifted: number };
  userRole: string;
  today: string;
};

function money(value: number) {
  return value.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

function statusTone(status: string) {
  if (status === "Published") return "green";
  if (status === "Pending Approval") return "amber";
  return "slate";
}

export default function FeeIncrementView({ page, mode = "percentage" }: { page: PageSpec; mode?: "percentage" | "amount" }) {
  const isAmount = mode === "amount";
  const endpoint = isAmount ? "/api/fee-increment-amount" : "/api/fee-increment";
  const IncrementIcon = isAmount ? Banknote : Percent;
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 8000);
  };

  /* ---------------- listing + options ---------------- */
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = (await api(endpoint)) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The increment data could not be listed.");
    } finally {
      setLoading(false);
    }
  }, [endpoint]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  /* ---------------- config ---------------- */
  const [campus, setCampus] = useState("");
  const [session, setSession] = useState("");
  const [classes, setClasses] = useState<string[]>([]);
  const [heads, setHeads] = useState<string[]>([]);
  const [increase, setIncrease] = useState(isAmount ? "1000" : "10");
  const [roundingMode, setRoundingMode] = useState("Exact");
  const [effective, setEffective] = useState("");
  const [notes, setNotes] = useState("");

  const toggleIn = (list: string[], setList: (next: string[]) => void, value: string) => {
    setList(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  };

  /* ---------------- preview ---------------- */
  const [preview, setPreview] = useState<Preview | null>(null);
  const [exclusions, setExclusions] = useState<Map<string, string>>(new Map()); /* admission -> reason */
  const [exclusionTarget, setExclusionTarget] = useState<LiftStudent | null>(null);

  const buildPreviewQuery = (selectedExclusions: Map<string, string>) => {
    const params = new URLSearchParams({
      campus,
      session,
      classes: classes.join(","),
      heads: heads.join(","),
      [mode]: increase,
      rounding: roundingMode,
      effective: effective || listing?.today || "",
    });
    if (selectedExclusions.size) params.set("excluded", Array.from(selectedExclusions.keys()).join(","));
    return params.toString();
  };

  const previewLift = async (nextExclusions = exclusions) => {
    if (busy) return;
    const updatingExclusions = nextExclusions !== exclusions;
    setBusy(true);
    try {
      const data = (await api(`${endpoint}?view=preview&${buildPreviewQuery(nextExclusions)}`)) as Preview;
      setExclusions(nextExclusions);
      setPreview(data);
      setError("");
      if (!updatingExclusions && !data.duplicates?.length) notify("Preview refreshed using the published rates.");
    } catch (err) {
      if (!updatingExclusions) setPreview(null);
      setError(err instanceof Error ? err.message : "The preview could not be computed.");
    } finally {
      setBusy(false);
    }
  };

  const toggleExclusion = (student: LiftStudent) => {
    if (!exclusions.has(student.admissionNo)) {
      setExclusionTarget(student);
      return;
    }
    const next = new Map(exclusions);
    next.delete(student.admissionNo);
    void previewLift(next);
  };

  const saveExclusion = (reason: string) => {
    if (!exclusionTarget) return;
    const next = new Map(exclusions);
    next.set(exclusionTarget.admissionNo, reason);
    setExclusionTarget(null);
    void previewLift(next);
  };

  /* ---------------- the three decisions ---------------- */
  const submitBatch = async () => {
    if (busy || preview?.duplicates?.length) return;
    setBusy(true);
    try {
      const data = (await api(endpoint, {
        method: "POST",
        body: JSON.stringify({
          kind: "submit",
          campus,
          session,
          classes: classes.join(","),
          heads: heads.join(","),
          [mode]: Number(increase),
          rounding: roundingMode,
          effective: effective || listing?.today || "",
          notes,
          exclusions: Array.from(exclusions.entries()).map(([admissionNo, reason]) => ({
            admissionNo,
            reason,
            studentName: preview?.students.find((s) => s.admissionNo === admissionNo)?.studentName ?? "",
            className: preview?.students.find((s) => s.admissionNo === admissionNo)?.className ?? "",
          })),
        }),
      })) as { message: string };
      notify(data.message);
      setPreview(null);
      setExclusions(new Map());
      setNotes("");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The submission failed.");
    } finally {
      setBusy(false);
    }
  };

  const act = async (kind: "approve" | "publish" | "discard", batch: Batch) => {
    setBusy(true);
    try {
      const data = (await api(endpoint, {
        method: "POST",
        body: JSON.stringify({ kind, batchId: batch.id }),
      })) as { message: string };
      notify(data.message);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The action failed.");
    } finally {
      setBusy(false);
    }
  };

  const isAdmin = listing?.userRole === "admin";
  const counters = listing?.counters;
  const metrics = [
    { label: "Increment batches", value: counters?.batches, icon: Layers, tone: "mint" },
    { label: "Awaiting approval", value: counters?.pending, icon: ClipboardList, tone: "amber" },
    { label: "Published batches", value: counters?.published, icon: CheckCircle2, tone: "blue" },
    { label: "Students on new rates", value: counters?.studentsLifted, icon: UsersRound, tone: "violet" },
  ];

  return (
    <section className={styles.page} data-mode={mode}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module} <span /> Fee planning</p>
          <h1>{isAmount ? "Fee increment by amount" : "Fee increment by percentage"}</h1>
          <p>{isAmount
            ? "Apply a fixed amount to each selected fee head and preview the impact on every student."
            : "Preview revised rates for selected classes and fee heads before submitting them for approval."}</p>
        </div>
        <div aria-hidden="true" className={styles.heroArt}>
          <div className={styles.artTrack}><i /><i /><i /><i /></div>
          <span><IncrementIcon size={25} strokeWidth={1.8} /></span>
        </div>
        <button className={`btn ${styles.refresh}`} disabled={loading || busy} onClick={load} type="button">
          <RotateCcw size={15} />Refresh
        </button>
      </header>

      <section className={styles.metrics} aria-label="Increment summary">
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <article className={styles.metric} data-tone={tone} key={label}>
            <span className={styles.metricIcon}><Icon size={17} /></span>
            <div><strong>{value ?? "—"}</strong><h2>{label}</h2></div>
          </article>
        ))}
      </section>

      {error && <p className={styles.feedback} data-tone="error" role="alert"><AlertTriangle size={16} />{error}</p>}
      {toast && <p className={styles.feedback} role="status">{toast}</p>}

      <section className={`${styles.panel} ${styles.configPanel}`} aria-labelledby="fee-increment-config">
        <div className={styles.panelHeading}>
          <span className={styles.panelIcon}><SlidersHorizontal size={18} /></span>
          <div><h2 id="fee-increment-config">Configure the increment</h2><p>{isAmount
            ? "Set the amount per fee head, effective date, and billing scope."
            : "Set the percentage, effective date, and billing scope."}</p></div>
        </div>

        <div className={styles.config}>
          <div className={styles.fields}>
            <label>Campus
              <select onChange={(event) => setCampus(event.target.value)} value={campus}>
                <option value="">Choose campus</option>
                {listing?.options.campuses.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label>Session
              <select onChange={(event) => setSession(event.target.value)} value={session}>
                <option value="">Choose session</option>
                {listing?.options.sessions.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label>{isAmount ? "Increase per fee head" : "Percentage"}
              <span className={styles.increaseField}>
                <input min={isAmount ? "1" : "-50"} onChange={(event) => setIncrease(event.target.value)} step="0.01" type="number" value={increase} />
                <span>{isAmount ? "PKR" : "%"}</span>
              </span>
            </label>
            <label>Rounding
              <select onChange={(event) => setRoundingMode(event.target.value)} value={roundingMode}>
                <option>Exact</option><option>Nearest 10</option><option>Nearest 100</option><option>Round Up 10</option><option>Round Up 100</option>
              </select>
            </label>
            <label>Effective date
              <input min={listing?.today} onChange={(event) => setEffective(event.target.value)} type="date" value={effective} />
            </label>
            <label><span>Notes <span className={styles.optional}>(optional)</span></span>
              <input onChange={(event) => setNotes(event.target.value)} placeholder="e.g. Annual fee review" type="text" value={notes} />
            </label>
          </div>

          <div className={styles.scope}>
            <fieldset>
              <legend>Classes <span>{classes.length} selected</span></legend>
              <div className={`${styles.chips} ${styles.classChips}`}>
                {listing?.options.classes.map((name) => (
                  <button aria-pressed={classes.includes(name)} key={name} onClick={() => toggleIn(classes, setClasses, name)} type="button">
                    {classes.includes(name) && <CheckCircle2 size={13} />}{name}
                  </button>
                ))}
                {!listing?.options.classes.length && <p>{loading ? "Loading classes…" : "No active classes available."}</p>}
              </div>
            </fieldset>
            <fieldset>
              <legend>Fee heads <span>{heads.length} selected</span></legend>
              <div className={styles.chips}>
                {listing?.options.feeHeads.map((name) => (
                  <button aria-pressed={heads.includes(name)} key={name} onClick={() => toggleIn(heads, setHeads, name)} type="button">
                    {heads.includes(name) && <CheckCircle2 size={13} />}{name}
                  </button>
                ))}
                {!listing?.options.feeHeads.length && <p>{loading ? "Loading fee heads…" : "No fee heads available."}</p>}
              </div>
            </fieldset>
          </div>
        </div>

        <button className={`btn primary ${styles.previewButton}`} disabled={busy || !campus || !session || !classes.length || !heads.length} onClick={() => void previewLift()} type="button">
          <Search size={15} />{isAmount ? "Preview total impact per student" : "Preview old & new rates"}
        </button>
      </section>

      {preview && (
        <section className={styles.panel} aria-labelledby="fee-increment-preview" aria-busy={busy}>
          <div className={styles.panelHeading}>
            <span className={styles.panelIcon}><BadgePercent size={18} /></span>
            <div><h2 id="fee-increment-preview">Rate preview</h2><p>Compare published rates with the proposed changes.</p></div>
            <span className={styles.badge} data-tone="mint">
              {preview.students.length} {preview.students.length === 1 ? "student" : "students"} · {preview.students.filter((student) => exclusions.has(student.admissionNo)).length} excluded
            </span>
          </div>

          {preview.blocked.map((block) => (
            <p className={styles.feedback} data-tone="warning" key={block.className}><AlertTriangle size={15} />{block.className}: {block.reason}</p>
          ))}
          {!!preview.duplicates?.length && (
            <div className={styles.feedback} data-tone="warning" role="alert">
              <AlertTriangle size={16} />
              <div>
                <strong>A rate change already covers this date and scope. Choose a different date or scope and preview again.</strong>
                <ul className={styles.duplicateList}>
                  {preview.duplicates.map((duplicate) => (
                    <li key={`${duplicate.className}-${duplicate.feeHead}-${duplicate.reason}`}>{duplicate.reason}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {preview.lines.length > 0 && (
            <div className={styles.rateLines}>
              {preview.lines.map((line) => (
                <article className={styles.rateCard} key={`${line.className}-${line.feeHead}`}>
                  <h3>{line.feeHead}</h3>
                  <p>{line.className} · {line.frequency}{line.baseVersionNo ? ` · v${line.baseVersionNo}` : ""}</p>
                  <div className={styles.ratePair}>
                    <span><small>Current</small><b>{money(line.oldAmount)}</b></span>
                    <ArrowRight size={15} aria-hidden="true" />
                    <span><small>Proposed</small><b>{money(line.newAmount)}</b></span>
                  </div>
                  <small>{line.affectedStudents} affected · PKR</small>
                </article>
              ))}
            </div>
          )}

          <div className={styles.tableHeading}><h3>Impact by student</h3><span>Monthly totals in PKR</span></div>
          {preview.students.length ? (
            <table className={styles.studentTable} role="table" aria-label="Per-student rates">
              <thead role="rowgroup">
                <tr role="row"><th role="columnheader" scope="col">Student</th><th role="columnheader" scope="col">Current</th><th role="columnheader" scope="col">Proposed</th><th role="columnheader" scope="col">Checks</th><th role="columnheader" scope="col">Exclusion</th></tr>
              </thead>
              <tbody role="rowgroup">
                {preview.students.map((student) => {
                  const reason = exclusions.get(student.admissionNo);
                  const excluded = exclusions.has(student.admissionNo);
                  return (
                    <tr data-excluded={excluded} key={student.admissionNo} role="row">
                      <td role="cell"><b>{student.studentName}</b><small>{student.admissionNo} · {student.className}</small></td>
                      <td data-label="Current" role="cell"><b>{money(student.totalOld)}</b></td>
                      <td data-label="Proposed" role="cell">
                        <b>{money(student.totalNew)}</b>
                        {excluded ? <small>Old rate retained</small> : isAmount && (
                          <small>{student.totalNew > student.totalOld ? "+" : ""}{money(student.totalNew - student.totalOld)} / month</small>
                        )}
                      </td>
                      <td role="cell">
                        <div className={styles.badges}>
                          {student.discountName && <span className={styles.badge} data-tone="blue" title={student.discountNote}>{student.discountName}</span>}
                          {student.overrideHeads.map((head) => <span className={styles.badge} data-tone="amber" key={head}>Override · {head}</span>)}
                        </div>
                      </td>
                      <td role="cell">
                        <button className="btn secondary" disabled={busy} onClick={() => toggleExclusion(student)} type="button">
                          <UserX size={14} />{excluded ? "Excluded - undo" : "Exclude"}
                        </button>
                        {reason && <small>{reason}</small>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : <p className={styles.empty}>No active students match this scope.</p>}
          <div className={styles.panelActions}>
            <p className={styles.hint}><BadgePercent size={16} />{preview.discountTreatment}</p>
            <button className="btn primary" disabled={busy || Boolean(preview.duplicates?.length)} onClick={submitBatch} type="button"><Send size={15} />Submit for approval</button>
          </div>
        </section>
      )}

      {exclusionTarget && (
        <FeeIncrementExclusionDialog studentName={exclusionTarget.studentName} onCancel={() => setExclusionTarget(null)} onSave={saveExclusion} />
      )}

      <section className={styles.panel} aria-labelledby="fee-increment-history">
        <div className={styles.panelHeading}>
          <span className={styles.panelIcon}><History size={18} /></span>
          <div><h2 id="fee-increment-history">Increment batches</h2><p>Review rate changes and approval history.</p></div>
        </div>
        {listing?.batches.length ? (
          <div className={styles.history}>
            {listing.batches.map((batch) => (
              <article className={styles.batchCard} key={batch.id}>
                <div className={styles.batchHead}>
                  <div>
                    <h3>Batch #{batch.id} <span>{isAmount
                      ? `PKR ${money(Number(batch.amountPerHead))} per ${batch.basis === "Per Student" ? "student" : "head"}`
                      : `${batch.percentage}%`}</span></h3>
                    <p>{batch.campus} · {batch.sessionName}</p>
                  </div>
                  <span className={styles.badge} data-tone={statusTone(batch.status)}>{batch.status}</span>
                </div>
                <p className={styles.batchPeriod}>Effective {batch.effectiveFrom} · {batch.rounding} rounding</p>
                <p>{batch.affectedStudents} affected · {batch.excludedStudents} excluded</p>
                {batch.notes && <p>{batch.notes}</p>}
                <details className={styles.batchDetails}>
                  <summary>{batch.items.length} fee {batch.items.length === 1 ? "line" : "lines"} and decisions</summary>
                  <ul>
                    {batch.items.map((item) => (
                      <li key={`${item.className}-${item.feeHead}`}>
                        <b>{item.className} · {item.feeHead}</b><small>{money(item.oldAmount)} → {money(item.newAmount)} PKR · {item.affectedStudents} students</small>
                      </li>
                    ))}
                  </ul>
                  {batch.exclusions.map((entry) => <p key={entry.admissionNo}><b>Excluded: {entry.studentName}</b> · {entry.reason}</p>)}
                  <p>Created by {batch.createdBy || "—"} · {batch.createdAt}</p>
                  {batch.approvedAt && <p>Approved by {batch.approvedBy} · {batch.approvedAt}</p>}
                  {batch.publishedAt && <p>Published by {batch.publishedBy} · {batch.publishedAt}</p>}
                  {batch.publishedVersionNos && <p>Versions: {batch.publishedVersionNos}</p>}
                </details>
                <div className={styles.batchActions}>
                  {batch.status === "Pending Approval" && isAdmin && !batch.approvedAt && <button className="btn secondary" disabled={busy} onClick={() => act("approve", batch)} type="button">Approve</button>}
                  {batch.status === "Pending Approval" && isAdmin && batch.approvedAt && <button className="btn primary" disabled={busy} onClick={() => act("publish", batch)} type="button">Publish version</button>}
                  {(batch.status === "Pending Approval" || (!isAmount && batch.status === "Draft")) && isAdmin && <button className="btn secondary" disabled={busy} onClick={() => act("discard", batch)} type="button">Discard</button>}
                  {!isAdmin && batch.status === "Pending Approval" && <p className={styles.hint}><ShieldCheck size={14} />Admin approval required.</p>}
                </div>
              </article>
            ))}
          </div>
        ) : <p className={styles.empty}>{loading ? "Loading batches…" : "No increment batches yet."}</p>}
      </section>
    </section>
  );
}
