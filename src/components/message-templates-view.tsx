"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, FileText, Plus, RefreshCw, Save, Sparkles, ToggleLeft, ToggleRight } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./message-templates-view.module.css";

type Scope = string;
type Template = { id: number; code: string; name: string; body: string; scope: Scope; active: boolean; segments: number; waTemplateName: string; waLanguage: string };
type Overview = {
  canEdit: boolean;
  templates: Template[];
  scopes: { key: Scope; label: string; tokens: string[] }[];
  stats: { total: number; active: number; inactive: number };
};
type Notice = { tone: "ok" | "error"; text: string };
type Draft = { id: number; name: string; scope: Scope; body: string; waTemplateName: string; waLanguage: string };

const SAMPLE: Record<string, string> = {
  contact_name: "Ayesha Khan", student_name: "Ali Raza", guardian_name: "Mr. Raza", class: "Class 5",
  campus: "Main Campus", school: "EduFusion School", inquiry_no: "INQ-1042", officer: "Front Desk",
  age: "10", date: "12 Dec", students: "2", amount: "Rs 4,500", invoices: "2", due: "5 Dec", aging: "30 days",
  link: "https://edufusion.example/pay",
};

const EMPTY: Draft = { id: 0, name: "", scope: "Inquiry", body: "", waTemplateName: "", waLanguage: "en" };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

