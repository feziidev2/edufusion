"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Ban,
  CalendarRange,
  CheckCircle2,
  Fingerprint,
  KeyRound,
  Lock,
  MonitorSmartphone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./login-logs-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type LoginEvent = {
  id: number; userId: number; userEmail: string; userName: string; event: string; ip: string; userAgent: string; result: string; detail: string; createdAt: string;
};

function formatStamp(raw: string) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString(undefined, { day: "2-digit", month: "short" }) + ", " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function initials(name: string, email: string, userId: number) {
  const source = name || email || "";
  const parts = source.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("");
  return parts || `#${userId}`;
}

export default function LoginLogsView({ page }: { page: PageSpec }) {
  const [events, setEvents] = useState<LoginEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [userId, setUserId] = useState("");
  const [event, setEvent] = useState("");
  const [result, setResult] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 10000); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (userId.trim()) params.set("user_id", userId.trim());
      if (event) params.set("event", event);
      if (result) params.set("result", result);
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const qs = params.toString();
      const res = await fetch(`/api/login-logs${qs ? `?${qs}` : ""}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Login logs could not be loaded.");
      const d = payload as { events: LoginEvent[] };
      setEvents(d.events);
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Login logs could not be loaded."); }
    finally { setLoading(false); }
  }, [userId, event, result, from, to]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>, id: number) => {
    setActingId(id);
    setError("");
    try {
      const res = await fetch("/api/login-logs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify(String((payload as { message?: string }).message || "Done."));
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Action failed."); }
    finally { setActingId(null); }
  };

  const clearFilters = () => { setUserId(""); setEvent(""); setResult(""); setFrom(""); setTo(""); };
  const hasFilters = Boolean(userId.trim() || event || result || from || to);

  const stats = useMemo(() => {
    const suspicious = events.filter((e) => e.result === "suspicious").length;
    const failures = events.filter((e) => e.result === "failure").length;
    const successes = events.filter((e) => e.result === "success").length;
    const users = new Set(events.map((e) => e.userId)).size;
    return { suspicious, failures, successes, users };
  }, [events]);

  const metrics = [
    { label: "Events in view", value: String(events.length), icon: Activity },
    { label: "Successful logins", value: String(stats.successes), icon: CheckCircle2 },
    { label: "Failures", value: String(stats.failures), icon: ShieldX },
    { label: "Suspicious", value: String(stats.suspicious), icon: ShieldAlert },
  ];

  const pillClass = (r: string) =>
    r === "success" ? styles.pillSuccess
      : r === "failure" ? styles.pillFailure
        : r === "suspicious" ? styles.pillSuspicious
          : r === "locked" ? styles.pillLocked
            : styles.pillOther;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Fingerprint size={17} /> {page.module}</p>
          <h1>Login logs &amp; session safety</h1>
          <p>
            Audit every login, logout, revocation and lock event — filter by user, event, result and date, then revoke
            suspicious sessions or lock accounts. Passwords and tokens are never logged.
          </p>
          <div className={base.heroActions}>
            <a className={`${tabulation.heroLink} ${styles.heroLinkFix}`} href="#lg-events">Inspect events <Activity size={15} /></a>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={15} />
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div><Fingerprint size={44} /></div>
          <span><ShieldCheck size={25} /></span>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Audit totals">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value}</strong></div>
          </div>
        ))}
      </div>

      <div className={styles.statusRow} style={{ borderRadius: 12 }}>
        <ShieldCheck size={19} />
        <span className={styles.statusText}>
          <b>Security audit trail.</b> Login/logout/revocation events only — passwords and tokens are never recorded.
          Suspicious sessions can be revoked (forces re-authentication) or accounts locked; exports stay authorized and
          retained per school policy.
        </span>
        <span className={`${styles.tag} ${stats.suspicious ? styles.tagRed : styles.tagGreen}`}>
          {loading ? "Checking…" : stats.suspicious ? `${stats.suspicious} suspicious event(s)` : "No suspicious activity in view"}
        </span>
      </div>

      {error ? (
        <div className={styles.notice} role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      ) : null}

      {toast ? (
        <div className={styles.toast} role="status">
          <span>{toast}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}

      {/* ------------------------------------------------------ filters */}
      <div className={styles.panel} id="lg-filters">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Filters</h2>
              <p>Applied live as you change them — combine user, event, result and date range.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagSlate}`}><KeyRound size={12} /> user id</span>
            <span className={`${styles.tag} ${styles.tagSlate}`}><Activity size={12} /> event</span>
            <span className={`${styles.tag} ${styles.tagSlate}`}><CalendarRange size={12} /> date range</span>
          </div>
        </div>
        <div className={styles.controls}>
          <label className={styles.search}>
            <KeyRound size={14} />
            <input onChange={(e) => setUserId(e.target.value)} placeholder="User id" value={userId} />
          </label>
          <label className={styles.search}>
            <Activity size={14} />
            <select onChange={(e) => setEvent(e.target.value)} value={event}>
              <option value="">All events</option>
              <option value="login">Login</option>
              <option value="logout">Logout</option>
              <option value="session_revoke">Session revoke</option>
              <option value="lock">Lock</option>
            </select>
          </label>
          <label className={styles.search}>
            <ShieldCheck size={14} />
            <select onChange={(e) => setResult(e.target.value)} value={result}>
              <option value="">All results</option>
              <option value="success">Success</option>
              <option value="failure">Failure</option>
              <option value="suspicious">Suspicious</option>
              <option value="locked">Locked</option>
            </select>
          </label>
          <label className={styles.search}>
            <CalendarRange size={14} />
            <input aria-label="From date" onChange={(e) => setFrom(e.target.value)} type="date" value={from} />
          </label>
          <label className={styles.search}>
            <CalendarRange size={14} />
            <input aria-label="To date" onChange={(e) => setTo(e.target.value)} type="date" value={to} />
          </label>
          {hasFilters ? (
            <button className={styles.miniBtn} onClick={clearFilters} type="button"><X size={11} /> Clear filters</button>
          ) : null}
        </div>
      </div>

      {/* ------------------------------------------------------- events */}
      <div className={styles.panel} id="lg-events">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Events</h2>
              <p>Newest first — revoke suspicious sessions or lock accounts from the row.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagSlate}`}><MonitorSmartphone size={12} /> {stats.users} user(s) in view</span>
          </div>
        </div>
        {events.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>When</th><th>User</th><th>Event</th><th>IP / device</th><th>Result</th><th>Detail</th><th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {events.map((e) => {
                  const tone = e.result === "suspicious" ? styles.avaSuspicious : e.result === "failure" ? styles.avaFailure : undefined;
                  return (
                    <tr className={e.result === "suspicious" ? styles.suspiciousRow : e.result === "failure" ? styles.failureRow : undefined} key={e.id}>
                      <td className={styles.timeCell}>
                        {formatStamp(e.createdAt)}
                        <small>#{e.id}</small>
                      </td>
                      <td>
                        <div className={styles.userCell}>
                          <span className={`${styles.ava} ${tone || ""}`}>{initials(e.userName, e.userEmail, e.userId)}</span>
                          <span>
                            <b>{e.userEmail || `User #${e.userId}`}</b>
                            {e.userName ? <small>{e.userName}</small> : <small>user #{e.userId}</small>}
                          </span>
                        </div>
                      </td>
                      <td><span className={styles.eventChip}>{e.event}</span></td>
                      <td className={styles.ipCell}>
                        {e.ip || "—"}
                        {e.userAgent ? <small title={e.userAgent}>{e.userAgent}</small> : null}
                      </td>
                      <td><span className={`${styles.pill} ${pillClass(e.result)}`}>{e.result}</span></td>
                      <td><span className={styles.detailCell}>{e.detail || "—"}</span></td>
                      <td>
                        <div className={styles.rowActions}>
                          {e.result === "suspicious" ? (
                            <button
                              className={styles.miniBtn}
                              disabled={actingId === e.id}
                              onClick={() => void act({ kind: "revoke", userId: e.userId, reason: e.detail || "Suspicious activity" }, e.id)}
                              type="button"
                            >
                              <Ban className={actingId === e.id ? styles.spin : undefined} size={11} />
                              {actingId === e.id ? "Revoking…" : "Revoke session"}
                            </button>
                          ) : null}
                          <button
                            className={`${styles.miniBtn} ${styles.miniBtnDanger}`}
                            disabled={actingId === e.id}
                            onClick={() => void act({ kind: "lock", userId: e.userId, minutes: 60 }, e.id)}
                            type="button"
                          >
                            <Lock size={11} />
                            Lock account
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.empty}>
            <Activity size={22} />
            <div>
              <b>{loading ? "Loading events…" : hasFilters ? "No events match these filters" : "No login events recorded yet"}</b>
              <p>{hasFilters ? "Clear a filter to widen the view." : "Sign-ins will be audited here automatically."}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
