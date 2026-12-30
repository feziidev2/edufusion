"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import QRCode from "qrcode";
import bwipjs from "bwip-js/browser";
import {
  AlertTriangle,
  BadgeCheck,
  Building2,
  CalendarRange,
  CheckCircle2,
  Download,
  History,
  IdCard,
  Printer,
  RefreshCw,
  Save,
  Search,
  ShieldOff,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { defaultCardDesign, type CardDesignLayout } from "@/lib/student-card-design";
import { cardHtmlTemplate, parseCardDesignHtml, serializeCardDesignHtml } from "@/lib/student-card-design-html";
import { CardDesignEditor, CustomCardCanvas, type SavedCardDesign } from "@/components/student-card-designer";
import styles from "./staff-id-cards.module.css";

const barcodeImage = (code: string) => `data:image/svg+xml,${encodeURIComponent(bwipjs.toSVG({ bcid: "code128", text: code, scale: 2, height: 9, includetext: false, paddingwidth: 6, paddingheight: 3 }))}`;

type StaffMember = {
  id: number;
  employeeId: string;
  name: string;
  photo: string;
  designation: string;
  department: string;
  campus: string;
  status: string;
  activeCard: number;
  activeCardId: string | null;
  barcodeCode: string | null;
};

type HistoryRow = {
  id: string;
  templateName: string;
  printLayout: string;
  outputType: string;
  cardCount: number;
  printedBy: string;
  printedAt: string;
  activeCards: number;
  revokedCards: number;
};

type Payload = { staff: StaffMember[]; history: HistoryRow[] };
type CardSetup = { school: string; template: string; layout: string; validFrom: string; validUntil: string; designId?: string | null };

function downloadHtml(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/html;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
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

const isoToday = new Date().toISOString().slice(0, 10);
const defaultExpiry = (() => {
  const value = new Date();
  value.setFullYear(value.getFullYear() + 1);
  return value.toISOString().slice(0, 10);
})();

async function getPayload() {
  const response = await fetch("/api/staff-id-cards");
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Payload;
}

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "EF";

const STATUS_TONE: Record<string, string> = {
  active: styles.chipActive,
  probation: styles.chipWarn,
  "on-leave": styles.chipBlue,
};

const statusClass = (status: string) =>
  `${styles.statusChip} ${STATUS_TONE[status.toLowerCase().replace(/\s+/g, "-")] || styles.chipMuted}`;

function splitStamp(value: string) {
  const parts = String(value || "").trim().split(/\s+/);
  return { date: parts[0] || value || "—", time: parts.slice(1).join(" ") };
}

function StaffCard({ member, settings, qrDataUrl, barcodeDataUrl }: {
  member: StaffMember;
  settings: { school: string; validFrom: string; validUntil: string; template: string };
  qrDataUrl?: string;
  barcodeDataUrl?: string;
}) {
  const [previewQr, setPreviewQr] = useState("");
  const [photoFailed, setPhotoFailed] = useState(false);
  useEffect(() => {
    if (qrDataUrl) return;
    QRCode.toDataURL(member.activeCardId ? `EFSTAFF:${member.activeCardId}` : `EFSTAFF:PREVIEW:${member.employeeId}`, { width: 200, margin: 1, errorCorrectionLevel: "H" })
      .then(setPreviewQr)
      .catch(() => setPreviewQr(""));
  }, [qrDataUrl, member.activeCardId, member.employeeId]);
  const qr = qrDataUrl || previewQr;
  return (
    <article className={`staff-id-card staff-card-${settings.template.toLowerCase()}`}>
      <header>
        <div className="staff-card-brand"><span><IdCard size={22} /></span><div><strong>{settings.school}</strong><small>Education Without Limits</small></div></div>
        <div className="staff-card-type"><strong>STAFF</strong><span>IDENTITY CARD</span></div>
      </header>
      <div className="staff-card-body">
        <div className="staff-card-person">
          <div className="staff-card-photo">
            {member.photo && !photoFailed ? (
              <Image alt={member.name} height={130} onError={() => setPhotoFailed(true)} src={member.photo} unoptimized width={112} />
            ) : <span>{initials(member.name)}</span>}
          </div>
          <span className={`staff-card-status ${member.status.toLowerCase().replace(/\s+/g, "-")}`}><BadgeCheck size={12} />{member.status}</span>
        </div>
        <div className="staff-card-details">
          <p className="staff-card-label">Employee</p>
          <h3>{member.name}</h3>
          <p className="staff-card-designation">{member.designation}</p>
          <dl>
            <div><dt>Employee ID</dt><dd>{member.employeeId}</dd></div>
            <div><dt>Department</dt><dd>{member.department}</dd></div>
            <div><dt>Campus</dt><dd>{member.campus}</dd></div>
            <div><dt>Valid Until</dt><dd>{settings.validUntil}</dd></div>
          </dl>
        </div>
        <div className="staff-card-qr">
          {qr ? <Image alt="Staff card QR code" height={88} src={qr} unoptimized width={88} /> : <span />}
          <small>SCAN FOR ATTENDANCE</small>
        </div>
      </div>
      {barcodeDataUrl && <div className="staff-card-barcode"><Image alt="Staff attendance barcode" height={30} src={barcodeDataUrl} unoptimized width={205} /></div>}
      <footer><span>Valid from {settings.validFrom}</span><span>Property of {settings.school}</span></footer>
    </article>
  );
}

export default function StaffIdCardsView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload>({ staff: [], history: [] });
  const [selected, setSelected] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"cards" | "history">("cards");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState({ campus: "All", department: "All", status: "Active" });
  const [settings, setSettings] = useState<CardSetup>({
    school: "EduFusion Suite",
    template: "Classic",
    layout: "A4 - 8 cards",
    validFrom: isoToday,
    validUntil: defaultExpiry,
  });
  const [savedSetup, setSavedSetup] = useState<CardSetup | null>(null);
  const [savedDesignId, setSavedDesignId] = useState("");
  const [restoreDesignId, setRestoreDesignId] = useState("");
  const [setupLoading, setSetupLoading] = useState(true);
  const [setupSaving, setSetupSaving] = useState(false);
  const [setupError, setSetupError] = useState("");
  const [issuedQr, setIssuedQr] = useState<Record<number, string>>({});
  const [issuedBarcode, setIssuedBarcode] = useState<Record<number, string>>({});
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
  const campuses = useMemo(() => [...new Set(data.staff.map((member) => member.campus).filter(Boolean))].sort(), [data.staff]);

  useEffect(() => {
    if (!restoreDesignId || !designs.length) return;
    const timer = window.setTimeout(() => {
      const design = designs.find((item) => item.id === restoreDesignId);
      if (design) {
        setDesignId(design.id); setDesignName(design.name); setDesignCampus(design.campus);
        setDesignLayout(design.layout); setFrontAssetId(design.frontAssetId); setBackAssetId(design.backAssetId);
        setDesignDirty(false);
      }
      setRestoreDesignId("");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [restoreDesignId, designs]);

  const loadDesigns = useCallback(async () => {
    try {
      const response = await fetch("/api/staff-id-card-designs");
      const payload = await response.json() as { designs?: SavedCardDesign[]; canManage?: boolean; error?: string };
      if (!response.ok) throw new Error(payload.error || "Designs could not be loaded.");
      setDesigns(payload.designs || []);
      setCanManageDesigns(Boolean(payload.canManage));
    } catch (cause) { setDesignError(cause instanceof Error ? cause.message : "Designs could not be loaded."); }
  }, []);
  useEffect(() => { const timer = window.setTimeout(() => void loadDesigns(), 0); return () => window.clearTimeout(timer); }, [loadDesigns]);
  const selectDesign = (id: string) => {
    const design = designs.find((item) => item.id === id);
    setDesignId(id);
    setDesignName(design?.name || "");
    setDesignCampus(design?.campus || (filters.campus !== "All" ? filters.campus : campuses[0] || ""));
    setDesignLayout(design?.layout || defaultCardDesign);
    setFrontAssetId(design?.frontAssetId || null);
    setBackAssetId(design?.backAssetId || null);
    setSettings((current) => ({ ...current, layout: design && design.layout.canvasHeight > design.layout.canvasWidth ? "A4 - 6 cards" : "A4 - 8 cards" }));
    setDesignDirty(false); setDesignError("");
  };
  const sendDesignImage = async (
    file: File,
    campus = designCampus || (filters.campus !== "All" ? filters.campus : campuses[0] || ""),
  ) => {
    const form = new FormData(); form.append("image", file);
    if (campus) form.append("campus", campus);
    const response = await fetch("/api/student-id-card-designs", { method: "POST", body: form });
    const payload = await response.json() as { asset?: { id: string }; error?: string };
    if (!response.ok || !payload.asset) throw new Error(payload.error || "Image upload failed.");
    return payload.asset.id;
  };
  const uploadDesignImage = async (file: File, side: "front" | "back" = "front") => {
    setDesignBusy(true); setDesignError("");
    try {
      const id = await sendDesignImage(file);
      if (side === "back") setBackAssetId(id); else setFrontAssetId(id);
      setDesignDirty(true);
    } catch (cause) { setDesignError(cause instanceof Error ? cause.message : "Image upload failed."); }
    finally { setDesignBusy(false); }
  };
  const importDesignHtml = async (file: File) => {
    setDesignBusy(true); setDesignError(""); setNotice("");
    try {
      const imported = await parseCardDesignHtml(file, await file.text());
      const campus = campuses.includes(imported.campus) ? imported.campus : filters.campus !== "All" && campuses.includes(filters.campus) ? filters.campus : campuses[0] || "";
      if (!campus) throw new Error("Create an active campus before importing a design.");
      const front = imported.background ? await sendDesignImage(imported.background, campus) : null;
      const back = imported.backBackground ? await sendDesignImage(imported.backBackground, campus) : null;
      setDesignId(""); setDesignName(imported.name); setDesignCampus(campus); setDesignLayout(imported.layout);
      setFrontAssetId(front); setBackAssetId(back); setDesignDirty(true);
      setSettings((current) => ({ ...current, layout: imported.layout.canvasHeight > imported.layout.canvasWidth ? "A4 - 6 cards" : "A4 - 8 cards" }));
      setNotice(`${imported.notice} Save it before printing.`);
    } catch (cause) { setDesignError(cause instanceof Error ? cause.message : "HTML design could not be imported."); }
    finally { setDesignBusy(false); }
  };
  const exportDesignHtml = async () => {
    setDesignBusy(true); setDesignError("");
    try {
      const assetData = async (id: string | null) => {
        if (!id) return null;
        const response = await fetch(`/api/student-id-card-designs?asset=${encodeURIComponent(id)}`);
        if (!response.ok) throw new Error("Background image could not be exported.");
        const blob = await response.blob();
        if (blob.type !== "image/png" && blob.type !== "image/jpeg") throw new Error("Background image format is unsupported.");
        return { mime: blob.type as "image/png" | "image/jpeg", base64: await fileBase64(blob) };
      };
      const html = serializeCardDesignHtml({ name: designName || "New staff card", campus: designCampus || "Main Campus", layout: designLayout, background: await assetData(frontAssetId), backBackground: await assetData(backAssetId), cardType: "staff" });
      downloadHtml(html, `${(designName || "staff-card-design").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "staff-card-design"}.html`);
    } catch (cause) { setDesignError(cause instanceof Error ? cause.message : "HTML could not be exported."); }
    finally { setDesignBusy(false); }
  };
  const saveDesign = async () => {
    setDesignBusy(true); setDesignError("");
    try {
      const response = await fetch("/api/staff-id-card-designs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: designId || undefined, name: designName, campus: designCampus, layout: designLayout, frontAssetId, backAssetId }) });
      const payload = await response.json() as { id?: string; error?: string };
      if (!response.ok || !payload.id) throw new Error(payload.error || "Design could not be saved.");
      setDesignId(payload.id); setDesignDirty(false); await loadDesigns(); setNotice("Custom staff card design saved.");
    } catch (cause) { setDesignError(cause instanceof Error ? cause.message : "Design could not be saved."); }
    finally { setDesignBusy(false); }
  };

  useEffect(() => {
    let active = true;
    fetch("/api/staff-id-cards/setup")
      .then(async (response) => {
        const result = await response.json() as { setup?: CardSetup | null; error?: string };
        if (!response.ok) throw new Error(result.error || "Saved setup could not be loaded.");
        if (active && result.setup) {
          setSettings({ school: result.setup.school, template: result.setup.template, layout: result.setup.layout, validFrom: result.setup.validFrom, validUntil: result.setup.validUntil });
          setSavedSetup(result.setup);
          setSavedDesignId(result.setup.designId || "");
          setRestoreDesignId(result.setup.designId || "");
        }
      })
      .catch((cause) => { if (active) setSetupError(cause instanceof Error ? cause.message : "Saved setup could not be loaded."); })
      .finally(() => { if (active) setSetupLoading(false); });
    return () => { active = false; };
  }, []);

  const setupDirty = !savedSetup || Object.entries(settings).some(([key, value]) => value !== savedSetup[key as keyof CardSetup]) || (settings.template === "Custom" && designId !== savedDesignId);
  const saveSetup = async () => {
    setSetupSaving(true);
    setSetupError("");
    setNotice("");
    try {
      const response = await fetch("/api/staff-id-cards/setup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...settings, designId: settings.template === "Custom" ? designId : null }),
      });
      const result = await response.json() as { setup?: CardSetup; error?: string };
      if (!response.ok || !result.setup) throw new Error(result.error || "Staff card setup could not be saved.");
      setSavedSetup(result.setup);
      setSavedDesignId(result.setup.designId || "");
      setNotice("Staff card setup saved. It will be restored when you return.");
    } catch (cause) {
      setSetupError(cause instanceof Error ? cause.message : "Staff card setup could not be saved.");
    } finally {
      setSetupSaving(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const next = await getPayload();
      setData(next);
      setSelected((current) => current.filter((id) => next.staff.some((member) => member.id === id)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Staff cards could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const options = (key: "campus" | "department" | "status") =>
    [...new Set(data.staff.map((member) => member[key]).filter(Boolean))].sort();
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.staff.filter((member) =>
      (filters.campus === "All" || member.campus === filters.campus) &&
      (filters.department === "All" || member.department === filters.department) &&
      (filters.status === "All" || member.status === filters.status) &&
      (!needle || [member.name, member.employeeId, member.designation, member.department].some((value) => value.toLowerCase().includes(needle))),
    );
  }, [data.staff, filters, query]);
  const chosen = data.staff.filter((member) => selected.includes(member.id));
  const warnings = chosen.filter((member) => !member.photo);
  const activeSelected = chosen.filter((member) => Boolean(member.activeCard));
  const allVisibleSelected = visible.length > 0 && visible.every((member) => selected.includes(member.id));
  const activeStaffCount = data.staff.filter((member) => member.activeCard).length;
  const step = selected.length ? 2 : 1;

  const toggle = (id: number) =>
    setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);

  const issue = async (output: "PDF" | "Print", reissue = false) => {
    if (!selected.length) return setError("Select at least one staff member.");
    if (settings.template === "Custom" && (!designId || designDirty)) return setError("Save the custom design before issuing cards.");
    if (reissue && !window.confirm(`Reissue ${selected.length} selected card(s)? Every existing active barcode for these staff members will be disabled immediately.`)) return;
    setError("");
    setNotice("");
    const response = await fetch("/api/staff-id-cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ staffIds: selected, ...settings, designId: settings.template === "Custom" ? designId : undefined, output, reissue }),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({})) as { error?: string };
      setError(result.error || "Cards could not be generated.");
      return;
    }
    if (output === "PDF") {
      const blob = await response.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `staff-id-cards-${response.headers.get("X-Card-Batch-Id")?.slice(0, 8) || "batch"}.pdf`;
      link.click();
      URL.revokeObjectURL(link.href);
      setNotice(reissue ? "Lost card reissued. Old barcode disabled and PDF generated." : "PDF generated and issue history saved.");
    } else {
      const result = await response.json() as { cards: { staffId: number; cardId: string; barcodeCode: string }[] };
      const pairs = await Promise.all(result.cards.map(async (card) => [
        card.staffId,
        await QRCode.toDataURL(`EFSTAFF:${card.cardId}`, { width: 220, margin: 1, errorCorrectionLevel: "H" }),
      ] as const));
      setIssuedQr(Object.fromEntries(pairs));
      setIssuedBarcode(Object.fromEntries(result.cards.map((card) => [card.staffId, barcodeImage(card.barcodeCode)])));
      setNotice(reissue ? "Lost card reissued. Old barcode disabled. Opening print dialog…" : "Cards issued. Opening print dialog…");
      window.setTimeout(() => window.print(), 120);
    }
    await load();
  };

  const selectVisible = () => {
    const visibleIds = visible.map((member) => member.id);
    setSelected((current) => allVisibleSelected
      ? current.filter((id) => !visibleIds.includes(id))
      : [...new Set([...current, ...visibleIds])]);
  };

  const metricTiles: {
    label: string;
    value: number;
    detail: string;
    icon: ReactNode;
    tone: string;
    bar: number;
  }[] = [
    {
      label: "Staff Records",
      value: data.staff.length,
      detail: activeStaffCount ? `${activeStaffCount} with an active card` : "Across assigned campuses",
      icon: <Users size={17} />,
      tone: styles.toneTeal,
      bar: data.staff.length ? (activeStaffCount / data.staff.length) * 100 : 0,
    },
    {
      label: "Selected",
      value: selected.length,
      detail: selected.length ? "Ready for card preview" : "Pick staff from the directory",
      icon: <IdCard size={17} />,
      tone: styles.toneGreen,
      bar: visible.length ? Math.min(100, (selected.length / visible.length) * 100) : 0,
    },
    {
      label: "Photo Warnings",
      value: warnings.length,
      detail: warnings.length ? "Selected cards without a photo" : "All selected cards have photos",
      icon: <AlertTriangle size={17} />,
      tone: styles.toneOrange,
      bar: selected.length ? (warnings.length / selected.length) * 100 : 0,
    },
    {
      label: "Print Batches",
      value: data.history.length,
      detail: "Audit history retained",
      icon: <History size={17} />,
      tone: styles.tonePurple,
      bar: data.history.length ? 100 : 0,
    },
  ];

  const saveHint = setupLoading
    ? "Loading saved setup…"
    : settings.template === "Custom" && (!designId || designDirty)
      ? "Save the custom design first."
      : setupDirty
        ? "Changes to this setup are not saved yet."
        : "Setup saved for your account.";

  return (
    <section className={`${styles.page} staff-cards-page`}>
      {/* ---------------- masthead ---------------- */}
      <header className={`${styles.masthead} no-print`}>
        <span className={styles.mastArt} aria-hidden="true">
          <i /><i /><i />
          <span className={styles.mastCard}>
            <span className={styles.mastCardTag}><IdCard size={11} /> STAFF</span>
            <span className={styles.mastCardBody}>
              <i className={styles.mastCardAvatar}>ID</i>
              <span><b /><b /><b /></span>
            </span>
          </span>
        </span>
        <div className={styles.mastCopy}>
          <p className={styles.mastEyebrow}><IdCard size={14} /> {page.module}</p>
          <h1>Print Staff <span className={styles.mastAccent}>ID Cards</span></h1>
          <p className={styles.mastSub}>
            {page.subtitle || "Choose staff, confirm identity details and validity, then print secure cards with unique QR and barcode attendance codes."}
          </p>
          <div className={styles.mastChips}>
            <span className={styles.mastChip}><Users size={13} /> {data.staff.length} staff on record</span>
            <span className={styles.mastChip}><CalendarRange size={13} /> Valid until {settings.validUntil}</span>
            <span className={styles.mastChip}><BadgeCheck size={13} /> {settings.template} template</span>
          </div>
        </div>
        <div className={styles.mastActions}>
          <button
            className={`${styles.mastBtn} ${styles.mastBtnDanger}`}
            disabled={!activeSelected.length}
            onClick={() => void issue("Print", true)}
            title="Disable existing barcodes for the selected staff and reissue new cards"
            type="button"
          >
            <ShieldOff size={15} />Reissue Lost Card
          </button>
          <button
            className={`${styles.mastBtn} ${styles.mastBtnGhost}`}
            disabled={!selected.length}
            onClick={() => void issue("PDF")}
            title="Generate a PDF batch and save it in the issue history"
            type="button"
          >
            <Download size={15} />Generate PDF
          </button>
          <button
            className={`${styles.mastBtn} ${styles.mastBtnAccent}`}
            disabled={!selected.length}
            onClick={() => void issue("Print")}
            title="Issue cards, activate scan codes and open the print dialog"
            type="button"
          >
            <Printer size={15} />Issue &amp; Print
          </button>
        </div>
      </header>

      {/* ---------------- metric tiles ---------------- */}
      <section className={`${styles.metrics} no-print`} aria-label="Staff ID card summary">
        {metricTiles.map((tile, index) => (
          <article className={`${styles.metric} ${tile.tone}`} key={tile.label} style={{ "--i": index } as CSSProperties}>
            <div className={styles.metricTop}>
              <span className={styles.metricIcon}>{tile.icon}</span>
              <span className={styles.metricLabel}>{tile.label}</span>
            </div>
            <div className={styles.metricBody}>
              <strong>{tile.value}</strong>
              <span>{tile.detail}</span>
            </div>
            <span className={styles.metricBar} aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, tile.bar))}%` }} /></span>
          </article>
        ))}
      </section>

      {/* ---------------- tabs + workflow ---------------- */}
      <div className={`${styles.toolbar} no-print`}>
        <div className={styles.tabs} role="tablist" aria-label="Staff ID card views">
          <button
            aria-selected={tab === "cards"}
            className={tab === "cards" ? `${styles.tab} ${styles.tabActive}` : styles.tab}
            onClick={() => setTab("cards")}
            role="tab"
            type="button"
          >
            <IdCard size={15} />Cards<span className={styles.tabCount}>{selected.length}</span>
          </button>
          <button
            aria-selected={tab === "history"}
            className={tab === "history" ? `${styles.tab} ${styles.tabActive}` : styles.tab}
            onClick={() => setTab("history")}
            role="tab"
            type="button"
          >
            <History size={15} />Issue History<span className={styles.tabCount}>{data.history.length}</span>
          </button>
        </div>
        {tab === "cards" ? (
          <div className={styles.steps} aria-label="Printing workflow">
            <span className={step === 1 ? `${styles.step} ${styles.stepActive}` : `${styles.step} ${styles.stepDone}`}><i>1</i>Configure &amp; filter</span>
            <b aria-hidden="true" />
            <span className={step === 2 ? `${styles.step} ${styles.stepActive}` : styles.step}><i>2</i>Select staff</span>
            <b aria-hidden="true" />
            <span className={styles.step}><i>3</i>Issue &amp; print</span>
          </div>
        ) : (
          <span className={styles.trailNote}><History size={13} /> Audit trail · {data.history.length} batch{data.history.length === 1 ? "" : "es"} logged</span>
        )}
      </div>

      {/* ---------------- notices ---------------- */}
      {error ? (
        <div className={`${styles.notice} ${styles.noticeBad} no-print`} role="alert">
          <AlertTriangle size={16} /><span>{error}</span>
          <button aria-label="Dismiss error" className={styles.noticeX} onClick={() => setError("")} type="button">×</button>
        </div>
      ) : null}
      {setupError ? (
        <div className={`${styles.notice} ${styles.noticeBad} no-print`} role="alert">
          <AlertTriangle size={16} /><span>{setupError}</span>
          <button aria-label="Dismiss setup error" className={styles.noticeX} onClick={() => setSetupError("")} type="button">×</button>
        </div>
      ) : null}
      {notice ? (
        <div className={`${styles.notice} ${styles.noticeOk} no-print`} role="status">
          <CheckCircle2 size={16} /><span>{notice}</span>
          <button aria-label="Dismiss message" className={styles.noticeX} onClick={() => setNotice("")} type="button">×</button>
        </div>
      ) : null}

      {tab === "history" ? (
        <article className={`${styles.historyCard} no-print`}>
          <div className={styles.cardHead}>
            <div>
              <span className={styles.kicker}>Audit trail</span>
              <h2>Card issue history</h2>
              <p>Previous print and reissue batches, kept for verification.</p>
            </div>
            <button className={styles.ghostBtn} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={14} />{loading ? "Loading…" : "Refresh"}
            </button>
          </div>
          <div className={styles.tableScroll}>
            <div className={`${styles.table} ${styles.historyTable}`}>
              <div className={`${styles.tableRow} ${styles.tableHead}`}>
                <span>Printed</span><span>Template</span><span>Output</span><span>Cards</span><span>Active</span><span>Revoked</span><span>Printed by</span>
              </div>
              {data.history.map((row) => {
                const stamp = splitStamp(row.printedAt);
                return (
                  <div className={`${styles.tableRow} ${styles.historyRow}`} key={row.id}>
                    <span className={styles.dateCell}><strong>{stamp.date}</strong>{stamp.time ? <small>{stamp.time}</small> : null}</span>
                    <span className={styles.templateCell} title={`${row.templateName} · ${row.printLayout}`}><strong>{row.templateName}</strong><small>{row.printLayout}</small></span>
                    <span><em className={`${styles.outputChip} ${row.outputType === "PDF" ? styles.outputPdf : styles.outputPrint}`}>{row.outputType}</em></span>
                    <span className={styles.numCell}>{row.cardCount}</span>
                    <span className={styles.numCell}><em className={Number(row.activeCards) ? styles.countActive : styles.countZero}>{row.activeCards}</em></span>
                    <span className={styles.numCell}><em className={Number(row.revokedCards) ? styles.countRevoked : styles.countZero}>{row.revokedCards}</em></span>
                    <span className={styles.byCell}>{row.printedBy}</span>
                  </div>
                );
              })}
              {!data.history.length ? (
                <div className={styles.emptyRows}>
                  <History size={24} />
                  <strong>No card batches have been issued yet</strong>
                  <span>Issued and reissued cards will be logged here with their audit details.</span>
                </div>
              ) : null}
            </div>
          </div>
        </article>
      ) : (
        <>
          {/* ---------------- setup ---------------- */}
          <article className={`${styles.setupCard} no-print`}>
            <div className={styles.setupHead}>
              <div className={styles.setupTitle}>
                <span className={styles.setupIcon}><SlidersHorizontal size={18} /></span>
                <div>
                  <span className={styles.kicker}>Print configuration</span>
                  <h2>Staff Card Setup</h2>
                  <p>Filter the staff directory, then define the template, print layout, school name and validity printed on every card.</p>
                </div>
              </div>
              <span className={styles.selectedPill}><BadgeCheck size={13} />{selected.length} selected</span>
            </div>

            <div className={styles.setupSection}>
              <div className={styles.sectionLabel}><span className={styles.kicker}>Filters</span><strong>Find staff</strong></div>
              <div className={styles.filterGrid}>
                <label className={`${styles.field} ${styles.searchField}`}>
                  <span>Find Staff</span>
                  <div className={styles.searchWrap}>
                    <Search size={15} />
                    <input placeholder="Name, employee ID, designation…" value={query} onChange={(event) => setQuery(event.target.value)} />
                  </div>
                </label>
                {(["campus", "department", "status"] as const).map((key) => (
                  <label className={styles.field} key={key}>
                    <span>{key[0].toUpperCase() + key.slice(1)}</span>
                    <select value={filters[key]} onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}>
                      <option>All</option>
                      {options(key).map((value) => <option key={value}>{value}</option>)}
                    </select>
                  </label>
                ))}
                <button className={`${styles.ghostBtn} ${styles.refreshBtn}`} disabled={loading} onClick={() => void load()} type="button">
                  <RefreshCw className={loading ? styles.spin : undefined} size={14} />{loading ? "Loading…" : "Refresh"}
                </button>
              </div>
            </div>

            <div className={styles.setupDivider} />

            <div className={styles.setupSection}>
              <div className={styles.sectionLabel}><span className={styles.kicker}>Setup</span><strong>Template &amp; validity</strong></div>
              <div className={styles.settingsGrid}>
                <label className={styles.field}>
                  <span>Template</span>
                  <select value={settings.template} onChange={(event) => setSettings({ ...settings, template: event.target.value, layout: event.target.value === "Custom" && designLayout.canvasHeight > designLayout.canvasWidth ? "A4 - 6 cards" : "A4 - 8 cards" })}>
                    <option>Classic</option><option>Executive</option><option>Custom</option>
                  </select>
                </label>
                <label className={styles.field}>
                  <span>Print Layout</span>
                  <select value={settings.layout} onChange={(event) => setSettings({ ...settings, layout: event.target.value })}>
                    {settings.template === "Custom" && designLayout.canvasHeight > designLayout.canvasWidth ? <option>A4 - 6 cards</option> : <option>A4 - 8 cards</option>}
                    <option>Single Card</option>
                  </select>
                </label>
                <label className={styles.field}>
                  <span>School Name</span>
                  <input value={settings.school} onChange={(event) => setSettings({ ...settings, school: event.target.value })} />
                </label>
                <label className={styles.field}>
                  <span>Valid From</span>
                  <input type="date" value={settings.validFrom} onChange={(event) => setSettings({ ...settings, validFrom: event.target.value })} />
                </label>
                <label className={styles.field}>
                  <span>Valid Until</span>
                  <input type="date" value={settings.validUntil} onChange={(event) => setSettings({ ...settings, validUntil: event.target.value })} />
                </label>
              </div>
            </div>

            <div className={styles.saveRow}>
              <span className={`${styles.saveState} ${setupDirty && !setupLoading ? styles.saveDirty : ""}`}>
                <i className={styles.dot} />{saveHint}
              </span>
              <button
                className={styles.saveBtn}
                disabled={setupLoading || setupSaving || !setupDirty || (settings.template === "Custom" && (!designId || designDirty))}
                onClick={() => void saveSetup()}
                type="button"
              >
                <Save size={15} />{setupSaving ? "Saving…" : setupDirty ? "Save Setup" : "Saved"}
              </button>
            </div>

            {settings.template === "Custom" ? (
              <div className={styles.designerWrap}>
                <CardDesignEditor
                  cardType="staff" designs={designs} selectedId={designId} name={designName} campus={designCampus} campuses={campuses}
                  layout={designLayout} frontAssetId={frontAssetId} backAssetId={backAssetId}
                  settings={{ school: settings.school, session: "Academic Department", expiry: settings.validUntil }} canManage={canManageDesigns}
                  busy={designBusy} dirty={designDirty} error={designError} onSelect={selectDesign}
                  onName={(value) => { setDesignName(value); setDesignDirty(true); }}
                  onCampus={(value) => { setDesignCampus(value); setDesignDirty(true); }}
                  onLayout={(value) => { setDesignLayout(value); setDesignDirty(true); }}
                  onUpload={(file) => void uploadDesignImage(file)} onUploadBack={(file) => void uploadDesignImage(file, "back")}
                  onRemoveImage={() => { setFrontAssetId(null); setDesignDirty(true); }} onRemoveBack={() => { setBackAssetId(null); setDesignDirty(true); }}
                  onSave={() => void saveDesign()} onNew={() => selectDesign("")}
                  onImportHtml={(file) => void importDesignHtml(file)} onDownloadTemplate={() => downloadHtml(cardHtmlTemplate(designCampus || "Main Campus", "staff"), "staff-card-design-template.html")}
                  onExportHtml={() => void exportDesignHtml()}
                />
              </div>
            ) : null}
          </article>

          {/* ---------------- callouts ---------------- */}
          <div className={`${styles.callouts} no-print`}>
            <div className={`${styles.callout} ${styles.calloutInfo}`}>
              <span className={styles.calloutIcon}><ShieldOff size={17} /></span>
              <div>
                <strong>Unique scan codes for staff attendance</strong>
                <span>Issue a card, then scan its QR code or barcode on the Barcode Attendance screen to record arrival or departure.</span>
              </div>
            </div>
            {warnings.length ? (
              <div className={`${styles.callout} ${styles.calloutWarn}`} role="status">
                <span className={styles.calloutIcon}><AlertTriangle size={17} /></span>
                <div>
                  <strong>{warnings.length} selected card(s) have no photo</strong>
                  <span>Initials will be printed as a placeholder. Add staff photos for official cards.</span>
                </div>
              </div>
            ) : null}
          </div>

          {/* ---------------- directory + preview studio ---------------- */}
          <div className={styles.workspace}>
            <article className={`${styles.selectCard} no-print`}>
              <div className={styles.cardHead}>
                <div>
                  <span className={styles.kicker}>Directory</span>
                  <h2>Select Staff <span className={styles.countBadge}>{visible.length}</span></h2>
                  <p>{visible.length} matching record(s){selected.length ? ` · ${selected.length} selected` : ""}</p>
                </div>
                <button className={styles.ghostBtn} disabled={!visible.length} onClick={selectVisible} type="button">
                  {allVisibleSelected ? "Clear Visible" : "Select Visible"}
                </button>
              </div>
              <div className={styles.tableScroll}>
                <div className={`${styles.table} ${styles.staffTable}`}>
                  <div className={`${styles.tableRow} ${styles.tableHead}`}>
                    <span /><span>Staff Member</span><span>Department</span><span>Status</span><span>Card</span>
                  </div>
                  {visible.map((member) => {
                    const isSelected = selected.includes(member.id);
                    return (
                      <div
                        aria-selected={isSelected}
                        className={`${styles.tableRow} ${styles.staffRow} ${isSelected ? styles.rowSelected : ""}`}
                        key={member.id}
                        onClick={() => toggle(member.id)}
                        role="row"
                      >
                        <span className={styles.checkCell} onClick={(event) => event.stopPropagation()}>
                          <input
                            aria-label={`Select ${member.name}`}
                            checked={isSelected}
                            onChange={() => toggle(member.id)}
                            type="checkbox"
                          />
                        </span>
                        <span className={styles.personCell}>
                          <i className={styles.avatar}>
                            {member.photo ? <Image alt="" height={38} src={member.photo} unoptimized width={38} /> : initials(member.name)}
                          </i>
                          <span>
                            <strong>{member.name}</strong>
                            <small>{member.employeeId} · {member.designation}</small>
                          </span>
                        </span>
                        <span className={styles.deptCell}>{member.department}<small>{member.campus}</small></span>
                        <span><em className={statusClass(member.status)}>{member.status}</em></span>
                        <span>{member.activeCard ? <em className={styles.activeChip}>Active</em> : <small className={styles.notIssued}>Not issued</small>}</span>
                      </div>
                    );
                  })}
                  {!visible.length && !loading ? (
                    <div className={styles.emptyRows}>
                      <Search size={24} />
                      <strong>No staff match these filters</strong>
                      <span>Adjust the search or filters above to widen the list.</span>
                    </div>
                  ) : null}
                  {!visible.length && loading ? (
                    <div className={styles.emptyRows}>
                      <RefreshCw className={styles.spin} size={24} />
                      <strong>Loading staff records…</strong>
                    </div>
                  ) : null}
                </div>
              </div>
            </article>

            <article className={styles.previewPanel}>
              <div className={`${styles.previewHead} no-print`}>
                <div>
                  <span className={styles.kicker}>Card studio</span>
                  <h2>Card Preview</h2>
                  <p>{!chosen.length
                    ? "Selected staff appear here with their photo, department and saved scan codes."
                    : chosen.some((member) => !member.activeCardId)
                      ? "Saved barcodes are shown below. Issue each card to activate scanning; QR codes are previews until issue."
                      : "Saved QR and barcode codes for each staff member."}</p>
                </div>
                <span className={styles.validityPill}><CalendarRange size={14} />Valid until {settings.validUntil}</span>
              </div>

              <div className={styles.cardStack}>
                {chosen.length ? chosen.slice(0, 8).map((member) => (
                  settings.template === "Custom" ? (
                    <CustomCardCanvas
                      cardType="staff"
                      design={{ layout: designLayout, frontAssetId }}
                      key={member.id}
                      person={{ name: member.name, photo: member.photo, admissionNo: member.employeeId, className: member.designation, section: "", campus: member.campus }}
                      settings={{ school: settings.school, session: member.department, expiry: settings.validUntil }}
                      qrDataUrl={issuedQr[member.id]}
                      qrPayload={member.activeCardId ? `EFSTAFF:${member.activeCardId}` : undefined}
                      barcodeDataUrl={issuedBarcode[member.id] || (member.barcodeCode ? barcodeImage(member.barcodeCode) : undefined)}
                    />
                  ) : (
                    <StaffCard
                      barcodeDataUrl={issuedBarcode[member.id] || (member.barcodeCode ? barcodeImage(member.barcodeCode) : undefined)}
                      key={member.id}
                      member={member}
                      qrDataUrl={issuedQr[member.id]}
                      settings={settings}
                    />
                  )
                )) : (
                  <div className={`${styles.previewEmpty} no-print`}>
                    <span className={styles.emptyArt} aria-hidden="true"><i /><i /><span><IdCard size={26} /></span></span>
                    <strong>Select staff to preview cards</strong>
                    <span>Pick one or more people from the directory list, then review their card before issuing.</span>
                    <div className={styles.emptyHints}>
                      <span><b>1</b>Choose staff</span>
                      <span><b>2</b>Check details</span>
                      <span><b>3</b>Issue &amp; print</span>
                    </div>
                  </div>
                )}
              </div>

              {chosen.length ? (
                <div className={`${styles.savedList} no-print`}>
                  <div className={styles.savedHead}>
                    <span>Saved scan codes</span>
                    <small>{chosen.length} card{chosen.length === 1 ? "" : "s"}</small>
                  </div>
                  {chosen.slice(0, 8).map((member) => (
                    <div className={styles.savedRow} key={member.id}>
                      <strong>{member.name}</strong>
                      <code>{member.barcodeCode || "Code not generated"}</code>
                      <span className={member.activeCard ? styles.savedActive : styles.savedPending}>{member.activeCard ? "Active card" : "Issue card to activate"}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {settings.template === "Custom" && backAssetId && chosen.length ? (
                <div className={`${styles.backPages} custom-card-back-pages`}>
                  <h3 className="no-print">Back side</h3>
                  {chosen.slice(0, 8).map((member) => (
                    <svg
                      aria-label={`Back of ${member.name} card`}
                      className={`custom-card-canvas ${designLayout.canvasHeight > designLayout.canvasWidth ? "is-portrait" : ""}`}
                      key={member.id}
                      role="img"
                      viewBox={`0 0 ${designLayout.canvasWidth} ${designLayout.canvasHeight}`}
                    >
                      <image href={`/api/student-id-card-designs?asset=${encodeURIComponent(backAssetId)}`} width={designLayout.canvasWidth} height={designLayout.canvasHeight} />
                    </svg>
                  ))}
                </div>
              ) : null}

              {chosen.length > 8 ? <p className={`${styles.previewOverflow} no-print`}>+ {chosen.length - 8} more selected card(s) will be included in the output.</p> : null}
            </article>
          </div>
        </>
      )}
    </section>
  );
}
