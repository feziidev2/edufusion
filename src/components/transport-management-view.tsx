"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bus,
  CalendarClock,
  CheckCircle2,
  MapPin,
  Plus,
  RefreshCw,
  Route as RouteIcon,
  Save,
  Trash2,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import type { FormEvent } from "react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./transport-management-view.module.css";

/**
 * Manage Transport (PRD module 40).
 *
 * Routes, stops and rider assignments on top of /api/transport/setup. Riders
 * are either enrolled students (billed through the transport fee run) or
 * standalone riders keyed by national ID. Cancelling a rider keeps past
 * billing records; effective-dated route changes price future billing.
 */

const ENDPOINT = "/api/transport/setup";

type Stop = { id: number; routeId: number; name: string; pickupTime: string; dropTime: string };

type RouteRow = {
  id: number;
  campus: string;
  name: string;
  code: string;
  vehicleNo: string;
  monthlyFee: number;
  status: string;
  stopCount: number;
  riderCount: number;
};

type Rider = {
  id: number;
  riderId: string;
  riderName: string;
  nationalId: string;
  className: string;
  sectionName: string;
  campus: string;
  routeId: number;
  routeName: string;
  routeCode: string;
  monthlyFee: number;
  stopId: number;
  stopName: string;
  direction: string;
  effectiveFrom: string;
  effectiveTo: string;
};

type Registry = {
  routes: RouteRow[];
  stops: Stop[];
  riders: Rider[];
  campuses: string[];
  sessions: string[];
};

type StudentOption = { admissionNo: string; studentName: string; className: string; sectionName: string };

type Mode = "Route" | "Stop" | "Rider";
type RiderKind = "Student" | "Standalone";
type Toast = { text: string; tone: "ok" | "bad" };

const DIRECTIONS = ["Pickup & Drop", "Pickup Only", "Drop Only"];

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(raw.error ?? "The request could not be completed."));
  return raw;
}

