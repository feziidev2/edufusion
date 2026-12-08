"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2, Cog, History, Inbox, ListChecks, PauseCircle, PlayCircle, Plus,
  RefreshCw, Save, ShieldCheck, Trash2,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./automation-settings-view.module.css";

type Rule = { trigger: string; conditions: string; audience: string; delayMinutes: number; schedule: string; template: string; channel: string; mode: string };
type Version = { id: number; versionNo: string; rules: Rule[]; quietHoursStart: string; quietHoursEnd: string; retryCap: number; dedupWindowHours: number; optOutRespected: boolean; isActive: boolean; createdBy: string; createdAt: string };
type Job = { id: number; trigger: string; dedupKey: string; audience: string; channel: string; status: string; attempts: number; lastError: string; createdAt: string };
type Audit = { id: number; actor: string; action: string; detail: string; createdAt: string };
type Options = { triggers: string[]; channels: string[]; modes: string[]; audiences: string[] };
type Preview = { trigger: string; channel: string; audience: string; audienceCount: number; rendered: string; dedupKey: string };

const TRIGGERS = ["Fee Issue", "Overdue Fee", "Student Absent", "Birthday", "Admission Approved", "Leave Decision", "Task Assigned"];
const CHANNELS = ["InApp", "SMS", "WhatsApp", "Email", "Push"];
const MODES = ["Auto-send", "Approval required"];
const AUDIENCES = ["All parents", "All staff", "Class/section", "Specific student", "Guardians of absentees", "Birthday student & family"];

const TOKENS = ["{guardian_name}", "{student_name}", "{amount}", "{due_date}", "{school}", "{message}"];

const emptyRule: Rule = {
  trigger: TRIGGERS[0], conditions: "", audience: AUDIENCES[0], delayMinutes: 0, schedule: "",
  template: "Dear {guardian_name}, {message} - {school}", channel: "InApp", mode: MODES[0],
};

