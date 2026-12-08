import { readSentTestResult, resultLinkHeaders } from "@/lib/test-result-link";

function escapeHtml(value: string | number) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const result = await readSentTestResult((await params).token);
  const content = result ? `
    <h1>${escapeHtml(result.test)}</h1><p>${escapeHtml(result.studentName)}</p>
    <dl>
      <div><dt>Marks</dt><dd>${escapeHtml(result.obtained ?? "—")} / ${result.maxMarks}</dd></div>
      <div><dt>Percentage</dt><dd>${result.percentage === null ? "—" : `${result.percentage}%`}</dd></div>
      <div><dt>Grade</dt><dd>${escapeHtml(result.grade || "—")}</dd></div>
    </dl>` : "<h1>Result link unavailable</h1><p>Contact the school if you need a current result link.</p>";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Test result · EduFusion Suite</title><style>
    *{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:22px;background:#edf7f6;color:#173340;font:16px system-ui,sans-serif}
    main{width:min(100%,620px);border:1px solid #d0e5e3;border-top:6px solid #087267;border-radius:16px;background:#fff;padding:clamp(22px,5vw,38px);box-shadow:0 12px 30px #17494514}
    small{color:#087267;font-weight:750}h1{margin:8px 0;font-size:clamp(23px,5vw,34px)}p{margin:0;color:#526977}
    dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(94px,1fr));gap:10px;margin:24px 0 0}dl div{background:#eff8f6;padding:13px;border-radius:9px}dt{font-size:12px;color:#48636c}dd{margin:4px 0 0;font-weight:750}
    </style></head><body><main><small>EduFusion Suite · Test result</small>${content}</main></body></html>`;
  return new Response(html, { status: result ? 200 : 404, headers: {
    ...resultLinkHeaders, "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  } });
}
