"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  GraduationCap,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Users,
  X,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import { api } from "@/lib/biometric-devices";
import type { LmsCourseDetail, LmsDirectory } from "@/lib/lms";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./academics-courses-view.module.css";

/**
 * Academics & Courses — the course catalog and learner enrollment hub.
 *
 * Data comes from /api/lms/courses (the LMS module's own tables): courses
 * carry real lesson / enrolment / progress aggregates. This screen is the
 * catalog — create a course, watch its learners, publish it — while lesson
 * authoring and enrolment management live in Study Materials – LMS (/lms),
 * which this page links to instead of duplicating.
 */

const ENDPOINT = "/api/lms/courses";
const STATUSES = ["All", "Draft", "Published", "Archived"] as const;

function statusTone(status: string) {
  if (status === "Published") return styles.tagGreen;
  if (status === "Archived") return styles.tagSlate;
  return styles.tagAmber;
}

function Field({ label, children, span = false }: { label: string; children: ReactNode; span?: boolean }) {
  return (
    <label className={local.field} style={span ? { gridColumn: "1 / -1" } : undefined}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function Dialog({ title, subtitle, onClose, children, footer }: { title: string; subtitle: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={local.modalBackdrop} onClick={onClose}>
      <div className={local.modal} role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <div className={local.modalHead}>
          <div><h2>{title}</h2><p>{subtitle}</p></div>
          <button className={local.closeBtn} onClick={onClose} type="button" aria-label="Close"><X size={16} /></button>
        </div>
        <div className={local.modalBody}>{children}</div>
        {footer ? <div className={local.modalFoot}>{footer}</div> : null}
      </div>
    </div>
  );
}

export default function AcademicsCoursesView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [data, setData] = useState<LmsDirectory | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<(typeof STATUSES)[number]>("All");
  const [classFilter, setClassFilter] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<LmsCourseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState({ title: "", className: "", teacherName: "", summary: "", requireAllLessons: true });
  const [formError, setFormError] = useState("");

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      setData((await api(ENDPOINT)) as LmsDirectory);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Course catalog could not be loaded.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    try {
      setDetail((await api(`${ENDPOINT}?courseId=${id}`)) as LmsCourseDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The course detail could not be loaded.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setClassFilter(campus); }, [campus]);

  const openCourse = (id: number) => {
    if (openId === id) { setOpenId(null); setDetail(null); return; }
    setOpenId(id);
    void loadDetail(id);
  };

  const act = async (payload: Record<string, unknown>, closeDialog = false, message?: string) => {
    setBusy(true);
    setError("");
    try {
      await api(ENDPOINT, { method: "POST", body: JSON.stringify(payload) });
      notify(message ?? "Saved.");
      if (closeDialog) setCreateOpen(false);
      await load(true);
      if (openId) await loadDetail(openId);
    } catch (err) {
      const text = err instanceof Error ? err.message : "The action could not be completed.";
      setError(text);
      notify(text, "bad");
    } finally {
      setBusy(false);
    }
  };

  const createCourse = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!draft.title.trim()) return setFormError("Course title is required.");
    if (!draft.className) return setFormError("Choose the class this course is for.");
    if (!draft.teacherName.trim()) return setFormError("Enter the teacher who runs this course.");
    await act({ action: "create-course", ...draft }, true, `${draft.title.trim()} drafted. Add lessons in the LMS, then publish.`);
  };

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.courses ?? []).filter((course) => {
      if (statusFilter !== "All" && course.status !== statusFilter) return false;
      if (classFilter && course.className !== classFilter) return false;
      if (!term) return true;
      return `${course.courseCode} ${course.title} ${course.className} ${course.teacherName}`.toLowerCase().includes(term);
    });
  }, [data, search, statusFilter, classFilter]);

  const summary = data?.summary;
  const canManage = data?.userRole === "admin";
  const metrics = [
    { label: "Courses", value: summary?.courses ?? 0, icon: BookOpen },
    { label: "Published", value: summary?.published ?? 0, icon: CheckCircle2 },
    { label: "Learners enrolled", value: summary?.learners ?? 0, icon: Users },
    { label: "Average progress", value: `${summary?.averageProgress ?? 0}%`, icon: GraduationCap },
  ];

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><GraduationCap size={16} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <button className={base.primary} disabled={!canManage || loading} onClick={() => { setFormError(""); setDraft({ title: "", className: "", teacherName: "", summary: "", requireAllLessons: true }); setCreateOpen(true); }} type="button">
              <Plus size={15} /> Create Course
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><GraduationCap size={44} /></div><span><ClipboardList size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={tabulation.metrics} aria-label="Catalog summary">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}><span><Icon size={17} aria-hidden="true" /></span><div><small>{label}</small><strong>{value}</strong></div></div>
        ))}
      </div>

      {!canManage && data ? (
        <div className={local.docNote}>
          <ShieldAlert size={15} />
          <span>You can read the catalog, but creating and publishing courses is admin-only.</span>
        </div>
      ) : null}

      <section className={styles.panel} id="course-filters">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Catalog filters</h2>
              <p>{filtered.length} of {data?.courses.length ?? 0} course(s) shown</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input aria-label="Search courses" onChange={(e) => setSearch(e.target.value)} placeholder="Code, title, teacher…" value={search} />
            </label>
            <div className={styles.segmented} role="radiogroup" aria-label="Status filter">
              {STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  role="radio"
                  aria-checked={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                >
                  {status}
                </button>
              ))}
            </div>
            <label className={local.filterField}>
              <select aria-label="Class filter" onChange={(e) => setClassFilter(e.target.value)} value={classFilter}>
                <option value="">All classes</option>
                {(data?.classes ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Course catalog</h2>
              <p>Select a course to see its lessons, learners and history. Mandatory enrollment follows class enrollment.</p>
            </div>
          </div>
        </div>

        {loading ? (
          <p className={styles.empty}>Loading course catalog…</p>
        ) : !filtered.length ? (
          <p className={styles.empty}>
            {data?.courses.length ? "No courses match these filters." : "No courses yet. Create the first course, add lessons in the LMS, then publish it."}
          </p>
        ) : (
          <>
            <div className={local.tableWrap}>
              <table className={local.table}>
                <thead>
                  <tr><th>Course</th><th>Class</th><th>Teacher</th><th>Lessons</th><th>Learners</th><th>Progress</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {filtered.map((course) => {
                    const open = openId === course.id;
                    return (
                      <tr
                        key={course.id}
                        className={`${local.courseRow} ${open ? local.courseRowOpen : ""}`}
                        onClick={() => openCourse(course.id)}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCourse(course.id); } }}
                        tabIndex={0}
                        aria-expanded={open}
                      >
                        <td><b>{course.title}</b><small className={local.mono}>{course.courseCode}{course.summary ? ` · ${course.summary}` : ""}</small></td>
                        <td>{course.className}</td>
                        <td>{course.teacherName || "—"}</td>
                        <td>{course.publishedLessons}/{course.lessonCount} published</td>
                        <td>{course.enrolledCount}</td>
                        <td>{course.averageProgress}%</td>
                        <td><span className={`${styles.tag} ${statusTone(course.status)}`}>{course.status}</span></td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className={local.rowActions}>
                            {course.status === "Draft" ? (
                              <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void act({ action: "publish-course", courseId: course.id }, false, `${course.title} published.`)} type="button">
                                <Send size={12} /> Publish
                              </button>
                            ) : null}
                            <a className={styles.miniBtn} href="/lms">Open in LMS <ExternalLink size={12} /></a>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {openId ? (
              <div className={local.detailPanel}>
                {detailLoading || !detail ? (
                  <p className={styles.empty}>Loading course detail…</p>
                ) : (
                  <div className={local.detailGrid}>
                    <div>
                      <h3>Lessons — {detail.course.publishedLessons}/{detail.course.lessonCount} published</h3>
                      {detail.lessons.length ? (
                        <div className={local.tableWrap}>
                          <table className={local.table}>
                            <thead><tr><th>#</th><th>Lesson</th><th>Type</th><th>Status</th><th>Completed</th></tr></thead>
                            <tbody>
                              {detail.lessons.map((lesson) => (
                                <tr key={lesson.id}>
                                  <td>{lesson.sequenceNo}</td>
                                  <td><b>{lesson.title}</b><small>{lesson.durationMinutes ? `${lesson.durationMinutes} min` : "—"}{lesson.releaseDate ? ` · from ${lesson.releaseDate}` : ""}</small></td>
                                  <td>{lesson.lessonType}</td>
                                  <td><span className={`${styles.tag} ${lesson.status === "Published" ? styles.tagGreen : styles.tagSlate}`}>{lesson.status}</span></td>
                                  <td>{lesson.completedCount}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className={styles.empty}>No lessons yet — add them in the LMS before publishing.</p>
                      )}
                    </div>

                    <div>
                      <h3>Learners — {detail.learners.length} enrolled</h3>
                      {detail.learners.length ? (
                        <div className={local.tableWrap}>
                          <table className={local.table}>
                            <thead><tr><th>Learner</th><th>Class</th><th>Progress</th><th>Status</th></tr></thead>
                            <tbody>
                              {detail.learners.slice(0, 8).map((learner) => (
                                <tr key={learner.enrollmentId}>
                                  <td><b>{learner.fullName}</b><small className={local.mono}>{learner.admissionNo}</small></td>
                                  <td>{learner.className}{learner.sectionName ? ` ${learner.sectionName}` : ""}</td>
                                  <td>
                                    <span className={local.progressBar}><i style={{ width: `${learner.progressPct}%` }} /></span>
                                    <small>{learner.progressPct}%</small>
                                  </td>
                                  <td>{learner.status}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className={styles.empty}>No learners enrolled yet.</p>
                      )}
                      {detail.learners.length > 8 ? <p className={local.hint}>+ {detail.learners.length - 8} more in the LMS.</p> : null}

                      <h3 style={{ marginTop: 14 }}>History</h3>
                      <ol className={local.log}>
                        {detail.history.slice(0, 8).map((event) => (
                          <li key={event.id}>
                            <b>{event.event}</b>
                            {event.note ? <span>{event.note}</span> : null}
                            <small>{event.occurred} · {event.actor}</small>
                          </li>
                        ))}
                        {!detail.history.length ? <li>No history yet.</li> : null}
                      </ol>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </section>

      <div className={local.docNote}>
        <AlertTriangle size={15} />
        <span>Single roster source: Classes and Subjects remain the structural source, and the LMS remains the lesson-authoring source. A subject/course cannot create an independent contradictory roster.</span>
      </div>

      {createOpen ? (
        <Dialog
          title="Create course"
          subtitle="Drafted first — add lessons in the LMS, then publish."
          onClose={() => setCreateOpen(false)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setCreateOpen(false)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} disabled={busy} form="ac-create-form" type="submit"><Plus size={14} /> Create as Draft</button>
            </>
          )}
        >
          <form id="ac-create-form" className={local.formGrid} onSubmit={createCourse}>
            <Field label="Course title *"><input autoFocus onChange={(e) => setDraft((c) => ({ ...c, title: e.target.value }))} placeholder="General Science" value={draft.title} /></Field>
            <Field label="Class *">
              <select onChange={(e) => setDraft((c) => ({ ...c, className: e.target.value }))} value={draft.className}>
                <option value="">Choose a class…</option>
                {(data?.classes ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </Field>
            <Field label="Teacher *">
              <input list="ac-teachers" onChange={(e) => setDraft((c) => ({ ...c, teacherName: e.target.value }))} placeholder="Ms. Farah Ali" value={draft.teacherName} />
              <datalist id="ac-teachers">{(data?.teacherNames ?? []).map((item) => <option key={item} value={item} />)}</datalist>
            </Field>
            <Field label="Summary (max 400 characters)"><input onChange={(e) => setDraft((c) => ({ ...c, summary: e.target.value }))} placeholder="A foundational science course…" value={draft.summary} /></Field>
            <label className={local.checkRow} style={{ gridColumn: "1 / -1" }}>
              <input checked={draft.requireAllLessons} onChange={(e) => setDraft((c) => ({ ...c, requireAllLessons: e.target.checked }))} type="checkbox" />
              <span>Require every lesson for completion.</span>
            </label>
          </form>
          {formError ? <p className={local.formError}>{formError}</p> : null}
        </Dialog>
      ) : null}
    </section>
  );
}
