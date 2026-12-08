"use client";

import type { ReactNode } from "react";
import { CheckCircle2, Search, Users, X } from "lucide-react";
import styles from "./staff-console.module.css";

/*
 * Shared building blocks for the Staff Management screens.
 *
 * They carry the same console language as Learning Management (ink-green hero
 * with artwork, policy channel strip, horizontal metric tiles, pill step rail
 * and white numbered panels) so Staff Management and LMS feel like one
 * product rather than two separate back offices.
 */

export const staffStyles = styles;

/* ------------------------------------------------------------------ head */

export function StaffHead({
  eyebrow,
  title,
  lead,
  actions,
  art,
}: {
  eyebrow: string;
  title: string;
  lead: string;
  actions?: ReactNode;
  art?: ReactNode;
}) {
  return (
    <header className={styles.head}>
      <div className={styles.heroCopy}>
        <p className={styles.eyebrow}>{eyebrow}</p>
        <h1>{title}</h1>
        <p className={styles.lead}>{lead}</p>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      <div className={styles.heroArt} aria-hidden="true">
        {art ?? (
          <>
            <div className={styles.artSheet}><Users size={30} strokeWidth={1.5} /><span /><span /><span /></div>
            <div className={styles.artBadge}><Users size={24} strokeWidth={1.8} /></div>
            <i className={styles.artDot} />
          </>
        )}
      </div>
    </header>
  );
}

/* --------------------------------------------------------------- channel */

export function StaffChannel({
  icon,
  title,
  children,
  tag,
  tagOn = true,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  tag?: string;
  tagOn?: boolean;
}) {
  return (
    <div className={styles.channel}>
      <span className={styles.channelIcon}>{icon}</span>
      <div>
        <b>{title}</b>
        <div>{children}</div>
      </div>
      {tag ? <span className={`${styles.channelTag} ${tagOn ? styles.channelTagOn : ""}`}>{tag}</span> : null}
    </div>
  );
}

/* --------------------------------------------------------------- metrics */

export type StaffMetric = {
  label: string;
  value: ReactNode;
  icon: ReactNode;
};

