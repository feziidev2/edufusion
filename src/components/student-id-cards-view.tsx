"use client";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarRange,
  Download,
  History,
  IdCard,
  Printer,
  RefreshCw,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { defaultCardDesign, type CardDesignLayout } from "@/lib/student-card-design";
import { cardHtmlTemplate, parseCardDesignHtml, serializeCardDesignHtml } from "@/lib/student-card-design-html";
import { CardDesignEditor, CustomCardCanvas, type SavedCardDesign } from "@/components/student-card-designer";
type Student = {
  admissionNo: string;
  name: string;
  photo: string;
  className: string;
  section: string;
  campus: string;
  sessionName: string;
  status: string;
};
type HistoryRow = {
  id: string;
  sessionName: string;
  templateName: string;
  printLayout: string;
  outputType: string;
  cardCount: number;
  printedBy: string;
  printedAt: string;
  activeCards: number;
  revokedCards: number;
};
type Payload = {
  students: Student[];
  classes: string[];
  campuses: string[];
  sessions: string[];
  sections: string[];
  campus: string;
  schoolName: string;
  cardSession: string;
  history: HistoryRow[];
};
const today = new Date().toISOString().slice(0, 10);
const nextYear = (() => {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
})();
function downloadHtml(content: string, filename: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([content], { type: "text/html;charset=utf-8" }));
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function fileBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("Background image could not be exported."));
    reader.readAsDataURL(blob);
  });
}
async function jsonApi(url: string) {
  const r = await fetch(url);
  const d = await r.json().catch(() => ({}));
  if (!r.ok)
    throw new Error((d as { error?: string }).error || "Request failed.");
  return d as Payload;
}

const studentInitials = (name: string) =>
  name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "EF";

function StudentIdentityCard({ student, settings, qrDataUrl }: {
  student: Student;
  settings: { school: string; session: string; issueDate: string; expiry: string; template: string };
  qrDataUrl?: string;
}) {
  const [previewQr, setPreviewQr] = useState("");
  const [photoFailed, setPhotoFailed] = useState(false);
  useEffect(() => {
    if (qrDataUrl) return;
    QRCode.toDataURL(`EFCARD:PREVIEW:${crypto.randomUUID()}`, {
      width: 200,
      margin: 1,
      errorCorrectionLevel: "H",
    }).then(setPreviewQr).catch(() => setPreviewQr(""));
  }, [qrDataUrl]);
  const qr = qrDataUrl || previewQr;
  const theme = settings.template === "Modern" ? "staff-card-executive" : "staff-card-classic";
  return (
    <article className={`staff-id-card student-identity-card ${theme}`}>
      <header>
        <div className="staff-card-brand">
          <span><IdCard size={22} /></span>
          <div><strong>{settings.school}</strong><small>Education Without Limits</small></div>
        </div>
        <div className="staff-card-type"><strong>STUDENT</strong><span>IDENTITY CARD</span></div>
      </header>
      <div className="staff-card-body">
        <div className="staff-card-person">
          <div className="staff-card-photo">
            {student.photo && !photoFailed ? (
              <Image alt={student.name} height={130} onError={() => setPhotoFailed(true)} src={student.photo} unoptimized width={112} />
            ) : <span>{studentInitials(student.name)}</span>}
          </div>
          <span className={`staff-card-status ${student.status.toLowerCase().replace(/\s+/g, "-")}`}><BadgeCheck size={12} />{student.status}</span>
        </div>
        <div className="staff-card-details">
          <p className="staff-card-label">Student</p>
          <h3>{student.name}</h3>
          <p className="staff-card-designation">{student.className} · Section {student.section}</p>
          <dl>
            <div><dt>Admission No.</dt><dd>{student.admissionNo}</dd></div>
            <div><dt>Class / Section</dt><dd>{student.className} / {student.section}</dd></div>
            <div><dt>Campus</dt><dd>{student.campus}</dd></div>
            <div><dt>Session</dt><dd>{settings.session}</dd></div>
          </dl>
        </div>
        <div className="staff-card-qr">
          {qr ? <Image alt="Student card barcode" height={88} src={qr} unoptimized width={88} /> : <span />}
          <small>SCAN TO VERIFY</small>
        </div>
      </div>
      <footer><span>Issued {settings.issueDate}</span><span>Valid until {settings.expiry}</span><span>Property of {settings.school}</span></footer>
    </article>
  );
}

