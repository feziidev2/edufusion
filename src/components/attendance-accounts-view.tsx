"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  Key,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  ACCOUNT_STATUSES,
  ACCOUNT_TYPES,
  DENIED_CAPABILITIES,
  EXPIRY_WINDOWS,
  PERMISSIONS,
  REVOKE_REASONS,
  SCOPE_KINDS,
  api,
  daysUntilExpiry,
  scopeSummary,
  type PermissionKey,
  type Scopes,
} from "@/lib/attendance-accounts";

/**
 * Attendance Accounts (PRD module 13).
 *
 * An attendance credential is the one login in the school that has to reach
 * attendance from somewhere other than a teacher's desk — a gate clerk, a
 * kiosk, another system. So the screen is built around three questions:
 *
 *   1. What can this account reach?   -> explicit campus/class/department scope
 *   2. What can it do there?         -> marking, import, corrections. Nothing else
 *   3. How do we cut it off?         -> suspend, rotate, revoke — always with a reason
 *
 * The credential is written once, at creation or rotation, and shown once.
 * The list carries only the last four characters, which is enough to tell two
 * secrets apart and useless to anyone who reads over a shoulder.
 */

type Account = {
  id: number;
  code: string;
  name: string;
  accountType: string;
  contact: string;
  notes: string;
  credentialHint: string;
  credentialIssuedAt: string;
  permissions: PermissionKey[];
  permissionLabels: string[];
  scopes: Scopes;
  scopeCount: number;
  status: string;
  expiresAt: string;
  expiringSoon: boolean;
  activatedAt: string;
  lastUsedAt: string;
  lastUsedFrom: string;
  useCount: number;
  revokedAt: string;
  revokeReason: string;
  createdBy: string;
  createdAt: string;
  usability: { usable: boolean; reason: string };
};

type LogRow = { action: string; detail: string; actor: string; at: string };

type Options = {
  campuses: string[];
  classes: string[];
  departments: string[];
  types: readonly string[];
  statuses: readonly string[];
  scopeKinds: readonly { key: "campus" | "class" | "department"; label: string }[];
  permissions: readonly { key: PermissionKey; label: string; detail: string }[];
  expiryWindows: readonly { key: string; label: string }[];
  revokeReasons: readonly string[];
};

type Totals = { total: number; active: number; devices: number; expiringSoon: number; ready: number; blocked: number };

type Filters = {
  search: string;
  accountType: string;
  status: string;
  campus: string;
  className: string;
  department: string;
  readyOnly: boolean;
};

const emptyFilters: Filters = {
  search: "",
  accountType: "",
  status: "",
  campus: "",
  className: "",
  department: "",
  readyOnly: false,
};

type Draft = {
  name: string;
  accountType: string;
  contact: string;
  notes: string;
  expiryWindow: string;
  scopes: Scopes;
  permissions: Record<PermissionKey, boolean>;
};

const emptyScopes = (): Scopes => ({ campus: [], class: [], department: [] });

const emptyDraft = (): Draft => ({
  name: "",
  accountType: "Operator",
  contact: "",
  notes: "",
  expiryWindow: "90d",
  scopes: emptyScopes(),
  permissions: { canMark: true, canImport: false, canCorrect: false },
});

/** Status → chip colour. "Expired" is derived, so it lives here too. */
const STATUS_TONE: Record<string, string> = {
  Active: "present",
  Draft: "late",
  Suspended: "absent",
  Revoked: "absent",
  Expired: "absent",
};

