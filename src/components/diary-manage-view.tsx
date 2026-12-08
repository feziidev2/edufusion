"use client";

import {
  AlertTriangle, BadgeCheck, CheckCircle2, NotebookPen, RefreshCw, Save, Search, Send,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PageSpec } from "@/lib/data";
import { diaryDateLabel, type DiaryRecord } from "@/lib/diary-sms";
import styles from "./diary-sms-view.module.css";
import fields from "./diary-manage-view.module.css";

/**
 * Daily Homework Diary > Add & Manage Diaries.
 *
 * The authoring half of the diary loop: a teacher writes a diary, keeps it as
 * a draft, publishes it to the student/parent feed, and can revise a published
 * diary — a revision keeps the original publish time and is always timestamped.
 */

const ENDPOINT = "/api/daily-homework-diary/diaries";

type Catalog = {
  classes: string[];
  sections: { className: string; sectionName: string }[];
  subjects: string[];
  assignments: { className: string; sectionName: string; subjectName: string }[];
};
type Diary = DiaryRecord;
type DiaryDetail = { diary: Diary; history: { id: number; event: string; actor: string; note: string; occurred: string }[] };
type Overview = { diaries: Diary[]; catalog: Catalog; today: string; campus: string };

type Draft = {
  diaryDate: string; className: string; sectionName: string; subjectName: string; topic: string;
  classwork: string; homework: string; dueDate: string; instructions: string; attachmentName: string;
};

const emptyDraft = (today: string): Draft => ({
  diaryDate: today, className: "", sectionName: "", subjectName: "", topic: "",
  classwork: "", homework: "", dueDate: today, instructions: "", attachmentName: "",
});

export default function DiaryManageView({ page }: { page: PageSpec }) {
  return <ManageDiaries key={page.path} page={page} />;
}

