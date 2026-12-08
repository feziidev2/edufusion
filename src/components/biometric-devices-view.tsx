"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  Check,
  CheckCircle2,
  ClipboardList,
  Fingerprint,
  Link2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  Undo2,
  Unlink,
  WifiOff,
  X,
  Zap,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import {
  CONNECTION_METHODS,
  DEVICE_STATUSES,
  DEVICE_TYPES,
  SYNC_INTERVALS,
  TIMEZONES,
  api,
  driftLabel,
  type Device,
  type DeviceEvent,
  type DeviceLog,
  type Mapping,
  type PersonOption,
} from "@/lib/biometric-devices";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./biometric-devices-view.module.css";

/**
 * Manage Biometric Devices.
 *
 * Lean registry view over /api/biometric-devices. The API contract stays the
 * source of truth: activation is gated by test + mapping + sample sync,
 * disabling/revoking changes status only, and sample events never become
 * attendance. This view only renders those rules and sends the actions.
 */

const ENDPOINT = "/api/biometric-devices";

type Totals = {
  total: number; active: number; draft: number; offline: number;
  pending: number; unmatched: number; drift: number; blocked: number;
};

type Options = {
  campuses: string[];
  deviceTypes: readonly string[];
  connectionMethods: readonly string[];
  timezones: readonly string[];
  syncIntervals: readonly number[];
  revokeReasons: readonly string[];
  driftFlagSeconds: number;
};

type Detail = {
  device: Device;
  mappings: Mapping[];
  events: DeviceEvent[];
  log: DeviceLog[];
  attendanceCount: number;
  canManage: boolean;
};

type ListPayload = { devices: Device[]; totals: Totals; options: Options; canManage: boolean };

type TestResult = {
  passed: boolean;
  checks: { name: string; ok: boolean; detail: string }[];
  note: string;
  driftSeconds: number;
  driftFlagged: boolean;
};

type ActionResponse = {
  message?: string;
  device?: Device;
  checks?: TestResult["checks"];
  passed?: boolean;
  note?: string;
  driftSeconds?: number;
  driftFlagged?: boolean;
};

type Draft = {
  name: string; serial: string; campus: string; location: string;
  deviceType: string; timezone: string; connectionMethod: string;
  syncIntervalMinutes: number; restrictedCredentials: boolean;
  firmware: string; vendor: string;
};

type ModalState = {
  kind: "add" | "edit" | "test" | "map" | "replace" | "confirm";
  device?: Device;
  action?: "disable" | "revoke-credential" | "unmap";
  mappingId?: number;
} | null;

type Tab = "Setup" | "Mapping / Sync" | "Health";

const emptyDraft = (): Draft => ({
  name: "", serial: "", campus: "", location: "",
  deviceType: DEVICE_TYPES[0], timezone: TIMEZONES[0],
  connectionMethod: CONNECTION_METHODS[0], syncIntervalMinutes: 5,
  restrictedCredentials: false, firmware: "", vendor: "",
});

const draftFrom = (device: Device): Draft => ({
  name: device.name, serial: device.serial, campus: device.campus,
  location: device.location, deviceType: device.deviceType,
  timezone: device.timezone, connectionMethod: device.connectionMethod,
  syncIntervalMinutes: device.syncIntervalMinutes,
  restrictedCredentials: device.restrictedCredentials,
  firmware: device.firmware, vendor: device.vendor,
});

function statusTone(status: string) {
  if (status === "Active" || status === "Matched") return styles.tagGreen;
  if (status === "Disabled" || status === "Rejected") return styles.tagRed;
  if (status === "Draft" || status === "Pending") return styles.tagAmber;
  return styles.tagSlate;
}

function Fact({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? local.mono : undefined}>{value || "—"}</dd>
    </div>
  );
}

function Dialog({
  title, subtitle, onClose, children, footer,
}: {
  title: string; subtitle: string; onClose: () => void;
  children: ReactNode; footer?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className={local.modalBackdrop} onClick={onClose}>
      <div className={local.modal} role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <div className={local.modalHead}>
          <div>
            <h2>{title}</h2>
            <p>{subtitle}</p>
          </div>
          <button className={local.closeBtn} onClick={onClose} type="button" aria-label="Close"><X size={16} /></button>
        </div>
        <div className={local.modalBody}>{children}</div>
        {footer ? <div className={local.modalFoot}>{footer}</div> : null}
      </div>
    </div>
  );
}

