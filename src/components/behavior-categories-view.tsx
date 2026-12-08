"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Archive, ArchiveRestore, BookOpen, ClipboardList, Flag, Layers3, Pencil, Plus, RefreshCw, Save, Search, Sparkles } from "lucide-react";
import Link from "next/link";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./behavior-categories-view.module.css";

const severities = ["Low", "Medium", "High", "Critical"];
const roles = [{ id: "admin", label: "Administrators" }, { id: "staff", label: "Staff and teachers" }, { id: "teacher", label: "Legacy teacher role" }];
const empty = { name: "", code: "", tone: "Concern", defaultSeverity: "Low", defaultPoints: "0", allowedRoles: ["admin", "staff"], followupRequired: false, description: "" };

type Category = Omit<typeof empty, "defaultPoints"> & { id: number; defaultPoints: number; isActive: boolean; usageCount: number };
type Data = { categories: Category[]; totals: { count: number; active: number; archived: number; positive: number; concern: number; used: number }; userRole: string };

const endpoint = "/api/behavior/behavior-categories";

export default function BehaviorCategoriesView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const [directoryNotice, setDirectoryNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(empty);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [tone, setTone] = useState("");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<Category | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const writing = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch(endpoint + "?archived=1", { cache: "no-store", signal });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Categories could not be loaded.");
      if (!signal?.aborted) setData(payload);
    } catch (error) {
      if (!signal?.aborted) setLoadError(error instanceof Error ? error.message : "Categories could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the category directory on mount.
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const admin = data?.userRole === "admin";
  const editing = data?.categories.find((category) => category.id === editingId);
  const query = search.trim().toLowerCase();
  const rows = data?.categories.filter((category) => (showArchived || category.isActive) &&
    (!tone || category.tone === tone) && [category.name, category.code, category.description].some((value) => value.toLowerCase().includes(query))) ?? [];
  const totals = data?.totals;
  const change = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  function clear(focus = false) {
    setEditingId(null);
    setForm(empty);
    if (focus) nameField.current?.focus();
  }

  function edit(category: Category) {
    const { name, code, tone, defaultSeverity, defaultPoints, allowedRoles, followupRequired, description } = category;
    setEditingId(category.id);
    setForm({ name, code, tone, defaultSeverity, defaultPoints: String(defaultPoints), allowedRoles, followupRequired, description });
    setFeedback(null);
    nameField.current?.focus();
  }

  async function mutate(body: object) {
    if (writing.current) return false;
    writing.current = true;
    setSaving(true);
    setFeedback(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "The category could not be saved.");
      setFeedback({ text: payload.message, error: false });
      await load();
      return true;
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "The category could not be saved.", error: true });
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim() || !form.allowedRoles.length) {
      setFeedback({ text: "Enter a category name and select at least one recording role.", error: true });
      return;
    }
    if (await mutate({ ...form, kind: "save-category", categoryId: editingId ?? undefined }) && !editingId) clear();
  }

  async function changeStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending) return;
    const category = pending;
    if (await mutate({ kind: category.isActive ? "archive" : "restore", categoryId: category.id })) {
      if (category.id === editingId) clear();
      setFeedback(null);
      setDirectoryNotice(`${category.name} ${category.isActive ? "archived" : "restored"}.`);
      dialog.current?.close();
    }
  }

  const message = feedback && <p className={styles.message} data-error={feedback.error} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>;

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><Layers3 size={16} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Set consistent guidelines for recognizing positive behavior and recording concerns.</p>
          <div className={shared.actions}>
            {admin && <a className={shared.jump} href="#category-editor" onClick={() => { clear(true); setFeedback(null); }}><Plus size={16} />New category</a>}
            <Link className={shared.export} href="/manage-student-behavior/behavior-recording"><ClipboardList size={15} />Behavior Recording</Link>
            <button className={shared.export} disabled={loading || saving} onClick={() => void load()} type="button"><RefreshCw size={15} />Refresh</button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}>
          <span className={shared.heroIcon}><BookOpen size={19} /></span>
          <div><p>Category usage</p><strong>{totals ? totals.used + " used" : "—"}</strong><small>Categories linked to recorded incidents</small></div>
        </div>
      </header>

      <section className={shared.metrics} aria-label="Category summary" aria-busy={loading}>
        {[
          { label: "Active categories", value: totals?.active, color: shared.blue, icon: Layers3 },
          { label: "Active positive", value: totals?.positive, color: shared.teal, icon: Sparkles },
          { label: "Active concerns", value: totals?.concern, color: shared.amber, icon: Flag },
          { label: "Archived categories", value: totals?.archived, color: shared.violet, icon: Archive },
        ].map(({ label, value, color, icon: Icon }) => <article className={shared.metric + " " + color} key={label}>
          <div><span><Icon size={16} /></span><h2>{label}</h2></div><p><strong>{value ?? "—"}</strong></p>
        </article>)}
      </section>

      {loadError && <p className={styles.message} data-error="true" role="alert">{loadError}</p>}

      {admin && <section className={shared.transactions} id="category-editor" aria-labelledby="category-editor-title">
        <div className={shared.tableHeading}>
          <div><h2 id="category-editor-title">{editingId ? "Edit category" : "Add category"}</h2><p>Defaults prefill new incidents. Saved incidents keep their original values.</p></div>
          <span className={styles.badge} data-tone={form.tone}>{form.tone}</span>
        </div>
        <form onSubmit={save}>
          <fieldset className={styles.editor} disabled={saving}>
            <div className={styles.fields}>
              <label>Name<input ref={nameField} required maxLength={120} value={form.name} onChange={(e) => change("name", e.target.value)} placeholder="e.g. Helping a classmate" /></label>
              <label>Code <small>(optional)</small><input maxLength={24} value={form.code} onChange={(e) => change("code", e.target.value)} placeholder="Generated if blank" /></label>
              <label>Type<select value={form.tone} disabled={Boolean(editing?.usageCount)} onChange={(e) => change("tone", e.target.value)}><option>Concern</option><option>Positive</option></select>
                {Boolean(editing?.usageCount) && <small>Type is locked after the first recording.</small>}</label>
              <label>Default severity<select value={form.defaultSeverity} onChange={(e) => change("defaultSeverity", e.target.value)}>{severities.map((severity) => <option key={severity}>{severity}</option>)}</select></label>
              <label>Default points<input type="number" min={-100} max={100} step={1} value={form.defaultPoints} onChange={(e) => change("defaultPoints", e.target.value)} /></label>
              <label className={styles.full}>Description <small>(optional)</small><textarea rows={2} maxLength={255} value={form.description} placeholder="Describe when staff should use this category" onChange={(e) => change("description", e.target.value)} /></label>
            </div>
            <div className={styles.settings}>
              <fieldset><legend>Who can record this category?</legend>
                {roles.filter((role) => role.id !== "teacher" || editing?.allowedRoles.includes(role.id)).map((role) => <label className={styles.check} key={role.id}>
                  <input type="checkbox" checked={form.allowedRoles.includes(role.id)} onChange={(e) => change("allowedRoles", e.target.checked ? [...form.allowedRoles, role.id] : form.allowedRoles.filter((id) => id !== role.id))} />{role.label}
                </label>)}
              </fieldset>
              <label className={styles.check}><input type="checkbox" checked={form.followupRequired} onChange={(e) => change("followupRequired", e.target.checked)} /><span>Require follow-up<small>Staff must enter the action taken when recording.</small></span></label>
            </div>
          </fieldset>
          <div className={styles.footer}>
            {!pending && message}
            {editingId && <button className={shared.receiptButton} type="button" disabled={saving} onClick={() => { clear(true); setFeedback(null); }}>Cancel edit</button>}
            <button className={shared.generate} type="submit" disabled={saving}><Save size={15} />{editingId ? "Update category" : "Save category"}</button>
          </div>
        </form>
      </section>}

      <section className={shared.transactions} aria-labelledby="category-directory-title">
        <div className={shared.tableHeading}>
          <div><h2 id="category-directory-title">Category directory</h2><p>{rows.length} {rows.length === 1 ? "category" : "categories"} shown</p></div>
          {directoryNotice && <p className={styles.message} role="status">{directoryNotice}</p>}
        </div>
        <div className={styles.filters}>
          <label><Search size={14} />Search categories<input type="search" placeholder="Name, code or description" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
          <label>Filter by type<select value={tone} onChange={(e) => setTone(e.target.value)}><option value="">All types</option><option>Positive</option><option>Concern</option></select></label>
          <label className={styles.check}><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>
          {(search || tone || showArchived) && <button type="button" className={shared.receiptButton} onClick={() => { setSearch(""); setTone(""); setShowArchived(false); }}>Clear filters</button>}
        </div>
        <div className={shared.tableWrap} role="region" aria-label="Behavior category results" tabIndex={0} aria-busy={loading}>
          <table className={shared.table + " " + styles.table}>
            <thead><tr><th>Category</th><th>Type</th><th>Defaults</th><th>Recording roles</th><th>Follow-up</th><th>Records</th><th>Status</th>{admin && <th>Actions</th>}</tr></thead>
            <tbody>{rows.length ? rows.map((category) => <tr key={category.id} data-editing={editingId === category.id}>
              <td><strong>{category.name}</strong><small>{[category.code, category.description].filter(Boolean).join(" · ")}</small></td>
              <td><span className={styles.badge} data-tone={category.tone}>{category.tone}</span></td>
              <td>{category.defaultSeverity}<small>{category.defaultPoints} pts</small></td>
              <td>{category.allowedRoles.map((id) => roles.find((role) => role.id === id)?.label || id).join(", ")}</td>
              <td>{category.followupRequired ? "Required" : "Optional"}</td><td>{category.usageCount}</td>
              <td><span className={styles.badge} data-tone={category.isActive ? "Active" : "Archived"}>{category.isActive ? "Active" : "Archived"}</span></td>
              {admin && <td><div className={styles.rowActions}><button className={shared.receiptButton} type="button" disabled={saving || loading} onClick={() => edit(category)}><Pencil size={13} />Edit</button>
                <button className={shared.receiptButton} type="button" disabled={saving || loading} onClick={() => { setFeedback(null); setDirectoryNotice(""); setPending(category); dialog.current?.showModal(); }}>
                  {category.isActive ? <Archive size={13} /> : <ArchiveRestore size={13} />}{category.isActive ? "Archive" : "Restore"}
                </button></div></td>}
            </tr>) : <tr><td colSpan={admin ? 8 : 7}>{loading ? "Loading categories…" : loadError ? "Refresh to try again." : "No categories match these filters."}</td></tr>}</tbody>
          </table>
        </div>
      </section>

      <dialog ref={dialog} className={shared.dialog} aria-labelledby="category-dialog-title" onClose={() => { setPending(null); }} onCancel={(event) => { if (saving) event.preventDefault(); }}>
        {pending && <form onSubmit={changeStatus}>
          <div className={shared.dialogHead}><div><h2 id="category-dialog-title">{pending.isActive ? "Archive" : "Restore"} {pending.name}?</h2>
            <p>{pending.isActive ? "This category will be hidden from new recordings. Its existing records stay available." : "This category will appear in the recording form for its allowed roles."}</p></div></div>
          <div className={styles.footer}>{message}<button className={shared.receiptButton} type="button" disabled={saving} onClick={() => { setFeedback(null); dialog.current?.close(); }}>Cancel</button>
            <button className={shared.generate} type="submit" disabled={saving}>{pending.isActive ? "Archive category" : "Restore category"}</button></div>
        </form>}
      </dialog>
    </section>
  );
}
