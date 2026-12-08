"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Eye, FileCheck2, Files, Info, Medal, Printer, RefreshCw, Save, Search, Send, Trophy } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import { defaultPositionRules, positionRules } from "@/lib/test-position-rules";
import styles from "./tabulation-workspace.module.css";
import ranking from "./position-holders-view.module.css";

const endpoint = "/api/test-management/position-holders/for-particular-test";
const emptyRules = { ...defaultPositionRules, topCount: String(defaultPositionRules.topCount) };

type Test = { id: number; testNo: string; name: string; className: string; sectionNames: string; subjectName: string; maxMarks: number; passMarks: number; assessmentDate: string; status: string };
type Rules = { eligibilityRule: string; tiePolicy: string; specialTreatment: string; topCount: string };
type Result = { studentId: number; fullName: string; rollNumber: string; section: string; positionNo: number; obtained: number | null; percentage: number | null; tieNote: string };
type Holder = Result & { id: number; admissionNo: string; maxMarks: number; version: number; status: string; approvedBy: string; approvedAt: string; publishedAt: string; eligibleCount: number; excludedCount: number; eligibilityRule: string; tiePolicy: string; specialRule: string };
type Run = { testId: number; testName: string; className: string; subjectName: string; version: number; status: string; positions: number; excludedCount: number; eligibleCount: number; publishedAt: string };
type Overview = { tests: Test[]; runs: Run[]; summary: { drafts: number; approved: number; published: number; tests: number }; userRole: string };
type Detail = { test: Test; holders: Holder[]; rules: (Omit<Rules, "topCount"> & { topCount: number }) | null };
type Preview = { eligible: Result[]; excluded: { studentId: number; fullName: string; reason: string }[]; eligibleCount: number; excludedCount: number; topCount: number; holdersCount: number };
type Action = "preview" | "calculate" | "approve" | "publish";

async function request<T>(query = "", options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + query, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new Error(data?.error || "The ranking request failed. Please try again.");
  return data;
}

function Status({ value }: { value: string }) {
  return <span className={styles.badge} data-tone={value === "Published" ? "green" : value === "Draft" ? "amber" : "neutral"}>{value}</span>;
}

