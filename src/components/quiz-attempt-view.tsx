"use client";

import { ClipboardCheck, Clock3, FileQuestion, RefreshCw, Save, Send } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { schoolTime, scorePoints, totalPoints, type LearnerQuiz } from "@/lib/school-quizzes";
import base from "./exam-grades-particular-view.module.css";
import theme from "./exam-tabulation-view.module.css";
import styles from "./manage-quizzes-view.module.css";

type Answer = number | string | null;

export default function QuizAttemptView() {
  const [data, setData] = useState<LearnerQuiz | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const request = useRef<AbortController | null>(null);
  const clockOffset = useRef(0);
  const checkedExpiry = useRef(0);
  const expiry = useRef(false);

  const action = useCallback(async (kind: "open" | "start" | "save" | "submit", attempt?: { id: number; revision: number }, responses?: Answer[]) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const token = window.location.hash.slice(1);
      const response = await fetch("/api/quiz-attempt", {
        method: "POST", signal, cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, kind, attemptId: attempt?.id, revision: attempt?.revision, answers: responses }),
      });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 403 || response.status === 404) setData(null);
        throw new Error(payload.error || "Your quiz could not be loaded.");
      }
      if (signal.aborted) return;
      const next = payload as LearnerQuiz;
      clockOffset.current = next.serverTime - Date.now();
      setNow(next.serverTime);
      setData(next);
      setAnswers(next.attempt?.answers ?? []);
      if (kind === "save" && next.attempt?.submitted === null) setNotice("Progress saved.");
      if ((kind === "submit" || expiry.current) && next.attempt?.submitted != null) {
        setNotice(expiry.current ? "Time expired. Your saved answers were submitted." : "Attempt submitted.");
      }
      expiry.current = false;
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "The quiz request failed.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const refresh = () => {
      expiry.current = false;
      checkedExpiry.current = 0;
      void action("open");
    };
    refresh();
    window.addEventListener("hashchange", refresh);
    const timer = window.setInterval(() => setNow(Date.now() + clockOffset.current), 1000);
    return () => { window.clearInterval(timer); window.removeEventListener("hashchange", refresh); request.current?.abort(); };
  }, [action]);

  const attempt = data?.attempt;
  const running = attempt?.submitted === null;
  useEffect(() => {
    if (!busy && attempt?.submitted === null && now >= attempt.due && checkedExpiry.current !== attempt.id) {
      checkedExpiry.current = attempt.id;
      expiry.current = true;
      void action("open");
    }
  }, [action, attempt, busy, now]);

  const seconds = running ? Math.max(0, Math.ceil((attempt.due - now) / 1000)) : 0;
  const dirty = running && answers.some((answer, index) => answer !== attempt.answers[index]);
  const available = data?.canStart && now < data.quiz.closes;
  const max = totalPoints(data?.questions ?? []);
  const finished = attempt?.submitted != null;
  const total = attempt?.scores ? scorePoints(attempt.scores) : null;
  const percentage = total !== null && max ? Math.round(total / max * 10000) / 100 : null;
  const change = (index: number, answer: Answer) => setAnswers((current) => current.map((value, key) => key === index ? answer : value));
  const checkTime = running && seconds < 1;

  return <main className={`${base.workspace} ${theme.workspace} ${styles.learner}`}>
    <header className={`${base.hero} ${theme.hero}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><FileQuestion size={17} /> Student quiz</p>
        <h1>{data?.quiz.title || "Quiz attempt"}</h1>
        {data && <p>{data.student} · {data.quiz.subjectName} · {data.quiz.duration} minutes · {data.quiz.attemptLimit} attempt(s)</p>}
        <div className={base.heroActions}><button type="button" className={base.heroPrimary} disabled={busy} onClick={() => {
          if (!dirty || window.confirm("Reload the last saved answers? Unsaved changes will be discarded.")) void action("open");
        }}><RefreshCw size={15} /> Refresh</button></div>
      </div>
      <div className={theme.art} aria-hidden="true"><div><FileQuestion size={42} /></div><span><Clock3 size={24} /></span></div>
    </header>
    {error && <p role="alert" className={base.error}>{error}</p>}
    {notice && <p role="status" className={base.notice}>{notice}</p>}
    {busy && !data && <p className={base.empty}>Loading your quiz…</p>}
    {data && <section className={base.panel}>
      <div className={base.heading}><span className={base.icon}><ClipboardCheck size={18} /></span><div>
        <h2>{running ? `Attempt ${attempt.attemptNo}` : finished ? "Attempt result" : "Availability"}</h2>
        <p>{schoolTime(data.quiz.opens)} to {schoolTime(data.quiz.closes)} · school time</p>
      </div></div>
      {!running && <div className={`${base.actions} ${styles.endActions}`}>
        {available ? <button className={theme.primary} type="button" disabled={busy} onClick={() => {
          if (!finished || window.confirm("Start your next timed attempt?")) void action("start");
        }}>{finished ? "Start next attempt" : "Start quiz"}</button> : <p className={styles.note}>
          {now < data.quiz.opens ? "The quiz has not opened yet. Refresh after the opening time." : now >= data.quiz.closes ? "The quiz window has closed." : "No further attempts are available."}
        </p>}
      </div>}
      {running && <div className={styles.timer} role="timer" aria-label="Time remaining">
        Time remaining {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </div>}
      {running && <p className={styles.note}>Save progress before leaving the page. At the deadline, the last saved answers are submitted.</p>}
      {finished && <p className={theme.rule}>{percentage === null ? "Submitted. Scores and answer keys appear after release." :
        `Score ${total} / ${max} · ${percentage}% · ${(total ?? 0) * 100 >= data.quiz.passPercent * max ? "Pass" : "Fail"}`}</p>}
      {attempt && <div className={styles.questions}>
        {data.questions.map((question, index) => <fieldset className={styles.question} key={index} disabled={busy || !running || checkTime}>
          <legend>Question {index + 1} · {question.points} points</legend>
          <p>{question.prompt}</p>
          {running ? question.type === "written" ?
            <textarea aria-label={`Answer question ${index + 1}`} maxLength={4000} rows={3} value={String(answers[index] ?? "")} onChange={(event) => change(index, event.target.value)} /> :
            question.options.map((option, code) => <label className={styles.option} key={code}>
              <input type="radio" name={`student-question-${index}`} checked={answers[index] === code} onChange={() => change(index, code)} /><span>{option}</span>
            </label>) : <>
              <p>Your answer: {typeof answers[index] === "number" ? question.options[Number(answers[index])] : answers[index] || "No answer"}</p>
              {attempt.released && <>
                <p>{question.type === "written" ? `Marking rubric: ${question.rubric}` : `Correct answer: ${question.options[question.answer ?? -1]}`}</p>
                <p>Points awarded: {attempt.scores?.[index]} / {question.points}</p>
              </>}
            </>}
        </fieldset>)}
      </div>}
      {running && <div className={`${base.actions} ${styles.endActions}`}>
        <button type="button" className={base.secondary} disabled={busy || !dirty || checkTime} onClick={() => void action("save", attempt, answers)}><Save size={15} /> Save progress</button>
        <button type="button" className={theme.primary} disabled={busy || checkTime} onClick={() => {
          if (window.confirm("Submit this attempt? You cannot edit the answers after submission.")) void action("submit", attempt, answers);
        }}><Send size={15} /> Submit quiz</button>
      </div>}
      {data.previousResults.length > 0 && <div className={styles.preview}>
        <h3>Previous released results</h3>
        <ul>{data.previousResults.map((result) => <li key={result.attemptNo}>Attempt {result.attemptNo} · {result.points} / {result.total} · {result.passed ? "Pass" : "Fail"}</li>)}</ul>
      </div>}
    </section>}
  </main>;
}

