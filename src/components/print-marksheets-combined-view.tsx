"use client";

import Image from "next/image";
import { ArrowDown, ArrowRight, BookOpenCheck, FileCheck2, Layers3, MapPin, Printer, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import styles from "./print-marksheets-view.module.css";
import combined from "./print-marksheets-combined-view.module.css";

type Scheme = {
  id: number; schemeNo: string; name: string; className: string; term: string;
  academicYear: string; campus: string; status: string; version: number;
};
type TestDetail = {
  testName: string; subjectName: string; testId: number; weight: number; maxMarks: number;
  obtained: number | null; status: string; pct: number | null; weighted: number | null;
};
type Student = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; gender: string;
  dateOfBirth: string; guardianName: string; detail: TestDetail[]; combinedPercentage: number | null;
  grade: string; result: string; position: number | null; tieNote: string; classRemarks: string;
  strengths: string; improvements: string;
};
type Version = "latest" | "original";
type MarksheetData = {
  scheme: Scheme; versionMode: Version; originalAvailable: boolean; isOfficial: boolean;
  students: Student[]; school: { name: string; logo: string };
};

const API = "/api/test-management/print-marksheets/combined-test-result";
const pickerId = "combined-marksheet-schemes";
const previewId = "combined-marksheet-preview";
const filters = ["All schemes", "Published", "Approved"] as const;
const score = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const displayPercent = (value: number | null) => value === null ? "—" : score.format(value) + "%";

