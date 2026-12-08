"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Archive, CheckCircle2, ClipboardList, Eye, GitBranch, Layers3, RefreshCw, Save, X } from "lucide-react";
import { combinedOptions, combinedStatuses } from "@/lib/combined-test-result";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./assign-grades-combined-view.module.css";

type Test = { id: number; name: string; testNo: string; campus: string; classId: number; academicYearId: number; term: string; subjectName: string; maxMarks: number; status: string };
type Scheme = { id: number; schemeNo: string; name: string; academicYearId: number; academicYearName: string; classId: number; className: string; term: string; campus: string; status: string; version: number };
type RuleKey = keyof typeof combinedOptions;
type Rules = Record<RuleKey, string> & { combinedScaleId: string };
type Detail = { scheme: Scheme; schemeTests: { testId: number; testName: string; weight: number; maxMarks: number; unavailable: boolean }[]; rules: (Omit<Rules, "combinedScaleId"> & { combinedScaleId: number | null }) | null };
type Data = { schemes: (Scheme & { testCount: number; weightTotal: number })[]; userRole: string; options: {
  academicYears: { id: number; name: string }[]; classes: { id: number; name: string }[]; tests: Test[];
  scales: { id: number; name: string; version: string }[]; campuses: string[];
} };
type Preview = { combinedPercentage: number | null; combinedGrade: string; status: string; effectiveWeight: number;
  included: { testId: number; testName: string; weight: number; percentage: number | null; weighted: number | null; status: string }[] };
type Sample = { marks: string; status: string };
const defaultRules = {
  missingTestRule: combinedOptions.missingTestRule[0], absentRule: combinedOptions.absentRule[0], exemptRule: combinedOptions.exemptRule[0],
  withheldRule: combinedOptions.withheldRule[0], roundingPolicy: combinedOptions.roundingPolicy[0], combinedScaleId: "",
};
const empty = { schemeId: 0, name: "", academicYearId: "", term: "", classId: "", campus: "", weights: {} as Record<number, string>, rules: defaultRules as Rules };
const labels: Record<RuleKey, string> = { missingTestRule: "Missing marks", absentRule: "Absent", exemptRule: "Exempt", withheldRule: "Withheld", roundingPolicy: "Rounding" };
const actions = { approve: "Approve", publish: "Publish", "new-version": "New version", archive: "Archive", restore: "Restore" };
type Action = keyof typeof actions;
const sampleDefault: Sample = { marks: "", status: "Missing" };
const endpoint = "/api/test-management/assign-grades/for-combined-result";
const terms = ["Term 1", "Term 2", "Final"];

async function request<T>(query = "", body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + query, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal } : { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "The scheme could not be loaded or saved.");
  return payload;
}

