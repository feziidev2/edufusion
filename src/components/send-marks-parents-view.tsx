"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, ClipboardList, Info, MessageSquare, RefreshCw, Search, Send, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import { renderResultSms, resultSmsBodyLimit, resultSmsDefaults, resultSmsTokens, validateResultSmsTemplate, type ResultSmsKind } from "@/lib/result-sms-template";
import styles from "./tabulation-workspace.module.css";
import sms from "./send-marks-parents-view.module.css";

const endpoint = "/api/test-management/send-marks-to-parents/for-particular-test";
type Test = { id: number; testNo: string; name: string; className: string; sectionNames: string; subjectName: string; maxMarks: number; assessmentDate: string; status: string };
type Recipient = { studentId: number; admissionNo: string; fullName: string; guardianName: string; guardianMobile: string; entryStatus: string; obtained: number | null; percentage: number | null; grade: string; eligible: boolean; reason: string };
type Batch = { id: number; batchNo: string; testName: string; className: string; messageKind: string; skippedCount: number; queuedCount: number; sentCount: number; failedCount: number; provider: string; createdBy: string; createdAt: string };
type Message = { id: number; fullName: string; admissionNo: string; guardianName: string; guardianMobile: string; status: string; skipReason: string; error: string; sentAt: string; body: string };
type Overview = { tests: Test[]; batches: Batch[]; summary: { published: number; batches: number; sent: number; skipped: number }; provider: string; providerReady: boolean; providerNote: string; userRole: string };
type Detail = { test: Test; recipients: Recipient[]; school: string; linkReady: boolean };
type History = { batch: Batch; messages: Message[] };

async function request<T>(query = "", options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + query, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The SMS request failed.");
  return data;
}

function Status({ label }: { label: string }) {
  const tone = ["Sent", "Ready", "Published", "Locked"].includes(label) ? "green" : label === "Failed" ? "red" : label === "Queued" ? "amber" : "neutral";
  return <span className={styles.badge} data-tone={tone}>{label}</span>;
}

export default function SendMarksParentsView() {
  const campus = useCampusValue();
  return <ResultSmsWorkspace campus={campus} key={campus} />;
}