export default function StudentIdCardsView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload>({ students: [], classes: [], campuses: [], sessions: [], sections: [], campus: "", schoolName: "", cardSession: "", history: [] }),
    [selected, setSelected] = useState<string[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [tab, setTab] = useState<"cards" | "history">("cards"),
    [filters, setFilters] = useState({
      campus: "",
      session: "All",
      className: "All",
      section: "All",
    }),
    [settings, setSettings] = useState({
      template: "Classic",
      layout: "A4 - 8 cards",
      school: "EduFusion Suite",
      session: "2026 - 2027",
      issueDate: today,
      expiry: nextYear,
    }),
    [previewTokens, setPreviewTokens] = useState<Record<string, string>>({});
  const settingsLoaded = useRef(false);
  const [designs, setDesigns] = useState<SavedCardDesign[]>([]);
  const [designId, setDesignId] = useState("");
  const [designName, setDesignName] = useState("");
  const [designCampus, setDesignCampus] = useState("");
  const [designLayout, setDesignLayout] = useState<CardDesignLayout>(defaultCardDesign);
  const [frontAssetId, setFrontAssetId] = useState<string | null>(null);
  const [backAssetId, setBackAssetId] = useState<string | null>(null);
  const [designDirty, setDesignDirty] = useState(false);
  const [designBusy, setDesignBusy] = useState(false);
  const [designError, setDesignError] = useState("");
  const [canManageDesigns, setCanManageDesigns] = useState(false);
  const [photoBusy, setPhotoBusy] = useState("");
  const loadDesigns = useCallback(async () => {
    try {
      const response = await fetch("/api/student-id-card-designs");
      const payload = await response.json() as { designs?: SavedCardDesign[]; canManage?: boolean; error?: string };
      if (!response.ok) throw new Error(payload.error || "Designs could not be loaded.");
      setDesigns(payload.designs || []);
      setCanManageDesigns(Boolean(payload.canManage));
    } catch (cause) {
      setDesignError(cause instanceof Error ? cause.message : "Designs could not be loaded.");
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void loadDesigns(), 0);
    return () => window.clearTimeout(timer);
  }, [loadDesigns]);
  const selectDesign = (id: string) => {
    const design = designs.find((item) => item.id === id);
    setDesignId(id);
    setDesignName(design?.name || "");
    setDesignCampus(design?.campus || (filters.campus !== "All" ? filters.campus : data.campuses[0] || ""));
    setDesignLayout(design?.layout || defaultCardDesign);
    setFrontAssetId(design?.frontAssetId || null);
    setBackAssetId(design?.backAssetId || null);
    setSettings((current) => ({ ...current, layout: design && design.layout.canvasHeight > design.layout.canvasWidth ? "A4 - 6 cards" : "A4 - 8 cards" }));
    setDesignDirty(false);
    setDesignError("");
  };
  const sendDesignImage = async (
    file: File,
    campus = designCampus || (filters.campus !== "All" ? filters.campus : data.campuses[0] || ""),
  ) => {
    const form = new FormData();
    form.append("image", file);
    if (campus) form.append("campus", campus);
    const response = await fetch("/api/student-id-card-designs", { method: "POST", body: form });
    const payload = await response.json() as { asset?: { id: string }; error?: string };
    if (!response.ok || !payload.asset) throw new Error(payload.error || "Image upload failed.");
    return payload.asset.id;
  };
  const uploadDesignImage = async (file: File, side: "front" | "back" = "front") => {
    setDesignBusy(true); setDesignError("");
    try {
      const assetId = await sendDesignImage(file);
      if (side === "back") setBackAssetId(assetId);
      else setFrontAssetId(assetId);
      setDesignDirty(true);
    } catch (cause) {
      setDesignError(cause instanceof Error ? cause.message : "Image upload failed.");
    } finally { setDesignBusy(false); }
  };
  const importDesignHtml = async (file: File) => {
    setDesignBusy(true); setDesignError(""); setNotice("");
    try {
      const imported = await parseCardDesignHtml(file, await file.text());
      const campus = data.campuses.includes(imported.campus)
        ? imported.campus : filters.campus !== "All" && data.campuses.includes(filters.campus)
          ? filters.campus : data.campuses[0] || "";
      if (!campus) throw new Error("Create an active campus before importing a design.");
      const assetId = imported.background ? await sendDesignImage(imported.background, campus) : null;
      const backId = imported.backBackground ? await sendDesignImage(imported.backBackground, campus) : null;
      setDesignId("");
      setDesignName(imported.name);
      setDesignCampus(campus);
      setDesignLayout(imported.layout);
      setFrontAssetId(assetId);
      setBackAssetId(backId);
      setDesignDirty(true);
      setSettings((current) => ({ ...current, layout: imported.layout.canvasHeight > imported.layout.canvasWidth ? "A4 - 6 cards" : "A4 - 8 cards" }));
      setNotice(`${imported.notice} Save it before printing.`);
    } catch (cause) {
      setDesignError(cause instanceof Error ? cause.message : "HTML design could not be imported.");
    } finally { setDesignBusy(false); }
  };
  const exportDesignHtml = async () => {
    setDesignBusy(true); setDesignError("");
    try {
      const assetData = async (assetId: string | null) => {
        if (!assetId) return null;
        const response = await fetch(`/api/student-id-card-designs?asset=${encodeURIComponent(assetId)}`);
        if (!response.ok) throw new Error("Background image could not be exported.");
        const blob = await response.blob();
        if (blob.type !== "image/png" && blob.type !== "image/jpeg") throw new Error("Background image format is unsupported.");
        return { mime: blob.type as "image/png" | "image/jpeg", base64: await fileBase64(blob) };
      };
      const background = await assetData(frontAssetId);
      const backBackground = await assetData(backAssetId);
      const html = serializeCardDesignHtml({ name: designName || "New student card", campus: designCampus || "Main Campus", layout: designLayout, background, backBackground });
      const filename = `${(designName || "student-card-design").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "student-card-design"}.html`;
      downloadHtml(html, filename);
    } catch (cause) {
      setDesignError(cause instanceof Error ? cause.message : "HTML could not be exported.");
    } finally { setDesignBusy(false); }
  };
  const saveDesign = async () => {
    setDesignBusy(true); setDesignError("");
    try {
      const response = await fetch("/api/student-id-card-designs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: designId || undefined, name: designName, campus: designCampus, layout: designLayout, frontAssetId, backAssetId }),
      });
      const payload = await response.json() as { id?: string; error?: string };
      if (!response.ok || !payload.id) throw new Error(payload.error || "Design could not be saved.");
      setDesignId(payload.id);
      setDesignDirty(false);
      await loadDesigns();
      setNotice("Custom card design saved.");
    } catch (cause) {
      setDesignError(cause instanceof Error ? cause.message : "Design could not be saved.");
    } finally { setDesignBusy(false); }
  };
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const p = new URLSearchParams();
      if (filters.campus) p.set("campus", filters.campus);
      if (filters.session !== "All") p.set("session", filters.session);
      if (filters.className !== "All") p.set("class", filters.className);
      if (filters.section !== "All") p.set("section", filters.section);
      const d = await jsonApi(`/api/student-id-cards?${p}`);
      setData(d);
      setDesignCampus((current) => current || (d.campus !== "All" ? d.campus : d.campuses[0] || ""));
      setFilters((current) => current.campus ? current : { ...current, campus: d.campus });
      if (!settingsLoaded.current) {
        setSettings((current) => ({ ...current, school: d.schoolName, session: d.cardSession }));
        settingsLoaded.current = true;
      }
      setSelected((s) =>
        s.filter((id) => d.students.some((x) => x.admissionNo === id)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cards could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [filters]);
  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);
  const filterOptions: Record<keyof typeof filters, string[]> = {
    campus: data.campuses,
    session: data.sessions,
    className: data.classes,
    section: data.sections,
  };
  const chosen = data.students.filter((s) => selected.includes(s.admissionNo));
  const shown = chosen.slice(0, 8);
  const warnings = chosen.flatMap((s) =>
    [
      !s.photo ? `${s.name}: missing photo` : "",
      !s.name || !s.className || !s.admissionNo
        ? `${s.admissionNo || "Student"}: missing required data`
        : "",
    ].filter(Boolean),
  );
  const toggle = (id: string) =>
    setSelected((c) =>
      c.includes(id) ? c.filter((x) => x !== id) : [...c, id],
    );
  const uploadPhoto = async (student: Student, file: File) => {
    setError("");
    if (file.size > 5 * 1024 * 1024) { setError("Choose a PNG or JPG photo up to 5 MB."); return; }
    setPhotoBusy(student.admissionNo);
    try {
      const form = new FormData();
      form.append("admissionNo", student.admissionNo);
      form.append("photo", file);
      const response = await fetch("/api/student-id-cards", { method: "PATCH", body: form });
      const result = await response.json() as { photo?: string; error?: string };
      if (!response.ok || !result.photo) throw new Error(result.error || "Photo could not be saved.");
      setData((current) => ({ ...current, students: current.students.map((row) => row.admissionNo === student.admissionNo ? { ...row, photo: result.photo! } : row) }));
      setNotice(`${student.name}'s photo saved. The card preview is updated.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Photo could not be saved.");
    } finally { setPhotoBusy(""); }
  };
  const issue = async (
    output: "PDF" | "Print",
    reissue = false,
  ): Promise<void> => {
    if (!selected.length) {
      setError("Select at least one student.");
      return;
    }
    if (settings.template === "Custom" && (!designId || designDirty)) {
      setError("Save the custom design before issuing cards.");
      return;
    }
    setError("");
    setNotice("");
    const response = await fetch("/api/student-id-cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        admissionNos: selected,
        ...settings,
        designId: settings.template === "Custom" ? designId : undefined,
        output,
        reissue,
      }),
    });
    if (response.status === 409) {
      const d = (await response.json()) as { error: string };
      if (
        window.confirm(
          `${d.error}\n\nReissue now? Existing credentials will be revoked and history preserved.`,
        )
      )
        return issue(output, true);
      return;
    }
    if (!response.ok) {
      const d = (await response.json().catch(() => ({}))) as { error?: string };
      setError(d.error || "Cards could not be generated.");
      return;
    }
    if (output === "PDF") {
      const blob = await response.blob(),
        link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `student-id-cards-${response.headers.get("X-Card-Batch-Id")?.slice(0, 8) || "batch"}.pdf`;
      link.click();
      URL.revokeObjectURL(link.href);
      setNotice("PDF generated and print history saved.");
    } else {
      const d = (await response.json()) as {
        cards: { admissionNo: string; cardId: string }[];
      };
      const pairs = await Promise.all(
        d.cards.map(
          async (c) =>
            [
              c.admissionNo,
              await QRCode.toDataURL(`EFCARD:${c.cardId}`, {
                width: 224,
                margin: 1,
              }),
            ] as const,
        ),
      );
      setPreviewTokens(Object.fromEntries(pairs));
      setNotice("Credentials issued. Opening print dialog...");
      window.setTimeout(() => window.print(), 100);
    }
    await load();
  };
  return (
    <section className="promotion-page student-cards-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>
            Generate secure student cards with opaque QR credentials and
            preserved issue history.
          </p>
        </div>
        <div className="head-actions">
          <button
            className="btn secondary"
            disabled={!selected.length}
            onClick={() => void issue("PDF")}
          >
            <Download size={15} />
            Generate PDF
          </button>
          <button
            className="btn primary"
            disabled={!selected.length}
            onClick={() => void issue("Print")}
          >
            <Printer size={15} />
            Issue & Print
          </button>
        </div>
      </section>
      <section className="metric-grid card-summary-grid">
        <article className="metric tone-blue">
          <Users size={18} />
          <span>Eligible Students</span>
          <strong>{data.students.length}</strong>
          <small>Current filters</small>
        </article>
        <article className="metric tone-green">
          <IdCard size={18} />
          <span>Selected</span>
          <strong>{selected.length}</strong>
          <small>Ready to issue</small>
        </article>
        <article className="metric tone-orange">
          <AlertTriangle size={18} />
          <span>Warnings</span>
          <strong>{warnings.length}</strong>
          <small>Missing photo/data</small>
        </article>
        <article className="metric tone-purple">
          <History size={18} />
          <span>Print Batches</span>
          <strong>{data.history.length}</strong>
          <small>History preserved</small>
        </article>
      </section>
      <div className="tabs card-tabs no-print">
        <button
          className={tab === "cards" ? "active" : ""}
          onClick={() => setTab("cards")}
        >
          <IdCard size={14} />
          Cards
        </button>
        <button
          className={tab === "history" ? "active" : ""}
          onClick={() => setTab("history")}
        >
          <History size={14} />
          Print History
        </button>
      </div>
      {error ? <div className="form-message error">{error}</div> : null}
      {notice ? <div className="form-message saved">{notice}</div> : null}
      {tab === "cards" ? (
        <>
          <article className="advanced-search promotion-controls no-print">
            <div className="advanced-search-head">
              <div>
                <p className="card-step-label">01 / Prepare cards</p>
                <h2><IdCard size={21} />Card Setup</h2>
                <p className="card-section-description">Choose a student group, then set the card design and validity dates.</p>
              </div>
              <span className="records-total">Selected: {selected.length}</span>
            </div>
            <h3 className="card-filter-heading">Student group</h3>
            <div className="records-filter-grid card-filter-grid">
              {[
                ["Campus", "campus"],
                ["Session", "session"],
                ["Class", "className"],
                ["Section", "section"],
              ].map(([label, key]) => (
                <label key={key}>
                  <span>{label}</span>
                  <select
                    value={filters[key as keyof typeof filters]}
                    onChange={(e) => setFilters((current) => ({
                      ...current,
                      ...(key === "campus" ? { session: "All", section: "All" } : {}),
                      [key]: e.target.value,
                    }))}
                  >
                    {key === "campus" ? (
                      data.campuses.length > 1 ? <option value="All">All campuses</option> : null
                    ) : <option>All</option>}
                    {filterOptions[key as keyof typeof filters].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
              ))}
              <button className="btn secondary" disabled={loading} onClick={() => void load()}>
                <RefreshCw size={14} />
                {loading ? "Loading..." : "Refresh"}
              </button>
            </div>
            <h3 className="card-filter-heading card-settings-heading">Print details</h3>
            <div className="records-filter-grid card-settings-grid">
              <label>
                <span>Template</span>
                <select
                  value={settings.template}
                  onChange={(e) => setSettings({ ...settings, template: e.target.value, layout: e.target.value === "Custom" && designLayout.canvasHeight > designLayout.canvasWidth ? "A4 - 6 cards" : "A4 - 8 cards" })}
                >
                  <option>Classic</option>
                  <option>Modern</option>
                  <option>Minimal</option>
                  <option>Custom</option>
                </select>
              </label>
              <label>
                <span>Print Layout</span>
                <select
                  value={settings.layout}
                  onChange={(e) =>
                    setSettings({ ...settings, layout: e.target.value })
                  }
                >
                  {settings.template === "Custom" && designLayout.canvasHeight > designLayout.canvasWidth ? <><option>A4 - 6 cards</option><option>Letter - 6 cards</option></> : <><option>A4 - 8 cards</option><option>Letter - 8 cards</option></>}
                  <option>Single Card</option>
                </select>
              </label>
              <label>
                <span>School</span>
                <input
                  value={settings.school}
                  onChange={(e) =>
                    setSettings({ ...settings, school: e.target.value })
                  }
                />
              </label>
              <label>
                <span>Card Session</span>
                <input
                  value={settings.session}
                  onChange={(e) =>
                    setSettings({ ...settings, session: e.target.value })
                  }
                />
              </label>
              <label>
                <span>Issue Date</span>
                <input
                  type="date"
                  value={settings.issueDate}
                  onChange={(e) =>
                    setSettings({ ...settings, issueDate: e.target.value })
                  }
                />
              </label>
              <label>
                <span>Expiry</span>
                <input
                  type="date"
                  value={settings.expiry}
                  onChange={(e) =>
                    setSettings({ ...settings, expiry: e.target.value })
                  }
                />
              </label>
            </div>
            {settings.template === "Custom" ? <CardDesignEditor
              designs={designs} selectedId={designId} name={designName} campus={designCampus} campuses={data.campuses}
              layout={designLayout} frontAssetId={frontAssetId} backAssetId={backAssetId} settings={settings} canManage={canManageDesigns}
              busy={designBusy} dirty={designDirty} error={designError} onSelect={selectDesign}
              onName={(value) => { setDesignName(value); setDesignDirty(true); }}
              onCampus={(value) => { setDesignCampus(value); setDesignDirty(true); }}
              onLayout={(value) => { setDesignLayout(value); setDesignDirty(true); }}
              onUpload={(file) => void uploadDesignImage(file)} onUploadBack={(file) => void uploadDesignImage(file, "back")}
              onRemoveImage={() => { setFrontAssetId(null); setDesignDirty(true); }} onRemoveBack={() => { setBackAssetId(null); setDesignDirty(true); }} onSave={() => void saveDesign()} onNew={() => selectDesign("")}
              onImportHtml={(file) => void importDesignHtml(file)}
              onDownloadTemplate={() => downloadHtml(cardHtmlTemplate(designCampus || "Main Campus"), "student-card-design-template.html")}
              onExportHtml={() => void exportDesignHtml()}
            /> : null}
          </article>
          {warnings.length ? (
            <div className="card-warning no-print">
              <AlertTriangle size={18} />
              <div>
                <strong>Review before issuing</strong>
                {warnings.map((w) => (
                  <span key={w}>{w}</span>
                ))}
              </div>
            </div>
          ) : null}
          <div className="card-workspace staff-card-workspace student-card-workspace">
            <article className="records-table-card no-print">
              <div className="promotion-table-head">
                <div>
                  <p className="card-step-label">02 / Select students</p>
                  <h2>Select Students</h2>
                  <p>{data.students.length} eligible record(s)</p>
                </div>
                <button
                  className="btn secondary"
                  disabled={!data.students.length}
                  onClick={() =>
                    setSelected(
                      data.students.length > 0 && selected.length === data.students.length
                        ? []
                        : data.students.map((s) => s.admissionNo),
                    )
                  }
                >
                  {data.students.length > 0 && selected.length === data.students.length
                    ? "Clear All"
                    : "Select All"}
                </button>
              </div>
              <div className="records-table card-student-table">
                <div className="records-row fee-head">
                  <span />
                  <span>Student</span>
                  <span>Class</span>
                  <span>Campus</span>
                  <span>Data</span>
                </div>
                {data.students.map((s) => (
                  <div className="records-row fee-row" key={s.admissionNo}>
                    <span>
                      <input
                        aria-label={`Select ${s.name} (${s.admissionNo})`}
                        type="checkbox"
                        checked={selected.includes(s.admissionNo)}
                        onChange={() => toggle(s.admissionNo)}
                      />
                    </span>
                    <span>
                      <strong>{s.name}</strong>
                      <small>{s.admissionNo}</small>
                    </span>
                    <span>
                      {s.className} - {s.section}
                    </span>
                    <span>{s.campus}</span>
                    <span>
                      {s.photo ? (
                        <b className="status present">Ready</b>
                      ) : (
                        <span className="card-photo-actions"><b className="status late">No photo</b>{canManageDesigns ? <label className="card-photo-upload">{photoBusy === s.admissionNo ? "Uploading..." : "Upload photo"}<input type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={Boolean(photoBusy)} aria-label={`Upload photo for ${s.name}`} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void uploadPhoto(s, file); }} /></label> : null}</span>
                      )}
                    </span>
                  </div>
                ))}
                {!data.students.length ? (
                  <p className="card-student-empty">No active students match these filters. The class remains available for future enrollments.</p>
                ) : null}
              </div>
            </article>
            <aside className="card-preview-panel staff-card-preview-panel student-card-preview-panel">
              <div className="staff-preview-heading no-print">
                <div>
                  <p className="card-step-label">03 / Review preview</p>
                  <h2>Card Preview</h2>
                  <p>
                  {shown.length
                    ? `${shown.length} of ${selected.length} selected card(s)`
                    : "Select students to preview"}
                  </p>
                </div>
                <span><CalendarRange size={14} />Valid until {settings.expiry}</span>
              </div>
              {shown.map((s) => settings.template === "Custom" ? (
                <CustomCardCanvas key={`${s.admissionNo}:${s.photo.slice(0, 60)}`} design={{ layout: designLayout, frontAssetId }} person={s} settings={settings} qrDataUrl={previewTokens[s.admissionNo]} />
              ) : (
                <StudentIdentityCard key={`${s.admissionNo}:${s.photo.slice(0, 60)}`} qrDataUrl={previewTokens[s.admissionNo]} settings={settings} student={s} />
              ))}
              {settings.template === "Custom" && backAssetId && shown.length ? <div className="custom-card-back-pages"><h3 className="no-print">Back side</h3>{shown.map((student) => <svg key={student.admissionNo} className={`custom-card-canvas ${designLayout.canvasHeight > designLayout.canvasWidth ? "is-portrait" : ""}`} viewBox={`0 0 ${designLayout.canvasWidth} ${designLayout.canvasHeight}`} role="img" aria-label={`Back of ${student.name} card`}><image href={`/api/student-id-card-designs?asset=${encodeURIComponent(backAssetId)}`} width={designLayout.canvasWidth} height={designLayout.canvasHeight} /></svg>)}</div> : null}
              {!shown.length ? <div className="staff-preview-empty no-print"><IdCard size={34} /><strong>Select students to preview cards</strong><span>Use the checklist on the left.</span></div> : null}
            </aside>
          </div>
        </>
      ) : (
        <article className="records-table-card">
          <div className="promotion-table-head">
            <div>
              <h2>Print & Reissue History</h2>
              <p>Previous credentials remain auditable after revocation.</p>
            </div>
          </div>
          <div className="records-table card-history-table">
            <div className="records-row fee-head">
              <span>Date</span>
              <span>Batch</span>
              <span>Session / Template</span>
              <span>Output</span>
              <span>Cards</span>
              <span>Credentials</span>
            </div>
            {data.history.length ? (
              data.history.map((h) => (
                <div className="records-row fee-row" key={h.id}>
                  <span>
                    {h.printedAt}
                    <small>{h.printedBy}</small>
                  </span>
                  <span>{h.id.slice(0, 8)}</span>
                  <span>
                    {h.sessionName}
                    <small>
                      {h.templateName} · {h.printLayout}
                    </small>
                  </span>
                  <span>{h.outputType}</span>
                  <span>{h.cardCount}</span>
                  <span>
                    {h.activeCards} active
                    <small>{h.revokedCards} revoked</small>
                  </span>
                </div>
              ))
            ) : (
              <div className="records-row fee-row">
                <span>No card issue history yet.</span>
                <span />
                <span />
                <span />
                <span />
                <span />
              </div>
            )}
          </div>
        </article>
      )}
    </section>
  );
}
