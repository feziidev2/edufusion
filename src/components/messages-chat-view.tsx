"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  Ban,
  CheckCheck,
  CheckCircle2,
  Inbox,
  MessageSquare,
  MessagesSquare,
  NotebookPen,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import local from "./messages-chat-view.module.css";

type Recipient = { role: string; id: number; name: string; label: string };
type Conversation = {
  id: number; subject: string; scope: string; studentId: number | null; studentName: string; admissionNo: string;
  creatorRole: string; creatorId: number; creatorName: string; targetRole: string; targetId: number; targetName: string;
  isInternal: boolean; status: string; lastMessageAt: string; createdAt: string; unread: number;
};
type Message = {
  id: number; conversationId: number; senderRole: string; senderId: number; senderName: string;
  body: string; attachment: string; attachmentName: string; deliveredAt: string; readAt: string; isInternal: boolean; createdAt: string;
};
type Audit = { id: number; actorRole: string; actorId: number; actorName: string; action: string; conversationId: number | null; messageId: number | null; detail: string; createdAt: string };
type Report = { id: number; reporterRole: string; reporterId: number; reporterName: string; messageId: number; conversationId: number; reason: string; status: string; reviewedBy: string; reviewedAt: string; createdAt: string };
type Block = { id: number; blockerRole: string; blockerId: number; blockedRole: string; blockedId: number; reason: string; createdAt: string };

type Mode = "inbox" | "internal" | "audit";

const MODES: { key: Mode; label: string; icon: typeof Inbox }[] = [
  { key: "inbox", label: "Inbox", icon: Inbox },
  { key: "internal", label: "Internal notes", icon: NotebookPen },
  { key: "audit", label: "Audit & reports", icon: ShieldAlert },
];