function ResultSmsWorkspace({ campus }: { campus: string }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [messageKind, setMessageKind] = useState<ResultSmsKind>("Summary");
  const [drafts, setDrafts] = useState(resultSmsDefaults);
  const [search, setSearch] = useState("");
  const [recipientSearch, setRecipientSearch] = useState("");
  const [recipientFilter, setRecipientFilter] = useState("all");
  const [historyFilter, setHistoryFilter] = useState("all");
  const [pending, setPending] = useState<string | null>("refresh");
  const [loadError, setLoadError] = useState("");
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);
  const operation = useRef(false);
  const recipientHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const historyTrigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void request<Overview>("", { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setOverview(data); })
      .catch((error: Error) => { if (!controller.signal.aborted) setLoadError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setPending(null); });
    return () => controller.abort();
  }, []);

  async function run(label: string, work: () => Promise<void>) {
    if (pending || operation.current) return;
    operation.current = true;
    setPending(label);
    setFeedback(null);
    try {
      await work();
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : "The SMS action failed.", error: true });
    } finally {
      operation.current = false;
      setPending(null);
    }
  }

  function focusHeading(ref: { current: HTMLHeadingElement | null }) {
    requestAnimationFrame(() => ref.current?.focus());
  }

  async function refresh() {
    const updated = await request<Overview>();
    setOverview(updated);
    setLoadError("");
    if (detail) {
      const testId = detail.test.id;
      if (updated.tests.some((test) => test.id === testId)) {
        const next = await request<Detail>(`?testId=${testId}`);
        setDetail(next);
        setSelected((current) => new Set(next.recipients.filter((recipient) => recipient.eligible && current.has(recipient.studentId)).map((recipient) => recipient.studentId)));
      } else {
        setDetail(null);
        setSelected(new Set());
      }
    }
    if (history) setHistory(await request<History>(`?batchId=${history.batch.id}`));
  }

  function openTest(test: Test) {
    void run(`test-${test.id}`, async () => {
      setDetail(await request<Detail>(`?testId=${test.id}`));
      setSelected(new Set());
      setRecipientSearch("");
      setRecipientFilter("all");
      setMessageKind("Summary");
      setDrafts(resultSmsDefaults);
      focusHeading(recipientHeading);
    });
  }

  function openHistory(id: number, button: HTMLButtonElement) {
    void run(`batch-${id}`, async () => {
      setHistory(await request<History>(`?batchId=${id}`));
      historyTrigger.current = button;
      setHistoryFilter("all");
      focusHeading(historyHeading);
    });
  }

  function changeSelection(ids: number[], checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function act(kind: "send" | "retry", batchId?: number, trigger?: HTMLButtonElement) {
    void run(kind === "send" ? "send" : `retry-${batchId}`, async () => {
      const input = kind === "retry" ? { batchId } : { testId: detail?.test.id, messageKind, body: drafts[messageKind], studentIds: [...selected] };
      const result = await request<{ message: string; batchId: number }>("", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, ...input }),
      });
      if (kind === "send") setSelected(new Set());
      try {
        if (trigger) historyTrigger.current = trigger;
        setHistory(await request<History>(`?batchId=${result.batchId}`));
        setHistoryFilter("all");
        setOverview(await request<Overview>());
        setFeedback({ message: result.message });
        focusHeading(historyHeading);
      } catch {
        setFeedback({ message: `${result.message} Refresh to load its history.`, error: true });
      }
    });
  }

  const disabled = pending !== null;
  const isAdmin = overview?.userRole === "admin";
  const tests = overview?.tests ?? [];
  const testTerm = search.trim().toLowerCase();
  const filteredTests = tests.filter((test) => [test.name, test.testNo, test.className, test.subjectName].some((item) => item.toLowerCase().includes(testTerm)));
  const recipients = detail?.recipients ?? [];
  const term = recipientSearch.trim().toLowerCase();
  const filteredRecipients = recipients.filter((recipient) =>
    (recipientFilter === "all" || (recipientFilter === "ready" ? recipient.eligible : !recipient.eligible))
    && [recipient.fullName, recipient.guardianName, recipient.admissionNo, recipient.guardianMobile].some((item) => item.toLowerCase().includes(term)));
  const visibleReady = filteredRecipients.filter((recipient) => recipient.eligible).map((recipient) => recipient.studentId);
  const allVisibleReadySelected = Boolean(visibleReady.length) && visibleReady.every((id) => selected.has(id));
  const ready = recipients.filter((recipient) => recipient.eligible).length;
  const example = recipients.find((recipient) => selected.has(recipient.studentId));
  const body = drafts[messageKind];
  const problem = validateResultSmsTemplate(body, messageKind);
  const canSend = Boolean(detail && selected.size && !problem && (messageKind !== "Secure link" || detail.linkReady));
  const sample = example && detail ? renderResultSms(body, {
    guardian_name: example.guardianName || "Guardian", student_name: example.fullName,
    test: detail.test.name, subject: detail.test.subjectName, date: detail.test.assessmentDate,
    obtained: String(example.obtained ?? "—"), max: String(detail.test.maxMarks), percent: String(example.percentage ?? "—"),
    grade: example.grade, school: detail.school, link: "[secure result link]",
  }) : "";
  const messages = history?.messages.filter((message) => historyFilter === "all" || message.status === historyFilter) ?? [];
  const metrics = [
    { label: "Published tests", value: overview?.summary.published, icon: ClipboardList, tone: "teal" },
    { label: "SMS batches", value: overview?.summary.batches, icon: MessageSquare, tone: "blue" },
    { label: "Sent to gateway", value: overview?.summary.sent, icon: CheckCircle2, tone: "green" },
    { label: "Skipped results", value: overview?.summary.skipped, icon: Info, tone: "amber" },
  ];

  return <section className={styles.workspace}>
    <header className={`${styles.hero} ${sms.hero}`}>
      <div><p className={styles.kicker}><MessageSquare size={16} aria-hidden="true" /> Test Management</p>
        <h1>Send Test Marks to Parents</h1><p className={styles.heroDescription}>Choose a published test, preview the SMS, and track each delivery.</p></div>
      <div className={styles.heroArt} aria-hidden="true"><Send /><i /><i /></div>
      <button className={`${styles.button} ${styles.heroButton}`} type="button" disabled={disabled} onClick={() => void run("refresh", refresh)}>
        <RefreshCw size={16} className={pending === "refresh" ? styles.spin : undefined} /> {pending === "refresh" ? "Refreshing…" : "Refresh"}
      </button>
    </header>

    <div className={styles.metrics}>{metrics.map(({ label, value, icon: Icon, tone }) =>
      <div className={styles.metric} key={label}><span className={styles.metricIcon} data-tone={tone}><Icon size={19} aria-hidden="true" /></span><div><span>{label}</span><strong>{value ?? "—"}</strong></div></div>)}</div>

    {overview && <div className={styles.notice}><Info size={18} aria-hidden="true" /><p>
      <strong>{overview.providerReady ? `SMS gateway ready · ${overview.provider}` : overview.providerNote}</strong>{" "}
      {overview.providerReady ? "Sent means the gateway accepted the message." : "Attempts are recorded as failed until the gateway is connected."}{" "}
      {isAdmin && !overview.providerReady && <Link className={styles.inlineLink} href="/settings/sms-settings">SMS Settings <ArrowRight size={14} /></Link>}
    </p></div>}
    {loadError && <p role="alert" className={styles.error}>{loadError}</p>}
    <div className={styles.feedback}>{feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? styles.error : styles.success}>{feedback.message}</p>}</div>

    <section className={styles.panel} aria-labelledby="sms-test-heading">
      <div className={styles.panelHead}>
        <div><h2 id="sms-test-heading">Choose a published test</h2><p>{campus || "All campuses"}{overview && ` · ${filteredTests.length} of ${tests.length} tests`}</p></div>
        <label className={styles.search}><Search size={16} aria-hidden="true" /><input aria-label="Search tests" type="search" placeholder="Search tests" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      </div>
      <div className={styles.tableScroll} role="region" aria-label="Published test list" tabIndex={0}>
        <table className={styles.table}><thead><tr><th scope="col">Test</th><th scope="col">Class &amp; subject</th><th scope="col">Date</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
          <tbody>
            {filteredTests.map((test) => <tr key={test.id} className={detail?.test.id === test.id ? styles.selectedRow : undefined}>
              <td><strong>{test.name}</strong><small>{test.testNo}</small></td><td><strong>{test.className}</strong><small>{test.subjectName}</small></td>
              <td>{test.assessmentDate || "—"}</td><td><Status label={test.status} /></td>
              <td><button className={styles.button} type="button" disabled={disabled} onClick={() => openTest(test)}>{pending === `test-${test.id}` ? "Opening…" : "Open recipients"} <ArrowRight size={15} /></button></td>
            </tr>)}
            {!filteredTests.length && <tr><td colSpan={5} className={styles.empty}>{loadError ? "Tests could not be loaded." : !overview ? "Loading tests…" : tests.length ? "No tests match your search." : "No published or locked tests are available in this campus."}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>

    {detail && <>
      <section className={styles.panel} aria-labelledby="sms-recipients">
        <div className={styles.panelHead}>
          <div><h2 id="sms-recipients" ref={recipientHeading} tabIndex={-1}>{detail.test.name} · Recipients</h2><p>{detail.test.className} · {detail.test.subjectName}{detail.test.sectionNames && ` · Sections ${detail.test.sectionNames}`}</p></div>
          <div className={styles.controls}>
            <label className={styles.search}><Search size={16} aria-hidden="true" /><input aria-label="Search recipients" type="search" placeholder="Search recipients" value={recipientSearch} onChange={(event) => setRecipientSearch(event.target.value)} /></label>
            <select aria-label="Filter recipients" value={recipientFilter} onChange={(event) => setRecipientFilter(event.target.value)}><option value="all">All recipients</option><option value="ready">Ready</option><option value="ineligible">Ineligible</option></select>
          </div>
        </div>
        <div className={styles.previewStats}><span>Selected <b>{selected.size}</b></span><span>Ready <b>{ready}</b></span><span>Ineligible <b>{recipients.length - ready}</b></span>
          <div className={styles.controls}>
            <button className={styles.button} type="button" disabled={disabled || !visibleReady.length} onClick={() => changeSelection(visibleReady, !allVisibleReadySelected)}>{allVisibleReadySelected ? "Deselect visible ready" : "Select visible ready"}</button>
            <button className={styles.button} type="button" disabled={disabled || !selected.size} onClick={() => setSelected(new Set())}>Clear selection</button>
          </div>
        </div>
        <div className={styles.tableScroll} role="region" aria-label="Result recipient list" tabIndex={0}>
          <table className={styles.table}><thead><tr><th scope="col">Select</th><th scope="col">Student</th><th scope="col">Guardian</th><th scope="col">Result</th><th scope="col">Eligibility</th></tr></thead>
            <tbody>
              {filteredRecipients.map((recipient) => <tr key={recipient.studentId} className={selected.has(recipient.studentId) ? styles.selectedRow : undefined}>
                <td><input type="checkbox" aria-label={`Select ${recipient.fullName}, ${recipient.admissionNo}`} checked={selected.has(recipient.studentId)} disabled={disabled || !recipient.eligible} onChange={(event) => changeSelection([recipient.studentId], event.target.checked)} /></td>
                <td><strong>{recipient.fullName}</strong><small>{recipient.admissionNo}</small></td>
                <td><strong>{recipient.guardianName || "Guardian"}</strong><small>{recipient.guardianMobile || "Mobile missing"}</small></td>
                <td>{recipient.obtained === null ? recipient.entryStatus || "—" : `${recipient.obtained} / ${detail.test.maxMarks}`}{recipient.percentage !== null && <small>{recipient.percentage}% · {recipient.grade}</small>}</td>
                <td>{recipient.eligible ? <Status label="Ready" /> : <span className={styles.badge} data-tone="amber">{recipient.reason}</span>}</td>
              </tr>)}
              {!filteredRecipients.length && <tr><td colSpan={5} className={styles.empty}>{recipients.length ? "No recipients match these filters." : "There are no students on this test roster."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="sms-message">
        <div className={styles.panelHead}><div><h2 id="sms-message">Prepare message</h2><p>Review the personalized preview before sending.</p></div></div>
        <form className={sms.compose} onSubmit={(event) => { event.preventDefault(); if (canSend) act("send"); }}>
          <div className={sms.editor}>
            <fieldset disabled={disabled} className={sms.formats}><legend>Message format</legend>
              {(["Summary", "Secure link"] as const).map((kind) => <label key={kind}><input type="radio" name="result-message-kind" checked={messageKind === kind} onChange={() => setMessageKind(kind)} />{kind === "Summary" ? "Marks summary" : "Secure result link"}</label>)}
            </fieldset>
            <label htmlFor="result-sms-body">SMS message</label>
            <textarea id="result-sms-body" aria-describedby={problem ? "result-sms-problem" : undefined} maxLength={resultSmsBodyLimit} rows={4} value={body} disabled={disabled} onChange={(event) => setDrafts({ ...drafts, [messageKind]: event.target.value })} />
            <div className={`${styles.controls} ${sms.editorFoot}`}>
              <small>{body.length}/{resultSmsBodyLimit} template characters</small>
              <button className={styles.button} type="button" disabled={disabled || body === resultSmsDefaults[messageKind]} onClick={() => setDrafts({ ...drafts, [messageKind]: resultSmsDefaults[messageKind] })}>Restore default</button>
            </div>
            <details className={sms.placeholders}><summary>Available placeholders</summary><p>{resultSmsTokens.filter((token) => token !== "link" || messageKind === "Secure link").map((token) => <code key={token}>{`{${token}}`}</code>)}</p></details>
            {problem && <p id="result-sms-problem" role="alert" className={styles.error}>{problem}</p>}
            {messageKind === "Secure link" && !detail.linkReady && <p role="alert" className={styles.error}>Set the public school URL before sending result links.</p>}
          </div>
          <aside className={sms.preview} aria-label="SMS preview">
            <h3>SMS preview</h3>
            {example ? <><p>{example.fullName} · {example.guardianMobile}</p><div className={sms.bubble}>{sample}</div></> : <p>Select an eligible guardian to preview the message.</p>}
            <p>{messageKind === "Secure link" ? "The link opens the sent result without a staff login." : "Each selected guardian receives their student’s personalized marks."}</p>
          </aside>
          <div className={sms.send}><button className={`${styles.button} ${styles.primary}`} type="submit" disabled={disabled || !canSend}><Send size={15} /> {pending === "send" ? "Processing batch…" : `Send ${selected.size} SMS`}</button></div>
        </form>
      </section>
    </>}

    <section className={styles.panel} aria-labelledby="sms-history">
      <div className={styles.panelHead}><div><h2 id="sms-history">Delivery history</h2><p>Latest batches for {campus || "all campuses"}.</p></div></div>
      <div className={styles.tableScroll} role="region" aria-label="SMS batch list" tabIndex={0}>
        <table className={styles.table}><thead><tr><th scope="col">Batch</th><th scope="col">Test</th><th scope="col">Format</th><th scope="col">Delivery</th><th scope="col">Action</th></tr></thead>
          <tbody>
            {overview?.batches.map((batch) => <tr key={batch.id}>
              <td><strong>{batch.batchNo}</strong><small>{batch.createdAt} · {batch.createdBy}</small></td><td><strong>{batch.testName}</strong><small>{batch.className}</small></td>
              <td>{batch.messageKind}</td><td>{batch.sentCount} sent · {batch.failedCount} failed<small>{batch.skippedCount} skipped{batch.queuedCount ? ` · ${batch.queuedCount} queued` : ""}</small></td>
              <td><div className={styles.rowActions}>
                <button className={styles.button} type="button" disabled={disabled} onClick={(event) => openHistory(batch.id, event.currentTarget)}>View history</button>
                {isAdmin && (batch.failedCount > 0 || batch.queuedCount > 0) && <button className={styles.button} type="button" disabled={disabled} onClick={(event) => act("retry", batch.id, event.currentTarget)}><RefreshCw size={14} /> {pending === `retry-${batch.id}` ? "Processing…" : batch.queuedCount ? "Resume batch" : "Retry failed"}</button>}
              </div></td>
            </tr>)}
            {!overview?.batches.length && <tr><td className={styles.empty} colSpan={5}>{loadError ? "Delivery history could not be loaded." : !overview ? "Loading batches…" : "No SMS batches yet."}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>

    {history && <section className={styles.panel} aria-labelledby="sms-batch-detail">
      <div className={styles.panelHead}>
        <div><h2 id="sms-batch-detail" ref={historyHeading} tabIndex={-1}>{history.batch.batchNo} · {history.batch.testName}</h2>
          <p>{history.batch.messageKind} · {history.batch.provider || "No gateway"} · {history.messages.length} records</p></div>
        <div className={styles.controls}>
          <select aria-label="Filter delivery status" value={historyFilter} onChange={(event) => setHistoryFilter(event.target.value)}><option value="all">All statuses</option><option>Sent</option><option>Failed</option><option>Skipped</option><option>Queued</option></select>
          <button className={styles.button} type="button" disabled={disabled} onClick={() => { setHistory(null); requestAnimationFrame(() => historyTrigger.current?.focus()); }}><X size={15} /> Close history</button>
        </div>
      </div>
      <div className={styles.tableScroll} role="region" aria-label="SMS message history" tabIndex={0}>
        <table className={styles.table}><thead><tr><th scope="col">Student &amp; guardian</th><th scope="col">Status</th><th scope="col">Details</th><th scope="col">Message</th></tr></thead>
          <tbody>
            {messages.map((message) => <tr key={message.id}>
              <td><strong>{message.fullName}</strong><small>{message.guardianName || "Guardian"} · {message.guardianMobile || "No mobile"}</small></td>
              <td><Status label={message.status} /></td><td>{message.skipReason || message.error || message.sentAt || "—"}</td>
              <td>{message.body ? <details className={sms.historyBody}><summary>View message</summary><p>{message.body}</p></details> : "—"}</td>
            </tr>)}
            {!messages.length && <tr><td colSpan={4} className={styles.empty}>No messages match this status.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>}
  </section>;
}
