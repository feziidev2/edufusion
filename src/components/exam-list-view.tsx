"use client";

import Link from "next/link";
import { Archive, ArchiveRestore, ArrowRight, CalendarDays, CalendarRange, ClipboardList, Clock3, FilePlus2, GraduationCap, History, LockKeyhole, MapPin, Pencil, Plus, Radio, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useCampusValue } from "@/lib/campus-context";
import { adminExamSteps, examStatuses, examSteps, examTypes, type Exam, type ExamHistory, type ExamOptions, type ExamStep } from "@/lib/exam-list";
import styles from "./exam-list-view.module.css";

type ExamList = {
  exams: Exam[]; archived: Exam[]; options: ExamOptions; userRole: string;
  summary: { total: number; draft: number; scheduled: number; published: number; locked: number };
};
type Draft = {
  examId: number; name: string; examType: string; academicYearId: string; term: string; campus: string;
  classId: string; sectionIds: number[]; subjectId: string; maxMarks: string; passMarks: string;
  assessmentDate: string; weight: string; coordinator: string;
};
type Action = ExamStep | "archive" | "restore";
const api = "/api/exam-management/exam-list";
const actions = Object.entries(examSteps) as [ExamStep, (typeof examSteps)[ExamStep]][];

async function request<T>(path = "", options: RequestInit = {}) {
  const response = await fetch(api + path, { cache: "no-store", ...options });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "The exam request could not be completed.");
  return payload as T;
}

function makeDraft(options: ExamOptions, campus: string, exam?: Exam): Draft {
  return {
    examId: exam?.id ?? 0, name: exam?.name ?? "", examType: exam?.examType || "Term",
    academicYearId: String(exam?.academicYearId || options.years.find((year) => year.status === "Active")?.id || ""),
    term: exam?.term ?? options.defaults.term, campus: exam?.campus || campus || (options.campuses.length === 1 ? options.campuses[0] : ""),
    classId: String(exam?.classId || ""), sectionIds: exam?.sectionIds.split(",").map(Number).filter(Boolean) ?? [],
    subjectId: String(exam?.subjectId || ""), maxMarks: String(exam?.maxMarks ?? options.defaults.maxMarks),
    passMarks: String(exam?.passMarks ?? options.defaults.passMarks), assessmentDate: exam?.assessmentDate ?? options.defaults.date,
    weight: String(exam?.weight ?? 100), coordinator: exam?.coordinator ?? "",
  };
}

export default function ExamListView() {
  const campus = useCampusValue();
  return <ExamWorkspace key={campus} campus={campus} />;
}

