"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ClipboardList,
  Download,
  Eye,
  GraduationCap,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import type { PublishedFinalRemark } from "@/lib/final-exam-remarks";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./grades-and-reports-view.module.css";

/**
 * Grades & Reports — published results only, read straight from the rows
 * Test / Exam Management approved. Nothing here writes a mark: a recheck is
 * a request the examiner answers, never an edit.
 */

type Student = { id: number; admissionNo: string; fullName: string; grade: string; section: string };
type ResultRow = {
  key: string; resultType: string; sourceId: number; code: string; name: string; className: string;
  subjectName: string; session: string; term: string; date: string; status: string; withheld: boolean;
};
type SubjectRow = {
  subjectName: string; obtained: number | null; maxMarks: number; passMarks: number; percentage: number | null;
  grade: string; entryStatus: string; result: string; remarks: string; strengths: string; improvements: string;
};
type Detail = {
  student: Student & { rollNumber: string; gender: string; dateOfBirth: string; guardianName: string };
  kind: string;
  meta: { code: string; name: string; className: string; subjectName: string; session: string; term: string; campus: string; date: string; status: string; maxMarks: number; passMarks: number };
  isOfficial: boolean;
  withheld: boolean;
  verificationCode: string;
  rules: { missingResultRule: string; passPolicy: string; roundingPolicy: string; promotionEligibilityPolicy: string } | null;
  subjects: SubjectRow[];
  totals: { obtained: number | null; maxMarks: number; percentage: number | null; grade: string; result: string };
  position: { positionNo: number; of: number; tieNote: string } | null;
  excludedComponents: { name: string; reason: string }[];
  finalRemark?: PublishedFinalRemark | null;
};
type Recheck = {
  id: number; requestNo: string; resultType: string; sourceName: string; subjectName: string; reason: string;
  deadline: string; status: string; examinerNote: string; submittedBy: string; handledBy: string; handledAt: string; createdAt: string;
};

const API = "/api/grades-and-reports";
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

function finalRemarkFields(remark?: PublishedFinalRemark | null) {
  if (!remark) return [];
  return [
    ["Overall progress", remark.overallProgress], ["Final comment", remark.finalComment],
    ["Promotion recommendation", remark.promotionRecommendation === "Not Applicable" ? "" : remark.promotionRecommendation],
    ["Marksheet reference", remark.marksheetRef],
  ].filter(([, value]) => value);
}

function tone(status: string) {
  if (status === "Completed" || status === "Published") return styles.tagGreen;
  if (status === "Rejected" || status === "Withheld") return styles.tagRed;
  return styles.tagAmber;
}

