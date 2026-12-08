"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bus,
  CheckCircle2,
  CircleAlert,
  ClipboardList,
  FileText,
  Loader2,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Split,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { api } from "@/lib/fee-payments";

/**
 * Generate Transport Fee (PRD module 17, the transport service).
 *
 * "Month/date range*, routes/stops*, active riders*, fee basis aur due
 *  date choose > pickup start/end aur partial month policy calculate >
 *  preview > generate/issue. Monthly fee already transport charge include
 *  karti ho to yahan duplicate block. Route change effective date se
 *  pricing apply ho."
 *
 * Three things this screen does with care:
 *
 *   - A rider's month is split into LEGS. Every assignment that overlaps
 *     the window contributes one leg, priced by ITS route and prorated to
 *     the days it ran - so a route change on the 16th prices the month in
 *     two halves, each from its own effective date.
 *   - It never bills a transport charge the monthly bill already carried.
 *   - It computes the partial-month policy instead of guessing: prorate to
 *     the days, bill the full fee, or skip a partial service.
 */

type Stop = { id: number; name: string; pickupTime: string; dropTime: string };

type Route = {
  id: number;
  campus: string;
  name: string;
  code: string;
  vehicleNo: string;
  monthlyFee: number;
  stops: Stop[];
};

type Rider = {
  id: number;
  admissionNo: string;
  studentName: string;
  nationalIdLast4: string;
  campus: string;
  routeId: number;
  direction: string;
  effectiveFrom: string;
  effectiveTo: string;
  routeName: string;
  routeCode: string;
  stopName: string;
};

type Leg = {
  routeId: number;
  routeName: string;
  stopName: string;
  direction: string;
  start: string;
  end: string;
  days: number;
  fullFee: number;
  factor: number;
  amount: number;
  taxRate: number;
  source: string;
  skipped: boolean;
  skipNote: string;
};

type PreviewRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  routes: string;
  legs: Leg[];
  netAmount: number;
  taxAmount: number;
  errors: string[];
  status: "Ready" | "Error";
};

type Preview = {
  rows: PreviewRow[];
  window: { start: string; end: string; monthStart: string; monthEnd: string; daysInMonth: number };
  summary: { riders: number; legs: number; ready: number; errors: number; net: number; tax: number };
};

