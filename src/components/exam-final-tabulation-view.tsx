"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, ArrowRight, BadgeCheck, Download, FileSpreadsheet, History, MapPin,
  Printer, RefreshCw, Save, ScrollText, Search, Send, ShieldCheck, X,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import base from "./exam-grades-particular-view.module.css";
import styles from "./exam-final-tabulation-view.module.css";

/**
 * Exam Management > Tabulation Sheet (For Final Result).
 * scheme select > weighted final preview (included exam totals/weights,
 * final %, grade; exceptions flagged) > draft sheet > principal approval =
 * OFFICIAL (snapshot frozen) > publish. Future grading settings never
 * rewrite an approved sheet — the snapshot preserves the approved result.
 */

type ExamDetail = { examName: string; weight: number; maxMarks: number; pct: number | null; status: string };
type SheetRow = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; enteredCount: number; examCount: number; finalPercentage: number | null; grade: string; result: string; promotionEligible?: boolean | null; exceptions: string[]; detail: ExamDetail[] };
type Snapshot = { rows: SheetRow[]; total: number; entered: number; missing: number; passCount: number; failCount: number; specialCount: number; scale: string; components: { examName: string; weight: number; maxMarks: number; enteredCount: number }[]; rules: { missingResultRule: string; passPolicy: string; roundingPolicy: string; promotionEligibilityPolicy: string }; generatedAt: string };
type Scheme = { id: number; schemeNo: string; name: string; className: string; term: string; campus: string; status: string; version: number };
type Sheet = { id: number; sheetNo: string; schemeId: number | null; schemeNo: string; schemeName: string; className: string; term: string; campus: string; rowCount: number; enteredCount: number; missingCount: number; status: string; version: number; parentSheetId: number | null; approvedBy: string; approvedAt: string; publishedAt: string; createdBy: string; hasSnapshot: boolean };
type EventRow = { event: string; actor: string; note: string; createdAt: string };
type Detail = { scheme: Scheme; rules: Snapshot["rules"] | null; preview: Snapshot | null; scaleName: string; sheets: Sheet[]; events: EventRow[] };
type Official = { sheet: Sheet; snapshot: Snapshot | null; canExport: boolean };

const contains = (query: string, values: Array<string | number | null | undefined>) => {
  const term = query.trim().toLowerCase();
  return !term || values.some((value) => String(value ?? "").toLowerCase().includes(term));
};

const outcomeOf = (row: SheetRow) => (row.exceptions.length ? "Exception" : row.result || "—");

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] || character);
}

function printSheet(record: Official) {
  if (!record.snapshot) return false;
  const popup = window.open("", "_blank");
  if (!popup) return false;
  const { sheet, snapshot } = record;
  const columns = ["Student", "Admission", "Section / roll", "Exams", "Final %", "Grade", "Status", "Exceptions"];
  const rows = snapshot.rows.map((row) => [
    row.fullName, row.admissionNo, [row.section, row.rollNumber].filter(Boolean).join(" · "),
    `${row.enteredCount}/${row.examCount}`, row.finalPercentage === null ? "—" : `${row.finalPercentage}%`,
    row.grade, outcomeOf(row), row.exceptions.join(", ") || "—",
  ]);
  popup.opener = null;
  popup.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(sheet.sheetNo)} · Final tabulation</title>
    <style>body{font:13px Georgia,serif;color:#17323c;margin:28px}h1{font-size:22px;margin-bottom:4px}p{margin:4px 0}table{width:100%;border-collapse:collapse;margin-top:14px}th,td{border:1px solid #d5e6e3;padding:7px;text-align:left;overflow-wrap:anywhere}th{background:#e7f4f1}tr{break-inside:avoid}thead{display:table-header-group}</style></head><body>
    <h1>${escapeHtml(sheet.sheetNo)} · ${escapeHtml(sheet.status)} · v${sheet.version}</h1>
    <p>${escapeHtml([sheet.schemeName, sheet.className, sheet.term, sheet.campus].filter(Boolean).join(" · "))}</p>
    <p>${sheet.status === "Draft" ? "Internal draft — not official until the principal approves." : `Approved by ${escapeHtml(sheet.approvedBy)} on ${escapeHtml(sheet.approvedAt)}.${sheet.status === "Published" ? ` Published ${escapeHtml(sheet.publishedAt)}.` : ""}`}</p>
    <p>${snapshot.entered} of ${snapshot.total} computed · ${snapshot.missing} with exceptions · ${snapshot.passCount} passed · ${snapshot.failCount} failed · ${snapshot.specialCount} withheld</p>
    <table><thead><tr>${columns.map((column) => `<th>${column}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${escapeHtml(value)}</td>`).join("")}</tr>`).join("")}</tbody></table>
    <p>Generated ${escapeHtml(snapshot.generatedAt)}. This snapshot stays frozen after approval.</p></body></html>`);
  popup.document.close();
  popup.focus();
  popup.print();
  return true;
}