export default function AssignGradesCombinedView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [samples, setSamples] = useState<Record<number, Sample>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [feedback, setFeedback] = useState<{ area: string; message: string; error?: boolean } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const nameField = useRef<HTMLInputElement>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const result = await request<Data>("?archived=1", undefined, signal);
      if (!signal?.aborted) setData(result);
    } catch (error) {
      if (!signal?.aborted) setFeedback({ area: "list", message: (error as Error).message, error: true });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load scheme options on mount.
    void load(controller.signal);
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [load]);

  async function open(id: number) {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setDetail(null); setPreview(null); setSamples({}); setDetailBusy(true);
    try {
      const result = await request<Detail>("?schemeId=" + id, undefined, controller.signal);
      if (!controller.signal.aborted) setDetail(result);
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ area: "detail", message: (error as Error).message, error: true });
    } finally {
      if (!controller.signal.aborted) setDetailBusy(false);
    }
  }

  async function write<T>(area: string, body: object, complete: (result: T) => void | Promise<void>) {
    if (writing.current) return;
    writing.current = true; setBusy(true); setFeedback(null);
    try { await complete(await request<T>("", body)); }
    catch (error) { setFeedback({ area, message: (error as Error).message, error: true }); }
    finally { writing.current = false; setBusy(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cents !== 10000) {
      setFeedback({ area: "form", message: "Included weights must total exactly 100%.", error: true });
      return;
    }
    const includedTests = Object.entries(form.weights).map(([testId, weight]) => ({ testId: Number(testId), weight: Number(weight) }));
    void write<{ schemeId: number; message: string }>("form", { kind: "save-scheme", ...form, includedTests }, async (result) => {
      setForm(empty); setFeedback({ area: "form", message: result.message });
      await Promise.all([load(), open(result.schemeId)]);
    });
  }

  function edit(value: Detail) {
    const row = value.scheme;
    setForm({
      schemeId: row.id, name: row.name, academicYearId: String(row.academicYearId || ""), classId: String(row.classId || ""), term: row.term, campus: row.campus,
      weights: Object.fromEntries(value.schemeTests.map((item) => [item.testId, String(item.weight)])),
      rules: value.rules ? { ...value.rules, combinedScaleId: String(value.rules.combinedScaleId || "") } : defaultRules,
    });
    setFeedback(null); nameField.current?.focus();
  }

  function transition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !pending) return;
    const id = detail.scheme.id;
    void write<{ schemeId?: number; message: string }>("confirm", { kind: pending, schemeId: id }, async (result) => {
      dialog.current?.close();
      if (form.schemeId === id) setForm(empty);
      if (pending === "archive") setArchived(true);
      await Promise.all([load(), open(result.schemeId || id)]);
      if (result.schemeId) document.getElementById("scheme-details")?.scrollIntoView({ block: "start" });
      setFeedback({ area: "detail", message: result.message });
    });
  }

  const admin = data?.userRole === "admin";
  const schemes = data?.schemes ?? [];
  const visible = schemes.filter((row) => (archived || row.status !== "Archived") &&
    [row.name, row.schemeNo, row.className, row.term, row.campus, row.status].some((item) => item.toLowerCase().includes(search.trim().toLowerCase())));
  const scoped = Boolean(form.academicYearId && form.term && form.classId);
  const tests = scoped ? data?.options.tests.filter((row) => String(row.academicYearId) === form.academicYearId &&
    String(row.classId) === form.classId && row.term === form.term && (!form.campus || row.campus === form.campus)) ?? [] : [];
  const unavailable = Object.keys(form.weights).filter((id) => !tests.some((test) => String(test.id) === id));
  const cents = Object.values(form.weights).reduce((sum, weight) => sum + Math.round(Number(weight) * 100), 0);
  const show = (area: string) => feedback?.area === area && <p className={styles.message} data-error={Boolean(feedback.error)} role={feedback.error ? "alert" : "status"}>{feedback.message}</p>;
  const current = detail?.scheme;
  const scale = data?.options.scales.find((row) => row.id === detail?.rules?.combinedScaleId);
  const statusActions: Action[] = current?.status === "Draft" ? ["approve", "archive"] : current?.status === "Approved"
    ? ["publish", "new-version", "archive"] : current?.status === "Published" ? ["new-version", "archive"] : current?.status === "Archived" ? ["restore"] : [];

  return <section className={shared.page + " " + styles.page}>
    <header className={shared.hero + " " + styles.hero}>
      <div><p className={shared.eyebrow}><Layers3 size={16} />{page.module}</p><h1>{page.title}</h1>
        <p className={shared.intro}>Build a weighted result from multiple tests. Preview how your rules handle missing marks and special statuses before approval.</p>
        <div className={shared.actions}>
          {admin && <a href="#scheme-builder" className={shared.jump}><GitBranch size={15} />Scheme builder</a>}
          <a href="#scheme-register" className={shared.export}><ClipboardList size={15} />Saved schemes</a>
          <button className={shared.export} type="button" disabled={loading || busy || detailBusy} onClick={() => { setFeedback(null); void load(); if (current) void open(current.id); }}><RefreshCw size={15} />Refresh</button>
        </div>
      </div>
      <div className={shared.heroSummary}><span className={shared.heroIcon}><CheckCircle2 size={19} /></span><div>
        <p>Published schemes</p><strong>{data ? schemes.filter((row) => row.status === "Published").length : "—"}</strong><small>Available to combined-result workflows</small></div></div>
    </header>

    {admin && <section className={shared.transactions} id="scheme-builder" aria-labelledby="scheme-title">
      <div className={shared.tableHeading}><div><h2 id="scheme-title">{form.schemeId ? "Edit scheme draft" : "Create a combined scheme"}</h2><p>Set the scope first, then choose tests and grading rules.</p></div>
        <Link href="/test-management/test-list" className={shared.receiptButton}>Test List</Link></div>
      <form className={styles.body} onSubmit={save}>
        <fieldset className={styles.fields} disabled={busy}>
          <label>Scheme name<input required ref={nameField} maxLength={150} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Session<select required value={form.academicYearId} onChange={(e) => setForm({ ...form, academicYearId: e.target.value, weights: {} })}><option value="">Choose a session</option>{data?.options.academicYears.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <label>Term<select required value={form.term} onChange={(e) => setForm({ ...form, term: e.target.value, weights: {} })}><option value="">Choose a term</option>{[...new Set([...terms, ...data?.options.tests.map((test) => test.term).filter(Boolean) ?? [], ...(form.term ? [form.term] : [])])].map((term) => <option key={term}>{term}</option>)}</select></label>
          <label>Class<select required value={form.classId} onChange={(e) => setForm({ ...form, classId: e.target.value, weights: {} })}><option value="">Choose a class</option>{data?.options.classes.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <label>Campus<select value={form.campus} onChange={(e) => setForm({ ...form, campus: e.target.value, weights: {} })}><option value="">All campuses</option>{data?.options.campuses.map((row) => <option key={row}>{row}</option>)}</select></label>
          <label>Combined scale<select value={form.rules.combinedScaleId} onChange={(e) => setForm({ ...form, rules: { ...form.rules, combinedScaleId: e.target.value } })}><option value="">Percentage only</option>{data?.options.scales.map((row) => <option key={row.id} value={row.id}>{row.name} · {row.version}</option>)}</select></label>
        </fieldset>
        <fieldset className={styles.panel} disabled={busy}><legend>Included tests</legend>
          <div className={styles.weight}><span>{Object.keys(form.weights).length} selected</span><meter value={Math.min(cents, 10000)} max={10000} aria-label="Test weight total" /><strong data-valid={cents === 10000}>{(cents / 100).toFixed(2)}% / 100%</strong></div>
          {tests.length ? <ul className={styles.testList}>{tests.map((row) => <li key={row.id}>
            <label className={styles.check}><input type="checkbox" checked={Object.hasOwn(form.weights, row.id)} onChange={(e) => {
              const weights = { ...form.weights };
              if (e.target.checked) weights[row.id] = tests.length === 1 ? "100" : "";
              else delete weights[row.id];
              setForm({ ...form, weights });
            }} /><span><strong>{row.name}</strong><small>{[row.testNo, row.subjectName, row.campus, row.status].filter(Boolean).join(" · ")}</small></span></label>
            {Object.hasOwn(form.weights, row.id) && <label>Weight %<input aria-label={"Weight for " + row.name} required type="number" min=".01" max="100" step=".01" value={form.weights[row.id]} onInput={(e) => setForm({ ...form, weights: { ...form.weights, [row.id]: e.currentTarget.value } })} /></label>}
          </li>)}</ul> : <p>{scoped ? "No available tests match this scope." : "Choose a session, term and class to load tests."}</p>}
          {unavailable.map((id) => <div className={styles.actions} key={id}><span>Unavailable test #{id}</span><button className={shared.receiptButton} type="button" onClick={() => {
            const weights = { ...form.weights }; delete weights[Number(id)]; setForm({ ...form, weights });
          }}>Remove</button></div>)}
        </fieldset>
        <fieldset className={styles.panel} disabled={busy}><legend>Grading rules</legend><div className={styles.fields}>
          {(Object.keys(labels) as RuleKey[]).map((key) => <label key={key}>{labels[key]}<select value={form.rules[key]} onChange={(e) => setForm({ ...form, rules: { ...form.rules, [key]: e.target.value } })}>
            {combinedOptions[key].map((choice) => <option key={choice}>{choice}</option>)}</select></label>)}
        </div></fieldset>
        <div className={styles.actions}><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => { setForm(empty); setFeedback(null); }}>{form.schemeId ? "Cancel edit" : "Clear form"}</button>
          <button className={shared.generate} type="submit" disabled={busy || loading || unavailable.length > 0}><Save size={15} />{form.schemeId ? "Update draft" : "Save draft"}</button></div>
        {show("form")}
      </form>
    </section>}

    <section className={shared.transactions} id="scheme-register" aria-labelledby="register-title">
      <div className={shared.tableHeading}><div><h2 id="register-title">Saved schemes</h2><p>{visible.length} shown</p></div>
        <Link href="/test-management/tabulation-sheet/for-combined-result" className={shared.receiptButton}>Combined tabulation</Link></div>
      <div className={styles.search}><label>Search schemes<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, class or scheme number" /></label>
        <label className={styles.check}><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Show archived</label></div>
      {show("list")}
      <div className={shared.tableWrap} role="region" aria-label="Saved scheme results" tabIndex={0} aria-busy={loading}>
        <table className={shared.table + " " + styles.register}><thead><tr><th>Scheme</th><th>Class / Term</th><th>Tests</th><th>Weight</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>{visible.length ? visible.map((row) => <tr key={row.id}><td><b>{row.name}</b><small>{row.schemeNo} · v{row.version}</small></td>
            <td>{row.className} · {row.term}<small>{row.academicYearName} · {row.campus || "All campuses"}</small></td><td>{row.testCount}</td><td>{row.weightTotal.toFixed(2)}%</td>
            <td><span className={styles.tag} data-status={row.status}>{row.status}</span></td><td><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => {
              setFeedback(null); void open(row.id); document.getElementById("scheme-details")?.scrollIntoView({ block: "start" });
            }}><Eye size={14} />View</button></td></tr>) : <tr><td colSpan={6}>{loading ? "Loading schemes…" : "No schemes match this view."}</td></tr>}</tbody>
        </table>
      </div>
    </section>

    <section className={shared.transactions} id="scheme-details" aria-labelledby="details-title">
      <div className={shared.tableHeading}><div><h2 id="details-title">{current?.name || "Scheme details"}</h2>
        {current && <p>{current.schemeNo} · v{current.version} · {current.className} · {current.term}</p>}</div>
        {current && <div className={styles.actions}><span className={styles.tag} data-status={current.status}>{current.status}</span><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => { setDetail(null); setFeedback(null); }}><X size={14} />Close</button></div>}</div>
      {show("detail")}
      {detailBusy && <p className={shared.empty} role="status">Loading scheme…</p>}
      {!detailBusy && !current && <p className={shared.empty}>Open a saved scheme to preview its results.</p>}
      {current && detail && <div className={styles.body}>
        {detail.rules && <dl className={styles.facts}>{(Object.keys(labels) as RuleKey[]).map((key) => <div key={key}><dt>{labels[key]}</dt><dd>{detail.rules?.[key]}</dd></div>)}
          <div><dt>Combined scale</dt><dd>{scale ? scale.name + " · " + scale.version : detail.rules.combinedScaleId ? "Saved scale #" + detail.rules.combinedScaleId : "Percentage only"}</dd></div></dl>}
        {admin && <div className={styles.actions}>{current.status === "Draft" && <button className={shared.receiptButton} type="button" disabled={busy} onClick={() => edit(detail)}>Edit draft</button>}
          {statusActions.map((action) => <button key={action} className={action === "approve" || action === "publish" ? shared.generate : shared.receiptButton}
            type="button" disabled={busy} onClick={() => { setPending(action); setFeedback(null); dialog.current?.showModal(); }}>
            {action === "archive" ? <Archive size={14} /> : action === "new-version" ? <GitBranch size={14} /> : null}{actions[action]}</button>)}</div>}
        <form onSubmit={(event) => {
          event.preventDefault();
          setPreview(null);
          void write<Preview>("preview", { kind: "preview", schemeId: current.id, samples: Object.entries(samples).map(([testId, sample]) => ({ testId: Number(testId), ...sample })) }, setPreview);
        }}>
          <fieldset className={styles.panel} disabled={busy}><legend>Sample result preview</legend>
            <div className={styles.testList}>{detail.schemeTests.map((test) => {
              const sample = samples[test.testId] ?? sampleDefault;
              return <div key={test.testId}><div><strong>{test.testName}</strong><small>{test.weight}% weight · {test.maxMarks} max marks</small></div>
                <label>Status<select aria-label={"Status for " + test.testName} value={sample.status} onChange={(e) => {
                  setPreview(null); setSamples({ ...samples, [test.testId]: { ...sample, status: e.target.value } });
                }}>{combinedStatuses.map((value) => <option key={value} disabled={value === "Entered" && test.maxMarks <= 0}>{value}</option>)}</select></label>
                {sample.status === "Entered" && <label>Marks<input aria-label={"Marks for " + test.testName} required type="number" min="0" max={test.maxMarks} step=".01" value={sample.marks} onInput={(e) => {
                  setPreview(null); setSamples({ ...samples, [test.testId]: { ...sample, marks: e.currentTarget.value } });
                }} /></label>}
              </div>;
            })}</div>
          </fieldset>
          <div className={styles.actions}><button className={shared.generate} type="submit" disabled={busy || !detail.schemeTests.length}><Eye size={15} />Preview combined result</button></div>
        </form>
        {show("preview")}
        {preview && <div className={styles.result}><p role="status"><strong>{preview.combinedPercentage === null ? preview.status : preview.combinedPercentage + "%"}</strong> · Grade {preview.combinedGrade} · {preview.effectiveWeight.toFixed(2)}% counted weight</p>
          <div className={shared.tableWrap} role="region" aria-label="Combined sample breakdown" tabIndex={0}><table className={shared.table + " " + styles.preview}><thead><tr><th>Test</th><th>Status</th><th>Weight</th><th>Percentage</th><th>Contribution</th></tr></thead>
            <tbody>{preview.included.map((row) => <tr key={row.testId}><td>{row.testName}</td><td>{row.status}</td><td>{row.weight}%</td><td>{row.percentage === null ? "—" : row.percentage.toFixed(2) + "%"}</td><td>{row.weighted === null ? "—" : row.weighted.toFixed(2)}</td></tr>)}</tbody>
          </table></div>
        </div>}
      </div>}
    </section>

    <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="confirm-scheme-title"
      onClose={() => setPending(null)} onCancel={(event) => { if (busy) event.preventDefault(); }}>
      {pending && <form onSubmit={transition}>
        <header className={shared.dialogHead}><div><h2 id="confirm-scheme-title">{actions[pending]} scheme?</h2><p>{current?.name} · v{current?.version}</p></div></header>
        <div className={styles.body}>{show("confirm")}<div className={styles.actions}>
          <button className={shared.receiptButton} disabled={busy} type="button" onClick={() => dialog.current?.close()}>Cancel</button>
          <button className={shared.generate} disabled={busy} type="submit">{actions[pending]}</button></div></div>
      </form>}
    </dialog>
  </section>;
}
