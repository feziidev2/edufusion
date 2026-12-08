import "server-only";

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { fmtDate, type MarksheetScope } from "@/lib/marksheet-wa";
import { resultLinkHeaders } from "@/lib/test-result-link";

type Rows = Record<string, unknown>[];

function escapeHtml(value: unknown) {
  const characters: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "—").replace(/[&<>"']/g, (character) => characters[character]);
}

export async function openPublicMarksheet(request: Request, token: string, scope: MarksheetScope) {
  const headers = { ...resultLinkHeaders, Vary: "Accept" };
  const browser = request.headers.get("accept")?.includes("text/html");
  let marksheet;
  let status = 404;
  let error = "This marksheet link is not valid.";
  if (/^[0-9a-f]{32}$/i.test(token)) {
    try {
      const [rows] = await db.query(
        `SELECT m.full_name, m.section, m.scope_name, m.obtained, m.max_marks, m.percentage, m.grade,
                m.revoked_at, m.status, m.link_expires_at <= NOW() AS expired, b.class_name, b.detail_label, b.assessment_date
           FROM wa_marksheet_messages m JOIN wa_marksheet_batches b ON b.id = m.batch_id
          WHERE m.result_token = ? AND m.scope_type = ? AND b.scope_type = ? LIMIT 1`, [token, scope, scope],
      );
      const result = (rows as Rows)[0];
      if (result?.revoked_at) {
        status = 410;
        error = "This marksheet link has been revoked by the school.";
      } else if (Number(result?.expired)) {
        status = 410;
        error = "This marksheet link has expired.";
      } else if (result?.status === "Sent") {
        status = 200;
        marksheet = {
          studentName: String(result.full_name),
          className: [result.class_name, result.section].filter(Boolean).join(" · "),
          exam: String(result.scope_name), subject: String(result.detail_label),
          ...(scope === "Final" ? { scheme: String(result.scope_name), term: String(result.detail_label), issuedDate: fmtDate(result.assessment_date) } : {}),
          obtained: result.obtained == null ? null : Number(result.obtained),
          maxMarks: result.max_marks == null ? null : Number(result.max_marks),
          percentage: result.percentage == null ? null : Number(result.percentage),
          grade: String(result.grade),
        };
      } else if (result) {
        status = 403;
        error = "This marksheet link is awaiting delivery.";
      }
    } catch {
      status = 503;
      error = "The marksheet is temporarily unavailable.";
    }
  }
  if (!browser) return NextResponse.json(marksheet ? { marksheet } : { error }, { status, headers });
  const label = scope === "Final" ? "Final marksheet" : "Exam marksheet";
  const content = marksheet ? `
    <h1>${escapeHtml(marksheet.exam)}</h1><h2>${escapeHtml(marksheet.studentName)}</h2>
    <p>${escapeHtml([marksheet.className, marksheet.subject].filter(Boolean).join(" · "))}</p>
    <dl>
      ${scope === "Exam" ? `<div><dt>Marks</dt><dd>${escapeHtml(marksheet.obtained)} / ${escapeHtml(marksheet.maxMarks)}</dd></div>` : marksheet.issuedDate ? `<div><dt>Issued</dt><dd>${escapeHtml(marksheet.issuedDate)}</dd></div>` : ""}
      <div><dt>Percentage</dt><dd>${marksheet.percentage === null ? "—" : `${marksheet.percentage}%`}</dd></div>
      <div><dt>Grade</dt><dd>${escapeHtml(marksheet.grade || "—")}</dd></div>
    </dl>` : `<h1>Marksheet unavailable</h1><p>${escapeHtml(error)}</p>`;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${label} · EduFusion Suite</title><style>
    *{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px;background:#e8f4ee;color:#102b2a;font:16px system-ui,sans-serif}
    main{width:min(100%,570px);border:1px solid #d3e5dc;border-top:6px solid #117551;border-radius:18px;padding:clamp(22px,6vw,46px);background:#fff;box-shadow:0 18px 55px #163d3020}
    small{color:#117551;font-weight:750}h1{margin:.55em 0 .25em;font-size:clamp(24px,6vw,36px)}h2{font-size:19px;margin:0 0 .25em}p{color:#4a6664;margin:0}
    dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(97px,1fr));gap:8px;margin:24px 0 0}dl div{padding:13px;border-radius:10px;background:#eaf6ef}dt{font-size:12px;color:#4a6664}dd{margin:4px 0 0;font-weight:750}
    </style></head><body><main><small>EduFusion Suite · ${label}</small>${content}</main></body></html>`, {
    status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" },
  });
}