const money = (value: number) => (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function GenerateTransportFeeView({ page }: { page: PageSpec }) {
  const [step, setStep] = useState(0);
  const [options, setOptions] = useState<{ campuses: string[]; sessions: string[]; routes: Route[]; riders: Rider[] } | null>(null);
  const [form, setForm] = useState({
    campus: "",
    sessionName: "",
    month: new Date().toISOString().slice(0, 7),
    pickupStart: "",
    pickupEnd: "",
    basis: "Route",
    policy: "Prorate",
    issueDate: new Date().toISOString().slice(0, 10),
    dueDate: "",
  });
  const [selectedRoutes, setSelectedRoutes] = useState<number[]>([]);
  const [selectedRiders, setSelectedRiders] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [job, setJob] = useState<{ id: number; status: string; successCount: number; errorCount: number; totalRecords: number; notes: string } | null>(null);
  const [jobRecords, setJobRecords] = useState<Array<{ id: number; admissionNo: string; studentName: string; status: string; invoiceNo: string; errorMessage: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [adding, setAdding] = useState<"route" | "stop" | "rider" | null>(null);
  const [routeDraft, setRouteDraft] = useState({ name: "", code: "", vehicleNo: "", monthlyFee: "" });
  const [stopDraft, setStopDraft] = useState({ routeId: "", name: "", pickupTime: "", dropTime: "" });
  const [riderDraft, setRiderDraft] = useState({ riderName: "", nationalId: "", routeId: "", stopId: "", direction: "Pickup & Drop", effectiveFrom: "", effectiveTo: "" });

  const monthRange = useMemo(() => {
    const [year, month] = form.month.split("-").map(Number);
    if (!year || !month) return { start: "", end: "", days: 0 };
    const last = new Date(year, month, 0).getDate();
    return {
      start: form.pickupStart || `${form.month}-01`,
      end: form.pickupEnd || `${form.month}-${String(last).padStart(2, "0")}`,
      days: last,
    };
  }, [form.month, form.pickupStart, form.pickupEnd]);

  const visibleRiders = useMemo(() => {
    const list = options?.riders ?? [];
    return selectedRoutes.length ? list.filter((rider) => selectedRoutes.includes(rider.routeId)) : list;
  }, [options, selectedRoutes]);

  const load = useCallback(async (campusOverride?: string) => {
    setBusy(true);
    try {
      const target = campusOverride ?? form.campus;
      const payload = (await api(`/api/fee-billing?action=transport-options&campus=${encodeURIComponent(target)}`)) as {
        options: { campuses: string[]; sessions: string[]; routes: Route[]; riders: Rider[] };
      };
      setOptions(payload.options);
      setForm((current) => ({
        ...current,
        campus: current.campus || payload.options.campuses[0] || "",
        sessionName: current.sessionName || payload.options.sessions[0] || "",
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The transport options could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, [form.campus]);

  const openAdd = (kind: "route" | "stop" | "rider") => {
    setAdding((current) => current === kind ? null : kind);
    setError("");
  };

  const saveAdd = async (kind: "route" | "stop" | "rider") => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const draft = kind === "route" ? routeDraft : kind === "stop" ? stopDraft : riderDraft;
      const result = await api("/api/transport/setup", {
        method: "POST",
        body: JSON.stringify({ action: kind, campus: form.campus, sessionName: form.sessionName, ...draft }),
      }) as { message: string };
      await load();
      setMessage(result.message);
      setAdding(null);
      if (kind === "route") setRouteDraft({ name: "", code: "", vehicleNo: "", monthlyFee: "" });
      if (kind === "stop") setStopDraft({ routeId: "", name: "", pickupTime: "", dropTime: "" });
      if (kind === "rider") setRiderDraft({ riderName: "", nationalId: "", routeId: "", stopId: "", direction: "Pickup & Drop", effectiveFrom: "", effectiveTo: "" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transport record could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const deleteRider = async (rider: Rider) => {
    if (!window.confirm(`Delete ${rider.studentName} from active riders? Past invoices will remain in the billing history.`)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api(`/api/transport/setup?id=${rider.id}&campus=${encodeURIComponent(form.campus)}`, {
        method: "DELETE",
      }) as { message: string };
      setSelectedRiders((current) => current.filter((value) => value !== rider.admissionNo));
      await load();
      setMessage(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The rider could not be deleted.");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    api("/api/fee-billing?action=transport-options")
      .then((payload) => {
        if (!active) return;
        const result = payload as {
          options: { campuses: string[]; sessions: string[]; routes: Route[]; riders: Rider[] };
        };
        setOptions(result.options);
        setForm((current) => ({
          ...current,
          campus: current.campus || result.options.campuses[0] || "",
          sessionName: current.sessionName || result.options.sessions[0] || "",
        }));
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "The transport options could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  const runPreview = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const params = new URLSearchParams({
        action: "transport-preview",
        campus: form.campus,
        sessionName: form.sessionName,
        month: form.month,
        pickupStart: form.pickupStart,
        pickupEnd: form.pickupEnd,
        basis: form.basis,
        policy: form.policy,
        routeIds: selectedRoutes.join(","),
        admissionNos: selectedRiders.join(","),
      });
      const result = (await api(`/api/fee-billing?${params.toString()}`)) as { preview: Preview };
      setPreview(result.preview);
      setStep(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The preview could not be built.");
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({
          action: "generate-transport-draft",
          ...form,
          routeIds: selectedRoutes,
          admissionNos: selectedRiders,
        }),
      })) as { jobId: number; success: number; errors: number; message: string };
      setMessage(result.message);
      const opened = (await api(`/api/fee-billing?action=job&jobId=${result.jobId}`)) as {
        job: { id: number; status: string; successCount: number; errorCount: number; totalRecords: number; notes: string };
        records: Array<{ id: number; admissionNo: string; studentName: string; status: string; invoiceNo: string; errorMessage: string }>;
      };
      setJob(opened.job);
      setJobRecords(opened.records);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The draft could not be generated.");
    } finally {
      setBusy(false);
    }
  };

  const issue = async () => {
    if (!job) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-billing", {
        method: "POST",
        body: JSON.stringify({ action: "issue", jobId: job.id }),
      })) as { message: string };
      setMessage(result.message);
      const opened = (await api(`/api/fee-billing?action=job&jobId=${job.id}`)) as {
        job: { id: number; status: string; successCount: number; errorCount: number; totalRecords: number; notes: string };
        records: Array<{ id: number; admissionNo: string; studentName: string; status: string; invoiceNo: string; errorMessage: string }>;
      };
      setJob(opened.job);
      setJobRecords(opened.records);
      setStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invoices could not be issued.");
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setStep(0);
    setPreview(null);
    setJob(null);
    setJobRecords([]);
    setSelectedRiders([]);
    setForm((current) => ({ ...current, pickupStart: "", pickupEnd: "" }));
  };

  return (
    <div className="tf-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Generate Transport Fee</h1>
          <p>
            Monthly service, priced by route or plan. A rider&apos;s month is split into legs, so a
            route change prices from its own effective date, and a charge the monthly bill already
            carried is never billed twice.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={() => load()} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
      </section>

      {error ? (
        <div className="notice ar-notice-error">
          <AlertTriangle size={16} />
          {error}
          <button className="ar-dismiss" onClick={() => setError("")} type="button">
            <X size={14} />
          </button>
        </div>
      ) : null}
      {message ? (
        <div className="notice success">
          <CheckCircle2 size={16} />
          {message}
        </div>
      ) : null}

      <ol className="fm-steps">
        {["Scope", "Preview", "Draft", "Issued"].map((label, index) => (
          <li className={`fm-step ${index < step ? "done" : index === step ? "on" : ""}`} key={label}>
            <span>{index < step ? <CheckCircle2 size={15} /> : index + 1}</span>
            <b>{label}</b>
          </li>
        ))}
      </ol>

      <div className="fm-layout">
        <div className="fm-main">
          {/* ---------------- 1. scope ---------------- */}
          {step === 0 ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <Bus size={18} />
                </span>
                <div>
                  <h2>What is being billed</h2>
                  <p>The month or date range, the routes, the riders, and how a partial month prices.</p>
                </div>
              </header>

              <div className="fm-grid">
                <label>
                  Campus *
                  <select
                    value={form.campus}
                    onChange={(event) => {
                      const campus = event.target.value;
                      setForm((current) => ({ ...current, campus }));
                      setSelectedRoutes([]);
                      setSelectedRiders([]);
                      load(campus);
                    }}
                  >
                    {(options?.campuses ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Session *
                  <select value={form.sessionName} onChange={(event) => setForm((current) => ({ ...current, sessionName: event.target.value }))}>
                    {(options?.sessions ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Billing month *
                  <input type="month" value={form.month} onChange={(event) => setForm((current) => ({ ...current, month: event.target.value }))} />
                </label>
                <label>
                  Fee basis *
                  <select value={form.basis} onChange={(event) => setForm((current) => ({ ...current, basis: event.target.value }))}>
                    <option value="Route">Route fee</option>
                    <option value="Plan">Class transport plan</option>
                  </select>
                </label>
                <label>
                  Partial month policy *
                  <select value={form.policy} onChange={(event) => setForm((current) => ({ ...current, policy: event.target.value }))}>
                    <option value="Prorate">Prorate to the days</option>
                    <option value="Full">Full fee anyway</option>
                    <option value="Skip">Skip a partial month</option>
                  </select>
                </label>
                <label>
                  Pickup start
                  <input type="date" value={form.pickupStart} placeholder={monthRange.start} onChange={(event) => setForm((current) => ({ ...current, pickupStart: event.target.value }))} />
                </label>
                <label>
                  Pickup end
                  <input type="date" value={form.pickupEnd} placeholder={monthRange.end} onChange={(event) => setForm((current) => ({ ...current, pickupEnd: event.target.value }))} />
                </label>
                <label>
                  Issue date *
                  <input type="date" value={form.issueDate} onChange={(event) => setForm((current) => ({ ...current, issueDate: event.target.value }))} />
                </label>
                <label>
                  Due date *
                  <input type="date" value={form.dueDate} onChange={(event) => setForm((current) => ({ ...current, dueDate: event.target.value }))} />
                </label>
              </div>

              <div className="tf-window">
                <Split size={15} />
                <span>
                  Service window <b>{monthRange.start || "-"} to {monthRange.end || "-"}</b> ({monthRange.days} days of the month).
                  One-way riders price on 60% of the fee.
                </span>
              </div>

              <div className="tf-routes">
                <div className="fm-students-head">
                  <div>
                    <h3>
                      <MapPin size={15} /> Routes &amp; stops
                    </h3>
                    <p>{selectedRoutes.length ? `${selectedRoutes.length} route(s) chosen.` : "All routes, unless you pick some."}</p>
                  </div>
                  <div className="tf-inline-actions">
                    <button className="btn secondary" onClick={() => openAdd("route")} type="button"><Plus size={14} />New route</button>
                    <button className="btn secondary" onClick={() => openAdd("stop")} type="button"><Plus size={14} />New stop</button>
                    {selectedRoutes.length ? <button className="btn secondary" onClick={() => setSelectedRoutes([])} type="button">Clear routes</button> : null}
                  </div>
                </div>
                {adding === "route" ? (
                  <form className="tf-add-form" onSubmit={(event) => { event.preventDefault(); saveAdd("route"); }}>
                    <h4>Add route on {form.campus}</h4>
                    <div className="fm-grid">
                      <label>Route name *<input required maxLength={120} value={routeDraft.name} onChange={(event) => setRouteDraft({ ...routeDraft, name: event.target.value })} /></label>
                      <label>Route code *<input required maxLength={30} pattern="[A-Za-z0-9_-]+" value={routeDraft.code} onChange={(event) => setRouteDraft({ ...routeDraft, code: event.target.value })} /></label>
                      <label>Vehicle number<input maxLength={40} value={routeDraft.vehicleNo} onChange={(event) => setRouteDraft({ ...routeDraft, vehicleNo: event.target.value })} /></label>
                      <label>Monthly fee *<input required type="number" min="0" step="0.01" value={routeDraft.monthlyFee} onChange={(event) => setRouteDraft({ ...routeDraft, monthlyFee: event.target.value })} /></label>
                    </div>
                    <div className="tf-inline-actions"><button className="btn primary" disabled={busy} type="submit">Save route</button><button className="btn secondary" onClick={() => setAdding(null)} type="button">Cancel</button></div>
                  </form>
                ) : null}
                {adding === "stop" ? (
                  <form className="tf-add-form" onSubmit={(event) => { event.preventDefault(); saveAdd("stop"); }}>
                    <h4>Add stop</h4>
                    <div className="fm-grid">
                      <label>Route *<select required value={stopDraft.routeId} onChange={(event) => setStopDraft({ ...stopDraft, routeId: event.target.value })}><option value="">Select route</option>{(options?.routes ?? []).map((route) => <option key={route.id} value={route.id}>{route.code} - {route.name}</option>)}</select></label>
                      <label>Stop name *<input required maxLength={120} value={stopDraft.name} onChange={(event) => setStopDraft({ ...stopDraft, name: event.target.value })} /></label>
                      <label>Pickup time<input type="time" value={stopDraft.pickupTime} onChange={(event) => setStopDraft({ ...stopDraft, pickupTime: event.target.value })} /></label>
                      <label>Drop time<input type="time" value={stopDraft.dropTime} onChange={(event) => setStopDraft({ ...stopDraft, dropTime: event.target.value })} /></label>
                    </div>
                    <div className="tf-inline-actions"><button className="btn primary" disabled={busy} type="submit">Save stop</button><button className="btn secondary" onClick={() => setAdding(null)} type="button">Cancel</button></div>
                  </form>
                ) : null}
                <div className="tf-route-list">
                  {(options?.routes ?? []).map((route) => {
                    const on = selectedRoutes.includes(route.id);
                    return (
                      <button
                        className={`tf-route ${on ? "on" : ""}`}
                        key={route.id}
                        onClick={() =>
                          setSelectedRoutes((current) => {
                            const next = current.includes(route.id) || (selectedRoutes.length === 1 && current[0] === route.id)
                              ? current.filter((value) => value !== route.id)
                              : [...current, route.id];
                            return next;
                          })
                        }
                        type="button"
                      >
                        <b>
                          {route.code} - {route.name}
                        </b>
                        <small>
                          {route.vehicleNo ? `${route.vehicleNo} · ` : ""}
                          {money(route.monthlyFee)}/month
                        </small>
                        <span>
                          {route.stops.map((stop) => stop.name).join(" · ") || "no stops yet"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="fm-students">
                <div className="fm-students-head">
                  <div>
                    <h3>
                      <Users size={15} /> Active riders *
                    </h3>
                    <p>
                      {selectedRiders.length
                        ? `${selectedRiders.length} of ${visibleRiders.length} rider(s) chosen.`
                        : `${visibleRiders.length} rider(s) on ${selectedRoutes.length ? "the chosen routes" : "all routes"}.`}
                    </p>
                  </div>
                  <div className="tf-inline-actions">
                    <button className="btn secondary" onClick={() => openAdd("rider")} type="button"><Plus size={14} />New active rider</button>
                    {selectedRiders.length ? <button className="btn secondary" onClick={() => setSelectedRiders([])} type="button">Clear riders</button> : null}
                  </div>
                </div>
                {adding === "rider" ? (
                  <form className="tf-add-form" onSubmit={(event) => { event.preventDefault(); saveAdd("rider"); }}>
                    <h4>Assign an active rider</h4>
                    <div className="fm-grid">
                      <label>Rider name *<input required maxLength={120} autoComplete="name" placeholder="Enter rider name" value={riderDraft.riderName} onChange={(event) => setRiderDraft({ ...riderDraft, riderName: event.target.value })} /></label>
                      <label>National ID card number *<input required inputMode="numeric" maxLength={15} pattern="[0-9]{13}|[0-9]{5}-[0-9]{7}-[0-9]" title="Enter 13 digits, with or without hyphens" placeholder="12345-1234567-1" value={riderDraft.nationalId} onChange={(event) => setRiderDraft({ ...riderDraft, nationalId: event.target.value })} /></label>
                      <label>Route *<select required value={riderDraft.routeId} onChange={(event) => setRiderDraft({ ...riderDraft, routeId: event.target.value, stopId: "" })}><option value="">Select route</option>{(options?.routes ?? []).map((route) => <option key={route.id} value={route.id}>{route.code} - {route.name}</option>)}</select></label>
                      <label>Stop<select value={riderDraft.stopId} onChange={(event) => setRiderDraft({ ...riderDraft, stopId: event.target.value })}><option value="">No stop</option>{(options?.routes ?? []).find((route) => String(route.id) === riderDraft.routeId)?.stops.map((stop) => <option key={stop.id} value={stop.id}>{stop.name}</option>)}</select></label>
                      <label>Trip *<select value={riderDraft.direction} onChange={(event) => setRiderDraft({ ...riderDraft, direction: event.target.value })}><option>Pickup &amp; Drop</option><option>Pickup Only</option><option>Drop Only</option></select></label>
                      <label>Effective from *<input required type="date" value={riderDraft.effectiveFrom} onChange={(event) => setRiderDraft({ ...riderDraft, effectiveFrom: event.target.value })} /></label>
                      <label>Effective to<input type="date" min={riderDraft.effectiveFrom} value={riderDraft.effectiveTo} onChange={(event) => setRiderDraft({ ...riderDraft, effectiveTo: event.target.value })} /></label>
                    </div>
                    <div className="tf-inline-actions"><button className="btn primary" disabled={busy} type="submit">Add rider</button><button className="btn secondary" onClick={() => setAdding(null)} type="button">Cancel</button></div>
                  </form>
                ) : null}
                <div className="fm-student-list">
                  {visibleRiders.map((rider) => {
                    const on = selectedRiders.includes(rider.admissionNo);
                    return (
                      <div className="tf-rider-card" key={rider.id}>
                        <button
                          aria-pressed={on}
                          className={`fm-student ${on ? "on" : ""}`}
                          onClick={() =>
                            setSelectedRiders((current) =>
                              current.includes(rider.admissionNo)
                                ? current.filter((value) => value !== rider.admissionNo)
                                : [...current, rider.admissionNo],
                            )
                          }
                          type="button"
                        >
                          <b>{rider.studentName}</b>
                          <small>
                            {rider.nationalIdLast4 ? `ID ending ${rider.nationalIdLast4} · ` : ""}{rider.routeCode} - {rider.routeName} · {rider.stopName || "no stop"} · {rider.direction}
                          </small>
                        </button>
                        <button aria-label={`Delete ${rider.studentName}`} className="tf-rider-delete" disabled={busy} onClick={() => void deleteRider(rider)} title="Delete rider" type="button"><Trash2 size={14} /></button>
                      </div>
                    );
                  })}
                  {!visibleRiders.length ? <p className="tf-empty">No active riders yet. Add a rider above.</p> : null}
                </div>
              </div>

              <div className="fm-actions">
                <button
                  className="btn primary"
                  disabled={busy || !form.month || !form.dueDate}
                  onClick={runPreview}
                  type="button"
                >
                  {busy ? <Loader2 size={15} /> : <Sparkles size={15} />}Preview the charges
                </button>
              </div>
            </section>
          ) : null}

          {/* ---------------- 2. preview ---------------- */}
          {step === 1 && preview ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <ClipboardList size={18} />
                </span>
                <div>
                  <h2>Preview: {form.month}</h2>
                  <p>
                    {preview.window.start} to {preview.window.end} &middot; {preview.window.daysInMonth} days &middot; basis{" "}
                    {form.basis === "Route" ? "route fee" : "class plan"} &middot; policy {form.policy.toLowerCase()}
                  </p>
                </div>
                <div className="fm-summary">
                  <span className="ok">{preview.summary.ready} ready</span>
                  <span className={preview.summary.errors ? "bad" : "ok"}>{preview.summary.errors} with errors</span>
                  <span>{money(preview.summary.net)} to bill</span>
                </div>
              </header>

              {preview.summary.errors ? (
                <div className="fm-errors">
                  <h3>
                    <CircleAlert size={15} /> These riders cannot be billed
                  </h3>
                  {preview.rows
                    .filter((row) => row.status === "Error")
                    .map((row) => (
                      <div className="fm-error" key={row.admissionNo}>
                        <b>
                          {row.studentName} · {row.className} {row.sectionName}
                        </b>
                        <ul>
                          {row.errors.map((problem) => (
                            <li key={problem}>{problem}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                </div>
              ) : (
                <div className="fm-ok">
                  <CheckCircle2 size={15} /> Every rider in this window bills cleanly.
                </div>
              )}

              <div className="fm-table-wrap">
                <table className="fm-table">
                  <thead>
                    <tr>
                      <th>Rider</th>
                      <th>Legs</th>
                      <th>Amounts</th>
                      <th>Total</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => (
                      <tr className={row.status === "Error" ? "bad" : ""} key={row.admissionNo}>
                        <td>
                          <b>{row.studentName}</b>
                          <small>
                            {row.className} {row.sectionName} · {row.routes}
                          </small>
                        </td>
                        <td>
                          <div className="tf-legs">
                            {row.legs.map((leg) => (
                              <div className={leg.skipped ? "skipped" : ""} key={`${leg.routeId}-${leg.start}`}>
                                <b>{leg.routeName}</b>
                                <span>
                                  {leg.start} → {leg.end} ({leg.days}d)
                                </span>
                                <span>
                                  {leg.direction} · {leg.source}
                                </span>
                                {leg.skipped ? (
                                  <em>{leg.skipNote}</em>
                                ) : (
                                  <em>
                                    {leg.factor === 1 ? "full" : "one-way 60%"} · {money(leg.amount)}
                                  </em>
                                )}
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="fm-right">
                          {row.taxAmount ? `${money(row.netAmount - row.taxAmount)} + ${money(row.taxAmount)} tax` : "-"}
                        </td>
                        <td className="fm-right">
                          <b>{money(row.netAmount)}</b>
                        </td>
                        <td>
                          <span className={`ar-chip ar-${row.status === "Ready" ? "green" : "red"}`}>{row.status}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="fm-actions">
                <button className="btn secondary" onClick={() => setStep(0)} type="button">
                  <ArrowLeft size={15} />Back to the scope
                </button>
                <button
                  className="btn primary"
                  disabled={busy || preview.summary.errors > 0 || preview.summary.ready === 0}
                  onClick={generate}
                  type="button"
                >
                  {busy ? <Loader2 size={15} /> : <Package size={15} />}Generate the draft
                </button>
              </div>
            </section>
          ) : null}

          {/* ---------------- 3. draft ---------------- */}
          {step === 2 && job ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <FileText size={18} />
                </span>
                <div>
                  <h2>
                    Transport fee {form.month} &middot; run #{job.id}
                  </h2>
                  <p>
                    {job.totalRecords} record(s) &middot; {job.successCount} created &middot; {job.errorCount} with errors
                    &middot; {job.status}
                  </p>
                </div>
                <div className="fm-job-actions">
                  <button className="btn primary" disabled={busy || job.errorCount > 0 || job.status === "Issued"} onClick={issue} type="button">
                    {busy ? <Loader2 size={15} /> : <Send size={15} />}Issue the invoices
                  </button>
                </div>
              </header>
              <p className="tf-notes">{job.notes}</p>

              <div className="fm-table-wrap">
                <table className="fm-table">
                  <thead>
                    <tr>
                      <th>Rider</th>
                      <th>Result</th>
                      <th>Invoice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jobRecords.map((record) => (
                      <tr className={record.status !== "Success" ? "bad" : ""} key={record.id}>
                        <td>
                          <b>{record.studentName}</b>
                          <small>{record.admissionNo}</small>
                        </td>
                        <td>
                          <span className={`ar-chip ar-${record.status === "Success" ? "green" : "red"}`}>{record.status}</span>
                          {record.errorMessage ? <small className="fm-err-msg">{record.errorMessage}</small> : null}
                        </td>
                        <td>{record.invoiceNo || "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="fm-actions">
                <button className="btn secondary" onClick={() => setStep(1)} type="button">
                  <ArrowLeft size={15} />Back to the preview
                </button>
              </div>
            </section>
          ) : null}

          {/* ---------------- 4. issued ---------------- */}
          {step === 3 && job ? (
            <section className="fm-card">
              <header className="fm-card-head">
                <span className="fm-card-icon">
                  <CheckCircle2 size={18} />
                </span>
                <div>
                  <h2>Issued</h2>
                  <p>
                    {job.successCount} transport invoice(s) issued. They are in the portal and the voucher list; the
                    notification was queued separately.
                  </p>
                </div>
              </header>
              <div className="fm-issued">
                {jobRecords.map((record) => (
                  <div key={record.id}>
                    <FileText size={15} />
                    <b>{record.invoiceNo}</b>
                    <span>{record.studentName}</span>
                    <em>Issued</em>
                  </div>
                ))}
              </div>
              <div className="fm-actions">
                <button className="btn secondary" onClick={reset} type="button">
                  <Plus size={15} />Run another transport billing
                </button>
              </div>
            </section>
          ) : null}
        </div>

        <aside className="fm-rail">
          <div className="fm-rail-card">
            <h3>
              <Bus size={15} /> Routes on this campus
            </h3>
            <ul className="cf-heads">
              {(options?.routes ?? []).map((route) => (
                <li key={route.id} className={selectedRoutes.includes(route.id) ? "on" : ""}>
                  <b>
                    {route.code} - {route.name}
                  </b>
                  <span>
                    {money(route.monthlyFee)}/month · {route.stops.length} stop(s) · {route.vehicleNo || "no vehicle"}
                  </span>
                </li>
              ))}
              {!(options?.routes ?? []).length ? <li><span>No routes yet.</span></li> : null}
            </ul>
          </div>

          <div className="fm-rail-card fm-rules">
            <h3>
              <CheckCircle2 size={15} /> How a month prices
            </h3>
            <ul>
              <li>Every assignment that overlaps the window contributes a leg, priced by its own route or plan.</li>
              <li>A route change prices from its effective date - before it, on the old route; after it, on the new one.</li>
              <li>The partial-month policy prorates to the days, bills the full fee anyway, or skips a partial month.</li>
              <li>A one-way rider prices on 60% of the route&apos;s monthly fee.</li>
              <li>If the monthly bill already carried the transport charge for a full month, this run refuses to bill it again.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
