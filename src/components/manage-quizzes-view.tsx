"use client";

import { ArrowDown, ArrowRight, BookOpenCheck, ClipboardCheck, Clock3, FileQuestion, Link2, Plus, RefreshCw, Save, Search, Send, ShieldCheck, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCampusValue } from "@/lib/campus-context";
import {
  draftProblem, quizStatus, schoolTime, scorePoints, totalPoints, type QuestionType,
  type Quiz, type QuizAttempt, type QuizDetail, type QuizDraft, type QuizOverview, type QuizQuestion,
} from "@/lib/school-quizzes";
import base from "./exam-grades-particular-view.module.css";
import theme from "./exam-tabulation-view.module.css";
import styles from "./manage-quizzes-view.module.css";

const endpoint = "/api/quiz-management/manage-quizzes";
const fieldClock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", dateStyle: "short", timeStyle: "short" });
const dateInput = (time: number) => time > 0 ? fieldClock.format(time).replace(" ", "T") : "";
const inputTime = (value: string) => value ? new Date(value + "+05:00").getTime() : 0;
const types: Record<QuestionType, string> = { choice: "Multiple choice", boolean: "True / False", written: "Short answer" };

function blankQuestion(type: QuestionType = "choice"): QuizQuestion {
  return { type, prompt: "", points: 1, options: type === "choice" ? ["", ""] : type === "boolean" ? ["True", "False"] : [], answer: null, rubric: "" };
}

function newDraft(overview: QuizOverview, campus: string): QuizDraft {
  const now = Math.floor(overview.serverTime / 60000) * 60000;
  return {
    title: "", campus: campus || (overview.catalog.campuses.length === 1 ? overview.catalog.campuses[0] : ""),
    sessionId: overview.catalog.sessions.find((session) => session.active)?.id ?? 0, classId: 0, subjectId: 0,
    passPercent: 50, duration: 30, attemptLimit: 1, opens: now, closes: now + 86400000,
    release: "manual", questions: [blankQuestion()],
  };
}

