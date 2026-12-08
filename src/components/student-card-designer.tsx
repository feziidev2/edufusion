"use client";
import { useEffect, useId, useRef, useState } from "react";
import QRCode from "qrcode";
import { CARD_FIELDS, MAX_CARD_IMAGE_BYTES, cardFieldText, type CardDesignLayout, type CardField } from "@/lib/student-card-design";
import { MAX_CARD_HTML_BYTES } from "@/lib/student-card-design-html";
import { FabricCardCanvas } from "@/components/fabric-card-canvas";

export type SavedCardDesign = {
  id: string;
  name: string;
  campus: string;
  layout: CardDesignLayout;
  frontAssetId: string | null;
  backAssetId: string | null;
  createdBy: string;
  updatedAt: string;
};
export type CardPerson = { name: string; photo: string; admissionNo: string; className: string; section: string; campus: string };
export type CardPrintSettings = { school: string; session: string; expiry: string };

const labels: Record<CardField, string> = {
  school: "School name", name: "Student name", admission: "Admission no.", className: "Class / section", campus: "Campus", session: "Session", expiry: "Expiry", photo: "Photo", qr: "QR code",
};
const staffLabels: Record<CardField, string> = {
  school: "School name", name: "Staff name", admission: "Employee ID", className: "Designation", campus: "Campus", session: "Department", expiry: "Expiry", photo: "Photo", qr: "QR code",
};
const sample: CardPerson = { name: "Student Name", photo: "", admissionNo: "EF-2026-0001", className: "Grade 1", section: "A", campus: "Main Campus" };
const imageUrl = (id: string | null) => id ? `/api/student-id-card-designs?asset=${encodeURIComponent(id)}` : "";

