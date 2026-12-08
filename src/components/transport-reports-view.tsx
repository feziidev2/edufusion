"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bus,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Download,
  History,
  MapPin,
  Printer,
  RefreshCw,
  Route as RouteIcon,
  Users,
  Wallet,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./transport-reports-view.module.css";

/**
 * Transport Reports (PRD module 40).
 *
 * Roster, finance and assignment history on top of /api/transport/reports.
 * The finance block reconciles what a route *should* bill for the month
 * against the transport charges actually on file — the gap is shown, never
 * hidden. Driver/vehicle documents are not in the schema and the page says so.
 */

const ENDPOINT = "/api/transport/reports";

type Rider = {
  riderId: string;
  riderName: string;
  nationalId: string;
  className: string;
  sectionName: string;
  direction: string;
  effectiveFrom: string;
  effectiveTo: string;
  stopName: string;
};

type Charge = {
  riderName: string;
  riderId: string;
  amount: number;
  invoiceNo: string;
  invoiceStatus: string;
  paid: number;
};

type Section = {
  route: {
    id: number;
    campus: string;
    name: string;
    code: string;
    vehicleNo: string;
    monthlyFee: number;
    status: string;
    stopCount: number;
  };
  riders: Rider[];
  finance: { expected: number; billed: number; collected: number; gap: number; charges: Charge[] };
};

type HistoryRow = {
  id: number;
  riderId: string;
  riderName: string;
  nationalId: string;
  campus: string;
  routeName: string;
  routeCode: string;
  stopName: string;
  direction: string;
  status: string;
  effectiveFrom: string;
  effectiveTo: string;
  notes: string;
};

type Payload = {
  month: string;
  sections: Section[];
  history: HistoryRow[];
  documents: { available: boolean; note: string };
};

type Toast = { text: string; tone: "ok" | "bad" };

