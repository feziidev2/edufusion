"use client";
/* eslint-disable @next/next/no-img-element -- Print the locally generated QR data URL directly. */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  Filter,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldX,
  Undo2,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import QRCode from "qrcode";
import type { PageSpec } from "@/lib/data";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";
import {
  REJECTION_REASONS,
  VALIDITY_WINDOWS,
  api,
  gatePayload,
  isExpired,
} from "@/lib/gate-passes";

/* ------------------------------------------------------------------ types */

type Pass = {
  id: number;
  passNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  pickupAdultName: string;
  pickupAdultCnic: string;
  pickupAdultPhone: string;
  pickupRelation: string;
  issuedOn: string;
  expiresAt: string;
  reason: string;
  status: string;
  usedAt: string;
  usedBy: string;
  reprintCount: number;
  createdBy: string;
  guardianMobile: string;
};

type LogEntry = {
  id: number;
  action: string;
  detail: string;
  actor: string;
  overrideReason: string;
  approvedBy: string;
  createdAt: string;
};

// /api/students answers with the legacy StudentRecord shape as well as the
// modern keys, so both are read rather than assuming one.
type GuardianHit = {
  admissionNo: string;
  name: string;
  email: string;
  phone: string;
  relation: string;
  isPrimary: number;
  status: string;
};

type StudentHit = {
  admissionNo: string;
  name: string;
  className: string;
  sectionName: string;
  campus: string;
  status: string;
  guardianName: string;
  guardianMobile: string;
  guardians: GuardianHit[];
};

type SlipDetails = {
  studentName: string;
  className: string;
  sectionName: string;
  pickupAdultName: string;
  pickupAdultCnic: string;
  expiresAt: string;
  reason: string;
};

const STATUS_TONE: Record<string, string> = {
  Issued: "tone-green",
  Used: "tone-blue",
  Revoked: "tone-red",
  Rejected: "tone-red",
  Expired: "tone-orange",
};

const emptyCounts = { activeCount: 0, expiredCount: 0, usedCount: 0, revokedCount: 0 };

/** Effective status: "Issued" but past its window reads as Expired everywhere. */
function effectiveStatus(pass: Pick<Pass, "status" | "expiresAt">): string {
  if (pass.status !== "Issued") return pass.status;
  return isExpired(pass.expiresAt) ? "Expired" : "Issued";
}

function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/* ----------------------------------------------------------------- screen */

