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
import styles from "./exam-final-position-holders-view.module.css";

/**
 * Exam Management > Position Holders (For Final Result).
 *
 * approved final scheme > final weighted % rank (class-wide or
 * section-wise, shown in the heading) > ties/exclusions verify >
 * principal approve > publish with results. Ranking base is always the
 * scheme's weighted % — raw marks are never compared across exams.
 *
 * Layout reuses the shared marks-result console (.cmr-*) with a
 * final-result flavour (.cmr-final): podium preview, policy cards,
 * audit trail and a printable published board.
 */

type Scheme = { id: number; schemeNo: string; name: string; className: string; term: string; campus: string; status: string; version: number };
type PreviewRow = { positionNo: number | null; studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; finalPercentage: number | null; grade: string; tieNote: string; eligible: boolean; reason: string; examsEntered: number; examsTotal: number };
type Holder = { id: number; schemeId: number; rankScope: string; positionNo: number; studentId: number; admissionNo: string; fullName: string; section: string; rollNumber: string; finalPercentage: number | null; grade: string; examsEntered: number; examsTotal: number; tieNote: string; status: string; version: number; eligibilityRule: string; tiePolicy: string; eligibleCount: number; excludedCount: number; approvedBy: string; approvedAt: string; publishedAt: string };
type Run = { schemeId: number; schemeName: string; className: string; term: string; rankScope: string; version: number; status: string; positions: number; eligibleCount: number; excludedCount: number; approvedBy: string; publishedAt: string };
type Rules = { eligibilityRule: string; tiePolicy: string; rankScope: string; topCount: number };
type AuditEvent = { event: string; actor: string; note: string; createdAt: string };

const ELIGIBILITY = ["All computed students", "Passing results only"];
const TIE = ["Equal rank (1-1-3)", "Tie-breaker: roll number"];
const SCOPE = ["Class-wide", "Section-wise"];
const STEPS = ["Scheme", "Rules", "Verify", "Approve & publish"];

const statusTone = (status: string) =>
  status === "Published" ? "green" : status === "Approved" ? "teal" : status === "Draft" ? "amber" : "gray";

const DEFAULT_RULES: Rules = { eligibilityRule: ELIGIBILITY[0], tiePolicy: TIE[0], rankScope: SCOPE[0], topCount: 3 };