function formatMoney(value: number) {
  return value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/** CSV cell escaping so commas or quotes in a name cannot break the columns. */
const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function TransportReportsView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [routeId, setRouteId] = useState("0");
  const [data, setData] = useState<Payload | null>(null);
  const [routes, setRoutes] = useState<{ id: number; name: string; code: string; campus: string }[]>([]);
  const [busy, setBusy] = useState<string | null>("load");
  const [error, setError] = useState("");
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
      const params = new URLSearchParams({ month });
      if (routeId !== "0") params.set("routeId", routeId);
      if (campus) params.set("campus", campus);
      const payload = (await apiGet(`${ENDPOINT}?${params}`)) as Payload;
      setData(payload);
      // Route filter options come from the sections themselves.
      // (The list endpoint lives on /api/transport/setup; this keeps the report self-contained.)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transport reports could not be loaded.");
    } finally {
      setBusy(null);
    }
  }, [campus, month, routeId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Route picker: load from the management endpoint's list mode.
  useEffect(() => {
    void (async () => {
      try {
        const query = campus ? `?list=1&campus=${encodeURIComponent(campus)}` : "?list=1";
        const response = await fetch(`/api/transport/setup${query}`);
        if (!response.ok) return;
        const payload = (await response.json()) as { routes?: { id: number; name: string; code: string; campus: string }[] };
        setRoutes(payload.routes ?? []);
      } catch {
        setRoutes([]);
      }
    })();
  }, [campus]);

  const sections = data?.sections ?? [];
  const totals = useMemo(() => {
    const expected = sections.reduce((sum, section) => sum + section.finance.expected, 0);
    const billed = sections.reduce((sum, section) => sum + section.finance.billed, 0);
    const collected = sections.reduce((sum, section) => sum + section.finance.collected, 0);
    const riders = sections.reduce((sum, section) => sum + section.riders.length, 0);
    return { expected, billed, collected, riders, gap: expected - billed };
  }, [sections]);

  const metrics = [
    { label: "Riding in month", value: totals.riders || 0, icon: Users },
    { label: "Expected for month", value: formatMoney(totals.expected), icon: Wallet },
    { label: "Billed on record", value: formatMoney(totals.billed), icon: ClipboardList },
    { label: "Collected", value: formatMoney(totals.collected), icon: CheckCircle2 },
  ];

  const exportCsv = () => {
    if (!data) return;
    const header = ["Route code", "Route", "Vehicle", "Rider", "Rider ID", "Stop", "Trip", "Effective from", "Effective to", "Invoice", "Invoice status", "Amount billed", "Paid"];
    const rows: (string | number)[][] = [];
    for (const section of data.sections) {
      if (!section.riders.length) {
        rows.push([section.route.code, section.route.name, section.route.vehicleNo, "—", "—", "—", "—", "—", "—", "—", "—", 0, 0]);
      }
      for (const rider of section.riders) {
        const charge = section.finance.charges.find((c) => c.riderId === rider.riderId);
        rows.push([
          section.route.code, section.route.name, section.route.vehicleNo,
          rider.riderName, rider.riderId, rider.stopName || "—", rider.direction,
          rider.effectiveFrom, rider.effectiveTo || "open",
          charge?.invoiceNo || "—", charge?.invoiceStatus || "not billed",
          charge?.amount ?? 0, charge?.paid ?? 0,
        ]);
      }
    }
    downloadFile(
      `transport-report-${data.month}.csv`,
      "text/csv;charset=utf-8",
      `\uFEFF${[header.join(","), ...rows.map((row) => row.map(csvCell).join(","))].join("\n")}`,
    );
    notify("Report exported as CSV.");
  };

  const printRoster = () => {
    if (!data) return;
    notify("Use the browser print dialog to print the roster.");
    window.print();
  };

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Bus size={17} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>
            Roster, finance and assignment history for a billing month. The gap between what a route should
            bill and what is on record is shown, never hidden.
          </p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={busy !== null} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <button className={base.secondary} disabled={!data} onClick={exportCsv} type="button">
              <Download size={15} /> Export CSV
            </button>
            <button className={base.primary} disabled={!data} onClick={printRoster} type="button">
              <Printer size={15} /> Print roster
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><Bus size={44} /></div><span><ClipboardList size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={tabulation.metrics} aria-label="Report summary">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value ?? "—"}</strong></div>
          </div>
        ))}
      </div>

      <section className={styles.panel} id="report-filters">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Report filters</h2>
              <p>{campus || "All campuses"} · billing month drives the finance numbers</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={local.filterField}>
              <CalendarClock size={14} />
              <input
                aria-label="Billing month"
                onChange={(event) => setMonth(event.target.value)}
                type="month"
                value={month}
              />
            </label>
            <label className={local.filterField}>
              <RouteIcon size={14} />
              <select
                aria-label="Route filter"
                onChange={(event) => setRouteId(event.target.value)}
                value={routeId}
              >
                <option value="0">All routes</option>
                {routes.map((route) => (
                  <option key={route.id} value={route.id}>
                    {route.code} · {route.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </section>

      {!sections.length && busy !== "load" ? (
        <p className={styles.empty}>
          No transport data for these filters. Adjust the campus switcher, month or route.
        </p>
      ) : null}

      {sections.map((section, index) => (
        <section className={styles.panel} key={section.route.id}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>{String(index + 2).padStart(2, "0")}</span>
              <div>
                <h2>{section.route.code} · {section.route.name}</h2>
                <p>
                  {section.route.campus} · {section.route.vehicleNo || "no vehicle on file"} ·{" "}
                  {section.route.monthlyFee.toLocaleString()} / rider / month
                </p>
              </div>
            </div>
            <div className={local.tags}>
              <span className={`${styles.tag} ${styles.tagSlate}`}><Users size={12} /> {section.riders.length} riding</span>
              <span className={styles.tag}><MapPin size={12} /> {section.route.stopCount} stops</span>
            </div>
          </div>

          <div className={local.financeRow}>
            <div className={`${local.financeCard} ${section.finance.gap !== 0 ? local.financeGap : ""}`}>
              <small>Expected</small>
              <strong>{formatMoney(section.finance.expected)}</strong>
              <em>{section.riders.length} × {formatMoney(section.route.monthlyFee)}</em>
            </div>
            <div className={local.financeCard}>
              <small>Billed</small>
              <strong>{formatMoney(section.finance.billed)}</strong>
              <em>{section.finance.charges.length} charge(s) on record</em>
            </div>
            <div className={local.financeCard}>
              <small>Collected</small>
              <strong>{formatMoney(section.finance.collected)}</strong>
              <em>paid across those invoices</em>
            </div>
            <div className={`${local.financeCard} ${section.finance.gap !== 0 ? local.financeGap : ""}`}>
              <small>Gap</small>
              <strong>{section.finance.gap > 0 ? "+" : ""}{formatMoney(section.finance.gap)}</strong>
              <em>{section.finance.gap > 0 ? "not billed yet" : "billed above expectation"}</em>
            </div>
          </div>

          {section.riders.length ? (
            <div className={local.tableWrap}>
              <table className={local.table}>
                <thead>
                  <tr>
                    <th>Rider</th><th>Class</th><th>Stop</th><th>Trip</th><th>Effective</th><th>Billed</th><th>Invoice</th>
                  </tr>
                </thead>
                <tbody>
                  {section.riders.map((rider) => {
                    const charge = section.finance.charges.find((c) => c.riderId === rider.riderId);
                    return (
                      <tr key={rider.riderId}>
                        <td>
                          <b>{rider.riderName}</b>
                          <small>{rider.nationalId ? `Standalone · ${rider.nationalId}` : rider.riderId}</small>
                        </td>
                        <td>{rider.className ? `${rider.className}${rider.sectionName ? ` ${rider.sectionName}` : ""}` : "—"}</td>
                        <td>{rider.stopName || "—"}</td>
                        <td>{rider.direction}</td>
                        <td>{rider.effectiveFrom} → {rider.effectiveTo || "open"}</td>
                        <td>{charge ? `${formatMoney(charge.amount)} · ${charge.invoiceStatus}` : <span className={local.unbilled}>not billed</span>}</td>
                        <td>{charge?.invoiceNo || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={styles.empty}>No riders on this route for {data?.month}.</p>
          )}
        </section>
      ))}

      <section className={styles.panel} id="assignment-history">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>{String(sections.length + 2).padStart(2, "0")}</span>
            <div>
              <h2>Assignment history</h2>
              <p>Every assignment including ended and cancelled, for the filtered routes</p>
            </div>
          </div>
          <div className={local.tags}>
            <span className={`${styles.tag} ${styles.tagSlate}`}><History size={12} /> {data?.history.length ?? 0} record(s)</span>
          </div>
        </div>

        {!data?.history.length ? (
          <p className={styles.empty}>{busy === "load" ? "Loading history…" : "No assignment history for these filters."}</p>
        ) : (
          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead>
                <tr><th>Rider</th><th>Route / stop</th><th>Trip</th><th>Effective</th><th>Status</th><th>Note</th></tr>
              </thead>
              <tbody>
                {data.history.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <b>{row.riderName}</b>
                      <small>{row.nationalId ? `Standalone · ${row.nationalId}` : row.riderId}</small>
                    </td>
                    <td>{row.routeCode} · {row.routeName}<br /><small>{row.stopName || "no stop"}</small></td>
                    <td>{row.direction}</td>
                    <td>{row.effectiveFrom} → {row.effectiveTo || "open"}</td>
                    <td>
                      <span className={`${styles.tag} ${row.status === "Active" ? styles.tagGreen : row.status === "Cancelled" ? styles.tagRed : styles.tagSlate}`}>
                        {row.status}
                      </span>
                    </td>
                    <td>{row.notes || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {data?.documents ? (
        <div className={local.docNote}>
          <AlertTriangle size={15} />
          <span>{data.documents.note}</span>
        </div>
      ) : null}
    </section>
  );
}

/** Small fetch wrapper so the report error message reaches the banner. */
async function apiGet(url: string) {
  const response = await fetch(url);
  const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(raw.error ?? "Transport reports could not be loaded."));
  return raw;
}