export default function TransportManagementView({ page }: { page: PageSpec }) {
  const selectedCampus = useCampusValue();
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [mode, setMode] = useState<Mode>("Rider");
  const [riderKind, setRiderKind] = useState<RiderKind>("Student");
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [lookupCampus, setLookupCampus] = useState("");
  const [lookupSession, setLookupSession] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>("load");
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setBusy("load");
    setError("");
    try {
      const query = selectedCampus ? `?list=1&campus=${encodeURIComponent(selectedCampus)}` : "?list=1";
      setRegistry((await api(ENDPOINT + query)) as unknown as Registry);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The transport registry could not be loaded.");
    } finally {
      setBusy(null);
    }
  }, [selectedCampus]);

  useEffect(() => {
    void load();
  }, [load]);

  const routes = registry?.routes ?? [];
  const stops = registry?.stops ?? [];
  const riders = registry?.riders ?? [];

  const metrics = useMemo(() => {
    const feeTotal = routes.reduce((sum, route) => sum + route.monthlyFee, 0);
    return [
      { label: "Routes", value: routes.length, icon: RouteIcon },
      { label: "Stops", value: stops.length, icon: MapPin },
      { label: "Active riders", value: riders.length, icon: Users },
      { label: "Route fees / month", value: feeTotal ? feeTotal.toLocaleString() : 0, icon: Wallet },
    ];
  }, [routes, stops, riders]);

  const setField = (key: string, value: string) => setForm((current) => ({ ...current, [key]: value }));

  /** Load the student picker for the chosen campus and session. */
  const loadStudents = useCallback(async (campus: string, session: string) => {
    if (!campus || !session) {
      setStudents([]);
      return;
    }
    try {
      const payload = (await api(`${ENDPOINT}?campus=${encodeURIComponent(campus)}&sessionName=${encodeURIComponent(session)}`)) as { students?: StudentOption[] };
      setStudents(payload.students ?? []);
    } catch {
      setStudents([]);
    }
  }, []);

  useEffect(() => {
    void loadStudents(lookupCampus, lookupSession);
  }, [lookupCampus, lookupSession, loadStudents]);

  // Preselect the campus switcher value on the rider lookup and forms.
  useEffect(() => {
    if (selectedCampus) {
      setLookupCampus((current) => current || selectedCampus);
      setForm((current) => ({ ...current, campus: current.campus || selectedCampus }));
    }
  }, [selectedCampus]);

  function openMode(next: Mode) {
    setMode(next);
    setFormError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setBusy("save");
    try {
      if (mode === "Route") {
        const payload = (await api(ENDPOINT, {
          method: "POST",
          body: JSON.stringify({ action: "route", campus: form.campus, name: form.name, code: form.code, vehicleNo: form.vehicleNo, monthlyFee: form.monthlyFee }),
        })) as { message?: string };
        notify(payload.message ?? "Route added.");
      } else if (mode === "Stop") {
        const payload = (await api(ENDPOINT, {
          method: "POST",
          body: JSON.stringify({ action: "stop", campus: form.campus, routeId: form.routeId, name: form.name, pickupTime: form.pickupTime, dropTime: form.dropTime }),
        })) as { message?: string };
        notify(payload.message ?? "Stop added.");
      } else if (riderKind === "Student") {
        const payload = (await api(ENDPOINT, {
          method: "POST",
          body: JSON.stringify({ action: "assign-student", campus: form.campus, admissionNo: form.admissionNo, routeId: form.routeId, stopId: form.stopId, direction: form.direction, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo }),
        })) as { message?: string };
        notify(payload.message ?? "Student assigned.");
      } else {
        const payload = (await api(ENDPOINT, {
          method: "POST",
          body: JSON.stringify({ action: "rider", campus: form.campus, riderName: form.riderName, nationalId: form.nationalId, routeId: form.routeId, stopId: form.stopId, direction: form.direction, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo }),
        })) as { message?: string };
        notify(payload.message ?? "Rider added.");
      }
      setForm({});
      await load(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The transport record could not be saved.");
    } finally {
      setBusy(null);
    }
  }

  async function cancelRider(rider: Rider) {
    const ok = window.confirm(
      `Remove ${rider.riderName} from active transport?\n\nPast billing records are kept. The assignment is cancelled, not deleted.`,
    );
    if (!ok) return;
    setBusy(`cancel-${rider.id}`);
    try {
      const payload = (await api(`${ENDPOINT}?id=${rider.id}&campus=${encodeURIComponent(rider.campus)}`, { method: "DELETE" })) as { message?: string };
      notify(payload.message ?? "Rider removed.");
      await load(true);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The rider could not be removed.", "bad");
    } finally {
      setBusy(null);
    }
  }

  const workingCampus = form.campus || selectedCampus || registry?.campuses[0] || "";
  const modeRoutes = routes.filter((route) => route.status === "Active" && (!workingCampus || route.campus === workingCampus));
  const modeStops = stops.filter((stop) => String(stop.routeId) === String(form.routeId));

  const defaults = {
    campus: workingCampus,
    effectiveFrom: new Date().toISOString().slice(0, 10),
  };

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Bus size={17} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>
            Routes, stops and rider assignments. Riders are billed through the transport fee run; cancelling
            keeps past billing, and effective-dated changes price future months only.
          </p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={busy !== null} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <button className={base.primary} onClick={() => { openMode("Route"); setForm({ campus: defaults.campus }); }} type="button">
              <Plus size={15} /> Add route
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><Bus size={44} /></div><span><RouteIcon size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={tabulation.metrics} aria-label="Transport summary">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value ?? "—"}</strong></div>
          </div>
        ))}
      </div>

      <div className={local.banner}>
        <AlertTriangle size={16} />
        <div>
          <b>Capacity and privacy.</b>
          <span>
            Vehicles are stored by registration number only — there is no capacity registry yet, so riders per
            route are shown for dispatch to spot crowding. Drivers only ever see rider names, guardian emergency
            contacts and their assigned stops.
          </span>
        </div>
      </div>

      <div className={local.split}>
        <section className={styles.panel} id="transport-registry">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>01</span>
              <div>
                <h2>Routes and stops</h2>
                <p>{selectedCampus || "All campuses"} · {routes.length} route(s)</p>
              </div>
            </div>
          </div>

          {!routes.length ? (
            <div className={local.emptyState}>
              <RouteIcon size={22} aria-hidden="true" />
              <div>
                <b>{busy === "load" ? "Loading routes…" : "No route registered"}</b>
                <span>Add the first route, then its stops, then assign riders.</span>
              </div>
            </div>
          ) : (
            <ul className={local.list}>
              {routes.map((route) => {
                const routeStops = stops.filter((stop) => stop.routeId === route.id);
                return (
                  <li className={local.row} key={route.id}>
                    <div className={local.rowTop}>
                      <div className={local.rowInfo}>
                        <span className={local.code}>{route.code}</span>
                        <div>
                          <strong>{route.name}</strong>
                          <small>{route.campus}{route.vehicleNo ? ` · ${route.vehicleNo}` : " · no vehicle recorded"}</small>
                        </div>
                      </div>
                      <div className={local.tags}>
                        <span className={`${styles.tag} ${route.status === "Active" ? styles.tagGreen : styles.tagSlate}`}>{route.status}</span>
                        <span className={styles.tag}><Wallet size={12} /> {route.monthlyFee.toLocaleString()} / month</span>
                      </div>
                    </div>

                    {routeStops.length ? (
                      <div className={local.stopLine}>
                        {routeStops.map((stop, index) => (
                          <span className={local.stopChip} key={stop.id}>
                            <i aria-hidden="true">{index + 1}</i>
                            <b>{stop.name}</b>
                            <small>{[stop.pickupTime, stop.dropTime].filter(Boolean).join(" → ") || "times not set"}</small>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <small className={local.hint}>No stop on this route yet.</small>
                    )}

                    <div className={local.rowFoot}>
                      <span className={local.riderCount}><Users size={13} /> {route.riderCount} active rider(s) · {route.stopCount} stop(s)</span>
                      <button
                        className={styles.miniBtn}
                        onClick={() => { openMode("Stop"); setForm({ campus: route.campus, routeId: String(route.id) }); }}
                        type="button"
                      >
                        <MapPin size={13} /> Add stop
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>{mode === "Route" ? "Add route" : mode === "Stop" ? "Add stop" : "Assign rider"}</h2>
                <p>{mode === "Rider" ? "Enrolled students bill through the fee run; standalone riders key by national ID." : "Registry entries used by assignments and billing."}</p>
              </div>
            </div>
          </div>

          {formError ? <div className={styles.notice} role="alert">{formError}</div> : null}

          <div className={styles.segmented} role="radiogroup" aria-label="Transport entry type">
            {(["Route", "Stop", "Rider"] as Mode[]).map((option) => (
              <button aria-checked={mode === option} key={option} onClick={() => openMode(option)} role="radio" type="button">
                {option}
              </button>
            ))}
          </div>

          <form className={local.form} onSubmit={submit}>
            {mode === "Rider" ? (
              <div className={styles.segmented} role="radiogroup" aria-label="Rider kind">
                {(["Student", "Standalone"] as RiderKind[]).map((option) => (
                  <button
                    aria-checked={riderKind === option}
                    key={option}
                    onClick={() => { setRiderKind(option); setFormError(""); }}
                    role="radio"
                    type="button"
                  >
                    {option === "Student" ? "Enrolled student" : "Standalone rider"}
                  </button>
                ))}
              </div>
            ) : null}

            {mode !== "Rider" || riderKind === "Standalone" ? (
              <label className={local.field}>
                <span>Campus *</span>
                <select className={local.input} onChange={(event) => setField("campus", event.target.value)} value={form.campus ?? defaults.campus}>
                  {(registry?.campuses ?? []).map((campus) => <option key={campus}>{campus}</option>)}
                </select>
              </label>
            ) : null}

            {mode === "Route" ? (
              <>
                <label className={local.field}>
                  <span>Route name *</span>
                  <input className={local.input} maxLength={120} onChange={(event) => setField("name", event.target.value)} placeholder="e.g. Gulberg Morning" value={form.name ?? ""} />
                </label>
                <div className={local.grid2}>
                  <label className={local.field}>
                    <span>Code *</span>
                    <input className={local.input} maxLength={30} onChange={(event) => setField("code", event.target.value.toUpperCase())} placeholder="e.g. RT-GUL-01" value={form.code ?? ""} />
                  </label>
                  <label className={local.field}>
                    <span>Vehicle no.</span>
                    <input className={local.input} maxLength={40} onChange={(event) => setField("vehicleNo", event.target.value)} placeholder="e.g. LEA-4521" value={form.vehicleNo ?? ""} />
                  </label>
                </div>
                <label className={local.field}>
                  <span>Monthly fee (Rs) *</span>
                  <input className={local.input} min={0} onChange={(event) => setField("monthlyFee", event.target.value)} placeholder="e.g. 4500" step="0.01" type="number" value={form.monthlyFee ?? ""} />
                  <small>The route fee used by the transport fee run unless a class transport plan overrides it.</small>
                </label>
              </>
            ) : null}

            {mode === "Stop" ? (
              <>
                <label className={local.field}>
                  <span>Route *</span>
                  <select className={local.input} onChange={(event) => setField("routeId", event.target.value)} value={form.routeId ?? ""}>
                    <option value="">Choose a route</option>
                    {modeRoutes.map((route) => <option key={route.id} value={route.id}>{route.code} · {route.name}</option>)}
                  </select>
                </label>
                <label className={local.field}>
                  <span>Stop name *</span>
                  <input className={local.input} maxLength={120} onChange={(event) => setField("name", event.target.value)} placeholder="e.g. Gulberg Main" value={form.name ?? ""} />
                </label>
                <div className={local.grid2}>
                  <label className={local.field}>
                    <span>Pickup time</span>
                    <input className={local.input} onChange={(event) => setField("pickupTime", event.target.value)} type="time" value={form.pickupTime ?? ""} />
                  </label>
                  <label className={local.field}>
                    <span>Drop time</span>
                    <input className={local.input} onChange={(event) => setField("dropTime", event.target.value)} type="time" value={form.dropTime ?? ""} />
                  </label>
                </div>
              </>
            ) : null}

            {mode === "Rider" ? (
              <>
                {riderKind === "Student" ? (
                  <>
                    <div className={local.grid2}>
                      <label className={local.field}>
                        <span>Campus *</span>
                        <select className={local.input} onChange={(event) => { setField("campus", event.target.value); setLookupCampus(event.target.value); }} value={form.campus ?? defaults.campus}>
                          {(registry?.campuses ?? []).map((campus) => <option key={campus}>{campus}</option>)}
                        </select>
                      </label>
                      <label className={local.field}>
                        <span>Session *</span>
                        <select className={local.input} onChange={(event) => setLookupSession(event.target.value)} value={lookupSession}>
                          <option value="">Choose a session</option>
                          {(registry?.sessions ?? []).map((session) => <option key={session}>{session}</option>)}
                        </select>
                      </label>
                    </div>
                    <label className={local.field}>
                      <span>Student *</span>
                      <select className={local.input} disabled={!students.length} onChange={(event) => setField("admissionNo", event.target.value)} value={form.admissionNo ?? ""}>
                        <option value="">{students.length ? "Choose a student" : "Pick campus and session first"}</option>
                        {students.map((student) => (
                          <option key={student.admissionNo} value={student.admissionNo}>
                            {student.studentName}{student.className ? ` · ${student.className}${student.sectionName ? ` ${student.sectionName}` : ""}` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                ) : (
                  <>
                    <label className={local.field}>
                      <span>Rider name *</span>
                      <input className={local.input} maxLength={120} onChange={(event) => setField("riderName", event.target.value)} placeholder="e.g. Shahid Ahmed" value={form.riderName ?? ""} />
                    </label>
                    <label className={local.field}>
                      <span>National ID *</span>
                      <input className={local.input} maxLength={20} onChange={(event) => setField("nationalId", event.target.value)} placeholder="13 digits, e.g. 4210158761234" value={form.nationalId ?? ""} />
                      <small>Billed on its own transport ID, not against a student record.</small>
                    </label>
                  </>
                )}

                <label className={local.field}>
                  <span>Route *</span>
                  <select className={local.input} onChange={(event) => setField("routeId", event.target.value)} value={form.routeId ?? ""}>
                    <option value="">Choose a route</option>
                    {modeRoutes.map((route) => <option key={route.id} value={route.id}>{route.code} · {route.name} · {route.monthlyFee.toLocaleString()}</option>)}
                  </select>
                </label>
                <label className={local.field}>
                  <span>Stop</span>
                  <select className={local.input} disabled={!modeStops.length} onChange={(event) => setField("stopId", event.target.value)} value={form.stopId ?? ""}>
                    <option value="">{modeStops.length ? "No stop (route only)" : "Choose a route first"}</option>
                    {modeStops.map((stop) => <option key={stop.id} value={stop.id}>{stop.name}</option>)}
                  </select>
                </label>
                <div className={local.grid2}>
                  <label className={local.field}>
                    <span>Trip *</span>
                    <select className={local.input} onChange={(event) => setField("direction", event.target.value)} value={form.direction ?? "Pickup & Drop"}>
                      {DIRECTIONS.map((option) => <option key={option}>{option}</option>)}
                    </select>
                  </label>
                  <label className={local.field}>
                    <span>Effective from *</span>
                    <input className={local.input} onChange={(event) => setField("effectiveFrom", event.target.value)} type="date" value={form.effectiveFrom ?? defaults.effectiveFrom} />
                  </label>
                </div>
                <label className={local.field}>
                  <span>Effective to</span>
                  <input className={local.input} onChange={(event) => setField("effectiveTo", event.target.value)} type="date" value={form.effectiveTo ?? ""} />
                  <small>Leave open for a continuing rider; route changes price future billing from this date.</small>
                </label>
              </>
            ) : null}

            <div className={local.footRow}>
              <span className={styles.counter}><CalendarClock size={13} /> {mode === "Rider" ? riderKind : mode}</span>
              <button className={local.saveBtn} disabled={busy === "save"} type="submit">
                <span className={local.saveIcon}><Save size={15} /></span>
                <span className={local.saveLabel}>
                  {mode === "Route" ? "Create route" : mode === "Stop" ? "Create stop" : riderKind === "Student" ? "Assign student" : "Add rider"}
                </span>
                <span aria-hidden="true" className={local.saveSweep} />
              </button>
            </div>
          </form>
        </aside>
      </div>

      <section className={styles.panel} id="transport-riders">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Active riders</h2>
              <p>{riders.length} riding now · cancelling keeps past billing</p>
            </div>
          </div>
        </div>

        {!riders.length ? (
          <p className={styles.empty}>
            {busy === "load" ? "Loading riders…" : "No active rider. Assign a student or a standalone rider above."}
          </p>
        ) : (
          <ul className={local.list}>
            {riders.map((rider) => (
              <li className={local.riderRow} key={rider.id}>
                <span className={local.userBadge} aria-hidden="true">
                  {rider.nationalId ? <UserRound size={14} /> : rider.riderName.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")}
                </span>
                <div className={local.riderInfo}>
                  <strong>{rider.riderName}</strong>
                  <small>
                    {rider.nationalId
                      ? `Standalone · ID ${rider.nationalId}`
                      : `${rider.className || "—"}${rider.sectionName ? ` ${rider.sectionName}` : ""} · ${rider.riderId}`}
                  </small>
                </div>
                <div className={local.riderRoute}>
                  <span><RouteIcon size={12} /> {rider.routeCode} · {rider.routeName}</span>
                  <span><MapPin size={12} /> {rider.stopName || "No stop"}</span>
                  <span><CalendarClock size={12} /> {rider.effectiveFrom} → {rider.effectiveTo || "open"} · {rider.direction}</span>
                </div>
                <span className={styles.tag}>{rider.monthlyFee.toLocaleString()} / mo</span>
                <button
                  className={styles.miniBtn}
                  disabled={busy === `cancel-${rider.id}`}
                  onClick={() => void cancelRider(rider)}
                  type="button"
                >
                  <Trash2 size={13} /> Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
