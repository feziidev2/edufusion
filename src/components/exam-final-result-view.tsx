"use client";

import Link from "next/link";
import { ArrowRight, BarChart3, BookOpenCheck, GraduationCap, Layers3, MapPin, Plus, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import { defaultFinalRules, finalRules, sourceKey, weightUnits, type FinalCatalog, type FinalItem, type FinalPreview, type FinalRules, type FinalScheme } from "@/lib/final-exam-scheme";
import base from "./exam-grades-particular-view.module.css";
import styles from "./exam-final-result-view.module.css";

const api = "/api/exam-management/exam-grades/for-final-result";
type Directory = { schemes: FinalScheme[]; catalog: FinalCatalog; userRole: string };
type Detail = { scheme: FinalScheme; items: FinalItem[]; rules: FinalRules; preview: FinalPreview };
type Component = { key: number; sourceType: string; sourceId: string; weight: string; sourceName?: string };
type Draft = { id: number; name: string; academicYearId: string; classId: string; campus: string; term: string; items: Component[]; rules: FinalRules };

const entries = [
  { key: "missingResultRule", label: "Missing marks" },
  { key: "passPolicy", label: "Pass policy" },
  { key: "roundingPolicy", label: "Rounding" },
  { key: "promotionEligibilityPolicy", label: "Promotion eligibility" },
] as const;

function newDraft(catalog: FinalCatalog, campus: string, detail?: Detail): Draft {
  return {
    id: detail?.scheme.id ?? 0, name: detail?.scheme.name ?? "",
    academicYearId: String(detail?.scheme.academicYearId || catalog.years.find((year) => year.status === "Active")?.id || ""),
    classId: String(detail?.scheme.classId || ""), campus: detail?.scheme.campus || campus || (catalog.campuses.length === 1 ? catalog.campuses[0] : ""),
    term: detail?.scheme.term ?? catalog.defaultTerm,
    items: detail?.items.length ? detail.items.map((item, key) => ({
      key, sourceType: item.sourceType, sourceId: String(item.sourceId || ""), weight: String(item.weight), sourceName: item.sourceName,
    })) : [{ key: 0, sourceType: "Exam", sourceId: "", weight: "100" }],
    rules: detail?.rules ?? defaultFinalRules,
  };
}

async function request<T>(suffix = "", options?: RequestInit) {
  const response = await fetch(api + suffix, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The scheme request could not be completed.");
  return data as T;
}

export default function ExamFinalResultView() {
  const campus = useCampusValue();
  return <FinalResultWorkspace campus={campus} key={campus} />;
}

function FinalResultWorkspace({ campus }: { campus: string }) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [schemeId, setSchemeId] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const requestRef = useRef<AbortController | null>(null);
  const jump = useRef(false);

  const load = useCallback(async (id: number, withDirectory: boolean) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError("");
    try {
      if (withDirectory) {
        const list = await request<Directory>("", { signal });
        if (signal.aborted) return;
        setDirectory(list);
        if (id && !list.schemes.some((scheme) => scheme.id === id)) {
          setSchemeId(0);
          setDetail(null);
          setError("The selected scheme is no longer available in this campus.");
          return;
        }
      }
      if (id) {
        const data = await request<Detail>("?schemeId=" + id, { signal });
        if (signal.aborted) return;
        setSchemeId(data.scheme.id);
        setDetail(data);
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Schemes could not be loaded.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(0, true);
    return () => requestRef.current?.abort();
  }, [load]);

  useEffect(() => {
    if (!detail || !jump.current) return;
    jump.current = false;
    const section = document.getElementById("final-scheme-detail");
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [detail]);

  const open = (id: number) => {
    setSchemeId(id);
    setDetail(null);
    jump.current = true;
    void load(id, false);
  };

  const openDraft = (existing?: Detail) => {
    if (!directory) return;
    setFormError("");
    setDraft(newDraft(directory.catalog, campus, existing));
  };

  const mutate = async (body: Record<string, unknown>, inDialog = false) => {
    setBusy(true);
    setNotice("");
    setFormError("");
    setError("");
    try {
      const result = await request<{ schemeId?: number; message: string }>("", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      setNotice(result.message);
      if (inDialog) {
        setDraft(null);
        setQuery("");
        setStatus("");
      }
      await load(result.schemeId || Number(body.schemeId), true);
    } catch (err) {
      const message = err instanceof Error ? err.message : "The scheme request failed.";
      if (inDialog) setFormError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const transition = (scheme: FinalScheme, action: "approve" | "publish") => {
    const question = action === "approve" ? "Approve and freeze this scheme’s components and calculation rules?" : "Publish this final-result scheme?";
    if (window.confirm(question)) void mutate({ kind: action, schemeId: scheme.id });
  };

  const schemes = directory?.schemes ?? [];
  const term = query.trim().toLowerCase();
  const visible = schemes.filter((scheme) => (!status || scheme.status === status) &&
    [scheme.name, scheme.schemeNo, scheme.campus, scheme.className, scheme.term].some((value) => value.toLowerCase().includes(term)));
  const disabled = loading || busy;

  return (
    <section className={`${base.workspace} ${styles.workspace}`}>
      <header className={`${base.hero} ${styles.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><GraduationCap size={17} /> Exam management</p>
          <h1>Final result schemes</h1>
          <p>Bring exam and test marks together with weighted components, grading rules, and a live result preview.</p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} type="button" disabled={!directory || disabled} onClick={() => openDraft()}><Plus size={17} /> New scheme</button>
            <button className={base.heroSecondary} type="button" disabled={disabled} onClick={() => void load(schemeId, true)}><RefreshCw size={15} className={loading ? base.spin : undefined} /> Refresh</button>
          </div>
        </div>
        <div className={base.art} aria-hidden="true"><div className={base.orbit} /><div className={styles.stack} /><div className={base.paper}><Layers3 size={25} /><i /><i /><i /></div><div className={base.artTile}><BarChart3 size={29} /></div></div>
      </header>

      {error && <p className={base.error} role="alert">{error}</p>}
      {notice && <p className={base.notice} role="status">{notice}</p>}

      <section className={base.panel} aria-labelledby="final-scheme-list" aria-busy={loading}>
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><BookOpenCheck size={19} /></span><div><h2 id="final-scheme-list">Scheme library</h2><p>Review draft, approved, and published schemes.</p></div></div>
          <span className={base.campus}><MapPin size={14} /> {campus || "All campuses"}</span>
        </div>
        <div className={styles.tools}>
          <label className={base.search}><Search size={15} /><input type="search" aria-label="Search schemes" placeholder="Name, scheme number, or class"
            value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <select aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option><option>Draft</option><option>Approved</option><option>Published</option>
          </select>
        </div>
        {visible.length ? (
          <ul className={styles.list}>
            {visible.map((scheme) => (
              <li className={styles.row} key={scheme.id} data-selected={scheme.id === schemeId}>
                <div><strong>{scheme.name}</strong><small>{scheme.schemeNo} · v{scheme.version}</small></div>
                <div><strong>{[scheme.className, scheme.term].filter(Boolean).join(" · ")}</strong><small>{[scheme.campus, scheme.academicYearName].filter(Boolean).join(" · ")}</small></div>
                <span className={base.badge} data-status={scheme.status}>{scheme.status}</span>
                <div className={base.actions}>
                  <button type="button" className={base.secondary} disabled={disabled} aria-label={`Open ${scheme.name}`} onClick={() => open(scheme.id)}>Open <ArrowRight size={14} /></button>
                  {directory?.userRole === "admin" && scheme.status !== "Published" && (
                    <button type="button" className={`${base.primary} ${styles.primary}`} disabled={disabled} onClick={() => transition(scheme, scheme.status === "Draft" ? "approve" : "publish")}>
                      <ShieldCheck size={14} /> {scheme.status === "Draft" ? "Approve" : "Publish"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : <div className={`${base.empty} ${styles.empty}`}><Layers3 size={21} /><p>{loading ? "Loading schemes…" : error && !directory ? "Refresh to try loading schemes again." : schemes.length ? "No schemes match your filters." : "No final-result schemes in this campus yet."}</p></div>}
      </section>

      {detail && (
        <section className={base.panel} id="final-scheme-detail" tabIndex={-1} aria-labelledby="final-details-heading">
          <div className={base.panelHead}>
            <div className={base.heading}><span className={base.icon}><Layers3 size={18} /></span><div><h2 id="final-details-heading">{detail.scheme.name}</h2><p>{[detail.scheme.schemeNo, detail.scheme.className, detail.scheme.term, detail.scheme.academicYearName].filter(Boolean).join(" · ")}</p></div></div>
            <div className={base.actions}>
              <span className={base.badge} data-status={detail.scheme.status}>{detail.scheme.status}</span>
              <Link className={base.secondary} href={`/exam-management/teacher-remarks/for-final-result?schemeId=${detail.scheme.id}`}>Teacher remarks <ArrowRight size={14} /></Link>
              {detail.scheme.status === "Draft" ? <button className={base.secondary} type="button" disabled={disabled} onClick={() => openDraft(detail)}>Edit draft</button> :
                <Link className={base.secondary} href={`/exam-management/tabulation-sheet/for-final-result?schemeId=${detail.scheme.id}`}>Final tabulation <ArrowRight size={14} /></Link>}
            </div>
          </div>
          <div className={styles.detailGrid}>
            <div className={styles.detailCard}>
              <h3>Components</h3>
              <ul className={styles.weights}>{detail.items.map((item) => (
                <li key={item.id}><span><strong>{item.sourceName || "Unlinked component"}</strong><small>{item.sourceType}</small></span><b>{item.weight}%</b></li>
              ))}</ul>
            </div>
            <div className={styles.detailCard}>
              <h3>Calculation rules</h3>
              <dl className={styles.rules}>{entries.map((entry) => <div key={entry.key}><dt>{entry.label}</dt><dd>{detail.rules[entry.key]}</dd></div>)}
                <div><dt>Grading scale</dt><dd>{detail.preview.scale || "No combined grade scale"}</dd></div>
              </dl>
            </div>
          </div>

          <div className={styles.previewHead}><h3>Live result preview</h3><p>Based on currently recorded marks. Final tabulation saves the official snapshot.</p></div>
          <div className={styles.metrics}>
            {[
              ["Students", detail.preview.total], ["Calculated", detail.preview.entered], ["Passed", detail.preview.passCount],
              ["Failed", detail.preview.failCount], ["Promotion eligible", detail.preview.promotionCount],
            ].map(([label, total]) => <div key={label}><small>{label}</small><strong>{total}</strong></div>)}
          </div>
          {detail.preview.rows.length ? <div className={base.tableWrap}>
            <table className={styles.results} aria-label="Final result preview">
              <thead><tr><th>Student</th><th>Entered</th><th>Final score</th><th>Grade</th><th>Result</th><th>Promotion</th></tr></thead>
              <tbody>{detail.preview.rows.map((student) => <tr key={student.studentId}>
                <th scope="row"><strong>{student.fullName}</strong><small>{[student.admissionNo, student.section].filter(Boolean).join(" · ")}</small>
                  {!!student.exceptions.length && <small>{student.exceptions.join(" · ")}</small>}</th>
                <td data-label="Entered">{student.enteredCount}/{student.examCount}</td>
                <td data-label="Final score">{student.finalPercentage === null ? "—" : student.finalPercentage + "%"}</td>
                <td data-label="Grade">{student.grade}</td>
                <td data-label="Result"><span className={base.badge} data-status={student.result === "Pass" ? "Approved" : student.result === "Fail" ? "Pending" : ""}>{student.result}</span></td>
                <td data-label="Promotion">{student.promotionEligible === null ? "—" : student.promotionEligible ? "Eligible" : "Ineligible"}</td>
              </tr>)}</tbody>
            </table>
          </div> : <p className={base.empty}>No students match this scheme’s class and campus.</p>}
        </section>
      )}

      {draft && directory && (
        <SchemeEditor draft={draft} catalog={directory.catalog} busy={busy} error={formError}
          setDraft={setDraft} clearError={() => { if (formError) setFormError(""); }} close={() => { if (!busy) setDraft(null); }}
          save={() => void mutate({ ...draft, schemeId: draft.id, kind: "save-scheme" }, true)} />
      )}
    </section>
  );
}

function SchemeEditor({ draft, catalog, busy, error, setDraft, clearError, close, save }: {
  draft: Draft; catalog: FinalCatalog; busy: boolean; error: string;
  setDraft: (draft: Draft) => void; clearError: () => void; close: () => void; save: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const matches = catalog.sources.filter((source) => String(source.academicYearId) === draft.academicYearId &&
    String(source.classId) === draft.classId && source.campus === draft.campus);
  const total = draft.items.reduce((sum, item) => sum + (weightUnits(item.weight) || 0), 0);
  const validItems = draft.items.every((item) => (weightUnits(item.weight) ?? 0) > 0 &&
    matches.some((source) => source.type === item.sourceType && String(source.id) === item.sourceId));
  const unique = new Set(draft.items.map((item) => sourceKey(item.sourceType, Number(item.sourceId)))).size === draft.items.length;
  const ready = total === 10000 && validItems && unique;
  const change = (key: number, values: Partial<Component>) =>
    setDraft({ ...draft, items: draft.items.map((item) => item.key === key ? { ...item, ...values } : item) });
  const scope = (values: Partial<Draft>) =>
    setDraft({ ...draft, ...values, items: draft.items.map((item) => ({ ...item, sourceId: "", sourceName: "" })) });

  return (
    <dialog ref={dialog} className={`${base.dialog} ${styles.dialog}`} aria-labelledby="final-scheme-dialog-title"
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <header className={base.dialogHead}><h2 id="final-scheme-dialog-title">{draft.id ? "Edit final-result draft" : "New final-result scheme"}</h2>
        <button className={base.iconButton} type="button" disabled={busy} onClick={close} aria-label="Close dialog"><X size={17} /></button></header>
      <form className={base.dialogBody} onChange={clearError} onSubmit={(event) => { event.preventDefault(); if (ready && !busy) save(); }}>
        {error && <p className={base.error} role="alert">{error}</p>}
        <fieldset className={styles.editorFields} disabled={busy}>
          <div className={styles.wide}><label htmlFor="final-scheme-name">Scheme name</label><input id="final-scheme-name" required maxLength={150} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></div>
          <div className={base.field}><label htmlFor="final-year">Academic session</label><select id="final-year" value={draft.academicYearId} required onChange={(event) => scope({ academicYearId: event.target.value })}>
            <option value="">Choose a session</option>{catalog.years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}
          </select></div>
          <div className={base.field}><label htmlFor="final-campus">Campus</label><select id="final-campus" value={draft.campus} required onChange={(event) => scope({ campus: event.target.value })}>
            <option value="">Choose a campus</option>{catalog.campuses.map((item) => <option key={item}>{item}</option>)}
          </select></div>
          <div className={base.field}><label htmlFor="final-class">Class</label><select id="final-class" value={draft.classId} required onChange={(event) => scope({ classId: event.target.value })}>
            <option value="">Choose a class</option>{catalog.classes.map((schoolClass) => <option key={schoolClass.id} value={schoolClass.id}>{schoolClass.name}</option>)}
          </select></div>
          <div className={base.field}><label htmlFor="final-term">Reporting term</label><input id="final-term" value={draft.term} required maxLength={40} placeholder="e.g. Term 2" onChange={(event) => setDraft({ ...draft, term: event.target.value })} /></div>

          <div className={styles.componentHeading}><div><h3>Assessment components</h3><p>Choose exams or tests for the selected session, class, and campus.</p></div>
            <span className={base.badge} data-status={total === 10000 ? "Approved" : "Pending"} aria-live="polite">{(total / 100).toFixed(2)}% of 100%</span></div>
          {draft.items.map((item, index) => (
            <fieldset className={styles.component} key={item.key}>
              <legend>Component {index + 1}</legend>
              <div className={base.field}><label htmlFor={`final-type-${item.key}`}>Source type</label><select id={`final-type-${item.key}`} aria-label={`Source type ${index + 1}`}
                value={item.sourceType} onChange={(event) => change(item.key, { sourceType: event.target.value, sourceId: "", sourceName: "" })}>
                <option>Exam</option><option>Test</option><option value="Coursework" disabled>Coursework (unavailable)</option>
              </select></div>
              <div className={styles.sourceField}><label htmlFor={`final-source-${item.key}`}>Assessment</label><select id={`final-source-${item.key}`} aria-label={`Assessment ${index + 1}`}
                value={item.sourceId} required onChange={(event) => change(item.key, { sourceId: event.target.value })}>
                <option value="">{matches.some((source) => source.type === item.sourceType) ? "Choose an assessment" : "No matching assessments"}</option>
                {item.sourceId && !matches.some((source) => source.type === item.sourceType && String(source.id) === item.sourceId) &&
                  <option value={item.sourceId} disabled>{item.sourceName || "Linked assessment"} (unavailable)</option>}
                {matches.filter((source) => source.type === item.sourceType).map((source) =>
                  <option key={source.id} value={source.id} disabled={draft.items.some((other) => other.key !== item.key && other.sourceType === item.sourceType && other.sourceId === String(source.id))}>
                    {[source.name, source.reference, source.term, source.status].filter(Boolean).join(" · ")}
                  </option>)}
              </select></div>
              <div className={base.field}><label htmlFor={`final-weight-${item.key}`}>Weight (%)</label><input id={`final-weight-${item.key}`} aria-label={`Weight ${index + 1}`} type="number" min=".01" max="100" step=".01" required value={item.weight}
                onChange={(event) => change(item.key, { weight: event.target.value })} /></div>
              <button className={base.iconButton} type="button" aria-label={`Remove component ${index + 1}`} disabled={draft.items.length === 1} onClick={() => setDraft({ ...draft, items: draft.items.filter((other) => other.key !== item.key) })}><X size={15} /></button>
            </fieldset>
          ))}
          <div className={styles.wide}><button className={base.secondary} type="button" disabled={draft.items.length >= 30} onClick={() => setDraft({
            ...draft, items: [...draft.items, { key: Math.max(...draft.items.map((item) => item.key)) + 1, sourceType: "Exam", sourceId: "", weight: "" }],
          })}><Plus size={15} /> Add component</button></div>
          <div className={styles.componentHeading}><div><h3>Calculation rules</h3><p>Publishing requires released marks from the linked assessments.</p></div></div>
          {entries.map((entry) => (
            <div className={base.field} key={entry.key}><label htmlFor={`final-rule-${entry.key}`}>{entry.label}</label>
              <select id={`final-rule-${entry.key}`} value={draft.rules[entry.key]} onChange={(event) => setDraft({ ...draft, rules: { ...draft.rules, [entry.key]: event.target.value } })}>
                {!finalRules[entry.key].some((option) => option === draft.rules[entry.key]) && <option value={draft.rules[entry.key]} disabled>Choose a current policy</option>}
                {finalRules[entry.key].map((option) => <option key={option}>{option}</option>)}
              </select>
            </div>
          ))}
          <div className={styles.wide}><label htmlFor="final-scale">Combined grade scale</label><select id="final-scale" value={draft.rules.combinedScaleId ?? ""} required={draft.rules.passPolicy === "Combined scale bands"}
            onChange={(event) => setDraft({ ...draft, rules: { ...draft.rules, combinedScaleId: Number(event.target.value) || null } })}>
            <option value="">No combined scale</option>{catalog.scales.map((scale) => <option key={scale.id} value={scale.id}>{scale.name} ({scale.version})</option>)}
          </select></div>
        </fieldset>
        <div className={`${base.dialogActions} ${styles.dialogActions}`}>
          <button className={base.secondary} type="button" disabled={busy} onClick={close}>Cancel</button>
          <button className={`${base.primary} ${styles.primary}`} type="submit" disabled={busy || !ready}>{busy ? "Saving…" : draft.id ? "Update draft" : "Save draft"}</button>
        </div>
      </form>
    </dialog>
  );
}
