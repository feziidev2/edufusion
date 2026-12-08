"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  CheckCircle2,
  ClipboardList,
  History,
  RotateCcw,
  Send,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  TrendingDown,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./fee-increment-view.module.css";
import decrement from "./fee-decrement-view.module.css";

/**
 * Generate Fee Decrement (PRD: accounting > generate fee decrement).
 *
 *   "Selected heads/students*, percentage ya amount*, reason*, effective
 *    date* > old/new preview > nonnegative validation > approve > future
 *    plan version update. Existing billed fee reduce karna ho to credit
 *    adjustment issue karein. Temporary decrement ka end date ho."
 *
 * Pick heads and students, enter the cut (percentage ya fixed amount), a
 * required reason and an effective date; optionally make it TEMPORARY
 * with an end date (then every active student of the class must be
 * selected, so publishing can schedule the automatic reversion). The
 * preview refuses any cut that would go nonnegative, and lists unpaid
 * invoices with a suggested credit adjustment - issued bills are never
 * edited in place.
 */

type CutLine = {
  className: string;
  admissionNo: string;
  studentName: string;
  feeHead: string;
  baseVersionNo: number | null;
  oldAmount: number;
  newAmount: number;
  frequency: string;
  overrideLed: boolean;
};

type CutStudent = { admissionNo: string; studentName: string; className: string; totalOld: number; totalNew: number };

type Arrear = {
  admissionNo: string;
  studentName: string;
  invoiceId: number;
  invoiceNo: string;
  feeHead: string;
  description: string;
  chargedAmount: number;
  suggestedCredit: number;
};

type Preview = {
  lines: CutLine[];
  blocked: { className: string; reason: string }[];
  students: CutStudent[];
  arrears: Arrear[];
  arrearsTreatment: string;
  monthlySaving: number;
};

type BatchItem = {
  admissionNo: string;
  className: string;
  feeHead: string;
  baseVersionNo: number | null;
  oldAmount: number;
  newAmount: number;
};

type Batch = {
  id: number;
  campus: string;
  sessionName: string;
  percentage: number;
  rounding: string;
  amountPerHead: number;
  effectiveFrom: string;
  status: string;
  duration: string;
  endDate: string;
  reason: string;
  affectedStudents: number;
  publishedVersionNos: string;
  notes: string;
  createdBy: string;
  createdAt: string;
  approvedAt: string;
  approvedBy: string;
  publishedAt: string;
  publishedBy: string;
  items: BatchItem[];
};

type StudentOption = { admissionNo: string; studentName: string; className: string; familyCode: string };