export function CustomCardCanvas({ design, person = sample, settings, qrDataUrl, qrPayload, barcodeDataUrl, editable = false, onChange, cardType = "student" }: {
  design: { layout: CardDesignLayout; frontAssetId: string | null };
  person?: CardPerson;
  settings: CardPrintSettings;
  qrDataUrl?: string;
  qrPayload?: string;
  barcodeDataUrl?: string;
  editable?: boolean;
  onChange?: (layout: CardDesignLayout) => void;
  cardType?: "student" | "staff";
}) {
  const [previewQr, setPreviewQr] = useState("");
  const [photoFailed, setPhotoFailed] = useState(false);
  const dragging = useRef<CardField | null>(null);
  const photoClipId = useId().replace(/:/g, "");
  const canvasWidth = design.layout.canvasWidth;
  const canvasHeight = design.layout.canvasHeight;
  useEffect(() => {
    if (qrDataUrl) return;
    QRCode.toDataURL(qrPayload || (cardType === "staff" ? `EFSTAFF:PREVIEW:${person.admissionNo}` : "EFCARD:PREVIEW"), { width: 180, margin: 0 }).then(setPreviewQr).catch(() => setPreviewQr(""));
  }, [qrDataUrl, qrPayload, cardType, person.admissionNo]);
  const values: Record<Exclude<CardField, "photo" | "qr">, string> = {
    school: settings.school, name: person.name, admission: `${cardType === "staff" ? "Employee ID" : "Admission"}: ${person.admissionNo}`,
    className: cardType === "staff" ? person.className : `${person.className} / ${person.section}`, campus: person.campus,
    session: settings.session, expiry: `Valid until ${settings.expiry}`,
  };
  const updatePosition = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging.current || !onChange) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(canvasWidth, Math.round((event.clientX - rect.left) * canvasWidth / rect.width)));
    const y = Math.max(0, Math.min(canvasHeight, Math.round((event.clientY - rect.top) * canvasHeight / rect.height)));
    const key = dragging.current;
    onChange({ ...design.layout, fields: { ...design.layout.fields, [key]: { ...design.layout.fields[key], x, y } } });
  };
  return (
    <svg className={`custom-card-canvas ${canvasHeight > canvasWidth ? "is-portrait" : ""} ${editable ? "is-editable" : ""}`} viewBox={`0 0 ${canvasWidth} ${canvasHeight}`} role="img" aria-label={`Custom ID card for ${person.name}`}
      onPointerMove={updatePosition} onPointerUp={() => { dragging.current = null; }} onPointerCancel={() => { dragging.current = null; }}>
      <rect width={canvasWidth} height={canvasHeight} fill={design.layout.backgroundColor} />
      {design.frontAssetId ? (
        <image href={imageUrl(design.frontAssetId)} x="0" y="0" width={canvasWidth} height={canvasHeight} preserveAspectRatio="xMidYMid meet" />
      ) : <rect width={canvasWidth} height="118" fill={design.layout.accentColor} />}
      {CARD_FIELDS.map((key) => {
        const field = design.layout.fields[key];
        if (!field.visible) return null;
        const props = editable ? { onPointerDown: (event: React.PointerEvent<SVGGElement>) => { dragging.current = key; event.currentTarget.setPointerCapture(event.pointerId); } } : {};
        if (key === "photo") return (
          <g key={key} {...props} className="custom-card-field">
            {design.layout.photoShape === "circle" ? <><defs><clipPath id={photoClipId}><circle cx={field.x + field.size / 2} cy={field.y + field.size / 2} r={field.size / 2} /></clipPath></defs><circle cx={field.x + field.size / 2} cy={field.y + field.size / 2} r={field.size / 2} fill="#e7eff1" /></>
              : <rect x={field.x} y={field.y} width={field.size} height={field.size * 1.2} rx="14" fill="#e7eff1" stroke="#fff" strokeWidth="6" />}
            {person.photo && !photoFailed ? <image href={person.photo} onError={() => setPhotoFailed(true)} x={field.x + (design.layout.photoShape === "circle" ? 0 : 3)} y={field.y + (design.layout.photoShape === "circle" ? 0 : 3)} width={field.size - (design.layout.photoShape === "circle" ? 0 : 6)} height={design.layout.photoShape === "circle" ? field.size : field.size * 1.2 - 6} preserveAspectRatio="xMidYMid slice" clipPath={design.layout.photoShape === "circle" ? `url(#${photoClipId})` : undefined} />
              : <text x={field.x + 30} y={field.y + field.size * .65} fontSize="52" fill="#667e8b" fontWeight="700">{person.name.slice(0, 2).toUpperCase()}</text>}
          </g>
        );
        if (key === "qr") return (
          <g key={key} {...props} className="custom-card-field">
            <rect x={field.x - 5} y={field.y - 5} width={field.size + 10} height={field.size + 10} rx="5" fill="#fff" />
            {(qrDataUrl || previewQr) ? <image href={qrDataUrl || previewQr} x={field.x} y={field.y} width={field.size} height={field.size} /> : null}
          </g>
        );
        return (
          <g key={key} {...props} className="custom-card-field">
            <text x={field.x} y={cardType === "staff" && key === "expiry" ? Math.min(field.y, canvasHeight - 90) : field.y} fontSize={field.size} fontWeight={key === "school" || key === "name" ? "700" : "500"}
              fill={key === "school" && !design.frontAssetId ? "#ffffff" : design.layout.textColor}>
              {cardFieldText(values[key], field, canvasWidth)}
            </text>
          </g>
        );
      })}
      {cardType === "staff" && !design.layout.fields.qr.visible && (qrDataUrl || previewQr) ? <g><rect x={canvasWidth - 126} y={canvasHeight - 126} width="116" height="116" fill="#fff" /><image href={qrDataUrl || previewQr} x={canvasWidth - 122} y={canvasHeight - 122} width="108" height="108" /></g> : null}
      {cardType === "staff" && barcodeDataUrl ? <g><rect x="18" y={canvasHeight - 75} width="410" height="65" rx="5" fill="#fff" /><image href={barcodeDataUrl} x="26" y={canvasHeight - 69} width="394" height="53" /></g> : null}
      {editable ? <rect width={canvasWidth} height={canvasHeight} fill="none" stroke="#0b8f86" strokeWidth="3" /> : null}
    </svg>
  );
}

