"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Banknote,
  CheckCircle2,
  FileText,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Undo2,
  UserCheck,
  Users,
  Wallet,
  XCircle,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./fee-increment-view.module.css";
import concessions from "./discounted-students-view.module.css";

/**
 * Discounted Students (PRD: accounting > discounted students).
 *
 *   "Campus/class/head/discount type/expiry filters > list: base rate,
 *    discount, net rate, approver aur validity. Add/Edit request >
 *    eligible heads aur stacking rule preview > approval >
 *    effective-date apply. Expired concession auto stop future fees
 *    par; paid history unaffected. Report mein concession amount aur
 *    discounted student count alag hon."
 *
 * The register of every student-level fee concession: a request goes
 * Draft -> Pending Approval -> Approved (admin decides, reason on every
 * rejection), and only an approved concession inside its effective
 * window is ever read by future billing. Expiry is a date, not a
 * deletion - the moment effective_to passes, future bills stop carrying
 * it, while every bill already issued or paid stays exactly as it was.
 * The stacking rule (one discount per head, family first, first
 * approved wins) is previewed on the request form and enforced in the
 * billing engine. The report keeps its two measures apart: the real
 * concession MONEY inside issued bills, and the count of students who
 * hold a live concession right now.
 */

type HeadLine = { headName: string; base: number; discount: number; net: number };

type Row = {
  id: number;
  admissionNo: string;
  studentName: string;
  className: string;
  campus: string;
  sessionName: string;
  discountType: "Percent" | "Fixed";
  discountValue: number;
  status: string;
  derivedStatus: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  reason: string;
  notes: string;
  requestedBy: string;
  approvedBy: string;
  approvedAt: string;
  decisionReason: string;
  cancelledBy: string;
  cancelledAt: string;
  createdAt: string;
  heads: { headName: string; headCode: string }[];
  previewLines: HeadLine[];
  baseTotal: number;
  monthlyValue: number;
  netTotal: number;
  billedAmount: number;
};

