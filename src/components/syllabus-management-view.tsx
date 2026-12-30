"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Archive, BookOpen, Check, Download, FileText, GraduationCap, Pencil, Plus, RotateCcw, Search, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./syllabus-management-view.module.css";

type Status = "Active" | "Inactive";
type Topic = { id: number; curriculumId: number; chapterNumber: number; chapterTitle: string; topicTitle: string; description: string; objectives: string; estimatedClasses: number; status: Status };
type Curriculum = { id: number; campus: string; yearId: number; session: string; classId: number; className: string; subjectId: number; subjectName: string; subjectCode: string; title: string; description: string; status: Status; topicCount: number; activeTopicCount: number };
type YearOption = { id: number; name: string; status: string };
type Option = { id: number; name: string; code: string };
type Catalog = { selectedCampus: string; campuses: string[]; years: YearOption[]; classes: Option[]; subjects: Option[]; curricula: Curriculum[]; topics: Topic[]; error?: string };
type CurriculumForm = { id?: number; campus: string; yearId: number | null; classId: number | null; subjectId: number | null; title: string; description: string };
type TopicForm = { id?: number; curriculumId: number; chapterNumber: number; chapterTitle: string; topicTitle: string; description: string; objectives: string; estimatedClasses: number };
type PendingDelete = { kind: "curriculum" | "topic"; id: number; label: string };
type ChapterGroup = { key: string; number: number; title: string; topics: Topic[] };

const EMPTY: Catalog = { selectedCampus: "", campuses: [], years: [], classes: [], subjects: [], curricula: [], topics: [] };
const csv = (value: string | number | null) => '"' + String(value ?? "").replaceAll('"', '""') + '"';

function groupTopics(topics: Topic[]): ChapterGroup[] {
  const map = new Map<string, ChapterGroup>();
  for (const topic of topics) {
    const key = topic.chapterNumber + "::" + topic.chapterTitle;
    const existing = map.get(key);
    if (existing) existing.topics.push(topic);
    else map.set(key, { key, number: topic.chapterNumber, title: topic.chapterTitle, topics: [topic] });
  }
  return [...map.values()];
}

