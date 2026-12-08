"use client";

import { useCallback, useEffect, useState } from "react";
import { Cake, CalendarDays, CheckCircle2, Clock3, Gift, MessageSquareText, Printer, RefreshCw, Send, Sparkles } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  StaffToast,
  staffStyles,
} from "@/components/staff-console-ui";

type Birthday = {
  id: number; employeeId: string; name: string; dateOfBirth: string; birthdayDate: string;
  birthdayLabel: string; turningAge: number; mobile: string; email: string; departmentName: string;
  campus: string; designation: string; greeted: boolean; greetingStatus: string; isToday: boolean;
};
type Payload = {
  birthdays: Birthday[]; total: number; todayCount: number; greetedCount: number; from: string; to: string;
  month: number | null; settings: { windowDays: number; windowLabel: string; template: string };
};
type LogRow = { id: number; employeeId: string; name: string; channel: string; status: string; recipient: string; error: string; sentBy: string; sentAt: string };
type Department = { id: number; name: string; status: string };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function BirthdayCard({ name, message }: { name: string; message: string }) {
  const greeting = message
    .replace(/\{staff_name\}/g, name)
    .replace(/\{school\}/g, "EduFusion School")
    .replace(new RegExp(`^Happy Birthday[\\s,]+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[!.\\s]*`, "i"), "")
    .trim();

  return <div className="staff-birthday-card" aria-label={`Birthday card for ${name}`}>
    <span className="birthday-card-spark birthday-card-spark-one"><Sparkles size={17} /></span>
    <span className="birthday-card-spark birthday-card-spark-two"><Sparkles size={13} /></span>
    <span className="birthday-card-icon"><Cake size={23} strokeWidth={1.7} /></span>
    <span className="birthday-card-kicker">A DAY TO CELEBRATE</span>
    <strong>Happy Birthday<span className="birthday-card-title-mark">.</span></strong>
    <span className="birthday-card-name">{name}</span>
    <span className="birthday-card-divider" aria-hidden="true"><i /></span>
    <p>{greeting}</p>
    <span className="birthday-card-signoff">WITH WARM WISHES <span>✦</span> EDUFUSION SCHOOL</span>
  </div>;
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

export default function StaffBirthdaysView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [campuses, setCampuses] = useState<string[]>([]);
  const [month, setMonth] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [campus, setCampus] = useState("");
  const [department, setDepartment] = useState("");
  const [selected, setSelected] = useState<number[]>([]);
  const [channel, setChannel] = useState<"SMS" | "WhatsApp" | "Card">("Card");
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<"birthdays" | "log">("birthdays");
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (month) params.set("month", month);
      else if (from && to) { params.set("from", from); params.set("to", to); }
      if (campus) params.set("campus", campus);
      if (department) params.set("department", department);
      const payload = await api(`/api/staff-birthdays?${params.toString()}`) as Payload;
      setData(payload);
      setMessage((current) => current || payload.settings.template);
      if (!month && !from && !to) { setFrom(payload.from); setTo(payload.to); }
      setSelected([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Staff birthdays could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [month, from, to, campus, department]);

  const loadLog = useCallback(async () => {
    setError("");
    try {
      const payload = await api("/api/staff-birthdays?log=1") as { logs: LogRow[] };
      setLogs(payload.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Send log could not be loaded.");
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([api("/api/departments"), api("/api/campuses"), api("/api/staff-birthdays")])
      .then(([departmentData, campusData, birthdayData]) => {
        if (!active) return;
        setDepartments((departmentData as Department[]).filter((row) => row.status === "Active"));
        setCampuses((campusData as { campuses?: string[] }).campuses ?? []);
        const payload = birthdayData as Payload;
        setData(payload); setFrom(payload.from); setTo(payload.to); setMessage(payload.settings.template);
      })
      .catch((err: unknown) => { if (active) setError(err instanceof Error ? err.message : "Staff birthdays could not be loaded."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const birthdays = data?.birthdays ?? [];
  const pending = birthdays.filter((row) => !row.greeted);
  const selectedRow = birthdays.find((row) => selected.includes(row.id));
  const cardName = selectedRow?.name || birthdays[0]?.name || "Staff Member";
  const printNames = selected.length ? birthdays.filter((row) => selected.includes(row.id)).map((row) => row.name) : [cardName];
  const toggle = (id: number) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleAll = () => setSelected((current) => current.length === birthdays.length ? [] : birthdays.map((row) => row.id));

  const send = async () => {
    if (!selected.length) { setError("Select at least one staff member."); return; }
    const repeatCount = birthdays.filter((row) => selected.includes(row.id) && row.greeted).length;
    const repeatNote = repeatCount ? ` This includes ${repeatCount} previously greeted staff member(s).` : "";
    if (!window.confirm(`${channel === "Card" ? "Record/print" : "Send"} birthday greeting for ${selected.length} staff member(s)?${repeatNote}`)) return;
    setSending(true); setError(""); setNotice("");
    try {
      const result = await api("/api/staff-birthdays", { method: "POST", body: JSON.stringify({ staffIds: selected, channel, message }) }) as { results: { status: string }[] };
      const successful = result.results.filter((row) => row.status === "Sent" || row.status === "Printed").length;
      const failed = result.results.length - successful;
      setNotice(`${successful} greeting${successful === 1 ? "" : "s"} completed; ${failed} skipped or failed.`);
      window.dispatchEvent(new Event("staff-birthdays-updated"));
      if (channel === "Card" && successful) window.print();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Greeting could not be processed.");
    } finally { setSending(false); }
  };

  return (
    <section className={`${staffStyles.page} staff-birthdays-page`}>
      <div className="staff-birthday-print-sheet" aria-hidden="true">
        {printNames.map((name, index) => <div className="staff-birthday-print-item" key={`${name}-${index}`}><BirthdayCard name={name} message={message} /></div>)}
      </div>
      <StaffHead
        actions={<>
          <button className={staffStyles.btn} disabled={loading} onClick={() => void load()} type="button"><RefreshCw size={15} />Refresh</button>
          <button className={staffStyles.heroLink} onClick={() => window.print()} type="button"><Printer size={15} />Print</button>
        </>}
        art={<>
          <div className={staffStyles.artSheet}><Cake size={30} strokeWidth={1.5} /><span /><span /><span /></div>
          <div className={staffStyles.artBadge}><Gift size={24} strokeWidth={1.8} /></div>
          <i className={staffStyles.artDot} />
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel icon={<Cake size={18} />} tag={data?.settings.windowLabel ?? "Configured window"} title="One greeting per staff member per year">
        A birthday greeting is recorded once per greeting year, so nobody is messaged twice. The day is matched from
        the stored date of birth — the window below only decides how far ahead the list reaches.
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "In Selected Window", value: data?.total ?? 0, icon: <Cake size={19} /> },
        { label: "Today", value: data?.todayCount ?? 0, icon: <CalendarDays size={19} /> },
        { label: "Awaiting Greeting", value: pending.length, icon: <Gift size={19} /> },
        { label: "Greeted", value: data?.greetedCount ?? 0, icon: <CheckCircle2 size={19} /> },
      ]} />

      <StaffRail
        active={tab === "log" ? 1 : 0}
        onSelect={(index) => {
          if (index === 0) { setTab("birthdays"); return; }
          setTab("log");
          void loadLog();
        }}
        steps={["Birthday window", "Send greetings", "Send log"]}
      />

      {error ? <StaffToast onDismiss={() => setError("")} tone="bad">{error}</StaffToast> : null}
      {notice ? <StaffToast onDismiss={() => setNotice("")} tone="ok">{notice}</StaffToast> : null}

      {tab === "birthdays" ? <>
        <StaffPanel
          controls={<span className="birthday-window-pill" title={`Configured birthday window: ${data?.settings.windowLabel ?? "Loading"}`}><Clock3 size={14} />{data?.settings.windowLabel ?? "Loading window"}</span>}
          step="01"
          subtitle="Narrow the window by month or date range, then by campus and department."
          title="Birthday filters"
        >
          <div className="records-filter-grid staff-birthday-filters">
            <label><span>Month</span><select onChange={(event) => { setMonth(event.target.value); setFrom(""); setTo(""); }} value={month}><option value="">Configured Window</option>{MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}</select></label>
            <label><span>Date From</span><input onChange={(event) => { setFrom(event.target.value); setMonth(""); }} type="date" value={from} /></label>
            <label><span>Date To</span><input onChange={(event) => { setTo(event.target.value); setMonth(""); }} type="date" value={to} /></label>
            <label><span>Campus</span><select onChange={(event) => setCampus(event.target.value)} value={campus}><option value="">All Campuses</option>{campuses.map((item) => <option key={item}>{item}</option>)}</select></label>
            <label><span>Department</span><select onChange={(event) => setDepartment(event.target.value)} value={department}><option value="">All Departments</option>{departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <button className="btn primary" disabled={loading} onClick={() => void load()} type="button">{loading ? "Loading..." : "Apply Filters"}</button>
          </div>
        </StaffPanel>

        <div className="staff-birthday-layout">
          <StaffPanel
            controls={<label className="birthday-select-all"><input checked={birthdays.length > 0 && selected.length === birthdays.length} onChange={toggleAll} type="checkbox" />Select all</label>}
            step="02"
            subtitle={`${birthdays.length} eligible record(s)`}
            title="Active staff birthdays"
          >
            <div className="promotion-table-head"><div><h2>Active Staff Birthdays</h2><p>{birthdays.length} eligible record(s)</p></div><label className="birthday-select-all"><input checked={birthdays.length > 0 && selected.length === birthdays.length} onChange={toggleAll} type="checkbox" />Select all</label></div>
            <div className="records-table staff-birthday-table">
              <div className="records-row fee-head"><span /><span>Staff Member</span><span>Birthday</span><span>Department</span><span>Campus</span><span>Greeting</span></div>
              {loading ? <div className="records-row fee-row"><span /><span>Loading birthdays...</span><span /><span /><span /><span /></div> : birthdays.length ? birthdays.map((row) => <div className={`records-row fee-row ${row.isToday ? "birthday-today" : ""}`} key={row.id}><span><input aria-label={`Select ${row.name}`} checked={selected.includes(row.id)} onChange={() => toggle(row.id)} type="checkbox" /></span><span><strong>{row.name}</strong><small>{row.employeeId} · {row.designation}</small></span><span><strong>{row.birthdayLabel}</strong><small>Turns {row.turningAge}{row.isToday ? " · Today" : ""}</small></span><span>{row.departmentName}</span><span>{row.campus}</span><span><b className={`status ${row.greeted ? "present" : "late"}`}>{row.greetingStatus}</b></span></div>) : <div className="records-row fee-row"><span /><span>No active staff birthdays in this window.</span><span /><span /><span /><span /></div>}
            </div>
          </StaffPanel>

          <aside className="birthday-composer">
            <div className="staff-section-heading"><div><h3>Greeting / Card</h3><p>Choose a channel and review the message.</p></div><MessageSquareText size={20} /></div>
            <label><span>Channel</span><select onChange={(event) => setChannel(event.target.value as "SMS" | "WhatsApp" | "Card")} value={channel}><option>Card</option><option>SMS</option><option>WhatsApp</option></select></label>
            <label><span>Greeting Message</span><textarea onChange={(event) => setMessage(event.target.value)} rows={6} value={message} /></label>
            {channel === "Card" ? <BirthdayCard name={cardName} message={message} /> : null}
            <button className="btn primary" disabled={!selected.length || sending} onClick={send} type="button"><Send size={15} />{sending ? "Processing..." : channel === "Card" ? `Record / Print (${selected.length})` : `Send Greeting (${selected.length})`}</button>
          </aside>
        </div>
      </> : <StaffPanel
        controls={<button className="btn secondary" onClick={() => void loadLog()} type="button"><RefreshCw size={14} />Refresh Log</button>}
        step="03"
        subtitle="Complete audit of sent, printed, skipped and failed greetings."
        title="Greeting send log"
      ><div><div className="records-table staff-birthday-log"><div className="records-row fee-head"><span>Date</span><span>Staff</span><span>Channel</span><span>Status</span><span>Sent By / Error</span></div>{logs.length ? logs.map((row) => <div className="records-row fee-row" key={row.id}><span>{row.sentAt}</span><span><strong>{row.name}</strong><small>{row.employeeId}</small></span><span>{row.channel}</span><span><b className={`status ${row.status === "Sent" || row.status === "Printed" ? "present" : "absent"}`}>{row.status}</b></span><span>{row.error || row.sentBy}</span></div>) : <div className="records-row fee-row"><span>—</span><span>No greeting activity yet.</span><span /><span /><span /></div>}</div></div></StaffPanel>}
    </section>
  );
}