export default function ExamFinalTabulationView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  return <Workspace key={campus} campus={campus} page={page} />;
}

function Workspace({ campus, page }: { campus: string; page: PageSpec }) {
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [summary, setSummary] = useState({ drafts: 0, official: 0, published: 0, total: 0, schemes: 0 });
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [schemeQuery, setSchemeQuery] = useState("");
  const [schemeStatus, setSchemeStatus] = useState("");
  const [sheetQuery, setSheetQuery] = useState("");
  const [sheetStatus, setSheetStatus] = useState("");
  const [studentQuery, setStudentQuery] = useState("");
  const [outcome, setOutcome] = useState("");
  const [schemeId, setSchemeId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [official, setOfficial] = useState<Official | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [openRows, setOpenRows] = useState<number[]>([]);
  const previewRef = useRef<HTMLElement>(null);
  const openedLink = useRef(false);
  const jump = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const response = await fetch("/api/exam-management/tabulation-sheet/for-final-result", { cache: "no-store", signal });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Schemes could not be loaded.");
      if (signal?.aborted) return;
      setSchemes((payload as { schemes: Scheme[] }).schemes);
      setSheets((payload as { sheets: Sheet[] }).sheets);
      setSummary((payload as { summary: typeof summary }).summary);
      setIsAdmin((payload as { userRole: string }).userRole === "admin");
      setError("");
    } catch (err) {
      if (signal?.aborted) return;
      setError(err instanceof Error ? err.message : "Schemes could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openDetail = useCallback(async (id: string) => {
    if (!id) return setDetail(null);
    try {
      const response = await fetch(`/api/exam-management/tabulation-sheet/for-final-result?schemeId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The scheme could not be loaded.");
      setDetail(payload as Detail);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The scheme could not be loaded.");
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    const requested = new URLSearchParams(window.location.search).get("schemeId");
    if (!requested || openedLink.current) return;
    openedLink.current = true;
    if (!schemes.some((scheme) => String(scheme.id) === requested)) {
      setError("That final scheme is not available in this campus, or it is still waiting for approval.");
      return;
    }
    jump.current = true;
    setSchemeId(requested);
    void openDetail(requested);
  }, [loading, openDetail, schemes]);

  useEffect(() => {
    if (!detail || !jump.current) return;
    jump.current = false;
    previewRef.current?.focus({ preventScroll: true });
    previewRef.current?.scrollIntoView({ block: "start" });
  }, [detail]);

  const openSheet = useCallback(async (id: number) => {
    setDialogError("");
    try {
      const response = await fetch(`/api/exam-management/tabulation-sheet/for-final-result?sheetId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The sheet could not be loaded.");
      setOfficial(payload as Official);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The sheet could not be loaded.");
    }
  }, []);

  const act = async (kind: string, args: Record<string, unknown>) => {
    setBusy(true);
    setDialogError("");
    setNote("");
    try {
      const response = await fetch("/api/exam-management/tabulation-sheet/for-final-result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, ...args }),
      });
      const payload = await response.json() as { error?: string; message?: string; csv?: string; filename?: string; sheetId?: number };
      if (!response.ok) throw new Error(payload.error || "Action failed.");
      if (kind === "export" && payload.csv) {
        const url = URL.createObjectURL(new Blob(["\uFEFF", payload.csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = payload.filename || "final-tabulation.csv";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 2000);
        setNote("Internal CSV exported.");
      } else {
        setNote(payload.message || "Done.");
      }
      await load();
      if (schemeId) await openDetail(schemeId);
      if (payload.sheetId) await openSheet(payload.sheetId);
      else if (official) await openSheet(official.sheet.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Action failed.";
      if (official) setDialogError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const selectScheme = (id: number) => {
    const next = String(id);
    if (next === schemeId && detail) {
      previewRef.current?.focus({ preventScroll: true });
      previewRef.current?.scrollIntoView({ block: "start" });
      return;
    }
    jump.current = true;
    setSchemeId(next);
    setDetail(null);
    setStudentQuery("");
    setOutcome("");
    setOpenRows([]);
    void openDetail(next);
  };

  const visibleSchemes = schemes.filter((scheme) => (!schemeStatus || scheme.status === schemeStatus) &&
    contains(schemeQuery, [scheme.name, scheme.schemeNo, scheme.className, scheme.term, scheme.campus]));
  const visibleSheets = sheets.filter((sheet) => (!sheetStatus || sheet.status === sheetStatus) &&
    contains(sheetQuery, [sheet.sheetNo, sheet.schemeName, sheet.schemeNo, sheet.className, sheet.term]));
  const visibleRows = detail?.preview?.rows.filter((row) => contains(studentQuery, [row.fullName, row.admissionNo, row.rollNumber, row.section]) &&
    (!outcome || outcomeOf(row) === outcome)) ?? [];
  const draft = detail?.sheets.find((sheet) => sheet.status === "Draft");
  const disabled = loading || busy;
  const metrics = [
    ["Approved schemes", summary.schemes, ScrollText],
    ["Draft sheets", summary.drafts, FileSpreadsheet],
    ["Official sheets", summary.official, ShieldCheck],
    ["Published sheets", summary.published, Send],
    ["All versions", summary.total, History],
  ] as const;

  return (
    <section className={`${base.workspace} ${styles.workspace}`}>
      <header className={`${base.hero} ${styles.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><ScrollText size={16} /> {page.module}</p>
          <h1>{page.title}</h1>
          <p>Open an approved final scheme, inspect each exam weight and exception, then freeze the result the principal publishes.</p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} type="button" disabled={disabled} onClick={() => { setNote(""); void load(); }}>
              <RefreshCw size={15} className={loading ? base.spin : undefined} /> Refresh
            </button>
            <a className={`${base.secondary} ${styles.heroLink}`} href="#final-sheet-archive">Saved sheets <ArrowRight size={15} /></a>
          </div>
        </div>
        <div className={styles.art} aria-hidden="true">
          <div className={styles.ledger}><i /><i /><i /></div>
          <div className={styles.seal}><span><BadgeCheck size={22} /></span></div>
        </div>
      </header>

      {error ? <p className={base.error} role="alert">{error}</p> : null}
      {note ? <p className={base.notice} role="status">{note}</p> : null}

      <div className={styles.metrics} aria-label="Final tabulation workload">
        {metrics.map(([label, count, Icon]) => (
          <div key={label}><span><Icon size={16} /></span><div><small>{label}</small><strong>{count}</strong></div></div>
        ))}
      </div>

      <section className={base.panel} aria-labelledby="final-scheme-heading">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><ScrollText size={18} /></span><div>
            <h2 id="final-scheme-heading">1 · Choose a final scheme</h2>
            <p>Only approved and published schemes can be tabulated.</p>
          </div></div>
          <span className={base.campus}><MapPin size={14} /> {campus || "All campuses"}</span>
        </div>
        <ol className={styles.flow}>
          <li><b>1</b> Scheme</li>
          <li><b>2</b> Exceptions</li>
          <li><b>3</b> Official snapshot</li>
          <li><b>4</b> Publish</li>
        </ol>
        <div className={styles.filters}>
          <label className={base.search}><Search size={15} /><input type="search" aria-label="Search final schemes" placeholder="Scheme, class, or term" value={schemeQuery} onChange={(event) => setSchemeQuery(event.target.value)} /></label>
          <select aria-label="Filter schemes by status" value={schemeStatus} onChange={(event) => setSchemeStatus(event.target.value)}>
            <option value="">All statuses</option>
            <option>Approved</option>
            <option>Published</option>
          </select>
        </div>
        {visibleSchemes.length ? (
          <ul className={styles.schemeList}>
            {visibleSchemes.map((scheme) => (
              <li key={scheme.id}>
                <button className={styles.scheme} type="button" aria-pressed={schemeId === String(scheme.id)} onClick={() => selectScheme(scheme.id)}>
                  <span><strong>{scheme.name}</strong><small>{scheme.schemeNo} · v{scheme.version}</small></span>
                  <span><strong>{[scheme.className, scheme.term].filter(Boolean).join(" · ") || "—"}</strong><small>{scheme.campus || "All campuses"}</small></span>
                  <span className={base.badge} data-status={scheme.status}>{scheme.status}</span>
                  <span className={styles.rowActions}>Open <ArrowRight size={14} /></span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className={base.empty}>
            <p>{loading ? "Loading schemes…" : schemes.length ? "No schemes match these filters." : "No approved final schemes in this campus yet."}</p>
            {!loading && !schemes.length ? <Link href="/exam-management/exam-grades/for-final-result">Approve a scheme in Exam Grades <ArrowRight size={14} /></Link> : null}
          </div>
        )}
      </section>

      {detail ? (
        <section className={base.panel} tabIndex={-1} ref={previewRef} aria-labelledby="final-preview-heading">
          <div className={base.panelHead}>
            <div className={base.heading}><span className={base.icon}><AlertTriangle size={18} /></span><div>
              <h2 id="final-preview-heading">2 · {detail.scheme.name}</h2>
              <p>{[detail.scheme.className, detail.scheme.term, detail.scheme.campus, detail.scaleName ? `scale ${detail.scaleName}` : "no grading scale"].filter(Boolean).join(" · ")}</p>
            </div></div>
            <span className={base.badge} data-status={detail.scheme.status}>{detail.scheme.status}</span>
          </div>
          {detail.rules ? (
            <div className={styles.facts}>
              <div><small>Missing marks</small><strong>{detail.rules.missingResultRule || "—"}</strong></div>
              <div><small>Pass policy</small><strong>{detail.rules.passPolicy || "—"}</strong></div>
              <div><small>Rounding</small><strong>{detail.rules.roundingPolicy || "—"}</strong></div>
              <div><small>Promotion</small><strong>{detail.rules.promotionEligibilityPolicy || "—"}</strong></div>
            </div>
          ) : null}
          {detail.preview?.components.length ? (
            <div className={styles.weights}>
              {detail.preview.components.map((component) => (
                <div key={component.examName}>
                  <span><strong>{component.examName}</strong><small>Max {component.maxMarks} · {component.enteredCount} entered</small></span>
                  <b>{component.weight}%</b>
                  <span className={styles.track}><i style={{ width: `${Math.max(4, Math.min(100, component.weight))}%` }} /></span>
                </div>
              ))}
            </div>
          ) : null}
          {detail.preview ? (
            <>
              <div className={styles.counts}>
                <span>Computed<b>{detail.preview.entered}/{detail.preview.total}</b></span>
                <span>Exceptions<b>{detail.preview.missing}</b></span>
                <span>Pass<b>{detail.preview.passCount}</b></span>
                <span>Fail<b>{detail.preview.failCount}</b></span>
                <span>Withheld<b>{detail.preview.specialCount}</b></span>
              </div>
              <div className={styles.filters}>
                <label className={base.search}><Search size={15} /><input type="search" aria-label="Search students in the preview" placeholder="Student, admission, or roll" value={studentQuery} onChange={(event) => setStudentQuery(event.target.value)} /></label>
                <select aria-label="Filter preview by outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)}>
                  <option value="">All outcomes</option>
                  <option>Pass</option>
                  <option>Fail</option>
                  <option>Exception</option>
                  <option>Not Entered</option>
                  <option>Withheld</option>
                  <option>Excluded</option>
                </select>
              </div>
              {visibleRows.length ? (
                <ResultTable rows={visibleRows} openRows={openRows} toggle={(id) => setOpenRows((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])} />
              ) : <p className={base.empty}>{detail.preview.rows.length ? "No students match these filters." : "This scheme has no students in its class and campus."}</p>}
              <div className={base.actions}>
                <button className={styles.primary} type="button" disabled={disabled} onClick={() => void act("generate-draft", { schemeId: Number(schemeId) })}>
                  <Save size={14} /> {draft ? "Refresh draft sheet" : "Generate draft sheet"}
                </button>
                {isAdmin && draft ? (
                  <button className={styles.primary} type="button" disabled={disabled} onClick={() => {
                    if (window.confirm(`Approve ${draft.sheetNo} as the official snapshot? Future grading changes will not rewrite it.`)) void act("approve-sheet", { sheetId: draft.id });
                  }}>
                    <ShieldCheck size={14} /> Approve as official
                  </button>
                ) : null}
              </div>
            </>
          ) : <p className={base.empty}>This scheme has no live preview yet.</p>}
          {detail.events.length ? (
            <ol className={styles.timeline} aria-label="Sheet history">
              {detail.events.map((event, index) => (
                <li key={`${event.createdAt}-${index}`}><div><strong>{event.event}</strong><small>{[event.actor, event.createdAt, event.note].filter(Boolean).join(" · ")}</small></div></li>
              ))}
            </ol>
          ) : null}
        </section>
      ) : null}

      <section id="final-sheet-archive" className={base.panel} aria-labelledby="final-sheets-heading">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><FileSpreadsheet size={18} /></span><div>
            <h2 id="final-sheets-heading">3 · Saved sheets</h2>
            <p>Official and published sheets keep the rows that were approved.</p>
          </div></div>
        </div>
        <div className={styles.filters}>
          <label className={base.search}><Search size={15} /><input type="search" aria-label="Search saved sheets" placeholder="Sheet number, scheme, or class" value={sheetQuery} onChange={(event) => setSheetQuery(event.target.value)} /></label>
          <select aria-label="Filter sheets by status" value={sheetStatus} onChange={(event) => setSheetStatus(event.target.value)}>
            <option value="">All statuses</option>
            <option>Draft</option>
            <option>Official</option>
            <option>Published</option>
          </select>
        </div>
        {visibleSheets.length ? (
          <ul className={styles.sheetList}>
            {visibleSheets.map((sheet) => (
              <li className={styles.sheet} key={sheet.id}>
                <span><strong>{sheet.sheetNo}</strong><small>v{sheet.version}{sheet.parentSheetId ? " · new version" : ""} · {sheet.createdBy || "office"}</small></span>
                <span><strong>{sheet.schemeName}</strong><small>{[sheet.className, sheet.term, sheet.campus].filter(Boolean).join(" · ")}</small></span>
                <span><strong>{sheet.enteredCount}/{sheet.rowCount}</strong><small className={sheet.missingCount ? styles.missing : undefined}>{sheet.missingCount} exceptions</small></span>
                <span className={base.badge} data-status={sheet.status}>{sheet.status}</span>
                <span className={styles.rowActions}>
                  <button className={base.secondary} type="button" disabled={disabled} onClick={() => void openSheet(sheet.id)}>View</button>
                  {isAdmin && sheet.hasSnapshot ? <button className={base.secondary} type="button" disabled={disabled} onClick={() => void act("export", { sheetId: sheet.id })}><Download size={13} /> Export</button> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : <p className={base.empty}>{loading ? "Loading saved sheets…" : sheets.length ? "No sheets match these filters." : "No final tabulation sheets have been saved."}</p>}
      </section>

      {official ? (
        <SheetDialog record={official} busy={busy} error={dialogError} note={note} isAdmin={isAdmin}
          close={() => { setOfficial(null); setDialogError(""); }}
          print={() => { if (!printSheet(official)) setDialogError("Allow pop-ups to open the printable sheet."); }}
          download={() => void act("export", { sheetId: official.sheet.id })}
          publish={() => {
            if (window.confirm(`Publish ${official.sheet.sheetNo}? Parents and reports will use this frozen snapshot.`)) void act("publish-sheet", { sheetId: official.sheet.id });
          }} />
      ) : null}
    </section>
  );
}

function ResultTable({ rows, openRows, toggle }: { rows: SheetRow[]; openRows: number[]; toggle: (id: number) => void }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.results} aria-label="Live final result preview">
        <thead>
          <tr><th>Student</th><th>Exams</th><th>Final %</th><th>Grade</th><th>Status</th><th>Included exams</th></tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const open = openRows.includes(row.studentId);
            return (
              <tr key={row.studentId} data-flag={row.exceptions.length ? "exception" : undefined}>
                <th scope="row"><strong>{row.fullName}</strong><small>{[row.admissionNo, row.section, row.rollNumber].filter(Boolean).join(" · ")}</small></th>
                <td data-label="Exams">{row.enteredCount}/{row.examCount}</td>
                <td data-label="Final %">{row.finalPercentage === null ? "—" : `${row.finalPercentage}%`}</td>
                <td data-label="Grade"><strong>{row.grade || "—"}</strong></td>
                <td data-label="Status"><span className={base.badge} data-status={outcomeOf(row)}>{outcomeOf(row)}</span>{row.exceptions.length ? <small>{row.exceptions.join(", ")}</small> : null}</td>
                <td data-label="Included exams">
                  <button className={styles.toggle} type="button" aria-expanded={open} onClick={() => toggle(row.studentId)}>{open ? "Hide" : "Breakdown"}</button>
                  {open ? (
                    <div className={styles.breakdown}>
                      {row.detail.map((exam) => (
                        <span key={exam.examName}><b>{exam.examName}</b> {exam.weight}% · {exam.pct === null ? exam.status : `${exam.pct}%`}</span>
                      ))}
                      <span><b>Promotion</b> {row.promotionEligible == null ? "—" : row.promotionEligible ? "Eligible" : "Not eligible"}</span>
                    </div>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SheetDialog({ record, busy, error, note, isAdmin, close, print, download, publish }: {
  record: Official; busy: boolean; error: string; note: string; isAdmin: boolean;
  close: () => void; print: () => void; download: () => void; publish: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [openRows, setOpenRows] = useState<number[]>([]);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const { sheet, snapshot } = record;
  return (
    <dialog ref={dialog} className={`${base.dialog} ${styles.dialog}`} aria-labelledby="final-sheet-title" onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
      <header className={base.dialogHead}>
        <h2 id="final-sheet-title">{sheet.sheetNo} · {sheet.status} · v{sheet.version}</h2>
        <button className={base.iconButton} type="button" aria-label="Close sheet" disabled={busy} onClick={close}><X size={17} /></button>
      </header>
      <div className={base.dialogBody}>
        <p>{[sheet.schemeName, sheet.className, sheet.term, sheet.campus].filter(Boolean).join(" · ")}</p>
        <p className={styles.callout} data-draft={sheet.status === "Draft"}>
          {sheet.status === "Draft"
            ? "Draft working copy. Refresh it before approval so the latest exam marks are included."
            : `Official snapshot approved by ${sheet.approvedBy || "the principal"} on ${sheet.approvedAt || "—"}.${sheet.status === "Published" ? ` Published ${sheet.publishedAt}.` : ""} Future grading settings will not rewrite these rows.`}
        </p>
        {error ? <p className={base.error} role="alert">{error}</p> : null}
        {note ? <p className={base.notice} role="status">{note}</p> : null}
        {snapshot ? (
          <>
            <div className={styles.counts}>
              <span>Computed<b>{snapshot.entered}/{snapshot.total}</b></span>
              <span>Exceptions<b>{snapshot.missing}</b></span>
              <span>Pass<b>{snapshot.passCount}</b></span>
              <span>Fail<b>{snapshot.failCount}</b></span>
              <span>Saved<b>{snapshot.generatedAt}</b></span>
            </div>
            <ResultTable rows={snapshot.rows} openRows={openRows} toggle={(id) => setOpenRows((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])} />
          </>
        ) : <p className={base.empty}>This sheet has no saved rows for your account.</p>}
        <div className={base.dialogActions}>
          {snapshot ? <button className={base.secondary} type="button" disabled={busy} onClick={print}><Printer size={14} /> Print</button> : null}
          {snapshot && record.canExport ? <button className={base.secondary} type="button" disabled={busy} onClick={download}><Download size={14} /> Export CSV</button> : null}
          {isAdmin && sheet.status === "Official" ? <button className={styles.primary} type="button" disabled={busy} onClick={publish}><Send size={14} /> Publish</button> : null}
        </div>
      </div>
    </dialog>
  );
}