function RankTable({ rows, maxMarks, preview, label }: { rows: (Result | Holder)[]; maxMarks: number; preview?: Preview; label: string }) {
  return (
    <div className={styles.tableScroll} role="region" aria-label={label} tabIndex={0}>
      <table className={styles.table}>
        <thead><tr><th scope="col">Rank</th><th scope="col">Student</th><th scope="col">Marks</th><th scope="col">Percentage</th><th scope="col">Ranking note</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.studentId}>
              <td><span className={ranking.rank} data-rank={row.positionNo}>{row.positionNo}</span></td>
              <td><strong>{row.fullName}</strong><small>{["admissionNo" in row && row.admissionNo, row.section && `Section ${row.section}`, row.rollNumber && `Roll ${row.rollNumber}`].filter(Boolean).join(" · ")}</small></td>
              <td>{row.obtained ?? "—"} / {"maxMarks" in row ? row.maxMarks : maxMarks}</td>
              <td>{row.percentage === null ? "—" : `${row.percentage}%`}</td>
              <td>{row.tieNote || "—"}</td>
            </tr>
          ))}
          {preview?.excluded.map((student) => (
            <tr key={student.studentId} className={styles.missingRow}>
              <td>—</td><td><strong>{student.fullName}</strong></td><td>—</td><td>—</td>
              <td><span className={styles.badge} data-tone="amber">{student.reason}</span></td>
            </tr>
          ))}
          {!rows.length && !preview?.excluded.length && <tr><td colSpan={5} className={styles.empty}>{preview ? "No students are on this test roster." : "No ranks calculated for this test yet."}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export default function PositionHoldersView() {
  const campus = useCampusValue();
  return <PositionWorkspace campus={campus} key={campus} />;
}

function PositionWorkspace({ campus }: { campus: string }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [rules, setRules] = useState<Rules>(emptyRules);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [runFilter, setRunFilter] = useState("all");
  const [pending, setPending] = useState<string | null>("refresh");
  const [loadError, setLoadError] = useState("");
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);
  const operation = useRef(false);
  const rulesHeading = useRef<HTMLHeadingElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const savedHeading = useRef<HTMLHeadingElement>(null);
  const boardHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void request<Overview>("", { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setOverview(data); })
      .catch((error: Error) => { if (!controller.signal.aborted) setLoadError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setPending(null); });
    return () => controller.abort();
  }, []);

  function focusHeading(ref: { current: HTMLHeadingElement | null }) {
    requestAnimationFrame(() => ref.current?.focus());
  }

  async function run(label: string, work: () => Promise<void>) {
    if (pending || operation.current) return;
    operation.current = true;
    setPending(label);
    setFeedback(null);
    try {
      await work();
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : "The ranking action failed.", error: true });
    } finally {
      operation.current = false;
      setPending(null);
    }
  }

  function post<T>(kind: Action, testId: number, expectedRunId?: number) {
    return request<T>("", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, testId, rules, expectedRunId }) });
  }

  async function refresh(newVersion?: number) {
    const data = await request<Overview>();
    setOverview(data);
    setLoadError("");
    if (!detail) return;
    if (!data.tests.some((test) => test.id === detail.test.id)) {
      setDetail(null);
      setPreview(null);
      setVersion(null);
      return;
    }
    const updated = await request<Detail>(`?testId=${detail.test.id}`);
    setDetail(updated);
    if (newVersion !== undefined) {
      setVersion(newVersion);
    } else if (version !== null && !updated.holders.some((holder) => holder.version === version)) {
      setVersion(null);
    }
    if (preview) setPreview((await post<{ preview: Preview }>("preview", detail.test.id)).preview);
  }

  function openTest(testId: number, selectedVersion?: number) {
    void run(`test-${testId}`, async () => {
      const selected = await request<Detail>(`?testId=${testId}`);
      setDetail(selected);
      setRules(selected.rules ? { ...selected.rules, topCount: String(selected.rules.topCount) } : emptyRules);
      setVersion(selectedVersion ?? null);
      setPreview(null);
      focusHeading(selectedVersion === undefined ? rulesHeading : savedHeading);
    });
  }

  function updateRule(key: keyof Rules, value: string) {
    setRules((current) => ({ ...current, [key]: value }));
    setPreview(null);
    setFeedback(null);
  }

  function action(kind: Action) {
    if (!detail) return;
    void run(kind, async () => {
      if (kind === "preview") {
        setPreview((await post<{ preview: Preview }>(kind, detail.test.id)).preview);
        focusHeading(previewHeading);
        return;
      }
      const result = await post<{ message: string; version: number }>(kind, detail.test.id,
        kind === "approve" || kind === "publish" ? detail.holders[0]?.id : undefined);
      try {
        await refresh(result.version);
        setFeedback({ message: result.message });
        focusHeading(kind === "publish" ? boardHeading : savedHeading);
      } catch {
        setFeedback({ message: "The run was updated. Use Refresh to load its latest status.", error: true });
      }
    });
  }

  const isAdmin = overview?.userRole === "admin";
  const tests = overview?.tests ?? [];
  const runs = overview?.runs ?? [];
  const term = search.trim().toLowerCase();
  const filteredTests = tests.filter((test) => [test.name, test.testNo, test.className, test.subjectName].some((value) => value.toLowerCase().includes(term)));
  const filteredRuns = runs.filter((run) => runFilter === "all" || run.status === runFilter);
  const testIds = new Set(tests.map((test) => test.id));
  const versions = [...new Set(detail?.holders.map((holder) => holder.version))];
  const latest = detail?.holders[0];
  const activeVersion = version ?? latest?.version;
  const activeRows = detail?.holders.filter((holder) => holder.version === activeVersion) ?? [];
  const active = activeRows[0];
  const published = active?.status === "Published" ? active : detail?.holders.find((holder) => holder.status === "Published");
  const publishedRows = detail?.holders.filter((holder) => holder.version === published?.version) ?? [];
  const disabled = pending !== null;
  const metrics = [
    { label: "Rankable tests", value: overview?.summary.tests, icon: Trophy, tone: "teal" },
    { label: "Draft runs", value: overview?.summary.drafts, icon: Files, tone: "amber" },
    { label: "Approved runs", value: overview?.summary.approved, icon: FileCheck2, tone: "blue" },
    { label: "Published runs", value: overview?.summary.published, icon: Medal, tone: "green" },
  ];

  return (
    <section className={styles.workspace}>
      <header className={`${styles.hero} ${ranking.hero}`}>
        <div>
          <p className={styles.kicker}><Trophy size={16} aria-hidden="true" /> Test Management</p>
          <h1>Test Position Holders</h1>
          <p className={styles.heroDescription}>Rank students for a single test, review ties, and publish a printable position board.</p>
        </div>
        <div className={styles.heroArt} aria-hidden="true"><Trophy /><i /><i /></div>
        <button className={`${styles.button} ${styles.heroButton}`} type="button" disabled={disabled} onClick={() => void run("refresh", () => refresh())}>
          <RefreshCw size={16} className={pending === "refresh" ? styles.spin : undefined} /> {pending === "refresh" ? "Refreshing…" : "Refresh"}
        </button>
      </header>

      <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <div className={styles.metric} key={label}>
            <span className={styles.metricIcon} data-tone={tone}><Icon size={19} aria-hidden="true" /></span>
            <div><span>{label}</span><strong>{value ?? "—"}</strong></div>
          </div>
        ))}
      </div>

      <div className={styles.notice}><Info size={18} aria-hidden="true" /><p><strong>Ranks use recorded test marks.</strong> Only approved, published, or locked tests can be ranked. Students sharing the cutoff rank all appear on the board.</p></div>
      {loadError && <p role="alert" className={styles.error}>{loadError}</p>}
      <div className={styles.feedback}>
        {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? styles.error : styles.success}>{feedback.message}</p>}
      </div>

      <section className={styles.panel} aria-labelledby="rankable-tests">
        <div className={styles.panelHead}>
          <div><h2 id="rankable-tests">Choose a test</h2><p>{campus || "All campuses"}{overview && ` · ${filteredTests.length} of ${tests.length} tests`}</p></div>
          <label className={styles.search}><Search size={16} aria-hidden="true" /><input aria-label="Search tests" type="search" placeholder="Search tests" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        </div>
        <div className={styles.tableScroll} role="region" aria-label="Rankable test list" tabIndex={0}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Test</th><th scope="col">Class &amp; subject</th><th scope="col">Max / pass</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
            <tbody>
              {filteredTests.map((test) => (
                <tr key={test.id} className={detail?.test.id === test.id ? styles.selectedRow : undefined}>
                  <td><strong>{test.name}</strong><small>{test.testNo}{test.assessmentDate && ` · ${test.assessmentDate}`}</small></td>
                  <td><strong>{test.className}</strong><small>{test.subjectName}</small></td><td>{test.maxMarks} / {test.passMarks}</td>
                  <td><Status value={test.status} /></td>
                  <td><button className={styles.button} type="button" disabled={disabled} onClick={() => openTest(test.id)}>{pending === `test-${test.id}` ? "Opening…" : "Open ranking"} <ArrowRight size={15} /></button></td>
                </tr>
              ))}
              {!filteredTests.length && <tr><td colSpan={5} className={styles.empty}>{loadError ? "Tests could not be loaded." : !overview ? "Loading tests…" : tests.length ? "No tests match your search." : "No approved, published, or locked tests are available for this campus."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {detail && <>
        <section className={styles.panel} aria-labelledby="ranking-rules">
          <div className={styles.panelHead}>
            <div><h2 id="ranking-rules" ref={rulesHeading} tabIndex={-1}>{detail.test.name} · Ranking rules</h2>
              <p>{[detail.test.className, detail.test.sectionNames && `Sections ${detail.test.sectionNames}`, detail.test.subjectName].filter(Boolean).join(" · ")} · Pass {detail.test.passMarks}/{detail.test.maxMarks}</p>
            </div>
          </div>
          <form onSubmit={(event) => {
            event.preventDefault();
            const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            action(submitter?.value === "calculate" ? "calculate" : "preview");
          }}>
            <fieldset className={ranking.rules} disabled={disabled} aria-label="Ranking options">
              <label>Eligibility rule<select aria-label="Eligibility rule" value={rules.eligibilityRule} onChange={(event) => updateRule("eligibilityRule", event.target.value)}>
                {positionRules.eligibilityRule.map((option) => <option key={option}>{option}</option>)}
              </select></label>
              <label>Tie policy<select aria-label="Tie policy" value={rules.tiePolicy} onChange={(event) => updateRule("tiePolicy", event.target.value)}>
                {positionRules.tiePolicy.map((option) => <option key={option}>{option}</option>)}
              </select></label>
              <label>Absent / exempt treatment<select aria-label="Absent / exempt treatment" value={rules.specialTreatment} onChange={(event) => updateRule("specialTreatment", event.target.value)}>
                {positionRules.specialTreatment.map((option) => <option key={option}>{option}</option>)}
              </select></label>
              <label>Rank limit<input type="number" min="1" max="10" step="1" required value={rules.topCount} onChange={(event) => updateRule("topCount", event.target.value)} /></label>
            </fieldset>
            <div className={`${ranking.actions} ${styles.controls}`}>
              <button className={styles.button} type="submit" disabled={disabled} value="preview"><Eye size={15} /> {pending === "preview" ? "Loading preview…" : "Preview ranks"}</button>
              <button className={`${styles.button} ${styles.primary}`} type="submit" disabled={disabled || latest?.status === "Approved"} value="calculate"><Save size={15} /> {pending === "calculate" ? "Saving…" : latest?.status === "Draft" ? "Recalculate draft" : latest?.status === "Published" ? "Calculate new version" : "Calculate ranks"}</button>
              {latest?.status === "Approved" && <small>Publish approved version {latest.version} before recalculating.</small>}
            </div>
          </form>
          {preview && <>
            <div className={styles.previewStats}>
              <h3 ref={previewHeading} tabIndex={-1}>Live preview</h3><span>Eligible <b>{preview.eligibleCount}</b></span>
              <span>Excluded <b>{preview.excludedCount}</b></span><span>Students in ranks 1–{preview.topCount} <b>{preview.holdersCount}</b></span>
            </div>
            <RankTable rows={preview.eligible} maxMarks={detail.test.maxMarks} preview={preview} label="Live ranking results" />
          </>}
        </section>

        <section className={styles.panel} aria-labelledby="saved-ranks">
          <div className={styles.panelHead}>
            <div><h2 id="saved-ranks" ref={savedHeading} tabIndex={-1}>Saved ranks</h2>
              <p>{active ? `${activeRows.length} listed · ${active.eligibleCount} eligible · ${active.excludedCount} excluded` : "Calculate ranks to save a draft for review."}</p>
            </div>
            {active && <div className={styles.controls}>
              <Status value={active.status} />
              <select aria-label="Rank version" value={activeVersion ?? ""} disabled={disabled} onChange={(event) => setVersion(Number(event.target.value))}>
                {versions.map((item) => <option key={item} value={item}>Version {item}</option>)}
              </select>
              {isAdmin && active.id === latest?.id && active.status === "Draft" && <button className={`${styles.button} ${styles.primary}`} type="button" disabled={disabled} onClick={() => action("approve")}><CheckCircle2 size={15} /> {pending === "approve" ? "Approving…" : "Approve draft"}</button>}
              {isAdmin && active.id === latest?.id && active.status === "Approved" && <button className={`${styles.button} ${styles.primary}`} type="button" disabled={disabled} onClick={() => action("publish")}><Send size={15} /> {pending === "publish" ? "Publishing…" : "Publish positions"}</button>}
            </div>}
          </div>
          {active && <div className={styles.previewStats}><span>{active.eligibilityRule}</span><span>{active.tiePolicy}</span><span>{active.specialRule}</span></div>}
          <RankTable rows={activeRows} maxMarks={detail.test.maxMarks} label="Saved ranking results" />
        </section>
      </>}

      <section className={styles.panel} aria-labelledby="rank-history">
        <div className={styles.panelHead}>
          <div><h2 id="rank-history">Rank history</h2><p>Find saved runs across tests in this campus view.</p></div>
          <div className={styles.controls}><select aria-label="Filter rank status" value={runFilter} onChange={(event) => setRunFilter(event.target.value)}>
            <option value="all">All statuses</option><option>Draft</option><option>Approved</option><option>Published</option>
          </select></div>
        </div>
        <div className={styles.tableScroll} role="region" aria-label="Rank run list" tabIndex={0}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Test</th><th scope="col">Version</th><th scope="col">Status</th><th scope="col">Students listed</th><th scope="col">Published</th><th scope="col">Action</th></tr></thead>
            <tbody>
              {filteredRuns.map((item) => (
                <tr key={`${item.testId}-${item.version}`}>
                  <td><strong>{item.testName}</strong><small>{item.className} · {item.subjectName}</small></td><td>{item.version}</td><td><Status value={item.status} /></td>
                  <td>{item.positions} of {item.eligibleCount}</td><td>{item.publishedAt || "—"}</td>
                  <td>{testIds.has(item.testId) ? <button className={styles.button} type="button" disabled={disabled} onClick={() => openTest(item.testId, item.version)}>View ranks</button> : "—"}</td>
                </tr>
              ))}
              {!filteredRuns.length && <tr><td colSpan={6} className={styles.empty}>{loadError ? "Rank runs could not be loaded." : !overview ? "Loading rank runs…" : runs.length ? "No runs match this status." : "No rank runs have been saved yet."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {detail && published && <section className={`${styles.panel} ${styles.printSheet}`} aria-labelledby="published-ranks">
        <div className={styles.panelHead}>
          <div><Status value="Published" /><h2 id="published-ranks" ref={boardHeading} tabIndex={-1}>{detail.test.name} · Position board</h2>
            <p>{detail.test.className} · {detail.test.subjectName} · Version {published.version} · {published.publishedAt}</p>
            <p>{published.approvedBy && `Approved by ${published.approvedBy} · `}{published.tiePolicy}</p>
            {detail.test.status === "Approved" && <p>Positions appear in Grades &amp; Reports once the test results are published.</p>}
          </div>
          <div className={styles.controls}><button className={styles.button} type="button" disabled={disabled} onClick={() => window.print()}><Printer size={15} /> Print board</button></div>
        </div>
        <RankTable rows={publishedRows} maxMarks={detail.test.maxMarks} label="Published positions" />
      </section>}
    </section>
  );
}
