"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Building2,
  CheckCircle2,
  Globe2,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  UserRound,
  Users,
  X,
} from "lucide-react";
import type { FormEvent } from "react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./admin-roles-view.module.css";

/**
 * Admin Roles Management (PRD module 50).
 *
 * Role registry: name, campus scope, cross-campus reporting, the PRD's
 * per-action permission switches and the users each role covers. Saving a role
 * with a campus scope writes real campus grants (`campus_users`), which the
 * screens that enforce a campus check read today.
 */

const ENDPOINT = "/api/admin-roles";

type PermissionKey = string;

type RoleUser = { id: number; name: string; email: string; role: string };

type AdminRole = {
  id: number;
  name: string;
  description: string;
  campusScope: string;
  crossCampusReporting: boolean;
  permissions: Record<string, boolean>;
  status: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  users: RoleUser[];
  userIds: number[];
};

type Account = { id: number; name: string; email: string; role: string };

type Stats = { total: number; active: number; crossCampus: number; coveredUsers: number };

type Payload = {
  canEdit: boolean;
  role: string;
  permissionKeys: PermissionKey[];
  records: AdminRole[];
  stats: Stats;
  campuses: string[];
  users: Account[];
};

type Draft = {
  id: number | null;
  name: string;
  description: string;
  campusScope: string;
  crossCampusReporting: boolean;
  permissions: Record<string, boolean>;
  status: string;
  userIds: number[];
};

type Toast = { text: string; tone: "ok" | "bad" };

const ALL_CAMPUSES = "All Campuses";
const PERMISSION_LABELS: Record<string, string> = {
  view: "View",
  create: "Create",
  edit: "Edit",
  approve: "Approve",
  publish: "Publish",
  export: "Export",
  reverse: "Reverse",
  delete: "Delete",
};

const emptyPermissions = () => Object.fromEntries(Object.keys(PERMISSION_LABELS).map((key) => [key, false]));

const EMPTY: Draft = {
  id: null,
  name: "",
  description: "",
  campusScope: ALL_CAMPUSES,
  crossCampusReporting: false,
  permissions: emptyPermissions(),
  status: "Active",
  userIds: [],
};

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";
}

const PERMISSION_HINTS: Record<string, string> = {
  view: "See records and screens",
  create: "Add new records",
  edit: "Change existing records",
  approve: "Sign off pending items",
  publish: "Push approved items live",
  export: "Download CSV / Excel / PDF",
  reverse: "Undo posted financial records",
  delete: "Remove records",
};

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(raw.error ?? "The request could not be completed."));
  return raw;
}