export function CardDesignEditor({ designs, selectedId, name, campus, campuses, layout, frontAssetId, backAssetId, settings, canManage, busy, dirty, error, onSelect, onName, onCampus, onLayout, onUpload, onUploadBack, onRemoveImage, onRemoveBack, onImportHtml, onDownloadTemplate, onExportHtml, onSave, onNew, cardType = "student" }: {
  designs: SavedCardDesign[]; selectedId: string; name: string; campus: string; campuses: string[];
  layout: CardDesignLayout; frontAssetId: string | null; backAssetId: string | null; settings: CardPrintSettings;
  canManage: boolean; busy: boolean; dirty: boolean; error: string;
  onSelect: (id: string) => void; onName: (value: string) => void; onCampus: (value: string) => void;
  onLayout: (value: CardDesignLayout) => void; onUpload: (file: File) => void; onUploadBack: (file: File) => void; onRemoveImage: () => void; onRemoveBack: () => void;
  onImportHtml: (file: File) => void; onDownloadTemplate: () => void; onExportHtml: () => void;
  onSave: () => void; onNew: () => void;
  cardType?: "student" | "staff";
}) {
  const [activeField, setActiveField] = useState<CardField>("name");
  const [fileError, setFileError] = useState("");
  const updateField = (patch: Partial<CardDesignLayout["fields"][CardField]>) =>
    onLayout({ ...layout, fields: { ...layout.fields, [activeField]: { ...layout.fields[activeField], ...patch } } });
  return (
    <section className="card-design-editor" aria-label="Custom card designer">
      <div className="card-design-intro"><div><strong>Custom card designer</strong><p>Edit the card on the Fabric.js canvas. Select and drag a field, or use its handles to resize it. Save the design before printing.</p></div><span>{layout.canvasHeight > layout.canvasWidth ? "54 × 85.6 mm" : "85.6 × 54 mm"}</span></div>
      <div className="card-design-toolbar">
        <label><span>Saved designs</span><select value={selectedId} onChange={(event) => onSelect(event.target.value)}><option value="">New design</option>{designs.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.campus}</option>)}</select></label>
        <button type="button" className="btn secondary" disabled={!canManage || busy} onClick={onNew}>New design</button>
        <label><span>Design name</span><input value={name} maxLength={100} disabled={!canManage} onChange={(event) => onName(event.target.value)} placeholder="e.g. Main Campus Blue" /></label>
        <label><span>Campus</span><select value={campus} disabled={!canManage} onChange={(event) => onCampus(event.target.value)}>{campuses.map((item) => <option value={item} key={item}>{item}</option>)}</select></label>
      </div>
      <div className="card-html-panel">
        <div><strong>HTML design file</strong><p>Upload our editable template or an HTML/CSS design with one front .id-card and an optional back .id-card. Imported artwork appears in the preview; adjust live fields before saving.</p></div>
        <label className="card-html-upload"><span>Upload HTML design</span>
          <input type="file" accept=".html,.htm,text/html" disabled={!canManage || busy}
            onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; event.target.value = ""; if (file.size > MAX_CARD_HTML_BYTES) { setFileError("HTML file must be 29 MB or smaller."); return; } setFileError(""); onImportHtml(file); }} />
        </label>
        <button type="button" className="btn secondary" onClick={onDownloadTemplate}>Download HTML template</button>
        <button type="button" className="btn secondary" disabled={busy} onClick={onExportHtml}>Export current HTML</button>
        {(fileError || error) ? <p className="card-design-error" role="alert">{fileError || error}</p> : null}
      </div>
      <div className="card-designer-grid">
        <div className="card-design-stage">
          <FabricCardCanvas layout={layout} frontAssetId={frontAssetId} settings={settings} campus={campus} editable={canManage} onChange={onLayout} onSelect={setActiveField} cardType={cardType} />
          <p>Select a field to edit it. Drag to move, or resize with the corner handles. The print preview uses the saved layout.</p>
          {backAssetId ? <div className="card-design-back"><strong>Back side artwork</strong><svg className={`custom-card-canvas ${layout.canvasHeight > layout.canvasWidth ? "is-portrait" : ""}`} viewBox={`0 0 ${layout.canvasWidth} ${layout.canvasHeight}`} role="img" aria-label="Card back side"><image href={imageUrl(backAssetId)} width={layout.canvasWidth} height={layout.canvasHeight} /></svg><small>Review any sample text in the original HTML before printing.</small></div> : null}
        </div>
        <div className="card-design-controls">
          <div className="card-design-colors">
            <label>Background <input type="color" value={layout.backgroundColor} disabled={!canManage} onChange={(event) => onLayout({ ...layout, backgroundColor: event.target.value })} /></label>
            <label>Accent <input type="color" value={layout.accentColor} disabled={!canManage} onChange={(event) => onLayout({ ...layout, accentColor: event.target.value })} /></label>
            <label>Text <input type="color" value={layout.textColor} disabled={!canManage} onChange={(event) => onLayout({ ...layout, textColor: event.target.value })} /></label>
          </div>
          <label className="card-design-upload"><span>Background image (PNG/JPG, max 21 MB)</span><input type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={!canManage || busy} onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; event.target.value = ""; if (file.size > MAX_CARD_IMAGE_BYTES) { setFileError("Image must be 21 MB or smaller."); return; } setFileError(""); onUpload(file); }} /></label>
          {frontAssetId ? <button type="button" className="card-design-remove" disabled={!canManage} onClick={onRemoveImage}>Remove background image</button> : null}
          <label className="card-design-upload"><span>Back image (PNG/JPG, optional)</span><input type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={!canManage || busy} onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; event.target.value = ""; if (file.size > MAX_CARD_IMAGE_BYTES) { setFileError("Image must be 21 MB or smaller."); return; } setFileError(""); onUploadBack(file); }} /></label>
          {backAssetId ? <button type="button" className="card-design-remove" disabled={!canManage} onClick={onRemoveBack}>Remove back image</button> : null}
          <label>Field <select value={activeField} onChange={(event) => setActiveField(event.target.value as CardField)}>{CARD_FIELDS.map((field) => <option key={field} value={field}>{(cardType === "staff" ? staffLabels : labels)[field]}</option>)}</select></label>
          {activeField === "photo" ? <label>Photo shape <select value={layout.photoShape} disabled={!canManage} onChange={(event) => onLayout({ ...layout, photoShape: event.target.value === "circle" ? "circle" : "rect" })}><option value="rect">Rectangle</option><option value="circle">Circle</option></select></label> : null}
          <label className="card-design-check"><input type="checkbox" checked={layout.fields[activeField].visible} disabled={!canManage} onChange={(event) => updateField({ visible: event.target.checked })} /> Show {(cardType === "staff" ? staffLabels : labels)[activeField]}</label>
          <label>Horizontal <input type="range" min="0" max={layout.canvasWidth} value={layout.fields[activeField].x} disabled={!canManage} onChange={(event) => updateField({ x: Number(event.target.value) })} /></label>
          <label>Vertical <input type="range" min="0" max={layout.canvasHeight} value={layout.fields[activeField].y} disabled={!canManage} onChange={(event) => updateField({ y: Number(event.target.value) })} /></label>
          <label>Size <input type="range" min="14" max={activeField === "photo" || activeField === "qr" ? "300" : "72"} value={layout.fields[activeField].size} disabled={!canManage} onChange={(event) => updateField({ size: Number(event.target.value) })} /></label>
          <button type="button" className="btn primary card-design-save" disabled={!canManage || busy || !name.trim() || !campus} onClick={onSave}>{busy ? "Saving..." : dirty ? "Save design" : "Saved"}</button>
          {!canManage ? <small>Only an Admin / Principal can edit designs.</small> : null}
        </div>
      </div>
    </section>
  );
}
