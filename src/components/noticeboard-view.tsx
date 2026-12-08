"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  BellRing,
  CheckCircle2,
  Clock3,
  Eye,
  Globe2,
  History,
  Inbox,
  Megaphone,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./noticeboard-view.module.css";

/**
 * School noticeboard.
 *
 * Draft -> Submitted -> Approved -> Published -> Archived, with edits creating a
 * revision. Publishing writes real inbox entries ("notifications") for the audience.
 * Every action below talks to /api/school-noticeboard; there are no demo rows.
 */

const ENDPOINT = "/api/school-noticeboard";
const ALL_CAMPUSES = "All Campuses";

type Notice = {
  id: number;
  noticeNo: string;
  title: string;
  body: string;
  category: string;
  priority: string;
  campus: string;
  audience: string;
  className: string;
  visibility: string;
  privacyAck: boolean;
  attachmentLink: string;
  publishOn: string;
  expiresOn: string;
  notifyInbox: boolean;
  status: string;
  statusNote: string;
  revisionNo: number;
  submittedBy: string;
  approvedBy: string;
  publishedAt: string;
  archivedAt: string;
  recipientCount: number;
  createdBy: string;
  updatedAt: string;
};
type Options = { categories: string[]; priorities: string[]; audiences: string[]; visibilities: string[] };
type Stats = { drafts: number; awaitingReview: number; approved: number; live: number; archived: number };
type HistoryRow = { action: string; statusAfter: string; revisionNo: number; title: string; actor: string; note: string; at: string };
type Overview = {
  canEdit: boolean;
  role: string;
  campus: string;
  campuses: string[];
  classes: string[];
  tabs?: string[];
  options?: Options;
  stats?: Stats;
  notices: Notice[];
};
type Form = {
  id: number;
  title: string;
  body: string;
  category: string;
  priority: string;
  campus: string;
  audience: string;
  className: string;
  visibility: string;
  privacyAck: boolean;
  attachmentLink: string;
  publishOn: string;
  expiresOn: string;
  notifyInbox: boolean;
};
type Toast = { text: string; tone: "ok" | "bad" };
type HistoryMap = Record<number, HistoryRow[]>;

const EMPTY: Form = {
  id: 0,
  title: "",
  body: "",
  category: "General",
  priority: "Normal",
  campus: ALL_CAMPUSES,
  audience: "Everyone",
  className: "",
  visibility: "Restricted",
  privacyAck: false,
  attachmentLink: "",
  publishOn: "",
  expiresOn: "",
  notifyInbox: true,
};

const TABS = ["Draft", "Approval", "Published / Archive"] as const;

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

function audienceLine(notice: Notice) {
  const parts = [notice.audience];
  if (notice.className) parts.push(`${notice.className} parents`);
  parts.push(notice.campus);
  return parts.join(" · ");
}

function statusTone(status: string) {
  if (status === "Published") return styles.tagGreen;
  if (status === "Approved" || status === "Submitted") return styles.tagAmber;
  if (status === "Rejected") return styles.tagRed;
  if (status === "Archived") return styles.tagSlate;
  return styles.tagSlate;
}

export default function NoticeboardView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  return <Noticeboard key={campus} campus={campus} page={page} />;
}

