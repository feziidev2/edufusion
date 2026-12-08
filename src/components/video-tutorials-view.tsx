"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  Clapperboard,
  Eye,
  Film,
  Layers,
  MonitorPlay,
  Pencil,
  Play,
  PlusCircle,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./video-tutorials-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type Tutorial = {
  id: number; title: string; module: string; language: string; durationSec: number; url: string; fileData: string; description: string; visibility: string; status: string; versionNo: string; createdBy: string; createdAt: string; updatedAt: string;
};

const LANG_LABEL: Record<string, string> = { en: "English", ur: "Urdu", ar: "Arabic" };

function formatDuration(sec: number) {
  if (!sec) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}

/** data: URL → object URL so file-based tutorials actually open in a player tab. */
function openVideoSource(t: Tutorial) {
  const source = t.url || t.fileData;
  if (!source) return;
  let target = source;
  if (!t.url && t.fileData.startsWith("data:")) {
    try {
      const [meta, base64] = t.fileData.split(",");
      const mime = meta.match(/data:(.*?);/)?.[1] || "video/mp4";
      const bytes = atob(base64);
      const buffer = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i += 1) buffer[i] = bytes.charCodeAt(i);
      target = URL.createObjectURL(new Blob([buffer], { type: mime }));
    } catch {
      target = t.fileData;
    }
  }
  window.open(target, "_blank", "noopener");
}