export default function ExamFinalPositionHoldersView({ page }: { page: PageSpec }) {
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [summary, setSummary] = useState({ drafts: 0, approved: 0, published: 0, schemes: 0 });
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);

  const [schemeId, setSchemeId] = useState("");
  const [detail, setDetail] = useState<{ scheme: Scheme; holders: Holder[]; rules: Rules | null; events: AuditEvent[]; userRole?: string } | null>(null);
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES);
  const [preview, setPreview] = useState<{ eligible: PreviewRow[]; excluded: { fullName: string; reason: string }[]; eligibleCount: number; excludedCount: number; topCount: number; rankScope: string } | null>(null);
  const [busy, setBusy] = useState(false);

  /* one toast at a time — an older timer must never wipe a newer message,
     and nothing may fire after the page is left */
  const toastTimer = useRef<number | null>(null);
  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 14000);
  }, []);
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  /* Changing a rule invalidates any preview already on screen — old numbers
     must never be mistaken for the current configuration. */
  const changeRule = useCallback(<K extends keyof Rules>(key: K, value: Rules[K]) => {
    setRules((r) => ({ ...r, [key]: value }));
    setPreview(null);
  }, []);

  /* top-N must step through a FUNCTIONAL update — two quick clicks in the
     same frame would otherwise both read the old value and collapse into
     a single step (and the bound check would never re-evaluate). */
  const bumpTop = useCallback((delta: number) => {
    setRules((r) => ({ ...r, topCount: Math.min(10, Math.max(1, r.topCount + delta)) }));
    setPreview(null);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/exam-management/position-holders/for-final-result", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Schemes could not be loaded.");
      const data = payload as { schemes: Scheme[]; runs: Run[]; summary: typeof summary; userRole: string };
      setSchemes(data.schemes);
      setRuns(data.runs);
      setSummary(data.summary);
      setIsAdmin(data.userRole === "admin");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Schemes could not be loaded.");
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
      const response = await fetch(`/api/exam-management/position-holders/for-final-result?schemeId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The scheme could not be loaded.");
      const data = payload as NonNullable<typeof detail>;
      setDetail(data);
      if (data.userRole) setIsAdmin(data.userRole === "admin");
      setRules(data.rules
        ? {
            eligibilityRule: data.rules.eligibilityRule || ELIGIBILITY[0],
            tiePolicy: data.rules.tiePolicy || TIE[0],
            rankScope: data.rules.rankScope || SCOPE[0],
            topCount: data.rules.topCount || 3,
          }
        : { ...DEFAULT_RULES });
    } catch (err) {
      notify(err instanceof Error ? err.message : "The scheme could not be loaded.", "bad");
    }
  }, [notify]);

  const refreshAll = useCallback(async () => {
    await load();
    if (schemeId) await openDetail(schemeId);
  }, [schemeId, load, openDetail]);

  const act = async (kind: string) => {
    if (!schemeId) return notify("Select a scheme first.", "bad");
    setBusy(true);
    try {
      const response = await fetch("/api/exam-management/position-holders/for-final-result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, schemeId: Number(schemeId), rules }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      if (kind === "preview") {
        setPreview((payload as { preview: NonNullable<typeof preview> }).preview);
      } else {
        notify((payload as { message?: string }).message || "Done.");
        await load();
        await openDetail(schemeId);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const latestRun = detail?.holders[0];
  const versions = useMemo(
    () => (detail ? Array.from(new Set(detail.holders.map((h) => h.version))).sort((a, b) => b - a) : []),
    [detail],
  );
  /* heading scope: the latest run's stored scope wins, else the configured one */
  const headingScope = latestRun?.rankScope || (detail ? rules.rankScope : "");
  /* podium must mirror exactly what "Calculate rank" would persist */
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

  /* Print only the published board: scope the shared print classes around
     window.print() so the shell, hero and workflow never reach paper. */
  const printBoard = () => {
    const area = document.getElementById("exam-final-positions-print-area");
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
    <section className={`dpv-page cmr-page cmr-final ${styles.page}`}>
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
            <h1>
              {page.title}
              {headingScope ? <span className="cmr-chip cmr-chip-teal cmr-hero-scope">{headingScope}</span> : null}
            </h1>
            <p className="cmr-hero-sub">{page.subtitle}</p>
            <div className="cmr-hero-actions">
              <button className="cmr-btn cmr-btn-light" disabled={loading} onClick={() => void refreshAll()} type="button">
                <RefreshCw size={15} className={loading ? "cmr-spin" : ""} />
                Refresh data
              </button>
              <button
                className="cmr-btn cmr-btn-ghost"
                onClick={() => document.getElementById("cmr-final-schemes")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                type="button"
              >
                Choose a scheme
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
          <div className="cmr-hero-stats">
            {[
              { label: "Rankable schemes", value: summary.schemes, tone: "teal", icon: Trophy },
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
        <Award size={17} />
        <div>
          <b>Ranking rules.</b>
          <small>
            Ranks are calculated only on Approved / Published final schemes, strictly on the final weighted % — raw marks are
            never compared across exams. Rank scope (class-wide or section-wise) is stored per run and shown in the heading.
            Ties follow the configured policy only; every exclusion shows its reason. Principal approves and publishes.
          </small>
        </div>
      </div>

      {/* ------------------------------------------------- step 1: schemes */}
      <section className="cmr-panel" id="cmr-final-schemes">
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step">01</span>
            <div>
              <h2>Select approved final scheme</h2>
              <p>Only Approved or Published schemes can be ranked.</p>
            </div>
          </div>
          <div className="cmr-panel-chips">
            <span className="cmr-chip cmr-chip-teal">Rankable schemes<b>{summary.schemes}</b></span>
            <span className="cmr-chip cmr-chip-amber">Drafts<b>{summary.drafts}</b></span>
            <span className="cmr-chip cmr-chip-blue">Approved<b>{summary.approved}</b></span>
            <span className="cmr-chip cmr-chip-green">Published<b>{summary.published}</b></span>
          </div>
        </div>

        {schemes.length ? (
          <div className="cmr-table-wrap">
            <table className="cmr-table">
              <thead>
                <tr>
                  <th>Scheme</th>
                  <th>Class / Term</th>
                  <th>Campus</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {schemes.map((s) => {
                  const active = schemeId === String(s.id);
                  return (
                    <tr className={active ? "cmr-row-active" : ""} key={s.id}>
                      <td>
                        <b>{s.name}</b>
                        <small>
                          {s.schemeNo} · v{s.version}
                        </small>
                      </td>
                      <td>
                        <small>
                          {s.className} · {s.term}
                        </small>
                      </td>
                      <td>
                        <small>{s.campus || "—"}</small>
                      </td>
                      <td>
                        <span className={`cmr-chip cmr-chip-${statusTone(s.status)}`}>{s.status.toUpperCase()}</span>
                      </td>
                      <td>
                        <button
                          className="cmr-btn cmr-btn-ghost cmr-btn-tiny no-print"
                          onClick={() => {
                            const id = String(s.id);
                            setSchemeId(id);
                            void openDetail(id);
                          }}
                          type="button"
                        >
                          <Trophy size={12} />
                          {active ? "Loaded" : "Open"}
                          <ChevronRight size={12} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="cmr-empty">{loading ? "Loading schemes…" : "No approved/published final schemes yet — approve one in Exam Grades For Final Result."}</div>
        )}
      </section>

      {/* --------------------------------- step 2: rules + verify + actions */}
      {detail ? (
        <section className="cmr-panel">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">02</span>
              <div>
                <h2>
                  {detail.scheme.name} — final weighted ranking{" "}
                  {headingScope ? <span className="cmr-chip cmr-chip-teal">{headingScope}</span> : null}
                </h2>
                <p>
                  {detail.scheme.className} · {detail.scheme.term} · {detail.scheme.campus || "all campuses"}
                </p>
              </div>
            </div>
            <div className="cmr-panel-chips">
              <span className="cmr-chip cmr-chip-gray">
                Latest run<b>{latestRun ? `v${latestRun.version} · ${latestRun.status}` : "none"}</b>
              </span>
              <span className="cmr-chip cmr-chip-teal">Eligible<b>{latestRun?.eligibleCount ?? 0}</b></span>
              <span className="cmr-chip cmr-chip-red">Excluded<b>{latestRun?.excludedCount ?? 0}</b></span>
            </div>
          </div>

          <div className="cmr-policies">
            <div className="cmr-policy">
              <span className="cmr-policy-label">Rank scope</span>
              <div className="cmr-segmented cmr-segmented-stack" role="radiogroup" aria-label="Rank scope">
                {SCOPE.map((o) => (
                  <button
                    aria-checked={rules.rankScope === o}
                    className={rules.rankScope === o ? "on" : ""}
                    key={o}
                    onClick={() => changeRule("rankScope", o)}
                    role="radio"
                    type="button"
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>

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
              Verify ties / exclusions
            </button>
            <button className="cmr-btn cmr-btn-primary" disabled={busy} onClick={() => void act("calculate")} type="button">
              <Save size={15} />
              Calculate rank
            </button>
            {latestRun?.status === "Draft" && isAdmin ? (
              <button className="cmr-btn cmr-btn-primary" disabled={busy} onClick={() => void act("approve")} type="button">
                <CheckCircle2 size={15} />
                Principal approve
              </button>
            ) : null}
            {latestRun?.status === "Approved" ? (
              <button className="cmr-btn cmr-btn-primary" disabled={busy || !isAdmin} onClick={() => void act("publish")} type="button">
                <Send size={15} />
                Publish with results
              </button>
            ) : null}
          </div>

          {/* live verify: podium + ranked eligible + exclusions with reasons */}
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
                        {r.finalPercentage}% · {r.grade} · {r.examsEntered}/{r.examsTotal} exams
                      </small>
                      <small className="cmr-podium-tie">{r.tieNote || "—"}</small>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="cmr-panel-chips cmr-rank-chips">
                <span className="cmr-chip cmr-chip-teal">Eligible<b>{preview.eligibleCount}</b></span>
                <span className="cmr-chip cmr-chip-red">Excluded (visible reasons)<b>{preview.excludedCount}</b></span>
                <span className="cmr-chip cmr-chip-violet">Positions to save<b>{preview.topCount}</b></span>
                <span className="cmr-chip cmr-chip-gray">Scope<b>{preview.rankScope}</b></span>
              </div>

              <div className="cmr-split">
                <div className="cmr-card">
                  <div className="cmr-card-head">
                    <h3>Ranked students</h3>
                    <small className="cmr-muted">final weighted % — never raw marks</small>
                  </div>
                  <div className="cmr-table-wrap">
                    <table className="cmr-table">
                      <thead>
                        <tr>
                          <th>Pos</th>
                          <th>Student</th>
                          <th>Final %</th>
                          <th>Grade</th>
                          <th>Exams</th>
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
                            <td>{r.finalPercentage}%</td>
                            <td>
                              <b>{r.grade}</b>
                            </td>
                            <td>
                              <small>
                                {r.examsEntered}/{r.examsTotal}
                              </small>
                            </td>
                            <td>
                              <small>{r.tieNote || "—"}</small>
                            </td>
                          </tr>
                        ))}
                        {!preview.eligible.length ? (
                          <tr>
                            <td className="cmr-empty" colSpan={6}>
                              No computed students for these rules.
                            </td>
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="cmr-card">
                  <div className="cmr-card-head">
                    <h3>Excluded — with reasons</h3>
                    <small className="cmr-muted">withheld, failing or not entered</small>
                  </div>
                  <ul className="cmr-excluded">
                    {preview.excluded.map((x, i) => (
                      <li key={`${x.fullName}${i}`}>
                        <b>{x.fullName}</b>
                        <span className="cmr-chip cmr-chip-red">{x.reason}</span>
                      </li>
                    ))}
                    {!preview.excluded.length ? <li className="cmr-empty">Nobody excluded — every computed student is ranked.</li> : null}
                  </ul>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* ------------------------------------------ step 3: rank run versions */}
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
                  <th>Scope</th>
                  <th>Pos</th>
                  <th>Student</th>
                  <th>Final % / Grade</th>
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
                        <small>{h.rankScope}</small>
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
                          {h.finalPercentage}% · {h.grade}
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
                    <td className="cmr-empty" colSpan={8}>
                      No ranks calculated for this scheme yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ------------------------------------------------- step 4: all runs */}
      <section className="cmr-panel">
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step">04</span>
            <div>
              <h2>All rank runs</h2>
              <p>Every calculated version across schemes, with its lifecycle state.</p>
            </div>
          </div>
        </div>
        <div className="cmr-table-wrap">
          <table className="cmr-table">
            <thead>
              <tr>
                <th>Scheme</th>
                <th>Ver</th>
                <th>Scope</th>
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
                      <b>{r.schemeName}</b>
                      <small>
                        {r.className} · {r.term}
                      </small>
                    </td>
                    <td>
                      <span className="cmr-chip cmr-chip-gray">v{r.version}</span>
                    </td>
                    <td>
                      <small>{r.rankScope}</small>
                    </td>
                    <td>
                      <span className={`cmr-chip cmr-chip-${statusTone(r.status)}`}>{r.status.toUpperCase()}</span>
                    </td>
                    <td>
                      <small>
                        {r.positions} of {r.eligibleCount} · excl {r.excludedCount}
                      </small>
                    </td>
                    <td>
                      <small>{r.publishedAt || "—"}</small>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td className="cmr-empty" colSpan={6}>
                    No position runs yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ------------------------------------------------------ audit trail */}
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

      {/* --------------------------------------- published printable board */}
      {detail && latestRun?.status === "Published" ? (
        <section className="cmr-panel cmr-panel-drawer" id="exam-final-positions-print-area">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">06</span>
              <div>
                <h2>
                  Published positions — {detail.scheme.name} (v{latestRun.version}) · {latestRun.rankScope}
                </h2>
                <p>
                  Approved by {latestRun.approvedBy} on {latestRun.approvedAt}
                </p>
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
              {latestRun.rankScope} · {latestRun.tiePolicy} · {latestRun.eligibilityRule}
            </small>
          </div>

          {latestRun && detail.holders.filter((h) => h.version === latestRun.version).length ? (
            <div className="cmr-podium">
              {detail.holders
                .filter((h) => h.version === latestRun.version)
                .slice(0, 3)
                .map((h, i) => (
                  <div className={`cmr-podium-card ${podiumStyle(i)}`} key={h.id}>
                    <span className="cmr-podium-pos">
                      {i === 0 ? <Crown size={18} /> : i === 1 ? <Medal size={18} /> : <Award size={18} />}
                      #{h.positionNo}
                    </span>
                    <b>{h.fullName}</b>
                    <small>
                      {h.finalPercentage}% · {h.grade}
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
                  <th>Section</th>
                  <th>Final % / Grade</th>
                  <th>Tie note</th>
                </tr>
              </thead>
              <tbody>
                {detail.holders
                  .filter((h) => h.version === latestRun.version)
                  .map((h) => (
                    <tr key={h.id}>
                      <td>
                        <span className="cmr-pos">{h.positionNo}</span>
                      </td>
                      <td>
                        {h.fullName} <small>{h.admissionNo}</small>
                      </td>
                      <td>
                        <small>{h.section}</small>
                      </td>
                      <td>
                        {h.finalPercentage}% · {h.grade}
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
