"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronRight,
  Crown,
  Medal,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Send,
  Trophy,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-position-holders-view.module.css";

/**
 * Exam Management > Position Holders (For Particular Exam).
 * approved exam select > eligibility/tie/absent rules preview >
 * calculate rank (deterministic, ties explained) > coordinator/admin
 * approve > publish with results. Withheld or incomplete students are
 * separately listed with reasons — never ranked silently.
 *
 * Layout uses the shared marks-result console (.cmr-*) with a ranking
 * flavour (.cmr-rank): podium preview, policy cards and an audit trail.
 */

type Exam = { id: number; examNo: string; name: string; examType: string; className: string; sectionNames: string; subjectName: string; maxMarks: number; passMarks: number; assessmentDate: string; status: string; coordinator: string };
type PreviewRow = { positionNo: number | null; studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; obtained: number | null; percentage: number | null; tieNote: string; eligible: boolean; reason: string };
type Holder = { id: number; examId: number; positionNo: number; studentId: number; admissionNo: string; fullName: string; section: string; rollNumber: string; obtained: number | null; percentage: number | null; tieNote: string; status: string; version: number; eligibilityRule: string; tiePolicy: string; specialRule: string; eligibleCount: number; excludedCount: number; approvedBy: string; approvedAt: string; publishedAt: string };
type Run = { examId: number; examName: string; className: string; subjectName: string; version: number; status: string; positions: number; excludedCount: number; eligibleCount: number; approvedBy: string; approvedAt: string; publishedAt: string; createdBy: string };
type Rules = { eligibilityRule: string; tiePolicy: string; specialTreatment: string; topCount: number };
type AuditEvent = { event: string; actor: string; note: string; createdAt: string };

const ELIGIBILITY = ["All entered students", "Passing students only"];
const TIE = ["Equal rank (1-1-3)", "Tie-breaker: roll number"];
const SPECIAL = ["Exclude absent & exempt", "Absent shown last (no rank)"];
const STEPS = ["Exam", "Policy", "Preview", "Approve & publish"];

const statusTone = (status: string) =>
  status === "Published" ? "green" : status === "Approved" ? "teal" : status === "Draft" ? "amber" : "gray";