function Noticeboard({ campus, page }: { campus: string; page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Draft");
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<Form>(EMPTY);
  const [history, setHistory] = useState<HistoryMap>({});
  const [openHistory, setOpenHistory] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>("load");
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setBusy("load");
    try {
      const response = await fetch(`${ENDPOINT}?tab=${encodeURIComponent(tab)}&q=${encodeURIComponent(search)}`, {
        cache: "no-store",
      });
      const payload = await response.json();
      if (!response.ok) {
        notify(payload.error || "The noticeboard could not be loaded.", "bad");
        return;
      }
      setData(payload as Overview);
    } catch {
      notify("The noticeboard could not be loaded. Refresh to retry.", "bad");
    } finally {
      setBusy(null);
    }
  }, [notify, search, tab]);

  useEffect(() => {
    void load();
  }, [load]);

  const canEdit = Boolean(data?.canEdit);
  const notices = data?.notices ?? [];

  const metrics = useMemo(() => {
    const stats = data?.stats;
    return [
      { label: "Drafts", value: stats?.drafts, icon: Save },
      { label: "Awaiting review", value: stats?.awaitingReview, icon: Clock3 },
      { label: "Published live", value: stats?.live, icon: BellRing },
      { label: "Archived", value: stats?.archived, icon: Archive },
    ];
  }, [data?.stats]);

  const setField = <K extends keyof Form>(key: K, value: Form[K]) => setForm((current) => ({ ...current, [key]: value }));

  function editNotice(notice: Notice) {
    setForm({
      id: notice.id,
      title: notice.title,
      body: notice.body,
      category: notice.category,
      priority: notice.priority,
      campus: notice.campus,
      audience: notice.audience,
      className: notice.className,
      visibility: notice.visibility,
      privacyAck: notice.privacyAck,
      attachmentLink: notice.attachmentLink,
      publishOn: notice.publishOn,
      expiresOn: notice.expiresOn,
      notifyInbox: notice.notifyInbox,
    });
    setOpenHistory(null);
  }

  async function save() {
    setBusy("save");
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", ...form }),
      });
      const payload = await response.json();
      if (!response.ok) {
        notify(payload.error || "The notice could not be saved.", "bad");
        return false;
      }
      notify(payload.message || "Draft saved.");
      setForm((current) => ({ ...current, id: payload.id }));
      await load(true);
      return true;
    } catch {
      notify("The notice could not be saved. Refresh to retry.", "bad");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function act(action: string, notice: Notice, extra: Record<string, unknown> = {}) {
    setBusy(`${action}-${notice.id}`);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: notice.id, ...extra }),
      });
      const payload = await response.json();
      if (!response.ok) {
        notify(payload.error || "The action could not be completed.", "bad");
        return;
      }
      notify(payload.message || "Done.");
      await load(true);
    } catch {
      notify("The action could not be completed. Refresh to retry.", "bad");
    } finally {
      setBusy(null);
    }
  }

  async function submitForReview(notice: Notice) {
    const ok = await window.confirm(
      `Submit "${notice.title}" for review?\n\nA reviewer approves it before it can be published.`,
    );
    if (!ok) return;
    await act("submit", notice);
  }

  async function approve(notice: Notice) {
    const ok = await window.confirm(
      `Approve "${notice.title}"?\n\nIt publishes on ${notice.publishOn}, or you can publish it now.`,
    );
    if (!ok) return;
    await act("approve", notice);
  }

  async function reject(notice: Notice) {
    const reason = window.prompt(`Why is "${notice.title}" returned to the drafter?`);
    if (!reason || !reason.trim()) return;
    await act("reject", notice, { reason: reason.trim() });
  }

  async function publish(notice: Notice) {
    const ok = await window.confirm(
      `Publish "${notice.title}"?\n\nAudience: ${audienceLine(notice)}\nInbox entries are created for every matching guardian or staff member.`,
    );
    if (!ok) return;
    await act("publish", notice);
  }

  async function archive(notice: Notice) {
    const ok = await window.confirm(`Archive "${notice.title}"?\n\nIt leaves the board. The audit history is kept.`);
    if (!ok) return;
    await act("archive", notice);
  }

  async function toggleHistory(notice: Notice) {
    if (openHistory === notice.id) {
      setOpenHistory(null);
      return;
    }
    setOpenHistory(notice.id);
    if (history[notice.id]) return;
    try {
      const response = await fetch(`${ENDPOINT}?history=${notice.id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) {
        notify(payload.error || "The history could not be loaded.", "bad");
        return;
      }
      setHistory((current) => ({ ...current, [notice.id]: payload.history as HistoryRow[] }));
    } catch {
      notify("The history could not be loaded. Refresh to retry.", "bad");
    }
  }

  const refreshButton = (
    <button className={base.secondary} disabled={busy !== null} onClick={() => void load()} type="button">
      <RefreshCw size={15} /> Refresh
    </button>
  );

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Megaphone size={17} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>
            Draft a notice, send it for review, then publish it to the parents&rsquo;, staff or school inbox.
            Every notice keeps its revisions, and expired notices archive with their audit trail.
          </p>
          <div className={base.heroActions}>
            {refreshButton}
            {canEdit ? (
              <button
                className={base.primary}
                onClick={() => { setForm({ ...EMPTY, publishOn: today() }); setOpenHistory(null); }}
                type="button"
              >
                <Plus size={15} /> New notice
              </button>
            ) : null}
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#nb-board">Notice board <Eye size={15} /></a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><Megaphone size={44} /></div><span><BellRing size={25} /></span></div>
      </header>

      {data && !canEdit ? <div className={styles.notice}>
        You are signed in as {data.role}. You can read the notices published for you.
      </div> : null}

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {canEdit ? (
        <div className={styles.metrics}>
          {metrics.map(({ label, value, icon: Icon }) => (
            <article className={styles.metric} key={label}>
              <Icon size={17} aria-hidden="true" />
              <div><strong>{value ?? "—"}</strong><span>{label}</span></div>
            </article>
          ))}
        </div>
      ) : null}

      <div className={local.privacy}>
        <ShieldCheck size={16} />
        <div>
          <b>Audience and privacy control.</b>
          <span>
            Public visibility is a separate toggle. Student-private data cannot be placed on the public noticeboard;
            restricted notices stay with the selected campus and audience.
          </span>
        </div>
      </div>

      {canEdit ? (
        <div className={local.split}>
          <section className={styles.panel} id="nb-board">
            <div className={styles.panelHead}>
              <div className={styles.panelTitle}>
                <span className={styles.step}>01</span>
                <div>
                  <h2>Notice board</h2>
                  <p>{campus || "All campuses"} · {notices.length} shown</p>
                </div>
              </div>
              <label className={styles.search}>
                <Search size={14} />
                <input
                  aria-label="Search notices"
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Title or notice number"
                  type="search"
                  value={search}
                />
              </label>
            </div>

            <div className={styles.segmented} role="radiogroup" aria-label="Notice stages">
              {TABS.map((option) => (
                <button
                  aria-checked={tab === option}
                  key={option}
                  onClick={() => setTab(option)}
                  role="radio"
                  type="button"
                >
                  {option}
                </button>
              ))}
            </div>

            {!notices.length ? (
              <p className={styles.empty}>
                {busy === "load" ? "Loading notices…" : notices.length ? "No notices match your search." : `Nothing in ${tab} yet.`}
              </p>
            ) : (
              <div className={local.list}>
                {notices.map((notice) => (
                  <article className={`${local.item} ${form.id === notice.id ? local.itemOn : ""}`} key={notice.id}>
                    <div className={local.itemTop}>
                      <div>
                        <h3>{notice.title}</h3>
                        <small>{notice.noticeNo} · revision {notice.revisionNo} · {notice.updatedAt}</small>
                      </div>
                      <div className={local.tags}>
                        <span className={`${styles.tag} ${statusTone(notice.status)}`}>{notice.status}</span>
                        <span className={`${styles.tag} ${notice.priority === "Urgent" || notice.priority === "High" ? styles.tagRed : styles.tagSlate}`}>
                          {notice.priority}
                        </span>
                        <span className={styles.tag}>{notice.category}</span>
                        <span className={`${styles.tag} ${notice.visibility === "Public" ? styles.tagGreen : styles.tagSlate}`}>
                          {notice.visibility}
                        </span>
                      </div>
                    </div>

                    <p className={local.snippet}>{notice.body}</p>

                    <div className={local.meta}>
                      <span><Users size={13} /> {audienceLine(notice)}</span>
                      <span><Clock3 size={13} /> {notice.publishOn} → {notice.expiresOn}</span>
                      {notice.status === "Published" ? <span><Inbox size={13} /> {notice.recipientCount} inbox entries · {notice.publishedAt}</span> : null}
                      {notice.status === "Archived" ? <span><Archive size={13} /> archived {notice.archivedAt}</span> : null}
                      {notice.statusNote ? <span className={local.note}><AlertTriangle size={13} /> {notice.statusNote}</span> : null}
                    </div>

                    <div className={local.itemActions}>
                      {canEdit ? (
                        <button className={styles.btn} onClick={() => editNotice(notice)} type="button">
                          <Save size={14} /> Edit
                        </button>
                      ) : null}
                      {canEdit && (notice.status === "Draft" || notice.status === "Rejected") ? (
                        <button className={styles.btn} disabled={busy !== null} onClick={() => void submitForReview(notice)} type="button">
                          <Send size={14} /> Submit for review
                        </button>
                      ) : null}
                      {canEdit && notice.status === "Submitted" ? (
                        <>
                          <button className={styles.btnPrimary} disabled={busy !== null} onClick={() => void approve(notice)} type="button">
                            <CheckCircle2 size={14} /> Approve
                          </button>
                          <button className={styles.btn} disabled={busy !== null} onClick={() => void reject(notice)} type="button">
                            Return to drafter
                          </button>
                        </>
                      ) : null}
                      {canEdit && notice.status === "Approved" ? (
                        <button className={styles.btnPrimary} disabled={busy !== null} onClick={() => void publish(notice)} type="button">
                          <Send size={14} /> Publish now
                        </button>
                      ) : null}
                      {canEdit && notice.status === "Published" ? (
                        <button className={styles.btn} disabled={busy !== null} onClick={() => void archive(notice)} type="button">
                          <Archive size={14} /> Archive
                        </button>
                      ) : null}
                      {canEdit ? (
                        <button className={styles.btn} onClick={() => void toggleHistory(notice)} type="button">
                          <History size={14} /> Revisions
                        </button>
                      ) : null}
                    </div>

                    {openHistory === notice.id ? (
                      <div className={local.history}>
                        <span className={local.previewLabel}>Revision history</span>
                        {!history[notice.id] ? (
                          <p className={local.hint}>Loading history…</p>
                        ) : !history[notice.id].length ? (
                          <p className={local.hint}>No history recorded yet.</p>
                        ) : (
                          <ol>
                            {history[notice.id].map((row, index) => (
                              <li key={`${row.at}-${index}`}>
                                <span className={styles.tag}>{row.action}</span>
                                <div>
                                  <b>Revision {row.revisionNo} · {row.statusAfter}</b>
                                  <small>{row.actor} · {row.at}</small>
                                  {row.note ? <small>{row.note}</small> : null}
                                </div>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </section>

          <aside className={styles.panel}>
            <div className={styles.panelHead}>
              <div className={styles.panelTitle}>
                <span className={styles.step}>02</span>
                <div>
                  <h2>{form.id ? "Edit notice" : "New notice"}</h2>
                  <p>{form.id ? "Edits create a new revision and return the notice to draft." : "Save it as a draft first, then send it for review."}</p>
                </div>
              </div>
            </div>

            <label className={local.field}>
              <span>Title *</span>
              <input
                className={local.input}
                maxLength={160}
                onChange={(event) => setField("title", event.target.value)}
                placeholder="e.g. Mid-term parent meeting"
                value={form.title}
              />
            </label>

            <label className={local.field}>
              <span>Body *</span>
              <textarea
                className={`${styles.textarea} ${local.body}`}
                maxLength={2000}
                onChange={(event) => setField("body", event.target.value)}
                placeholder="Write the notice the audience will read."
                value={form.body}
              />
            </label>

            <div className={local.grid2}>
              <label className={local.field}>
                <span>Category</span>
                <select className={local.input} onChange={(event) => setField("category", event.target.value)} value={form.category}>
                  {(data?.options?.categories ?? ["General"]).map((option) => <option key={option}>{option}</option>)}
                </select>
              </label>
              <label className={local.field}>
                <span>Priority</span>
                <select className={local.input} onChange={(event) => setField("priority", event.target.value)} value={form.priority}>
                  {(data?.options?.priorities ?? ["Normal"]).map((option) => <option key={option}>{option}</option>)}
                </select>
              </label>
            </div>

            <div className={local.grid2}>
              <label className={local.field}>
                <span>Campus</span>
                <select className={local.input} onChange={(event) => setField("campus", event.target.value)} value={form.campus}>
                  {(data?.campuses ?? [ALL_CAMPUSES]).map((option) => <option key={option}>{option}</option>)}
                </select>
              </label>
              <label className={local.field}>
                <span>Audience</span>
                <select className={local.input} onChange={(event) => setField("audience", event.target.value)} value={form.audience}>
                  {(data?.options?.audiences ?? ["Everyone"]).map((option) => <option key={option}>{option}</option>)}
                </select>
              </label>
            </div>

            {form.audience === "Parents" ? (
              <label className={local.field}>
                <span>Class (optional)</span>
                <select className={local.input} onChange={(event) => setField("className", event.target.value)} value={form.className}>
                  <option value="">All classes</option>
                  {(data?.classes ?? []).map((option) => <option key={option}>{option}</option>)}
                </select>
              </label>
            ) : null}

            <label className={local.field}>
              <span>Visible on the board</span>
              <select className={local.input} onChange={(event) => setField("visibility", event.target.value)} value={form.visibility}>
                {(data?.options?.visibilities ?? ["Restricted"]).map((option) => <option key={option}>{option}</option>)}
              </select>
            </label>

            {form.visibility === "Public" ? (
              <label className={local.check}>
                <input
                  checked={form.privacyAck}
                  onChange={(event) => setField("privacyAck", event.target.checked)}
                  type="checkbox"
                />
                <div>
                  <b>This notice has no student-private data.</b>
                  <small>Public notices are shown to every signed-in user on the board.</small>
                </div>
              </label>
            ) : null}

            <div className={local.grid2}>
              <label className={local.field}>
                <span>Publish on *</span>
                <input
                  className={local.input}
                  onChange={(event) => setField("publishOn", event.target.value)}
                  type="date"
                  value={form.publishOn}
                />
              </label>
              <label className={local.field}>
                <span>Expires on *</span>
                <input
                  className={local.input}
                  onChange={(event) => setField("expiresOn", event.target.value)}
                  type="date"
                  value={form.expiresOn}
                />
              </label>
            </div>

            <label className={local.field}>
              <span>Attachment link (optional)</span>
              <input
                className={local.input}
                onChange={(event) => setField("attachmentLink", event.target.value)}
                placeholder="https://"
                value={form.attachmentLink}
              />
            </label>

            <label className={local.check}>
              <input
                checked={form.notifyInbox}
                onChange={(event) => setField("notifyInbox", event.target.checked)}
                type="checkbox"
              />
              <div>
                <b>Place an inbox entry for each recipient</b>
                <small>Push messages are not sent: the school has no device registry.</small>
              </div>
            </label>

            <div className={local.footRow}>
              <span className={styles.counter}>{form.body.length}/2000</span>
              <button className={styles.btnPrimary} disabled={busy !== null} onClick={() => void save()} type="button">
                <Save size={15} /> {form.id ? "Save changes" : "Save draft"}
              </button>
            </div>
          </aside>
        </div>
      ) : (
        <section className={styles.panel} id="nb-board">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>01</span>
              <div>
                <h2>Notices published for you</h2>
                <p>{campus || "All campuses"} · {notices.length} shown</p>
              </div>
            </div>
          </div>
          {!notices.length ? (
            <p className={styles.empty}>{busy === "load" ? "Loading notices…" : "No notices have been published for you yet."}</p>
          ) : (
            <div className={local.list}>
              {notices.map((notice) => (
                <article className={local.item} key={notice.id}>
                  <div className={local.itemTop}>
                    <div>
                      <h3>{notice.title}</h3>
                      <small>{notice.noticeNo} · published {notice.publishedAt}</small>
                    </div>
                    <div className={local.tags}>
                      <span className={`${styles.tag} ${notice.priority === "Urgent" || notice.priority === "High" ? styles.tagRed : styles.tagSlate}`}>
                        {notice.priority}
                      </span>
                      <span className={styles.tag}>{notice.category}</span>
                      {notice.visibility === "Public" ? (
                        <span className={`${styles.tag} ${styles.tagGreen}`}><Globe2 size={12} /> Public</span>
                      ) : null}
                    </div>
                  </div>
                  <p className={local.snippet}>{notice.body}</p>
                  <div className={local.meta}>
                    <span><Users size={13} /> {audienceLine(notice)}</span>
                    <span><Clock3 size={13} /> until {notice.expiresOn}</span>
                    {notice.attachmentLink ? (
                      <span>
                        <BellRing size={13} />{" "}
                        <a href={notice.attachmentLink} rel="noreferrer" target="_blank">Attachment</a>
                      </span>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </section>
  );
}