export default function BiometricDevicesView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [devices, setDevices] = useState<Device[]>([]);
  const [options, setOptions] = useState<Options | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [filters, setFilters] = useState({ search: "", status: "", campus: "" });
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("Setup");

  const [modal, setModal] = useState<ModalState>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [formError, setFormError] = useState("");
  const [testDrift, setTestDrift] = useState("0");
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [persons, setPersons] = useState<PersonOption[]>([]);
  const [personsLoading, setPersonsLoading] = useState(false);
  const [mapDraft, setMapDraft] = useState({ devicePersonId: "", personKey: "" });
  const [replaceDraft, setReplaceDraft] = useState({ name: "", serial: "", firmware: "", vendor: "" });
  const [reason, setReason] = useState("");

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const loadList = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const data = (await api(ENDPOINT)) as ListPayload;
      setDevices(data.devices ?? []);
      setOptions(data.options ?? null);
      setCanManage(Boolean(data.canManage));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Devices could not be loaded.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    try {
      setDetail((await api(`${ENDPOINT}?id=${id}`)) as Detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The device could not be loaded.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => { void loadList(); }, [loadList]);

  useEffect(() => {
    setFilters((current) => ({ ...current, campus }));
  }, [campus]);

  const openDevice = (id: number) => {
    if (openId === id) {
      setOpenId(null);
      setDetail(null);
      return;
    }
    setOpenId(id);
    setTab("Setup");
    void loadDetail(id);
  };

  const run = async (payload: Record<string, unknown>, close = false) => {
    setBusy(true);
    setError("");
    try {
      const data = (await api(ENDPOINT, { method: "POST", body: JSON.stringify(payload) })) as ActionResponse;
      if (payload.kind === "test-connection") {
        setTestResult({
          passed: Boolean(data.passed),
          checks: data.checks ?? [],
          note: data.note ?? data.message ?? "",
          driftSeconds: data.driftSeconds ?? 0,
          driftFlagged: Boolean(data.driftFlagged),
        });
      }
      if (data.message) notify(data.message);
      if (close) setModal(null);

      const nextId = payload.kind === "create" || payload.kind === "replace" ? data.device?.id : openId;
      if (nextId) {
        setOpenId(nextId);
        setTab("Setup");
      }
      await loadList(true);
      if (nextId) await loadDetail(nextId);
      return data;
    } catch (err) {
      const message = err instanceof Error ? err.message : "The action could not be completed.";
      setError(message);
      notify(message, "bad");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const filtered = useMemo(() => {
    const term = filters.search.trim().toLowerCase();
    return devices.filter((device) => {
      if (filters.status && device.status !== filters.status) return false;
      if (filters.campus && device.campus !== filters.campus) return false;
      if (!term) return true;
      return `${device.code} ${device.name} ${device.serial} ${device.campus} ${device.location} ${device.deviceType} ${device.vendor}`
        .toLowerCase().includes(term);
    });
  }, [devices, filters]);

  const counts = useMemo(() => ({
    total: devices.length,
    active: devices.filter((d) => d.status === "Active").length,
    offline: devices.filter((d) => d.offline && d.status === "Active").length,
    events: devices.reduce((sum, d) => sum + d.pendingEvents + d.unmatchedEvents, 0),
    unmatched: devices.reduce((sum, d) => sum + d.unmatchedEvents, 0),
    drift: devices.filter((d) => d.driftFlagged).length,
    blocked: devices.filter((d) => d.credentialStatus !== "Active").length,
  }), [devices]);

  const openAdd = () => {
    setDraft(emptyDraft());
    setFormError("");
    setModal({ kind: "add" });
  };

  const openEdit = (device: Device) => {
    setDraft(draftFrom(device));
    setFormError("");
    setModal({ kind: "edit", device });
  };

  const openTest = (device: Device) => {
    setTestResult(null);
    setTestDrift(String(device.clockDriftSeconds));
    setModal({ kind: "test", device });
  };

  const openMap = async (device: Device) => {
    setMapDraft({ devicePersonId: "", personKey: "" });
    if (!persons.length) {
      setPersonsLoading(true);
      try {
        const data = (await api(`${ENDPOINT}?persons=1`)) as { persons: PersonOption[] };
        setPersons(data.persons ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : "The person list could not be loaded.");
        return;
      } finally {
        setPersonsLoading(false);
      }
    }
    setModal({ kind: "map", device });
  };

  const openReplace = (device: Device) => {
    setReplaceDraft({ name: `${device.name} (replacement)`, serial: "", firmware: device.firmware, vendor: device.vendor });
    setModal({ kind: "replace", device });
  };

  const openConfirm = (action: "disable" | "revoke-credential" | "unmap", device: Device, mappingId?: number) => {
    setReason("");
    setModal({ kind: "confirm", device, action, mappingId });
  };

  const submitDevice = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!draft.name.trim()) return setFormError("Device name is required.");
    if (!draft.serial.trim()) return setFormError("Identifier / serial is required.");
    if (!draft.campus) return setFormError("Campus / location is required.");
    const payload = { ...draft, syncIntervalMinutes: Number(draft.syncIntervalMinutes) || 5 };
    if (modal?.kind === "edit" && modal.device) {
      await run({ kind: "update", id: modal.device.id, ...payload }, true);
    } else {
      await run({ kind: "create", ...payload }, true);
    }
  };

  const submitMap = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const device = modal?.device;
    const [personType, personIdRaw] = mapDraft.personKey.split(":");
    const personId = Number(personIdRaw);
    if (!device || !mapDraft.devicePersonId.trim()) return setError("Device person ID is required.");
    if (!personId) return setError("Choose the person this device ID belongs to.");
    await run({ kind: "map", id: device.id, devicePersonId: mapDraft.devicePersonId.trim(), personType, personId }, true);
  };

  const submitReplace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const device = modal?.device;
    if (!device) return;
    if (!replaceDraft.name.trim() || !replaceDraft.serial.trim()) return setError("The replacement needs a name and its own serial.");
    await run({ kind: "replace", id: device.id, ...replaceDraft }, true);
  };

  const submitConfirm = async () => {
    const device = modal?.device;
    if (!device || !modal?.action || !reason.trim()) return;
    if (modal.action === "unmap") {
      await run({ kind: "unmap", id: device.id, mappingId: modal.mappingId, reason: reason.trim() }, true);
    } else {
      await run({ kind: modal.action, id: device.id, reason: reason.trim() }, true);
    }
  };

  const gateNote = detail?.device.readiness.ready
    ? "All setup steps complete — this device can be activated."
    : `Before activation: ${detail?.device.readiness.missing.join(", ") ?? "loading"}.`;

  const campusOptions = useMemo(
    () => [...new Set([draft.campus, ...(options?.campuses ?? [])].filter(Boolean))],
    [draft.campus, options?.campuses],
  );

  const detailPanel = openId ? (
    <div className={local.detailPanel}>
      {detailLoading || !detail ? (
        <p className={styles.empty}>Loading device…</p>
      ) : (
        <div className={local.detailGrid}>
          <div className={local.detailMain}>
            <div className={styles.segmented} role="radiogroup" aria-label="Device sections">
              {(["Setup", "Mapping / Sync", "Health"] as Tab[]).map((item) => (
                <button
                  key={item}
                  type="button"
                  role="radio"
                  aria-checked={tab === item}
                  onClick={() => setTab(item)}
                >
                  {item}
                </button>
              ))}
            </div>

            {tab === "Setup" ? (
              <>
                <div>
                  <h3>Configuration</h3>
                  <dl className={local.facts}>
                    <Fact label="Device name" value={detail.device.name} />
                    <Fact label="Identifier / serial" value={detail.device.serial} mono />
                    <Fact label="Campus / location" value={`${detail.device.campus}${detail.device.location ? ` · ${detail.device.location}` : ""}`} />
                    <Fact label="Device type" value={detail.device.deviceType} />
                    <Fact label="Timezone" value={detail.device.timezone} />
                    <Fact label="Connection method" value={detail.device.connectionMethod} />
                    <Fact label="Sync interval" value={`Every ${detail.device.syncIntervalMinutes} minute(s)`} />
                    <Fact label="Restricted credentials" value={detail.device.restrictedCredentials ? "On — unmapped IDs are rejected" : "Off — unmapped IDs are kept for review"} />
                    <Fact label="Firmware" value={detail.device.firmware} />
                    <Fact label="Vendor" value={detail.device.vendor} />
                    {detail.device.replacedFrom ? <Fact label="Replaces" value={detail.device.replacedFromCode} mono /> : null}
                    <Fact label="Added by" value={`${detail.device.createdBy || "—"}${detail.device.createdAt ? ` · ${detail.device.createdAt}` : ""}`} />
                  </dl>
                </div>

                <div>
                  <h3>Setup steps</h3>
                  <ul className={local.steps}>
                    <li className={detail.device.readiness.tested ? local.isOn : ""}>
                      {detail.device.readiness.tested ? <Check size={14} /> : <X size={14} />}
                      <span><b>1 · Test Connection</b> — configuration checks {detail.device.readiness.tested ? "passed" : "not passed yet"}</span>
                    </li>
                    <li className={detail.device.readiness.mapped ? local.isOn : ""}>
                      {detail.device.readiness.mapped ? <Check size={14} /> : <X size={14} />}
                      <span><b>2 · Map device person IDs</b> — {detail.device.activeMappingCount} active mapping(s)</span>
                    </li>
                    <li className={detail.device.readiness.synced ? local.isOn : ""}>
                      {detail.device.readiness.synced ? <Check size={14} /> : <X size={14} />}
                      <span><b>3 · Sync sample events</b> — {detail.device.totalEvents} event(s) received</span>
                    </li>
                  </ul>
                  <p className={local.verdict}>
                    {detail.device.readiness.ready ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                    {gateNote}
                  </p>
                </div>

                {detail.device.lastTestNote ? (
                  <p className={local.hint}>
                    {detail.device.lastTestOk ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                    {" "}{detail.device.lastTestAt} · {detail.device.lastTestNote}
                  </p>
                ) : null}
              </>
            ) : null}

            {tab === "Mapping / Sync" ? (
              <>
                <div>
                  <h3>Person ID mappings</h3>
                  {detail.mappings.length ? (
                    <div className={local.tableWrap}>
                      <table className={local.table}>
                        <thead><tr><th>Device ID</th><th>Person</th><th>Type</th><th>Campus</th><th>State</th><th aria-label="Actions" /></tr></thead>
                        <tbody>
                          {detail.mappings.map((mapping) => (
                            <tr key={mapping.id}>
                              <td className={local.mono}>{mapping.devicePersonId}</td>
                              <td><b>{mapping.personName}</b><small className={local.mono}>{mapping.personCode}</small></td>
                              <td>{mapping.personType}</td>
                              <td>{mapping.campus || "—"}</td>
                              <td>
                                {mapping.removed
                                  ? <span className={`${styles.tag} ${styles.tagSlate}`}>Removed{mapping.removedReason ? ` · ${mapping.removedReason}` : ""}</span>
                                  : <span className={`${styles.tag} ${styles.tagGreen}`}>Active</span>}
                              </td>
                              <td>
                                {!mapping.removed && canManage && detail.device.status !== "Retired" ? (
                                  <button className={local.actionBtn} disabled={busy} onClick={() => openConfirm("unmap", detail.device, mapping.id)} type="button">
                                    <Unlink size={13} /> Unmap
                                  </button>
                                ) : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className={styles.empty}>No device person IDs mapped yet. A device with no mapping cannot attribute a punch, so it cannot be activated.</p>
                  )}
                </div>

                <div>
                  <h3>Recent events</h3>
                  {detail.events.length ? (
                    <div className={local.tableWrap}>
                      <table className={local.table}>
                        <thead><tr><th>Device ID</th><th>Person</th><th>Punch</th><th>Status</th><th>Kind</th></tr></thead>
                        <tbody>
                          {detail.events.map((event) => (
                            <tr key={event.id}>
                              <td className={local.mono}>{event.devicePersonId}</td>
                              <td>{event.personName || <i>Unattributed</i>}</td>
                              <td>{event.punchAt} · {event.direction}</td>
                              <td><span className={`${styles.tag} ${statusTone(event.status)}`}>{event.status}</span></td>
                              <td>{event.isSample ? "Sample — not attendance" : "Device report"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className={styles.empty}>No events yet — run a sample sync once at least one person ID is mapped.</p>
                  )}
                </div>
              </>
            ) : null}

            {tab === "Health" ? (
              <>
                <div>
                  <h3>Health</h3>
                  <dl className={local.facts}>
                    <Fact label="Last sync" value={detail.device.neverSynced ? "Never synced" : detail.device.lastSyncAt} />
                    <Fact label="Connection" value={detail.device.neverSynced ? "Awaiting first sync" : detail.device.offline ? "Offline — missed two sync windows" : "Online"} />
                    <Fact label="Clock drift" value={`${driftLabel(detail.device.clockDriftSeconds)}${detail.device.driftFlagged ? ` — over ${options?.driftFlagSeconds ?? 60}s` : ""}`} />
                    <Fact label="Firmware" value={detail.device.firmware} />
                    <Fact label="Vendor" value={detail.device.vendor} />
                    <Fact label="Credential" value={`${detail.device.credentialStatus}${detail.device.credentialHint ? ` · ••••${detail.device.credentialHint}` : ""}`} />
                    {detail.device.credentialRevokedAt ? <Fact label="Revoked" value={`${detail.device.credentialRevokedAt} — ${detail.device.credentialRevokeReason}`} /> : null}
                    {detail.device.disableReason ? <Fact label="Disabled because" value={detail.device.disableReason} /> : null}
                    <Fact label="Attendance collected" value={`${detail.attendanceCount} punch record(s) — read-only, never modified here`} />
                  </dl>
                </div>

                <div>
                  <h3>History</h3>
                  <ol className={local.log}>
                    {detail.log.map((entry, index) => (
                      <li key={`${entry.at}-${index}`}>
                        <b>{entry.action}</b>
                        {entry.detail ? <span>{entry.detail}</span> : null}
                        <small>{entry.at} · {entry.actor}</small>
                      </li>
                    ))}
                    {!detail.log.length ? <li>No history yet.</li> : null}
                  </ol>
                </div>
              </>
            ) : null}
          </div>

          <aside className={local.detailSide}>
            <h3>Actions</h3>
            {canManage && detail.device.status !== "Retired" ? (
              <div className={local.actions}>
                <button className={local.actionBtn} disabled={busy} onClick={() => openTest(detail.device)} type="button"><Zap size={14} /> Test Connection</button>
                <button className={local.actionBtn} disabled={busy} onClick={() => openEdit(detail.device)} type="button"><Pencil size={14} /> Edit configuration</button>
                <button className={local.actionBtn} disabled={busy} onClick={() => void openMap(detail.device)} type="button"><Link2 size={14} /> Map Person ID</button>
                <button
                  className={local.actionBtn}
                  disabled={busy || !detail.device.readiness.mapped}
                  onClick={() => void run({ kind: "sync", id: detail.device.id })}
                  type="button"
                  title={detail.device.readiness.mapped ? "" : "Map at least one person ID first"}
                >
                  <RefreshCw size={14} /> Sync Sample Events
                </button>
                {detail.device.status !== "Active" ? (
                  <button
                    className={`${local.actionBtn} ${local.actionPrimary}`}
                    disabled={busy || !detail.device.readiness.ready}
                    onClick={() => void run({ kind: "activate", id: detail.device.id })}
                    type="button"
                    title={gateNote}
                  >
                    <Check size={14} /> Activate
                  </button>
                ) : null}
                <button className={local.actionBtn} disabled={busy} onClick={() => openReplace(detail.device)} type="button"><ArrowRightLeft size={14} /> Replace Device</button>
                {detail.device.status === "Active" ? (
                  <button className={local.actionBtn} disabled={busy} onClick={() => openConfirm("disable", detail.device)} type="button"><Power size={14} /> Disable</button>
                ) : null}
                {detail.device.status === "Disabled" ? (
                  <button className={local.actionBtn} disabled={busy} onClick={() => void run({ kind: "enable", id: detail.device.id })} type="button"><Power size={14} /> Re-enable</button>
                ) : null}
                {detail.device.credentialStatus === "Disabled" ? (
                  <button className={local.actionBtn} disabled={busy} onClick={() => void run({ kind: "restore-credential", id: detail.device.id })} type="button"><Undo2 size={14} /> Restore credential</button>
                ) : null}
                {detail.device.credentialStatus !== "Revoked" ? (
                  <button className={`${local.actionBtn} ${local.actionDanger}`} disabled={busy} onClick={() => openConfirm("revoke-credential", detail.device)} type="button"><Ban size={14} /> Revoke Credential</button>
                ) : null}
              </div>
            ) : null}

            {detail.device.status === "Retired" ? (
              <p className={local.callout}><AlertTriangle size={13} /> Retired after being replaced by a newer unit. Kept for its mapping history and attendance.</p>
            ) : null}
            {detail.device.credentialStatus === "Revoked" ? (
              <p className={`${local.callout} ${local.calloutBad}`}><ShieldAlert size={13} /> Credential revoked {detail.device.credentialRevokedAt} — {detail.device.credentialRevokeReason}. Replace the unit.</p>
            ) : null}
            {detail.device.offline ? (
              <p className={local.callout}><AlertTriangle size={13} /> Offline. Mark attendance manually at Students Attendance until this unit reports again.</p>
            ) : null}
          </aside>
        </div>
      )}
    </div>
  ) : null;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Fingerprint size={16} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>
            Register gate units, test the connection, map device person IDs, run a sample sync, then activate.
            Attendance itself stays in Manage Attendance — this screen only reports devices.
          </p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void loadList()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <button className={base.primary} disabled={!canManage} onClick={openAdd} type="button">
              <Plus size={15} /> Add Device
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><Fingerprint size={44} /></div><span><ClipboardList size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={tabulation.metrics} aria-label="Device summary">
        <div><span><Fingerprint size={17} /></span><div><small>Devices</small><strong>{counts.total}</strong></div></div>
        <div><span><CheckCircle2 size={17} /></span><div><small>Active</small><strong>{counts.active}</strong></div></div>
        <div><span><WifiOff size={17} /></span><div><small>Offline</small><strong>{counts.offline}</strong></div></div>
        <div><span><ClipboardList size={17} /></span><div><small>Event queue</small><strong>{counts.events}</strong></div></div>
      </div>

      <section className={styles.panel} id="device-filters">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Registry filters</h2>
              <p>{filtered.length} of {devices.length} device(s) shown</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input
                aria-label="Search devices"
                onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))}
                placeholder="Code, name, serial, vendor…"
                value={filters.search}
              />
            </label>
            <label className={local.filterField}>
              <select aria-label="Status filter" onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))} value={filters.status}>
                <option value="">All statuses</option>
                {DEVICE_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>
            <label className={local.filterField}>
              <select aria-label="Campus filter" onChange={(event) => setFilters((current) => ({ ...current, campus: event.target.value }))} value={filters.campus}>
                <option value="">Any campus</option>
                {(options?.campuses ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Devices</h2>
              <p>Select a row to test the connection, map person IDs, sync events and watch device health.</p>
            </div>
          </div>
          <div className={local.tags}>
            <span className={`${styles.tag} ${styles.tagAmber}`}><AlertTriangle size={12} /> {counts.drift} drift flagged</span>
            <span className={`${styles.tag} ${styles.tagSlate}`}><ShieldAlert size={12} /> {counts.blocked} credential held</span>
          </div>
        </div>

        {!canManage ? (
          <div className={local.docNote}>
            <ShieldAlert size={15} />
            <span>You can read this list, but adding and changing devices is admin-only — a device mints a credential that reaches attendance.</span>
          </div>
        ) : null}

        {loading ? (
          <p className={styles.empty}>Loading devices…</p>
        ) : !filtered.length ? (
          <p className={styles.empty}>
            {devices.length ? "No devices match these filters." : "No biometric devices yet. Add a gate unit, then test, map, sync and activate it."}
          </p>
        ) : (
          <>
            <div className={local.tableWrap}>
              <table className={local.table}>
                <thead>
                  <tr>
                    <th className={local.caret} aria-label="Expand" />
                    <th>Device</th><th>Campus / location</th><th>Type</th><th>Last sync</th>
                    <th>Pending / unmatched</th><th>Status / clock</th><th>Firmware / vendor</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((device) => {
                    const open = openId === device.id;
                    return (
                      <tr
                        key={device.id}
                        className={`${local.deviceRow} ${open ? local.deviceRowOpen : ""}`}
                        onClick={() => openDevice(device.id)}
                        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openDevice(device.id); } }}
                        tabIndex={0}
                        aria-expanded={open}
                      >
                        <td className={local.caret}>{open ? "▾" : "▸"}</td>
                        <td><b>{device.name}</b><small className={local.mono}>{device.code} · {device.serial}</small></td>
                        <td><b>{device.campus}</b><small>{device.location || "No specific location"}</small></td>
                        <td>{device.deviceType}</td>
                        <td>
                          {device.neverSynced ? <span className={local.warn}>Never synced</span> : device.lastSyncAt}
                          <small>{device.connectionMethod} · every {device.syncIntervalMinutes}m</small>
                        </td>
                        <td>{device.pendingEvents + device.unmatchedEvents === 0 ? "—" : `${device.pendingEvents} / ${device.unmatchedEvents}`}</td>
                        <td>
                          <span className={`${styles.tag} ${statusTone(device.status)}`}>{device.status}</span>
                          {device.offline ? <small className={local.warn}>Offline</small> : null}
                          {device.driftFlagged ? <small className={local.warn}>Drift {driftLabel(device.clockDriftSeconds)}</small> : null}
                        </td>
                        <td>{device.firmware || "—"}<small>{device.vendor || "Vendor not recorded"}</small></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {detailPanel}
          </>
        )}
      </section>

      <div className={local.docNote}>
        <AlertTriangle size={15} />
        <span>A device reports attendance — it does not own it. Sample events prove the matching pipeline and never become attendance; disabling or revoking changes status only and never deletes punches already sent.</span>
      </div>

      {modal?.kind === "add" || modal?.kind === "edit" ? (
        <Dialog
          title={modal.kind === "add" ? "Add device" : `Edit ${modal.device?.code ?? "device"}`}
          subtitle="Name, serial, campus, type, timezone, connection method, restricted credentials and sync interval."
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} disabled={busy} form="bd-device-form" type="submit">
                <Plus size={15} /> {modal.kind === "add" ? "Add as Draft" : "Save configuration"}
              </button>
            </>
          )}
        >
          <form id="bd-device-form" className={local.formGrid} onSubmit={submitDevice}>
            <label className={local.field}><span>Device name *</span><input autoFocus onChange={(e) => setDraft((c) => ({ ...c, name: e.target.value }))} placeholder="Main Gate Bio-01" value={draft.name} /></label>
            <label className={local.field}><span>Identifier / serial *</span><input onChange={(e) => setDraft((c) => ({ ...c, serial: e.target.value }))} placeholder="ZK-AX92018" value={draft.serial} /></label>
            <label className={local.field}><span>Campus / location *</span>
              <select onChange={(e) => setDraft((c) => ({ ...c, campus: e.target.value }))} value={draft.campus}>
                <option value="">Choose a campus…</option>
                {campusOptions.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className={local.field}><span>Specific location</span><input onChange={(e) => setDraft((c) => ({ ...c, location: e.target.value }))} placeholder="Main Gate" value={draft.location} /></label>
            <label className={local.field}><span>Device type *</span>
              <select onChange={(e) => setDraft((c) => ({ ...c, deviceType: e.target.value }))} value={draft.deviceType}>
                {(options?.deviceTypes ?? DEVICE_TYPES).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className={local.field}><span>Timezone *</span>
              <select onChange={(e) => setDraft((c) => ({ ...c, timezone: e.target.value }))} value={draft.timezone}>
                {(options?.timezones ?? TIMEZONES).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className={local.field}><span>Connection method *</span>
              <select onChange={(e) => setDraft((c) => ({ ...c, connectionMethod: e.target.value }))} value={draft.connectionMethod}>
                {(options?.connectionMethods ?? CONNECTION_METHODS).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className={local.field}><span>Sync interval (minutes)</span>
              <select onChange={(e) => setDraft((c) => ({ ...c, syncIntervalMinutes: Number(e.target.value) }))} value={String(draft.syncIntervalMinutes)}>
                {(options?.syncIntervals ?? SYNC_INTERVALS).map((item) => <option key={item} value={item}>Every {item} minute(s)</option>)}
              </select>
            </label>
            <label className={local.field}><span>Firmware</span><input onChange={(e) => setDraft((c) => ({ ...c, firmware: e.target.value }))} placeholder="v3.4.1" value={draft.firmware} /></label>
            <label className={local.field}><span>Vendor</span><input onChange={(e) => setDraft((c) => ({ ...c, vendor: e.target.value }))} placeholder="ZKTeco" value={draft.vendor} /></label>
            <label className={local.checkRow} style={{ gridColumn: "1 / -1" }}>
              <input checked={draft.restrictedCredentials} onChange={(e) => setDraft((c) => ({ ...c, restrictedCredentials: e.target.checked }))} type="checkbox" />
              <span>Reject punches whose device person ID is not mapped. <b>Recommended</b> — an unknown credential is refused at the gate instead of landing in the unmatched queue.</span>
            </label>
          </form>
          {formError ? <p className={local.formError}>{formError}</p> : null}
        </Dialog>
      ) : null}

      {modal?.kind === "test" && modal.device ? (
        <Dialog
          title={`Test Connection — ${modal.device.code}`}
          subtitle="Runs every check this server can actually perform, then reports honestly what it could not verify."
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Close</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} disabled={busy} onClick={() => void run({ kind: "test-connection", id: modal.device!.id, clockDriftSeconds: Number(testDrift) || 0 })} type="button">
                <Zap size={15} /> Run Test
              </button>
            </>
          )}
        >
          <label className={local.field}>
            <span>Device clock reading (seconds)</span>
            <input inputMode="numeric" onChange={(e) => setTestDrift(e.target.value)} type="number" value={testDrift} />
            <small>Read the offset off the unit&apos;s own display. Anything at or beyond ±{options?.driftFlagSeconds ?? 60}s is flagged.</small>
          </label>
          {testResult ? (
            <>
              <ul className={local.checkList}>
                {testResult.checks.map((check) => (
                  <li className={check.ok ? local.isOn : ""} key={check.name}>
                    {check.ok ? <Check size={14} /> : <X size={14} />}
                    <span><b>{check.name}</b> — {check.detail}</span>
                  </li>
                ))}
              </ul>
              <p className={local.verdict}>{testResult.passed ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {testResult.note}</p>
              {testResult.driftFlagged ? <p className={`${local.callout} ${local.calloutBad}`}><AlertTriangle size={13} /> Clock drift {driftLabel(testResult.driftSeconds)} is over the flag threshold.</p> : null}
            </>
          ) : (
            <p className={local.hint}>Checks the campus exists, the serial is free among live units, the interval is sane and the timezone is recognised. No hardware driver is configured on this server, so the unit itself is not contacted — the result says so plainly.</p>
          )}
        </Dialog>
      ) : null}

      {modal?.kind === "map" && modal.device ? (
        <Dialog
          title="Map a device person ID"
          subtitle="The number the device stores for a person, tied to the school record it should become."
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} form="bd-map-form" type="submit"><Link2 size={15} /> Map</button>
            </>
          )}
        >
          <form id="bd-map-form" className={local.formGrid} onSubmit={submitMap}>
            <label className={local.field}><span>Device person ID *</span><input autoFocus onChange={(e) => setMapDraft((c) => ({ ...c, devicePersonId: e.target.value }))} placeholder="e.g. 10021" value={mapDraft.devicePersonId} /></label>
            <label className={local.field}><span>Person *</span>
              <select onChange={(e) => setMapDraft((c) => ({ ...c, personKey: e.target.value }))} value={mapDraft.personKey}>
                <option value="">{personsLoading ? "Loading people…" : persons.length ? "Choose a person…" : "No people available"}</option>
                {persons.map((person) => (
                  <option key={person.key} value={person.key}>
                    {person.personName} — {person.personType}{person.personCode ? ` (${person.personCode})` : ""}
                  </option>
                ))}
              </select>
            </label>
          </form>
          <p className={local.hint}>Re-mapping an ID that is already in use reassigns it and records who it used to point at — the earlier assignment stays visible in the history rather than disappearing.</p>
        </Dialog>
      ) : null}

      {modal?.kind === "replace" && modal.device ? (
        <Dialog
          title={`Replace ${modal.device.code}`}
          subtitle={`Active mappings are copied to the new unit and ${modal.device.code} is retired in place. Attendance is never deleted.`}
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} form="bd-replace-form" type="submit">Replace</button>
            </>
          )}
        >
          <form id="bd-replace-form" className={local.formGrid} onSubmit={submitReplace}>
            <label className={local.field}><span>New device name *</span><input autoFocus onChange={(e) => setReplaceDraft((c) => ({ ...c, name: e.target.value }))} value={replaceDraft.name} /></label>
            <label className={local.field}><span>New identifier / serial *</span><input onChange={(e) => setReplaceDraft((c) => ({ ...c, serial: e.target.value }))} placeholder="The replacement's own serial" value={replaceDraft.serial} /></label>
            <label className={local.field}><span>Firmware</span><input onChange={(e) => setReplaceDraft((c) => ({ ...c, firmware: e.target.value }))} value={replaceDraft.firmware} /></label>
            <label className={local.field}><span>Vendor</span><input onChange={(e) => setReplaceDraft((c) => ({ ...c, vendor: e.target.value }))} value={replaceDraft.vendor} /></label>
          </form>
          <p className={local.hint}>The new unit still has to pass Test Connection before it can be activated — different hardware, different clock.</p>
        </Dialog>
      ) : null}

      {modal?.kind === "confirm" && modal.device && modal.action ? (
        <Dialog
          title={`${modal.action === "disable" ? "Disable device" : modal.action === "revoke-credential" ? "Revoke credential" : "Remove mapping"} — ${modal.device.code}`}
          subtitle={modal.action === "revoke-credential" ? "Permanent. The unit can never report again — and every attendance record it already sent is kept." : modal.action === "disable" ? "The unit stops reporting. Attendance it already sent stays exactly as it is." : "The mapping row is kept as history; it is not deleted."}
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionDanger}`} disabled={!reason.trim() || busy} onClick={() => void submitConfirm()} type="button">
                {modal.action === "disable" ? "Disable device" : modal.action === "revoke-credential" ? "Revoke credential" : "Remove mapping"}
              </button>
            </>
          )}
        >
          <p className={local.hint}><b>{modal.device.name}</b> · <span className={local.mono}>{modal.device.serial}</span></p>
          <label className={local.field}>
            <span>Reason *</span>
            <input list={modal.action === "revoke-credential" ? "bd-reasons" : undefined} onChange={(e) => setReason(e.target.value)} placeholder="Why is this being cut off?" value={reason} />
            {modal.action === "revoke-credential" ? (
              <datalist id="bd-reasons">
                {(options?.revokeReasons ?? []).map((item) => <option key={item} value={item} />)}
              </datalist>
            ) : null}
          </label>
          <p className={local.callout}><ShieldAlert size={13} /> Attendance already collected from this device is kept. Only future punches stop.</p>
        </Dialog>
      ) : null}
    </section>
  );
}
