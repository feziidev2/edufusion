"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, KeyboardEvent } from "react";
import {
  AlertTriangle,
  ChevronDown,
  CheckCircle2,
  ClipboardList,
  Clock3,
  Eye,
  FileText,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Settings,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
const STATUSES = [
  "Open",
  "In Progress",
  "Submitted for Review",
  "Completed",
  "Reopened",
  "Cancelled",
];
const PRIORITIES = ["Low", "Medium", "High", "Urgent"];
type Task = {
  id: number;
  taskNo: string;
  title: string;
  description: string;
  assigneeUserId: number;
  assigneeStaffId: number;
  assignee: string;
  campus: string;
  priority: string;
  dueAt: string;
  relatedType: string;
  relatedReference: string;
  status: string;
  progress: number;
  createdByUserId: number;
  createdBy: string;
  createdAt: string;
  overdue: number;
};
type User = { id: number; name: string; email: string; role: string };
type StaffAssignee = { id: number; name: string; email: string; campus: string; status: string; employeeId: string; userId?: number };
type Detail = {
  checklist: {
    id: number;
    label: string;
    completed: number;
    completedBy: string;
  }[];
  comments: {
    id: number;
    authorName: string;
    body: string;
    createdAt: string;
  }[];
  attachments: {
    id: number;
    commentId: number;
    filename: string;
    uploadedBy: string;
  }[];
  events: {
    id: number;
    eventType: string;
    oldValue: string;
    newValue: string;
    reason: string;
    actor: string;
    happenedAt: string;
  }[];
};
type Payload = {
  tasks: Task[];
  users: User[];
  staffAssignees: StaffAssignee[];
  reminderHours: number;
  selectedDetails: Detail | null;
  currentUserId: number;
};
type Draft = {
  title: string;
  description: string;
  assigneeKey: string;
  campus: string;
  priority: string;
  dueAt: string;
  relatedType: string;
  relatedReference: string;
  checklistText: string;
  attachment: null | { filename: string; dataUrl: string };
};
const emptyDraft: Draft = {
  title: "",
  description: "",
  assigneeKey: "",
  campus: "Main Campus",
  priority: "Medium",
  dueAt: "",
  relatedType: "None",
  relatedReference: "",
  checklistText: "",
  attachment: null,
};
async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}
const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Attachment could not be read."));
    r.readAsDataURL(file);
  });
const tone = (status: string) =>
  status === "Completed"
    ? "present"
    : status === "Cancelled"
      ? "absent"
      : status === "Submitted for Review"
        ? "info"
        : "late";
const taskAssigneeKey = (task: Task) =>
  task.assigneeStaffId > 0
    ? `staff:${task.assigneeStaffId}`
    : `user:${task.assigneeUserId}`;
