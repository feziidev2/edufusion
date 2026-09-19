"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { GraduationCap, Landmark } from "lucide-react";
import { formatCardDate } from "@/lib/format";

export type IdCardSettings = {
  school: string;
  session: string;
  issueDate: string;
  validUntil: string;
  principal: string;
  design?: string;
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
    const payload = JSON.stringify({
      iss: "EduFusion",
      id: student.id,
      name: student.name,
      cls: student.grade.replace("Grade ", ""),
      sec: student.section,
      v: settings.validUntil,
    });
    QRCode.toDataURL(payload, { width: 224, margin: 1, errorCorrectionLevel: "H", color: { dark: "#0f172a", light: "#ffffff" } })
      .then(setGeneratedQr)
      .catch(() => setGeneratedQr(""));
  }, [qrDataUrl, student.id, student.name, student.grade, student.section, settings.validUntil]);

  const qr = qrDataUrl || generatedQr;
  const photoSrc = student.photoUrl?.trim() ?? "";
  const accent = settings.design?.toLowerCase() ?? "classic";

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