type Listing = {
  options: {
    campuses: string[];
    sessions: string[];
    classes: string[];
    feeHeads: string[];
    students: StudentOption[];
    publishedVersions: { id: number; campus: string; sessionName: string; className: string; versionNo: number; effectiveFrom: string; effectiveTo: string; status: string }[];
  };
  batches: Batch[];
  counters: { batches: number; pending: number; published: number; monthlySaving: number };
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

export default function FeeDecrementView({ page }: { page: PageSpec }) {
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

  const load = async () => {
    setLoading(true);
    try {
      const data = (await api("/api/fee-decrement")) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The decrement data could not be listed.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, []);

  /* ---------------- config ---------------- */
  const [campus, setCampus] = useState("");
  const [session, setSession] = useState("");
  const [heads, setHeads] = useState<string[]>([]);
  const [selectedStudents, setSelectedStudents] = useState<Set<string>>(new Set());
  const [usePercentage, setUsePercentage] = useState(false);
  const [percentage, setPercentage] = useState("10");
  const [amount, setAmount] = useState("1000");
  const [roundingMode, setRoundingMode] = useState("Exact");
  const [effective, setEffective] = useState("");
  const [temporary, setTemporary] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [studentSearch, setStudentSearch] = useState("");

  /* ---------------- preview ---------------- */
  const [preview, setPreview] = useState<Preview | null>(null);

  const buildPayload = () => {
    const students = (listing?.options.students ?? [])
      .filter((student) => selectedStudents.has(student.admissionNo))
      .map((student) => ({
        admissionNo: student.admissionNo,
        className: student.className,
        studentName: student.studentName,
      }));
    return {
      kind: "submit",
      campus,
      session,
      mode: usePercentage ? "percentage" : "amount",
      percentage: usePercentage ? Number(percentage) : 0,
      amount: usePercentage ? 0 : Number(amount),
      rounding: roundingMode,
      effective: effective || listing?.today || "",
      duration: temporary ? "Temporary" : "Permanent",
      endDate: temporary ? endDate : "",
      reason,
      notes,
      heads: heads.join(","),
      students,
    };
  };

  const previewCut = async () => {
    setBusy(true);
    try {
      const payload = buildPayload();
      const params = new URLSearchParams({
        campus: payload.campus,
        session: payload.session,
        heads: payload.heads,
        students: JSON.stringify(payload.students),
        mode: payload.mode,
        percentage: String(payload.percentage),
        amount: String(payload.amount),
        rounding: payload.rounding,
        effective: payload.effective,
      });
      const data = (await api(`/api/fee-decrement?view=preview&${params.toString()}`)) as Preview;
      setPreview(data);
      setError("");
      notify(`Preview computed - ${data.students.length} student(s) in scope, ${data.arrears.length} unpaid invoice line(s) flagged for a possible credit adjustment.`);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : "The preview could not be computed.");
    } finally {
      setBusy(false);
    }
  };

  const submitBatch = async () => {
    setBusy(true);
    try {
      const data = (await api("/api/fee-decrement", { method: "POST", body: JSON.stringify(buildPayload()) })) as { message: string };
      notify(data.message);
      setPreview(null);
      setSelectedStudents(new Set());
      setNotes("");
      setReason("");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The submission failed.");
    } finally {
      setBusy(false);
    }
  };

  const act = async (kind: "approve" | "publish" | "discard" | "credit", batch: Batch) => {
    setBusy(true);
    try {
      const data = (await api("/api/fee-decrement", {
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
  const roster = listing?.options.students ?? [];
  const byClass = new Map<string, StudentOption[]>((listing?.options.classes ?? []).map((name) => [name, []]));
  for (const student of roster) {
    const members = byClass.get(student.className) ?? [];
    members.push(student);
    byClass.set(student.className, members);
  }

  const term = studentSearch.trim().toLowerCase();
  const visibleClasses = [...byClass.entries()].map(([className, members]) => ({
    className,
    members,
    matches: members.filter((member) =>
      [member.studentName, member.admissionNo, className].some((value) => value.toLowerCase().includes(term))),
  })).filter((group) => group.matches.length > 0 || group.className.toLowerCase().includes(term));

  function toggleStudent(admissionNo: string) {
    setSelectedStudents((current) => {
      const next = new Set(current);
      if (next.has(admissionNo)) next.delete(admissionNo);
      else next.add(admissionNo);
      return next;
    });
  }

  function toggleClass(members: StudentOption[]) {
    setSelectedStudents((current) => {
      const allSelected = members.every((member) => current.has(member.admissionNo));
      const next = new Set(current);
      for (const member of members) {
        if (allSelected) next.delete(member.admissionNo);
        else next.add(member.admissionNo);
      }
      return next;
    });
  }

  const metrics = [
    { label: "Decrement batches", value: listing?.counters.batches, icon: TrendingDown, tone: "mint" },
    { label: "Awaiting approval", value: listing?.counters.pending, icon: ClipboardList, tone: "amber" },
    { label: "Published batches", value: listing?.counters.published, icon: CheckCircle2, tone: "blue" },
    { label: "Monthly relief", value: listing ? `PKR ${money(listing.counters.monthlySaving)}` : null, icon: Banknote, tone: "violet" },
  ];
  const previewLines = new Map<string, CutLine[]>();
  for (const line of preview?.lines ?? []) {
    const lines = previewLines.get(line.admissionNo) ?? [];
    lines.push(line);
    previewLines.set(line.admissionNo, lines);
  }

  return (
    <section className={`${styles.page} ${decrement.page}`}>
      <header className={`${styles.hero} ${decrement.hero}`}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module} <span /> Fee planning</p>
          <h1>{page.title}</h1>
          <p>Plan lower fees, review each student’s savings, and check eligible credits on unpaid invoices.</p>
        </div>
        <div className={`${styles.heroArt} ${decrement.heroArt}`} aria-hidden="true">
          <div className={`${styles.artTrack} ${decrement.artTrack}`}><i /><i /><i /><i /></div>
          <span><TrendingDown size={25} strokeWidth={1.85} /></span>
        </div>
        <button className={`btn ${styles.refresh}`} disabled={loading || busy} onClick={load} type="button">
          <RotateCcw size={15} />Refresh
        </button>
      </header>

      <section aria-label="Decrement summary" className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <article className={`${styles.metric} ${decrement.metric}`} data-tone={tone} key={label}>
            <span className={styles.metricIcon}><Icon size={17} /></span>
            <div><strong>{value ?? "—"}</strong><h2>{label}</h2></div>
          </article>
        ))}
      </section>

      {error && <p className={styles.feedback} data-tone="error" role="alert"><AlertTriangle size={16} />{error}</p>}
      {toast && <p className={styles.feedback} role="status">{toast}</p>}

      <section className={`${styles.panel} ${styles.configPanel}`} aria-labelledby="fee-decrement-config">
        <div className={styles.panelHeading}>
          <span className={styles.panelIcon}><SlidersHorizontal size={17} /></span>
          <div><h2 id="fee-decrement-config">Configure the decrement</h2><p>Set the reduction per fee head, then choose the students it applies to.</p></div>
        </div>

        <div className={styles.config}>
          <div className={`${styles.fields} ${decrement.fields}`}>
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
            <fieldset className={decrement.basis}>
              <legend>Reduction type</legend>
              <div role="group" aria-label="Reduction type">
                <button aria-pressed={!usePercentage} onClick={() => setUsePercentage(false)} type="button">Fixed amount</button>
                <button aria-pressed={usePercentage} onClick={() => setUsePercentage(true)} type="button">Percentage</button>
              </div>
            </fieldset>
            <label>Reduction per fee head
              <span className={styles.increaseField}>
                {usePercentage ? (
                  <input max="100" min="0.01" onChange={(event) => setPercentage(event.target.value)} step="0.01" type="number" value={percentage} />
                ) : (
                  <input min="0.01" onChange={(event) => setAmount(event.target.value)} step="0.01" type="number" value={amount} />
                )}
                <span>{usePercentage ? "%" : "PKR"}</span>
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
            <label>Duration
              <select onChange={(event) => setTemporary(event.target.value === "Temporary")} value={temporary ? "Temporary" : "Permanent"}>
                <option value="Permanent">Permanent</option><option value="Temporary">Temporary</option>
              </select>
            </label>
            {temporary && (
              <label className={decrement.wide}>End date
                <input min={effective || listing?.today} onChange={(event) => setEndDate(event.target.value)} type="date" value={endDate} />
              </label>
            )}
            <label className={decrement.wide}>Reason
              <input onChange={(event) => setReason(event.target.value)} placeholder="e.g. Facility closure" type="text" value={reason} />
            </label>
            <label className={decrement.wide}><span>Notes <span className={styles.optional}>(optional)</span></span>
              <input onChange={(event) => setNotes(event.target.value)} placeholder="Context for the approver" type="text" value={notes} />
            </label>
          </div>

          <div className={styles.scope}>
            <fieldset>
              <legend>Fee heads <span>{heads.length} selected</span></legend>
              <div className={`${styles.chips} ${styles.classChips}`}>
                {listing?.options.feeHeads.map((name) => (
                  <button aria-pressed={heads.includes(name)} key={name} onClick={() => setHeads((current) =>
                    current.includes(name) ? current.filter((head) => head !== name) : [...current, name])} type="button">
                    {heads.includes(name) && <CheckCircle2 size={13} />}{name}
                  </button>
                ))}
                {!listing?.options.feeHeads.length && <p>{loading ? "Loading fee heads…" : "No fee heads available."}</p>}
              </div>
            </fieldset>
            <fieldset className={decrement.students}>
              <legend>Classes and students <span>{selectedStudents.size} students selected</span></legend>
              <label className={decrement.rosterSearch}>
                <Search size={15} aria-hidden="true" />
                <input aria-label="Find students" onChange={(event) => setStudentSearch(event.target.value)} placeholder="Find by name, class, or admission no." type="search" value={studentSearch} />
              </label>
              {temporary && <p className={decrement.rosterHint}>Temporary reductions require every active student in each selected class.</p>}
              <div className={decrement.roster}>
                {visibleClasses.map(({ className, members, matches }) => {
                  const count = members.filter((member) => selectedStudents.has(member.admissionNo)).length;
                  return (
                    <div className={decrement.classGroup} key={className}>
                      <div className={decrement.classHeading}>
                        <h3><Users size={14} /><span>{className || "Unassigned class"}</span>{members.length > 0 && <small>{count}/{members.length}</small>}</h3>
                        {members.length > 0 && (
                          <button aria-pressed={count === members.length} className={decrement.selectClass} onClick={() => toggleClass(members)} type="button">
                            {count === members.length ? "Clear class" : "Select class"}
                          </button>
                        )}
                      </div>
                      {matches.length ? <div className={`${styles.chips} ${styles.classChips}`}>
                        {matches.map((member) => (
                          <button aria-pressed={selectedStudents.has(member.admissionNo)} key={member.admissionNo} onClick={() => toggleStudent(member.admissionNo)} type="button">
                            {selectedStudents.has(member.admissionNo) && <CheckCircle2 size={13} />}{member.studentName}
                          </button>
                        ))}
                      </div> : <p className={decrement.rosterHint}>No students available.</p>}
                    </div>
                  );
                })}
                {!visibleClasses.length && <p className={styles.empty}>{loading ? "Loading classes…" : term ? "No classes or students match this search." : "No active classes available."}</p>}
              </div>
            </fieldset>
          </div>
        </div>

        <button className={`btn primary ${styles.previewButton}`} disabled={busy || !campus || !session || !heads.length || !selectedStudents.size || !reason.trim()} onClick={previewCut} type="button">
          <Search size={15} />Preview old &amp; new rates
        </button>
      </section>

      {preview && (
        <section className={styles.panel} aria-labelledby="fee-decrement-preview">
          <div className={styles.panelHeading}>
            <span className={styles.panelIcon}><TrendingDown size={18} /></span>
            <div><h2 id="fee-decrement-preview">Rate preview</h2><p>Compare monthly totals and open each student’s fee lines.</p></div>
            <span className={`${styles.badge} ${decrement.saving}`} data-tone="mint">PKR {money(preview.monthlySaving)} monthly relief</span>
          </div>
          {preview.blocked.map((block, index) => (
            <p className={styles.feedback} data-tone="warning" key={`${block.className}-${index}`}><AlertTriangle size={15} />{block.className}: {block.reason}</p>
          ))}

          {preview.students.length ? (
            <div className={styles.history}>
              {preview.students.map((student) => {
                const lines = previewLines.get(student.admissionNo) ?? [];
                return (
                  <article className={styles.rateCard} key={student.admissionNo}>
                    <h3>{student.studentName}</h3>
                    <p>{student.admissionNo} · {student.className}</p>
                    <div className={styles.ratePair}>
                      <span><small>Current · PKR</small><b>{money(student.totalOld)}</b></span>
                      <ArrowRight size={15} aria-hidden="true" />
                      <span><small>Proposed · PKR</small><b>{money(student.totalNew)}</b></span>
                    </div>
                    {lines.length > 0 && (
                      <details className={styles.batchDetails}>
                        <summary>{lines.length} fee {lines.length === 1 ? "line" : "lines"}</summary>
                        <ul>{lines.map((line) => (
                          <li key={line.feeHead}>
                            <b>{line.feeHead}</b> · {money(line.oldAmount)} → {money(line.newAmount)}
                            <small> · {line.frequency}{line.baseVersionNo ? ` · v${line.baseVersionNo}` : ""}{line.overrideLed ? " · Student override" : ""}</small>
                          </li>
                        ))}</ul>
                      </details>
                    )}
                  </article>
                );
              })}
            </div>
          ) : <p className={styles.empty}>No students have a rate change in this preview.</p>}

          <div className={decrement.credits}>
            <div className={styles.panelHeading}>
              <span className={styles.panelIcon}><Banknote size={17} /></span>
              <div><h2>Suggested invoice credits</h2><p>An administrator can issue these as separate adjustments from the batch.</p></div>
            </div>
            {preview.arrears.length ? (
              <div className={styles.history}>
                {preview.arrears.map((arrear, index) => (
                  <article className={styles.batchCard} key={`${arrear.invoiceId}-${arrear.feeHead}-${index}`}>
                    <div className={styles.batchHead}>
                      <div><h3>{arrear.invoiceNo}</h3><p>{arrear.studentName} · {arrear.feeHead}</p></div>
                      <span className={styles.badge} data-tone="mint">Credit PKR {money(arrear.suggestedCredit)}</span>
                    </div>
                    <p>Charged PKR {money(arrear.chargedAmount)}{arrear.description ? ` · ${arrear.description}` : ""}</p>
                  </article>
                ))}
              </div>
            ) : <p className={styles.empty}>No unpaid invoice lines qualify for a credit in this preview.</p>}
          </div>

          <div className={styles.panelActions}>
            <p className={styles.hint}><ShieldCheck size={16} />Publishing applies the reduction from its effective date.</p>
            <button className="btn primary" disabled={busy} onClick={submitBatch} type="button"><Send size={15} />Submit for approval</button>
          </div>
        </section>
      )}

      <section className={styles.panel} aria-labelledby="fee-decrement-history">
        <div className={styles.panelHeading}>
          <span className={styles.panelIcon}><History size={18} /></span>
          <div><h2 id="fee-decrement-history">Decrement batches</h2><p>Review effective dates, approvals, and credit adjustments.</p></div>
        </div>
        {listing?.batches.length ? (
          <div className={styles.history}>
            {listing.batches.map((batch) => (
              <article className={styles.batchCard} key={batch.id}>
                <div className={styles.batchHead}>
                  <div>
                    <h3>Batch #{batch.id} <span>{Number(batch.amountPerHead) ? `PKR ${money(Number(batch.amountPerHead))} off` : `${batch.percentage}% off`}</span></h3>
                    <p>{batch.campus} · {batch.sessionName}</p>
                  </div>
                  <span className={styles.badge} data-tone={statusTone(batch.status)}>{batch.status}</span>
                </div>
                <p className={styles.batchPeriod}>Effective {batch.effectiveFrom} · {batch.duration}{batch.endDate ? ` through ${batch.endDate}` : ""}</p>
                <p>{batch.affectedStudents} affected · {batch.reason}</p>
                {batch.notes && <p>{batch.notes}</p>}
                <details className={styles.batchDetails}>
                  <summary>{batch.items.length} fee {batch.items.length === 1 ? "line" : "lines"} and decisions</summary>
                  <ul>
                    {batch.items.map((item) => (
                      <li key={`${item.admissionNo}-${item.feeHead}`}>
                        <b>{item.className} · {item.feeHead}</b><small>{item.admissionNo} · {money(item.oldAmount)} → {money(item.newAmount)} PKR</small>
                      </li>
                    ))}
                  </ul>
                  <p>Created by {batch.createdBy || "—"} · {batch.createdAt}</p>
                  {batch.approvedAt && <p>Approved by {batch.approvedBy} · {batch.approvedAt}</p>}
                  {batch.publishedAt && <p>Published by {batch.publishedBy} · {batch.publishedAt}</p>}
                  {batch.publishedVersionNos && <p>Versions: {batch.publishedVersionNos}</p>}
                </details>
                <div className={styles.batchActions}>
                  {batch.status === "Pending Approval" && isAdmin && !batch.approvedAt && <button className="btn secondary" disabled={busy} onClick={() => act("approve", batch)} type="button">Approve</button>}
                  {batch.status === "Pending Approval" && isAdmin && batch.approvedAt && <button className="btn primary" disabled={busy} onClick={() => act("publish", batch)} type="button">Publish version</button>}
                  {isAdmin && <button className="btn secondary" disabled={busy} onClick={() => act("credit", batch)} type="button"><Banknote size={14} />Issue credit adjustments</button>}
                  {batch.status === "Pending Approval" && isAdmin && <button className="btn secondary" disabled={busy} onClick={() => act("discard", batch)} type="button">Discard</button>}
                  {!isAdmin && batch.status === "Pending Approval" && <p className={styles.hint}><ShieldCheck size={14} />Admin approval required.</p>}
                </div>
              </article>
            ))}
          </div>
        ) : <p className={styles.empty}>{loading ? "Loading batches…" : "No decrement batches yet."}</p>}
      </section>
    </section>
  );
}
