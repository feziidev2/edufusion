"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, ArrowRight, CheckCircle2, Download, Filter, Info, MessageSquare,
  RefreshCw, Search, Send, Users, XCircle,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./admission-workspace.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import {
  ALL_INQUIRY_STATUSES,
  api,
} from "@/lib/admission-inquiries";

type Template = { code: string; name: string; body: string };
type Boot = { classes: { name: string }[]; campuses: string[] };
type Officer = { name: string };

type Filters = {
  campus: string;
  desiredClass: string;
  status: string;
  officer: string;
  followUpFrom: string;
  followUpTo: string;
  consent: string;
};

const emptyFilters: Filters = {
  campus: "",
  desiredClass: "",
  status: "",
  officer: "",
  followUpFrom: "",
  followUpTo: "",
  consent: "",
};

type Skipped = { inquiryId: number; inquiryNo: string; mobile: string; reason: string };
type Sample = { inquiryNo: string; mobile: string; body: string; segments: number };

type Preview = {
  provider: string;
  providerReady: boolean;
  recipientCount: number;
  skippedCount: number;
  skipped: Skipped[];
  totalSegments: number;
  estimatedCost: number | null;
  sample: Sample[];
};

type Batch = {
  id: number;
  batchNo: string;
  templateName: string;
  recipientCount: number;
  queuedCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  totalSegments: number;
  scheduledAt: string;
  createdBy: string;
  createdAt: string;
};

type BatchMessage = {
  id: number;
  mobile: string;
  status: string;
  segments: number;
  skipReason: string;
  error: string;
  body: string;
  createdAt: string;
  sentAt: string;
  inquiryNo: string;
  contactName: string;
};