const TYPE_TONE: Record<string, string> = {
  Operator: "blue",
  Device: "purple",
  Integration: "orange",
};

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function AttendanceAccountsView({ page }: { page: PageSpec }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [logs, setLogs] = useState<Record<number, LogRow[]>>({});

  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  // Shown once, at creation or rotation. Dismissed deliberately — there is no
  // way to bring it back, which is the point of hashing the secret.
  const [secret, setSecret] = useState<{ code: string; credential: string; why: string } | null>(null);

  const [confirm, setConfirm] = useState<{ action: string; account: Account; label: string; hint: string } | null>(null);
  const [reason, setReason] = useState("");

  /** Applies a response to state. Shared by the first load and every refresh. */
  const apply = useCallback((data: { accounts?: Account[]; totals?: Totals; options?: Options; canManage?: boolean }) => {
    setAccounts(data.accounts ?? []);
    setTotals(data.totals ?? null);
    setOptions(data.options ?? null);
    setCanManage(Boolean(data.canManage));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      apply((await api("/api/attendance-accounts")) as never);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Attendance accounts could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [apply]);

  // First load runs inside the promise chain rather than through `load`, so no
  // state is written while the effect body is still executing.
  useEffect(() => {
    let active = true;
    api("/api/attendance-accounts")
      .then((data) => {
        if (!active) return;
        apply(data as never);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Attendance accounts could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apply]);

  const filtered = useMemo(() => {
    const term = filters.search.trim().toLowerCase();
    return accounts.filter((row) => {
      if (filters.accountType && row.accountType !== filters.accountType) return false;
      if (filters.status && row.status !== filters.status) return false;
      if (filters.campus && !row.scopes.campus.includes(filters.campus)) return false;
      if (filters.className && !row.scopes.class.includes(filters.className)) return false;
      if (filters.department && !row.scopes.department.includes(filters.department)) return false;
      if (filters.readyOnly && !row.usability.usable) return false;
      if (!term) return true;
      return `${row.code} ${row.name} ${row.accountType} ${row.contact} ${row.credentialHint} ${row.notes}`
        .toLowerCase()
        .includes(term);
    });
  }, [accounts, filters]);

  const setFilter = (key: keyof Filters, value: string | boolean) => setFilters((c) => ({ ...c, [key]: value }));

  const toggleRow = async (id: number) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (logs[id]) return;
    try {
      const data = (await api(`/api/attendance-accounts?id=${id}`)) as { log: LogRow[] };
      setLogs((c) => ({ ...c, [id]: data.log ?? [] }));
    } catch {
      setLogs((c) => ({ ...c, [id]: [] }));
    }
  };

  const toggleScope = (kind: keyof Scopes, value: string) =>
    setDraft((c) => ({
      ...c,
      scopes: {
        ...c.scopes,
        [kind]: c.scopes[kind].includes(value) ? c.scopes[kind].filter((v) => v !== value) : [...c.scopes[kind], value],
      },
    }));

  const createAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!draft.name.trim()) return setFormError("Account name is required.");
    if (!draft.scopes.campus.length && !draft.scopes.class.length && !draft.scopes.department.length) {
      return setFormError("Assign at least one campus, class or department. An account with no scope can mark nobody.");
    }
    if (!PERMISSIONS.some((p) => draft.permissions[p.key])) {
      return setFormError("Grant at least one attendance permission.");
    }

    setSaving(true);
    try {
      const payload = (await api("/api/attendance-accounts", {
        method: "POST",
        body: JSON.stringify({
          name: draft.name,
          accountType: draft.accountType,
          contact: draft.contact,
          notes: draft.notes,
          expiryWindow: draft.expiryWindow,
          scopes: draft.scopes,
          permissions: draft.permissions,
        }),
      })) as { credential?: string; message?: string; account?: Account };
      setSecret({
        code: payload.account?.code ?? "",
        credential: payload.credential ?? "",
        why: "Create",
      });
      setMessage(payload.message ?? "Account created.");
      setDraft(emptyDraft());
      setCreateOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The account could not be created.");
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (action: string, account: Account, extra: Record<string, unknown> = {}) => {
    setError("");
    try {
      const payload = (await api("/api/attendance-accounts", {
        method: "PATCH",
        body: JSON.stringify({ id: account.id, action, ...extra }),
      })) as { message?: string; credential?: string };
      setMessage(payload.message ?? "Done.");
      if (action === "rotate" && payload.credential) {
        setSecret({ code: account.code, credential: payload.credential, why: "Rotate" });
      }
      setConfirm(null);
      setReason("");
      await load();
      if (expanded.has(account.id)) {
        const data = (await api(`/api/attendance-accounts?id=${account.id}`)) as { log: LogRow[] };
        setLogs((c) => ({ ...c, [account.id]: data.log ?? [] }));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "The account could not be updated.";
      // A refusal is about this account, so it belongs on the row, not as a
      // page-wide error the user has to mentally file.
      if (confirm) setError(message);
      else setMessage(message);
      setConfirm(null);
      setReason("");
    }
  };

  const openConfirm = (action: string, account: Account, label: string, hint: string) => {
    setError("");
    setReason("");
    setConfirm({ action, account, label, hint });
  };

  const exportCsv = () => {
    const header = ["Code", "Account", "Type", "Campus Scope", "Class Scope", "Department Scope", "Permissions", "Credential", "Expires", "Last Used", "Status", "Reason"];
    const rows = filtered.map((row) => [
      row.code,
      row.name,
      row.accountType,
      row.scopes.campus.join(" | "),
      row.scopes.class.join(" | "),
      row.scopes.department.join(" | "),
      row.permissionLabels.join(" | "),
      `••••${row.credentialHint}`,
      row.expiresAt || "No expiry",
      row.lastUsedAt || "Never",
      row.status,
      row.usability.reason,
    ]);
    downloadFile(
      `attendance-accounts-${new Date().toISOString().slice(0, 10)}.csv`,
      [header.join(","), ...rows.map((line) => line.map(csvCell).join(","))].join("\n"),
    );
    setMessage(`Exported ${rows.length} account(s). Credentials are never included.`);
  };

  const reset = () => {
    setFilters(emptyFilters);
    setExpanded(new Set());
    setSecret(null);
  };

  return (
    <section className="promotion-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions no-print">
          <button className="btn secondary" disabled={loading} onClick={reset} type="button">
            <RefreshCw size={15} />Clear
          </button>
          <button className="btn secondary" disabled={!filtered.length} onClick={exportCsv} type="button">
            <Download size={15} />Export CSV
          </button>
          <button className="btn secondary" disabled={!filtered.length} onClick={() => window.print()} type="button">
            <Printer size={15} />Print
          </button>
          <button className="btn primary" disabled={!canManage} onClick={() => { setDraft(emptyDraft()); setFormError(""); setCreateOpen(true); }} type="button">
            <Plus size={15} />New Account
          </button>
        </div>
      </section>

      {error ? <div className="form-message error">{error}</div> : null}
      {message ? <div className="form-message saved">{message}</div> : null}

      {/* What these accounts can never do. Stated on the screen, not in a policy
          document nobody opens. */}
      <section className="aa-lock">
        <div className="aa-lock-head">
          <ShieldAlert size={17} />
          <div>
            <h3>An attendance account is an attendance account</h3>
            <p>Scope decides who it can mark. There is no switch that widens it past attendance.</p>
          </div>
        </div>
        <ul>
          {DENIED_CAPABILITIES.map((denied) => (
            <li key={denied.label}>
              <Lock size={13} />
              <span><b>{denied.label}</b> — {denied.detail}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* The one-time credential. Dismissed on purpose: nothing can bring it back. */}
      {secret ? (
        <section className="aa-secret">
          <div className="aa-secret-head">
            <Key size={17} />
            <div>
              <h3>{secret.code} — copy this credential now</h3>
              <p>
                {secret.why === "Rotate" ? "The previous secret stopped working the moment this was issued." : "It was never written down in readable form."}{" "}
                Only its last four characters are kept, so this is the only time it will ever be shown.
              </p>
            </div>
            <button aria-label="Dismiss" className="icon-btn" onClick={() => setSecret(null)} type="button"><X size={18} /></button>
          </div>
          <code className="aa-secret-value">{secret.credential}</code>
          <div className="aa-secret-foot">
            <button
              className="btn secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(secret.credential);
                setMessage("Credential copied to the clipboard.");
              }}
              type="button"
            >
              <Check size={15} />Copy
            </button>
            <button className="btn primary" onClick={() => setSecret(null)} type="button">I have saved it</button>
          </div>
        </section>
      ) : null}

      <section className="aa-stats" aria-label="Attendance account summary">
        <article className="aa-stat tone-teal">
          <span>Accounts</span>
          <strong>{totals?.total ?? 0}</strong>
          <small>Operators, devices and integrations</small>
        </article>
        <article className="aa-stat tone-green">
          <span>Active</span>
          <strong>{totals?.active ?? 0}</strong>
          <small>Credential accepted right now</small>
        </article>
        <article className="aa-stat tone-purple">
          <span>Devices & Integrations</span>
          <strong>{totals?.devices ?? 0}</strong>
          <small>Non-human credentials</small>
        </article>
        <article className="aa-stat tone-orange">
          <span>Expiring Soon</span>
          <strong>{totals?.expiringSoon ?? 0}</strong>
          <small>Inside the next 14 days</small>
        </article>
        <article className="aa-stat tone-slate">
          <span>Blocked</span>
          <strong>{totals?.blocked ?? 0}</strong>
          <small>No scope, or not activated</small>
        </article>
      </section>

      <section className="advanced-search aa-controls no-print">
        <div className="advanced-search-head">
          <h2><Search size={17} />Filter</h2>
          <span className="records-total">
            {filtered.length} of {accounts.length} account(s)
          </span>
        </div>
        <div className="records-filter-grid">
          <label>
            <span>Search</span>
            <input onChange={(e) => setFilter("search", e.target.value)} placeholder="Code, name, credential…" value={filters.search} />
          </label>
          <label>
            <span>Account Type</span>
            <select onChange={(e) => setFilter("accountType", e.target.value)} value={filters.accountType}>
              <option value="">All Types</option>
              {ACCOUNT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
          <label>
            <span>Status</span>
            <select onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
              <option value="">All Statuses</option>
              {[...ACCOUNT_STATUSES, "Expired"].map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </label>
          <label>
            <span>Campus Scope</span>
            <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">Any Campus</option>
              {(options?.campuses ?? []).map((campus) => <option key={campus} value={campus}>{campus}</option>)}
            </select>
          </label>
          <label>
            <span>Class Scope</span>
            <select onChange={(e) => setFilter("className", e.target.value)} value={filters.className}>
              <option value="">Any Class</option>
              {(options?.classes ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>
            <span>Department Scope</span>
            <select onChange={(e) => setFilter("department", e.target.value)} value={filters.department}>
              <option value="">Any Department</option>
              {(options?.departments ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="checkbox-field">
            <input checked={filters.readyOnly} onChange={(e) => setFilter("readyOnly", e.target.checked)} type="checkbox" />
            <span>Usable right now only</span>
          </label>
        </div>
      </section>

      {!canManage ? (
        <p className="form-hint">
          <Lock size={12} /> You can read this list, but creating and changing accounts is admin-only — an account mints credentials.
        </p>
      ) : null}

      <section className="records-table-card aa-card">
        <div className="promotion-table-head">
          <div>
            <h2>Attendance accounts</h2>
            <p>Select a row for scope, permissions and the full credential history.</p>
          </div>
        </div>

        {loading ? (
          <div className="aa-empty"><RefreshCw size={24} className="aa-spin" /><h3>Loading accounts…</h3></div>
        ) : filtered.length ? (
          <div className="aa-scroll">
            <table className="aa-table">
              <thead>
                <tr>
                  <th className="aa-caret" aria-label="Expand" />
                  <th>Code</th>
                  <th>Account</th>
                  <th>Type</th>
                  <th>Scope</th>
                  <th>Permissions</th>
                  <th>Credential</th>
                  <th>Expires</th>
                  <th>Last Used</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const days = daysUntilExpiry(row.expiresAt);
                  const open = expanded.has(row.id);
                  return (
                    <Fragment key={row.id}>
                      <tr className={`aa-row${open ? " is-open" : ""}`} onClick={() => void toggleRow(row.id)}>
                        <td className="aa-caret">{open ? "▾" : "▸"}</td>
                        <td className="aa-mono">{row.code}</td>
                        <td>
                          <div className="aa-holder">
                            <span className={`aa-avatar tone-${TYPE_TONE[row.accountType] ?? "teal"}`}>{row.name.slice(0, 2).toUpperCase()}</span>
                            <span>
                              <b>{row.name}</b>
                              <small>{row.contact || "No contact on file"}</small>
                            </span>
                          </div>
                        </td>
                        <td><span className={`aa-chip ${TYPE_TONE[row.accountType] ?? "muted"}`}>{row.accountType}</span></td>
                        <td className="aa-scope">{scopeSummary(row.scopes)}</td>
                        <td>
                          <span className="aa-perms">
                            {row.permissionLabels.length ? row.permissionLabels.join(" · ") : <i>None</i>}
                          </span>
                        </td>
                        <td className="aa-mono">••••{row.credentialHint}</td>
                        <td className={row.expiringSoon && row.status === "Active" ? "aa-warn" : ""}>
                          {row.expiresAt ? `${row.expiresAt}${days !== null ? ` (${days}d)` : ""}` : "No expiry"}
                        </td>
                        <td>{row.lastUsedAt || "Never"}</td>
                        <td>
                          <span className={`aa-chip ${STATUS_TONE[row.status] ?? "muted"}`}>{row.status}</span>
                        </td>
                      </tr>
                      {open ? (
                        <tr className="aa-detail-row" key={`${row.id}-detail`}>
                          <td colSpan={10}>
                            <div className="aa-detail">
                              <div className="aa-detail-main">
                                <section>
                                  <h4>Scope</h4>
                                  <div className="aa-scope-groups">
                                    {SCOPE_KINDS.map((kind) => (
                                      <div key={kind.key}>
                                        <span>{kind.label}</span>
                                        {row.scopes[kind.key].length ? (
                                          <p>{row.scopes[kind.key].join(", ")}</p>
                                        ) : (
                                          <p className="aa-none">None</p>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                  <p className="aa-verdict">
                                    {row.usability.usable ? <ShieldCheck size={13} /> : <AlertTriangle size={13} />}
                                    {row.usability.reason}
                                  </p>
                                </section>
                                <section>
                                  <h4>Granted — and nothing else</h4>
                                  <ul className="aa-granted">
                                    {PERMISSIONS.map((permission) => (
                                      <li className={row.permissions.includes(permission.key) ? "is-on" : ""} key={permission.key}>
                                        {row.permissions.includes(permission.key) ? <Check size={13} /> : <X size={13} />}
                                        <span><b>{permission.label}</b> — {permission.detail}</span>
                                      </li>
                                    ))}
                                  </ul>
                                  <ul className="aa-denied">
                                    {DENIED_CAPABILITIES.map((denied) => (
                                      <li key={denied.label}><Lock size={12} />{denied.label}</li>
                                    ))}
                                  </ul>
                                </section>
                                <section>
                                  <h4>Record</h4>
                                  <dl className="aa-facts">
                                    <div><dt>Credential</dt><dd className="aa-mono">••••{row.credentialHint}</dd></div>
                                    <div><dt>Issued</dt><dd>{row.credentialIssuedAt || "—"}</dd></div>
                                    <div><dt>Activated</dt><dd>{row.activatedAt || "Not yet"}</dd></div>
                                    <div><dt>Last used</dt><dd>{row.lastUsedAt || "Never"}{row.lastUsedFrom ? ` · ${row.lastUsedFrom}` : ""}</dd></div>
                                    <div><dt>Uses</dt><dd>{row.useCount}</dd></div>
                                    <div><dt>Created by</dt><dd>{row.createdBy || "—"}</dd></div>
                                    <div><dt>Created</dt><dd>{row.createdAt}</dd></div>
                                    {row.revokeReason ? <div><dt>Revoked because</dt><dd>{row.revokeReason}</dd></div> : null}
                                    {row.notes ? <div><dt>Notes</dt><dd>{row.notes}</dd></div> : null}
                                  </dl>
                                </section>
                              </div>

                              <div className="aa-detail-side">
                                <h4>History</h4>
                                <ol className="aa-log">
                                  {(logs[row.id] ?? []).map((entry, index) => (
                                    <li key={`${entry.at}-${index}`}>
                                      <span className="aa-log-dot" />
                                      <b>{entry.action}</b>
                                      {entry.detail ? <span>{entry.detail}</span> : null}
                                      <small>{entry.at} · {entry.actor}</small>
                                    </li>
                                  ))}
                                  {!logs[row.id] ? <li className="aa-none">Loading…</li> : null}
                                  {logs[row.id] && !logs[row.id].length ? <li className="aa-none">No history yet.</li> : null}
                                </ol>

                                {canManage && row.status !== "Revoked" ? (
                                  <div className="aa-actions no-print">
                                    {row.status === "Draft" ? (
                                      <button className="btn primary" onClick={() => void runAction("activate", row)} type="button">
                                        <Check size={14} />Activate
                                      </button>
                                    ) : null}
                                    {row.status === "Active" ? (
                                      <button className="btn secondary" onClick={() => openConfirm("suspend", row, "Suspend", "The credential stops working immediately and can be resumed later.")} type="button">
                                        Suspend
                                      </button>
                                    ) : null}
                                    {row.status === "Suspended" ? (
                                      <button className="btn secondary" onClick={() => void runAction("resume", row)} type="button">Resume</button>
                                    ) : null}
                                    <button className="btn secondary" onClick={() => openConfirm("rotate", row, "Rotate credential", "A replacement secret is issued and the current one stops working at once.")} type="button">
                                      <Key size={14} />Rotate
                                    </button>
                                    <button className="btn danger" onClick={() => openConfirm("revoke", row, "Revoke", "Permanent. The credential can never be used again and this code is never reused.")} type="button">
                                      Revoke
                                    </button>
                                  </div>
                                ) : null}
                                {row.status === "Revoked" ? (
                                  <p className="aa-callout aa-callout-bad">
                                    <AlertTriangle size={13} /> Revoked {row.revokedAt} — {row.revokeReason}. Issue a new account instead.
                                  </p>
                                ) : null}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="aa-empty">
            <Users size={26} />
            <h3>{accounts.length ? "No accounts match these filters" : "No attendance accounts yet"}</h3>
            <p>
              {accounts.length
                ? "Widen the scope, type or status filter."
                : "Create an operator for a gate clerk, a device for a scanner, or an integration for another system."}
            </p>
            {canManage && !accounts.length ? (
              <button className="btn primary" onClick={() => { setDraft(emptyDraft()); setFormError(""); setCreateOpen(true); }} type="button">
                <Plus size={15} />New Account
              </button>
            ) : null}
          </div>
        )}
      </section>

      {createOpen ? (
        <div className="xml-modal-backdrop" onClick={() => setCreateOpen(false)}>
          <div className="xml-modal form-modal aa-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="New attendance account">
            <div className="xml-modal-head">
              <div>
                <h2>New attendance account</h2>
                <p>Choose the account type, give it a scope, then grant what it may do inside that scope.</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setCreateOpen(false)} type="button"><X size={18} /></button>
            </div>

            <form className="student-form form-modal-body" id="aa-account-form" onSubmit={createAccount}>
              <div className="student-form-grid">
                <label><span>Account name *</span>
                  <input autoFocus onChange={(e) => setDraft((c) => ({ ...c, name: e.target.value }))} placeholder="Gate kiosk — North gate" value={draft.name} />
                </label>
                <label><span>Account type</span>
                  <select onChange={(e) => setDraft((c) => ({ ...c, accountType: e.target.value }))} value={draft.accountType}>
                    {ACCOUNT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                </label>
                <label><span>Contact / owner</span>
                  <input onChange={(e) => setDraft((c) => ({ ...c, contact: e.target.value }))} placeholder="0300… or the vendor" value={draft.contact} />
                </label>
                <label><span>Expires</span>
                  <select onChange={(e) => setDraft((c) => ({ ...c, expiryWindow: e.target.value }))} value={draft.expiryWindow}>
                    {EXPIRY_WINDOWS.map((window) => <option key={window.key} value={window.key}>{window.label}</option>)}
                  </select>
                </label>
              </div>

              <section className="student-form-section">
                <h3>Scope — who may be marked *</h3>
                <p className="aa-hint">Leave a group empty to keep it out of reach. Nothing selected means the account cannot mark anybody.</p>
                {SCOPE_KINDS.map((kind) => {
                  const values =
                    kind.key === "campus" ? options?.campuses ?? []
                      : kind.key === "class" ? options?.classes ?? []
                        : options?.departments ?? [];
                  return (
                    <div className="aa-picker" key={kind.key}>
                      <span>{kind.label}</span>
                      {values.length ? (
                        values.map((value) => (
                          <label className="checkbox-field" key={value}>
                            <input checked={draft.scopes[kind.key].includes(value)} onChange={() => toggleScope(kind.key, value)} type="checkbox" />
                            <span>{value}</span>
                          </label>
                        ))
                      ) : (
                        <p className="aa-none">No {kind.label.toLowerCase()} on file yet.</p>
                      )}
                    </div>
                  );
                })}
              </section>

              <section className="student-form-section">
                <h3>Permissions — the complete list</h3>
                <div className="aa-picker">
                  {PERMISSIONS.map((permission) => (
                    <label className="checkbox-field" key={permission.key}>
                      <input
                        checked={draft.permissions[permission.key]}
                        onChange={(e) => setDraft((c) => ({ ...c, permissions: { ...c.permissions, [permission.key]: e.target.checked } }))}
                        type="checkbox"
                      />
                      <span><b>{permission.label}</b> — {permission.detail}</span>
                    </label>
                  ))}
                </div>
                <ul className="aa-denied">
                  {DENIED_CAPABILITIES.map((denied) => (
                    <li key={denied.label}><Lock size={12} />{denied.label} — {denied.detail}</li>
                  ))}
                </ul>
              </section>

              <section className="student-form-section">
                <h3>Notes</h3>
                <textarea onChange={(e) => setDraft((c) => ({ ...c, notes: e.target.value }))} placeholder="Where the device sits, who renews it…" rows={2} value={draft.notes} />
              </section>

              {formError ? <div className="form-message error">{formError}</div> : null}
            </form>

            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" onClick={() => setCreateOpen(false)} type="button">Cancel</button>
              <button className="btn primary" disabled={saving} form="aa-account-form" type="submit">
                <Key size={15} />{saving ? "Creating…" : "Create & show credential"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirm ? (
        <div className="xml-modal-backdrop" onClick={() => setConfirm(null)}>
          <div className="xml-modal form-modal aa-modal aa-modal-narrow" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={confirm.label}>
            <div className="xml-modal-head">
              <div>
                <h2>{confirm.label} {confirm.account.code}</h2>
                <p>{confirm.hint}</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setConfirm(null)} type="button"><X size={18} /></button>
            </div>

            <div className="form-modal-body aa-confirm">
              <p className="aa-confirm-line"><b>{confirm.account.name}</b> · credential <span className="aa-mono">••••{confirm.account.credentialHint}</span></p>
              {confirm.action === "rotate" ? (
                <p className="aa-callout"><Key size={13} /> A replacement secret is issued once. Copy it before you close this.</p>
              ) : (
                <label>
                  <span>Reason *</span>
                  <input
                    list="aa-revoke-reasons"
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={confirm.action === "revoke" ? "Pick or type a reason…" : "Why is this being suspended?"}
                    value={reason}
                  />
                  <datalist id="aa-revoke-reasons">
                    {REVOKE_REASONS.map((item) => <option key={item} value={item} />)}
                  </datalist>
                </label>
              )}
            </div>

            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" onClick={() => setConfirm(null)} type="button">Cancel</button>
              <button
                className={confirm.action === "revoke" ? "btn danger" : "btn primary"}
                disabled={confirm.action !== "rotate" && !reason.trim()}
                onClick={() => void runAction(confirm.action, confirm.account, { reason: reason.trim() })}
                type="button"
              >
                {confirm.label}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}