async function fetchMarksheet<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(API + path, { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Marksheets could not be loaded.");
  return payload as T;
}

function jumpTo(id: string) {
  const section = document.getElementById(id);
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}

export default function PrintMarksheetsCombinedView() {
  const campus = useCampusValue();
  return <CombinedMarksheetWorkspace campus={campus} key={campus} />;
}

function CombinedMarksheetWorkspace({ campus }: { campus: string }) {
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [selected, setSelected] = useState<Scheme | null>(null);
  const [data, setData] = useState<MarksheetData | null>(null);
  const [version, setVersion] = useState<Version>("latest");
  const [studentId, setStudentId] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]>("All schemes");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<"list" | "preview" | null>("list");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const paper = useRef<HTMLDivElement>(null);
  const jump = useRef(false);

  const load = useCallback(async (action: "list" | "preview", scheme: Scheme | null, mode: Version) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(action);
    setError("");
    setData(null);
    setSelected(scheme);
    setVersion(mode);

    try {
      if (action === "list") {
        const next = await fetchMarksheet<{ schemes: Scheme[] }>("", signal);
        if (signal.aborted) return;
        setSchemes(next.schemes);
        if (scheme) {
          const current = next.schemes.find((item) => item.id === scheme.id);
          if (!current) {
            setSelected(null);
            setStudentId("");
            setError("The selected scheme is no longer available. Choose another scheme.");
            return;
          }
          setSelected(current);
        }
      }
      if (scheme) {
        const params = new URLSearchParams({ schemeId: String(scheme.id), version: mode });
        const next = await fetchMarksheet<MarksheetData>("?" + params, signal);
        if (signal.aborted) return;
        setData(next);
        setStudentId((previous) => next.students.some((student) => String(student.studentId) === previous) ? previous : "");
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Marksheets could not be loaded.");
    } finally {
      if (!signal.aborted) setPending(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load("list", null, "latest");
    return () => request.current?.abort();
  }, [load]);

  useEffect(() => {
    if ((data || (error && selected)) && jump.current) {
      jump.current = false;
      jumpTo(previewId);
    }
  }, [data, error, selected]);

  const openScheme = (scheme: Scheme) => {
    if (scheme.id === selected?.id && data) {
      jumpTo(previewId);
      return;
    }
    setStudentId("");
    jump.current = true;
    void load("preview", scheme, "latest");
  };

  const term = search.trim().toLowerCase();
  const visibleSchemes = schemes.filter((scheme) =>
    (filter === "All schemes" || filter === scheme.status) &&
    [scheme.name, scheme.schemeNo, scheme.className, scheme.term, scheme.campus, "v" + scheme.version]
      .some((value) => value.toLowerCase().includes(term)),
  );
  const students = data?.students.filter((student) => !studentId || String(student.studentId) === studentId) ?? [];

  const print = async () => {
    const container = paper.current;
    if (!container || !students.length || pending) return;
    await Promise.all(Array.from(container.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
    if (container === paper.current && !request.current?.signal.aborted) window.print();
  };

  return (
    <section className={`${styles.workspace} ${combined.workspace}`}>
      <header className={`${styles.hero} ${combined.hero}`}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><Layers3 size={15} /> Test management</p>
          <h1>Print combined marksheets</h1>
          <p>Review how each test contributes to the combined result. Choose a scheme version and print for one student or the whole roster.</p>
          <div className={styles.actions}>
            <button className={styles.heroPrimary} type="button" onClick={() => jumpTo(pickerId)}>
              Browse schemes <ArrowDown size={15} />
            </button>
            <button className={styles.heroSecondary} type="button" disabled={pending !== null}
              onClick={() => void load("list", selected, version)}>
              <RefreshCw size={15} className={pending === "list" ? styles.spin : undefined} /> Refresh
            </button>
          </div>
        </div>
        <div className={`${styles.illustration} ${combined.illustration}`} aria-hidden="true">
          <div className={styles.orbit} />
          <div className={combined.stack} />
          <div className={styles.paper}><FileCheck2 size={26} /><i /><i /><i /></div>
          <div className={styles.printTile}><Layers3 size={27} /></div>
        </div>
      </header>

      {!selected && error && <div role="alert" className={styles.error}>{error}</div>}
      <section className={styles.panel} id={pickerId} tabIndex={-1} aria-busy={pending === "list"}>
        <div className={styles.panelHeader}>
          <div className={styles.heading}>
            <span className={styles.panelIcon}><Layers3 size={21} /></span>
            <div><h2>Choose a combined scheme</h2><p>Published versions print as official copies. Approved versions carry a draft watermark.</p></div>
          </div>
          <span className={styles.campus}><MapPin size={15} /> {campus || "All campuses"}</span>
        </div>
        <div className={styles.filters}>
          <label className={styles.search}>
            <Search size={17} />
            <input aria-label="Search schemes" type="search" value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="Search by scheme, class, or term" />
          </label>
          <div className={styles.segmented} role="group" aria-label="Filter by scheme status">
            {filters.map((item) => (
              <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}>
                {item} <span>{item === "All schemes" ? schemes.length : schemes.filter((scheme) => scheme.status === item).length}</span>
              </button>
            ))}
          </div>
        </div>
        {visibleSchemes.length ? (
          <ul className={styles.testList}>
            {visibleSchemes.map((scheme) => (
              <li key={scheme.id}>
                <button className={styles.test} type="button" aria-pressed={selected?.id === scheme.id} disabled={pending === "list"}
                  onClick={() => openScheme(scheme)} aria-label={`Preview ${scheme.name} (${scheme.schemeNo})`}>
                  <span className={styles.testIdentity}><strong>{scheme.name}</strong><small>{scheme.schemeNo}</small></span>
                  <span className={styles.testSubject}><strong>{scheme.className || "Class unavailable"}</strong><small>{[scheme.term, scheme.campus].filter(Boolean).join(" · ")}</small></span>
                  <span className={styles.date}><Layers3 size={14} /> Version {scheme.version}</span>
                  <span className={styles.testAction}><span className={styles.status} data-official={scheme.status === "Published"}>{scheme.status}</span><ArrowRight size={17} /></span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty} role="status">{pending === "list" ? "Loading schemes…" : schemes.length ? "No schemes match these filters." : error ? "Refresh to try loading the schemes again." : "No approved or published schemes are available in this campus."}</p>
        )}
      </section>

      {selected && (
        <section className={styles.panel} id={previewId} tabIndex={-1} aria-busy={pending !== null}>
          <div className={styles.panelHeader}>
            <div className={styles.heading}>
              <span className={styles.panelIcon}><FileCheck2 size={21} /></span>
              <div><h2>Combined marksheet preview</h2><p>{[data?.scheme.name || selected.name, data?.scheme.className || selected.className, data?.scheme.term || selected.term].filter(Boolean).join(" · ")}</p></div>
            </div>
            {data && <span className={styles.status} data-official={data.isOfficial}>{data.isOfficial ? "Official copy" : "Draft preview"} · v{data.scheme.version}</span>}
          </div>
          <div className={styles.previewTools}>
            <div className={combined.inputs}>
              <div className={styles.studentControl}>
                <label htmlFor="combined-marksheet-version">Scheme version</label>
                <select id="combined-marksheet-version" value={version} disabled={pending !== null}
                  onChange={(event) => void load("preview", selected, event.target.value === "original" ? "original" : "latest")}>
                  <option value="latest">Latest approved or published</option>
                  <option value="original" disabled={data?.originalAvailable === false}>Original version{data?.originalAvailable === false ? " unavailable" : ""}</option>
                </select>
              </div>
              <div className={styles.studentControl}>
                <label htmlFor="combined-marksheet-student">Students</label>
                <select id="combined-marksheet-student" value={data ? studentId : ""} disabled={!data?.students.length || pending !== null}
                  onChange={(event) => setStudentId(event.target.value)}>
                  <option value="">{data?.students.length ? `All students (${data.students.length})` : "Students unavailable"}</option>
                  {data?.students.map((student) => <option key={student.studentId} value={student.studentId}>{student.fullName} ({student.admissionNo})</option>)}
                </select>
              </div>
            </div>
            <div className={styles.printControls}>
              {data && <span aria-live="polite">{students.length} {students.length === 1 ? "marksheet" : "marksheets"}</span>}
              <button className={styles.printButton} type="button" onClick={() => void print()} disabled={!students.length || pending !== null}>
                <Printer size={16} /> Print / Save PDF
              </button>
            </div>
          </div>
          {error ? <div role="alert" className={styles.error}>{error}</div> :
            pending ? <p className={styles.empty} role="status">Loading marksheets…</p> :
            data ? students.length ? (
              <div className={styles.printArea} ref={paper}>
                {students.map((student) => <Marksheet key={student.studentId} data={data} student={student} />)}
              </div>
            ) : <p className={styles.empty}>No active students match the scheme’s class and campus.</p> :
              <p className={styles.empty}>Choose a version or refresh to reload this scheme.</p>}
        </section>
      )}
    </section>
  );
}

function Marksheet({ data, student }: { data: MarksheetData; student: Student }) {
  const { school, scheme, isOfficial, versionMode } = data;
  const details = [
    ["Admission no.", student.admissionNo], ["Roll no.", student.rollNumber],
    ["Class / section", [scheme.className, student.section].filter(Boolean).join(" / ")], ["Guardian", student.guardianName],
    ["Date of birth", student.dateOfBirth], ["Gender", student.gender],
  ];
  const remarks = [["Remarks", student.classRemarks], ["Strengths", student.strengths], ["Improvements", student.improvements]].filter(([, value]) => value);

  return (
    <article className={`${styles.sheet} ${combined.sheet}`}>
      {!isOfficial && <span className={styles.watermark} aria-hidden="true">DRAFT</span>}
      <header className={styles.sheetHeader}>
        <div className={styles.school}>
          {school.logo ? <Image alt="" src={school.logo} width={45} height={45} loading="eager" unoptimized /> : <BookOpenCheck size={30} />}
          <div><strong>{school.name}</strong><small>{[scheme.campus, scheme.academicYear, scheme.term].filter(Boolean).join(" · ")}</small></div>
        </div>
        <span className={styles.status} data-official={isOfficial}>{isOfficial ? "Published" : "Draft copy"}</span>
      </header>
      <div className={styles.sheetTitle}>
        <h3>Combined result marksheet</h3>
        <p>{scheme.name} · {scheme.schemeNo} · v{scheme.version} ({versionMode === "original" ? "Original" : "Latest"})</p>
      </div>
      <p className={styles.studentName}>{student.fullName}</p>
      <dl className={styles.details}>{details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}</dl>
      <dl className={combined.outcomes}>
        <div><dt>Combined score</dt><dd>{displayPercent(student.combinedPercentage)}</dd></div>
        <div><dt>Grade</dt><dd>{student.grade}</dd></div>
        <div><dt>Result</dt><dd>{student.result === "Computed" ? "Calculated" : student.result}</dd></div>
        {student.position !== null && <div><dt>Published position</dt><dd>{student.position}{student.tieNote && <small>{student.tieNote}</small>}</dd></div>}
      </dl>
      <table className={`${styles.marks} ${combined.contributions}`}>
        <thead><tr><th scope="col">Test</th><th scope="col">Max</th><th scope="col">Obtained</th><th scope="col">Score</th><th scope="col">Weight</th><th scope="col">Weighted pts</th></tr></thead>
        <tbody>{student.detail.length ? student.detail.map((test) => (
          <tr key={test.testId}>
            <th scope="row">{test.testName}{test.subjectName && <small>{test.subjectName}</small>}</th>
            <td>{test.maxMarks || "—"}</td>
            <td>{test.obtained ?? (["NotEntered", "Missing"].includes(test.status) ? "Not entered" : test.status)}</td>
            <td>{displayPercent(test.pct)}</td><td>{displayPercent(test.weight)}</td>
            <td>{test.weighted === null ? "—" : score.format(test.weighted)}</td>
          </tr>
        )) : <tr><td colSpan={6}>No component tests are configured.</td></tr>}</tbody>
      </table>
      {remarks.length > 0 && <dl className={styles.remarks}>{remarks.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      <div className={styles.signatures}><span>Class teacher</span><span>Examination in-charge</span><span>Principal</span></div>
      <footer className={styles.reference}>{isOfficial ? "Official result · Scheme " + scheme.schemeNo + " · v" + scheme.version : "Draft preview · Publish this scheme version to issue an official marksheet."}</footer>
    </article>
  );
}
