"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { GraduationCap, Landmark } from "lucide-react";
import { formatCardDate } from "@/lib/format";

export type CustomDesignData = {
  headerBg?: string;
  headerText?: string;
  accentColor?: string;
  bodyBg?: string;
  fontFamily?: string;
  showQr?: boolean;
  showSchoolLogo?: boolean;
  layout?: string;
  headerHtml?: string;
  bodyHtml?: string;
  footerHtml?: string;
};

export type IdCardSettings = {
  school: string;
  session: string;
  issueDate: string;
  validUntil: string;
  principal: string;
  design?: string;
  customDesign?: CustomDesignData | null;
};

export type IdCardStudent = {
  name: string;
  id: string;
  grade: string;
  section: string;
  gender?: string;
  status?: string;
  father?: string;
  photoUrl?: string;
};

const initialsOf = (name: string) =>
  name.split(" ").filter(Boolean).map((part) => part[0]).join("").toUpperCase().slice(0, 2) || "EF";

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between border-b border-slate-100 py-1.5 text-sm">
      <span className="text-slate-500">{label}</span>
      <span className="font-semibold text-slate-800">{value}</span>
    </div>
  );
}

export default function SchoolIdCard({ student, settings, qrDataUrl }: { student: IdCardStudent; settings: IdCardSettings; qrDataUrl?: string }) {
  const [generatedQr, setGeneratedQr] = useState("");
  const [photoFailed, setPhotoFailed] = useState(false);

  useEffect(() => {
    if (qrDataUrl) return;
    // Preview QR values are random opaque tokens. Real issued cards receive a
    // server-generated credential ID; no CNIC, health or personal data is encoded.
    const payload = `EFCARD:PREVIEW:${crypto.randomUUID()}`;
    QRCode.toDataURL(payload, { width: 224, margin: 1, errorCorrectionLevel: "H", color: { dark: "#0f172a", light: "#ffffff" } })
      .then(setGeneratedQr)
      .catch(() => setGeneratedQr(""));
  }, [qrDataUrl]);

  const qr = qrDataUrl || generatedQr;
  const photoSrc = student.photoUrl?.trim() ?? "";
  const custom = settings.customDesign;
  const accent = settings.design?.toLowerCase() ?? "classic";

  const customStyle: React.CSSProperties = custom ? {
    ...(custom.headerBg ? { '--card-header-bg': custom.headerBg } as React.CSSProperties : {}),
    ...(custom.accentColor ? { '--card-accent': custom.accentColor } as React.CSSProperties : {}),
    ...(custom.bodyBg ? { '--card-body-bg': custom.bodyBg } as React.CSSProperties : {}),
    ...(custom.headerText ? { '--card-header-text': custom.headerText } as React.CSSProperties : {}),
    fontFamily: custom.fontFamily || undefined,
  } : {};

  if (custom) {
    return (
      <div
        className="id-card-pretty id-card-custom"
        style={customStyle}
        dangerouslySetInnerHTML={{
          __html: `
            ${custom.headerHtml || `<div class="custom-header" style="background:${custom.headerBg || '#2563eb'};color:${custom.headerText || '#fff'};padding:24px 32px;display:flex;align-items:center;gap:16px">
              ${custom.showSchoolLogo !== false ? '<div style="width:48px;height:48px;border-radius:12px;background:rgba(255,255,255,0.2);display:flex;align-items:center;justify-content:center"><svg width="28" height="28" fill="currentColor" viewBox="0 0 24 24"><path d="M12 3L1 9l4 2.18v6L12 21l7-3.82v-6l2-1.09V17h2V9L12 3zm6.82 6L12 12.72 5.18 9 12 5.28 18.82 9zM17 15.99l-5 2.73-5-2.73v-3.72L12 15l5-2.73v3.72z"/></svg></div>' : ''}
              <div>
                <div style="font-size:20px;font-weight:800">${settings.school}</div>
                <div style="font-size:11px;opacity:0.85">Student ID Card</div>
              </div>
            </div>`}
            ${custom.bodyHtml || `<div style="padding:24px 32px;display:flex;gap:32px">
              <div style="text-align:center">
                <div style="width:120px;height:120px;border-radius:16px;border:3px solid ${custom.accentColor || '#2563eb'};overflow:hidden;background:#f1f5f9;margin:0 auto 8px;display:flex;align-items:center;justify-content:center;font-size:36px;font-weight:700;color:#64748b">${initialsOf(student.name)}</div>
                <div style="font-size:18px;font-weight:700;color:#0f172a">${student.name}</div>
                <div style="font-size:13px;font-weight:600;color:${custom.accentColor || '#2563eb'}">ID: ${student.id}</div>
              </div>
              <div style="flex:1;font-size:13px;line-height:2">
                <div style="display:flex;justify-content:space-between;border-bottom:1px solid #f1f5f9"><span style="color:#64748b">Class</span><span style="font-weight:600">${student.grade}</span></div>
                <div style="display:flex;justify-content:space-between;border-bottom:1px solid #f1f5f9"><span style="color:#64748b">Section</span><span style="font-weight:600">${student.section}</span></div>
                <div style="display:flex;justify-content:space-between;border-bottom:1px solid #f1f5f9"><span style="color:#64748b">Guardian</span><span style="font-weight:600">${student.father || '—'}</span></div>
                <div style="display:flex;justify-content:space-between;border-bottom:1px solid #f1f5f9"><span style="color:#64748b">Status</span><span style="font-weight:600">${student.status || 'Active'}</span></div>
                <div style="display:flex;justify-content:space-between"><span style="color:#64748b">Valid Until</span><span style="font-weight:600">${settings.validUntil}</span></div>
              </div>
            </div>`}
            ${custom.footerHtml || `<div style="border-top:1px solid #e2e8f0;background:#f8fafc;padding:12px 32px;font-size:10px;color:#64748b;display:flex;justify-content:space-between">
              <span>${settings.school} • Session ${settings.session}</span>
              <span>${settings.principal} • Authorized</span>
            </div>`}
          `,
        }}
      />
    );
  }

  return (
    <div className={`id-card-pretty accent-${accent}`}>
      <div className="relative h-24 bg-gradient-to-r from-[#2563eb] to-[#0ea5e0]">
        <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-b from-white/70 to-transparent" />
        <div className="absolute left-6 top-4 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/20 text-white shadow-inner">
            <GraduationCap size={26} />
          </div>
          <div className="text-white drop-shadow">
            <p className="text-xl font-extrabold leading-tight">{settings.school}</p>
            <p className="text-xs opacity-90">One Platform. Every Learner. A Brighter Tomorrow.</p>
          </div>
        </div>
        <div className="absolute right-6 top-3 flex flex-col items-end">
          <p className="text-xs text-white/70">Student ID Card</p>
          <p className="text-sm font-medium text-white">Issued: {formatCardDate(settings.issueDate)}</p>
        </div>
      </div>

      <div className="relative flex items-stretch">
        <div className="strip-bg flex w-52 shrink-0 flex-col items-center justify-center gap-3.5 rounded-r-2xl px-5 py-10 text-center">
          <div className="relative h-36 w-36 overflow-hidden rounded-2xl border-4 border-white bg-slate-200 shadow">
            {photoSrc && !photoFailed ? (
              <Image
                alt={student.name}
                className="h-full w-full object-cover object-center"
                height={144}
                onError={() => setPhotoFailed(true)}
                src={photoSrc}
                unoptimized
                width={144}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-4xl font-black text-slate-500">{initialsOf(student.name)}</div>
            )}
          </div>
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#0f172a] text-slate-100 shadow">
            <Landmark size={26} />
          </div>
          <p className="text-[10px] font-medium uppercase tracking-widest text-slate-400">Verified Member</p>
        </div>

        <div className="flex-1 px-8 py-8">
          <div className="mb-6">
            <h2 className="text-3xl font-extrabold text-[#0f172a]">{student.name}</h2>
            <p className="text-sm font-bold text-[#2563eb]">ID: {student.id}</p>
          </div>

          <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
            <DetailRow label="Class / Grade" value={student.grade} />
            <DetailRow label="Section" value={student.section} />
            <DetailRow label="G.R Number" value={`GR-${student.id.replace(/\D/g, "").slice(-5)}`} />
            <DetailRow label="Gender" value={student.gender || "—"} />
            <DetailRow label="Guardian" value={student.father || "Guardian"} />
            <DetailRow label="Status" value={student.status || "Active"} />
            <DetailRow label="Session" value={settings.session} />
            <DetailRow label="Valid Until" value={formatCardDate(settings.validUntil)} />
          </div>

          <div className="mt-8 flex items-end justify-between gap-6">
            <div className="flex-1">
              <div className="mb-1 border-t-2 border-dashed border-slate-300" />
              <p className="text-[10px] uppercase tracking-wider text-slate-400">{settings.principal} • Class Teacher / Guardian Signature</p>
            </div>
            <div className="text-right">
              <p className="mb-1 text-xs font-medium text-slate-500">School seal &amp; QR = tamper-proof</p>
              <div className="mx-auto inline-block rounded-xl border border-slate-200 bg-white p-2">
                {qr ? (
                  <Image alt="Student ID verification QR code" className="h-28 w-28" height={112} src={qr} unoptimized width={112} />
                ) : (
                  <div className="h-28 w-28 animate-pulse rounded bg-slate-100" />
                )}
              </div>
              <p className="mt-1 text-[10px] uppercase tracking-widest text-slate-400">Scan to verify</p>
            </div>
          </div>
        </div>
      </div>

      <div className="border-t border-slate-100 bg-slate-50 px-8 py-3 text-[10px] text-slate-500">
        <p>{settings.school} • Session {settings.session} • Issued by the Administration Office</p>
        <p className="mt-0.5">This card is non-transferable. Report loss to administration immediately.</p>
      </div>
    </div>
  );
}