export default function VideoTutorialsView({ page }: { page: PageSpec }) {
  const [tutorials, setTutorials] = useState<Tutorial[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "published" | "draft" | "archived">("all");

  const [title, setTitle] = useState("");
  const [moduleName, setModuleName] = useState("");
  const [language, setLanguage] = useState("en");
  const [durationSec, setDurationSec] = useState(0);
  const [url, setUrl] = useState("");
  const [fileData, setFileData] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState("all");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingNo, setEditingNo] = useState("");

  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 10000); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/video-tutorials", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Tutorials could not be loaded.");
      const d = payload as { tutorials: Tutorial[]; userRole: string };
      setTutorials(d.tutorials);
      setIsAdmin(d.userRole === "admin");
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Tutorials could not be loaded."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/video-tutorials", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await res.json();
    if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
    return payload;
  };

  const resetForm = () => {
    setEditingId(null); setEditingNo("");
    setTitle(""); setModuleName(""); setLanguage("en"); setDurationSec(0);
    setUrl(""); setFileData(""); setFile(null); setDescription(""); setVisibility("all");
  };

  const save = async () => {
    if (!title.trim()) { setError("Tutorial title is required."); return; }
    setSaving(true);
    setError("");
    try {
      const payload = await act({ kind: "save", id: editingId ?? undefined, title, module: moduleName, language, durationSec, url, fileData, description, visibility, status: "draft" });
      notify(String((payload as { message?: string }).message || "Tutorial saved."));
      resetForm();
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Tutorial save failed."); }
    finally { setSaving(false); }
  };

  const pickVideo = (picked: File | undefined) => {
    if (!picked) return;
    if (picked.size > 25 * 1024 * 1024) { notify("Video must be under 25 MB."); return; }
    const reader = new FileReader();
    reader.onload = () => { setFile(picked); setFileData(String(reader.result)); };
    reader.readAsDataURL(picked);
  };

  const startEdit = (t: Tutorial) => {
    setEditingId(t.id); setEditingNo(t.versionNo);
    setTitle(t.title); setModuleName(t.module); setLanguage(t.language); setDurationSec(t.durationSec);
    setUrl(t.url); setFileData(t.fileData); setFile(null); setDescription(t.description); setVisibility(t.visibility);
    document.getElementById("vt-editor")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const publish = async (id: number) => { try { const p = await act({ kind: "publish", id }); notify(String((p as { message?: string }).message)); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Publish failed."); } };
  const archive = async (id: number) => { try { const p = await act({ kind: "archive", id }); notify(String((p as { message?: string }).message)); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Archive failed."); } };
  const remove = async (id: number) => { try { const p = await act({ kind: "delete", id }); notify(String((p as { message?: string }).message)); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Delete failed."); } };

  const filtered = useMemo(() => tutorials.filter((t) => {
    const q = search.trim().toLowerCase();
    const matchesSearch = !q || [t.title, t.module, t.description, LANG_LABEL[t.language] || t.language].some((field) => field.toLowerCase().includes(q));
    const matchesStatus = statusFilter === "all" || t.status === statusFilter;
    return matchesSearch && matchesStatus;
  }), [tutorials, search, statusFilter]);

  const published = tutorials.filter((t) => t.status === "published").length;
  const drafts = tutorials.filter((t) => t.status === "draft").length;
  const archived = tutorials.filter((t) => t.status === "archived").length;
  const metrics = [
    { label: "Total tutorials", value: String(tutorials.length), icon: MonitorPlay },
    { label: "Published", value: String(published), icon: CheckCircle2 },
    { label: "Drafts", value: String(drafts), icon: Pencil },
    { label: "Archived", value: String(archived), icon: Archive },
  ];

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Clapperboard size={17} /> {page.module}</p>
          <h1>Video tutorials library</h1>
          <p>
            Record walkthroughs for every module, version them safely, and publish to the right audience — obsolete
            versions are archived, never silently overwritten.
          </p>
          <div className={base.heroActions}>
            <a className={`${tabulation.heroLink} ${styles.heroLinkFix}`} href="#vt-editor">Create a tutorial <PlusCircle size={15} /></a>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={15} />
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div><MonitorPlay size={44} /></div>
          <span><Play size={25} /></span>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Library totals">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value}</strong></div>
          </div>
        ))}
      </div>

      <div className={styles.statusRow} style={{ borderRadius: 12 }}>
        <BookOpenCheck size={19} />
        <span className={styles.statusText}>
          <b>Versioned library.</b> Every save writes a new version; publish/archive moves the lifecycle. External links
          must never carry private tokens; admin-uploaded files stay inside the record and open through a temporary
          player URL.
        </span>
        <span className={`${styles.tag} ${tutorials.length ? styles.tagGreen : styles.tagAmber}`} style={{ marginLeft: "auto" }}>
          {loading ? "Checking…" : `${tutorials.length} in library`}
        </span>
      </div>

      {error ? (
        <div className={styles.notice} role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      ) : null}

      {toast ? (
        <div className={styles.toast} role="status">
          <span>{toast}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}

      {/* ----------------------------------------------------- editor */}
      <div className={styles.panel} id="vt-editor">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>{editingId ? `Edit tutorial v${editingNo}` : "Create a tutorial"}</h2>
              <p>{editingId ? "Saving writes the next version — the old one is preserved in history." : "Saves as a draft version you can publish when ready."}</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${editingId ? styles.tagPurple : styles.tagSlate}`}>
              <Layers size={12} /> {editingId ? `v${editingNo} → next version` : "New version"}
            </span>
            <span className={`${styles.tag} ${styles.tagAmber}`}>Saves as draft</span>
          </div>
        </div>
        <div className={styles.grid}>
          <label className={styles.field}>
            <span>Title *</span>
            <input onChange={(e) => setTitle(e.target.value)} value={title} />
          </label>
          <label className={styles.field}>
            <span>Module</span>
            <input onChange={(e) => setModuleName(e.target.value)} value={moduleName} placeholder="e.g. Fee Payment" />
          </label>
          <label className={styles.field}>
            <span>Language</span>
            <select onChange={(e) => setLanguage(e.target.value)} value={language}>
              <option value="en">English</option>
              <option value="ur">Urdu</option>
              <option value="ar">Arabic</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Duration (seconds)</span>
            <input min={0} onChange={(e) => setDurationSec(Number(e.target.value) || 0)} type="number" value={durationSec} />
            <span className={styles.fieldHint}>Shown on the library card.</span>
          </label>
          <label className={styles.field}>
            <span>Video URL</span>
            <input onChange={(e) => setUrl(e.target.value)} value={url} placeholder="https://…" />
          </label>
          <div className={styles.field}>
            <span>Video file (admin upload)</span>
            <div className={styles.fileBox}>
              <Film size={15} />
              <b>{file ? `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MB` : fileData ? "Stored file reference" : "No file chosen"}</b>
              <input accept="video/*" onChange={(e) => pickVideo(e.target.files?.[0])} type="file" />
            </div>
            <span className={styles.fieldHint}>Max 25 MB — stored inside the record.</span>
          </div>
          <label className={styles.field}>
            <span>Visibility</span>
            <select onChange={(e) => setVisibility(e.target.value)} value={visibility}>
              <option value="all">All</option>
              <option value="parents">Parents</option>
              <option value="staff">Staff</option>
              <option value="students">Students</option>
            </select>
          </label>
          <label className={`${styles.field} ${styles.gridWide}`}>
            <span>Description</span>
            <textarea onChange={(e) => setDescription(e.target.value)} rows={2} value={description} />
          </label>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <ShieldCheck size={13} />
            External links must not include private tokens — they are opened directly.
          </span>
          <div className={styles.btnRow}>
            {editingId ? (
              <button className={styles.btn} onClick={resetForm} type="button">Cancel edit</button>
            ) : null}
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={saving || !title.trim()} onClick={() => void save()} type="button">
              <Save size={14} />
              {saving ? "Saving…" : editingId ? "Save next version" : "Save version"}
            </button>
          </div>
        </div>
      </div>

      {/* ----------------------------------------------------- library */}
      <div className={styles.panel} id="vt-library">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Library</h2>
              <p>Search by title, module or language; play, edit or move the lifecycle.</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input onChange={(e) => setSearch(e.target.value)} placeholder="Search tutorials…" value={search} />
            </label>
            <select
              className={styles.statusSelect}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              value={statusFilter}
            >
              <option value="all">All statuses</option>
              <option value="published">Published</option>
              <option value="draft">Drafts</option>
              <option value="archived">Archived</option>
            </select>
          </div>
        </div>
        {filtered.length ? (
          <div className={styles.cards}>
            {filtered.map((t) => (
              <article className={styles.card} key={t.id}>
                <div className={styles.cardThumb}>
                  <span className={styles.thumbLang}>{LANG_LABEL[t.language] || t.language}</span>
                  <span className={`${styles.thumbPlay} ${!t.url && !t.fileData ? styles.thumbPlayDisabled : ""}`}>
                    <Play size={19} />
                  </span>
                  <span className={styles.thumbTime}>{formatDuration(t.durationSec)}</span>
                </div>
                <div className={styles.cardTop}>
                  <h3 className={styles.cardTitle}>{t.title}</h3>
                  <span className={`${styles.tag} ${t.status === "published" ? styles.tagGreen : t.status === "draft" ? styles.tagAmber : styles.tagSlate}`}>
                    {t.status}
                  </span>
                </div>
                <p className={styles.cardDesc}>{t.description || "No description yet."}</p>
                <div className={styles.cardMeta}>
                  {t.module ? <span>Module <b>{t.module}</b></span> : null}
                  <span>· v<b>{t.versionNo}</b></span>
                  <span>· {t.visibility}</span>
                </div>
                <div className={styles.cardFoot}>
                  <small className={styles.fieldHint}>{t.updatedAt.slice(0, 10)}</small>
                  <div className={styles.cardActions}>
                    <button
                      className={styles.miniBtn}
                      disabled={!t.url && !t.fileData}
                      onClick={() => openVideoSource(t)}
                      title={!t.url && !t.fileData ? "No video source attached" : "Play"}
                      type="button"
                    >
                      <Play size={11} /> Play
                    </button>
                    <button className={styles.miniBtn} onClick={() => startEdit(t)} type="button">
                      <Eye size={11} /> Edit
                    </button>
                    {t.status !== "published" && isAdmin ? (
                      <button className={`${styles.miniBtn} ${styles.miniBtnPrimary}`} onClick={() => void publish(t.id)} type="button">
                        <ShieldCheck size={11} /> Publish
                      </button>
                    ) : null}
                    {t.status !== "archived" && isAdmin ? (
                      <button className={styles.miniBtn} onClick={() => void archive(t.id)} type="button">
                        <Archive size={11} /> Archive
                      </button>
                    ) : null}
                    {isAdmin ? (
                      <button className={`${styles.miniBtn} ${styles.btnDanger}`} onClick={() => void remove(t.id)} title="Delete" type="button">
                        <Trash2 size={11} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className={styles.empty}>
            <MonitorPlay size={22} />
            <div>
              <b>{loading ? "Loading library…" : tutorials.length ? "No tutorials match this search" : "The library is empty"}</b>
              <p>{tutorials.length ? "Try a different keyword or status filter." : "Create the first tutorial above — it saves as a draft version."}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