export default function GatePassesView({ page }: { page: PageSpec }) {
  const [passes, setPasses] = useState<Pass[]>([]);
  const [counts, setCounts] = useState(emptyCounts);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  // issue form
  const [form, setForm] = useState({
    admissionNo: "", studentName: "", className: "", sectionName: "", campus: "",
    pickupAdultName: "", pickupAdultCnic: "", pickupAdultPhone: "", pickupRelation: "Father",
    reason: "", window: "2hr", expiresAt: "",
  });
  const [busy, setBusy] = useState("");
  const [results, setResults] = useState<StudentHit[]>([]);
  const [duplicate, setDuplicate] = useState<{ passNo: string; passId: number } | null>(null);

  // printable slip
  const [slip, setSlip] = useState<{ passNo: string; signature: string; details: SlipDetails } | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState("");

  // gate
  const [gateOpen, setGateOpen] = useState(false);
  const [gateCode, setGateCode] = useState("");
  const [gateResult, setGateResult] = useState<Record<string, unknown> | null>(null);
  const [gateMessage, setGateMessage] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideApprover, setOverrideApprover] = useState("");

  // log
  const [logFor, setLogFor] = useState<{ pass: Pass; log: LogEntry[] } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<Pass | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokeError, setRevokeError] = useState("");

  // Fetches without touching state, so the mount effect can call it directly.
  const fetchPasses = useCallback(async (filter: {
    statusFilter: string; search: string; from: string; to: string;
  }) => {
    const params = new URLSearchParams();
    if (filter.statusFilter) params.set("status", filter.statusFilter);
    if (filter.search.trim()) params.set("search", filter.search.trim());
    if (filter.from) params.set("from", filter.from);
    if (filter.to) params.set("to", filter.to);
    const [list, summary] = await Promise.all([
      api(`/api/gate-passes?${params}`) as Promise<{ passes: Pass[] }>,
      api("/api/gate-passes?summary=1") as Promise<typeof emptyCounts>,
    ]);
    return { passes: list.passes ?? [], counts: summary ?? emptyCounts };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchPasses({ statusFilter, search, from, to });
      setPasses(next.passes);
      setCounts(next.counts);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passes could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [fetchPasses, statusFilter, search, from, to]);

  // Mount only. Filters are applied by the Apply button, so typing in the
  // search box does not fire a query per keystroke.
  useEffect(() => {
    let active = true;
    fetchPasses({ statusFilter: "", search: "", from: "", to: "" })
      .then((next) => {
        if (!active) return;
        setPasses(next.passes);
        setCounts(next.counts);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Passes could not be loaded.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [fetchPasses]);

  useEffect(() => {
    if (!slip) return;
    let active = true;
    void QRCode.toDataURL(gatePayload(slip.passNo, slip.signature), {
      width: 280,
      margin: 1,
      errorCorrectionLevel: "M",
    }).then((url) => { if (active) setQrDataUrl(url); });
    return () => { active = false; };
  }, [slip]);

  const setField = (key: keyof typeof form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setDuplicate(null);
  };

  /* ------------------------------------------------------------- expiry */

  const expiryPreview = useMemo(() => {
    if (form.expiresAt) return form.expiresAt;
    const base = new Date();
    const chosen = VALIDITY_WINDOWS.find((w) => w.key === form.window);
    if (!chosen) return "";
    if ("endOfDay" in chosen && chosen.endOfDay) {
      const end = new Date(base);
      end.setHours(23, 59, 0, 0);
      return localInputValue(end);
    }
    const minutes = "minutes" in chosen ? chosen.minutes : 60;
    return localInputValue(new Date(base.getTime() + minutes * 60_000));
  }, [form.expiresAt, form.window]);

  const onWindowChange = (window: string) => {
    setForm((current) => ({ ...current, window, expiresAt: "" }));
  };

  /* ------------------------------------------------------- student search */

  const searchStudents = async () => {
    if (!form.admissionNo.trim()) return;
    setBusy("student");
    setError("");
    try {
      // Served by the gate-passes API, which also returns the guardians on file so
      // the adult collecting the child can be chosen from the same screen.
      const result = (await api(`/api/gate-passes?students=${encodeURIComponent(form.admissionNo.trim())}`)) as {
        students?: StudentHit[];
      };
      const needle = form.admissionNo.trim().toLowerCase();
      // The search is a text match, so an exact admission number is picked out
      // rather than trusting the first row.
      const exact = (result.students ?? []).find(
        (student) => String(student.admissionNo ?? "").toLowerCase() === needle,
      );
      const hit = exact ?? ((result.students ?? []).length === 1 ? result.students![0] : undefined);
      if (!hit) {
        setError("No student matches that admission number.");
        setForm((current) => ({ ...current, studentName: "", className: "", sectionName: "", campus: "" }));
        setResults([]);
        return;
      }
      const name = String(hit.name ?? "");
      setForm((current) => ({
        ...current,
        admissionNo: String(hit.admissionNo ?? form.admissionNo),
        studentName: name,
        className: String(hit.className ?? ""),
        sectionName: String(hit.sectionName ?? ""),
        campus: String(hit.campus ?? ""),
      }));
      setResults(result.students ?? []);
      if (!name) setError("That admission number matched a record with no name. Check the search.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Student could not be found.");
    } finally {
      setBusy("");
    }
  };

  /* -------------------------------------------------------------- issue */

  const issue = async () => {
    setBusy("issue");
    setError("");
    setMessage("");
    setDuplicate(null);
    try {
      const result = (await api("/api/gate-passes", {
        method: "POST",
        body: JSON.stringify({
          action: "issue",
          admissionNo: form.admissionNo,
          pickupAdultName: form.pickupAdultName,
          pickupAdultCnic: form.pickupAdultCnic,
          pickupAdultPhone: form.pickupAdultPhone,
          pickupRelation: form.pickupRelation,
          reason: form.reason,
          expiresAt: expiryPreview.replace("T", " ") + ":00",
        }),
      })) as { passNo: string; signature: string };

      setQrDataUrl("");
      setSlip({
        passNo: result.passNo,
        signature: result.signature,
        details: {
          studentName: form.studentName,
          className: form.className,
          sectionName: form.sectionName,
          pickupAdultName: form.pickupAdultName,
          pickupAdultCnic: form.pickupAdultCnic,
          expiresAt: expiryPreview.replace("T", " "),
          reason: form.reason,
        },
      });
      setMessage(`Pass ${result.passNo} issued. Print it or send the slip.`);
      await load();
    } catch (err) {
      const detail = err instanceof Error ? err.message : "The pass could not be issued.";
      // A duplicate authorisation is reported, not silently allowed.
      if (detail.includes("already exists")) {
        const match = /\((GP-[A-Z0-9-]+)\)/.exec(detail);
        setDuplicate({ passNo: match?.[1] ?? "", passId: 0 });
      }
      setError(detail);
    } finally {
      setBusy("");
    }
  };

  const reprint = async (pass: Pass) => {
    setBusy(`reprint-${pass.id}`);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/gate-passes", {
        method: "POST",
        body: JSON.stringify({
          action: "reprint",
          passNo: pass.passNo,
          admissionNo: pass.admissionNo,
          pickupAdultName: pass.pickupAdultName,
          pickupAdultCnic: pass.pickupAdultCnic,
          issuedOn: pass.issuedOn,
          reason: pass.reason,
        }),
      })) as { passNo: string; signature?: string };

      setQrDataUrl("");
      // Reprint reuses the existing pass, so it signs the SAME number.
      setSlip({
        passNo: result.passNo,
        signature: result.signature ?? "",
        details: {
          studentName: pass.studentName,
          className: pass.className,
          sectionName: pass.sectionName,
          pickupAdultName: pass.pickupAdultName,
          pickupAdultCnic: pass.pickupAdultCnic,
          expiresAt: pass.expiresAt,
          reason: pass.reason,
        },
      });
      setMessage(`Reprinted ${result.passNo}. Same authorisation — no new pass was issued.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The pass could not be reprinted.");
    } finally {
      setBusy("");
    }
  };

  const revoke = async () => {
    const pass = revokeTarget;
    if (!pass) return;
    const reason = revokeReason.trim();
    if (!reason) { setRevokeError("A reason is required to revoke a pass."); return; }
    setBusy(`revoke-${pass.id}`);
    setRevokeError("");
    try {
      await api("/api/gate-passes", { method: "POST", body: JSON.stringify({ action: "revoke", passNo: pass.passNo, reason }) });
      setMessage(`${pass.passNo} revoked.`);
      setRevokeTarget(null);
      setRevokeReason("");
      await load();
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : "The pass could not be revoked.");
    } finally {
      setBusy("");
    }
  };

  const openLog = async (pass: Pass) => {
    setBusy(`log-${pass.id}`);
    try {
      const result = (await api(`/api/gate-passes?passId=${pass.id}`)) as { pass: Pass; log: LogEntry[] };
      setLogFor({ pass: result.pass, log: result.log ?? [] });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The pass log could not be loaded.");
    } finally {
      setBusy("");
    }
  };

  /* --------------------------------------------------------------- gate */

  const scan = async () => {
    if (!gateCode.trim()) return;
    setBusy("scan");
    setGateMessage("");
    setGateResult(null);
    try {
      const result = (await api(`/api/gate-passes?gate=1&passNo=${encodeURIComponent(gateCode.trim())}`)) as Record<string, unknown>;
      setGateResult(result);
      setGateMessage("Pass found. Check the adult's CNIC against the pass before releasing the child.");
    } catch (err) {
      setGateMessage(err instanceof Error ? err.message : "The pass could not be read.");
      setGateResult(null);
    } finally {
      setBusy("");
    }
  };

  const gateAction = async (action: "collect" | "reject" | "override", extra: Record<string, unknown> = {}) => {
    if (!gateResult) return;
    setBusy(action);
    setGateMessage("");
    try {
      await api("/api/gate-passes", {
        method: "POST",
        body: JSON.stringify({ action, passNo: gateCode.trim(), ...extra }),
      });
      setGateMessage(
        action === "collect" ? "Child released. Exit time recorded on the pass."
        : action === "override" ? "Emergency override recorded with the reason and approver."
        : "Rejection recorded on the pass log.",
      );
      setGateResult(null);
      setGateCode("");
      setOverrideReason("");
      setOverrideApprover("");
      await load();
    } catch (err) {
      setGateMessage(err instanceof Error ? err.message : "That gate action could not be completed.");
    } finally {
      setBusy("");
    }
  };

  const canIssue =
    form.admissionNo.trim() && form.studentName && form.pickupAdultName.trim() &&
    form.pickupAdultCnic.trim() && form.reason.trim() && expiryPreview;

  return (
    <section className={`${staffStyles.page} gate-pass-page`}>
      <StaffHead
        actions={<>
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} onClick={() => { setGateOpen(true); setGateResult(null); setGateMessage(""); setGateCode(""); }} type="button">
            <QrCode size={15} />Gate Scanner
          </button>
          <button className={staffStyles.heroLink} disabled={loading} onClick={() => void load()} style={{ border: 0, cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.55 : 1 }} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<QrCode size={17} />}
        tag={counts.activeCount ? `${counts.activeCount} Valid` : "None Active"}
        tagOn={counts.activeCount > 0}
        title="Gate pickup authorization"
      >
        {counts.activeCount
          ? `${counts.activeCount} valid gate pass${counts.activeCount === 1 ? "" : "es"} ready for collection · Verify QR code or pass code at the exit gate.`
          : "No active gate passes right now. Issue a new pass below with guardian CNIC and pickup window."}
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Valid Passes", value: counts.activeCount, icon: <ShieldCheck size={18} /> },
        { label: "Expired", value: counts.expiredCount, icon: <Clock size={18} /> },
        { label: "Collected", value: counts.usedCount, icon: <UserCheck size={18} /> },
        { label: "Revoked", value: counts.revokedCount, icon: <ShieldX size={18} /> },
      ]} />

      <StaffRail active={slip ? 2 : 1} steps={["Issue pass", "Pass slip", "History"]} />

      {error ? <div className="form-message error">{error}</div> : null}
      {message ? <div className="form-message saved">{message}</div> : null}

      <section className="promotion-workspace gate-pass-workspace">
        {/* ----------------------------------------------- issue pass */}
        <article className="advanced-search promotion-controls gate-pass-form-card">
          <div className="advanced-search-head">
            <div><p className="gate-pass-kicker">Create a pass</p><h2><ClipboardCheck size={22} />Issue a Gate Pass</h2><p className="gate-pass-section-copy">Confirm the child, collecting adult, and pickup window.</p></div>
          </div>

          <section className="student-form-section gate-pass-step">
            <h3>1. Student</h3>
            <div className="student-form gate-pass-student-search">
              <label><span>Admission Number</span>
                <input
                  onChange={(e) => setField("admissionNo", e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === "Enter") void searchStudents(); }}
                  placeholder="EF-2026-0001"
                  value={form.admissionNo}
                />
              </label>
              <div className="btn-field">
                <button className="btn secondary" disabled={busy === "student"} onClick={() => void searchStudents()} type="button">
                  <Search size={15} />Find
                </button>
              </div>
            </div>
            {form.studentName ? (
              <>
                <p className="form-hint">
                  <CheckCircle2 size={13} /> {form.studentName} — {form.className} {form.sectionName} · {form.campus}
                </p>
                {/* Guardians on file are the usual collecting adults, so they
                    are offered rather than retyped. Pre-filling is a shortcut,
                    not an approval: the CNIC still has to be confirmed. */}
                {results.find((r) => r.admissionNo === form.admissionNo)?.guardians?.length ? (
                  <div className="btn-row">
                    {results
                      .find((r) => r.admissionNo === form.admissionNo)!
                      .guardians.map((guardian) => (
                        <button
                          className="btn secondary"
                          key={`${guardian.email}-${guardian.relation}`}
                          onClick={() => {
                            setForm((current) => ({
                              ...current,
                              pickupAdultName: guardian.name,
                              pickupAdultPhone: guardian.phone,
                              pickupRelation: guardian.relation,
                            }));
                            setDuplicate(null);
                          }}
                          type="button"
                        >
                          <UserCheck size={14} />{guardian.name} ({guardian.relation})
                        </button>
                      ))}
                  </div>
                ) : null}
              </>
            ) : results.length ? (
              <div className="gate-results">
                {results.map((hit) => (
                  <button
                    className="gate-result"
                    key={hit.admissionNo}
                    onClick={() => {
                      setForm((current) => ({
                        ...current,
                        admissionNo: hit.admissionNo,
                        studentName: hit.name,
                        className: hit.className,
                        sectionName: hit.sectionName,
                        campus: hit.campus,
                      }));
                      setError("");
                    }}
                    type="button"
                  >
                    <strong>{hit.name}</strong>
                    <small>{hit.admissionNo} · {hit.className} {hit.sectionName} · {hit.campus}</small>
                  </button>
                ))}
              </div>
            ) : (
              <p className="form-hint">Search by admission number or name to confirm the child before issuing.</p>
            )}
          </section>

          <section className="student-form-section gate-pass-step">
            <h3>2. Adult collecting the child</h3>
            <div className="student-form">
              <label><span>Adult name *</span>
                <input onChange={(e) => setField("pickupAdultName", e.target.value)} value={form.pickupAdultName} />
              </label>
              <label><span>CNIC * (identity proof)</span>
                <input onChange={(e) => setField("pickupAdultCnic", e.target.value)} placeholder="35202-1234567-8" value={form.pickupAdultCnic} />
              </label>
              <label><span>Mobile</span>
                <input onChange={(e) => setField("pickupAdultPhone", e.target.value)} value={form.pickupAdultPhone} />
              </label>
              <label><span>Relationship</span>
                <select onChange={(e) => setField("pickupRelation", e.target.value)} value={form.pickupRelation}>
                  {["Father", "Mother", "Guardian", "Relative", "Driver", "Other"].map((r) => <option key={r}>{r}</option>)}
                </select>
              </label>
            </div>
            <p className="form-hint">A name is not identity. The gate checks this CNIC against the document in front of them.</p>
          </section>

          <section className="student-form-section gate-pass-step">
            <h3>3. Validity &amp; reason</h3>
            <div className="student-form">
              <label><span>Valid for</span>
                <select onChange={(e) => onWindowChange(e.target.value)} value={form.window}>
                  {VALIDITY_WINDOWS.map((w) => <option key={w.key} value={w.key}>{w.label}</option>)}
                </select>
              </label>
              <label><span>Valid until (overridable)</span>
                <input
                  onChange={(e) => setField("expiresAt", e.target.value)}
                  type="datetime-local"
                  value={expiryPreview}
                />
              </label>
              <label className="span-2"><span>Reason *</span>
                <input
                  onChange={(e) => setField("reason", e.target.value)}
                  placeholder="e.g. Fever — collecting early, back by 3pm"
                  value={form.reason}
                />
              </label>
            </div>
          </section>

          {duplicate ? (
            <div className="form-message error">
              A pass already exists for this adult and child today.
              {duplicate.passNo ? <> Reprint <strong>{duplicate.passNo}</strong> instead of issuing a second one.</> : null}
            </div>
          ) : null}

          <button className="btn primary wide gate-pass-generate" disabled={!canIssue || busy === "issue"} onClick={() => void issue()} type="button">
            {busy === "issue" ? "Issuing…" : "Generate Pass"}
          </button>
          <p className="form-hint">Issued by the signed-in staff member and recorded on the pass log.</p>
        </article>

        {/* ---------------------------------------------- printable slip */}
        <article className="records-table-card gate-pass-preview-card">
          <div className="promotion-table-head">
            <div><h2>Pass Slip</h2><p>QR encodes the pass number and a signature, so a hand-edited code fails at the gate.</p></div>
          </div>
          {slip ? (
            <div className="gate-slip">
              <div className="gate-slip-head">
                <span className="gate-school">EduFusion Suite</span>
                <span className="gate-passno">{slip.passNo}</span>
              </div>
              {qrDataUrl ? <img alt={`QR code for ${slip.passNo}`} className="gate-slip-qr" src={qrDataUrl} /> : <span className="gate-slip-qr-loading">Preparing QR code…</span>}
              <div className="gate-slip-body">
                <dl className="detail-grid">
                  <div><dt>Child</dt><dd>{slip.details.studentName}</dd></div>
                  <div><dt>Class</dt><dd>{slip.details.className} {slip.details.sectionName}</dd></div>
                  <div><dt>Collecting adult</dt><dd>{slip.details.pickupAdultName}</dd></div>
                  <div><dt>CNIC</dt><dd>{slip.details.pickupAdultCnic}</dd></div>
                  <div><dt>Valid until</dt><dd>{slip.details.expiresAt}</dd></div>
                  <div><dt>Reason</dt><dd>{slip.details.reason}</dd></div>
                </dl>
              </div>
              <p className="gate-slip-note">Valid only for the named adult. Not transferable. The gate records the exit time.</p>
              <div className="btn-row">
                <button className="btn primary" disabled={!qrDataUrl} onClick={() => window.print()} type="button"><Printer size={15} />Print</button>
                <button className="btn secondary" onClick={() => setSlip(null)} type="button">Close</button>
              </div>
            </div>
          ) : <div className="gate-pass-preview-empty"><span><QrCode size={34} /></span><h3>Your pass preview appears here</h3><p>Find a student, enter the collecting adult, then generate a signed pass with a scannable QR code.</p><small>Existing passes can be reprinted from the history below.</small></div>}
        </article>
      </section>

      {/* ------------------------------------------------------ pass list */}
      <section className="advanced-search gate-pass-filter-panel">
        <div className="advanced-search-head">
          <div><p className="gate-pass-kicker">Pass history</p><h2><Filter size={22} />Find a pass</h2></div>
          <span className="records-total">{passes.length} shown</span>
        </div>
        <div className="records-filter-grid gate-pass-filter-grid">
          <label><span>Status</span>
            <select onChange={(e) => setStatusFilter(e.target.value)} value={statusFilter}>
              <option value="">All</option>
              {["Active", "Expired", "Used", "Revoked"].map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className="span-2"><span>Pass no, student, adult or CNIC</span>
            <input onChange={(e) => setSearch(e.target.value)} value={search} />
          </label>
          <label><span>Issued from</span><input onChange={(e) => setFrom(e.target.value)} type="date" value={from} /></label>
          <label><span>Issued to</span><input onChange={(e) => setTo(e.target.value)} type="date" value={to} /></label>
        </div>
        <div className="gate-pass-filter-actions"><button className="btn primary" disabled={loading} onClick={() => void load()} type="button"><Search size={15} />Apply filters</button></div>
      </section>

      <section className="records-table-card gate-pass-history-card">
        <div className="promotion-table-head">
          <div><h2>Gate Passes</h2><p>Review pickup windows and gate activity. Reprints keep the original pass number.</p></div>
        </div>
        <div className="gate-pass-history-list">
          {passes.map((pass) => {
            const status = effectiveStatus(pass);
            return (
              <article className="gate-pass-history-item" key={pass.id}>
                <div className="gate-pass-history-top"><div><strong>{pass.passNo}</strong><small>Issued {pass.issuedOn}</small></div><span className={`status-pill ${STATUS_TONE[status] ?? "tone-grey"}`}>{status}</span></div>
                <div className="gate-pass-history-details">
                  <div><span>Student</span><strong>{pass.studentName}</strong><small>{pass.className} {pass.sectionName} · {pass.admissionNo}</small></div>
                  <div><span>Collecting adult</span><strong>{pass.pickupAdultName}</strong><small>{pass.pickupAdultCnic} · {pass.pickupRelation}</small></div>
                  <div><span>Valid until</span><strong>{pass.expiresAt}</strong><small>{pass.reason}</small></div>
                </div>
                <div className="gate-pass-history-foot"><span>{pass.reprintCount + 1} print{pass.reprintCount === 0 ? "" : "s"}</span><div className="row-actions">
                  <button className="icon-btn" onClick={() => void openLog(pass)} title="Pass log" type="button"><Eye size={16} /></button>
                  <button className="icon-btn" disabled={busy === `reprint-${pass.id}` || pass.status === "Revoked"} onClick={() => void reprint(pass)} title="Reprint (same pass)" type="button">
                    <Printer size={16} />
                  </button>
                  {pass.status !== "Used" && pass.status !== "Revoked" ? (
                    <button className="icon-btn" disabled={busy === `revoke-${pass.id}`} onClick={() => { setRevokeTarget(pass); setRevokeReason(""); setRevokeError(""); }} title="Revoke" type="button">
                      <Undo2 size={16} />
                    </button>
                  ) : null}
                </div></div>
              </article>
            );
          })}
          {passes.length === 0 ? <div className="gate-pass-history-empty"><QrCode size={26} /><strong>{loading ? "Loading passes…" : "No passes found"}</strong><span>{loading ? "Checking the latest records." : "Try different filters or issue a new gate pass above."}</span></div> : null}
        </div>
      </section>

      {revokeTarget ? (
        <div className="xml-modal-backdrop" onClick={() => { if (!busy) setRevokeTarget(null); }}>
          <div className="xml-modal form-modal gate-pass-revoke-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Revoke pass ${revokeTarget.passNo}`}>
            <div className="xml-modal-head">
              <div><h2>Revoke Gate Pass</h2><p>{revokeTarget.passNo} · {revokeTarget.studentName}</p></div>
              <button aria-label="Close" className="icon-btn" disabled={Boolean(busy)} onClick={() => setRevokeTarget(null)} type="button"><X size={18} /></button>
            </div>
            <div className="form-modal-body">
              <p className="form-hint">The gate will refuse this pass after revocation. The reason is recorded in its log.</p>
              <label className="gate-pass-revoke-field"><span>Reason *</span>
                <textarea autoFocus rows={3} value={revokeReason} onChange={(event) => { setRevokeReason(event.target.value); setRevokeError(""); }} placeholder="Explain why this pass is being revoked" />
              </label>
              {revokeError ? <div className="form-message error" role="alert">{revokeError}</div> : null}
              <div className="btn-row gate-pass-revoke-actions">
                <button className="btn secondary" disabled={Boolean(busy)} onClick={() => setRevokeTarget(null)} type="button">Cancel</button>
                <button className="btn danger" disabled={Boolean(busy)} onClick={() => void revoke()} type="button"><Undo2 size={15} />{busy ? "Revoking…" : "Revoke Pass"}</button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* --------------------------------------------------- gate scanner */}
      {gateOpen ? (
        <div className="xml-modal-backdrop" onClick={() => setGateOpen(false)}>
          <div className="xml-modal form-modal wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Gate scanner">
            <div className="xml-modal-head">
              <div><h2>Gate Check</h2><p>Scan the QR or type the pass number, then verify the adult against their CNIC.</p></div>
              <button aria-label="Close" className="icon-btn" onClick={() => setGateOpen(false)} type="button"><X size={18} /></button>
            </div>

            <div className="form-modal-body">
              <div className="btn-row">
                <input
                  onChange={(e) => setGateCode(e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === "Enter") void scan(); }}
                  placeholder="GP-2026-0001-XXXXXX"
                  value={gateCode}
                />
                <button className="btn primary" disabled={busy === "scan" || !gateCode.trim()} onClick={() => void scan()} type="button">
                  <QrCode size={15} />{busy === "scan" ? "Reading…" : "Scan"}
                </button>
              </div>

              {gateMessage ? <div className="form-message saved">{gateMessage}</div> : null}

              {gateResult?.pass ? (
                (() => {
                  const pass = gateResult.pass as unknown as Pass;
                  const status = effectiveStatus(pass);
                  const blocked = status !== "Issued";
                  return (
                    <>
                      <section className="student-form-section">
                        <h3>Pass Details</h3>
                        <dl className="detail-grid">
                          <div><dt>Pass No</dt><dd>{pass.passNo}</dd></div>
                          <div><dt>Status</dt><dd><span className={`status-pill ${STATUS_TONE[status] ?? "tone-grey"}`}>{status}</span></dd></div>
                          <div><dt>Child</dt><dd>{pass.studentName} — {pass.className} {pass.sectionName}</dd></div>
                          <div><dt>Valid Until</dt><dd>{pass.expiresAt}</dd></div>
                          <div><dt>Authorised Adult</dt><dd>{pass.pickupAdultName}</dd></div>
                          <div><dt>Adult CNIC</dt><dd>{pass.pickupAdultCnic}</dd></div>
                          <div><dt>Reason</dt><dd>{pass.reason}</dd></div>
                          <div><dt>Class Teacher Phone</dt><dd>{maskPhone(pass.guardianMobile)}</dd></div>
                        </dl>
                      </section>

                      {blocked ? (
                        <div className="form-message error">
                          <AlertTriangle size={15} /> This pass is {status.toLowerCase()} and must not be honoured without an override.
                        </div>
                      ) : null}

                      {status === "Used" ? (
                        <p className="form-hint">Already collected at {pass.usedAt} by {pass.usedBy}.</p>
                      ) : (
                        <div className="btn-row">
                          <button className="btn primary" disabled={busy !== ""} onClick={() => void gateAction("collect")} type="button">
                            <UserCheck size={15} />Release &amp; Record Exit
                          </button>
                          <button className="btn secondary" disabled={busy !== ""} onClick={() => void gateAction("reject")} type="button">
                            <XCircle size={15} />Record Rejection
                          </button>
                        </div>
                      )}

                      {status === "Expired" || status === "Revoked" || status === "Rejected" ? (
                        <section className="student-form-section">
                          <h3>Emergency Override</h3>
                          <p className="form-hint">Requires a reason and a named approver. Both are written to the pass log with your name.</p>
                          <div className="student-form">
                            <label className="span-2"><span>Override reason *</span>
                              <input onChange={(e) => setOverrideReason(e.target.value)} value={overrideReason} />
                            </label>
                            <label><span>Approved by *</span>
                              <input onChange={(e) => setOverrideApprover(e.target.value)} placeholder="Principal / duty teacher name" value={overrideApprover} />
                            </label>
                          </div>
                          <button
                            className="btn danger"
                            disabled={busy === "override" || !overrideReason.trim() || !overrideApprover.trim()}
                            onClick={() => void gateAction("override", { overrideReason: overrideReason.trim(), approvedBy: overrideApprover.trim() })}
                            type="button"
                          >
                            {busy === "override" ? "Recording…" : "Override & Release"}
                          </button>
                        </section>
                      ) : null}

                      <details className="gate-reasons">
                        <summary>Rejection reasons</summary>
                        <ul>{REJECTION_REASONS.map((r) => <li key={r}>{r}</li>)}</ul>
                      </details>
                    </>
                  );
                })()
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* --------------------------------------------------------- log */}
      {logFor ? (
        <div className="xml-modal-backdrop" onClick={() => setLogFor(null)}>
          <div className="xml-modal form-modal wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Pass log">
            <div className="xml-modal-head">
              <div><h2>{logFor.pass.passNo}</h2><p>{logFor.pass.studentName} · collecting adult {logFor.pass.pickupAdultName}</p></div>
              <button aria-label="Close" className="icon-btn" onClick={() => setLogFor(null)} type="button"><X size={18} /></button>
            </div>
            <div className="form-modal-body">
              <div className="log-list">
                {logFor.log.map((entry) => (
                  <div className="log-row" key={entry.id}>
                    <span className="log-when">{entry.createdAt}</span>
                    <span className="log-action">{entry.action}</span>
                    <span className="log-detail">
                      {entry.detail}
                      {entry.overrideReason ? (
                        <em className="log-override">
                          Override: {entry.overrideReason} (approved by {entry.approvedBy})
                        </em>
                      ) : null}
                    </span>
                    <span className="log-actor">{entry.actor}</span>
                  </div>
                ))}
                {logFor.log.length === 0 ? <p className="form-hint">No entries.</p> : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function maskPhone(value: string): string {
  const clean = String(value ?? "").replace(/\D/g, "");
  return clean.length > 4 ? `•••••${clean.slice(-4)}` : "—";
}
