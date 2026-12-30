"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Ban, CalendarDays, CheckCircle2, ClipboardList, Clock, RefreshCw, Send, XCircle } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./leave-management-view.module.css";

/**
 * Leave Management: applications from students, parents and staff.
 * Apply > review (admin approve / reject with note) > cancel. Data lives in
 * leave_applications and is served by /api/leave-management.
 */

const endpoint = "/api/leave-management";
const LEAVE_TYPES = ["Sick", "Casual", "Annual", "Emergency", "Other"];
const TABS = ["All", "Pending", "Approved", "Rejected", "Cancelled"] as const;

type Tab = (typeof TABS)[number];
type Leave = {
  id: number; applicantType: string; applicantName: string; applicantRef: string | null; campus: string;
  leaveType: string; dayPart: string; fromDate: string; toDate: string; reason: string; status: string;
  decisionNote: string | null; decidedBy: string | null; createdBy: string;
};
type Overview = {
  leaves: Leave[];
  stats: { total: number; pending: number; approved: number; rejected: number; onLeaveToday: number };
  campuses: string[];
  canManage: boolean;
  userName: string;
};
type Notice = { tone: "ok" | "error"; text: string } | null;

const emptyForm = {
  applicantType: "Student", applicantName: "", applicantRef: "", campus: "", leaveType: "Sick",
  dayPart: "Full Day", fromDate: "", toDate: "", reason: "",
};

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The request could not be completed.");
  return data as T;
}

const dayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
const formatDate = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });

export default function LeaveManagementView({ page, staffOnly = false }: { page: PageSpec; staffOnly?: boolean }) {
  const requestEndpoint = staffOnly ? `${endpoint}?applicantType=Staff` : endpoint;
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>(staffOnly ? "Pending" : "All");
  const [search, setSearch] = useState("");
  const [form, setForm] = useState({ ...emptyForm, applicantType: staffOnly ? "Staff" : "Student" });
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [rejectId, setRejectId] = useState<number | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [notice, setNotice] = useState<Notice>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const overview = await call<Overview>(requestEndpoint);
      setData(overview);
      setForm((current) => ({ ...current, campus: current.campus || overview.campuses[0] || "" }));
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Leave applications could not be loaded." });
    } finally {
      setLoading(false);
    }
  }, [requestEndpoint]);

  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.leaves ?? []).filter((leave) =>
      (tab === "All" || leave.status === tab) &&
      (!term || `${leave.applicantName} ${leave.applicantRef ?? ""} ${leave.campus} ${leave.leaveType}`.toLowerCase().includes(term)),
    );
  }, [data, tab, search]);

  const count = (status: Tab) => (status === "All" ? data?.leaves.length ?? 0 : data?.leaves.filter((leave) => leave.status === status).length ?? 0);

  const run = async (body: Record<string, unknown>, successText: string, id?: number) => {
    setBusyId(id ?? null);
    setNotice(null);
    try {
      await call(requestEndpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setNotice({ tone: "ok", text: successText });
      await load();
      return true;
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Action failed." });
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const ok = await run({ action: "create", ...form }, "Leave application submitted for approval.");
    if (ok) setForm((current) => ({ ...emptyForm, applicantType: staffOnly ? "Staff" : "Student", campus: current.campus }));
    setSaving(false);
  };

  const set = (key: keyof typeof emptyForm) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const stats = data?.stats;
  const previewDays = form.fromDate && form.toDate && form.toDate >= form.fromDate ? dayCount(form.fromDate, form.toDate) : 0;

  return (
    <div className={styles.page}>
      <section className={styles.hero}>
        <div className={styles.heroText}>
          <p className={styles.eyebrow}><CalendarDays size={14} /> {page.module || "Leave Management"}</p>
          <h1>{staffOnly ? "Staff Leave Approval" : "Leave applications"}</h1>
          <p>{staffOnly ? "Review staff leave applications, record approval decisions and inspect the decision history." : "Apply for student, parent or staff leave, review overlapping requests, and keep an approved record for attendance and payroll."}</p>
          <div className={styles.heroActions}>
            <button type="button" className={styles.heroBtnPrimary} onClick={load} disabled={loading}>
              <RefreshCw size={14} className={loading ? styles.spin : undefined} /> Refresh
            </button>
            <a className={styles.heroBtn} href="#apply-leave">New application <Send size={14} /></a>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artCard}><ClipboardList size={44} /></div>
          <div className={styles.artChip}><Send size={22} /></div>
        </div>
      </section>

      <section className={styles.metrics}>
        <Metric icon={<ClipboardList size={17} />} tone="blue" label="Applications" value={stats?.total ?? 0} />
        <Metric icon={<Clock size={17} />} tone="amber" label="Pending" value={stats?.pending ?? 0} />
        <Metric icon={<CheckCircle2 size={17} />} tone="green" label="Approved" value={stats?.approved ?? 0} />
        <Metric icon={<CalendarDays size={17} />} tone="violet" label="On leave today" value={stats?.onLeaveToday ?? 0} />
      </section>

      {stats && stats.pending > 0 && data?.canManage ? (
        <div className={styles.banner} data-tone="warn">
          <span className={styles.bannerIcon}><AlertTriangle size={17} /></span>
          <div><b>{stats.pending} application{stats.pending > 1 ? "s" : ""} waiting for approval</b><small>Approving records the decision. Attendance is updated only through the attendance workflow.</small></div>
          <button type="button" className={styles.bannerBtn} onClick={() => setTab("Pending")}>Review queue</button>
        </div>
      ) : (
        <div className={styles.banner} data-tone="ok">
          <span className={styles.bannerIcon}><CheckCircle2 size={17} /></span>
          <div><b>{data?.canManage ? "Approval queue is clear" : "Your applications"}</b><small>{data?.canManage ? "New applications will appear here as they are submitted." : "Only administrators can approve or reject. You can cancel your own requests."}</small></div>
        </div>
      )}

      {notice && (
        <div className={styles.notice} data-tone={notice.tone} role="status">
          {notice.tone === "ok" ? <CheckCircle2 size={15} /> : <XCircle size={15} />} {notice.text}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      <nav className={styles.steps} aria-label="Filter applications">
        {TABS.map((item, index) => (
          <button key={item} type="button" className={`${styles.step} ${tab === item ? styles.stepOn : ""}`} onClick={() => setTab(item)}>
            <span className={styles.stepNo}>{index + 1}</span>{item} <em>{count(item)}</em>
          </button>
        ))}
      </nav>

      <div className={styles.layout}>
        <section className={styles.card}>
          <header className={styles.cardHead}>
            <div><h2>Application directory</h2><p>{visible.length} shown · newest first</p></div>
            <input className={styles.search} placeholder="Search name, ID, campus, type…" value={search} onChange={(event) => setSearch(event.target.value)} />
          </header>

          {loading && !data ? <p className={styles.empty}>Loading applications…</p> : null}
          {!loading && visible.length === 0 ? <p className={styles.empty}>No applications match this filter.</p> : null}

          <ul className={styles.list}>
            {visible.map((leave) => {
              const open = leave.status === "Pending" || leave.status === "Approved";
              const canCancel = open && (data?.canManage || leave.createdBy === data?.userName);
              const span = dayCount(leave.fromDate, leave.toDate);
              return (
                <li key={leave.id} className={styles.row}>
                  <div className={styles.avatar}>{leave.applicantName.charAt(0).toUpperCase()}</div>
                  <div className={styles.rowBody}>
                    <div className={styles.rowTop}>
                      <strong>{leave.applicantName}</strong>
                      <span className={styles.tag}>{leave.applicantType}</span>
                      <span className={styles.badge} data-status={leave.status}>{leave.status}</span>
                    </div>
                    <p className={styles.meta}>
                      {leave.leaveType} leave · {leave.dayPart} · {formatDate(leave.fromDate)}
                      {leave.toDate !== leave.fromDate ? ` → ${formatDate(leave.toDate)}` : ""} · {span} day{span > 1 ? "s" : ""}
                      {leave.applicantRef ? ` · ID ${leave.applicantRef}` : ""} · {leave.campus}
                    </p>
                    <p className={styles.reason}>“{leave.reason}”</p>
                    {leave.decisionNote ? <p className={styles.note}>Decision note: {leave.decisionNote}{leave.decidedBy ? ` — ${leave.decidedBy}` : ""}</p> : null}

                    {rejectId === leave.id ? (
                      <div className={styles.rejectBox}>
                        <input value={rejectNote} onChange={(event) => setRejectNote(event.target.value)} placeholder="Reason for rejection (optional)" maxLength={500} />
                        <button type="button" className={styles.btnDanger} disabled={busyId === leave.id} onClick={async () => { if (await run({ action: "decide", id: leave.id, decision: "Rejected", note: rejectNote }, "Leave rejected.", leave.id)) { setRejectId(null); setRejectNote(""); } }}>Confirm reject</button>
                        <button type="button" className={styles.btn} onClick={() => setRejectId(null)}>Keep</button>
                      </div>
                    ) : null}
                  </div>
                  <div className={styles.actions}>
                    {data?.canManage && leave.status === "Pending" ? (
                      <>
                        <button type="button" className={styles.btnSuccess} disabled={busyId === leave.id} onClick={() => run({ action: "decide", id: leave.id, decision: "Approved" }, "Leave approved.", leave.id)}><CheckCircle2 size={13} /> Approve</button>
                        <button type="button" className={styles.btn} disabled={busyId === leave.id} onClick={() => { setRejectId(leave.id); setRejectNote(""); }}><XCircle size={13} /> Reject</button>
                      </>
                    ) : null}
                    {canCancel ? (
                      <button type="button" className={styles.btnGhost} disabled={busyId === leave.id} onClick={() => run({ action: "cancel", id: leave.id }, "Leave cancelled.", leave.id)}><Ban size={13} /> Cancel</button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <aside id="apply-leave" className={styles.card}>
          <header className={styles.cardHead}>
            <div><h2>Apply for leave</h2><p>Goes to the approval queue</p></div>
          </header>
          <form className={styles.form} onSubmit={submit}>
            <label><span>Applicant type *</span>
              <select value={form.applicantType} onChange={set("applicantType")} disabled={staffOnly}>{!staffOnly && <><option>Student</option><option>Parent</option></>}<option>Staff</option></select>
            </label>
            <label><span>Applicant name *</span><input required value={form.applicantName} onChange={set("applicantName")} placeholder="Full name" maxLength={160} /></label>
            <label><span>ID / admission no.</span><input value={form.applicantRef} onChange={set("applicantRef")} placeholder="Optional" maxLength={60} /></label>
            <label><span>Campus *</span>
              <select required value={form.campus} onChange={set("campus")}>
                {(data?.campuses ?? []).map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <div className={styles.twoCol}>
              <label><span>Leave type *</span><select value={form.leaveType} onChange={set("leaveType")}>{LEAVE_TYPES.map((type) => <option key={type}>{type}</option>)}</select></label>
              <label><span>Day part *</span><select value={form.dayPart} onChange={set("dayPart")}><option>Full Day</option><option>Half Day</option></select></label>
            </div>
            <div className={styles.twoCol}>
              <label><span>From *</span><input type="date" required value={form.fromDate} onChange={set("fromDate")} /></label>
              <label><span>To *</span><input type="date" required value={form.toDate} onChange={set("toDate")} min={form.fromDate || undefined} /></label>
            </div>
            <p className={styles.hint}>{previewDays ? `${previewDays} day${previewDays > 1 ? "s" : ""} requested` : "Pick the dates to see the duration"}</p>
            <label><span>Reason *</span><textarea required rows={3} value={form.reason} onChange={set("reason")} maxLength={1000} placeholder="Briefly explain the reason" /></label>
            <button type="submit" className={styles.submit} disabled={saving || !form.campus}><Send size={14} /> {saving ? "Submitting…" : "Submit application"}</button>
          </form>
        </aside>
      </div>
    </div>
  );
}

function Metric({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: number; tone: string }) {
  return (
    <div className={styles.metric}>
      <span className={styles.metricIcon} data-tone={tone}>{icon}</span>
      <div><small>{label}</small><strong>{value}</strong></div>
    </div>
  );
}
