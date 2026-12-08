"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, Archive, CheckCircle2, Clock3, Download, Eye, FileText, LockKeyhole, MessageSquare, Paperclip, Plus, RotateCcw, Search, Send, ShieldCheck, UserRoundCheck, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./parent-complaints-view.module.css";

type Status = "Open" | "In Progress" | "Resolved" | "Closed" | "Reopened";
type Complaint = { dbId: number; id: string; parent: string; child: string; campus: string; category: string; subject: string; description: string; priority: "Low" | "Medium" | "High" | "Urgent"; status: Status; owner: string; ownerStaffId: number | null; dueAt: string; due: string; overdue: boolean; confidential: boolean; attachments: number; updatedAt: string; updated: string; archived: boolean; escalatedTaskId: number | null };
type RawComplaint = Omit<Complaint, "dbId" | "due" | "updated" | "id"> & { id: number; complaintNo: string };
type Staff = { id: number; name: string; campus: string; status: string };
type Detail = { messages: { id: number; visibility: "Parent" | "Internal"; body: string; authorName: string; createdAt: string }[]; attachments: { id: number; filename: string; byteSize: number; uploadedBy: string; createdAt: string }[]; events: { id: number; action: string; oldValue: string | null; newValue: string | null; reason: string | null; actor: string; createdAt: string }[] };
type PendingChange = { action: "update" | "archive" | "restore"; complaintId: number; complaintNo: string; status?: Status; ownerStaffId?: number | null };
const blankDetail: Detail = { messages: [], attachments: [], events: [] };
const statuses: Status[] = ["Open", "In Progress", "Resolved", "Closed", "Reopened"];
const nextStatuses: Record<Status, Status[]> = { Open: ["In Progress", "Resolved"], "In Progress": ["Resolved"], Resolved: ["Closed", "Reopened"], Closed: ["Reopened"], Reopened: ["In Progress", "Resolved"] };
const categories = ["Academic", "Transport", "Fees", "Facilities", "Student Welfare", "Other"];
const formatDate = (value: string) => value ? new Intl.DateTimeFormat("en-PK", { timeZone: "Asia/Karachi", dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
const relativeDue = (value: string, overdue: boolean) => overdue ? `Overdue · ${formatDate(value)}` : `Due ${formatDate(value)}`;

export default function ParentComplaintsView({ page }: { page: PageSpec }) {
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [campuses, setCampuses] = useState<string[]>([]);
  const [myStaffId, setMyStaffId] = useState<number | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<Detail>(blankDetail);
  const [activeTab, setActiveTab] = useState("All Complaints");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("All statuses");
  const [category, setCategory] = useState("All categories");
  const [formOpen, setFormOpen] = useState(false);
  const [replyMode, setReplyMode] = useState<"Parent" | "Internal">("Parent");
  const [reply, setReply] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [pendingChange, setPendingChange] = useState<PendingChange | null>(null);
  const [changeReason, setChangeReason] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/parent-complaints");
      const payload = await response.json() as { complaints?: RawComplaint[]; staff?: Staff[]; campuses?: string[]; myStaffId?: number | null; canManage?: boolean; error?: string };
      if (!response.ok) throw new Error(payload.error || "Complaints could not be loaded.");
      const rows = (payload.complaints || []).map((row): Complaint => ({ ...row, dbId: row.id, id: row.complaintNo, child: row.child || "Not linked", confidential: Boolean(row.confidential), archived: Boolean(row.archived), overdue: Boolean(row.overdue), attachments: Number(row.attachments || 0), due: relativeDue(row.dueAt, Boolean(row.overdue)), updated: formatDate(row.updatedAt) }));
      setComplaints(rows); setStaff(payload.staff || []); setCampuses(payload.campuses || []); setMyStaffId(payload.myStaffId || null); setCanManage(Boolean(payload.canManage));
      setSelectedId((current) => rows.some((row) => row.id === current) ? current : rows[0]?.id || "");
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Complaints could not be loaded."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);
  const selected = complaints.find((row) => row.id === selectedId);
  const selectedDbId = selected?.dbId;
  const loadDetail = useCallback(async (id: number) => {
    const response = await fetch(`/api/parent-complaints?id=${id}`);
    const payload = await response.json() as Detail & { error?: string };
    if (!response.ok) throw new Error(payload.error || "Complaint detail could not be loaded.");
    setDetail(payload);
  }, []);
  useEffect(() => {
    if (!selectedDbId) return;
    const timer = window.setTimeout(() => void loadDetail(selectedDbId).catch((cause) => setError(cause instanceof Error ? cause.message : "Complaint detail could not be loaded.")), 0);
    return () => window.clearTimeout(timer);
  }, [selectedDbId, loadDetail]);
  const filtered = useMemo(() => complaints.filter((row) => {
    const needle = query.trim().toLowerCase();
    return (!needle || [row.id, row.parent, row.child, row.subject].some((value) => value.toLowerCase().includes(needle))) &&
      (status === "All statuses" || row.status === status) && (category === "All categories" || row.category === category) &&
      (activeTab === "All Complaints" ? !row.archived : activeTab === "My Queue" ? !row.archived && (myStaffId ? row.ownerStaffId === myStaffId : row.ownerStaffId === null) : activeTab === "Overdue" ? !row.archived && row.overdue : activeTab === "Restricted Review" ? !row.archived && row.confidential : row.archived);
  }), [activeTab, category, complaints, myStaffId, query, status]);
  const metrics = useMemo(() => ({ open: complaints.filter((row) => !row.archived && ["Open", "Reopened"].includes(row.status)).length, progress: complaints.filter((row) => !row.archived && row.status === "In Progress").length, overdue: complaints.filter((row) => !row.archived && row.overdue).length, resolved: complaints.filter((row) => row.status === "Resolved" || row.status === "Closed").length }), [complaints]);
  async function action(payload: Record<string, unknown> | FormData, success: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/parent-complaints", payload instanceof FormData ? { method: "POST", body: payload } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json() as { id?: number; complaintNo?: string; error?: string };
      if (!response.ok) throw new Error(result.error || "Complaint change failed.");
      await load();
      if (result.complaintNo) setSelectedId(result.complaintNo);
      else if (selected) await loadDetail(selected.dbId);
      setNotice(success.replace("{id}", result.complaintNo || selected?.id || ""));
      return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Complaint change failed."); return false; }
    finally { setBusy(false); }
  }
  function exportCsv() {
    const cell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const rows = [["ID", "Campus", "Parent", "Child", "Category", "Subject", "Priority", "Status", "Owner", "Due", "Archived"], ...filtered.filter((row) => !row.confidential || canManage).map((row) => [row.id, row.campus, row.parent, row.child, row.category, row.subject, row.priority, row.status, row.owner, row.dueAt, row.archived ? "Yes" : "No"])];
    const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "parent-complaints.csv"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function createComplaint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget); form.set("action", "create");
    if (await action(form, "{id} submitted and added to the review queue.")) setFormOpen(false);
  }
  function update(statusValue: Status, ownerStaffId: number | null) {
    if (!selected) return;
    if (statusValue !== selected.status) {
      setChangeReason("");
      setPendingChange({ action: "update", complaintId: selected.dbId, complaintNo: selected.id, status: statusValue, ownerStaffId });
      return;
    }
    void action({ action: "update", complaintId: selected.dbId, status: statusValue, ownerStaffId, reason: "Assignment updated" }, "Complaint updated.");
  }
  async function postReply() {
    if (!selected || !reply.trim()) return;
    if (await action({ action: "message", complaintId: selected.dbId, text: reply, visibility: replyMode }, replyMode === "Parent" ? "Parent-visible reply recorded." : "Internal note saved.")) setReply("");
  }
  async function attach(files: FileList | null) {
    if (!selected || !files?.length) return;
    const form = new FormData(); form.set("action", "attach"); form.set("complaintId", String(selected.dbId));
    for (const file of Array.from(files)) form.append("files", file);
    await action(form, "Evidence attached.");
  }
  function toggleArchive() {
    if (!selected) return;
    setChangeReason("");
    setPendingChange({ action: selected.archived ? "restore" : "archive", complaintId: selected.dbId, complaintNo: selected.id });
  }
  async function submitChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingChange || !changeReason.trim()) return;
    const { action: changeAction, complaintId, status: nextStatus, ownerStaffId } = pendingChange;
    const payload = changeAction === "update"
      ? { action: changeAction, complaintId, status: nextStatus, ownerStaffId, reason: changeReason.trim() }
      : { action: changeAction, complaintId, reason: changeReason.trim() };
    const success = changeAction === "update" ? "Complaint updated." : changeAction === "restore" ? "Complaint restored." : "Complaint archived; evidence retained.";
    if (await action(payload, success)) { setPendingChange(null); setChangeReason(""); }
  }
  return <div className={styles.page}>
    <section className={styles.hero}><div><p className={styles.eyebrow}>{page.module}</p><h1>{page.title}</h1><p>One place to receive, prioritize, resolve and review parent concerns.</p></div><div className={styles.heroActions}><button className={styles.secondaryButton} disabled={!filtered.length} onClick={exportCsv}><Download size={15} />Export CSV</button><button className={styles.primaryButton} disabled={!canManage} onClick={() => setFormOpen(true)}><Plus size={15} />New complaint</button></div></section>
    {error ? <div className={styles.error} role="alert"><AlertTriangle size={17} />{error}</div> : null}{notice ? <div className={styles.notice} role="status"><CheckCircle2 size={17} />{notice}</div> : null}
    <section className={styles.metrics} aria-label="Complaint summary"><article><MessageSquare size={19} /><small>Open complaints</small><strong>{metrics.open}</strong><span>Awaiting resolution</span></article><article><Clock3 size={19} /><small>In progress</small><strong>{metrics.progress}</strong><span>Owners responding</span></article><article><AlertTriangle size={19} /><small>Overdue</small><strong>{metrics.overdue}</strong><span>Need timely review</span></article><article><CheckCircle2 size={19} /><small>Resolved or closed</small><strong>{metrics.resolved}</strong><span>Recorded outcomes</span></article></section>
    <nav className={styles.queueTabs} aria-label="Complaint queues">{["All Complaints", "My Queue", "Overdue", "Restricted Review", "Archived"].map((item) => <button className={activeTab === item ? styles.activeQueue : ""} key={item} onClick={() => setActiveTab(item)}>{item}{item === "Overdue" && metrics.overdue ? <b>{metrics.overdue}</b> : null}</button>)}</nav>
    <section className={styles.workspace}><div className={styles.listPanel}><div className={styles.filters}><label className={styles.search}><Search size={16} /><input aria-label="Search complaints" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search ID, parent, child or subject" /></label><select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Filter by status"><option>All statuses</option>{statuses.map((item) => <option key={item}>{item}</option>)}</select><select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Filter by category"><option>All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}</select></div><div className={styles.listHead}><div><strong>{filtered.length} complaints</strong><span>Recent activity first</span></div><span>Response deadline</span></div><div className={styles.complaintList}>{filtered.map((row) => <button className={`${styles.complaintCard} ${selected?.id === row.id ? styles.selected : ""}`} onClick={() => { setSelectedId(row.id); setShowAudit(false); setPendingChange(null); }} key={row.id}><div className={styles.cardTop}><span className={styles.id}>{row.id}</span><span className={`${styles.priority} ${styles[row.priority.toLowerCase()]}`}>{row.priority}</span>{row.confidential ? <LockKeyhole size={14} aria-label="Restricted" /> : null}</div><strong>{row.subject}</strong><p>{row.parent} · {row.child}</p><div className={styles.cardMeta}><span className={`${styles.status} ${styles[row.status.toLowerCase().replace(" ", "")]}`}>{row.status}</span><span className={row.overdue ? styles.overdue : ""}><Clock3 size={13} />{row.due}</span><span><Paperclip size={13} />{row.attachments}</span></div></button>)}{!filtered.length ? <div className={styles.empty}><Search size={24} /><strong>{loading ? "Loading complaints…" : "No complaints found"}</strong><span>Adjust filters or create a new complaint.</span></div> : null}</div></div>
      <aside className={styles.detailPanel} aria-label="Selected complaint details">{selected ? <>{selected.confidential ? <div className={styles.restricted}><ShieldCheck size={18} /><div><strong>Restricted complaint</strong><span>Only administrators can view this record and its evidence.</span></div></div> : null}<div className={styles.detailHeader}><div><span>{selected.id} · {selected.category} · {selected.campus}</span><h2>{selected.subject}</h2><p>Submitted by {selected.parent} · updated {selected.updated}</p></div><button className={styles.iconButton} aria-label="View activity history" onClick={() => setShowAudit(!showAudit)}><Eye size={18} /></button></div><div className={styles.workflow} aria-label="Complaint workflow">{["Open", "In Progress", "Resolved", "Closed"].map((step, index) => <div className={`${styles.step} ${statuses.indexOf(selected.status) >= index && selected.status !== "Reopened" ? styles.done : ""}`} key={step}><span>{statuses.indexOf(selected.status) > index ? <CheckCircle2 size={14} /> : index + 1}</span><small>{step}</small></div>)}</div><div className={styles.description}><p>{selected.description}</p><div><span><UserRoundCheck size={14} />Owner: <strong>{selected.owner}</strong></span><span className={selected.overdue ? styles.overdue : ""}><Clock3 size={14} />{selected.due}</span></div></div>{showAudit ? <div className={styles.audit}><strong>Activity history</strong>{detail.events.map((event) => <p key={event.id}><b>{event.action}</b> · {event.actor} · {formatDate(event.createdAt)}{event.reason ? ` · ${event.reason}` : ""}</p>)}{!detail.events.length ? <p>No activity recorded yet.</p> : null}</div> : null}<div className={styles.assignment}><label>Assigned owner<select disabled={!canManage || selected.archived || selected.confidential || busy} value={selected.ownerStaffId || ""} onChange={(event) => update(selected.status === "Open" ? "In Progress" : selected.status, event.target.value ? Number(event.target.value) : null)}><option value="">Unassigned / admin review</option>{staff.filter((person) => person.campus === selected.campus).map((person) => <option value={person.id} key={person.id}>{person.name}</option>)}</select></label><label>Status<select disabled={!canManage || selected.archived || busy} value={selected.status} onChange={(event) => update(event.target.value as Status, selected.ownerStaffId)}>{[selected.status, ...nextStatuses[selected.status]].map((item) => <option key={item}>{item}</option>)}</select></label></div>{selected.overdue && !selected.escalatedTaskId && !selected.archived && canManage ? <button className={styles.escalate} disabled={busy} onClick={() => void action({ action: "escalate", complaintId: selected.dbId }, "Escalation task created for admin review.")}><AlertTriangle size={16} /><span><strong>Overdue response</strong><small>Create an urgent linked task</small></span></button> : null}{selected.escalatedTaskId ? <div className={styles.escalated}>Linked escalation task #{selected.escalatedTaskId}</div> : null}<div className={styles.conversation}><div className={styles.replyTabs}><button className={replyMode === "Parent" ? styles.activeReply : ""} onClick={() => setReplyMode("Parent")}>Parent-visible reply</button><button className={replyMode === "Internal" ? styles.activeReply : ""} onClick={() => setReplyMode("Internal")}><LockKeyhole size={13} />Internal note</button></div><div className={styles.messages}>{detail.messages.map((message) => <div className={styles.message} key={message.id}><span className={styles.avatar}>{message.authorName.slice(0, 2).toUpperCase()}</span><div><strong>{message.authorName} <small>· {message.visibility}</small></strong><p>{message.body}</p><small>{formatDate(message.createdAt)}</small></div></div>)}{!detail.messages.length ? <p className={styles.noMessages}>No replies or internal notes yet.</p> : null}</div><div className={styles.replyBox}><textarea value={reply} disabled={!canManage || selected.archived} onChange={(event) => setReply(event.target.value)} placeholder={replyMode === "Parent" ? "Record a response for the parent…" : "Write a staff-only note…"} /><div><input ref={fileRef} type="file" multiple accept=".png,.jpg,.jpeg,.pdf,.docx" hidden onChange={(event) => { void attach(event.target.files); event.target.value = ""; }} /><button className={styles.secondaryButton} disabled={!canManage || selected.archived || busy} onClick={() => fileRef.current?.click()}><Paperclip size={14} />Attach</button><button className={styles.primaryButton} disabled={!canManage || selected.archived || busy || !reply.trim()} onClick={() => void postReply()}><Send size={14} />{replyMode === "Parent" ? "Record reply" : "Save note"}</button></div></div></div><div className={styles.evidence}><FileText size={17} /><div><strong>Evidence & records</strong><span>{detail.attachments.length} file(s) retained with the complaint.</span><div className={styles.files}>{detail.attachments.map((file) => <a href={`/api/parent-complaints?attachment=${file.id}`} key={file.id}>{file.filename} <small>({Math.ceil(file.byteSize / 1024)} KB)</small></a>)}</div></div>{canManage ? <button className={styles.secondaryButton} disabled={busy || (!selected.archived && !["Resolved", "Closed"].includes(selected.status))} title={!selected.archived && !["Resolved", "Closed"].includes(selected.status) ? "Resolve or close this complaint before archiving" : undefined} onClick={toggleArchive}>{selected.archived ? <RotateCcw size={14} /> : <Archive size={14} />}{selected.archived ? "Restore" : "Archive"}</button> : null}</div></> : <div className={styles.empty}><MessageSquare size={28} /><strong>Select a complaint</strong><span>The details and history will appear here.</span></div>}</aside>
    </section>
    {pendingChange ? <div className={styles.backdrop} onMouseDown={() => !busy && setPendingChange(null)}>
      <form className={`${styles.modal} ${styles.reasonModal}`} role="dialog" aria-modal="true" aria-labelledby="change-reason-title" onSubmit={(event) => void submitChange(event)} onMouseDown={(event) => event.stopPropagation()}>
        <div className={styles.modalHead}><div><p className={styles.eyebrow}>COMPLAINT HISTORY</p><h2 id="change-reason-title">{pendingChange.action === "update" ? `Change status to ${pendingChange.status}` : pendingChange.action === "archive" ? "Archive complaint" : "Restore complaint"}</h2><span>{pendingChange.complaintNo} · This reason will be saved in the activity history.</span></div><button type="button" className={styles.iconButton} disabled={busy} onClick={() => setPendingChange(null)} aria-label="Close"><X size={18} /></button></div>
        <label className={styles.reasonField}>Reason for change *<textarea autoFocus required maxLength={500} rows={4} value={changeReason} onChange={(event) => setChangeReason(event.target.value)} placeholder="Explain why this change is needed" /></label>
        <div className={styles.heroActions}><button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setPendingChange(null)}>Cancel</button><button type="submit" className={styles.primaryButton} disabled={busy || !changeReason.trim()}>{busy ? "Saving…" : "Save change"}</button></div>
      </form>
    </div> : null}
    {formOpen ? <div className={styles.backdrop} onMouseDown={() => setFormOpen(false)}><form className={styles.modal} onSubmit={(event) => void createComplaint(event)} onMouseDown={(event) => event.stopPropagation()}><div className={styles.modalHead}><div><p className={styles.eyebrow}>COMPLAINT INTAKE</p><h2>New parent complaint</h2><span>A complaint ID and response deadline are assigned on submission.</span></div><button type="button" className={styles.iconButton} onClick={() => setFormOpen(false)} aria-label="Close"><X size={18} /></button></div><div className={styles.formGrid}><label>Parent *<input name="parent" required maxLength={160} /></label><label>Child, if relevant<input name="child" maxLength={160} /></label><label>Campus *<select name="campus" required defaultValue={campuses[0] || ""}><option value="">Choose campus</option>{campuses.map((name) => <option key={name}>{name}</option>)}</select></label><label>Category *<select name="category" required>{categories.map((item) => <option key={item}>{item}</option>)}</select></label><label>Priority<select name="priority" defaultValue="Medium"><option>Low</option><option>Medium</option><option>High</option><option>Urgent</option></select></label><label>Attachments<input name="files" type="file" multiple accept=".png,.jpg,.jpeg,.pdf,.docx" /></label><label className={styles.full}>Subject *<input name="subject" required maxLength={200} /></label><label className={styles.full}>Description *<textarea name="description" required rows={4} /></label><label className={styles.check}><input name="confidential" type="checkbox" />Restricted to administrators</label></div><div className={styles.routeNote}><ShieldCheck size={17} />Student Welfare complaints are always restricted. Files are kept with the complaint record.</div><div className={styles.heroActions}><button type="button" className={styles.secondaryButton} onClick={() => setFormOpen(false)}>Cancel</button><button className={styles.primaryButton} disabled={busy} type="submit"><Plus size={15} />Submit complaint</button></div></form></div> : null}
  </div>;
}