export default function GradesAndReportsView({ page }: { page: PageSpec }) {
  const [options, setOptions] = useState<{ students: Student[]; sessions: string[]; terms: string[] }>({ students: [], sessions: [], terms: [] });
  const [studentId, setStudentId] = useState("");
  const [session, setSession] = useState("");
  const [term, setTerm] = useState("");
  const [resultType, setResultType] = useState("");
  const [results, setResults] = useState<ResultRow[]>([]);
  const [rechecks, setRechecks] = useState<Recheck[]>([]);
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [role, setRole] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);

  /* recheck form */
  const [subject, setSubject] = useState("");
  const [reason, setReason] = useState("");
  const [deadline, setDeadline] = useState("");
  const [formOpen, setFormOpen] = useState(false);

  /* examiner workflow */
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [statuses, setStatuses] = useState<Record<number, string>>({});

  const notify = (text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (studentId) params.set("studentId", studentId);
      if (session) params.set("session", session);
      if (term) params.set("term", term);
      if (resultType) params.set("resultType", resultType);
      const qs = params.toString();
      const res = await fetch(`${API}${qs ? `?${qs}` : ""}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Results could not be loaded.");
      const d = payload as { options: typeof options; results: ResultRow[]; rechecks: Recheck[]; summary: Record<string, number>; userRole: string };
      setOptions(d.options);
      setResults(d.results);
      setRechecks(d.rechecks);
      setSummary(d.summary);
      setRole(d.userRole);
      setError("");
      /* default the hub to the first child so results are never empty-on-arrival */
      if (!studentId && d.options.students.length) setStudentId(String(d.options.students[0].id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Results could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [studentId, session, term, resultType]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openResult = async (r: ResultRow) => {
    setBusy(true);
    try {
      const res = await fetch(`${API}?studentId=${studentId}&resultType=${r.resultType}&sourceId=${r.sourceId}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "The result could not be opened.");
      setDetail(payload as Detail);
      setFormOpen(false);
      setSubject("");
      setReason("");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The result could not be opened.");
    } finally {
      setBusy(false);
    }
  };

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await res.json();
    if (!res.ok) throw new Error((payload as { error?: string }).error || "The action failed.");
    notify((payload as { message?: string }).message || "Done.");
    await load();
  };

  const sourceIdOf = (r: ResultRow) => r.sourceId;
  const activeResult = results.find((r) => detail && r.resultType === detail.kind && r.code === detail.meta.code);

  const submitRecheckFor = async () => {
    if (!detail || !activeResult) return;
    try {
      await post({
        kind: "recheck",
        studentId: Number(studentId),
        resultType: activeResult.resultType,
        sourceId: sourceIdOf(activeResult),
        sourceName: detail.meta.name,
        subjectName: subject || detail.meta.subjectName,
        obtainedMarks: detail.totals.obtained === null ? "—" : `${detail.totals.obtained}/${detail.totals.maxMarks}`,
        reason,
        deadline,
      });
      setFormOpen(false);
      setSubject("");
      setReason("");
    } catch (err) {
      const text = err instanceof Error ? err.message : "The recheck request failed.";
      setError(text);
      notify(text, "bad");
    }
  };

  const actionRecheck = async (id: number) => {
    try {
      await post({ kind: "review", id, status: statuses[id] || "Under Review", note: (notes[id] || "").trim() });
      setNotes((n) => ({ ...n, [id]: "" }));
    } catch (err) {
      const text = err instanceof Error ? err.message : "The examiner action failed.";
      setError(text);
      notify(text, "bad");
    }
  };

  /* Official marksheet: a standalone printable document (no app chrome). */
  const downloadMarksheet = () => {
    if (!detail) return;
    const feedback = finalRemarkFields(detail.finalRemark);
    const rows = detail.subjects
      .map((s) => `<tr><td>${esc(s.subjectName)}</td><td>${s.maxMarks}</td><td>${s.obtained === null ? esc(s.entryStatus) : s.obtained}</td><td>${s.percentage === null ? "—" : `${s.percentage}%`}</td><td>${esc(s.grade)}</td><td>${esc(s.result)}</td></tr>`)
      .join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(detail.meta.name)} — Marksheet</title>