export default function AutomationSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [options, setOptions] = useState<Options | null>(null);
  const [rules, setRules] = useState<Rule[]>([{ ...emptyRule }]);
  const [quietStart, setQuietStart] = useState("");
  const [quietEnd, setQuietEnd] = useState("");
  const [retryCap, setRetryCap] = useState(3);
  const [dedupWindow, setDedupWindow] = useState(24);
  const [optOut, setOptOut] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = (text: string, bad = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, bad });
    timer.current = setTimeout(() => setToast(null), 9000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/automation-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Settings could not be loaded.");
      const d = payload as { versions: Version[]; jobs: Job[]; audit: Audit[]; options: Options; userRole: string };
      setVersions(d.versions);
      setJobs(d.jobs);
      setAudit(d.audit);
      setOptions(d.options);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) {
        setRules(active.rules.length ? active.rules.map((r) => ({ ...emptyRule, ...r })) : [{ ...emptyRule }]);
        setQuietStart(active.quietHoursStart);
        setQuietEnd(active.quietHoursEnd);
        setRetryCap(active.retryCap);
        setDedupWindow(active.dedupWindowHours);
        setOptOut(active.optOutRespected);
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/automation-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify((payload as { message?: string }).message || "Done.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", true);
    }
  };

  const save = async () => {
    if (!rules.length) return notify("Add at least one rule before saving.", true);
    await act({ kind: "save", rules, quietHoursStart: quietStart, quietHoursEnd: quietEnd, retryCap, dedupWindowHours: dedupWindow, optOutRespected: optOut });
  };

  const runPreview = async (rule: Rule) => {
    try {
      const res = await fetch("/api/automation-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "preview", trigger: rule.trigger, template: rule.template, audience: rule.audience, channel: rule.channel }) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Preview failed.");
      setPreview((payload as { preview: Preview }).preview);
      notify(`Preview rendered for ${rule.trigger}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Preview failed.", true);
    }
  };

  const enqueueDemo = async () => {
    const rule = rules[0];
    if (!rule) return;
    await act({
      kind: "enqueue", trigger: rule.trigger, audience: rule.audience, channel: rule.channel,
      versionId: activeVersion?.id,
      dedupKey: `${rule.trigger}:${rule.audience}:${new Date().toISOString().slice(0, 10)}`,
    });
  };

  const updateRule = (i: number, patch: Partial<Rule>) => setRules((prev) => prev.map((r, idx) => idx === i ? { ...r, ...patch } : r));

  const activeVersion = versions.find((v) => v.isActive);
  const drafts = versions.filter((v) => !v.isActive).length;
  const queued = jobs.filter((j) => j.status === "Queued").length;
  const failed = jobs.filter((j) => j.status === "Failed" || j.status === "Skipped").length;

  const statusTag = (status: string) =>
    status === "Sent" ? styles.tagGreen : status === "Failed" ? styles.tagRed : status === "Skipped" ? styles.tagAmber : styles.tagSlate;

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Automation Settings</h1>
          <p className={styles.lead}>
            Trigger-based automation for fee issues, overdue fees, absences, birthdays and admission
            approvals — with per-event dedup so a repeated trigger never creates a second invoice or
            message, a retry cap, quiet hours, opt-out respect and a full audit trail.
          </p>
          <div className={styles.heroActions}>
            <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} className={loading ? styles.spin : undefined} />
              Refresh
            </button>
            <a className={styles.btn} href="#as-save">
              <Save size={15} />
              Save version
            </a>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artCard}><span /><span /><span /></div>
          <div className={styles.artBolt}><Cog size={22} /></div>
          <div className={styles.artDot} />
        </div>
      </section>

      {/* ---------------------------------------------------------- metrics */}
      <div className={styles.metrics}>
        <div className={styles.metric}>
          <ListChecks size={17} />
          <div>
            <span>Active version</span>
            <strong style={{ fontSize: 15 }}>{activeVersion ? activeVersion.versionNo : "None yet"}</strong>
            <small>{activeVersion ? `${activeVersion.rules.length} rule(s) live` : "Save and activate a draft"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <History size={17} />
          <div>
            <span>Draft versions</span>
            <strong>{drafts}</strong>
            <small>{versions.length} total saved</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Inbox size={17} />
          <div>
            <span>Queued jobs</span>
            <strong>{queued}</strong>
            <small>{jobs.length} total job(s)</small>
          </div>
        </div>
        <div className={styles.metric}>
          <PauseCircle size={17} />
          <div>
            <span>Failed / skipped</span>
            <strong>{failed}</strong>
            <small>Retry failed jobs manually</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <ShieldCheck size={16} />
        <div>
          <b>Dedup + retry cap + audit.</b> Each job carries a dedup key (UNIQUE) so a repeated trigger
          never creates a second invoice/message. Processing is honest: InApp jobs to All parents/All
          staff write real inbox rows; other channels fail with the true reason (no provider configured)
          until one is set up in Settings.
        </div>
      </div>

      {/* ------------------------------------------------- 01 automation rules */}
      <section className={styles.panel} id="as-rules">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Automation rules</h2>
              <p>Trigger → conditions/audience → delay/schedule → template → channel and mode. Test each rule before saving.</p>
            </div>
          </div>
          <button className={styles.addBtn} onClick={() => setRules((r) => [...r, { ...emptyRule }])} type="button">
            <Plus size={14} />
            Add rule
          </button>
        </div>
        {rules.map((rule, i) => (
          <div className={styles.ruleCard} key={i}>
            <div className={styles.ruleTop}>
              <span className={styles.ruleNo}>Rule {i + 1}</span>
              <div style={{ display: "flex", gap: 7 }}>
                <button className={styles.miniBtn} disabled={loading} onClick={() => void runPreview(rule)} type="button">
                  <PlayCircle size={13} />
                  Test preview
                </button>
                <button
                  className={`${styles.miniBtn} ${styles.miniDanger}`}
                  disabled={rules.length <= 1}
                  onClick={() => setRules((r) => r.filter((_, idx) => idx !== i))}
                  type="button"
                >
                  <Trash2 size={13} />
                  Remove
                </button>
              </div>
            </div>
            <div className={styles.formGrid}>
              <label className={styles.field}>
                <span className={styles.label}>Trigger</span>
                <select className={styles.select} onChange={(e) => updateRule(i, { trigger: e.target.value })} value={rule.trigger}>
                  {(options?.triggers ?? TRIGGERS).map((t) => <option key={t}>{t}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Audience</span>
                <select className={styles.select} onChange={(e) => updateRule(i, { audience: e.target.value })} value={rule.audience}>
                  {(options?.audiences ?? AUDIENCES).map((a) => <option key={a}>{a}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Channel</span>
                <select className={styles.select} onChange={(e) => updateRule(i, { channel: e.target.value })} value={rule.channel}>
                  {(options?.channels ?? CHANNELS).map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Mode</span>
                <select className={styles.select} onChange={(e) => updateRule(i, { mode: e.target.value })} value={rule.mode}>
                  {(options?.modes ?? MODES).map((m) => <option key={m}>{m}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Delay (minutes)</span>
                <input className={styles.input} min={0} onChange={(e) => updateRule(i, { delayMinutes: Number(e.target.value) || 0 })} type="number" value={rule.delayMinutes} />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Schedule (optional)</span>
                <input className={styles.input} onChange={(e) => updateRule(i, { schedule: e.target.value })} placeholder="0 9 * * *" value={rule.schedule} />
              </label>
              <label className={styles.field} style={{ gridColumn: "1 / -1" }}>
                <span className={styles.label}>Conditions (optional)</span>
                <input className={styles.input} onChange={(e) => updateRule(i, { conditions: e.target.value })} placeholder="e.g. daysOverdue >= 3" value={rule.conditions} />
              </label>
              <label className={styles.field} style={{ gridColumn: "1 / -1" }}>
                <span className={styles.label}>Template</span>
                <textarea className={styles.textarea} onChange={(e) => updateRule(i, { template: e.target.value })} rows={2} value={rule.template} />
                <div className={styles.tokens}>
                  {TOKENS.map((t) => <code key={t}>{t}</code>)}
                </div>
              </label>
            </div>
          </div>
        ))}
      </section>

      {/* ------------------------------------------------- preview card */}
      {preview ? (
        <section className={styles.panel} id="as-preview">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>▶</span>
              <div>
                <h2>Test preview</h2>
                <p>Live recipient count for the audience; the dedup key shows how repetition is prevented.</p>
              </div>
            </div>
          </div>
          <div className={styles.previewCard}>
            <div className={styles.previewTile}><span>Trigger</span><b>{preview.trigger}</b></div>
            <div className={styles.previewTile}><span>Channel</span><b>{preview.channel}</b></div>
            <div className={styles.previewTile}><span>Audience</span><b>{preview.audience}</b></div>
            <div className={styles.previewTile}><span>Recipients</span><b>{preview.audienceCount}</b></div>
            <div className={styles.previewTile}><span>Dedup key</span><b style={{ fontSize: 11.5 }}>{preview.dedupKey}</b></div>
          </div>
          <div className={styles.rendered}>{preview.rendered}</div>
        </section>
      ) : null}

      {/* ------------------------------------------ 02 delivery guardrails */}
      <section className={styles.panel} id="as-save">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Delivery guardrails</h2>
              <p>Quiet hours hold messages until morning; the retry cap turns unreachable jobs into Skipped instead of endless retries.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Quiet hours start</span>
            <input className={styles.input} onChange={(e) => setQuietStart(e.target.value)} type="time" value={quietStart} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Quiet hours end</span>
            <input className={styles.input} onChange={(e) => setQuietEnd(e.target.value)} type="time" value={quietEnd} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Retry cap</span>
            <input className={styles.input} min={1} onChange={(e) => setRetryCap(Number(e.target.value) || 3)} type="number" value={retryCap} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Dedup window (hours)</span>
            <input className={styles.input} min={1} onChange={(e) => setDedupWindow(Number(e.target.value) || 24)} type="number" value={dedupWindow} />
          </label>
          <div className={styles.field}>
            <span className={styles.label}>Respect opt-out</span>
            <div className={styles.optRow}>
              <button
                aria-pressed={optOut}
                className={`${styles.optToggle} ${optOut ? styles.optToggleOn : ""}`}
                onClick={() => setOptOut((v) => !v)}
                type="button"
              >
                {optOut ? "On — never message opted-out contacts" : "Off"}
              </button>
            </div>
          </div>
        </div>
        <div className={styles.foot}>
          <span className={styles.counter}>
            {rules.length} rule(s) in this draft · quiet hours {quietStart || "—"}–{quietEnd || "—"} · retry cap {retryCap}
          </span>
          <div className={styles.btnRow}>
            <button className={styles.miniBtn} disabled={loading} onClick={() => void enqueueDemo()} type="button">
              <PlayCircle size={13} />
              Enqueue demo job
            </button>
            <button className={styles.miniBtn} disabled={loading} onClick={() => void act({ kind: "run" })} type="button">
              <Cog size={13} />
              Process queued jobs
            </button>
            <button className={styles.saveBtn} disabled={loading || !rules.length} onClick={() => void save()} type="button">
              <span className={styles.sendIcon}><Save size={12} /></span>
              Save version (draft)
            </button>
          </div>
        </div>
      </section>

      {/* ----------------------------------------------------- 03 versions */}
      <section className={styles.panel} id="as-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Versions</h2>
              <p>{versions.length} version(s) — activating a draft makes its rules and guardrails live.</p>
            </div>
          </div>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Rules</th><th>Quiet hours</th><th>Retry cap</th><th>Status</th><th>By</th><th /></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.rules.length} rule(s)</td>
                    <td>{v.quietHoursStart || "—"} – {v.quietHoursEnd || "—"}</td>
                    <td>{v.retryCap} · dedup {v.dedupWindowHours}h</td>
                    <td><span className={`${styles.tag} ${v.isActive ? styles.tagGreen : styles.tagSlate}`}>{v.isActive ? "ACTIVE" : "Draft"}</span></td>
                    <td>{v.createdBy}</td>
                    <td>
                      {!v.isActive && isAdmin ? (
                        <button className={styles.activateBtn} disabled={loading} onClick={() => void act({ kind: "activate", versionId: v.id })} type="button">
                          <ShieldCheck size={13} />
                          Activate
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.previewNote}>{loading ? "Loading versions…" : "No versions yet — configure the rules and save the first draft."}</p>
        )}
      </section>

      {/* --------------------------------------------------------- 04 jobs */}
      <section className={styles.panel} id="as-jobs">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>04</span>
            <div>
              <h2>Jobs — dedup &amp; retry</h2>
              <p>Every job carries a unique dedup key; failed jobs can be retried up to the active version&apos;s retry cap.</p>
            </div>
          </div>
          <small>{jobs.length} job(s), most recent first</small>
        </div>
        {jobs.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Trigger</th><th>Dedup key</th><th>Channel</th><th>Status</th><th>Attempts</th><th>When</th><th /></tr></thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td><b>{j.trigger}</b><small>{j.audience}</small></td>
                    <td><small>{j.dedupKey}</small></td>
                    <td>{j.channel}</td>
                    <td>
                      <span className={`${styles.tag} ${statusTag(j.status)} ${styles.statusTag}`}>{j.status}</span>
                      {j.lastError ? <small>{j.lastError}</small> : null}
                    </td>
                    <td>{j.attempts}</td>
                    <td><small>{String(j.createdAt).slice(0, 19)}</small></td>
                    <td>
                      {j.status === "Failed" && isAdmin ? (
                        <button className={styles.miniBtn} disabled={loading} onClick={() => void act({ kind: "retry", jobId: j.id })} type="button">Retry</button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.previewNote}>
            {loading ? "Loading jobs…" : "No jobs yet — use “Enqueue demo job” to test dedup and delivery."}
          </p>
        )}
      </section>

      {/* -------------------------------------------------------- 05 audit */}
      <section className={styles.panel} id="as-audit">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>05</span>
            <div>
              <h2>Audit log</h2>
              <p>Every save, activation, enqueue, dedup, retry and result is audited — including entries written by other modules that share this log.</p>
            </div>
          </div>
        </div>
        {audit.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Detail</th></tr></thead>
              <tbody>
                {audit.map((a) => (
                  <tr key={a.id}>
                    <td><small>{a.createdAt}</small></td>
                    <td>{a.actor}</td>
                    <td><b>{a.action}</b></td>
                    <td><small>{a.detail || "—"}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.previewNote}>No audit entries yet.</p>
        )}
      </section>

      {error ? <div className={styles.notice}>{error}</div> : null}
      {toast ? (
        <div className={`${styles.toast} ${toast.bad ? styles.toastBad : ""}`} role="status">
          <span><CheckCircle2 size={14} /> {toast.text}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}
    </section>
  );
}
