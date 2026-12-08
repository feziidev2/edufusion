"use client";

import type { PageSpec } from "@/lib/data";

type Kind = "parents" | "staff" | "students" | "history";

const audience: Record<Exclude<Kind, "history">, string> = {
  parents: "Families / classes / selected parents",
  staff: "Campus / department / staff",
  students: "Class / course / selected students",
};

export default function NotificationWorkflowView({ page, kind }: { page: PageSpec; kind: Kind }) {
  const history = kind === "history";
  const audienceLabel = history ? "Audience, date and status filters" : audience[kind];
  const guard = kind === "parents"
    ? "Child permissions are checked again when the linked screen is opened."
    : kind === "staff"
      ? "Role-restricted links never expose sensitive records to an unauthorized staff member."
      : kind === "students"
        ? "Choose the parent channel separately where a student-owned account is unavailable; duplicate channel sends are prevented."
        : "Push delivery and in-app read status are separate metrics. Invalid device tokens are deactivated.";

  return <section className="dpv-page">
    <section className="page-head"><div><p className="eyebrow">Mobile App Notifications</p><h1>{page.title}</h1><p>{page.subtitle}</p></div></section>
    <div className="fiv-basis-banner"><b>Notification safeguards.</b><small> Every notification creates an in-app inbox entry. Push is sent only to available device tokens; {guard}</small></div>
    <section className="advanced-search">
      <h2>{history ? "Delivery and engagement history" : "Compose notification"}</h2>
      <div className="dpv-grid ame-filters">
        <label><span>{audienceLabel}</span><input placeholder={history ? "Filter records" : "Select audience"} /></label>
        <label><span>{history ? "Module / operator" : "Title *"}</span><input /></label>
        <label><span>{history ? "Date range" : "Body * / linked screen"}</span>{history ? <input /> : <textarea />}</label>
      </div>
    </section>
    <section className="advanced-search">
      <h2>{history ? "Provider and inbox status" : "Audience preview, schedule and dispatch"}</h2>
      <div className="dpv-table-wrap"><table className="dpv-table"><thead><tr><th>{history ? "AUDIENCE" : "PREVIEW"}</th><th>IN-APP INBOX</th><th>PUSH STATE</th><th>OPENED / READ</th><th>ACTION</th></tr></thead><tbody><tr><td>{history ? "No notification records yet" : "Title, body, optional image and action link"}</td><td>{history ? "—" : "Created on send"}</td><td>{history ? "Queued / accepted / failed" : "Token availability checked"}</td><td>{history ? "Tracked separately" : "Available after delivery"}</td><td>{history ? "Retry failed only" : "Send now / schedule"}</td></tr></tbody></table></div>
    </section>
  </section>;
}
