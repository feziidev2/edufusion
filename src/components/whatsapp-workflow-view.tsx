"use client";

import { useState } from "react";
import type { PageSpec } from "@/lib/data";

type Kind = "parents" | "staff" | "history";

const sample = {
  parents: {
    recipients: "Campus: Main • Class: 8-A • 24 consented guardians",
    template: "exam_result_ready",
    content: "Dear {{guardian_name}}, {{student_name}} ka Mid-Term result ready hai. Secure link: {{result_link}}",
    preview: "Mrs. Sana Khan • Ali Khan (8-A) • +92 300 1234567",
    templateState: "Approved template • child link verified",
    status: "Scheduled • 14 Nov, 10:00 AM",
    ref: "WAQ-20261113-0042",
  },
  staff: {
    recipients: "Campus: Main • Department: Science • 12 verified staff",
    template: "staff_meeting_reminder",
    content: "Reminder: Department meeting tomorrow at 10:00 AM. Open the staff portal for agenda.",
    preview: "Science department • 12 verified staff recipients",
    templateState: "Approved template • media not attached",
    status: "Ready for confirmation",
    ref: "—",
  },
};

export default function WhatsappWorkflowView({ page, kind }: { page: PageSpec; kind: Kind }) {
  const history = kind === "history";
  const parents = kind === "parents";
  const demo = !history ? sample[kind] : null;
  const [dispatchNote, setDispatchNote] = useState("");
  const protection = parents
    ? "Only consented guardian numbers are queued, and every document or secure link is matched to the correct child."
    : kind === "staff"
      ? "Broad staff messages exclude personal details and are confirmed against the preview audience."
      : "Template and session constraints are validated by the provider integration; unsupported sends return a clear error.";
  return <section className="dpv-page">
    <section className="page-head"><div><p className="eyebrow">WhatsApp Notifications</p><h1>{page.title}</h1><p>{page.subtitle}</p></div></section>
    <div className="fiv-basis-banner"><b>Provider-aware delivery.</b><small>{protection} Provider callback statuses are stored separately from a queued request.</small></div>
    <section className="advanced-search"><h2>{history ? "Message and status filters" : "Recipients, template and content"}</h2><div className="dpv-grid ame-filters">
      <label><span>{history ? "Date / number / module / status" : parents ? "Guardian and child filters" : "Campus / department / staff"}</span><input defaultValue={demo?.recipients} /></label>
      <label><span>{history ? "Template / provider ID" : "Provider template or message"}</span><input defaultValue={demo?.template} /></label>
      <label><span>{history ? "Error reason / eligibility" : "Text, media or secure link preview"}</span>{history ? <input /> : <textarea defaultValue={demo?.content} />}</label>
    </div></section>
    <section className="advanced-search"><h2>{history ? "Provider callback history" : "Audience preview, schedule and confirmation"}</h2><div className="dpv-table-wrap"><table className="dpv-table"><thead><tr><th>{history ? "RENDERED MESSAGE / MEDIA" : "RECIPIENT PREVIEW"}</th><th>TEMPLATE / SESSION</th><th>PROVIDER STATUS</th><th>REFERENCE / ERROR</th><th>ACTION</th></tr></thead><tbody><tr><td>{history ? "Result notification • failed delivery" : demo?.preview}</td><td>{history ? "exam_result_ready • session valid" : demo?.templateState}</td><td>{history ? "Failed • provider callback received" : demo?.status}</td><td>{history ? "WA-1304 • invalid recipient number" : demo?.ref}</td><td>{history ? "Retry failed if eligible" : "Ready to dispatch"}</td></tr></tbody></table></div>
      {!history && <div className="form-actions"><button className="btn secondary" type="button" onClick={() => setDispatchNote("Demo schedule saved for 14 Nov, 10:00 AM. No real WhatsApp message was sent.")}>Schedule</button><button className="btn primary" type="button" onClick={() => setDispatchNote("Demo message queued. Connect a WhatsApp provider to send this to real recipients.")}>Send now</button></div>}
      {dispatchNote && <p className="fiv-basis-banner" role="status">{dispatchNote}</p>}
    </section>
  </section>;
}