function ExamWorkspace({ campus }: { campus: string }) {
  const [data, setData] = useState<ExamList | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState("");
  const [history, setHistory] = useState<Exam | null>(null);
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controller.current?.abort();
    const refresh = new AbortController();
    controller.current = refresh;
    setLoading(true);
    setError("");
    try {
      const payload = await request<ExamList>("", { signal: refresh.signal });
      if (!refresh.signal.aborted) setData(payload);
    } catch (err) {
      if (!refresh.signal.aborted) setError(err instanceof Error ? err.message : "Exams could not be loaded.");
    } finally {
      if (!refresh.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    return () => controller.current?.abort();
  }, [load]);

  const startDraft = (exam?: Exam) => {
    if (!data) return;
    setFormError("");
    setDraft(makeDraft(data.options, campus, exam));
  };

  const mutate = async (payload: Record<string, unknown>, isDraft = false) => {
    setBusy(true);
    setError("");
    setNotice("");
    setFormError("");
    try {
      const result = await request<{ message: string }>("", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      if (isDraft) {
        setDraft(null);
        setArchived(false);
        setSearch("");
        setStatus("");
      }
      setNotice(result.message);
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : "The exam action failed.";
      if (isDraft) setFormError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const act = (exam: Exam, action: Action) => {
    const warnings = {
      publish: "Publish these approved exam results?",
      lock: "Lock the published results for this exam?",
      archive: "Move this exam to the archive?",
    };
    if (Object.hasOwn(warnings, action) && !window.confirm(warnings[action as keyof typeof warnings])) return;
    void mutate({ kind: action, examId: exam.id });
  };

  const query = search.trim().toLowerCase();
  const exams = archived ? data?.archived ?? [] : data?.exams ?? [];
  const visible = exams.filter((exam) => (!status || exam.status === status) &&
    [exam.name, exam.examNo, exam.className, exam.subjectName, exam.term, exam.campus, exam.coordinator].some((value) => value.toLowerCase().includes(query)));
  const metrics = [
    { label: "All exams", value: data?.summary.total, icon: ClipboardList, tone: "blue" },
    { label: "Draft", value: data?.summary.draft, icon: Pencil, tone: "amber" },
    { label: "Scheduled", value: data?.summary.scheduled, icon: CalendarDays, tone: "indigo" },
    { label: "Published", value: data?.summary.published, icon: Radio, tone: "green" },
    { label: "Locked", value: data?.summary.locked, icon: LockKeyhole, tone: "slate" },
  ];

  return (
    <section className={styles.workspace}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><GraduationCap size={17} /> Exam management</p>
          <h1>Exam list</h1>
          <p>Plan term, final, and supplementary exams. Follow each exam from scheduling to published results.</p>
          <div className={styles.heroActions}>
            <button className={styles.heroPrimary} type="button" disabled={!data || loading || busy} onClick={() => startDraft()}><Plus size={17} /> New exam</button>
            <button className={styles.heroSecondary} type="button" disabled={loading || busy} onClick={() => void load()}>
              <RefreshCw size={15} className={loading ? styles.spin : undefined} /> Refresh
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true"><div className={styles.orbit} /><div className={styles.artPaper}><CalendarRange size={27} /><i /><i /><i /></div><div className={styles.artTile}><GraduationCap size={30} /></div></div>
      </header>

      <section className={styles.metrics} aria-label="Exam summary">
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <div className={styles.metric} data-tone={tone} key={label}>
            <span className={styles.metricIcon}><Icon size={18} /></span><div><small>{label}</small><strong>{value ?? "—"}</strong></div>
          </div>
        ))}
      </section>
      {error && <div className={styles.error} role="alert">{error}</div>}
      {notice && <div className={styles.notice} role="status">{notice}</div>}

      <section className={styles.panel} aria-labelledby="exam-list-heading" aria-busy={loading || busy}>
        <div className={styles.panelHead}>
          <div className={styles.heading}><span className={styles.panelIcon}><ClipboardList size={20} /></span><div><h2 id="exam-list-heading">Exams</h2><p>Find an exam, check its status, or continue its workflow.</p></div></div>
          <span className={styles.campus}><MapPin size={15} /> {campus || "All campuses"}</span>
        </div>
        <div className={styles.toolbar}>
          <div className={styles.tabs} role="group" aria-label="Exam list">
            <button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>Active <span>{data?.summary.total ?? "—"}</span></button>
            <button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>Archived <span>{data?.archived.length ?? "—"}</span></button>
          </div>
          <label className={styles.search}><Search size={16} /><input type="search" aria-label="Search exams" placeholder="Name, exam number, or subject"
            value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          <select className={styles.statusFilter} aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option>{examStatuses.map((value) => <option key={value}>{value}</option>)}
          </select>
        </div>
        {visible.length ? (
          <ul className={styles.examList}>
            {visible.map((exam) => {
              const step = actions.find(([, value]) => exam.status === value.from);
              const allowedStep = step && (data?.userRole === "admin" || !adminExamSteps.has(step[0]));
              return (
                <li className={styles.examRow} key={exam.id}>
                  <div className={styles.examIdentity}>
                    <span className={styles.badge} data-status={exam.status}>{exam.status}</span>
                    <h3>{exam.name}</h3>
                    <p>{[exam.examNo, exam.examType, exam.term].filter(Boolean).join(" · ")}</p>
                  </div>
                  <div className={styles.examScope}>
                    <strong>{[exam.className, exam.subjectName].filter(Boolean).join(" · ")}</strong>
                    <small>{[exam.campus, exam.sectionNames && "Sections " + exam.sectionNames].filter(Boolean).join(" · ")}</small>
                  </div>
                  <div className={styles.examDate}>
                    <span><CalendarDays size={14} /> {exam.assessmentDate}</span>
                    {exam.coordinator && <small>{exam.coordinator}</small>}
                  </div>
                  <div className={styles.rowActions}>
                    {exam.isArchived ? (
                      <button className={styles.primary} type="button" disabled={loading || busy} onClick={() => act(exam, "restore")}><ArchiveRestore size={15} /> Restore</button>
                    ) : (
                      <>
                        {step && allowedStep && <button className={styles.primary} type="button" disabled={loading || busy} onClick={() => act(exam, step[0])}>{step[1].label} <ArrowRight size={14} /></button>}
                        {exam.status === "Marks Open" && <Link className={styles.secondary} href={`/exam-management/marks-entry?examId=${exam.id}`}>Enter marks</Link>}
                        {exam.status === "Draft" && <button className={styles.iconButton} type="button" title="Edit draft" aria-label={`Edit ${exam.name}`} disabled={loading || busy} onClick={() => startDraft(exam)}><Pencil size={15} /></button>}
                        <button className={styles.iconButton} type="button" title="Archive exam" aria-label={`Archive ${exam.name}`} disabled={loading || busy} onClick={() => act(exam, "archive")}><Archive size={15} /></button>
                      </>
                    )}
                    <button className={styles.iconButton} type="button" title="Exam history" aria-label={`History for ${exam.name}`} disabled={loading || busy} onClick={() => setHistory(exam)}><History size={16} /></button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className={styles.empty}>
            {archived ? <Archive size={25} /> : <FilePlus2 size={25} />}
            <strong>{loading ? "Loading exams…" : error && !data ? "Exam list unavailable" : exams.length ? "No exams match your filters" : archived ? "No archived exams" : "No active exams"}</strong>
            <p>{loading ? "" : error && !data ? "Refresh to try loading the list again." : exams.length ? "Clear the search and status filter to see more exams." : archived ? "Archived exams can be restored here." : "Create a draft to start scheduling an exam."}</p>
            {!!exams.length && !loading && <button className={styles.secondary} type="button" onClick={() => { setSearch(""); setStatus(""); }}>Clear filters</button>}
          </div>
        )}
      </section>

      {draft && data && (
        <ExamDialog title={draft.examId ? "Edit exam draft" : "New exam"} dismiss={() => { if (!busy) setDraft(null); }} busy={busy}>
          <DraftForm draft={draft} options={data.options} campus={campus} busy={busy} error={formError}
            setDraft={setDraft} cancel={() => setDraft(null)} submit={() => void mutate({ kind: "save-draft", ...draft }, true)} />
        </ExamDialog>
      )}
      {history && <ExamDialog title="Exam history" dismiss={() => setHistory(null)}><HistoryView exam={history} /></ExamDialog>}
    </section>
  );
}

function ExamDialog({ title, dismiss, busy = false, children }: { title: string; dismiss: () => void; busy?: boolean; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="exam-dialog-title" onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <div className={styles.dialogHead}>
        <div className={styles.heading}><span className={styles.panelIcon}>{title === "Exam history" ? <History size={20} /> : <CalendarRange size={20} />}</span><h2 id="exam-dialog-title">{title}</h2></div>
        <button className={styles.iconButton} type="button" aria-label="Close dialog" disabled={busy} onClick={dismiss}><X size={17} /></button>
      </div>
      {children}
    </dialog>
  );
}

function DraftForm({ draft, options, campus, busy, error, setDraft, cancel, submit }: {
  draft: Draft; options: ExamOptions; campus: string; busy: boolean; error: string;
  setDraft: (draft: Draft) => void; cancel: () => void; submit: () => void;
}) {
  const year = options.years.find((option) => String(option.id) === draft.academicYearId);
  const sectionOptions = options.sections.filter((section) => String(section.classId) === draft.classId &&
    (!section.campus || section.campus === draft.campus) && (!section.session || section.session === year?.name));
  const update = (values: Partial<Draft>) => setDraft({ ...draft, ...values });
  const saveDisabled = !sectionOptions.some((section) => draft.sectionIds.includes(section.id));

  return (
    <form className={styles.form} onSubmit={(event) => { event.preventDefault(); if (!busy && !saveDisabled) submit(); }}>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <fieldset className={styles.formGrid} disabled={busy}>
        <div className={styles.fieldWide}><label htmlFor="exam-name">Exam name</label><input id="exam-name" placeholder="e.g. Grade 7 midterm" value={draft.name} onChange={(event) => update({ name: event.target.value })} required maxLength={150} /></div>
        <div className={styles.field}><label htmlFor="exam-type">Exam type</label><select id="exam-type" value={draft.examType} onChange={(event) => update({ examType: event.target.value })}>{examTypes.map((value) => <option key={value}>{value}</option>)}</select></div>
        <div className={styles.field}><label htmlFor="exam-year">Academic session</label><select id="exam-year" value={draft.academicYearId} required onChange={(event) => update({ academicYearId: event.target.value, sectionIds: [] })}>
          <option value="">Choose a session</option>{options.years.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select></div>
        <div className={styles.field}><label htmlFor="exam-term">Term</label><input id="exam-term" value={draft.term} placeholder="e.g. Term 1" required maxLength={40} onChange={(event) => update({ term: event.target.value })} /></div>
        <div className={styles.field}><label htmlFor="exam-campus">Campus</label><select id="exam-campus" required value={draft.campus} onChange={(event) => update({ campus: event.target.value, sectionIds: [] })}>
          <option value="">Choose a campus</option>{options.campuses.filter((option) => !campus || option === campus).map((option) => <option key={option}>{option}</option>)}
        </select></div>
        <div className={styles.field}><label htmlFor="exam-class">Class</label><select id="exam-class" required value={draft.classId} onChange={(event) => update({ classId: event.target.value, sectionIds: [] })}>
          <option value="">Choose a class</option>{options.classes.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select></div>
        <div className={styles.field}><label htmlFor="exam-subject">Subject</label><select id="exam-subject" required value={draft.subjectId} onChange={(event) => {
          const subject = options.subjects.find((option) => String(option.id) === event.target.value);
          update({ subjectId: event.target.value, ...(!draft.examId && subject && subject.maxMarks > 0 ? {
            maxMarks: String(subject.maxMarks), passMarks: String(Math.min(subject.passMarks, subject.maxMarks)),
          } : {}) });
        }}>
          <option value="">Choose a subject</option>{options.subjects.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select></div>
        <fieldset className={styles.sections}>
          <legend>Sections</legend>
          {!draft.classId || !draft.campus || !year ? <small>Choose a session, campus, and class to see sections.</small> :
            sectionOptions.length ? (
              <div className={styles.sectionChoices}>{sectionOptions.map((section) => (
                <label key={section.id}><input type="checkbox" checked={draft.sectionIds.includes(section.id)} onChange={(event) => update({
                  sectionIds: event.target.checked ? [...draft.sectionIds, section.id] : draft.sectionIds.filter((id) => id !== section.id),
                })} />{section.name}</label>
              ))}</div>
            ) : <small>No active sections match the selected session, campus, and class.</small>}
        </fieldset>
        <div className={styles.field}><label htmlFor="exam-date">Assessment date</label><input id="exam-date" type="date" value={draft.assessmentDate} onChange={(event) => update({ assessmentDate: event.target.value })} required /></div>
        <div className={styles.field}><label htmlFor="exam-max">Maximum marks</label><input id="exam-max" type="number" min=".01" max="999999.99" step=".01" required value={draft.maxMarks} onChange={(event) => update({ maxMarks: event.target.value })} /></div>
        <div className={styles.field}><label htmlFor="exam-pass">Pass marks</label><input id="exam-pass" type="number" min="0" max={draft.maxMarks || undefined} step=".01" required value={draft.passMarks} onChange={(event) => update({ passMarks: event.target.value })} /></div>
        <div className={styles.field}><label htmlFor="exam-weight">Weight (%)</label><input id="exam-weight" type="number" min="0" max="100" step=".01" required value={draft.weight} onChange={(event) => update({ weight: event.target.value })} /></div>
        <div className={styles.field}><label htmlFor="exam-coordinator">Coordinator <small>(optional)</small></label><input id="exam-coordinator" list="exam-coordinator-names" value={draft.coordinator} maxLength={120} onChange={(event) => update({ coordinator: event.target.value })} />
          <datalist id="exam-coordinator-names">{Array.from(new Set(options.coordinators.filter((option) => !draft.campus || !option.campus || draft.campus === option.campus).map((option) => option.name))).map((name) => <option key={name} value={name} />)}</datalist>
        </div>
      </fieldset>
      <div className={styles.formActions}><button className={styles.secondary} type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button className={styles.primary} type="submit" disabled={busy || saveDisabled}>{busy ? "Saving…" : draft.examId ? "Update draft" : "Save draft"}</button></div>
    </form>
  );
}

function HistoryView({ exam }: { exam: Exam }) {
  const [detail, setDetail] = useState<ExamHistory | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    request<ExamHistory>("?examId=" + exam.id, { signal: controller.signal })
      .then((payload) => { if (!controller.signal.aborted) setDetail(payload); })
      .catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "History could not be loaded."); });
    return () => controller.abort();
  }, [exam.id, retry]);

  return (
    <div className={styles.history}>
      <h3>{detail?.exam.name || exam.name}</h3>
      <p>{exam.examNo} · {exam.academicYearName} · {exam.status}</p>
      {!exam.isArchived && (
        <div className={styles.links}>
          <Link href={`/exam-management/marks-entry?examId=${exam.id}`}>Marks Entry <ArrowRight size={14} /></Link>
          <Link href={`/exam-management/exam-grades/for-particular-exam?examId=${exam.id}`}>Exam Grades <ArrowRight size={14} /></Link>
        </div>
      )}
      {error ? <div><p className={styles.error} role="alert">{error}</p><button className={styles.secondary} type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>Retry</button></div> :
        !detail ? <p role="status">Loading exam history…</p> : detail.events.length ? (
          <ul className={styles.eventList}>{detail.events.map((event, index) => (
            <li key={`${event.event}-${index}`}><Clock3 size={16} /><div><strong>{event.event}</strong><small>{[event.actor, event.happenedAt].filter(Boolean).join(" · ")}</small>{event.note && <p>{event.note}</p>}</div></li>
          ))}</ul>
        ) : <p>No workflow events recorded.</p>}
    </div>
  );
}