function ManageDiaries({ page }: { page: PageSpec }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [current, setCurrent] = useState<DiaryDetail | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [pending, setPending] = useState<string | null>("load");
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [confirmAsk, setConfirmAsk] = useState<{ title: string; body: string; label: string; run: () => void } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const busy = pending !== null;

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setFeedback({ text, tone });
    toastTimer.current = window.setTimeout(() => setFeedback(null), 12000);
  }, []);

  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  const request = useCallback(async <T,>(query = "", options?: RequestInit): Promise<T> => {
    const response = await fetch(ENDPOINT + query, { cache: "no-store", ...options });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "The diary request failed.");
    return data as T;
  }, []);

  const load = useCallback(async () => {
    setPending("load");
    try {
      const data = await request<Overview>();
      setOverview(data);
      setDraft((currentDraft) => currentDraft ?? emptyDraft(data.today));
    } catch (error) {
      notify(error instanceof Error ? error.message : "The diaries could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, request]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const open = useCallback(async (id: number) => {
    setPending(`open-${id}`);
    try {
      const data = await request<DiaryDetail>(`?id=${id}`);
      setCurrent(data);
      setDraft({
        diaryDate: data.diary.diaryDate, className: data.diary.className, sectionName: data.diary.sectionName,
        subjectName: data.diary.subjectName, topic: data.diary.topic, classwork: data.diary.classwork,
        homework: data.diary.homework, dueDate: data.diary.dueDate, instructions: data.diary.instructions,
        attachmentName: data.diary.attachmentName,
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : "The diary could not be opened.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, request]);

  const update = <K extends keyof Draft,>(key: K, value: Draft[K]) => {
    setDraft((item) => item && { ...item, [key]: value });
  };

  const act = async (action: "save" | "publish" | "revise") => {
    if (!draft) return;
    if (action !== "save") {
      setConfirmAsk({
        title: action === "publish" ? "Publish this diary" : "Save a revision",
        body: action === "publish"
          ? "Publish this diary to the student and parent feed? Teachers and guardians see it right away."
          : "Save a revision of this published diary? The original publish time is kept and the revision is timestamped.",
        label: action === "publish" ? "Publish diary" : "Save revision",
        run: () => void persist(action),
      });
      return;
    }
    await persist(action);
  };

  const persist = async (action: "save" | "publish" | "revise") => {
    if (!draft) return;
    setPending(action);
    try {
      const result = await request<{ diary: Diary }>("", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draft, action, id: current?.diary.id }),
      });
      notify(action === "save" ? "Draft saved." : action === "publish" ? "Diary published to the student and parent feed." : "Revision saved.");
      setCurrent((previous) => previous && previous.diary.id === result.diary.id
        ? { ...previous, diary: result.diary } : previous);
      await load();
      if (current) await open(current.diary.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The diary could not be saved.", "bad");
    } finally {
      setPending(null);
    }
  };

  const catalogue = overview?.catalog;
  const sections = (catalogue?.sections ?? []).filter((section) => !draft?.className || section.className === draft.className);
  const diaries = overview?.diaries ?? [];
  const visible = diaries.filter((diary) => (!filter || diary.status === filter)
    && [diary.topic, diary.diaryNo, diary.className, diary.sectionName, diary.subjectName, diary.createdBy]
      .some((value) => (value || "").toLowerCase().includes(search.trim().toLowerCase())));
  const metrics = [
    { label: "Drafts", value: diaries.filter((diary) => diary.status === "Draft").length },
    { label: "Published", value: diaries.filter((diary) => diary.status === "Published").length },
    { label: "Revised", value: diaries.filter((diary) => Boolean(diary.revisedAt)).length },
    { label: "This month", value: diaries.filter((diary) => diary.diaryDate.slice(0, 7) === (overview?.today ?? "").slice(0, 7)).length },
  ];
  const published = current?.diary.status === "Published";

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Add &amp; manage diaries</h1>
          <p className={styles.lead}>
            Write the class diary, keep it as a draft while you review, then publish it to the student and parent feed.
            A published diary can still be revised — the revision keeps the original publish time.
          </p>
          <div className={styles.actions}>
            <button className={styles.btn} disabled={busy} onClick={() => void load()} type="button">
              <RefreshCw size={15} className={pending === "load" ? styles.spin : undefined} /> {pending === "load" ? "Refreshing…" : "Refresh"}
            </button>
            {current ? <button className={styles.btn} type="button" onClick={() => { setCurrent(null); setDraft(emptyDraft(overview?.today ?? new Date().toISOString().slice(0, 10))); }}>
              <NotebookPen size={15} /> New diary
            </button> : null}
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artPhone} />
          <div className={styles.artBubble}><i /><i /><i /></div>
          <div className={styles.artSignal}><NotebookPen size={22} strokeWidth={1.9} /></div>
        </div>
      </header>

      {confirmAsk ? (
        <div className={styles.modal} role="presentation" onClick={() => setConfirmAsk(null)}>
          <div className={styles.modalCard} role="dialog" aria-modal="true" aria-label={confirmAsk.title}
            onClick={(event) => event.stopPropagation()}>
            <h3>{confirmAsk.title}</h3>
            <p>{confirmAsk.body}</p>
            <div className={styles.modalActions}>
              <button className={`${styles.btn} ${styles.btnPrimary}`} type="button"
                onClick={() => { const run = confirmAsk.run; setConfirmAsk(null); run(); }}>
                {confirmAsk.label}
              </button>
              <button className={`${styles.btn}`} type="button" onClick={() => setConfirmAsk(null)}>Cancel</button>
            </div>
          </div>
        </div>
      ) : null}

      {feedback ? (
        <div className={`${styles.toast} ${feedback.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{feedback.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {feedback.text}</span>
          <button className={styles.toastX} onClick={() => setFeedback(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      <div className={styles.metrics}>
        {metrics.map((metric) => (
          <div className={styles.metric} key={metric.label}>
            <NotebookPen size={19} aria-hidden="true" />
            <div><strong>{overview ? metric.value : "—"}</strong><span>{metric.label}</span></div>
          </div>
        ))}
      </div>

      <section className={styles.panel} id="diary-editor">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>{current ? (published ? "Revise a published diary" : "Diary draft") : "Write a class diary"}</h2>
              <p>{current ? `${current.diary.diaryNo} · revision ${current.diary.revision}` : "Only your assigned class and subject can be used."}</p>
            </div>
          </div>
          {current ? <span className={published ? styles.tagGreen : styles.tagAmber}>{current.diary.status}</span> : null}
        </div>

        {draft ? <div className={fields.form}>
          <label><span>Diary date</span><input type="date" required value={draft.diaryDate} onChange={(event) => update("diaryDate", event.target.value)} /></label>
          <label><span>Class</span><select value={draft.className} onChange={(event) => { update("className", event.target.value); update("sectionName", ""); }}>
            <option value="">Select class</option>
            {(catalogue?.classes ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label><span>Section</span><select value={draft.sectionName} onChange={(event) => update("sectionName", event.target.value)}>
            <option value="">Select section</option>
            {sections.map((section) => <option key={`${section.className}-${section.sectionName}`} value={section.sectionName}>
              {section.sectionName}{section.className ? ` · ${section.className}` : ""}
            </option>)}
          </select></label>
          <label><span>Subject</span><select value={draft.subjectName} onChange={(event) => update("subjectName", event.target.value)}>
            <option value="">Select subject</option>
            {(catalogue?.subjects ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label><span>Homework due date</span><input type="date" required value={draft.dueDate} onChange={(event) => update("dueDate", event.target.value)} /></label>
          <label><span>Attachment name</span><input maxLength={160} placeholder="worksheet.pdf" value={draft.attachmentName} onChange={(event) => update("attachmentName", event.target.value)} /></label>
          <label className={fields.wide}><span>Topic</span><input required maxLength={160} placeholder="Fractions — adding unlike denominators" value={draft.topic} onChange={(event) => update("topic", event.target.value)} /></label>
          <label className={fields.wide}><span>Classwork</span><textarea rows={3} maxLength={2000} placeholder="What was done in class today" value={draft.classwork} onChange={(event) => update("classwork", event.target.value)} /></label>
          <label className={fields.wide}><span>Homework</span><textarea rows={3} maxLength={2000} required placeholder="Exercise 4.2 — questions 1 to 8" value={draft.homework} onChange={(event) => update("homework", event.target.value)} /></label>
          <label className={fields.wide}><span>Instructions for parents</span><textarea rows={2} maxLength={2000} placeholder="Parents: please ensure the workbook is signed" value={draft.instructions} onChange={(event) => update("instructions", event.target.value)} /></label>
        </div> : null}

        {current ? <div className={fields.readout}>
          <div><small>Published</small><strong>{current.diary.publishedAt || "Not published yet"}</strong></div>
          <div><small>Revised</small><strong>{current.diary.revisedAt || "No revision"}</strong></div>
          <div><small>Author</small><strong>{current.diary.createdBy}</strong></div>
          <div><small>Revision</small><strong>{current.diary.revision}</strong></div>
        </div> : null}

        <div className={styles.controls} style={{ marginTop: 13 }}>
          <button className={`${styles.btn} ${styles.btnPrimary}`} type="button" disabled={busy || !draft} onClick={() => void act("save")}>
            <Save size={15} /> Save draft
          </button>
          {!published ? (
            <button className={styles.btn} type="button" disabled={busy || !current} onClick={() => void act("publish")}>
              <Send size={15} /> Publish diary
            </button>
          ) : (
            <button className={styles.btn} type="button" disabled={busy || !current} onClick={() => void act("revise")}>
              <BadgeCheck size={15} /> Save revision
            </button>
          )}
        </div>

        {current?.history.length ? <ol className={fields.timeline}>
          {current.history.map((event) => <li key={event.id}>
            <strong>{event.event}</strong><small>{event.occurred} · {event.actor}</small>
            {event.note ? <p>{event.note}</p> : null}
          </li>)}
        </ol> : null}
      </section>

      <section className={styles.panel} id="diary-list">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Diary register</h2>
              <p>{visible.length} of {diaries.length} diaries · {overview?.campus || "All campuses"}</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input aria-label="Search diaries" placeholder="Topic, class, subject" type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            <select className={styles.miniBtn} aria-label="Filter diary status" value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="">All statuses</option>
              <option value="Draft">Draft</option>
              <option value="Published">Published</option>
            </select>
          </div>
        </div>
        {visible.length ? (
          <div className={styles.grid}>
            {visible.map((diary) => (
              <button className={`${styles.card} ${current?.diary.id === diary.id ? styles.cardOn : ""}`} key={diary.id} type="button"
                aria-pressed={current?.diary.id === diary.id} disabled={busy} onClick={() => void open(diary.id)}>
                <p className={styles.cardTitle}>{diary.topic}</p>
                <span className={styles.cardNo}>{diary.diaryNo}</span>
                <p className={styles.cardMeta}>
                  {diary.className} · {diary.sectionName} · {diary.subjectName}<br />
                  {diaryDateLabel(diary.diaryDate)} · due {diaryDateLabel(diary.dueDate)}
                </p>
                <div className={styles.cardFoot}>
                  <span className={diary.status === "Published" ? styles.tagGreen : styles.tagAmber}>{diary.status}</span>
                  {diary.revisedAt ? <span className={styles.tagSlate}>Revised</span> : <span className={styles.tagSlate}>{diary.createdBy}</span>}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.sourceEmpty}>
            <NotebookPen size={24} />
            <div><b>{diaries.length ? "No diary matches these filters." : "No diary yet"}</b>
              <p>Write the first diary above and publish it to the student and parent feed.</p></div>
          </div>
        )}
      </section>
    </section>
  );
}