async function request<T>(signal: AbortSignal, path = "", body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(endpoint + path, {
    signal, cache: "no-store",
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.error || "The quiz could not be loaded.");
  return payload;
}

export default function ManageQuizzesView() {
  const campus = useCampusValue();
  return <Workspace campus={campus} key={campus} />;
}

function Workspace({ campus }: { campus: string }) {
  const [overview, setOverview] = useState<QuizOverview | null>(null);
  const [draft, setDraft] = useState<QuizDraft | null>(null);
  const [detail, setDetail] = useState<QuizDetail | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [preview, setPreview] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState("");
  const [accessLink, setAccessLink] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [review, setReview] = useState<QuizAttempt | null>(null);
  const [scores, setScores] = useState<(number | null)[]>([]);
  const operation = useRef<AbortController | null>(null);
  const work = useRef<HTMLElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const notification = useRef<HTMLParagraphElement>(null);

  const run = useCallback(async (job: (signal: AbortSignal) => Promise<void>) => {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await job(signal);
    } catch (err) {
      if (!signal.aborted) {
        setError(err instanceof Error ? err.message : "The quiz action could not be completed.");
        requestAnimationFrame(() => notification.current?.focus({ preventScroll: false }));
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  const loadOverview = useCallback(async (signal: AbortSignal) => {
    const data = await request<QuizOverview>(signal);
    if (!signal.aborted) setOverview(data);
  }, []);

  const loadQuiz = async (id: number, signal: AbortSignal) => {
    const data = await request<QuizDetail>(signal, `?quizId=${id}`);
    if (signal.aborted) return;
    setDetail(data);
    setDraft(data.quiz);
    setDirty(false);
    setReview(null);
    setPreview(false);
    setAccessLink("");
    setCopyStatus("");
    setSelectedStudent("");
    requestAnimationFrame(() => work.current?.focus());
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void run(loadOverview);
    return () => operation.current?.abort();
  }, [loadOverview, run]);

  const leaveDraft = () => !dirty || window.confirm("Discard unsaved quiz changes?");
  const refresh = () => {
    if (!leaveDraft()) return;
    void run(async (signal) => {
      await loadOverview(signal);
      if (detail) await loadQuiz(detail.quiz.id, signal);
      else { setDraft(null); setDirty(false); setPreview(false); }
    });
  };
  const startDraft = () => {
    if (!overview || !leaveDraft()) return;
    setDraft(newDraft(overview, campus));
    setDetail(null);
    setPreview(false);
    setDirty(false);
    setError("");
    setNotice("");
    requestAnimationFrame(() => work.current?.focus());
  };
  const update = <K extends keyof QuizDraft,>(key: K, value: QuizDraft[K]) => {
    setDraft((item) => item && { ...item, [key]: value });
    setDirty(true);
    setPreview(false);
  };
  const changeQuestion = (index: number, item: QuizQuestion) => {
    if (draft) update("questions", draft.questions.map((question, current) => index === current ? item : question));
  };
  const inspect = () => {
    if (!draft) return;
    const problem = draftProblem(draft, true);
    setError(problem);
    setPreview(!problem);
    if (!problem) requestAnimationFrame(() => document.getElementById("quiz-student-preview")?.focus());
    else requestAnimationFrame(() => notification.current?.focus());
  };
  const save = (kind: "save" | "publish") => {
    if (!draft || busy) return;
    if (kind === "publish" && (!preview || !detail || dirty || !window.confirm("Publish this quiz for the selected class? Published questions are locked."))) return;
    void run(async (signal) => {
      const data = await request<{ quiz: Quiz }>(signal, "", { ...draft, kind, quizId: detail?.quiz.id, revision: detail?.quiz.revision });
      if (signal.aborted) return;
      await loadOverview(signal);
      await loadQuiz(data.quiz.id, signal);
      if (!signal.aborted) setNotice(kind === "save" ? "Quiz draft saved." : "Quiz published. Student access links are available in the roster.");
    });
  };
  const issueLink = () => {
    if (!detail || !selectedStudent) return;
    void run(async (signal) => {
      const { token } = await request<{ token: string }>(signal, "", { kind: "access", quizId: detail.quiz.id, studentId: Number(selectedStudent) });
      if (!signal.aborted) {
        setAccessLink(new URL(`/quiz/attempt#${token}`, window.location.origin).href);
        setCopyStatus("");
      }
    });
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(accessLink);
      setCopyStatus("Access link copied.");
    } catch {
      linkInput.current?.select();
      setCopyStatus("Link selected. Copy it using your browser or keyboard.");
    }
  };
  const markAttempt = (kind: "review" | "release" | "finalize", item: QuizAttempt) => {
    if (!detail) return;
    if (kind === "release" && !window.confirm("Release this result and its answer key to the student?")) return;
    void run(async (signal) => {
      const result = await request<{ message: string }>(signal, "", {
        kind, quizId: detail.quiz.id, attemptId: item.id, revision: item.revision, scores,
      });
      if (!signal.aborted) {
        await loadOverview(signal);
        await loadQuiz(detail.quiz.id, signal);
        if (!signal.aborted) setNotice(result.message);
      }
    });
  };
  const beginReview = (attempt: QuizAttempt) => {
    setScores(attempt.scores);
    setReview(attempt);
    requestAnimationFrame(() => document.getElementById("quiz-review")?.focus());
  };

  const quizzes = overview?.quizzes ?? [];
  const now = detail?.serverTime ?? overview?.serverTime ?? 0;
  const visible = quizzes.filter((quiz) => (!filter || filter === quizStatus(quiz, now)) &&
    [quiz.title, quiz.className, quiz.subjectName, quiz.campus].some((value) => value.toLowerCase().includes(search.trim().toLowerCase())));
  const stats = [
    { label: "Draft quizzes", value: quizzes.filter((quiz) => !quiz.publishedAt).length, icon: FileQuestion },
    { label: "Published quizzes", value: quizzes.filter((quiz) => quiz.publishedAt).length, icon: Send },
    { label: "Attempts", value: quizzes.reduce((sum, quiz) => sum + quiz.attempts, 0), icon: Users },
    { label: "Awaiting written review", value: quizzes.reduce((sum, quiz) => sum + quiz.pending, 0), icon: ClipboardCheck },
  ];

  return <section className={`${base.workspace} ${theme.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${theme.hero}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><FileQuestion size={17} /> Quiz management</p>
        <h1>Manage Quizzes</h1>
        <p>Build questions, publish timed quizzes, and review student attempts before releasing results.</p>
        <div className={base.heroActions}>
          <button type="button" className={base.heroPrimary} disabled={busy || !overview} onClick={startDraft}><Plus size={16} /> New quiz</button>
          <button type="button" className={`${base.secondary} ${theme.heroLink}`} disabled={busy} onClick={refresh}><RefreshCw size={14} className={busy ? base.spin : undefined} /> Refresh</button>
          <a href="#quiz-directory" className={`${base.secondary} ${theme.heroLink}`}>Quiz directory <ArrowDown size={14} /></a>
        </div>
      </div>
      <div className={theme.art} aria-hidden="true"><div><FileQuestion size={42} /></div><span><Clock3 size={24} /></span></div>
    </header>
    {error && <p className={base.error} tabIndex={-1} ref={notification} role="alert">{error}</p>}
    {notice && <p className={base.notice} role="status">{notice}</p>}
    <div className={theme.metrics} aria-label="Quiz totals">{stats.map(({ label, value, icon: Icon }) =>
      <div key={label}><span><Icon size={17} aria-hidden="true" /></span><div><small>{label}</small><strong>{overview ? value : "—"}</strong></div></div>)}</div>
    <div className={styles.policy}><span className={base.icon}><ShieldCheck size={18} /></span><div>
      <b>Result release</b><p>Students see scores, answer keys and rubrics after their own result is released.</p>
    </div></div>

    <section className={base.panel} id="quiz-directory" aria-labelledby="quiz-directory-heading">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div>
        <h2 id="quiz-directory-heading">Quiz directory</h2><p>Open a draft or review a published quiz.</p>
      </div></div><span className={base.campus}>{campus || "All campuses"} · {visible.length} of {quizzes.length}</span></div>
      <div className={theme.filters}>
        <label className={`${base.search} ${styles.directorySearch}`}><Search size={15} /><input type="search" aria-label="Search quizzes" placeholder="Title, subject or class" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <select aria-label="Filter quiz status" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="">All quiz statuses</option>{["Draft", "Scheduled", "Open", "Ended"].map((item) => <option key={item}>{item}</option>)}</select>
      </div>
      {visible.length ? <ul className={theme.examList}>{visible.map((quiz) => {
        const status = quizStatus(quiz, now);
        return <li key={quiz.id}><button type="button" aria-label={`Open ${quiz.title}`} aria-pressed={detail?.quiz.id === quiz.id} disabled={busy} onClick={() => {
          if (detail?.quiz.id === quiz.id) { work.current?.focus(); return; }
          if (leaveDraft()) void run((signal) => loadQuiz(quiz.id, signal));
        }}>
          <span><strong>{quiz.title}</strong><small>{quiz.questionCount} questions · {quiz.total} points · {quiz.attempts} attempts</small></span>
          <span><strong>{quiz.className} · {quiz.subjectName}</strong><small>{quiz.campus}</small></span>
          <span className={theme.rowBadges}><span className={base.badge} data-status={status === "Draft" ? "Draft" : "Published"}>{status}</span><ArrowRight size={15} /></span>
        </button></li>;
      })}</ul> : <div className={base.empty}><p>{busy ? "Loading quizzes…" : quizzes.length ? "No quizzes match your search." : overview ? "No quizzes in this campus yet." : "Refresh to load the quiz directory."}</p></div>}
    </section>

    {draft && overview && !detail?.quiz.publishedAt && <section className={base.panel} ref={work} tabIndex={-1} aria-labelledby="quiz-editor-heading">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><FileQuestion size={18} /></span><div>
        <h2 id="quiz-editor-heading">{detail ? draft.title || "Edit quiz draft" : "Create a quiz"}</h2><p>{totalPoints(draft.questions)} points across {draft.questions.length} questions.</p>
      </div></div><span className={base.badge} data-status="Draft">{dirty ? "Unsaved changes" : "Draft"}</span></div>
      <form onSubmit={(event: FormEvent) => { event.preventDefault(); save("save"); }}>
        <fieldset className={styles.fields} disabled={busy}>
          <label><span>Quiz title</span><input required maxLength={150} value={draft.title} onChange={(event) => update("title", event.target.value)} placeholder="Quiz title" /></label>
          <CatalogSelect label="Campus" value={draft.campus} onChange={(value) => update("campus", value)} rows={overview.catalog.campuses.map((name) => ({ id: name, name }))} />
          <CatalogSelect label="Academic session" value={draft.sessionId || ""} onChange={(value) => update("sessionId", Number(value))} rows={overview.catalog.sessions} />
          <CatalogSelect label="Eligible class" value={draft.classId || ""} onChange={(value) => update("classId", Number(value))} rows={overview.catalog.classes} />
          <CatalogSelect label="Subject" value={draft.subjectId || ""} onChange={(value) => update("subjectId", Number(value))} rows={overview.catalog.subjects} />
          <NumberField label="Pass percentage" value={draft.passPercent} min={0} max={100} onChange={(value) => update("passPercent", value)} />
          <NumberField label="Time limit (minutes)" value={draft.duration} min={1} max={240} onChange={(value) => update("duration", value)} />
          <NumberField label="Attempts allowed" value={draft.attemptLimit} min={1} max={10} onChange={(value) => update("attemptLimit", value)} />
          <label><span>Opens (school time)</span><input type="datetime-local" required value={dateInput(draft.opens)} onChange={(event) => update("opens", inputTime(event.target.value))} /></label>
          <label><span>Closes (school time)</span><input type="datetime-local" required value={dateInput(draft.closes)} onChange={(event) => update("closes", inputTime(event.target.value))} /></label>
          <CatalogSelect label="Release results" value={draft.release} onChange={(value) => update("release", value === "after-review" ? "after-review" : "manual")}
            rows={[{ id: "manual", name: "Manually after scoring" }, { id: "after-review", name: "Automatically when fully scored" }]} />
        </fieldset>
        <div className={styles.subhead}><h3>Questions and marking</h3>
          <button type="button" className={base.secondary} disabled={busy || draft.questions.length >= 60} onClick={() => update("questions", [...draft.questions, blankQuestion()])}><Plus size={15} /> Add question</button>
        </div>
        <div className={styles.questions}>
          {draft.questions.map((question, index) => <QuestionEditor key={index} question={question} index={index} busy={busy}
            change={(item) => changeQuestion(index, item)} remove={() => update("questions", draft.questions.filter((_, current) => current !== index))} />)}
        </div>
        <div className={`${base.actions} ${styles.endActions}`}>
          <button type="submit" className={theme.primary} disabled={busy}><Save size={15} /> Save draft</button>
          <button type="button" className={base.secondary} disabled={busy} onClick={inspect}>Preview quiz</button>
          <button type="button" className={base.secondary} disabled={busy || !detail || dirty || !preview} onClick={() => save("publish")}><Send size={15} /> Publish quiz</button>
        </div>
        {(!detail || dirty || !preview) && <p className={styles.note}>Save the draft and preview it before publishing.</p>}
      </form>
      {preview && <section id="quiz-student-preview" className={styles.preview} tabIndex={-1}>
        <h3>Student preview · {draft.title}</h3>
        <p>{draft.duration} minutes · {draft.attemptLimit} attempt(s) · {totalPoints(draft.questions)} points · Pass at {draft.passPercent}%</p>
        <ol>{draft.questions.map((item, index) => <li key={index}><strong>{item.prompt}</strong><small>{item.points} points · {types[item.type]}</small>
          {!!item.options.length && <ul>{item.options.map((option, code) => <li key={code}>{option}</li>)}</ul>}
        </li>)}</ol>
      </section>}
    </section>}

    {detail?.quiz.publishedAt && <section className={base.panel} ref={work} tabIndex={-1} aria-labelledby="quiz-manage-heading">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><Send size={18} /></span><div>
        <h2 id="quiz-manage-heading">{detail.quiz.title}</h2>
        <p>{detail.quiz.subjectName} · {detail.quiz.className} · {detail.quiz.sessionName} · {totalPoints(detail.quiz.questions)} points</p>
      </div></div><span className={base.badge} data-status="Published">{quizStatus(detail.quiz, now)}</span></div>
      <div className={theme.liveFacts}><span>Opens {schoolTime(detail.quiz.opens)}</span><span>Closes {schoolTime(detail.quiz.closes)}</span>
        <span>{detail.quiz.duration} minutes · {detail.quiz.attemptLimit} attempt(s)</span>
        <span>{detail.quiz.release === "manual" ? "Manual release" : "Release when fully scored"}</span></div>
      <div className={styles.access}>
        <h3>Student access</h3>
        <div className={base.actions}>
          <CatalogSelect label="Eligible student" value={selectedStudent} onChange={(value) => { setSelectedStudent(value); setAccessLink(""); setCopyStatus(""); }}
            rows={detail.students.map((student) => ({ id: student.id, name: `${student.name} (${student.admissionNo})` }))} />
          <button type="button" className={theme.primary} disabled={busy || !selectedStudent} onClick={issueLink}><Link2 size={15} /> Create access link</button>
        </div>
        <p className={styles.note}>Share the link with the selected student. Creating another link for that student replaces their previous link.</p>
        {accessLink && <div className={styles.linkResult}><input ref={linkInput} aria-label="Student access link" readOnly value={accessLink} />
          <button type="button" className={base.secondary} onClick={() => void copy()}>Copy link</button>
          <a className={base.secondary} href={accessLink} target="_blank" rel="noopener noreferrer">Open attempt</a>
        </div>}
        {copyStatus && <p role="status" className={styles.note}>{copyStatus}</p>}
      </div>

      <div className={styles.subhead}><h3>Attempts and results</h3><span className={base.campus}>{detail.attempts.length} attempts</span></div>
      {detail.attempts.length ? <div className={theme.tableWrap}><table className={theme.results} aria-label="Quiz attempts">
        <thead><tr><th scope="col">Student</th><th scope="col">Attempt</th><th scope="col">Status</th><th scope="col">Score</th><th scope="col">Action</th></tr></thead>
        <tbody>{detail.attempts.map((attempt) => {
          const pending = attempt.scores.some((score) => score === null);
          const expired = attempt.submitted === null && attempt.due <= now;
          const status = expired ? "Time expired" : attempt.submitted === null ? "In progress" : attempt.released ? "Released" : pending ? "Needs review" : "Ready to release";
          return <tr key={attempt.id}><th scope="row">{attempt.studentName}</th><td data-label="Attempt">{attempt.attemptNo}</td>
            <td data-label="Status">{status}</td><td data-label="Score">{attempt.submitted !== null && !pending ? `${scorePoints(attempt.scores)} / ${totalPoints(detail.quiz.questions)}` : "—"}</td>
            <td data-label="Action"><div className={base.actions}>
              {expired && <button type="button" className={base.secondary} disabled={busy} onClick={() => markAttempt("finalize", attempt)}>Finalize expired attempt</button>}
              {attempt.submitted !== null && <button type="button" className={base.secondary} disabled={busy} onClick={() => beginReview(attempt)}>{pending ? "Review answers" : "View answers"}</button>}
              {attempt.submitted !== null && !pending && !attempt.released && <button type="button" className={theme.primary} disabled={busy} onClick={() => markAttempt("release", attempt)}>Release result</button>}
            </div></td></tr>;
        })}</tbody>
      </table></div> : <p className={base.empty}>No attempts yet. Create an access link for a student to get started.</p>}
      {review && <section id="quiz-review" tabIndex={-1} className={styles.preview}>
        <div className={styles.subhead}><h3>{review.studentName} · Attempt {review.attemptNo}</h3><button type="button" className={base.secondary} onClick={() => setReview(null)}>Close review</button></div>
        <ol>{detail.quiz.questions.map((question, index) => {
          const answer = review.answers[index];
          const canScore = question.type === "written" && !review.released && answer !== null;
          return <li key={index}>
            <strong>{question.prompt}</strong><p>Response: {typeof answer === "number" ? question.options[answer] : answer || "No answer"}</p>
            <p>{question.type === "written" ? `Rubric: ${question.rubric}` : `Correct answer: ${question.options[question.answer ?? -1]}`}</p>
            {canScore ? <NumberField label={`Score for question ${index + 1}`} value={scores[index] ?? NaN} min={0} max={question.points} onChange={(value) =>
              setScores((current) => current.map((score, i) => index === i ? value : score))} /> :
              <small>{review.scores[index] ?? "Pending"} / {question.points} points</small>}
          </li>;
        })}</ol>
        {!review.released && detail.quiz.questions.some((question, index) => question.type === "written" && review.answers[index] !== null) &&
          <button type="button" className={theme.primary} disabled={busy} onClick={() => markAttempt("review", review)}><Save size={15} /> Save review scores</button>}
      </section>}
    </section>}
  </section>;
}

function CatalogSelect({ label, value, rows, onChange }: {
  label: string; value: number | string; rows: { id: number | string; name: string }[]; onChange: (value: string) => void;
}) {
  return <label><span>{label}</span><select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} required>
    <option value="">Select {label.toLowerCase()}</option>{rows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
  </select></label>;
}

function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return <label><span>{label}</span><input type="number" min={min} max={max} step={1} required value={Number.isFinite(value) ? value : ""} onChange={(event) => onChange(event.target.valueAsNumber)} /></label>;
}

function QuestionEditor({ question, index, busy, change, remove }: {
  question: QuizQuestion; index: number; busy: boolean; change: (item: QuizQuestion) => void; remove: () => void;
}) {
  return <fieldset className={styles.question} disabled={busy}>
    <legend>Question {index + 1}</legend>
    <div className={styles.questionTools}>
      <CatalogSelect label={`Question ${index + 1} type`} value={question.type} rows={Object.entries(types).map(([id, name]) => ({ id, name }))}
        onChange={(value) => change({ ...blankQuestion(value as QuestionType), prompt: question.prompt, points: question.points })} />
      <NumberField label={`Question ${index + 1} points`} min={1} max={100} value={question.points} onChange={(points) => change({ ...question, points })} />
      <button type="button" className={base.iconButton} aria-label={`Remove question ${index + 1}`} onClick={remove}><Trash2 size={16} /></button>
    </div>
    <label><span>Prompt</span><textarea aria-label={`Question ${index + 1} prompt`} value={question.prompt} maxLength={2000} rows={2} onChange={(event) => change({ ...question, prompt: event.target.value })} /></label>
    {question.type === "written" ? <label><span>Marking rubric</span><textarea aria-label={`Question ${index + 1} rubric`} value={question.rubric} maxLength={2000} rows={2} onChange={(event) => change({ ...question, rubric: event.target.value })} /></label> :
      <div className={styles.options}>
        {question.options.map((option, code) => <div key={code}>
          <input type="radio" name={`correct-${index}`} aria-label={`Question ${index + 1} correct option ${code + 1}`} checked={question.answer === code} onChange={() => change({ ...question, answer: code })} />
          {question.type === "boolean" ? <span>{option}</span> : <input aria-label={`Question ${index + 1} option ${code + 1}`} value={option} placeholder={`Option ${code + 1}`} maxLength={250}
            onChange={(event) => change({ ...question, options: question.options.map((value, item) => item === code ? event.target.value : value) })} />}
          {question.type === "choice" && question.options.length > 2 && <button type="button" className={base.iconButton} aria-label={`Question ${index + 1} remove option ${code + 1}`} onClick={() => change({
            ...question, options: question.options.filter((_, item) => item !== code),
            answer: question.answer === code ? null : question.answer !== null && question.answer > code ? question.answer - 1 : question.answer,
          })}><Trash2 size={13} /></button>}
        </div>)}
        {question.type === "choice" && question.options.length < 6 && <button type="button" className={base.secondary} onClick={() => change({ ...question, options: [...question.options, ""] })}><Plus size={14} /> Add option</button>}
      </div>}
  </fieldset>;
}