export default function AdminRolesView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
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
      setData((await api(ENDPOINT)) as unknown as Payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The role registry could not be loaded.");
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const canEdit = Boolean(data?.canEdit);
  const records = data?.records ?? [];

  const metrics = useMemo(
    () => [
      { label: "Roles", value: data?.stats.total, icon: KeyRound },
      { label: "Active", value: data?.stats.active, icon: ShieldCheck },
      { label: "Cross-campus", value: data?.stats.crossCampus, icon: Globe2 },
      { label: "Users covered", value: data?.stats.coveredUsers, icon: Users },
    ],
    [data?.stats],
  );

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));

  const openCreate = () => {
    setDraft(EMPTY);
    setFormError("");
  };

  const openEdit = (row: AdminRole) => {
    setDraft({
      id: row.id,
      name: row.name,
      description: row.description,
      campusScope: row.campusScope,
      crossCampusReporting: row.crossCampusReporting,
      permissions: { ...emptyPermissions(), ...row.permissions },
      status: row.status,
      userIds: row.userIds,
    });
    setFormError("");
  };

  const toggleUser = (userId: number) =>
    setDraft((current) => ({
      ...current,
      userIds: current.userIds.includes(userId)
        ? current.userIds.filter((id) => id !== userId)
        : [...current.userIds, userId],
    }));

  const togglePermission = (key: string) =>
    setDraft((current) => ({
      ...current,
      permissions: { ...current.permissions, [key]: !current.permissions[key] },
    }));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setBusy("save");
    try {
      if (draft.id !== null) {
        const payload = (await api(`${ENDPOINT}/${draft.id}`, { method: "PUT", body: JSON.stringify(draft) })) as { message?: string };
        notify(payload.message ?? "Role updated.");
      } else {
        const payload = (await api(ENDPOINT, { method: "POST", body: JSON.stringify(draft) })) as { message?: string };
        notify(payload.message ?? "Role created.");
      }
      setDraft(EMPTY);
      await load(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The role could not be saved.");
    } finally {
      setBusy(null);
    }
  }

  async function archive(row: AdminRole) {
    const ok = window.confirm(
      `Archive "${row.name}"?\n\nIts campus grants stay in place, so nobody loses access they already have.`,
    );
    if (!ok) return;
    setBusy(`archive-${row.id}`);
    try {
      const payload = (await api(`${ENDPOINT}/${row.id}`, { method: "DELETE" })) as { message?: string };
      notify(payload.message ?? "Role archived.");
      await load(true);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The role could not be archived.", "bad");
    } finally {
      setBusy(null);
    }
  }

  const assignedNames = (ids: number[]) =>
    ids.map((id) => data?.users.find((account) => account.id === id)?.name).filter(Boolean).join(", ");

  const editing = draft.id !== null;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><KeyRound size={17} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>
            Assign a role, the users it covers, its campus scope and the per-action permission switches.
            A campus scope writes real campus grants for its users; cross-campus reporting is granted separately.
          </p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={busy !== null} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            {canEdit ? (
              <button className={base.primary} onClick={openCreate} type="button">
                <Plus size={15} /> New role
              </button>
            ) : null}
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><KeyRound size={44} /></div><span><ShieldCheck size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {error ? <div className={styles.notice} role="alert">{error}</div> : null}
      {data && !canEdit ? (
        <div className={styles.notice}>You can read the role registry. Only admins can create, change or archive a role.</div>
      ) : null}

      <div className={tabulation.metrics} aria-label="Role summary">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value ?? "—"}</strong></div>
          </div>
        ))}
      </div>

      <div className={local.boundary}>
        <ShieldCheck size={16} />
        <div>
          <b>Tenant and campus boundaries.</b>
          <span>
            Tenant IDs and campus IDs stay separate. A role&rsquo;s campus scope is written into the campus
            grants that behaviour, inventory, POS and the admission-date report enforce today. The per-action
            switches are stored here; each module keeps its own authorisation check. Archiving a role never
            revokes grants it already wrote.
          </span>
        </div>
      </div>

      <div className={local.split}>
        <section className={styles.panel} id="role-registry">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>01</span>
              <div>
                <h2>Role registry</h2>
                <p>{records.length} role(s) registered</p>
              </div>
            </div>
          </div>

          {!records.length ? (
            <div className={local.emptyState}>
              <KeyRound size={22} aria-hidden="true" />
              <div>
                <b>{busy === "load" ? "Loading roles…" : "No role registered yet"}</b>
                <span>{busy === "load" ? "Reading the registry." : "Create the first role to grant campus access and switches."}</span>
              </div>
            </div>
          ) : (
            <ul className={local.list}>
              {records.map((row) => (
                <li className={`${local.row} ${draft.id === row.id ? local.rowOn : ""}`} key={row.id}>
                  <div className={local.rowTop}>
                    <div className={local.rowInfo}>
                      <span className={local.roleBadge} aria-hidden="true">{initials(row.name)}</span>
                      <div>
                        <strong>{row.name}</strong>
                        <small>{row.description || "No description"} · {row.updatedAt}</small>
                      </div>
                    </div>
                    <div className={local.tags}>
                      <span className={`${styles.tag} ${row.status === "Active" ? styles.tagGreen : styles.tagSlate}`}>
                        {row.status}
                      </span>
                      <span className={styles.tag}><Building2 size={12} /> {row.campusScope}</span>
                      {row.crossCampusReporting ? (
                        <span className={`${styles.tag} ${styles.tagAmber}`}>Cross-campus reporting</span>
                      ) : null}
                    </div>
                  </div>

                  <div className={local.permMatrix}>
                    {Object.keys(PERMISSION_LABELS).map((key) => (
                      <span className={`${local.permCell} ${row.permissions[key] ? local.permCellOn : ""}`} key={key}>
                        <i aria-hidden="true" />
                        {PERMISSION_LABELS[key]}
                      </span>
                    ))}
                  </div>

                  <div className={local.userLine}>
                    {row.users.length
                      ? row.users.map((user) => (
                          <span className={local.userChip} key={user.id} title={user.email}>
                            <i aria-hidden="true">{initials(user.name)}</i>
                            {user.name}
                          </span>
                        ))
                      : <span className={local.userNone}>No user assigned</span>}
                  </div>

                  {canEdit ? (
                    <div className={local.rowActions}>
                      <button className={styles.miniBtn} onClick={() => openEdit(row)} type="button">
                        <Pencil size={13} /> Edit
                      </button>
                      {row.status === "Active" ? (
                        <button
                          className={styles.miniBtn}
                          disabled={busy === `archive-${row.id}`}
                          onClick={() => void archive(row)}
                          type="button"
                        >
                          <Archive size={13} /> Archive
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>{editing ? `Edit role · ${draft.name || "—"}` : "Create role"}</h2>
                <p>{editing ? "Changes apply as soon as you save." : "Name the role, then pick its users and switches."}</p>
              </div>
            </div>
          </div>

          <form className={local.form} onSubmit={submit}>

          {formError ? <div className={styles.notice} role="alert">{formError}</div> : null}

          <label className={local.field}>
            <span>Role name *</span>
            <input
              className={local.input}
              disabled={!canEdit}
              maxLength={100}
              onChange={(event) => update("name", event.target.value)}
              placeholder="e.g. Campus Administrator"
              value={draft.name}
            />
          </label>

          <label className={local.field}>
            <span>Description</span>
            <input
              className={local.input}
              disabled={!canEdit}
              maxLength={255}
              onChange={(event) => update("description", event.target.value)}
              placeholder="What this role may do"
              value={draft.description}
            />
          </label>

          <div className={local.grid2}>
            <label className={local.field}>
              <span>Campus scope</span>
              <select
                className={local.input}
                disabled={!canEdit}
                onChange={(event) => update("campusScope", event.target.value)}
                value={draft.campusScope}
              >
                <option>{ALL_CAMPUSES}</option>
                {(data?.campuses ?? []).map((campus) => <option key={campus}>{campus}</option>)}
              </select>
            </label>
            <label className={local.field}>
              <span>Status</span>
              <select
                className={local.input}
                disabled={!canEdit}
                onChange={(event) => update("status", event.target.value)}
                value={draft.status}
              >
                {["Active", "Archived"].map((value) => <option key={value}>{value}</option>)}
              </select>
            </label>
          </div>

          <div className={local.check}>
            <input
              checked={draft.crossCampusReporting}
              disabled={!canEdit}
              onChange={(event) => update("crossCampusReporting", event.target.checked)}
              type="checkbox"
            />
            <div>
              <b>Cross-campus reporting permitted</b>
              <small>Reports may aggregate across campuses; normal work still follows the campus scope.</small>
            </div>
          </div>

          <div className={local.field}>
            <span>Permission set</span>
            <div className={local.permGrid}>
              {(data?.permissionKeys ?? Object.keys(PERMISSION_LABELS)).map((key) => (
                <button
                  aria-checked={Boolean(draft.permissions[key])}
                  className={`${local.permSwitch} ${draft.permissions[key] ? local.permSwitchOn : ""}`}
                  disabled={!canEdit}
                  key={key}
                  onClick={() => togglePermission(key)}
                  role="switch"
                  type="button"
                >
                  <span className={local.permSwitchTrack} aria-hidden="true"><i /></span>
                  <span className={local.permSwitchText}>
                    <b>{PERMISSION_LABELS[key] ?? key}</b>
                    <small>{PERMISSION_HINTS[key] ?? ""}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className={local.field}>
            <span>Allowed users *</span>
            {(data?.users ?? []).length ? (
              <div className={local.users}>
                {(data?.users ?? []).map((account) => (
                  <label className={local.user} key={account.id}>
                    <input
                      checked={draft.userIds.includes(account.id)}
                      disabled={!canEdit}
                      onChange={() => toggleUser(account.id)}
                      type="checkbox"
                    />
                    <span>
                      <b>{account.name}</b>
                      <small>{account.email} · {account.role}</small>
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p className={local.hint}>No account is available to assign.</p>
            )}
            <small>
              {draft.userIds.length
                ? `Assigned: ${assignedNames(draft.userIds)}.`
                : "Select at least one user."}
            </small>
          </div>

          <div className={local.summary}>
            <span className={local.summaryTitle}>This role grants</span>
            <div className={local.summaryItems}>
              <span><Building2 size={12} /> {draft.campusScope}</span>
              <span><Users size={12} /> {draft.userIds.length} user(s)</span>
              <span>
                <KeyRound size={12} /> {Object.values(draft.permissions).filter(Boolean).length} of {Object.keys(PERMISSION_LABELS).length} switches
              </span>
              {draft.crossCampusReporting ? <span><Globe2 size={12} /> Cross-campus reporting</span> : null}
            </div>
          </div>

          <div className={local.footRow}>
            <span className={styles.counter}>{editing ? "Editing an existing role" : "New role"}</span>
            {canEdit ? (
              <div className={local.exportRow}>
                {editing ? (
                  <button className={styles.miniBtn} onClick={openCreate} type="button">
                    <X size={13} /> Cancel edit
                  </button>
                ) : null}
                <button className={local.saveBtn} disabled={busy === "save"} type="submit">
                  <span className={local.saveIcon}><Save size={15} /></span>
                  <span className={local.saveLabel}>{editing ? "Save changes" : "Create role"}</span>
                  <span aria-hidden="true" className={local.saveSweep} />
                </button>
              </div>
            ) : null}
          </div>

          </form>
        </aside>
      </div>
    </section>
  );
}