export function StaffMetrics({ metrics }: { metrics: StaffMetric[] }) {
  return (
    <div className={styles.metrics} aria-label="Summary">
      {metrics.map((metric) => (
        <div className={styles.metric} key={metric.label}>
          {metric.icon}
          <div>
            <strong>{metric.value ?? "—"}</strong>
            <span>{metric.label}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ rail */

export function StaffRail({
  steps,
  active,
  onSelect,
}: {
  steps: string[];
  active: number;
  /** When given, each step becomes a switch for its section. */
  onSelect?: (index: number) => void;
}) {
  return (
    <nav aria-label="Workflow">
      <ol className={styles.rail}>
        {steps.map((label, index) => (
          <li
            className={`${styles.railItem} ${index === active ? styles.railActive : index < active ? styles.railDone : ""}`}
            key={label}
          >
            {onSelect ? (
              <button className={styles.railBtn} onClick={() => onSelect(index)} type="button">
                <span className={styles.railDot}>{index < active ? "✓" : index + 1}</span>
                {label}
              </button>
            ) : (
              <>
                <span className={styles.railDot}>{index < active ? "✓" : index + 1}</span>
                {label}
              </>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/* ----------------------------------------------------------------- panel */

export function StaffPanel({
  step,
  title,
  subtitle,
  controls,
  children,
  className,
}: {
  step?: string;
  title: string;
  subtitle?: string;
  controls?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`${styles.panel} ${className ?? ""}`}>
      <div className={styles.panelHead}>
        <div className={styles.panelTitle}>
          {step ? <span className={styles.step}>{step}</span> : null}
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
        </div>
        {controls ? <div className={styles.controls}>{controls}</div> : null}
      </div>
      {children}
    </section>
  );
}

/* -------------------------------------------------------------- controls */

export function StaffSearch({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label?: string;
}) {
  return (
    <label className={styles.search}>
      <Search size={14} />
      <input
        aria-label={label ?? placeholder}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type="search"
        value={value}
      />
    </label>
  );
}

export function StaffMiniBtn({
  children,
  onClick,
  on = false,
  disabled,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  on?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      className={`${styles.miniBtn} ${on ? styles.miniBtnOn : ""}`}
      disabled={disabled}
      onClick={onClick}
      type={type}
    >
      {children}
    </button>
  );
}

/* ----------------------------------------------------------------- toast */

export function StaffToast({
  tone,
  children,
  onDismiss,
}: {
  tone: "ok" | "bad";
  children: ReactNode;
  onDismiss: () => void;
}) {
  return (
    <div className={`${styles.toast} ${tone === "bad" ? styles.toastBad : ""}`} role="status">
      <span>{tone === "bad" ? <X size={14} /> : <CheckCircle2 size={14} />} {children}</span>
      <button aria-label="Dismiss" className={styles.toastX} onClick={onDismiss} type="button">×</button>
    </div>
  );
}

/* ------------------------------------------------------------ staff card */

export function StaffCard({
  name,
  code,
  role,
  photo,
  status,
  statusTone = "slate",
  children,
  footer,
  onClick,
  selected,
}: {
  name: string;
  code: string;
  role?: ReactNode;
  photo?: string | null;
  status?: string;
  statusTone?: "slate" | "green" | "amber" | "blue" | "rose" | "violet";
  children?: ReactNode;
  footer?: ReactNode;
  onClick?: () => void;
  selected?: boolean;
}) {
  const pillClass = {
    slate: styles.pill,
    green: `${styles.pill} ${styles.pillGreen}`,
    amber: `${styles.pill} ${styles.pillAmber}`,
    blue: `${styles.pill} ${styles.pillBlue}`,
    rose: `${styles.pill} ${styles.pillRose}`,
    violet: `${styles.pill} ${styles.pillViolet}`,
  }[statusTone];

  return (
    <article
      className={`${styles.staffCard} ${selected ? styles.staffCardOn : ""}`}
      onClick={onClick}
      style={onClick ? { cursor: "pointer" } : undefined}
    >
      <div className={styles.staffCardTop}>
        <span className={styles.staffAvatar}>
          <SmartPhoto name={name} photo={photo} />
        </span>
        <span className={styles.staffIdentity}>
          <span className={styles.staffName}>{name}</span>
          <span className={styles.staffCode}>{code}</span>
        </span>
      </div>
      {role ? <p className={styles.staffRole}>{role}</p> : null}
      {children}
      {(status || footer) ? (
        <div className={styles.staffFooter}>
          {status ? <span className={pillClass}>{status}</span> : <span />}
          {footer}
        </div>
      ) : null}
    </article>
  );
}

/**
 * Renders a photo and falls back to initials when the stored reference cannot
 * be loaded (legacy rows still point at bare file names).
 */
export function SmartPhoto({ photo, name }: { photo?: string | null; name: string }) {
  if (!photo) return <>{initials(name)}</>;
  return <img alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} src={photo} />;
}

export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

/* -------------------------------------------------------------- split bar */

const BAR_COLORS = ["#128c4b", "#47c7a2", "#6b3fa0", "#e0a33a", "#d4453e", "#3c51a0", "#0e7490", "#b42318"];

/** Head-count breakdown drawn as a stacked bar with a legend. */
export function StaffSplitBar({ rows, label }: { rows: { name: string; count: number }[]; label?: string }) {
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (!total) return null;
  return (
    <div>
      {label ? <p className={styles.fieldHint} style={{ margin: "0 0 8px" }}>{label}</p> : null}
      <div className={styles.splitTrack}>
        {rows.map((row, index) => (
          <span
            className={styles.splitSeg}
            key={row.name}
            style={{ background: BAR_COLORS[index % BAR_COLORS.length], width: `${(row.count / total) * 100}%` }}
            title={`${row.name}: ${row.count}`}
          />
        ))}
      </div>
      <div className={styles.splitLegend}>
        {rows.map((row, index) => (
          <span key={row.name}>
            <i style={{ background: BAR_COLORS[index % BAR_COLORS.length] }} />
            {row.name}
            <b>{row.count}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- list rows */

export function StaffListRow({
  title,
  meta,
  trailing,
  leading,
}: {
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  leading?: ReactNode;
}) {
  return (
    <div className={styles.listRow}>
      {leading}
      <div className={styles.listRowBody}>
        <strong>{title}</strong>
        {meta ? <small>{meta}</small> : null}
      </div>
      {trailing}
    </div>
  );
}