export default function ExamPositionHoldersView({ page }: { page: PageSpec }) {
  const [exams, setExams] = useState<Exam[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [summary, setSummary] = useState({ drafts: 0, approved: 0, published: 0, exams: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);

  const [examId, setExamId] = useState("");
  const [detail, setDetail] = useState<{ exam: Exam; holders: Holder[]; rules: Rules | null; events: AuditEvent[]; canApprove: boolean } | null>(null);
  const [rules, setRules] = useState<Rules>({ eligibilityRule: ELIGIBILITY[0], tiePolicy: TIE[0], specialTreatment: SPECIAL[0], topCount: 3 });
  const [preview, setPreview] = useState<{ eligible: PreviewRow[]; excluded: { fullName: string; reason: string }[]; eligibleCount: number; excludedCount: number; topCount: number } | null>(null);
  const [busy, setBusy] = useState(false);

  /* one toast at a time — a previous timer must not wipe a newer message,
     and nothing may fire after the page is left */
  const toastTimer = useRef<number | null>(null);
  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 14000);
  }, []);
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  /* Changing a policy rule invalidates any preview already on screen — the
     old numbers must never be mistaken for the current configuration. */
  const changeRule = useCallback(<K extends keyof Rules>(key: K, value: Rules[K]) => {
    setRules((r) => ({ ...r, [key]: value }));
    setPreview(null);
  }, []);

  /* top-N steps through a FUNCTIONAL update: two quick clicks in the same
     frame would otherwise both read the old value and collapse into one. */
  const bumpTop = useCallback((delta: number) => {
    setRules((r) => ({ ...r, topCount: Math.min(10, Math.max(1, r.topCount + delta)) }));
    setPreview(null);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/exam-management/position-holders/for-particular-exam", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Exams could not be loaded.");
      const data = payload as {
        exams: Exam[];
        runs: Run[];
        summary: { drafts: number; approved: number; published: number; exams: number };
      };
      setExams(data.exams);
      setRuns(data.runs);
      setSummary(data.summary);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Exams could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openDetail = useCallback(async (id: string) => {
    setPreview(null);
    if (!id) {
      setDetail(null);
      return;
    }
    try {
      const response = await fetch(`/api/exam-management/position-holders/for-particular-exam?examId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The exam could not be loaded.");
      const data = payload as NonNullable<typeof detail>;
      setDetail(data);
      if (data.rules) {
        setRules({
          eligibilityRule: data.rules.eligibilityRule || ELIGIBILITY[0],
          tiePolicy: data.rules.tiePolicy || TIE[0],
          specialTreatment: data.rules.specialTreatment || SPECIAL[0],
          topCount: data.rules.topCount || 3,
        });
      } else {
        setRules({ eligibilityRule: ELIGIBILITY[0], tiePolicy: TIE[0], specialTreatment: SPECIAL[0], topCount: 3 });
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "The exam could not be loaded.", "bad");
    }
  }, [notify]);

  const refreshAll = useCallback(async () => {
    await load();
    if (examId) await openDetail(examId);
  }, [examId, load, openDetail]);

  const act = async (kind: string) => {
    if (!examId) return notify("Select an exam first.", "bad");
    setBusy(true);
    try {
      const response = await fetch("/api/exam-management/position-holders/for-particular-exam", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, examId: Number(examId), rules }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      if (kind === "preview") {
        setPreview((payload as { preview: NonNullable<typeof preview> }).preview);
      } else {
        notify((payload as { message?: string }).message || "Done.");
        await load();
        await openDetail(examId);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const latestHolders = useMemo(() => {
    if (!detail || !detail.holders.length) return [];
    const version = Math.max(...detail.holders.map((h) => h.version));
    return detail.holders.filter((h) => h.version === version);
  }, [detail]);

  const latestRun = latestHolders[0];
  const versions = useMemo(() => (detail ? Array.from(new Set(detail.holders.map((h) => h.version))).sort((a, b) => b - a) : []), [detail]);
  /* The preview podium mirrors exactly what "Calculate rank" would persist —
     a top-2 run must not advertise a third card that will never be saved. */
  const podiumCount = preview ? Math.min(3, preview.topCount, preview.eligible.length) : 0;
  const podium = preview?.eligible.slice(0, podiumCount) ?? [];
  const rankedRest = preview?.eligible.slice(podiumCount) ?? [];
  const flowStep = !detail
    ? 0
    : latestRun?.status === "Published" || latestRun?.status === "Approved"
      ? 3
      : preview
        ? 2
        : 1;

  const podiumStyle = (index: number) => (index === 0 ? "cmr-podium-1" : index === 1 ? "cmr-podium-2" : "cmr-podium-3");

  /* Print only the published board: toggle the shared print-scoping classes
     around window.print() so the sidebar, hero and workflow never reach paper. */
  const printBoard = () => {
    const area = document.getElementById("exam-positions-print-area");
    if (!area) return;
    area.classList.add("print-area");
    document.body.classList.add("printing");
    const cleanup = () => {
      document.body.classList.remove("printing");
      area.classList.remove("print-area");
    };
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
    // Safety net for engines that skip afterprint.
    window.setTimeout(cleanup, 4000);
  };

  return (
    <section className={`dpv-page cmr-page cmr-rank ${styles.page}`}>
      {/* ---------------------------------------------------------- hero */}
      <div className="cmr-hero">
        <div className="cmr-hero-orb cmr-hero-orb-a" />
        <div className="cmr-hero-orb cmr-hero-orb-b" />
        <div className="cmr-hero-inner">
          <div className="cmr-hero-copy">
            <p className="cmr-hero-eyebrow">
              <span className="cmr-pulse" />
              {page.module}
            </p>
            <h1>{page.title}</h1>
            <p className="cmr-hero-sub">{page.subtitle}</p>
            <div className="cmr-hero-actions">
              <button className="cmr-btn cmr-btn-light" disabled={loading} onClick={() => void refreshAll()} type="button">
                <RefreshCw size={15} className={loading ? "cmr-spin" : ""} />
                Refresh data
              </button>
              <button
                className="cmr-btn cmr-btn-ghost"
                onClick={() => document.getElementById("cmr-rank-exams")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                type="button"
              >
                Choose an exam
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
          <div className="cmr-hero-stats">
            {[
              { label: "Rankable exams", value: summary.exams, tone: "teal", icon: Trophy },
              { label: "Draft runs", value: summary.drafts, tone: "amber", icon: Save },
              { label: "Approved", value: summary.approved, tone: "violet", icon: CheckCircle2 },
              { label: "Published", value: summary.published, tone: "green", icon: Award },
            ].map((s) => (
              <div className={`cmr-stat cmr-stat-${s.tone}`} key={s.label}>
                <s.icon size={16} />
                <b>{s.value}</b>
                <small>{s.label}</small>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------ flow strip */}
      <ol className="cmr-flow">
        {STEPS.map((label, i) => (
          <li className={i === flowStep ? "cmr-flow-active" : i < flowStep ? "cmr-flow-done" : ""} key={label}>
            <span className="cmr-flow-num">{i < flowStep ? "✓" : i + 1}</span>
            <span className="cmr-flow-label">{label}</span>
          </li>
        ))}
      </ol>

      {error ? (
        <div className="form-message error cmr-flash" role="alert">
          <AlertTriangle size={15} />
          {error}
        </div>
      ) : null}
      {toast ? (
        <div className={`form-message ${toast.tone === "bad" ? "error" : "saved"} cmr-flash`} role="status">
          {toast.tone === "bad" ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
          <span>{toast.text}</span>
          <button className="cmr-flash-x" onClick={() => setToast(null)} type="button" aria-label="Dismiss">
            ×
          </button>
        </div>
      ) : null}

      {/* ------------------------------------------------------ rules note */}
      <div className="cmr-note">
        <AlertTriangle size={17} />
        <div>
          <b>Ranking rules.</b>
          <small>
            Ranks are calculated only on Approved / Published / Locked exams. Ties follow the configured policy — equal rank
            (1-1-3) or a declared tie-breaker recorded in the tie note. There is no hidden manual preference: ordering is
            deterministic and every exclusion shows its reason. Withheld or incomplete students are separately listed, never
            ranked.
          </small>
        </div>
      </div>

      {/* ---------------------------------------------------- step 1: exams */}
      <section className="cmr-panel" id="cmr-rank-exams">
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step">01</span>
            <div>
              <h2>Select approved exam</h2>
              <p>Only Approved, Published or Locked exams are rankable.</p>
            </div>
          </div>
          <div className="cmr-panel-chips">
            <span className="cmr-chip cmr-chip-teal">Rankable exams<b>{summary.exams}</b></span>
            <span className="cmr-chip cmr-chip-violet">Drafts<b>{summary.drafts}</b></span>
            <span className="cmr-chip cmr-chip-green">Published<b>{summary.published}</b></span>
          </div>
        </div>

        {exams.length ? (
          <div className="cmr-scheme-grid">
            {exams.map((e) => {
              const active = examId === String(e.id);
              return (
                <button
                  className={`cmr-scheme${active ? " cmr-scheme-active" : ""}`}
                  key={e.id}
                  onClick={() => {
                    const id = String(e.id);
                    setExamId(id);
                    void openDetail(id);
                  }}
                  type="button"
                >
                  <span className="cmr-scheme-top">
                    <span className="cmr-scheme-badge">{e.examNo}</span>
                    <span className={`cmr-chip cmr-chip-${statusTone(e.status)}`}>{e.status}</span>
                  </span>
                  <b className="cmr-scheme-name">{e.name}</b>
                  <span className="cmr-scheme-meta">
                    <span>
                      <Users size={12} /> {e.className} ({e.sectionNames}) · {e.subjectName}
                    </span>
                    <span>
                      <Medal size={12} /> Max {e.maxMarks} · Pass {e.passMarks}
                    </span>
                    <span>
                      <Trophy size={12} /> {e.assessmentDate} · coordinator {e.coordinator || "—"}
                    </span>
                  </span>
                  <span className="cmr-scheme-cta">
                    {active ? "Policy loaded" : "Open exam"}
                    <ChevronRight size={14} />
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="cmr-empty">
            {loading ? "Loading exams…" : "No approved exams ready for ranking — approve an exam in Exam List first."}
          </div>
        )}
      </section>

      {/* --------------------------------------- step 2: policy + step 3: preview */}
      {detail ? (
        <section className="cmr-panel">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">02</span>
              <div>
                <h2>{detail.exam.name} — ranking policy</h2>
                <p>
                  {detail.exam.className} ({detail.exam.sectionNames}) · {detail.exam.subjectName} · max {detail.exam.maxMarks} ·
                  pass {detail.exam.passMarks}
                </p>
              </div>
            </div>
            <div className="cmr-panel-chips">
              <span className="cmr-chip cmr-chip-gray">Latest run<b>{latestRun ? `v${latestRun.version} · ${latestRun.status}` : "none"}</b></span>
              <span className="cmr-chip cmr-chip-teal">Eligible<b>{latestRun?.eligibleCount ?? 0}</b></span>
              <span className="cmr-chip cmr-chip-red">Separately listed<b>{latestRun?.excludedCount ?? 0}</b></span>
            </div>
          </div>

          <div className="cmr-policies">
            <div className="cmr-policy">
              <span className="cmr-policy-label">Eligibility rule</span>
              <div className="cmr-segmented cmr-segmented-stack" role="radiogroup" aria-label="Eligibility rule">
                {ELIGIBILITY.map((o) => (
                  <button
                    aria-checked={rules.eligibilityRule === o}
                    className={rules.eligibilityRule === o ? "on" : ""}
                    key={o}
                    onClick={() => changeRule("eligibilityRule", o)}
                    role="radio"
                    type="button"
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>

            <div className="cmr-policy">
              <span className="cmr-policy-label">Tie policy</span>
              <div className="cmr-segmented cmr-segmented-stack" role="radiogroup" aria-label="Tie policy">
                {TIE.map((o) => (
                  <button
                    aria-checked={rules.tiePolicy === o}
                    className={rules.tiePolicy === o ? "on" : ""}
                    key={o}
                    onClick={() => changeRule("tiePolicy", o)}
                    role="radio"
                    type="button"
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>

            <div className="cmr-policy">
              <span className="cmr-policy-label">Absent / exempt treatment</span>
              <div className="cmr-segmented cmr-segmented-stack" role="radiogroup" aria-label="Absent and exempt treatment">
                {SPECIAL.map((o) => (
                  <button
                    aria-checked={rules.specialTreatment === o}
                    className={rules.specialTreatment === o ? "on" : ""}
                    key={o}
                    onClick={() => changeRule("specialTreatment", o)}
                    role="radio"
                    type="button"
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>

            <div className="cmr-policy cmr-policy-count">
              <span className="cmr-policy-label">Positions (top N)</span>
              <div className="cmr-stepper">
                <button
                  aria-label="Fewer positions"
                  disabled={busy || rules.topCount <= 1}
                  onClick={() => bumpTop(-1)}
                  type="button"
                >
                  <Minus size={14} />
                </button>
                <b>{rules.topCount}</b>
                <button
                  aria-label="More positions"
                  disabled={busy || rules.topCount >= 10}
                  onClick={() => bumpTop(1)}
                  type="button"
                >
                  <Plus size={14} />
                </button>
              </div>
              <small className="cmr-policy-hint">1–10 positions are saved per run.</small>
            </div>
          </div>

          <div className="cmr-sendrow">
            <button className="cmr-btn cmr-btn-ghost" disabled={busy} onClick={() => void act("preview")} type="button">
              <Users size={15} />
              Preview with these rules
            </button>
            <button className="cmr-btn cmr-btn-primary" disabled={busy} onClick={() => void act("calculate")} type="button">
              <Save size={15} />
              Calculate rank
            </button>
            {latestRun?.status === "Draft" && detail.canApprove ? (
              <button className="cmr-btn cmr-btn-primary" disabled={busy} onClick={() => void act("approve")} type="button">
                <CheckCircle2 size={15} />
                Coordinator approve
              </button>
            ) : null}
            {latestRun?.status === "Approved" ? (
              <button className="cmr-btn cmr-btn-primary" disabled={busy || !detail.canApprove} onClick={() => void act("publish")} type="button">
                <Send size={15} />
                Publish with results
              </button>
            ) : null}
          </div>

          {/* podium + ranked list + separately listed */}
          {preview ? (
            <div className="cmr-rank-result">
              {podium.length ? (
                <div className="cmr-podium">
                  {podium.map((r, i) => (
                    <div className={`cmr-podium-card ${podiumStyle(i)}`} key={r.studentId}>
                      <span className="cmr-podium-pos">
                        {i === 0 ? <Crown size={18} /> : i === 1 ? <Medal size={18} /> : <Award size={18} />}
                        #{r.positionNo}
                      </span>
                      <b>{r.fullName}</b>
                      <small>
                        {r.obtained} / {detail.exam.maxMarks} · {r.percentage}%
                      </small>
                      <small className="cmr-podium-tie">{r.tieNote || "—"}</small>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="cmr-panel-chips cmr-rank-chips">
                <span className="cmr-chip cmr-chip-teal">Eligible<b>{preview.eligibleCount}</b></span>
                <span className="cmr-chip cmr-chip-red">Withheld / incomplete / excluded<b>{preview.excludedCount}</b></span>
                <span className="cmr-chip cmr-chip-violet">Positions to save<b>{preview.topCount}</b></span>
              </div>

              <div className="cmr-split">
                <div className="cmr-card">
                  <div className="cmr-card-head">
                    <h3>Ranked students</h3>
                    <small className="cmr-muted">deterministic order — every tie carries its reason</small>
                  </div>
                  <div className="cmr-table-wrap">
                    <table className="cmr-table">
                      <thead>
                        <tr>
                          <th>Position</th>
                          <th>Student</th>
                          <th>Obtained</th>
                          <th>%</th>
                          <th>Tie note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...podium, ...rankedRest].map((r) => (
                          <tr key={r.studentId}>
                            <td>
                              <span className="cmr-pos">{r.positionNo}</span>
                            </td>
                            <td>
                              <b>{r.fullName}</b>
                              <small>
                                {r.admissionNo} · {r.rollNumber || "—"} · {r.section}
                              </small>
                            </td>
                            <td>
                              {r.obtained} / {detail.exam.maxMarks}
                            </td>
                            <td>{r.percentage}%</td>
                            <td>
                              <small>{r.tieNote || "—"}</small>
                            </td>
                          </tr>
                        ))}
                        {!preview.eligible.length ? (
                          <tr>
                            <td className="cmr-empty" colSpan={5}>
                              No eligible students for these rules.
                            </td>
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="cmr-card">
                  <div className="cmr-card-head">
                    <h3>Separately listed — never ranked</h3>
                    <small className="cmr-muted">withheld, incomplete, absent, exempt or below pass</small>
                  </div>
                  <ul className="cmr-excluded">
                    {preview.excluded.map((x, i) => (
                      <li key={`${x.fullName}${i}`}>
                        <b>{x.fullName}</b>
                        <span className="cmr-chip cmr-chip-red">{x.reason}</span>
                      </li>
                    ))}
                    {!preview.excluded.length ? <li className="cmr-empty">Nobody excluded — the whole roster is eligible.</li> : null}
                  </ul>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* --------------------------------------------- step 4: rank run versions */}
      {detail ? (
        <section className="cmr-panel">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">03</span>
              <div>
                <h2>Rank runs (top N snapshots)</h2>
                <p>{versions.length ? `versions: ${versions.join(", ")}` : "No version calculated yet."}</p>
              </div>
            </div>
          </div>

          <div className="cmr-table-wrap">
            <table className="cmr-table">
              <thead>
                <tr>
                  <th>Ver</th>
                  <th>Pos</th>
                  <th>Student</th>
                  <th>Obtained / %</th>
                  <th>Tie note</th>
                  <th>Status</th>
                  <th>Approved / Published</th>
                </tr>
              </thead>
              <tbody>
                {detail.holders.length ? (
                  detail.holders.map((h) => (
                    <tr key={h.id}>
                      <td>
                        <span className="cmr-chip cmr-chip-gray">v{h.version}</span>
                      </td>
                      <td>
                        <span className="cmr-pos">{h.positionNo}</span>
                      </td>
                      <td>
                        <b>{h.fullName}</b>
                        <small>
                          {h.admissionNo} · {h.section} · roll {h.rollNumber || "—"}
                        </small>
                      </td>
                      <td>
                        <small>
                          {h.obtained} / {detail.exam.maxMarks} · {h.percentage}%
                        </small>
                      </td>
                      <td>
                        <small>{h.tieNote || "—"}</small>
                      </td>
                      <td>
                        <span className={`cmr-chip cmr-chip-${statusTone(h.status)}`}>{h.status.toUpperCase()}</span>
                      </td>
                      <td>
                        <small>
                          {h.approvedBy ? `${h.approvedBy} · ${h.approvedAt}` : "—"}
                          {h.publishedAt ? ` → pub ${h.publishedAt}` : ""}
                        </small>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td className="cmr-empty" colSpan={7}>
                      No ranks calculated for this exam yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ------------------------------------------------------ all rank runs */}
      <section className="cmr-panel">
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step">04</span>
            <div>
              <h2>All rank runs</h2>
              <p>Every calculated version across exams, with its lifecycle state.</p>
            </div>
          </div>
        </div>
        <div className="cmr-table-wrap">
          <table className="cmr-table">
            <thead>
              <tr>
                <th>Exam</th>
                <th>Ver</th>
                <th>Status</th>
                <th>Positions</th>
                <th>Published</th>
              </tr>
            </thead>
            <tbody>
              {runs.length ? (
                runs.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <b>{r.examName}</b>
                      <small>
                        {r.className} · {r.subjectName}
                      </small>
                    </td>
                    <td>
                      <span className="cmr-chip cmr-chip-gray">v{r.version}</span>
                    </td>
                    <td>
                      <span className={`cmr-chip cmr-chip-${statusTone(r.status)}`}>{r.status.toUpperCase()}</span>
                    </td>
                    <td>
                      <small>
                        {r.positions} of {r.eligibleCount} · separately listed {r.excludedCount}
                      </small>
                    </td>
                    <td>
                      <small>{r.publishedAt || "—"}</small>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td className="cmr-empty" colSpan={5}>
                    No position runs yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ------------------------------------------------- audit trail */}
      {detail && detail.events.length ? (
        <section className="cmr-panel">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">05</span>
              <div>
                <h2>Audit trail</h2>
                <p>Every ranking decision is recorded with actor and reason.</p>
              </div>
            </div>
          </div>
          <ul className="cmr-timeline">
            {detail.events.map((ev, i) => (
              <li key={i}>
                <span className="cmr-timeline-dot" />
                <div>
                  <b>{ev.event}</b>
                  <small>
                    {ev.actor} · {ev.createdAt}
                  </small>
                  <small className="cmr-timeline-note">{ev.note}</small>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* ------------------------------------------- published printable board */}
      {detail && latestRun?.status === "Published" ? (
        <section className="cmr-panel cmr-panel-drawer" id="exam-positions-print-area">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">06</span>
              <div>
                <h2>
                  Published positions — {detail.exam.name} (v{latestRun.version})
                </h2>
                <p>Approved by {latestRun.approvedBy} on {latestRun.approvedAt}</p>
              </div>
            </div>
            <button className="cmr-btn cmr-btn-ghost no-print" disabled={busy} onClick={printBoard} type="button">
              <Printer size={14} />
              Print board
            </button>
          </div>

          <div className="cmr-callout">
            <b>PUBLISHED WITH RESULTS — approved by {latestRun.approvedBy} on {latestRun.approvedAt}.</b>
            <small>
              {" "}
              {latestRun.tiePolicy} · {latestRun.specialRule} · {latestRun.eligibilityRule}
            </small>
          </div>

          {latestHolders.length ? (
            <div className="cmr-podium">
              {latestHolders.slice(0, 3).map((h, i) => (
                <div className={`cmr-podium-card ${podiumStyle(i)}`} key={h.id}>
                  <span className="cmr-podium-pos">
                    {i === 0 ? <Crown size={18} /> : i === 1 ? <Medal size={18} /> : <Award size={18} />}
                    #{h.positionNo}
                  </span>
                  <b>{h.fullName}</b>
                  <small>
                    {h.obtained} / {detail.exam.maxMarks} · {h.percentage}%
                  </small>
                  <small className="cmr-podium-tie">{h.tieNote || "—"}</small>
                </div>
              ))}
            </div>
          ) : null}

          <div className="cmr-table-wrap">
            <table className="cmr-table">
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Student</th>
                  <th>Obtained / %</th>
                  <th>Tie note</th>
                </tr>
              </thead>
              <tbody>
                {latestHolders.map((h) => (
                  <tr key={h.id}>
                    <td>
                      <span className="cmr-pos">{h.positionNo}</span>
                    </td>
                    <td>
                      {h.fullName} <small>{h.admissionNo}</small>
                    </td>
                    <td>
                      {h.obtained} / {detail.exam.maxMarks} · {h.percentage}%
                    </td>
                    <td>
                      <small>{h.tieNote || "—"}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </section>
  );
}