const placeholders = (body: string) => [...new Set([...body.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];

export default function SmsWhatsAppTemplatesView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [filter, setFilter] = useState<Scope | "All">("All");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    try {
      setData(await call<Overview>("/api/sms-whatsapp-templates"));
      setFailed(null);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Templates could not be loaded.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const scopeTokens = useMemo(() => data?.scopes.find((s) => s.key === draft.scope)?.tokens ?? [], [data, draft.scope]);
  const unsupported = placeholders(draft.body).filter((t) => !scopeTokens.includes(t));
  const preview = draft.body.replace(/\{(\w+)\}/g, (match, key: string) => SAMPLE[key] ?? match);
  const segments = draft.body ? Math.max(1, Math.ceil(draft.body.length / 160)) : 0;
  const canEdit = Boolean(data?.canEdit);
  const list = (data?.templates ?? []).filter((t) => filter === "All" || t.scope === filter);

  function insertToken(token: string) {
    const el = bodyRef.current;
    const tag = `{${token}}`;
    const start = el?.selectionStart ?? draft.body.length;
    const end = el?.selectionEnd ?? start;
    setDraft((d) => ({ ...d, body: d.body.slice(0, start) + tag + d.body.slice(end) }));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + tag.length, start + tag.length); });
  }

  function edit(t: Template) {
    setDraft({ id: t.id, name: t.name, scope: t.scope, body: t.body, waTemplateName: t.waTemplateName ?? "", waLanguage: t.waLanguage ?? "en" });
    setNotice(null);
  }

  async function save() {
    if (!draft.name.trim() || !draft.body.trim()) return setNotice({ tone: "error", text: "Give the template a name and a message." });
    setBusy("save");
    try {
      const out = await call<Overview>("/api/sms-whatsapp-templates", { method: "POST", body: JSON.stringify({ action: "save", ...draft }) });
      setData(out);
      const saved = out.templates.find((t) => (draft.id ? t.id === draft.id : t.name === draft.name.trim() && t.scope === draft.scope));
      if (saved) setDraft({ id: saved.id, name: saved.name, scope: saved.scope, body: saved.body, waTemplateName: saved.waTemplateName ?? "", waLanguage: saved.waLanguage ?? "en" });
      setNotice({ tone: "ok", text: draft.id ? "Template saved." : "Template created and active." });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The template could not be saved." });
    } finally {
      setBusy(null);
    }
  }

  async function toggle(t: Template) {
    const question = t.active
      ? `Deactivate "${t.name}"? It will be marked inactive until you activate it again.`
      : `Activate "${t.name}"?`;
    if (!window.confirm(question)) return;
    setBusy(`toggle-${t.id}`);
    try {
      setData(await call<Overview>("/api/sms-whatsapp-templates", { method: "POST", body: JSON.stringify({ action: "toggle", id: t.id, active: !t.active }) }));
      setNotice({ tone: "ok", text: `"${t.name}" ${t.active ? "deactivated" : "activated"}.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The template could not be updated." });
    } finally {
      setBusy(null);
    }
  }

  const metrics = [
    { label: "Templates", value: data?.stats.total },
    { label: "Active", value: data?.stats.active },
    { label: "Inactive", value: data?.stats.inactive },
    { label: "Senders covered", value: data ? data.scopes.filter((s) => s.key !== "General" && data.templates.some((t) => t.scope === s.key && t.active)).length : undefined },
  ];
  const scopeLabel = (key: Scope) => data?.scopes.find((s) => s.key === key)?.label ?? key;

  return (
    <section className={`${styles.page} ${styles.finalWorkspace} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><FileText size={17} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>Write the messages that go to parents, staff and applicants. Each template only accepts the placeholders its sender fills in, and the preview uses sample values.</p>
        </div>
        <div className={local.heroActions}>
          <button className={base.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
          {canEdit && <button className={base.primary} onClick={() => { setDraft(EMPTY); setNotice(null); }} type="button"><Plus size={15} /> New template</button>}
        </div>
      </header>

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}
      {failed && <div className={styles.notice}>{failed}</div>}
      {data && !canEdit && <div className={styles.notice}>You can read templates. Only admins can create or change them.</div>}

      <div className={styles.metrics}>
        {metrics.map((m) => <article className={styles.metric} key={m.label}><span>{m.label}</span><strong>{m.value ?? "—"}</strong></article>)}
      </div>

      <div className={local.split}>
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div><h2 className={styles.panelTitle}>Template library</h2><p className={local.hint}>Templates are looked up by code, so they are deactivated rather than deleted.</p></div>
          </div>
          <div className={styles.segmented} role="radiogroup" aria-label="Filter templates by scope">
            {["All", ...(data?.scopes.map((s) => s.key) ?? [])].map((key) => (
              <button key={key} aria-checked={filter === key} onClick={() => setFilter(key)} role="radio" type="button">
                {key === "All" ? "All" : scopeLabel(key)}
              </button>
            ))}
          </div>

          {!list.length && <p className={styles.empty}><Sparkles size={16} /> {data ? "No templates in this scope yet." : "Loading templates…"}</p>}

          <div className={local.list}>
            {list.map((t) => <article className={`${local.item} ${draft.id === t.id ? local.itemOn : ""}`} key={t.id}>
              <div className={local.itemTop}>
                <div>
                  <b>{t.name}</b>
                  <small> {t.code}</small>
                </div>
                <div className={local.tags}>
                  <span className={`${styles.tag} ${styles.tagSlate}`}>{scopeLabel(t.scope)}</span>
                  <span className={`${styles.tag} ${t.active ? styles.tagGreen : styles.tagAmber}`}>{t.active ? "Active" : "Inactive"}</span>
                  <span className={styles.tag}>{t.segments} SMS</span>
                </div>
              </div>
              <p className={local.snippet}>{t.body}</p>
              {canEdit && <div className={local.itemActions}>
                <button className={styles.btn} onClick={() => edit(t)} type="button"><Eye size={14} /> Edit</button>
                <button className={styles.btn} disabled={busy === `toggle-${t.id}`} onClick={() => void toggle(t)} type="button">
                  {t.active ? <ToggleRight size={14} /> : <ToggleLeft size={14} />} {t.active ? "Deactivate" : "Activate"}
                </button>
              </div>}
            </article>)}
          </div>
        </section>

        <aside className={styles.panel}>
          <div className={styles.panelHead}>
            <div><h2 className={styles.panelTitle}>{draft.id ? "Edit template" : "New template"}</h2></div>
          </div>

          <label className={local.field}><span>Name</span>
            <input className={local.input} disabled={!canEdit} maxLength={120} placeholder="e.g. Fee reminder – polite" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>

          <label className={local.field}><span>Used by</span>
            <select className={local.input} disabled={!canEdit || Boolean(draft.id)} value={draft.scope} onChange={(e) => setDraft({ ...draft, scope: e.target.value })}>
              {data?.scopes.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
            {draft.id ? <small className={local.hint}>The scope is fixed after creation.</small> : null}
          </label>

          <label className={local.field}><span>Meta template name (WhatsApp Cloud API)</span>
            <input className={local.input} disabled={!canEdit} maxLength={120} placeholder="fee_reminder" value={draft.waTemplateName} onChange={(e) => setDraft({ ...draft, waTemplateName: e.target.value })} />
            <small className={local.hint}>The approved template name from Meta. Outside the 24-hour customer service window the Cloud API sends this template instead of free text.</small>
          </label>

          <label className={local.field}><span>Template language</span>
            <input className={local.input} disabled={!canEdit} maxLength={12} placeholder="en" value={draft.waLanguage} onChange={(e) => setDraft({ ...draft, waLanguage: e.target.value })} />
          </label>

          <div className={local.field}><span>Placeholders for this scope</span>
            <div className={local.chips}>
              {scopeTokens.map((token) => <button key={token} className={styles.miniBtn} disabled={!canEdit} onClick={() => insertToken(token)} type="button">{`{${token}}`}</button>)}
            </div>
          </div>

          <label className={local.field}><span>Message</span>
            <textarea ref={bodyRef} className={`${styles.textarea} ${local.body}`} disabled={!canEdit} maxLength={1000} placeholder="Dear {guardian_name}, …" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          </label>
          <div className={local.footRow}>
            <span className={styles.counter}>{draft.body.length}/1000 · {segments} SMS</span>
            {unsupported.length > 0 && <span className={`${styles.tag} ${styles.tagRed}`}>Not available here: {unsupported.map((t) => `{${t}}`).join(", ")}</span>}
          </div>

          <div className={local.preview}>
            <span className={local.previewLabel}>Preview with sample values</span>
            <p className={local.bubble}>{preview || "Your message appears here."}</p>
          </div>

          <div className={local.footRow}>
            {draft.id ? <button className={styles.btn} onClick={() => setDraft(EMPTY)} type="button">Start new</button> : <span />}
            <button className={styles.btnPrimary} disabled={!canEdit || busy === "save"} onClick={() => void save()} type="button"><Save size={15} /> {draft.id ? "Save changes" : "Create template"}</button>
          </div>
        </aside>
      </div>
    </section>
  );
}
