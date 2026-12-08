"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowDown, ArrowRight, BookOpenCheck, FileCheck2, FileDown, FileSpreadsheet, Printer, RefreshCw, Search, ShieldCheck, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import type { FinalPrintDetail, FinalPrintScheme, FinalPrintStudent } from "@/lib/final-exam-print";
import { downloadMarksheets } from "./download-exam-marksheets";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import paperStyles from "./exam-print-marksheets-view.module.css";
import styles from "./exam-final-print-marksheets-view.module.css";

const endpoint = "/api/exam-management/print-marksheets/for-final-result";

class MarksheetRequestError extends Error {
  constructor(message: string, readonly detail?: FinalPrintDetail, readonly status?: number) {
    super(message);
  }
}

async function request<T>(signal: AbortSignal, path = "", options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + path, { cache: "no-store", ...options, signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new MarksheetRequestError(data?.error || "Final marksheets could not be loaded.", data?.detail, response.status);
  return data;
}

export default function ExamFinalPrintMarksheetsView() {
  const campus = useCampusValue();
  return <Workspace key={campus} campus={campus} />;
}

function Workspace({ campus }: { campus: string }) {
  const [schemes, setSchemes] = useState<FinalPrintScheme[]>([]);
  const [detail, setDetail] = useState<FinalPrintDetail | null>(null);
  const [schemeId, setSchemeId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState("");
  const [signature, setSignature] = useState("physical");
  const [search, setSearch] = useState("");
  const [className, setClassName] = useState("");
  const [busy, setBusy] = useState<"directory" | "roster" | "issue" | "print" | "pdf" | null>("directory");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const preview = useRef<HTMLElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const focusPreview = useRef(false);

  const refresh = useCallback(async (id: number | null, directory: boolean) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setBusy(directory ? "directory" : "roster");
    setNotice("");
    setError("");
    setDetail(null);
    setSchemeId(id);
    try {
      if (directory) {
        const data = await request<{ schemes: FinalPrintScheme[] }>(signal);
        if (signal.aborted) return;
        setSchemes(data.schemes);
        setClassName((current) => data.schemes.some((scheme) => scheme.className === current) ? current : "");
        if (id !== null && !data.schemes.some((scheme) => scheme.id === id)) {
          setSchemeId(null);
          setStudentId("");
          throw new Error("The selected scheme is no longer available.");
        }
      }
      if (id !== null) {
        const result = await request<FinalPrintDetail>(signal, `?schemeId=${id}`);
        if (signal.aborted) return;
        setDetail(result);
        setStudentId((current) => result.students.some((student) => String(student.id) === current) ? current : "");
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "The final-result directory could not be loaded.");
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(null, true);
    return () => active.current?.abort();
  }, [refresh]);

  useEffect(() => {
    if (detail && focusPreview.current) {
      focusPreview.current = false;
      preview.current?.focus();
    }
  }, [detail]);

  const needle = search.trim().toLowerCase();
  const visibleSchemes = schemes.filter((scheme) => (!className || scheme.className === className) &&
    [scheme.name, scheme.schemeNo, scheme.className, scheme.campus, scheme.academicYear, scheme.term, `v${scheme.version}`]
      .some((value) => value.toLowerCase().includes(needle)));
  const classes = [...new Set(schemes.map((scheme) => scheme.className).filter(Boolean))].sort();
  const visibleStudents = detail?.students.filter((student) => !studentId || String(student.id) === studentId) ?? [];
  const eligible = visibleStudents.filter((student) => student.result !== null);
  const issued = eligible.filter((student) => student.issue);
  const toIssue = eligible.length - issued.length;
  const unavailable = visibleStudents.length - eligible.length;
  const canOutput = issued.length > 0 && toIssue === 0 && signature === "physical";
  const metrics = [
    { title: "Published schemes", value: schemes.length, icon: FileSpreadsheet },
    { title: "Eligible students", value: detail?.students.filter((student) => student.result).length, icon: Users },
    { title: "Numbered results", value: detail?.students.filter((student) => student.issue).length, icon: FileCheck2 },
    { title: "Selected for output", value: detail ? eligible.length : undefined, icon: Printer },
  ];

  const action = async (kind: "issue" | "print" | "pdf") => {
    if (busy || !detail || signature !== "physical") return;
    const area = paper.current;
    if (kind === "issue") {
      if (!detail.canIssue || !toIssue || !window.confirm(`Issue ${toIssue} numbered marksheet(s) for physical signing?`)) return;
    } else if (!canOutput || !area) return;

    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setBusy(kind);
    setError("");
    setNotice("");
    try {
      if (kind === "issue") {
        const result = await request<{ detail: FinalPrintDetail; issuedCount: number }>(signal, "", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schemeId: detail.scheme.id, revision: detail.revision, signature, studentIds: eligible.map((student) => student.id) }),
        });
        if (signal.aborted) return;
        setDetail(result.detail);
        setNotice(result.issuedCount ? `${result.issuedCount} numbered marksheet(s) issued. Print or download the selected copies.` : "The selected marksheets were already issued.");
        return;
      }
      const fresh = await request<FinalPrintDetail>(signal, `?schemeId=${detail.scheme.id}`);
      if (signal.aborted) return;
      if (JSON.stringify(fresh) !== JSON.stringify(detail)) {
        setDetail(fresh);
        setNotice("The scheme or available results changed. Review the refreshed copies before printing.");
        return;
      }
      if (!area || area !== paper.current) return;
      await Promise.all(Array.from(area.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
      if (signal.aborted || area !== paper.current) return;
      if (kind === "print") window.print();
      else {
        const reference = detail.scheme.schemeNo.replace(/[^a-z0-9_-]/gi, "-") || String(detail.scheme.id);
        await downloadMarksheets(area, `${reference}-v${detail.scheme.version}-final-marksheets.pdf`, signal);
        if (!signal.aborted) setNotice(`${issued.length} numbered marksheet(s) downloaded.`);
      }
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof MarksheetRequestError) {
        if (err.detail) setDetail(err.detail);
        if (err.status === 404) setDetail(null);
      }
      setError(err instanceof Error ? err.message : "The requested action could not be completed.");
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  };

  return <section className={`${base.workspace} ${tabulation.workspace}`}>
    <header className={`${base.hero} ${tabulation.hero}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><FileSpreadsheet size={17} /> Exam management</p>
        <h1>Print final marksheets</h1>
        <p>Review a published final result, issue numbered copies, and print or download marksheets for signing.</p>
        <div className={base.heroActions}>
          <button className={base.heroPrimary} type="button" disabled={!!busy} onClick={() => void refresh(schemeId, true)}>
            <RefreshCw size={15} className={busy === "directory" ? base.spin : undefined} /> {busy === "directory" ? "Refreshing…" : "Refresh"}
          </button>
          <a className={`${base.secondary} ${tabulation.heroLink}`} href="#final-marksheet-directory">Browse schemes <ArrowDown size={15} /></a>
        </div>
      </div>
      <div className={tabulation.art} aria-hidden="true"><div><FileSpreadsheet size={44} /></div><span><Printer size={25} /></span></div>
    </header>

    {error && <p className={base.error} role="alert">{error}</p>}
    {notice && <p className={base.notice} role="status">{notice}</p>}
    <div className={tabulation.metrics} aria-label="Final marksheet totals">
      {metrics.map(({ title, value, icon: Icon }) => <div key={title}><span><Icon aria-hidden="true" size={17} /></span>
        <div><small>{title}</small><strong>{value ?? "—"}</strong></div></div>)}
    </div>
    <div className={paperStyles.policy}>
      <span className={base.icon}><ShieldCheck size={18} /></span>
      <p><strong>Publication and signing</strong><small>Each issued copy has a permanent number for its scheme version. Copies include lines for physical signatures.</small></p>
    </div>

    <section className={base.panel} id="final-marksheet-directory" aria-labelledby="final-marksheet-schemes" aria-busy={busy === "directory"}>
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div>
        <h2 id="final-marksheet-schemes">Published scheme directory</h2><p>Open a result version to review its marksheets.</p>
      </div></div><span className={base.campus}>{campus || "All campuses"} · {visibleSchemes.length} of {schemes.length}</span></div>
      <div className={tabulation.filters}>
        <label className={base.search}><Search size={15} />
          <input aria-label="Search final schemes" type="search" placeholder="Scheme, class, term, or version" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <select aria-label="Filter schemes by class" value={className} onChange={(event) => setClassName(event.target.value)}>
          <option value="">All classes</option>{classes.map((name) => <option key={name}>{name}</option>)}
        </select>
      </div>
      {visibleSchemes.length ? <ul className={tabulation.examList}>
        {visibleSchemes.map((scheme) => <li key={scheme.id}><button type="button" aria-label={`Open ${scheme.name} v${scheme.version}`} aria-pressed={schemeId === scheme.id}
          disabled={!!busy} onClick={() => {
            if (detail?.scheme.id === scheme.id) { preview.current?.focus(); return; }
            focusPreview.current = true;
            setStudentId("");
            void refresh(scheme.id, false);
          }}>
          <span><strong>{scheme.name}</strong><small>{[scheme.schemeNo, scheme.publishedDate].filter(Boolean).join(" · ")}</small></span>
          <span><strong>{[scheme.className, scheme.term].filter(Boolean).join(" · ")}</strong><small>{[scheme.campus, scheme.academicYear].filter(Boolean).join(" · ")}</small></span>
          <span className={tabulation.rowBadges}><span className={tabulation.supp}>v{scheme.version}</span><span className={base.badge} data-status="Published">Published</span><ArrowRight size={14} /></span>
        </button></li>)}
      </ul> : <div className={base.empty}>
        <p>{busy === "directory" ? "Loading published schemes…" : schemes.length ? "No schemes match these filters." : error ? "Refresh to try loading schemes again." : "No final-result schemes are published for this campus."}</p>
        {!busy && !error && !schemes.length && <Link href="/exam-management/exam-grades/for-final-result">Open Exam Grades <ArrowRight size={14} /></Link>}
      </div>}
    </section>

    {busy === "roster" && <p className={base.notice} role="status">Loading final results…</p>}
    {detail && <section className={base.panel} tabIndex={-1} ref={preview} aria-labelledby="final-marksheet-preview">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><FileCheck2 size={18} /></span><div>
        <h2 id="final-marksheet-preview">Final marksheet preview</h2>
        <p>{[detail.scheme.name, detail.scheme.className, detail.scheme.term].filter(Boolean).join(" · ")}</p>
      </div></div><span className={base.badge} data-status="Published">Published · v{detail.scheme.version}</span></div>
      <div className={paperStyles.controls}>
        <label><span id="final-marksheet-student">Student</span><select aria-labelledby="final-marksheet-student" value={studentId} disabled={!!busy} onChange={(event) => setStudentId(event.target.value)}>
          <option value="">All students ({detail.students.length})</option>
          {detail.students.map((student) => <option key={student.id} value={student.id}>{student.name} ({student.admissionNo})</option>)}
        </select></label>
        <label><span id="final-marksheet-signature">Signature policy</span><select aria-labelledby="final-marksheet-signature" aria-describedby="final-marksheet-signature-note" value={signature} disabled={!!busy} onChange={(event) => setSignature(event.target.value)}>
          <option value="">Select a signature policy</option><option value="physical">Physical signatures required</option>
          <option value="digital" disabled>Approved digital signature · unavailable</option>
        </select></label>
      </div>
      <p className={paperStyles.smallNote} id="final-marksheet-signature-note">Digital signing requires an approved signing service.</p>
      {visibleStudents.length > 0 && <div className={tabulation.tableWrap}><table className={tabulation.results} aria-label="Final result roster">
        <thead><tr><th scope="col">Student</th><th scope="col">Final result</th><th scope="col">Promotion recommendation</th><th scope="col">Issue status</th></tr></thead>
        <tbody>{visibleStudents.map((student) => <tr key={student.id}>
          <th scope="row"><strong>{student.name}</strong><small>{student.admissionNo} · {student.section || "—"}</small></th>
          <td data-label="Final result">{student.result ? `${student.result.percentage}% · ${student.result.grade} · ${student.outcome}` : student.outcome}</td>
          <td data-label="Promotion recommendation">{student.result?.promotionRecommendation || "—"}</td>
          <td data-label="Issue status">{student.issue?.number || (student.result ? "Ready to issue" : "Unavailable")}</td>
        </tr>)}</tbody>
      </table></div>}

      <div className={paperStyles.output} aria-live="polite">
        <div><strong>{issued.length} issued · {toIssue} ready to issue</strong>
          {unavailable > 0 && <small>{unavailable} unavailable for issue. See the result status above.</small>}
          {!visibleStudents.length && <small>No students are enrolled in the selected scheme.</small>}
          {!detail.canIssue && toIssue > 0 && <small>An administrator can issue these copies.</small>}
        </div>
        <div className={base.actions}>
          <button className={tabulation.primary} type="button" disabled={!!busy || !detail.canIssue || !toIssue || signature !== "physical"} onClick={() => void action("issue")}>
            <FileCheck2 size={15} /> {busy === "issue" ? "Issuing…" : "Issue numbered copies"}
          </button>
          <button className={base.secondary} type="button" disabled={!!busy || !canOutput} onClick={() => void action("print")}><Printer size={15} /> Print</button>
          <button className={base.secondary} type="button" disabled={!!busy || !canOutput} onClick={() => void action("pdf")}><FileDown size={15} /> {busy === "pdf" ? "Creating PDF…" : "Download PDF"}</button>
        </div>
      </div>

      {eligible.length > 0 && <div className={canOutput ? paperStyles.printArea : styles.previewStack} ref={paper} aria-label="Selected marksheets">
        {eligible.map((student) => <Marksheet key={student.id} detail={detail} student={student} />)}
      </div>}
    </section>}
  </section>;
}

function Marksheet({ detail, student }: { detail: FinalPrintDetail; student: FinalPrintStudent }) {
  const { scheme, school } = detail;
  const { result, issue } = student;
  if (!result) return null;
  const facts = [
    ["Admission no.", student.admissionNo], ["Roll no.", student.rollNumber],
    ["Class / section", [scheme.className, student.section].filter(Boolean).join(" / ")],
    [issue ? "Issued on" : "Published on", issue?.date || scheme.publishedDate],
  ];
  return <article className={paperStyles.sheet} data-template={detail.template}>
    <header className={paperStyles.sheetHeader}>
      <div>{school.logo && <Image src={school.logo} width={48} height={48} unoptimized alt="" />}
        <span><strong>{school.name}</strong><small>{[scheme.campus, scheme.academicYear, scheme.term].filter(Boolean).join(" · ")}</small></span>
      </div>
      <b data-official={Boolean(issue)}>{issue ? issue.number : "Preview · Awaiting issue"}</b>
    </header>
    <h3>Final result marksheet</h3>
    <p className={paperStyles.examTitle}>{scheme.name} · {scheme.schemeNo} · v{scheme.version}</p>
    <p className={paperStyles.student}>{student.name}</p>
    <dl className={paperStyles.facts}>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}</dl>
    <table className={`${paperStyles.marks} ${styles.componentTable}`} aria-label="Weighted components">
      <thead><tr><th scope="col">Component</th><th scope="col">Marks</th><th scope="col">Weight</th><th scope="col">Result</th></tr></thead>
      <tbody>{result.components.map((item, index) => <tr key={`${item.sourceType}-${index}`}>
        <th scope="row">{item.examName}<small>{[item.sourceType, item.subject].filter(Boolean).join(" · ")}</small></th>
        <td>{item.obtained === null ? "—" : `${item.obtained} / ${item.maxMarks}`}</td><td>{item.weight}%</td>
        <td>{item.status === "Entered" ? `${item.pct}%` : item.status}</td>
      </tr>)}</tbody>
    </table>
    <div className={paperStyles.sheetResult}>
      <div><small>Final percentage</small><strong>{result.percentage}%</strong></div>
      <div><small>Grade</small><strong>{result.grade}</strong></div>
      <div><small>Outcome</small><strong>{result.outcome}</strong></div>
      {result.position && <div><small>{result.position.scope} position</small><strong>{result.position.number}</strong></div>}
    </div>
    <dl className={paperStyles.remarks}>
      <div><dt>Promotion eligibility</dt><dd>{result.promotionEligible === null ? "—" : result.promotionEligible ? "Eligible" : "Not eligible"}</dd></div>
      {result.promotionRecommendation && <div><dt>Approved promotion recommendation</dt><dd>{result.promotionRecommendation}</dd></div>}
      {result.remarks.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    {issue ? <footer className={paperStyles.signatures}><span>Class teacher</span><span>Exam coordinator</span><span>Principal</span></footer> :
      <p className={paperStyles.draftStamp}>PREVIEW — AWAITING ISSUE</p>}
  </article>;
}