export default function SyllabusManagementView({ page }: { page: PageSpec }) {
  const [catalog, setCatalog] = useState<Catalog>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"All" | Status>("All");
  const [classFilter, setClassFilter] = useState("all");
  const [sessionFilter, setSessionFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [curriculumForm, setCurriculumForm] = useState<CurriculumForm | null>(null);
  const [topicForm, setTopicForm] = useState<TopicForm | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/curriculum", { cache: "no-store" });
    const data = (await response.json()) as Catalog;
    if (!response.ok) throw new Error(data.error || "Could not load the syllabus.");
    setCatalog(data);
  }, []);

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      void load()
        .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Could not load the syllabus."); })
        .finally(() => { if (live) setLoading(false); });
    }, 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [load]);

  const topicsByCurriculum = useMemo(() => {
    const map = new Map<number, Topic[]>();
    for (const topic of catalog.topics) {
      const list = map.get(topic.curriculumId);
      if (list) list.push(topic);
      else map.set(topic.curriculumId, [topic]);
    }
    return map;
  }, [catalog.topics]);

  const stats = useMemo(() => {
    const classIds = new Set(catalog.curricula.map((c) => c.classId));
    const chapterKeys = new Set(catalog.topics.map((t) => t.curriculumId + ":" + t.chapterNumber + ":" + t.chapterTitle));
    return {
      classes: classIds.size,
      curricula: catalog.curricula.length,
      activeCurricula: catalog.curricula.filter((c) => c.status === "Active").length,
      hiddenCurricula: catalog.curricula.filter((c) => c.status !== "Active").length,
      chapters: chapterKeys.size,
      activeTopics: catalog.topics.filter((t) => t.status === "Active").length,
      hiddenTopics: catalog.topics.filter((t) => t.status !== "Active").length,
    };
  }, [catalog]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return catalog.curricula.filter((c) => {
      if (tab !== "All" && c.status !== tab) return false;
      if (classFilter !== "all" && String(c.classId) !== classFilter) return false;
      if (sessionFilter !== "all" && String(c.yearId) !== sessionFilter) return false;
      if (!needle) return true;
      const topics = topicsByCurriculum.get(c.id) ?? [];
      const haystack = [c.title, c.description, c.className, c.subjectName, c.subjectCode, c.session, ...topics.map((t) => t.topicTitle + " " + t.chapterTitle + " " + t.description)].join(" ").toLowerCase();
      return haystack.includes(needle);
    });
  }, [catalog.curricula, topicsByCurriculum, tab, classFilter, sessionFilter, query]);

  const send = async (payload: Record<string, unknown>, message: string) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/curriculum", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "The syllabus could not be saved.");
      await load();
      setNotice(message);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "The syllabus could not be saved.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openNewCurriculum = () => {
    setError("");
    setCurriculumForm({ campus: catalog.selectedCampus || catalog.campuses[0] || "Main Campus", yearId: catalog.years.find((y) => y.status === "Active")?.id ?? catalog.years[0]?.id ?? null, classId: null, subjectId: null, title: "", description: "" });
  };

  const openEditCurriculum = (c: Curriculum) => {
    setError("");
    setCurriculumForm({ id: c.id, campus: c.campus, yearId: c.yearId, classId: c.classId, subjectId: c.subjectId, title: c.title, description: c.description });
  };

  const openNewTopic = (c: Curriculum) => {
    setError("");
    const topics = topicsByCurriculum.get(c.id) ?? [];
    const lastChapter = topics.reduce((max, t) => Math.max(max, t.chapterNumber), 0);
    const nextChapter = lastChapter + 1;
    setTopicForm({ curriculumId: c.id, chapterNumber: nextChapter, chapterTitle: "", topicTitle: "", description: "", objectives: "", estimatedClasses: 1 });
  };

  const openEditTopic = (t: Topic) => {
    setError("");
    setTopicForm({ id: t.id, curriculumId: t.curriculumId, chapterNumber: t.chapterNumber, chapterTitle: t.chapterTitle, topicTitle: t.topicTitle, description: t.description, objectives: t.objectives, estimatedClasses: t.estimatedClasses });
  };

  const saveCurriculum = async (e: FormEvent) => {
    e.preventDefault();
    if (!curriculumForm) return;
    if (!curriculumForm.yearId || !curriculumForm.classId || !curriculumForm.subjectId) { setError("Choose session, class and subject."); return; }
    const ok = await send({ action: "save-curriculum", ...curriculumForm, id: curriculumForm.id ?? 0 }, curriculumForm.id ? "Syllabus updated." : "Syllabus created. Add topics to publish it for parents.");
    if (ok) setCurriculumForm(null);
  };

  const saveTopic = async (e: FormEvent) => {
    e.preventDefault();
    if (!topicForm) return;
    if (!topicForm.chapterTitle.trim() || !topicForm.topicTitle.trim()) { setError("Enter chapter and topic titles."); return; }
    const ok = await send({ action: "save-topic", ...topicForm, id: topicForm.id ?? 0 }, topicForm.id ? "Topic updated." : "Topic added.");
    if (ok) setTopicForm(null);
  };

  const toggleCurriculum = (c: Curriculum) => void send({ action: "toggle-curriculum", id: c.id }, c.status === "Active" ? c.title + " hidden from parents." : c.title + " published to parents.");
  const toggleTopic = (t: Topic) => void send({ action: "toggle-topic", id: t.id }, t.status === "Active" ? t.topicTitle + " hidden from parents." : t.topicTitle + " published to parents.");

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const ok = await send({ action: pendingDelete.kind === "curriculum" ? "delete-curriculum" : "delete-topic", id: pendingDelete.id }, pendingDelete.label + " deleted.");
    if (ok) setPendingDelete(null);
  };

  const exportCsv = () => {
    const headers = ["Campus", "Session", "Class", "Subject", "Curriculum", "Curriculum status", "Chapter", "Chapter title", "Topic", "Description", "Learning objectives", "Estimated classes", "Topic status"];
    const lines = [headers.map(csv).join(",")];
    for (const c of filtered) {
      const topics = topicsByCurriculum.get(c.id) ?? [];
      const curriculumStatus = c.status === "Active" ? "Published" : "Hidden";
      if (!topics.length) {
        lines.push([c.campus, c.session, c.className, c.subjectName, c.title, curriculumStatus, "", "", "", "", "", "", ""].map(csv).join(","));
        continue;
      }
      for (const t of topics) {
        lines.push([c.campus, c.session, c.className, c.subjectName, c.title, curriculumStatus, t.chapterNumber, t.chapterTitle, t.topicTitle, t.description, t.objectives, t.estimatedClasses, t.status === "Active" ? "Published" : "Hidden"].map(csv).join(","));
      }
    }
    const url = URL.createObjectURL(new Blob(["\uFEFF", lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "syllabus.csv";
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice("Exported " + filtered.length + " syllabi.");
  };

  const suggestionText = (form: CurriculumForm) => {
    const klass = catalog.classes.find((c) => c.id === form.classId);
    const subject = catalog.subjects.find((s) => s.id === form.subjectId);
    return klass && subject ? klass.name + " " + subject.name + " Curriculum" : "";
  };

  const changeCurriculumSelection = (patch: Partial<CurriculumForm>) => {
    setCurriculumForm((prev) => {
      if (!prev) return prev;
      const wasSuggested = prev.title === suggestionText(prev);
      const next = { ...prev, ...patch };
      if (!next.id && (wasSuggested || !next.title) && next.classId && next.subjectId) {
        next.title = suggestionText(next);
      }
      return next;
    });
  };

  return (
    <div className={styles.page}>
      <header className={styles.hero}>
        <div>
          <span className={styles.kicker}><Sparkles size={14} />{page.module}</span>
          <h1>{page.title}</h1>
          <p>Build the class-wise syllabus once. Published chapters and topics appear in the parent mobile app&apos;s Syllabus screen for that class.</p>
          <div className={styles.heroMeta}>
            <span><GraduationCap size={15} />{stats.classes} classes - {stats.curricula} syllabi</span>
            <span><BookOpen size={15} />{stats.activeTopics} published topics</span>
            <span><ShieldCheck size={15} />{catalog.selectedCampus ? "Showing " + catalog.selectedCampus + " only" : "Showing all campuses"}</span>
          </div>
        </div>
        <div className={styles.heroActions}>
          <button type="button" className={styles.outlineButton} onClick={exportCsv}><Download size={16} />Export CSV</button>
          <button type="button" className={styles.primaryButton} onClick={openNewCurriculum}><Plus size={17} />New syllabus</button>
        </div>
      </header>

      {notice && <div className={styles.notice} role="status"><Check size={17} />{notice}<button type="button" onClick={() => setNotice("")} aria-label="Dismiss"><X size={15} /></button></div>}
      {error && !curriculumForm && !topicForm && <div className={styles.error} role="alert">{error}</div>}

      <section className={styles.metrics} aria-label="Syllabus overview">
        <article><GraduationCap /><div><span>Classes with syllabus</span><strong>{stats.classes}</strong><small>{stats.curricula} curriculum plans</small></div></article>
        <article><BookOpen /><div><span>Published topics</span><strong>{stats.activeTopics}</strong><small>{stats.hiddenTopics} hidden from parents</small></div></article>
        <article><FileText /><div><span>Chapters</span><strong>{stats.chapters}</strong><small>Across every subject</small></div></article>
        <article><Sparkles /><div><span>Published plans</span><strong>{stats.activeCurricula}</strong><small>{stats.hiddenCurricula} hidden plans</small></div></article>
      </section>

      <section className={styles.workspace}>
        <div className={styles.workspaceHead}>
          <div>
            <span>CURRICULUM BUILDER</span>
            <h2>Class syllabus and topics</h2>
            <p>Add a subject plan for a class and session, then list its chapters, topics and learning objectives.</p>
          </div>
          <div className={styles.tabs} role="tablist" aria-label="Syllabus status">
            <button type="button" role="tab" aria-selected={tab === "All"} className={tab === "All" ? styles.selected : ""} onClick={() => setTab("All")}>All <b>{catalog.curricula.length}</b></button>
            <button type="button" role="tab" aria-selected={tab === "Active"} className={tab === "Active" ? styles.selected : ""} onClick={() => setTab("Active")}>Published <b>{stats.activeCurricula}</b></button>
            <button type="button" role="tab" aria-selected={tab === "Inactive"} className={tab === "Inactive" ? styles.selected : ""} onClick={() => setTab("Inactive")}>Hidden <b>{stats.hiddenCurricula}</b></button>
          </div>
        </div>

        <div className={styles.toolbar}>
          <label><Search size={17} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search class, subject, chapter or topic" aria-label="Search syllabus" /></label>
          <select value={classFilter} onChange={(e) => setClassFilter(e.target.value)} aria-label="Filter by class">
            <option value="all">All classes</option>
            {catalog.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={sessionFilter} onChange={(e) => setSessionFilter(e.target.value)} aria-label="Filter by session">
            <option value="all">All sessions</option>
            {catalog.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </select>
          <span>{filtered.length} shown</span>
        </div>

        <div className={styles.list}>
          {loading ? (
            <p className={styles.empty}>Loading syllabus...</p>
          ) : filtered.length ? (
            filtered.map((c) => {
              const topics = topicsByCurriculum.get(c.id) ?? [];
              const chapters = groupTopics(topics);
              return (
                <article className={styles.curriculumCard} key={c.id}>
                  <div className={styles.curriculumHead}>
                    <div className={styles.subjectIcon}>{c.subjectName.slice(0, 2).toUpperCase()}</div>
                    <div className={styles.curriculumMain}>
                      <div className={styles.curriculumTitle}>
                        <h3>{c.title}</h3>
                        <span className={c.status === "Active" ? styles.publishedBadge : styles.hiddenBadge}>{c.status === "Active" ? "Published" : "Hidden"}</span>
                      </div>
                      <div className={styles.facts}>
                        <span><ShieldCheck size={14} />{c.campus}</span>
                        <span><GraduationCap size={14} />{c.className}</span>
                        <span><BookOpen size={14} />{c.subjectName}{c.subjectCode ? " (" + c.subjectCode + ")" : ""}</span>
                        <span><FileText size={14} />{c.session}</span>
                        <span>{c.activeTopicCount}/{c.topicCount} topics live</span>
                      </div>
                      {c.description ? <p className={styles.curriculumDesc}>{c.description}</p> : null}
                    </div>
                    <div className={styles.cardActions}>
                      <button type="button" onClick={() => openNewTopic(c)}><Plus size={15} />Add topic</button>
                      <button type="button" onClick={() => openEditCurriculum(c)}><Pencil size={15} />Edit</button>
                      <button type="button" onClick={() => toggleCurriculum(c)}>{c.status === "Active" ? <><Archive size={15} />Hide</> : <><RotateCcw size={15} />Publish</>}</button>
                      <button type="button" className={styles.dangerButton} onClick={() => setPendingDelete({ kind: "curriculum", id: c.id, label: c.title })}><Trash2 size={15} />Delete</button>
                    </div>
                  </div>

                  {chapters.length ? (
                    <div className={styles.chapterList}>
                      {chapters.map((chapter) => (
                        <div className={styles.chapter} key={chapter.key}>
                          <div className={styles.chapterHead}>
                            <span className={styles.chapterBadge}>Ch {chapter.number}</span>
                            <div>
                              <strong>{chapter.title}</strong>
                              <small>{chapter.topics.length} topic{chapter.topics.length === 1 ? "" : "s"}</small>
                            </div>
                          </div>
                          <div className={styles.topicList}>
                            {chapter.topics.map((t) => (
                              <div className={styles.topicRow} key={t.id}>
                                <div className={styles.topicMain}>
                                  <div className={styles.topicTitle}>
                                    <strong>{t.topicTitle}</strong>
                                    <span className={t.status === "Active" ? styles.publishedBadge : styles.hiddenBadge}>{t.status === "Active" ? "Published" : "Hidden"}</span>
                                    <small>{t.estimatedClasses} period{t.estimatedClasses === 1 ? "" : "s"}</small>
                                  </div>
                                  {t.description ? <p>{t.description}</p> : null}
                                  {t.objectives ? <div className={styles.objectives}><ShieldCheck size={14} /><span><b>Learning objectives:</b> {t.objectives}</span></div> : null}
                                </div>
                                <div className={styles.topicActions}>
                                  <button type="button" onClick={() => openEditTopic(t)} aria-label={"Edit " + t.topicTitle}><Pencil size={15} /></button>
                                  <button type="button" onClick={() => toggleTopic(t)} aria-label={(t.status === "Active" ? "Hide " : "Publish ") + t.topicTitle}>{t.status === "Active" ? <Archive size={15} /> : <RotateCcw size={15} />}</button>
                                  <button type="button" className={styles.dangerButton} onClick={() => setPendingDelete({ kind: "topic", id: t.id, label: t.topicTitle })} aria-label={"Delete " + t.topicTitle}><Trash2 size={15} /></button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className={styles.noTopics}>
                      <span>No topics yet. Add the first chapter and topic so parents can see this syllabus.</span>
                      <button type="button" className={styles.outlineButton} onClick={() => openNewTopic(c)}><Plus size={15} />Add topic</button>
                    </div>
                  )}
                </article>
              );
            })
          ) : (
            <div className={styles.empty}>
              <BookOpen size={27} />
              <strong>No syllabus found</strong>
              <span>{catalog.curricula.length ? "Try another search or filter." : "Create the first syllabus for a class and subject."}</span>
              {!catalog.curricula.length && <button type="button" className={styles.primaryButton} onClick={openNewCurriculum}><Plus size={16} />New syllabus</button>}
            </div>
          )}
        </div>

        <footer className={styles.footer}><ShieldCheck size={17} />Published topics appear in the parent mobile app. Hidden or unpublished plans stay in the console only.</footer>
      </section>

      {curriculumForm && (
        <div className={styles.backdrop} onMouseDown={() => setCurriculumForm(null)}>
          <form className={styles.modal} onSubmit={saveCurriculum} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={curriculumForm.id ? "Edit syllabus" : "New syllabus"}>
            <div className={styles.modalHead}>
              <div>
                <span>SYLLABUS PLAN</span>
                <h2>{curriculumForm.id ? "Edit syllabus" : "New syllabus"}</h2>
                <p>Pick the session, class and subject, then give the plan a title.</p>
              </div>
              <button type="button" onClick={() => setCurriculumForm(null)} aria-label="Close"><X size={19} /></button>
            </div>
            {error && <div className={styles.error} role="alert">{error}</div>}
            <div className={styles.formGrid}>
              <label>Campus *
                <select required disabled={Boolean(catalog.selectedCampus)} value={curriculumForm.campus} onChange={(e) => setCurriculumForm({ ...curriculumForm, campus: e.target.value })}>
                  <option value="">Choose campus</option>
                  {catalog.campuses.map((name) => <option key={name} value={name}>{name}</option>)}
                  {curriculumForm.campus && !catalog.campuses.includes(curriculumForm.campus) && <option value={curriculumForm.campus}>{curriculumForm.campus}</option>}
                </select>
              </label>
              <label>Academic session *
                <select required value={curriculumForm.yearId ?? ""} onChange={(e) => changeCurriculumSelection({ yearId: Number(e.target.value) || null })}>
                  <option value="">Choose session</option>
                  {catalog.years.map((y) => <option key={y.id} value={y.id}>{y.name}{y.status === "Active" ? " (active)" : ""}</option>)}
                </select>
              </label>
              <label>Class *
                <select required value={curriculumForm.classId ?? ""} onChange={(e) => changeCurriculumSelection({ classId: Number(e.target.value) || null })}>
                  <option value="">Choose class</option>
                  {catalog.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label>Subject *
                <select required value={curriculumForm.subjectId ?? ""} onChange={(e) => changeCurriculumSelection({ subjectId: Number(e.target.value) || null })}>
                  <option value="">Choose subject</option>
                  {catalog.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}{s.code ? " (" + s.code + ")" : ""}</option>)}
                </select>
              </label>
              <label>Curriculum title *
                <input required maxLength={160} value={curriculumForm.title} onChange={(e) => setCurriculumForm({ ...curriculumForm, title: e.target.value })} placeholder="e.g. Grade 3 Mathematics Curriculum" />
              </label>
              <label className={styles.wide}>Description
                <textarea rows={3} maxLength={500} value={curriculumForm.description} onChange={(e) => setCurriculumForm({ ...curriculumForm, description: e.target.value })} placeholder="Optional note for staff about this syllabus plan" />
              </label>
            </div>
            <div className={styles.modalFoot}>
              <span><ShieldCheck size={15} />One plan per campus, session, class and subject.</span>
              <div>
                <button type="button" className={styles.outlineButton} onClick={() => setCurriculumForm(null)}>Cancel</button>
                <button className={styles.primaryButton} disabled={busy} type="submit"><Check size={16} />{busy ? "Saving..." : "Save syllabus"}</button>
              </div>
            </div>
          </form>
        </div>
      )}

      {topicForm && (
        <div className={styles.backdrop} onMouseDown={() => setTopicForm(null)}>
          <form className={styles.modal} onSubmit={saveTopic} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={topicForm.id ? "Edit topic" : "Add topic"}>
            <div className={styles.modalHead}>
              <div>
                <span>SYLLABUS TOPIC</span>
                <h2>{topicForm.id ? "Edit topic" : "Add topic"}</h2>
                <p>{catalog.curricula.find((c) => c.id === topicForm.curriculumId)?.title ?? "Syllabus"}</p>
              </div>
              <button type="button" onClick={() => setTopicForm(null)} aria-label="Close"><X size={19} /></button>
            </div>
            {error && <div className={styles.error} role="alert">{error}</div>}
            <div className={styles.formGrid}>
              <label>Chapter number *
                <input required type="number" min={1} max={999} value={topicForm.chapterNumber} onChange={(e) => setTopicForm({ ...topicForm, chapterNumber: Number(e.target.value) || 1 })} />
              </label>
              <label>Estimated periods
                <input type="number" min={1} max={200} value={topicForm.estimatedClasses} onChange={(e) => setTopicForm({ ...topicForm, estimatedClasses: Number(e.target.value) || 1 })} />
              </label>
              <label className={styles.wide}>Chapter title *
                <input required maxLength={160} value={topicForm.chapterTitle} onChange={(e) => setTopicForm({ ...topicForm, chapterTitle: e.target.value })} placeholder="e.g. Fractions" />
              </label>
              <label className={styles.wide}>Topic title *
                <input required maxLength={160} value={topicForm.topicTitle} onChange={(e) => setTopicForm({ ...topicForm, topicTitle: e.target.value })} placeholder="e.g. Equivalent fractions" />
              </label>
              <label className={styles.wide}>Description
                <textarea rows={3} maxLength={500} value={topicForm.description} onChange={(e) => setTopicForm({ ...topicForm, description: e.target.value })} placeholder="What this topic covers" />
              </label>
              <label className={styles.wide}>Learning objectives
                <textarea rows={3} maxLength={2000} value={topicForm.objectives} onChange={(e) => setTopicForm({ ...topicForm, objectives: e.target.value })} placeholder="What students should be able to do after this topic" />
              </label>
            </div>
            <div className={styles.modalFoot}>
              <span><ShieldCheck size={15} />Topics are published to parents by default.</span>
              <div>
                <button type="button" className={styles.outlineButton} onClick={() => setTopicForm(null)}>Cancel</button>
                <button className={styles.primaryButton} disabled={busy} type="submit"><Check size={16} />{busy ? "Saving..." : "Save topic"}</button>
              </div>
            </div>
          </form>
        </div>
      )}

      {pendingDelete && (
        <div className={styles.backdrop} onMouseDown={() => setPendingDelete(null)}>
          <div className={styles.confirm} onMouseDown={(e) => e.stopPropagation()} role="alertdialog" aria-modal="true" aria-label="Confirm delete">
            <div className={styles.confirmIcon}><Trash2 /></div>
            <h2>Delete {pendingDelete.label}?</h2>
            <p>{pendingDelete.kind === "curriculum" ? "This removes the syllabus plan and all of its topics. Parents will no longer see it. This cannot be undone." : "This topic is removed permanently. Parents will no longer see it."}</p>
            <div>
              <button type="button" className={styles.outlineButton} onClick={() => setPendingDelete(null)}>Cancel</button>
              <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => void confirmDelete()}>{busy ? "Deleting..." : "Delete"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