const assigneePayload = (key: string) => {
  const [kind, rawId] = key.split(":");
  const id = Number(rawId);
  return kind === "staff" ? { assigneeStaffId: id } : { assigneeUserId: id };
};
export default function TaskManagementView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null),
    [selected, setSelected] = useState<Task | null>(null),
    [detail, setDetail] = useState<Detail | null>(null),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState("All"),
    [mine, setMine] = useState(false),
    [formOpen, setFormOpen] = useState(false),
    [assigneeQuery, setAssigneeQuery] = useState(""),
    [assigneeOpen, setAssigneeOpen] = useState(false),
    [assigneeIndex, setAssigneeIndex] = useState(0),
    [assigneeMissing, setAssigneeMissing] = useState(false),
    [draft, setDraft] = useState<Draft>(emptyDraft),
    [comment, setComment] = useState(""),
    [evidence, setEvidence] = useState<Draft["attachment"]>(null),
    [workflow, setWorkflow] = useState({
      status: "Open",
      progress: "0",
      reason: "",
      dueAt: "",
      assigneeKey: "",
    });
  const assigneeInputRef = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const p = new URLSearchParams();
      if (search.trim()) p.set("q", search.trim());
      if (status !== "All") p.set("status", status);
      if (mine) p.set("mine", "1");
      const d = (await api(`/api/tasks?${p}`)) as Payload;
      setData(d);
      window.dispatchEvent(new Event("tasks-updated"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Tasks could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [mine, search, status]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  const open = async (row: Task) => {
    setSelected(row);
    setWorkflow({
      status: row.status,
      progress: String(row.progress),
      reason: "",
      dueAt: row.dueAt,
      assigneeKey: taskAssigneeKey(row),
    });
    setError("");
    try {
      const d = (await api(`/api/tasks?id=${row.id}`)) as Payload;
      setDetail(d.selectedDetails);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Task details could not be loaded.",
      );
    }
  };
  const file = async (
    event: ChangeEvent<HTMLInputElement>,
    setter: (v: Draft["attachment"]) => void,
  ) => {
    const f = event.target.files?.[0];
    if (!f) return;
    if (f.size > 3_000_000) {
      setError("Attachment must be 3 MB or smaller.");
      return;
    }
    setter({ filename: f.name, dataUrl: await readFile(f) });
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.assigneeKey) {
      setAssigneeMissing(true);
      setAssigneeOpen(true);
      assigneeInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api("/api/tasks", {
        method: "POST",
        body: JSON.stringify({
          ...draft,
          ...assigneePayload(draft.assigneeKey),
          checklist: draft.checklistText
            .split("\n")
            .map((v) => v.trim())
            .filter(Boolean),
        }),
      });
      setDraft(emptyDraft);
      setAssigneeQuery("");
      setAssigneeOpen(false);
      setAssigneeMissing(false);
      setFormOpen(false);
      setNotice("Task created. Assignees with a linked account receive an in-app notification.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Task could not be created.");
    } finally {
      setSaving(false);
    }
  };
  const staffAssignees = data?.staffAssignees ?? [];
  const availableAssignees = [
    ...staffAssignees.map((staff) => ({
      key: `staff:${staff.id}`,
      name: staff.name,
      detail: `${staff.employeeId} · ${staff.campus}`,
      email: staff.email,
    })),
    ...(data?.users ?? [])
      .filter((user) => user.role === "admin" || user.role === "staff")
      .map((user) => ({
        key: `user:${user.id}`,
        name: user.name,
        detail: user.role,
        email: user.email,
      })),
  ];
  const matchingAssignees = availableAssignees.filter((person) =>
    `${person.name} ${person.detail} ${person.email}`
      .toLocaleLowerCase()
      .includes(assigneeQuery.trim().toLocaleLowerCase()),
  );
  const selectedAssignee = availableAssignees.find(
    (person) => person.key === draft.assigneeKey,
  );
  const chooseAssignee = (key: string) => {
    setDraft((current) => ({ ...current, assigneeKey: key }));
    setAssigneeQuery("");
    setAssigneeOpen(false);
    setAssigneeMissing(false);
  };
  const assigneeKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setAssigneeOpen(false);
      setAssigneeQuery("");
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setAssigneeOpen(true);
      setAssigneeIndex((index) =>
        event.key === "ArrowDown"
          ? Math.max(0, Math.min(index + 1, matchingAssignees.length - 1))
          : Math.max(index - 1, 0),
      );
    } else if (event.key === "Enter" && assigneeOpen) {
      event.preventDefault();
      const choice = matchingAssignees[assigneeIndex];
      if (choice) chooseAssignee(choice.key);
    }
  };
  const act = async (payload: Record<string, unknown>) => {
    if (!selected) return;
    setSaving(true);
    setError("");
    try {
      await api("/api/tasks", {
        method: "PATCH",
        body: JSON.stringify({ id: selected.id, ...payload }),
      });
      setNotice("Task updated.");
      await load();
      const d = (await api(`/api/tasks?id=${selected.id}`)) as Payload;
      const row = d.tasks.find((t) => t.id === selected.id) || null;
      setSelected(row);
      setDetail(d.selectedDetails);
      if (row)
        setWorkflow({
          status: row.status,
          progress: String(row.progress),
          reason: "",
          dueAt: row.dueAt,
          assigneeKey: taskAssigneeKey(row),
        });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Task could not be updated.");
    } finally {
      setSaving(false);
    }
  };
  const addComment = async () => {
    await act({ action: "comment", comment, attachment: evidence });
    setComment("");
    setEvidence(null);
  };
  const settings = async () => {
    const raw = window.prompt(
      "Remind task manager every how many hours after a task becomes overdue?",
      String(data?.reminderHours ?? 24),
    );
    if (!raw) return;
    try {
      const r = (await api("/api/tasks", {
        method: "PATCH",
        body: JSON.stringify({
          action: "settings",
          reminderHours: Number(raw),
        }),
      })) as { reminderHours: number };
      setData((c) => (c ? { ...c, reminderHours: r.reminderHours } : c));
      setNotice(`Manager reminder set to ${r.reminderHours} hours.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Setting could not be saved.");
    }
  };
  const tasks = data?.tasks ?? [],
    incomplete = tasks.filter(
      (t) => !["Completed", "Cancelled"].includes(t.status),
    ).length,
    overdue = tasks.filter((t) => t.overdue).length,
    review = tasks.filter((t) => t.status === "Submitted for Review").length,
    completed = tasks.filter((t) => t.status === "Completed").length;
  return (
    <section className="promotion-page task-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={() => void settings()}>
            <Settings size={15} />
            Reminder: {data?.reminderHours ?? 24}h
          </button>
          <button className="btn primary" onClick={() => setFormOpen(true)}>
            <Plus size={15} />
            Create Task
          </button>
        </div>
      </section>
      <section className="metric-grid">
        <article className="metric tone-blue">
          <ClipboardList size={18} />
          <span>Visible Tasks</span>
          <strong>{tasks.length}</strong>
          <small>Current filters</small>
        </article>
        <article className="metric tone-orange">
          <Clock3 size={18} />
          <span>Incomplete</span>
          <strong>{incomplete}</strong>
          <small>Assigned/open work</small>
        </article>
        <article className="metric tone-red">
          <AlertTriangle size={18} />
          <span>Overdue</span>
          <strong>{overdue}</strong>
          <small>Past deadline</small>
        </article>
        <article className="metric tone-purple">
          <Eye size={18} />
          <span>For Review</span>
          <strong>{review}</strong>
          <small>Awaiting reviewer</small>
        </article>
        <article className="metric tone-green">
          <CheckCircle2 size={18} />
          <span>Completed</span>
          <strong>{completed}</strong>
          <small>Accepted tasks</small>
        </article>
      </section>
      {error ? <div className="form-message error">{error}</div> : null}
      {notice ? <div className="form-message saved">{notice}</div> : null}
      <article className="advanced-search promotion-controls">
        <div className="records-filter-grid task-filter-grid">
          <label>
            <span>Search</span>
            <div className="search-inline">
              <Search size={15} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Task, assignee, reference..."
              />
            </div>
          </label>
          <label>
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option>All</option>
              {STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="task-mine">
            <input
              type="checkbox"
              checked={mine}
              onChange={(e) => setMine(e.target.checked)}
            />
            <span>Assigned to me</span>
          </label>
          <button
            className="btn primary"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw size={14} />
            {loading ? "Loading..." : "Apply"}
          </button>
        </div>
      </article>
      <div className="task-layout">
        <article className="records-table-card">
          <div className="promotion-table-head">
            <div>
              <h2>Task Board</h2>
              <p>{tasks.length} task(s)</p>
            </div>
          </div>
          <div className="records-table task-table">
            <div className="records-row fee-head">
              <span>Task</span>
              <span>Assignee</span>
              <span>Priority</span>
              <span>Due</span>
              <span>Status</span>
              <span />
            </div>
            {tasks.length ? (
              tasks.map((t) => (
                <div
                  className={`records-row fee-row ${t.overdue ? "task-overdue" : ""}`}
                  key={t.id}
                >
                  <span>
                    <strong>{t.title}</strong>
                    <small>
                      {t.taskNo}
                      {t.relatedReference
                        ? ` · ${t.relatedType}: ${t.relatedReference}`
                        : ""}
                    </small>
                  </span>
                  <span>
                    {t.assignee}
                    <small>{t.campus}</small>
                  </span>
                  <span>
                    <b className={`task-priority ${t.priority.toLowerCase()}`}>
                      {t.priority}
                    </b>
                  </span>
                  <span>
                    {t.dueAt.replace("T", " ")}
                    <small>
                      {t.overdue ? "OVERDUE" : `${t.progress}% progress`}
                    </small>
                  </span>
                  <span>
                    <b className={`status ${tone(t.status)}`}>{t.status}</b>
                  </span>
                  <span>
                    <button
                      className="btn secondary icon-only"
                      aria-label={`View ${t.title}`}
                      onClick={() => void open(t)}
                    >
                      <Eye size={15} />
                    </button>
                  </span>
                </div>
              ))
            ) : (
              <div className="records-row fee-row">
                <span>No tasks found.</span>
                <span />
                <span />
                <span />
                <span />
                <span />
              </div>
            )}
          </div>
        </article>
        <aside className="task-detail">
          {selected && detail ? (
            <>
              <div className="staff-section-heading">
                <div>
                  <h3>{selected.title}</h3>
                  <p>
                    {selected.taskNo} · {selected.assignee}
                  </p>
                </div>
                <button
                  className="icon-btn"
                  onClick={() => {
                    setSelected(null);
                    setDetail(null);
                  }}
                >
                  <X size={17} />
                </button>
              </div>
              <p>{selected.description || "No description."}</p>
              <div className="task-progress">
                <span style={{ width: `${selected.progress}%` }} />
              </div>
              <small>
                {selected.progress}% complete · due{" "}
                {selected.dueAt.replace("T", " ")}
              </small>
              <label>
                <span>Status</span>
                <select
                  value={workflow.status}
                  onChange={(e) =>
                    setWorkflow({ ...workflow, status: e.target.value })
                  }
                >
                  {STATUSES.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Progress</span>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={workflow.progress}
                  onChange={(e) =>
                    setWorkflow({ ...workflow, progress: e.target.value })
                  }
                />
              </label>
              <label>
                <span>Reason (required for reopen/cancel)</span>
                <input
                  value={workflow.reason}
                  onChange={(e) =>
                    setWorkflow({ ...workflow, reason: e.target.value })
                  }
                />
              </label>
              <button
                className="btn primary"
                disabled={saving}
                onClick={() =>
                  void act({
                    status: workflow.status,
                    progress: Number(workflow.progress),
                    reason: workflow.reason,
                  })
                }
              >
                Save Progress / Status
              </button>
              <h4>Assignment & Deadline</h4>
              <label>
                <span>Assignee</span>
                <select
                  value={workflow.assigneeKey}
                  onChange={(e) => setWorkflow({ ...workflow, assigneeKey: e.target.value })}
                >
                  {availableAssignees.map((person) => <option key={person.key} value={person.key}>{person.name} · {person.detail}</option>)}
                </select>
              </label>
              <button
                className="btn secondary"
                disabled={saving || workflow.assigneeKey === taskAssigneeKey(selected)}
                onClick={() => void act({ action: "reassign", ...assigneePayload(workflow.assigneeKey), reason: workflow.reason || "Reassigned by manager" })}
              >
                Reassign
              </button>
              <label>
                <span>Deadline</span>
                <input type="datetime-local" value={workflow.dueAt} onChange={(e) => setWorkflow({ ...workflow, dueAt: e.target.value })} />
              </label>
              <button
                className="btn secondary"
                disabled={saving || workflow.dueAt === selected.dueAt}
                onClick={() => void act({ action: "deadline", dueAt: workflow.dueAt, reason: workflow.reason || "Deadline updated by manager" })}
              >
                Change Deadline
              </button>
              <h4>Checklist</h4>
              {detail.checklist.length ? (
                detail.checklist.map((i) => (
                  <label className="task-check" key={i.id}>
                    <input
                      type="checkbox"
                      checked={Boolean(i.completed)}
                      onChange={(e) =>
                        void act({
                          action: "checklist",
                          itemId: i.id,
                          completed: e.target.checked,
                        })
                      }
                    />
                    <span>{i.label}</span>
                  </label>
                ))
              ) : (
                <small>No checklist items.</small>
              )}
              <h4>Comments & Evidence</h4>
              <textarea
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Progress update or review note..."
              />
              <input type="file" onChange={(e) => void file(e, setEvidence)} />
              <small>
                {evidence?.filename || "Optional evidence attachment"}
              </small>
              <button
                className="btn secondary"
                disabled={!comment.trim() || saving}
                onClick={() => void addComment()}
              >
                <MessageSquare size={14} />
                Add Comment
              </button>
              {detail.comments.map((c) => (
                <div className="task-comment" key={c.id}>
                  <strong>{c.authorName}</strong>
                  <small>{c.createdAt}</small>
                  <p>{c.body}</p>
                </div>
              ))}
              {detail.attachments.map((a) => (
                <a
                  className="task-file"
                  href={`/api/tasks/attachments/${a.id}`}
                  target="_blank"
                  rel="noreferrer"
                  key={a.id}
                >
                  <FileText size={14} />
                  {a.filename}
                </a>
              ))}
              <h4>Audit History</h4>
              {detail.events.map((e) => (
                <div className="task-event" key={e.id}>
                  <strong>{e.eventType}</strong>
                  <small>
                    {e.happenedAt} · {e.actor}
                  </small>
                  <p>
                    {e.oldValue && e.newValue
                      ? `${e.oldValue} → ${e.newValue}`
                      : e.newValue}{" "}
                    {e.reason}
                  </p>
                </div>
              ))}
            </>
          ) : (
            <div className="job-detail-empty">
              <ClipboardList size={32} />
              <strong>Select a task</strong>
              <span>
                Review progress, checklist, comments, evidence and audit
                history.
              </span>
            </div>
          )}
        </aside>
      </div>
      {formOpen ? (
        <div className="xml-modal-backdrop">
          <form className="xml-modal task-modal" onSubmit={create}>
            <div className="xml-modal-head">
              <div>
                <h2>Create & Assign Task</h2>
                <p>All active staff can be assigned. Linked accounts receive an in-app notification.</p>
              </div>
              <button
                className="icon-btn"
                type="button"
                onClick={() => setFormOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="task-form-grid">
              <label>
                <span>Title *</span>
                <input
                  required
                  value={draft.title}
                  onChange={(e) =>
                    setDraft({ ...draft, title: e.target.value })
                  }
                />
              </label>
              <div
                className="task-assignee-field"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    setAssigneeOpen(false);
                    setAssigneeQuery("");
                  }
                }}
              >
                <label htmlFor="task-assignee-search">Assignee *</label>
                <div className="task-assignee-combobox">
                  <div className="task-assignee-search">
                    <Search size={16} aria-hidden="true" />
                    <input
                      ref={assigneeInputRef}
                      id="task-assignee-search"
                      type="text"
                      role="combobox"
                      autoComplete="off"
                      aria-autocomplete="list"
                      aria-expanded={assigneeOpen}
                      aria-controls="task-assignee-options"
                      aria-activedescendant={
                        assigneeOpen && matchingAssignees[assigneeIndex]
                          ? `task-assignee-option-${matchingAssignees[assigneeIndex].key.replace(":", "-")}`
                          : undefined
                      }
                      aria-invalid={assigneeMissing}
                      placeholder="Select or search staff"
                      value={assigneeOpen ? assigneeQuery : selectedAssignee ? `${selectedAssignee.name} · ${selectedAssignee.detail}` : ""}
                      onFocus={() => {
                        setAssigneeOpen(true);
                        setAssigneeQuery("");
                        setAssigneeIndex(0);
                      }}
                      onChange={(event) => {
                        setAssigneeQuery(event.target.value);
                        setAssigneeIndex(0);
                        setAssigneeOpen(true);
                      }}
                      onKeyDown={assigneeKeyDown}
                    />
                    <button
                      type="button"
                      aria-label="Show assignees"
                      aria-expanded={assigneeOpen}
                      onClick={() => {
                        if (assigneeOpen) {
                          setAssigneeOpen(false);
                          assigneeInputRef.current?.blur();
                        } else {
                          setAssigneeOpen(true);
                          setAssigneeQuery("");
                          setAssigneeIndex(0);
                          assigneeInputRef.current?.focus();
                        }
                      }}
                    >
                      <ChevronDown size={16} aria-hidden="true" />
                    </button>
                  </div>
                  {assigneeOpen ? (
                    <div className="task-assignee-popover">
                      <div id="task-assignee-options" role="listbox" aria-label="Assignees">
                        {matchingAssignees.length ? matchingAssignees.map((person, index) => (
                          <button
                            type="button"
                            role="option"
                            id={`task-assignee-option-${person.key.replace(":", "-")}`}
                            aria-selected={draft.assigneeKey === person.key}
                            className={index === assigneeIndex ? "active" : ""}
                            key={person.key}
                            onMouseEnter={() => setAssigneeIndex(index)}
                            onClick={() => chooseAssignee(person.key)}
                          >
                            <strong>{person.name}</strong>
                            <small>{person.detail}</small>
                          </button>
                        )) : <p className="task-assignee-empty">No matching staff or users</p>}
                      </div>
                      <small className="task-assignee-count">{matchingAssignees.length} of {availableAssignees.length} people</small>
                    </div>
                  ) : null}
                </div>
                {assigneeMissing ? <small className="task-assignee-error">Select an assignee.</small> : null}
              </div>
              <label className="wide">
                <span>Description</span>
                <textarea
                  rows={3}
                  value={draft.description}
                  onChange={(e) =>
                    setDraft({ ...draft, description: e.target.value })
                  }
                />
              </label>
              <label>
                <span>Campus *</span>
                <input
                  required
                  value={draft.campus}
                  onChange={(e) =>
                    setDraft({ ...draft, campus: e.target.value })
                  }
                />
              </label>
              <label>
                <span>Priority *</span>
                <select
                  value={draft.priority}
                  onChange={(e) =>
                    setDraft({ ...draft, priority: e.target.value })
                  }
                >
                  {PRIORITIES.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Due date/time *</span>
                <input
                  required
                  type="datetime-local"
                  value={draft.dueAt}
                  onChange={(e) =>
                    setDraft({ ...draft, dueAt: e.target.value })
                  }
                />
              </label>
              <label>
                <span>Related to</span>
                <select
                  value={draft.relatedType}
                  onChange={(e) =>
                    setDraft({ ...draft, relatedType: e.target.value })
                  }
                >
                  {["None", "Student", "Staff", "Complaint"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label className="wide">
                <span>Related reference</span>
                <input
                  value={draft.relatedReference}
                  onChange={(e) =>
                    setDraft({ ...draft, relatedReference: e.target.value })
                  }
                  placeholder="Student ID, staff ID or complaint number"
                />
              </label>
              <label className="wide">
                <span>Checklist (one item per line)</span>
                <textarea
                  rows={4}
                  value={draft.checklistText}
                  onChange={(e) =>
                    setDraft({ ...draft, checklistText: e.target.value })
                  }
                />
              </label>
              <label className="wide">
                <span>Attachment (max 3 MB)</span>
                <input
                  type="file"
                  onChange={(e) =>
                    void file(e, (v) => setDraft({ ...draft, attachment: v }))
                  }
                />
                <small>
                  {draft.attachment?.filename || "No attachment selected"}
                </small>
              </label>
            </div>
            <div className="xml-modal-foot">
              <button
                type="button"
                className="btn secondary"
                onClick={() => setFormOpen(false)}
              >
                Cancel
              </button>
              <button className="btn primary" disabled={saving}>
                {saving ? "Creating..." : "Create Task"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
}