type Listing = {
  options: {
    campuses: string[];
    classes: string[];
    heads: string[];
    sessions: string[];
    currentSession: string;
    planRates: Record<string, Record<string, number>>;
    expiryChoices: string[];
  };
  rows: Row[];
  report: {
    concessionAmount: number;
    discountedStudents: number;
    billedStudents: number;
    monthlyValue: number;
    activeConcessions: number;
  };
  counters: { total: number; pending: number; drafts: number; active: number; expired: number };
  userRole: string;
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function today() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

function statusTone(status: string) {
  if (status === "Active") return "green";
  if (status === "Scheduled") return "blue";
  if (status === "Pending Approval") return "amber";
  if (status === "Expired" || status === "Rejected") return "red";
  return "slate";
}

/**
 * The stacking-rule preview, as a pure function: base -> discount -> net
 * per picked head at the class's plan rates. A Percent applies to every
 * head; a Fixed value is spread across the heads in order and capped at
 * each head's base - one discount per head, never summed.
 */
function buildPreviewLines(
  heads: string[],
  rates: Record<string, number>,
  discountType: string,
  discountValue: number,
): HeadLine[] {
  let pool = discountType === "Fixed" ? discountValue : 0;
  return heads.map((headName) => {
    const base = Math.round((rates[headName] ?? 0) * 100) / 100;
    let discount = 0;
    if (base > 0) {
      if (discountType === "Percent") discount = Math.round(base * discountValue) / 100;
      else {
        discount = Math.min(pool, base);
        pool = Math.round((pool - discount) * 100) / 100;
      }
      discount = Math.min(discount, base);
    }
    return { headName, base, discount, net: Math.round((base - discount) * 100) / 100 };
  });
}

export default function DiscountedStudentsView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 9000);
  };

  /* ---------------- listing + filters ---------------- */
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState({ campus: "", className: "", head: "", discountType: "", expiry: "", session: "" });

  const load = async (next = filters) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (next.campus) params.set("campus", next.campus);
      if (next.className) params.set("class", next.className);
      if (next.head) params.set("head", next.head);
      if (next.discountType) params.set("discountType", next.discountType);
      if (next.expiry) params.set("expiry", next.expiry);
      if (next.session) params.set("session", next.session);
      const data = (await api(`/api/discounted-students?${params.toString()}`)) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The concession register could not be listed.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyFilters = () => load(filters);

  /* ---------------- the request form ---------------- */
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const requestPanel = useRef<HTMLElement>(null);
  const [admissionNo, setAdmissionNo] = useState("");
  const [student, setStudent] = useState<{ fullName: string; grade: string; campus: string; status: string } | null>(null);
  const [lookupNote, setLookupNote] = useState("");
  const [discountType, setDiscountType] = useState("Percent");
  const [discountValue, setDiscountValue] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [effectiveTo, setEffectiveTo] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [pickedHeads, setPickedHeads] = useState<string[]>([]);

  useEffect(() => {
    if (formOpen) requestPanel.current?.scrollIntoView({ block: "nearest" });
  }, [formOpen, editingId]);

  const classKey = student?.grade || "";
  const rates = useMemo(() => listing?.options.planRates[classKey] || {}, [listing, classKey]);

  const headOptions = useMemo(() => {
    const all = listing?.options.heads ?? [];
    if (!classKey) return all;
    const rated = new Set(Object.keys(listing?.options.planRates[classKey] || {}));
    return [...new Set([...all, ...rated])];
  }, [listing, classKey]);

  const previewLines = useMemo(
    () => buildPreviewLines(pickedHeads, rates, discountType, Number(discountValue) || 0),
    [pickedHeads, rates, discountType, discountValue],
  );

  const previewTotals = previewLines.reduce(
    (acc, line) => ({ base: acc.base + line.base, discount: acc.discount + line.discount, net: acc.net + line.net }),
    { base: 0, discount: 0, net: 0 },
  );

  const resetForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setAdmissionNo("");
    setStudent(null);
    setLookupNote("");
    setDiscountType("Percent");
    setDiscountValue("");
    setEffectiveFrom(today());
    setEffectiveTo("");
    setReason("");
    setNotes("");
    setPickedHeads([]);
  };

  const lookupStudent = async () => {
    if (!admissionNo.trim()) return;
    try {
      const data = (await api(`/api/discounted-students?admissionNo=${encodeURIComponent(admissionNo.trim())}`)) as {
        student: { fullName: string; grade: string; campus: string; status: string };
      };
      setStudent(data.student);
      setLookupNote(`${data.student.fullName} · ${data.student.grade || "no class"} · ${data.student.campus}`);
    } catch (err) {
      setStudent(null);
      setLookupNote(err instanceof Error ? err.message : "Student not found.");
    }
  };

  const toggleHead = (headName: string) =>
    setPickedHeads((prev) => (prev.includes(headName) ? prev.filter((h) => h !== headName) : [...prev, headName]));

  const save = async (submitAfter: boolean) => {
    setBusy(true);
    try {
      const payload = {
        admissionNo: admissionNo.trim(),
        discountType,
        discountValue: Number(discountValue) || 0,
        effectiveFrom,
        effectiveTo,
        reason,
        notes,
        heads: pickedHeads.map((headName) => ({ headName })),
      };
      let id = editingId;
      if (editingId) {
        const data = (await api("/api/discounted-students", { method: "POST", body: JSON.stringify({ kind: "edit", id, ...payload }) })) as { message: string };
        notify(data.message);
      } else {
        const data = (await api("/api/discounted-students", { method: "POST", body: JSON.stringify({ kind: "create", ...payload }) })) as { message: string; id: number };
        id = data.id;
        notify(data.message);
      }
      if (submitAfter && id) {
        const data = (await api("/api/discounted-students", { method: "POST", body: JSON.stringify({ kind: "submit", id }) })) as { message: string };
        notify(data.message);
      }
      resetForm();
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The request could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const act = async (kind: string, id: number, reasonText = "") => {
    setBusy(true);
    try {
      const data = (await api("/api/discounted-students", { method: "POST", body: JSON.stringify({ kind, id, reason: reasonText }) })) as { message: string };
      notify(data.message);
      setBusy(false);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The action failed.");
      setBusy(false);
    }
  };

  const startEdit = (row: Row) => {
    setEditingId(row.id);
    setAdmissionNo(row.admissionNo);
    setStudent({ fullName: row.studentName, grade: row.className, campus: row.campus, status: "Active" });
    setLookupNote(`${row.studentName} · ${row.className || "no class"} · ${row.campus}`);
    setDiscountType(row.discountType);
    setDiscountValue(String(row.discountValue));
    setEffectiveFrom(row.effectiveFrom || today());
    setEffectiveTo(row.effectiveTo || "");
    setReason(row.reason);
    setNotes(row.notes);
    setPickedHeads(row.heads.map((h) => h.headName));
    setFormOpen(true);
  };

  const [reasonFor, setReasonFor] = useState<{ id: number; kind: string } | null>(null);
  const [decisionReason, setDecisionReason] = useState("");

  const isAdmin = listing?.userRole === "admin";
  const metrics = [
    { label: "Active concessions", value: listing?.counters.active, detail: "Approved and in force", icon: BadgeCheck, tone: "mint" },
    { label: "Discounted students", value: listing?.report.discountedStudents, detail: "Students with a live concession", icon: Users, tone: "blue" },
    { label: "Discounts on issued bills", value: listing ? `PKR ${money(listing.report.concessionAmount)}` : null, detail: listing ? `Billed across ${listing.report.billedStudents} students` : "", icon: Banknote, tone: "amber" },
    { label: "Estimated monthly relief", value: listing ? `PKR ${money(listing.report.monthlyValue)}` : null, detail: "Based on current fee rates", icon: Wallet, tone: "violet" },
  ];

  return (
    <section className={`${styles.page} ${concessions.page}`}>
      <header className={`${styles.hero} ${concessions.hero}`}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module} <span /> Fee concessions</p>
          <h1>{page.title}</h1>
          <p>Manage student concessions, review their fee impact, and track approvals.</p>
        </div>
        <div className={`${styles.heroArt} ${concessions.heroArt}`} aria-hidden="true">
          <div className={concessions.artSheet}><FileText size={24} strokeWidth={1.6} /><i /><i /><i /></div>
          <span><BadgeCheck size={23} strokeWidth={1.8} /></span>
        </div>
        <div className={concessions.heroActions}>
          <button className={`btn ${concessions.newRequest}`} disabled={busy} onClick={() => formOpen ? resetForm() : setFormOpen(true)} type="button">
            {formOpen ? <XCircle size={15} /> : <Plus size={15} />}{formOpen ? "Close request" : "New request"}
          </button>
          <button className={`btn ${styles.refresh}`} disabled={loading || busy} onClick={() => load()} type="button">
            <RotateCcw size={15} />Refresh
          </button>
        </div>
      </header>

      <section aria-label="Concession report" className={styles.metrics}>
        {metrics.map(({ label, value, detail, icon: Icon, tone }) => (
          <article className={`${styles.metric} ${concessions.metric}`} data-tone={tone} key={label}>
            <span className={styles.metricIcon}><Icon size={17} /></span>
            <div><h2>{label}</h2><strong>{value ?? "—"}</strong><small>{detail}</small></div>
          </article>
        ))}
      </section>

      {error && <p className={styles.feedback} data-tone="error" role="alert"><AlertTriangle size={16} />{error}</p>}
      {toast && <p className={styles.feedback} role="status">{toast}</p>}

      {formOpen && (
        <section className={styles.panel} aria-labelledby="concession-request-title" ref={requestPanel}>
          <div className={styles.panelHeading}>
            <span className={styles.panelIcon}><Pencil size={17} /></span>
            <div><h2 id="concession-request-title">{editingId ? `Edit request CONC-${String(editingId).padStart(4, "0")}` : "New concession request"}</h2><p>Identify the student, set the discount, and choose the fee heads it covers.</p></div>
          </div>

          <div className={styles.config}>
            <div className={styles.fields}>
              <div className={`${concessions.wide} ${concessions.lookupControl}`}>
                <label htmlFor="concession-admission-number">Admission number</label>
                <span className={concessions.lookupField}>
                  <input
                    id="concession-admission-number"
                    onBlur={lookupStudent}
                    onChange={(event) => {
                      setAdmissionNo(event.target.value);
                      setStudent(null);
                      setLookupNote("");
                    }}
                    onKeyDown={(event) => { if (event.key === "Enter") void lookupStudent(); }}
                    placeholder="e.g. EF-2026-0001"
                    value={admissionNo}
                  />
                  <button className="btn secondary" disabled={!admissionNo.trim() || busy} onMouseDown={(event) => event.preventDefault()} onClick={() => void lookupStudent()} type="button">
                    <Search size={14} />Find student
                  </button>
                </span>
                {lookupNote && <small className={concessions.lookupNote} data-found={Boolean(student)} role="status">{lookupNote}</small>}
              </div>
              <label>Discount type
                <select onChange={(event) => setDiscountType(event.target.value)} value={discountType}>
                  <option value="Percent">Percentage</option><option value="Fixed">Fixed amount</option>
                </select>
              </label>
              <label>Discount value
                <span className={styles.increaseField}>
                  <input min="0" step="0.01" onChange={(event) => setDiscountValue(event.target.value)} placeholder={discountType === "Percent" ? "e.g. 25" : "e.g. 1500"} type="number" value={discountValue} />
                  <span>{discountType === "Percent" ? "%" : "PKR"}</span>
                </span>
              </label>
              <label>Effective from
                <input onChange={(event) => setEffectiveFrom(event.target.value)} type="date" value={effectiveFrom} />
              </label>
              <label><span>Expiry <span className={styles.optional}>(optional)</span></span>
                <input onChange={(event) => setEffectiveTo(event.target.value)} type="date" value={effectiveTo} />
              </label>
              <label>Session<input readOnly value={listing?.options.currentSession || ""} /></label>
              <label>Reason<input onChange={(event) => setReason(event.target.value)} placeholder="e.g. Merit scholarship" value={reason} /></label>
              <label className={concessions.wide}><span>Notes <span className={styles.optional}>(optional)</span></span>
                <input onChange={(event) => setNotes(event.target.value)} placeholder="Context for the approver" value={notes} />
              </label>
            </div>

            <div className={styles.scope}>
              <fieldset className={concessions.headPanel}>
                <legend>Eligible fee heads <span>{pickedHeads.length} selected</span></legend>
                <p>{classKey ? `Plan rates for ${classKey}` : "Find a student to see their class’s plan rates."}</p>
                <div className={concessions.headChoices}>
                  {headOptions.map((headName) => {
                    const base = rates[headName];
                    const picked = pickedHeads.includes(headName);
                    return (
                      <label className={concessions.headChoice} data-picked={picked} key={headName}>
                        <input checked={picked} onChange={() => toggleHead(headName)} type="checkbox" aria-label={headName} />
                        <span><b>{headName}</b><small>{base === undefined ? "No plan rate" : `PKR ${money(base)} base`}</small></span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <div className={concessions.estimate}>
                <div className={concessions.estimateHead}>
                  <h3>Estimated monthly impact</h3>
                  <span>At base rates</span>
                </div>
                {previewLines.length ? (
                  <>
                    <dl className={concessions.numbers}>
                      <div><dt>Base fees</dt><dd>PKR {money(previewTotals.base)}</dd></div>
                      <div data-saving="true"><dt>Concession</dt><dd>PKR {money(previewTotals.discount)}</dd></div>
                      <div><dt>Net fees</dt><dd>PKR {money(previewTotals.net)}</dd></div>
                    </dl>
                    <details className={styles.batchDetails}>
                      <summary>View fee-line breakdown</summary>
                      <ul>{previewLines.map((line) => (
                        <li key={line.headName}><b>{line.headName}</b><small>Base {money(line.base)} · Discount {money(line.discount)} · Net {money(line.net)} PKR</small></li>
                      ))}</ul>
                    </details>
                  </>
                ) : <p className={styles.empty}>Select fee heads to estimate the concession.</p>}
                <p className={styles.hint}><ShieldCheck size={15} />Family discounts apply first. For each remaining fee head, the first approved concession takes priority.</p>
              </div>
            </div>
          </div>

          <div className={styles.panelActions}>
            <p className={styles.hint}><BadgeCheck size={16} />Approved concessions apply from their effective date.</p>
            <div className={concessions.formButtons}>
              <button className="btn secondary" disabled={busy} onClick={resetForm} type="button">Cancel</button>
              <button className="btn secondary" disabled={busy || !admissionNo.trim() || !pickedHeads.length || !reason.trim()} onClick={() => save(false)} type="button">Save draft</button>
              <button className="btn primary" disabled={busy || !admissionNo.trim() || !pickedHeads.length || !reason.trim()} onClick={() => save(true)} type="button"><Send size={14} />Save &amp; submit</button>
            </div>
          </div>
        </section>
      )}

      <section className={styles.panel} aria-labelledby="concession-register">
        <div className={styles.panelHeading}>
          <span className={styles.panelIcon}><FileText size={17} /></span>
          <div><h2 id="concession-register">Concession register</h2><p>Review discounts, validity, and approval status.</p></div>
          {listing && <span className={styles.badge} data-tone="blue">{listing.counters.total} requests</span>}
        </div>

        <div className={`${styles.fields} ${concessions.filters}`}>
          <label>Campus<select onChange={(event) => setFilters((current) => ({ ...current, campus: event.target.value }))} value={filters.campus}>
            <option value="">All campuses</option>{listing?.options.campuses.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label>Class<select onChange={(event) => setFilters((current) => ({ ...current, className: event.target.value }))} value={filters.className}>
            <option value="">All classes</option>{listing?.options.classes.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label>Fee head<select onChange={(event) => setFilters((current) => ({ ...current, head: event.target.value }))} value={filters.head}>
            <option value="">All heads</option>{listing?.options.heads.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label>Discount type<select onChange={(event) => setFilters((current) => ({ ...current, discountType: event.target.value }))} value={filters.discountType}>
            <option value="">All types</option><option value="Percent">Percentage</option><option value="Fixed">Fixed</option>
          </select></label>
          <label>Expiry<select onChange={(event) => setFilters((current) => ({ ...current, expiry: event.target.value }))} value={filters.expiry}>
            <option value="">All dates</option>{listing?.options.expiryChoices.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label>Session<select onChange={(event) => setFilters((current) => ({ ...current, session: event.target.value }))} value={filters.session}>
            <option value="">All sessions</option>{listing?.options.sessions.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <button className="btn primary" disabled={loading || busy} onClick={applyFilters} type="button"><Search size={15} />{loading ? "Loading…" : "Apply filters"}</button>
        </div>

        {listing?.rows.length ? (
          <div className={styles.history}>
            {listing.rows.map((row) => (
              <article className={`${styles.batchCard} ${concessions.record}`} key={row.id}>
                <div className={styles.batchHead}>
                  <div><h3>{row.studentName}</h3><p>{[row.admissionNo, row.className, row.campus].filter(Boolean).join(" · ")}</p></div>
                  <span className={styles.badge} data-tone={statusTone(row.derivedStatus)}>{row.derivedStatus}</span>
                </div>
                <dl className={concessions.numbers}>
                  <div><dt>Discount</dt><dd>{row.discountType === "Percent" ? `${row.discountValue}%` : `PKR ${money(row.discountValue)}`}</dd></div>
                  <div data-saving="true"><dt>Estimated relief</dt><dd>PKR {money(row.monthlyValue)}/mo</dd></div>
                  <div><dt>Estimated net fees</dt><dd>PKR {money(row.netTotal)}/mo</dd></div>
                </dl>
                <p className={styles.batchPeriod}>{row.effectiveFrom || "—"} · {row.effectiveTo ? `through ${row.effectiveTo}` : "Open-ended"}</p>
                {Number(row.billedAmount) > 0 && <p>Discount on issued bills: PKR {money(row.billedAmount)}</p>}
                {row.reason && <p>{row.reason}</p>}
                <details className={styles.batchDetails}>
                  <summary>Fee heads and approvals</summary>
                  {row.previewLines.length ? <ul>{row.previewLines.map((line) => (
                    <li key={line.headName}><b>{line.headName}</b><small>{money(line.base)} <ArrowRight size={11} /> {money(line.net)} PKR</small></li>
                  ))}</ul> : <p>{row.heads.map((head) => head.headName).join(", ") || "No fee heads recorded."}</p>}
                  {row.sessionName && <p>Session {row.sessionName}</p>}
                  {row.requestedBy && <p>Requested by {row.requestedBy}{row.createdAt ? ` · ${row.createdAt}` : ""}</p>}
                  {row.approvedBy && <p>Approved by {row.approvedBy} · {row.approvedAt}</p>}
                  {row.decisionReason && <p>Decision: {row.decisionReason}</p>}
                  {row.cancelledBy && <p>Cancelled by {row.cancelledBy} · {row.cancelledAt}</p>}
                  {row.notes && <p>Notes: {row.notes}</p>}
                </details>

                <div className={styles.batchActions}>
                  {row.status === "Draft" && (
                    <>
                      <button className="btn primary" disabled={busy} onClick={() => act("submit", row.id)} type="button"><Send size={13} />Submit</button>
                      <button className="btn secondary" disabled={busy} onClick={() => startEdit(row)} type="button"><Pencil size={13} />Edit</button>
                      {isAdmin && <button className="btn secondary" disabled={busy} onClick={() => act("discard", row.id)} type="button">Discard</button>}
                    </>
                  )}
                  {row.status === "Pending Approval" && (isAdmin ? (
                    <>
                      <button className="btn primary" disabled={busy} onClick={() => act("approve", row.id)} type="button"><UserCheck size={13} />Approve</button>
                      <button className="btn secondary" disabled={busy} onClick={() => { setReasonFor({ id: row.id, kind: "reject" }); setDecisionReason(""); }} type="button"><XCircle size={13} />Reject</button>
                      <button className="btn secondary" disabled={busy} onClick={() => startEdit(row)} type="button"><Pencil size={13} />Edit</button>
                    </>
                  ) : <p className={styles.hint}><ShieldCheck size={13} />Awaiting admin decision.</p>)}
                  {(row.derivedStatus === "Active" || row.derivedStatus === "Scheduled") && isAdmin && (
                    <button className="btn secondary" disabled={busy} onClick={() => { setReasonFor({ id: row.id, kind: "cancel" }); setDecisionReason(""); }} type="button">
                      <Undo2 size={13} />Cancel concession
                    </button>
                  )}
                </div>
                {reasonFor?.id === row.id && (
                  <div className={`${styles.fields} ${concessions.decision}`}>
                    <label>{reasonFor.kind === "reject" ? "Reason for rejection" : "Reason for cancellation"}
                      <input onChange={(event) => setDecisionReason(event.target.value)} value={decisionReason} />
                    </label>
                    <div className={concessions.formButtons}>
                      <button className="btn secondary" disabled={busy || !decisionReason.trim()} onClick={() => {
                        void act(reasonFor.kind, row.id, decisionReason.trim());
                        setReasonFor(null);
                        setDecisionReason("");
                      }} type="button"><CheckCircle2 size={13} />Confirm</button>
                      <button className="btn secondary" onClick={() => setReasonFor(null)} type="button">Back</button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        ) : <p className={styles.empty}>{loading ? "Loading concessions…" : "No concessions match these filters."}</p>}
      </section>
    </section>
  );
}