<style>body{font-family:Arial,Helvetica,sans-serif;padding:28px;color:#111}
h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;margin:0 0 14px;font-weight:normal;color:#555}
.meta{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 18px;font-size:12px;margin-bottom:16px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #ccc;padding:7px 9px;text-align:left}
th{background:#0f766e;color:#fff}tr.total td{background:#f1f5f9;font-weight:bold}
.note{font-size:12px;margin-top:14px;line-height:1.6}.verify{font-size:11px;color:#555;margin-top:18px;border-top:1px dashed #bbb;padding-top:8px}
.feedback dd{white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 5px}.feedback dt{font-weight:bold}
.sigs{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:44px;font-size:12px;text-align:center}
.sigs div{border-top:1px solid #333;padding-top:6px}</style></head><body>
<h1>EduFusion School — Official Marksheet</h1>
<h2>${esc(detail.meta.name)} (${esc(detail.meta.code)}) · ${esc(detail.meta.status)} result</h2>
<div class="meta">
<div><b>Student:</b> ${esc(detail.student.fullName)}</div>
<div><b>Admission No:</b> ${esc(detail.student.admissionNo)}</div>
<div><b>Roll No:</b> ${esc(detail.student.rollNumber || "—")}</div>
<div><b>Class / Section:</b> ${esc(detail.meta.className)} / ${esc(detail.student.section)}</div>
<div><b>Session:</b> ${esc(detail.meta.session)}</div>
<div><b>Term:</b> ${esc(detail.meta.term)}</div>
<div><b>Subject / Scope:</b> ${esc(detail.meta.subjectName)}</div>
<div><b>Date:</b> ${esc(detail.meta.date || "—")}</div>
<div><b>Campus:</b> ${esc(detail.meta.campus || "—")}</div>
</div>
<table><thead><tr><th>Subject</th><th>Max Marks</th><th>Obtained</th><th>Percentage</th><th>Grade</th><th>Result</th></tr></thead>
<tbody>${rows}<tr class="total"><td>Total</td><td>${detail.totals.maxMarks}</td><td>${detail.totals.obtained ?? "—"}</td><td>${detail.totals.percentage === null ? "—" : `${detail.totals.percentage}%`}</td><td>${esc(detail.totals.grade)}</td><td>${esc(detail.totals.result)}</td></tr></tbody></table>
${detail.position ? `<div class="note"><b>Position:</b> #${detail.position.positionNo} of ${detail.position.of}${detail.position.tieNote ? ` · ${esc(detail.position.tieNote)}` : ""}</div>` : ""}
${detail.excludedComponents.length ? `<div class="note"><b>Excluded components:</b> ${detail.excludedComponents.map((c) => `${esc(c.name)} (${esc(c.reason)})`).join("; ")}</div>` : ""}
${detail.rules ? `<div class="note"><b>Final result rules:</b> ${esc(detail.rules.passPolicy)} · ${esc(detail.rules.roundingPolicy)} · ${esc(detail.rules.missingResultRule)} · ${esc(detail.rules.promotionEligibilityPolicy)}</div>` : ""}
${feedback.length ? `<section class="note feedback"><b>Final teacher feedback</b><dl>${feedback.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join("")}</dl></section>` : ""}
<div class="sigs"><div>Class Teacher</div><div>Examination Incharge</div><div>Principal</div></div>
<div class="verify">Official result · ${esc(detail.meta.session)} ${esc(detail.meta.term)} · Verification code <b>${esc(detail.verificationCode)}</b> · Generated from the approved Test/Exam result snapshot.</div>
</body></html>`;
    const popup = window.open("", "_blank");
    if (!popup) { setError("Allow pop-ups to download the official marksheet."); return; }
    popup.document.write(html);
    popup.document.close();
    popup.print();
  };

  const feedback = finalRemarkFields(detail?.finalRemark);

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><GraduationCap size={16} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><GraduationCap size={44} /></div><span><Award size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={tabulation.metrics} aria-label="Results summary">
        <div><span><Award size={17} aria-hidden="true" /></span><div><small>Published results</small><strong>{summary.published ?? 0}</strong></div></div>
        <div><span><AlertTriangle size={17} aria-hidden="true" /></span><div><small>Withheld</small><strong>{summary.withheld ?? 0}</strong></div></div>
        <div><span><ClipboardList size={17} aria-hidden="true" /></span><div><small>Recheck requests</small><strong>{rechecks.length}</strong></div></div>
        <div><span><GraduationCap size={17} aria-hidden="true" /></span><div><small>Children in scope</small><strong>{options.students.length}</strong></div></div>
      </div>

      <div className={local.docNote}>
        <ShieldAlert size={15} />
        <span>Published snapshots only — no mark can be edited here. Every row comes from the same approved Test/Exam result snapshot. Draft results never appear, withheld results appear without their numbers, and a recheck only raises a request for the examiner — it never changes a mark.</span>
      </div>

      <section className={styles.panel} id="gr-scope">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Child &amp; result scope</h2>
              <p>Choose the child and the result window — then show the published snapshot.</p>
            </div>
          </div>
          <button className={base.primary} disabled={!studentId || loading} onClick={() => void load()} type="button">
            <Search size={15} /> Show published results
          </button>
        </div>
        <div className={local.scopeGrid}>
          <label className={local.scopeField}>
            <span>Child *</span>
            <select onChange={(e) => { setStudentId(e.target.value); setDetail(null); }} value={studentId}>
              <option value="">Select child…</option>
              {options.students.map((s) => (
                <option key={s.id} value={s.id}>{s.fullName} ({s.admissionNo}) · {s.grade}-{s.section}</option>
              ))}
            </select>
          </label>
          <label className={local.scopeField}>
            <span>Session</span>
            <select onChange={(e) => setSession(e.target.value)} value={session}>
              <option value="">All sessions</option>
              {options.sessions.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className={local.scopeField}>
            <span>Term</span>
            <select onChange={(e) => setTerm(e.target.value)} value={term}>
              <option value="">All terms</option>
              {options.terms.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className={local.scopeField}>
            <span>Result type</span>
            <select onChange={(e) => setResultType(e.target.value)} value={resultType}>
              <option value="">Test / Exam / Final</option>
              <option value="Test">Test result</option>
              <option value="Exam">Exam result</option>
              <option value="Final">Final result</option>
            </select>
          </label>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Published results</h2>
              <p>{summary.published ?? 0} result(s) · {summary.withheld ?? 0} withheld · open one for the official marksheet.</p>
            </div>
          </div>
        </div>
        {loading ? (
          <p className={styles.empty}>Loading published results…</p>
        ) : !results.length ? (
          <p className={styles.empty}>{studentId ? "No published results match this scope yet." : "Select a child to see published results."}</p>
        ) : (
          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead>
                <tr><th>Result</th><th>Type</th><th>Class / Subject</th><th>Session · Term</th><th>Date</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.key} className={activeResult?.key === r.key ? local.active : undefined}>
                    <td><b>{r.name}</b><small>{r.code}</small></td>
                    <td><span className={styles.tag}>{r.resultType.toUpperCase()}</span></td>
                    <td><small>{r.className} · {r.subjectName}</small></td>
                    <td><small>{r.session || "—"} · {r.term || "—"}</small></td>
                    <td><small>{r.date || "—"}</small></td>
                    <td><span className={`${styles.tag} ${r.withheld ? styles.tagRed : styles.tagGreen}`}>{r.withheld ? "WITHHELD" : r.status.toUpperCase()}</span></td>
                    <td>
                      <button className={styles.miniBtn} disabled={!studentId || busy} onClick={() => void openResult(r)} type="button"><Eye size={12} /> View</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {detail ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>03</span>
              <div>
                <h2>{detail.meta.name} — {detail.withheld ? "Result withheld" : "Official marksheet"}</h2>
                <p>{detail.student.fullName} ({detail.student.admissionNo}) · {detail.meta.className} · {detail.meta.session} {detail.meta.term} · {detail.meta.subjectName}</p>
              </div>
            </div>
          </div>

          {detail.withheld ? (
            <div className={styles.notice} role="alert">This result is withheld by the examiner. The marks, grade and position are not published, so they are not shown here.</div>
          ) : null}

          <div className={local.detailActions}>
            <button className={base.primary} disabled={detail.withheld} onClick={downloadMarksheet} type="button"><Download size={15} /> Download official marksheet</button>
            <button className={base.secondary} disabled={detail.withheld} onClick={() => setFormOpen((v) => !v)} type="button"><Send size={15} /> Request recheck</button>
            {detail.position ? <span className={styles.tag}>Position #{detail.position.positionNo} of {detail.position.of}{detail.position.tieNote ? ` · ${detail.position.tieNote}` : ""}</span> : null}
            <span className={styles.tag}>Verification {detail.verificationCode}</span>
          </div>

          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead><tr><th>Subject</th><th>Max</th><th>Obtained</th><th>%</th><th>Grade</th><th>Result</th><th>Remarks</th></tr></thead>
              <tbody>
                {detail.subjects.map((s) => (
                  <tr key={s.subjectName}>
                    <td><b>{s.subjectName}</b></td>
                    <td><small>{s.maxMarks}</small></td>
                    <td><small>{s.obtained === null ? s.entryStatus : s.obtained}</small></td>
                    <td><small>{s.percentage === null ? "—" : `${s.percentage}%`}</small></td>
                    <td><small>{s.grade}</small></td>
                    <td><span className={`${styles.tag} ${s.result === "Pass" ? styles.tagGreen : s.result === "Fail" ? styles.tagRed : styles.tagAmber}`}>{s.result}</span></td>
                    <td><small style={{ whiteSpace: "pre-line" }}>{[s.remarks, s.strengths && "Strengths\n" + s.strengths, s.improvements && "Improvements\n" + s.improvements].filter(Boolean).join("\n\n") || "—"}</small></td>
                  </tr>
                ))}
                <tr className={local.totalRow}>
                  <td><b>Total</b></td>
                  <td><b>{detail.totals.maxMarks}</b></td>
                  <td><b>{detail.totals.obtained ?? "—"}</b></td>
                  <td><b>{detail.totals.percentage === null ? "—" : `${detail.totals.percentage}%`}</b></td>
                  <td><b>{detail.totals.grade}</b></td>
                  <td><b>{detail.totals.result}</b></td>
                  <td><small>{detail.rules ? detail.rules.passPolicy : "—"}</small></td>
                </tr>
              </tbody>
            </table>
          </div>

          {!!feedback.length && (
            <section className={local.feedback} aria-labelledby="final-teacher-feedback">
              <b id="final-teacher-feedback">Final teacher feedback</b>
              <dl>{feedback.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            </section>
          )}

          {detail.excludedComponents.length ? (
            <p className={local.excluded}>
              <b>Excluded components:</b> {detail.excludedComponents.map((c) => `${c.name} — ${c.reason}`).join(" · ")}
            </p>
          ) : null}

          {formOpen ? (
            <div className={local.scopeGrid} style={{ marginTop: 14 }}>
              <label className={local.scopeField}>
                <span>Subject</span>
                <select onChange={(e) => setSubject(e.target.value)} value={subject}>
                  <option value="">{detail.meta.subjectName || "Result-wide recheck"}</option>
                  {detail.subjects.map((s) => <option key={s.subjectName} value={s.subjectName}>{s.subjectName}</option>)}
                </select>
              </label>
              <label className={local.scopeField}>
                <span>Reason *</span>
                <textarea onChange={(e) => setReason(e.target.value)} rows={2} value={reason} />
              </label>
              <label className={local.scopeField}>
                <span>Recheck deadline *</span>
                <input onChange={(e) => setDeadline(e.target.value)} type="date" value={deadline} />
              </label>
              <div className={local.detailActions} style={{ alignSelf: "end", marginBottom: 0 }}>
                <button className={base.primary} disabled={!reason.trim() || !deadline || busy} onClick={() => void submitRecheckFor()} type="button">Submit request</button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>04</span>
            <div>
              <h2>Recheck requests</h2>
              <p>{rechecks.length} request(s) · examiner workflow — marks are never edited from this screen.</p>
            </div>
          </div>
        </div>
        {loading ? (
          <p className={styles.empty}>Loading recheck requests…</p>
        ) : !rechecks.length ? (
          <p className={styles.empty}>No recheck requests yet.</p>
        ) : (
          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead>
                <tr><th>Request</th><th>Result</th><th>Subject</th><th>Reason</th><th>Deadline</th><th>Status</th><th>Examiner note</th>{role === "admin" ? <th>Examiner action</th> : null}</tr>
              </thead>
              <tbody>
                {rechecks.map((r) => (
                  <tr key={r.id}>
                    <td><b>{r.requestNo}</b><small>{r.submittedBy} · {r.createdAt}</small></td>
                    <td><small>{r.resultType} · {r.sourceName}</small></td>
                    <td><small>{r.subjectName || "—"}</small></td>
                    <td><small>{r.reason}</small></td>
                    <td><small>{r.deadline}</small></td>
                    <td><span className={`${styles.tag} ${tone(r.status)}`}>{r.status.toUpperCase()}</span></td>
                    <td><small>{r.examinerNote ? `${r.examinerNote}${r.handledBy ? ` — ${r.handledBy}` : ""}` : "—"}</small></td>
                    {role === "admin" ? (
                      <td>
                        <div className={local.rowActions}>
                          <input
                            onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))}
                            placeholder="Examiner note"
                            value={notes[r.id] ?? ""}
                          />
                          <select onChange={(e) => setStatuses((s) => ({ ...s, [r.id]: e.target.value }))} value={statuses[r.id] ?? "Under Review"}>
                            <option value="Under Review">Under Review</option>
                            <option value="Completed">Completed</option>
                            <option value="Rejected">Rejected</option>
                          </select>
                          <button
                            className={styles.miniBtn}
                            disabled={["Completed", "Rejected"].includes(r.status) || busy || !(notes[r.id] ?? "").trim()}
                            onClick={() => void actionRecheck(r.id)}
                            type="button"
                          >
                            Apply
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