const statusBadge = (status: string) => {
  switch (status) {
    case "Sent": return "active";
    case "Delivered": return "active";
    case "Queued": return "info";
    case "Failed": return "rejected";
    case "Skipped": return "draft";
    default: return "draft";
  }
};

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function InquiriesSmsView({ page }: { page: PageSpec }) {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [officers, setOfficers] = useState<Officer[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [templateCode, setTemplateCode] = useState("");
  const [customBody, setCustomBody] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [sendNow, setSendNow] = useState(true);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchDetail, setBatchDetail] = useState<Batch | null>(null);
  const [batchMessages, setBatchMessages] = useState<BatchMessage[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.code === templateCode) ?? null,
    [templates, templateCode],
  );
  const body = customBody || selectedTemplate?.body || "";


  const loadBatches = useCallback(async () => {
    try {
      setBatches((await api("/api/admission-inquiries/sms")) as Batch[]);
    } catch { /* history is auxiliary — the compose screen still works */ }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      api("/api/admission-inquiries/sms?templates=1"),
      api("/api/admission-applications/boot"),
      api("/api/staff?status=Active").catch(() => []),
      api("/api/admission-inquiries/sms"),
    ])
      .then(([templateRows, bootData, staffRows, batchRows]) => {
        if (!active) return;
        setTemplates(templateRows as Template[]);
        const raw = bootData as { classes?: { name: string }[]; campuses?: string[] };
        setBoot({ classes: raw.classes ?? [], campuses: raw.campuses ?? [] });
        const staff = Array.isArray(staffRows) ? (staffRows as { name?: string }[]) : [];
        setOfficers(staff.map((row) => ({ name: String(row.name ?? "") })).filter((row) => row.name));
        setBatches(batchRows as Batch[]);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "The SMS screen could not be loaded.");
        setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const updateFilter = (key: keyof Filters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPreview(null);
    setMessage("");
  };

  const runPreview = async () => {
    setError("");
    setMessage("");
    setLoading(true);
    try {
      const data = (await api("/api/admission-inquiries/sms", {
        method: "POST",
        body: JSON.stringify({ mode: "preview", ...filters, templateCode, body: customBody }),
      })) as Preview;
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : "Recipients could not be resolved.");
    } finally {
      setLoading(false);
    }
  };

  const dispatch = async () => {
    setError("");
    setMessage("");
    setSending(true);
    try {
      const data = (await api("/api/admission-inquiries/sms", {
        method: "POST",
        body: JSON.stringify({
          mode: "send",
          ...filters,
          templateCode,
          body: customBody,
          scheduledAt: sendNow ? "" : scheduledAt,
        }),
      })) as { batchNo: string; scheduled: boolean; sent: number; queued: number; failed: number; skipped: number };
      setConfirmOpen(false);
      setMessage(
        data.scheduled
          ? `Batch ${data.batchNo} scheduled — ${data.queued} message(s) queued.`
          : `Batch ${data.batchNo} dispatched — ${data.sent} sent, ${data.queued} queued, ${data.failed} failed, ${data.skipped} skipped.`,
      );
      setPreview(null);
      await loadBatches();
      window.dispatchEvent(new Event("admission-inquiries-updated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The SMS batch could not be sent.");
    } finally {
      setSending(false);
    }
  };

  const retryBatch = async (batch: Batch) => {
    if (!window.confirm(`Retry the ${batch.failedCount} failed message(s) of ${batch.batchNo}?`)) return;
    setError("");
    setMessage("");
    setSending(true);
    try {
      const data = (await api("/api/admission-inquiries/sms", {
        method: "POST",
        body: JSON.stringify({ mode: "retry", batchId: batch.id }),
      })) as { retried: number; sent: number; failed: number };
      setMessage(`Retried ${data.retried} — ${data.sent} sent, ${data.failed} still failing.`);
      await loadBatches();
      if (batchDetail?.id === batch.id) await openBatch(batch);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The retry could not be completed.");
    } finally {
      setSending(false);
    }
  };

  const openBatch = async (batch: Batch) => {
    setDetailLoading(true);
    setBatchDetail(batch);
    setBatchMessages([]);
    try {
      const data = (await api(`/api/admission-inquiries/sms?batchId=${batch.id}`)) as {
        batch: { id: number; batchNo: string };
        messages: BatchMessage[];
      };
      setBatchMessages(data.messages ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Batch detail could not be loaded.");
    } finally {
      setDetailLoading(false);
    }
  };

  const exportRecipients = () => {
    if (!preview) return;
    const header = ["Inquiry No", "Mobile", "Segments", "Message"];
    const bodyRows = preview.sample.map((s) => [s.inquiryNo, s.mobile, s.segments, s.body]).map((r) => r.map(csvCell).join(","));
    const skipRows = preview.skipped.map((s) => [s.inquiryNo, s.mobile, "skipped", s.reason]).map((r) => r.map(csvCell).join(","));
    downloadFile("sms-recipients.csv", "text/csv", [header.join(","), ...bodyRows, ...skipRows].join("\n"));
  };

  const canSend = Boolean(preview && preview.recipientCount > 0 && body);
  const confirmTitle = sendNow ? "Send now" : "Schedule";

  /** Rail step: filters+compose first, preview once recipients are resolved. */
  const railStep = preview ? 2 : 1;
  const providerReady = Boolean(preview?.providerReady);

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${styles.workspaceFocus}`}>
      {/* ------------------------------------------------------------ hero */}
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <MessageSquare size={17} /> {page.module}
          </p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={loading} onClick={() => { setLoading(true); void runPreview(); }} type="button">
              <RefreshCw size={15} className={loading ? styles.spin : undefined} /> {loading ? "Calculating…" : "Recalculate"}
            </button>
            <Link className={`${base.secondary} ${tabulation.heroLink}`} href="/admissions/inquiries">
              <Users size={15} /> Manage inquiries
            </Link>
            <button className={`${base.secondary} ${tabulation.heroLink}`} disabled={!preview} onClick={exportRecipients} type="button">
              <Download size={15} /> Export
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div>
            <MessageSquare size={44} />
          </div>
          <span>
            <Send size={25} />
          </span>
        </div>
      </header>

      {/* --------------------------------------------------------- metrics */}
      <div className={tabulation.metrics} aria-label="SMS summary">
        <div>
          <span><Users size={17} aria-hidden="true" /></span>
          <div><small>Recipients</small><strong>{preview ? preview.recipientCount : "—"}</strong></div>
        </div>
        <div>
          <span><AlertTriangle size={17} aria-hidden="true" /></span>
          <div><small>Skipped</small><strong>{preview ? preview.skippedCount : "—"}</strong></div>
        </div>
        <div>
          <span><MessageSquare size={17} aria-hidden="true" /></span>
          <div><small>Segments</small><strong>{preview ? preview.totalSegments : "—"}</strong></div>
        </div>
        <div>
          <span><Info size={17} aria-hidden="true" /></span>
          <div>
            <small>Estimated cost</small>
            <strong>{preview ? (preview.estimatedCost === null ? "n/a" : preview.estimatedCost.toFixed(2)) : "—"}</strong>
          </div>
        </div>
      </div>

      {/* -------------------------------------------------------- channel */}
      <div className={styles.channel}>
        <span className={styles.channelIcon}><Send size={17} /></span>
        <div className={styles.channelText}>
          <b>SMS gateway</b>
          <div>
            {preview
              ? providerReady
                ? `Provider ${preview.provider} is connected — accepted messages are recorded as Sent.`
                : "No SMS provider is configured, so messages are recorded as Queued/Failed rather than faked as sent."
              : "Calculate recipients to resolve the configured gateway before anything is sent."}
          </div>
        </div>
        <span className={`${styles.channelTag} ${preview && providerReady ? styles.channelTagOk : ""}`}>
          {preview ? (providerReady ? "Ready" : "Setup required") : "Not checked"}
        </span>
        <Link className={styles.channelLink} href="/settings/sms-settings">
          SMS settings <ArrowRight size={14} />
        </Link>
      </div>

      {/* ---------------------------------------------------------- rail */}
      <nav aria-label="SMS workflow">
        <ol className={styles.rail}>
          <li className={`${styles.railItem} ${railStep > 1 ? styles.railDone : styles.railActive}`}>
            <a href="#sms-recipients"><span className={styles.railDot}>{railStep > 1 ? "✓" : "1"}</span> Recipients</a>
          </li>
          <li className={`${styles.railItem} ${railStep > 1 ? styles.railDone : styles.railActive}`}>
            <a href="#sms-compose"><span className={styles.railDot}>{railStep > 1 ? "✓" : "2"}</span> Compose</a>
          </li>
          <li className={`${styles.railItem} ${railStep > 1 ? styles.railActive : ""}`}>
            {preview ? (
              <a href="#sms-preview"><span className={styles.railDot}>3</span> Preview & send</a>
            ) : (
              <span><span className={styles.railDot}>3</span> Preview & send</span>
            )}
          </li>
          <li className={styles.railItem}>
            <a href="#sms-history"><span className={styles.railDot}>4</span> History</a>
          </li>
        </ol>
      </nav>

      {error ? (
        <div className={`${styles.toast} ${styles.toastBad}`} role="alert">
          <span>{error}</span>
          <button className={styles.toastX} onClick={() => setError("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {message ? (
        <div className={styles.toast} role="status">
          <span>{message}</span>
          <button className={styles.toastX} onClick={() => setMessage("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {/* ------------------------------------------------- 01 recipients */}
      <section className={styles.panel} id="sms-recipients">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Select recipients</h2>
              <p>Narrow the inquiry list — every change resets the preview so the numbers always match the filters.</p>
            </div>
          </div>
          <span className={styles.count}><Filter size={13} /> {Object.values(filters).filter(Boolean).length} filter(s) active</span>
        </div>
        <div className={styles.controls}>
          <label className={styles.field}>
            <span>Campus</span>
            <select className={styles.select} onChange={(e) => updateFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">All Campuses</option>
              {boot?.campuses.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Desired class</span>
            <select className={styles.select} onChange={(e) => updateFilter("desiredClass", e.target.value)} value={filters.desiredClass}>
              <option value="">All Classes</option>
              {boot?.classes.map((c) => <option key={c.name}>{c.name}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Stage</span>
            <select className={styles.select} onChange={(e) => updateFilter("status", e.target.value)} value={filters.status}>
              <option value="">All Stages</option>
              {ALL_INQUIRY_STATUSES.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Assigned officer</span>
            <select className={styles.select} onChange={(e) => updateFilter("officer", e.target.value)} value={filters.officer}>
              <option value="">All Officers</option>
              {officers.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Follow-up from</span>
            <input className={styles.input} onChange={(e) => updateFilter("followUpFrom", e.target.value)} type="date" value={filters.followUpFrom} />
          </label>
          <label className={styles.field}>
            <span>Follow-up to</span>
            <input className={styles.input} onChange={(e) => updateFilter("followUpTo", e.target.value)} type="date" value={filters.followUpTo} />
          </label>
          <label className={styles.field}>
            <span>Consent</span>
            <select className={styles.select} onChange={(e) => updateFilter("consent", e.target.value)} value={filters.consent}>
              <option value="">Any</option>
              <option value="consented">Consented only</option>
              <option value="unconsented">Not consented / opted out</option>
            </select>
          </label>
        </div>
      </section>

      {/* ----------------------------------------------------- 02 compose */}
      <section className={styles.panel} id="sms-compose">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Compose message</h2>
              <p>Pick a template or write your own — placeholders are filled per recipient from the campus and contact record.</p>
            </div>
          </div>
          <span className={styles.count}>{body ? `${body.length} chars` : "Empty"}</span>
        </div>
        <div className={styles.controls}>
          <label className={styles.field}>
            <span>Template</span>
            <select className={styles.select} onChange={(e) => { setTemplateCode(e.target.value); setCustomBody(""); setPreview(null); }} value={templateCode}>
              <option value="">Custom message</option>
              {templates.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>When</span>
            <select className={styles.select} onChange={(e) => setSendNow(e.target.value === "now")} value={sendNow ? "now" : "schedule"}>
              <option value="now">Send now</option>
              <option value="schedule">Schedule</option>
            </select>
          </label>
          {!sendNow ? (
            <label className={styles.field}>
              <span>Scheduled date & time</span>
              <input className={styles.input} onChange={(e) => setScheduledAt(e.target.value)} type="datetime-local" value={scheduledAt} />
            </label>
          ) : null}
        </div>
        <label className={styles.field} style={{ marginTop: 10 }}>
          <span>Message</span>
          <textarea
            className={styles.textarea}
            onChange={(e) => { setCustomBody(e.target.value); setPreview(null); }}
            placeholder={selectedTemplate ? "Leave blank to use the template" : "Type your message"}
            readOnly={Boolean(selectedTemplate)}
            rows={4}
            value={body}
          />
        </label>
        <p className={styles.hint}>
          Placeholders: {"{contact_name}, {student_name}, {class}, {campus}, {school}, {inquiry_no}, {officer}"}
        </p>
        <div className={styles.controls} style={{ marginTop: 10 }}>
          <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={loading || !body} onClick={() => void runPreview()} type="button">
            {loading ? "Calculating…" : "Calculate recipients"}
          </button>
          <span className={styles.hint} style={{ margin: 0 }}>Recalculate after any filter or message change.</span>
        </div>
      </section>

      {/* ----------------------------------------------------- 03 preview */}
      {preview ? (
        <section className={styles.panel} id="sms-preview">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>03</span>
              <div>
                <h2>Preview & confirmation</h2>
                <p>{preview.recipientCount} unique recipient(s), {preview.skippedCount} skipped, {preview.totalSegments} SMS segment(s).</p>
              </div>
            </div>
            <span className={`${styles.tag} ${providerReady ? styles.tagOk : styles.tagWarn}`}>
              {providerReady ? `Provider: ${preview.provider}` : "No SMS provider configured"}
            </span>
          </div>

          {preview.sample.length ? (
            <div className={styles.msgList}>
              {preview.sample.map((s) => (
                <article className={styles.msgItem} key={s.inquiryNo + s.mobile}>
                  <span className={styles.msgMeta}>
                    <span className={styles.mono}>{s.inquiryNo}</span> · {s.mobile} · {s.segments} segment(s)
                  </span>
                  <p className={styles.msgBody}>{s.body}</p>
                </article>
              ))}
            </div>
          ) : (
            <div className={styles.state}>
              <span className={styles.stateIcon}><Search size={22} /></span>
              <h3>No recipients match</h3>
              <p>Loosen the filters in step 1, then calculate again.</p>
            </div>
          )}

          {preview.estimatedCost !== null ? (
            <p className={styles.hint}>Estimated cost: {preview.estimatedCost.toFixed(2)} for {preview.totalSegments} segment(s).</p>
          ) : null}

          {preview.skipped.length ? (
            <>
              <p className={styles.hint}><strong>Skipped ({preview.skipped.length})</strong> — opted out, unconsented or duplicate numbers are never messaged.</p>
              <div className={styles.msgList} style={{ marginTop: 6 }}>
                {preview.skipped.map((s) => (
                  <div className={styles.skipRow} key={s.inquiryId}>
                    <span><span className={styles.mono}>{s.inquiryNo}</span> · {s.mobile || "no number"}</span>
                    <small>{s.reason}</small>
                    <span className={`${styles.tag} ${styles.tagSlate}`}>Skipped</span>
                  </div>
                ))}
              </div>
            </>
          ) : null}

          <div className={styles.controls} style={{ marginTop: 13 }}>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={!canSend} onClick={() => setConfirmOpen(true)} type="button">
              <Send size={15} /> {confirmTitle}
            </button>
            <button className={styles.btn} disabled={!preview} onClick={exportRecipients} type="button">
              <Download size={14} /> Export recipients
            </button>
            {!canSend ? <span className={styles.hint} style={{ margin: 0 }}>No recipients or empty message — adjust step 1–2.</span> : null}
          </div>
        </section>
      ) : null}

      {/* ----------------------------------------------------- 04 history */}
      <section className={styles.panel} id="sms-history">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>04</span>
            <div>
              <h2>SMS batch history</h2>
              <p>Every batch is auditable — failed messages can be retried without re-sending the ones that worked.</p>
            </div>
          </div>
          <span className={styles.count}>{batches.length} batch(es)</span>
        </div>
        {loading && !batches.length ? (
          <div className={styles.skeleton} aria-hidden="true"><i /><i /></div>
        ) : batches.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Batch</th>
                  <th scope="col">Template</th>
                  <th scope="col">Recipients</th>
                  <th scope="col">Sent</th>
                  <th scope="col">Queued</th>
                  <th scope="col">Failed</th>
                  <th scope="col">Skipped</th>
                  <th scope="col" style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch, index) => (
                  <tr key={batch.id}>
                    <td className={styles.rowNo}>{index + 1}</td>
                    <td>
                      <div className={styles.cellStack}>
                        <strong><span className={styles.mono}>{batch.batchNo}</span></strong>
                        <small>{String(batch.createdAt).slice(0, 19).replace("T", " ")}{batch.scheduledAt ? ` · scheduled ${String(batch.scheduledAt).slice(0, 16).replace("T", " ")}` : ""}</small>
                      </div>
                    </td>
                    <td>{batch.templateName}</td>
                    <td><strong>{batch.recipientCount}</strong></td>
                    <td><span className={`${styles.tag} ${styles.tagOk}`}>{batch.sentCount}</span></td>
                    <td><span className={`${styles.tag} ${styles.tagInfo}`}>{batch.queuedCount}</span></td>
                    <td><span className={`${styles.tag} ${batch.failedCount ? styles.tagBad : styles.tagSlate}`}>{batch.failedCount}</span></td>
                    <td>{batch.skippedCount}</td>
                    <td>
                      <div className={styles.actions}>
                        <button className={`${styles.btn} ${styles.btnSmall}`} onClick={() => void openBatch(batch)} type="button">
                          View
                        </button>
                        {batch.failedCount > 0 ? (
                          <button className={`${styles.btn} ${styles.btnSmall} ${styles.btnDanger}`} disabled={sending} onClick={() => void retryBatch(batch)} type="button">
                            Retry failed
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.state}>
            <span className={styles.stateIcon}><MessageSquare size={22} /></span>
            <h3>No SMS batches yet</h3>
            <p>Calculate recipients in step 1–3 and send — each batch lands here with its per-recipient status.</p>
            <a className={`${styles.btn} ${styles.btnPrimary}`} href="#sms-recipients">Start with recipients</a>
          </div>
        )}
      </section>

      {confirmOpen ? (
        <div className="xml-modal-backdrop" onClick={() => (sending ? null : setConfirmOpen(false))}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Confirm SMS send">
            <div className="xml-modal-head">
              <div>
                <h2><Send size={18} />Confirm {confirmTitle}</h2>
                <p>{preview?.recipientCount} recipient(s) · {preview?.totalSegments} segment(s)</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setConfirmOpen(false)} type="button"><XCircle size={18} /></button>
            </div>
            <div className="student-form form-modal-body">
              {!preview?.providerReady ? (
                <div className="form-message error">
                  No SMS provider is configured. Messages will be recorded as Queued/Failed rather than falsely marked as sent.
                </div>
              ) : null}
              {preview?.skippedCount ? (
                <div className="form-message saved">{preview.skippedCount} recipient(s) will be skipped (opted out or duplicate).</div>
              ) : null}
              <p>
                {sendNow
                  ? "Messages are queued and dispatched immediately."
                  : `Messages will be queued and dispatched at ${scheduledAt || "the chosen time"}.`}
              </p>
            </div>
            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" disabled={sending} onClick={() => setConfirmOpen(false)} type="button">Cancel</button>
              <button className="btn primary" disabled={sending} onClick={() => void dispatch()} type="button">
                {sending ? "Sending..." : `Yes, ${confirmTitle}`}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {batchDetail ? (
        <div className="xml-modal-backdrop" onClick={() => (detailLoading ? null : setBatchDetail(null))}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Batch ${batchDetail.batchNo}`}>
            <div className="xml-modal-head">
              <div>
                <h2><MessageSquare size={18} />{batchDetail.batchNo}</h2>
                <p>{batchDetail.templateName} · {batchMessages.length} message(s)</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setBatchDetail(null)} type="button"><XCircle size={18} /></button>
            </div>
            <div className="student-form form-modal-body">
              <div className="records-table">
                <div className="records-row promotion-row records-row-head">
                  <span>Inquiry</span><span>Mobile</span><span>Status</span><span>Segments</span><span>Detail</span>
                </div>
                {batchMessages.map((m) => (
                  <div className="records-row promotion-row" key={m.id}>
                    <span><strong>{m.inquiryNo}</strong><small>{m.contactName}</small></span>
                    <span>{m.mobile || "—"}</span>
                    <span><b className={`status-badge ${statusBadge(m.status)}`}>{m.status}</b></span>
                    <span>{m.segments}</span>
                    <span>{m.skipReason || m.error || m.sentAt || "—"}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="student-form-actions form-modal-foot">
              {batchDetail.failedCount > 0 ? (
                <button className="btn primary" disabled={sending} onClick={() => void retryBatch(batchDetail)} type="button">Retry Failed</button>
              ) : (
                <span className="issued-note"><CheckCircle2 size={14} />No failures in this batch.</span>
              )}
              <button className="btn secondary" onClick={() => setBatchDetail(null)} type="button">Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