export default function MessagesChatView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<{ conversations: Conversation[]; recipients: Recipient[]; userRole: string; userName: string; userId: number; mode: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ msg: string; bad: boolean } | null>(null);
  const notify = (msg: string, bad = false) => { setToast({ msg, bad }); setTimeout(() => setToast(null), 8000); };

  const [mode, setMode] = useState<Mode>("inbox");
  const [openId, setOpenId] = useState<number | null>(null);
  const [thread, setThread] = useState<{ conversation: Conversation; messages: Message[] } | null>(null);
  const [body, setBody] = useState("");
  const [attachment, setAttachment] = useState("");
  const [attachmentName, setAttachmentName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  // create form
  const [subject, setSubject] = useState("");
  const [targetKey, setTargetKey] = useState("");
  const [studentId, setStudentId] = useState("");
  const [isInternal, setIsInternal] = useState(false);

  // admin audit
  const [audit, setAudit] = useState<Audit[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [blocks, setBlocks] = useState<Block[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ mode });
      const res = await fetch(`/api/messages-and-chat?${params.toString()}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Messages could not be loaded.");
      setData(payload as typeof data);
      if (mode === "audit") {
        const a = await fetch("/api/messages-and-chat?mode=audit", { cache: "no-store" }).then((r) => r.json());
        setAudit((a as { audit: Audit[] }).audit || []);
        setReports((a as { reports: Report[] }).reports || []);
        setBlocks((a as { blocks: Block[] }).blocks || []);
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Messages could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openThread = async (id: number) => {
    setOpenId(id);
    try {
      const res = await fetch(`/api/messages-and-chat?conversationId=${id}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Thread could not be loaded.");
      setThread({ conversation: (payload as { conversation: Conversation }).conversation, messages: (payload as { messages: Message[] }).messages });
    } catch (err) {
      notify(err instanceof Error ? err.message : "Thread could not be loaded.", true);
    }
  };

  const act = async (payloadBody: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/messages-and-chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payloadBody) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify((payload as { message?: string }).message || "Done.");
      await load();
      const created = (payload as { conversationId?: unknown }).conversationId;
      if (typeof created === "number") await openThread(created);
      else if (openId) await openThread(openId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", true);
    }
  };

  const send = async () => {
    if (!openId || (!body.trim() && !attachment)) return;
    await act({ kind: "send", conversationId: openId, body: body.trim(), attachment: attachment || undefined, attachmentName });
    setBody("");
    setAttachment("");
    setAttachmentName("");
    if (fileRef.current) fileRef.current.value = "";
  };

  const create = async () => {
    if (!subject.trim() || !targetKey) return notify("Subject and recipient are required.", true);
    const [role, id] = targetKey.split("||");
    await act({ kind: "create", subject: subject.trim(), targetRole: role, targetId: Number(id), studentId: studentId ? Number(studentId) : undefined, isInternal });
    setSubject("");
    setTargetKey("");
    setStudentId("");
    setIsInternal(false);
  };

  const pickFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 2_500_000) return notify("Attachment must be under 2.5 MB.", true);
    const r = new FileReader();
    r.onload = () => { setAttachment(String(r.result)); setAttachmentName(file.name); };
    r.readAsDataURL(file);
  };

  const reportMsg = async (m: Message) => {
    const reason = window.prompt("Report this message — reason:") ?? null;
    if (reason === null || !reason.trim()) return;
    await act({ kind: "report", messageId: m.id, conversationId: m.conversationId, reason: reason.trim() });
  };

  const isMine = (m: Message) => m.senderRole === data?.userRole && m.senderId === data?.userId;

  const conversations = data?.conversations ?? [];
  const unreadTotal = conversations.reduce((sum, c) => sum + (c.unread || 0), 0);
  const openTotal = conversations.filter((c) => c.status === "Open").length;
  const resolvedTotal = conversations.filter((c) => c.status === "Resolved").length;

  const isAdmin = data?.userRole === "admin";
  const isStaff = data?.userRole === "staff";
  const isParent = data?.userRole === "parent";

  const statusTag = (status: string) =>
    status === "Open" ? local.tagGreen : status === "Resolved" ? local.tagSlate : local.tagAmber;

  const stepTitle = (n: string, title: string, sub: string) => (
    <div className={local.panelTitle}>
      <span className={local.step}>{n}</span>
      <div>
        <h2>{title}</h2>
        <p>{sub}</p>
      </div>
    </div>
  );

  return (
    <section className={local.page}>
      {/* ================= hero ================= */}
      <header className={local.hero}>
        <div className={local.heroCopy}>
          <p className={local.eyebrow}><MessagesSquare size={16} /> {page.module}</p>
          <h1>Messages &amp; Chat</h1>
          <p className={local.lead}>
            One thread per family, one source of truth. Start a conversation with an allowed teacher or the school office,
            reply in the thread, and close it when it is settled.
          </p>
          <div className={local.heroActions}>
            <a className={local.heroLink} href="#mc-compose"><Sparkles size={15} /> New conversation</a>
            <button className={local.heroBtn} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} />
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={local.art} aria-hidden="true">
          <div><MessageSquare size={34} strokeWidth={1.6} /></div>
          <span><Send size={24} strokeWidth={1.8} /></span>
        </div>
      </header>

      {/* ================= metrics ================= */}
      <div className={local.metrics} aria-label="Conversation summary">
        <div className={local.metric}><span><MessagesSquare size={17} aria-hidden="true" /></span><div><strong>{conversations.length}</strong><small>Threads</small></div></div>
        <div className={local.metric}><span><Inbox size={17} aria-hidden="true" /></span><div><strong>{openTotal}</strong><small>Open</small></div></div>
        <div className={local.metric}><span><CheckCircle2 size={17} aria-hidden="true" /></span><div><strong>{resolvedTotal}</strong><small>Resolved</small></div></div>
        <div className={local.metric}><span><MessageSquare size={17} aria-hidden="true" /></span><div><strong>{unreadTotal}</strong><small>Unread</small></div></div>
      </div>

      {/* ================= rules ================= */}
      <div className={local.notice}>
        <ShieldAlert size={16} />
        <div>
          <b>Messages &amp; Chat rules. </b>
          Parents may message teachers assigned to their child&apos;s class/section or the school office — never other students.
          Teachers see only their assigned families. Internal staff notes are a separate, staff-only thread.
          Blocking, abuse reporting and the full audit trail (admin) are available; bulk announcements stay in the notification modules.
        </div>
      </div>

      {/* ================= mode rail ================= */}
      {isAdmin ? (
        <nav aria-label="Messages workflow">
          <ol className={local.rail}>
            {MODES.map(({ key, label, icon: Icon }, index) => (
              <li key={key}>
                <button
                  aria-current={mode === key ? "page" : undefined}
                  className={`${local.railItem} ${mode === key ? local.railActive : ""}`}
                  onClick={() => setMode(key)}
                  type="button"
                >
                  <span className={local.railDot}>{index + 1}</span>
                  <Icon size={13} aria-hidden="true" />
                  {label}
                </button>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      {error ? <div className={`${local.toast} ${local.toastBad}`} role="alert"><ShieldAlert size={16} />{error}</div> : null}
      {toast ? (
        <div className={`${local.toast} ${toast.bad ? local.toastBad : local.toastOk}`} role="status">
          {toast.bad ? <ShieldAlert size={16} /> : <CheckCircle2 size={16} />}
          <span>{toast.msg}</span>
          <button aria-label="Dismiss" onClick={() => setToast(null)} type="button"><X size={14} /></button>
        </div>
      ) : null}

      {/* ================= 01 compose ================= */}
      {mode !== "audit" ? (
        <div className={local.panel} id="mc-compose">
          <div className={local.panelHead}>
            {stepTitle("01", mode === "internal" ? "New internal staff note" : "Start a conversation", "A subject and one allowed recipient — the permission rules are enforced by the server.")}
            <span className={local.count}>{(data?.recipients ?? []).length} recipient{(data?.recipients ?? []).length === 1 ? "" : "s"} allowed</span>
          </div>
          <div className={local.grid}>
            <label className={local.field}>
              <span>Subject</span>
              <input onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Absence on 12 Nov" value={subject} />
            </label>
            <label className={local.field}>
              <span>Recipient</span>
              <select onChange={(e) => setTargetKey(e.target.value)} value={targetKey}>
                <option value="">— select —</option>
                {(data?.recipients ?? []).map((r) => <option key={`${r.role}||${r.id}`} value={`${r.role}||${r.id}`}>{r.label}</option>)}
              </select>
            </label>
            {isParent ? (
              <label className={local.field}>
                <span>Related child (optional)</span>
                <input onChange={(e) => setStudentId(e.target.value)} placeholder="student id" value={studentId} />
              </label>
            ) : null}
            {isAdmin || isStaff ? (
              <label className={local.field}>
                <span>Internal note (staff only)</span>
                <select onChange={(e) => setIsInternal(e.target.value === "yes")} value={isInternal ? "yes" : "no"}>
                  <option value="no">No — visible to participants</option>
                  <option value="yes">Yes — staff only</option>
                </select>
              </label>
            ) : null}
          </div>
          <div className={local.heroActions} style={{ marginTop: 12 }}>
            <button className={`${local.btn} ${local.btnPrimary}`} disabled={loading} onClick={() => void create()} type="button">
              <MessageSquare size={14} />
              Create conversation
            </button>
          </div>
        </div>
      ) : null}

      {/* ================= 02 conversations ================= */}
      {mode !== "audit" ? (
        <div className={local.panel}>
          <div className={local.panelHead}>
            {stepTitle("02", mode === "internal" ? "Internal notes" : "Conversations", "Open a thread to read it, reply, resolve or archive it.")}
            <span className={local.count}>{conversations.length} thread{conversations.length === 1 ? "" : "s"}</span>
          </div>

          {conversations.length ? (
            <div className={local.cards}>
              {conversations.map((c) => (
                <button
                  aria-pressed={openId === c.id}
                  className={`${local.card} ${openId === c.id ? local.cardOn : ""}`}
                  key={c.id}
                  onClick={() => void openThread(c.id)}
                  type="button"
                >
                  <p className={local.cardTitle}>{c.subject}</p>
                  <span className={local.cardNo}>{c.creatorName} ↔ {c.targetName}{c.studentName ? ` · ${c.studentName}` : ""}{c.isInternal ? " · internal" : ""}</span>
                  <p className={local.cardMeta}>{c.lastMessageAt || c.createdAt}</p>
                  <span className={local.cardFoot}>
                    <span className={`${local.tag} ${statusTag(c.status)}`}>{c.status}</span>
                    {c.unread ? <span className={local.unread} title={`${c.unread} unread`}>{c.unread}</span> : <span className={local.count}>Open thread</span>}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className={local.empty}>{loading ? "Loading…" : "No conversations yet. Start one above."}</div>
          )}
        </div>
      ) : null}

      {/* ================= 03 thread ================= */}
      {thread ? (
        <div className={local.panel}>
          <div className={local.panelHead}>
            {stepTitle("03", thread.conversation.subject, `${thread.conversation.creatorName} ↔ ${thread.conversation.targetName}${thread.conversation.studentName ? ` · ${thread.conversation.studentName}` : ""}${thread.conversation.admissionNo ? ` · ${thread.conversation.admissionNo}` : ""}`)}
            <div className={local.chipRow}>
              <span className={`${local.tag} ${statusTag(thread.conversation.status)}`}>{thread.conversation.status}</span>
              {thread.conversation.status === "Open" ? (
                <button className={local.miniBtn} onClick={() => void act({ kind: "resolve", conversationId: thread.conversation.id })} type="button">Resolve</button>
              ) : (
                // Resolved and archived threads both need a way back — the
                // server refuses new messages on an archived thread until it
                // is reopened.
                <button className={local.miniBtn} onClick={() => void act({ kind: "reopen", conversationId: thread.conversation.id })} type="button"><RotateCcw size={12} /> Reopen</button>
              )}
              {thread.conversation.status !== "Archived" ? (
                <button className={local.miniBtn} onClick={() => void act({ kind: "archive", conversationId: thread.conversation.id })} type="button"><Archive size={12} /> Archive</button>
              ) : null}
              <button
                className={local.miniBtn}
                onClick={() => {
                  const isCreator = thread.conversation.creatorRole === data?.userRole && thread.conversation.creatorId === data?.userId;
                  const targetRole = isCreator ? thread.conversation.targetRole : thread.conversation.creatorRole;
                  const targetId = isCreator ? thread.conversation.targetId : thread.conversation.creatorId;
                  const reason = window.prompt("Block this contact — reason:") ?? null;
                  if (reason === null) return;
                  void act({ kind: "block", targetRole, targetId, reason: reason.trim() || "blocked" });
                }}
                type="button"
              >
                <Ban size={12} />
                Block
              </button>
            </div>
          </div>

          <div className={local.thread} aria-label="Messages">
            {thread.messages.length ? thread.messages.map((m) => {
              const mine = isMine(m);
              return (
                <div className={`${local.bubble} ${mine ? local.bubbleMine : ""}`} key={m.id}>
                  <div className={local.bubbleHead}>
                    <b>{m.senderName || m.senderRole}</b>
                    <time>{m.createdAt}</time>
                    {m.isInternal ? <span className={`${local.tag} ${local.tagAmber}`}>internal note</span> : null}
                  </div>
                  <p>{m.body || (m.attachment ? "Attachment" : "—")}</p>
                  <div className={local.bubbleFoot}>
                    {m.attachment ? <a download={m.attachmentName || "attachment"} href={m.attachment}>Attachment: {m.attachmentName || "file"}</a> : null}
                    <span className={`${local.tick} ${m.readAt ? local.tickRead : ""}`}>
                      {m.readAt ? <CheckCheck size={12} style={{ verticalAlign: -2, marginRight: 3 }} /> : null}{m.readAt ? "Read" : m.deliveredAt ? "Delivered" : "Sent"}
                    </span>
                    <button className={local.attachBtn} onClick={() => void reportMsg(m)} type="button">
                      <ShieldAlert size={11} />
                      Report
                    </button>
                  </div>
                </div>
              );
            }) : <div className={local.empty}>No messages yet — write the first one below.</div>}
          </div>

          <div className={local.grid} style={{ marginTop: 12 }}>
            <label className={`${local.field} ${local.fieldWide}`}>
              <span>Reply</span>
              <textarea onChange={(e) => setBody(e.target.value)} placeholder="Write a message…" rows={2} value={body} />
            </label>
            <label className={local.field}>
              <span>Attachment (optional)</span>
              <input accept="image/*,.pdf,.doc,.docx" onChange={(e) => pickFile(e.target.files?.[0])} ref={fileRef} type="file" />
              {attachmentName ? <small>{attachmentName}</small> : <small>Under 2.5 MB.</small>}
            </label>
          </div>
          <div className={local.heroActions} style={{ marginTop: 12 }}>
            <button className={`${local.btn} ${local.btnPrimary}`} disabled={loading || (!body.trim() && !attachment)} onClick={() => void send()} type="button">
              <Send size={14} />
              Send
            </button>
            {attachmentName ? (
              <button className={local.miniBtn} onClick={() => { setAttachment(""); setAttachmentName(""); if (fileRef.current) fileRef.current.value = ""; }} type="button">
                <Paperclip size={12} />
                Clear attachment
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* ================= 04 audit & reports (admin) ================= */}
      {mode === "audit" && isAdmin ? (
        <div className={local.panel}>
          <div className={local.panelHead}>
            {stepTitle("04", "Audit trail & reports", "Blocking, reporting and escalation are logged here.")}
          </div>

          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Detail</th></tr></thead>
              <tbody>
                {audit.length ? audit.map((a) => (
                  <tr key={a.id}>
                    <td><small>{a.createdAt}</small></td>
                    <td><small>{a.actorRole}#{a.actorId} {a.actorName}</small></td>
                    <td><b>{a.action}</b></td>
                    <td><small>{a.detail || "—"}</small></td>
                  </tr>
                )) : <tr><td colSpan={4}><div className={local.empty}>No audit entries yet.</div></td></tr>}
              </tbody>
            </table>
          </div>

          <div className={local.tableWrap} style={{ marginTop: 12 }}>
            <table className={local.table}>
              <thead><tr><th>Reporter</th><th>Reason</th><th>Status</th><th>Decision</th></tr></thead>
              <tbody>
                {reports.length ? reports.map((r) => (
                  <tr key={r.id}>
                    <td><small>{r.reporterRole}#{r.reporterId} {r.reporterName}</small></td>
                    <td><small>{r.reason}</small></td>
                    <td><span className={`${local.tag} ${r.status === "Reviewed" ? local.tagGreen : r.status === "Dismissed" ? local.tagSlate : local.tagRed}`}>{r.status}</span></td>
                    <td>
                      {r.status === "Pending" ? (
                        <div className={local.rowActions}>
                          <button className={local.miniBtn} onClick={() => void act({ kind: "review-report", reportId: r.id, decision: "Reviewed", note: "reviewed" })} type="button">Review</button>
                          <button className={local.miniBtn} onClick={() => void act({ kind: "review-report", reportId: r.id, decision: "Dismissed", note: "dismissed" })} type="button">Dismiss</button>
                        </div>
                      ) : <small>{r.reviewedBy ? `${r.status} by ${r.reviewedBy}` : "—"}</small>}
                    </td>
                  </tr>
                )) : <tr><td colSpan={4}><div className={local.empty}>No reports yet.</div></td></tr>}
              </tbody>
            </table>
          </div>

          {blocks.length ? (
            <div className={local.tableWrap} style={{ marginTop: 12 }}>
              <table className={local.table}>
                <thead><tr><th>Blocker</th><th>Blocked</th><th>Reason</th><th>When</th></tr></thead>
                <tbody>
                  {blocks.map((b) => (
                    <tr key={b.id}>
                      <td><small>{b.blockerRole}#{b.blockerId}</small></td>
                      <td><small>{b.blockedRole}#{b.blockedId}</small></td>
                      <td><small>{b.reason || "—"}</small></td>
                      <td><small>{b.createdAt}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

