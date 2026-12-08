"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { CheckCircle2, Info } from "lucide-react";
import styles from "./student-management.module.css";

/**
 * Shared building blocks for the Student Management screens.
 *
 * They carry the same visual language as Exam Management > Send Marks To
 * Parents (Final Result) — an aurora hero, glass metric cards, a step rail
 * and numbered panels — so the whole Student Management section reads as one
 * console instead of five separate screens.
 */

export type Metric = {
  label: string;
  value: ReactNode;
  detail?: string;
  tone?: "teal" | "blue" | "green" | "amber" | "rose" | "violet";
  icon?: ReactNode;
};

const toneClass: Record<NonNullable<Metric["tone"]>, string> = {
  teal: styles.metricIcon,
  blue: styles.metricIconBlue,
  green: styles.metricIconGreen,
  amber: styles.metricIconAmber,
  rose: styles.metricIconRose,
  violet: styles.metricIconViolet,
};

export function StudentHero({
  eyebrow,
  title,
  lead,
  actions,
  footer,
}: {
  eyebrow: string;
  title: string;
  lead: string;
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <header className={`${styles.hero} sm-hero`}>
      <span className={`${styles.blob} ${styles.blobA}`} />
      <span className={`${styles.blob} ${styles.blobB}`} />
      <div className={styles.heroTop}>
        <div>
          <p className={styles.eyebrow}>{eyebrow}</p>
          <h1 className={styles.heroTitle}>{title}</h1>
          <p className={styles.heroLead}>{lead}</p>
        </div>
        {actions ? <div className={styles.heroActions}>{actions}</div> : null}
      </div>
      {footer}
    </header>
  );
}

export function MetricStrip({ metrics }: { metrics: Metric[] }) {
  return (
    <div className={`${styles.metrics} sm-metrics`}>
      {metrics.map((metric) => (
        <div className={styles.metric} key={metric.label}>
          {metric.icon ? <span className={toneClass[metric.tone ?? "teal"]}>{metric.icon}</span> : null}
          <span className={styles.metricText}>
            <span>{metric.label}</span>
            <strong>{metric.value}</strong>
            {metric.detail ? <small>{metric.detail}</small> : null}
          </span>
        </div>
      ))}
    </div>
  );
}

export function StepRail({ steps, active }: { steps: string[]; active: number }) {
  return (
    <ol className={`${styles.rail} sm-rail`}>
      {steps.map((label, index) => (
        <li
          className={`${styles.railItem} ${index === active ? styles.railActive : index < active ? styles.railDone : ""}`}
          key={label}
        >
          <span className={styles.railDot}>{index < active ? "✓" : index + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

export function Panel({
  step,
  title,
  subtitle,
  aside,
  flush,
  className,
  headClassName,
  children,
}: {
  step?: string;
  title: string;
  subtitle?: string;
  aside?: ReactNode;
  flush?: boolean;
  /** Extra class names, used by print styles that target a specific panel. */
  className?: string;
  /** Extra class names for the panel header, e.g. "no-print". */
  headClassName?: string;
  children: ReactNode;
}) {
  return (
    <section className={`${styles.panel} ${flush ? styles.panelFlush : ""} ${className ?? ""}`}>
      <div className={`${styles.panelHead} ${headClassName ?? ""}`}>
        <div className={styles.panelTitle}>
          {step ? <span className={styles.stepBadge}>{step}</span> : null}
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
        </div>
        {aside ? <div className={styles.chipRow}>{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function Chip({
  label,
  value,
  tone = "slate",
}: {
  label: string;
  value: ReactNode;
  tone?: "slate" | "teal" | "green" | "amber" | "rose";
}) {
  const toneClass = {
    slate: styles.chipSlate,
    teal: styles.chipTeal,
    green: styles.chipGreen,
    amber: styles.chipAmber,
    rose: styles.chipRose,
  }[tone];
  return (
    <span className={`${styles.chip} ${toneClass}`}>
      {label}
      <b>{value}</b>
    </span>
  );
}

export function FilterButton({
  active,
  children,
  ...rest
}: {
  active?: boolean;
  children: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`${styles.filterBtn} ${active ? styles.filterBtnOn : ""}`} type="button" {...rest}>
      {children}
    </button>
  );
}

export function SearchBox({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <label className={styles.search}>
      <SearchIcon />
      <input
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type="search"
        value={value}
      />
    </label>
  );
}

function SearchIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="15" viewBox="0 0 24 24" width="15">
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
      <path d="m20 20-3.2-3.2" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
    </svg>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className={styles.notice}>
      <Info size={17} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function Toast({
  text,
  tone = "ok",
  onDismiss,
}: {
  text: string;
  tone?: "ok" | "bad";
  onDismiss: () => void;
}) {
  return (
    <div className={`${styles.toast} ${tone === "bad" ? styles.toastBad : ""}`} role="status">
      <span>
        {tone === "bad" ? <Info size={15} /> : <CheckCircle2 size={15} />} {text}
      </span>
      <button className={styles.toastX} onClick={onDismiss} type="button" aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className={styles.empty}>{children}</p>;
}

/* --------------------------------------------------------- view switcher */

export function ViewToggle<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon?: ReactNode }[];
}) {
  return (
    <div className={styles.viewToggle} role="group" aria-label="Change view">
      {options.map((option) => (
        <button
          aria-pressed={value === option.value}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------- smart photo */

/**
 * Renders a student/staff photo and falls back to initials when the stored
 * reference cannot be loaded (legacy rows still point at bare file names).
 */
export function SmartPhoto({
  photo,
  name,
  imgClassName,
}: {
  photo?: string | null;
  name: string;
  imgClassName?: string;
}) {
  // Tracking the failed source (instead of a boolean) resets automatically when
  // the photo prop changes, so no effect is needed to clear the fallback.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!photo || failedSrc === photo) return <>{initials(name)}</>;
  return <img alt="" className={imgClassName} onError={() => setFailedSrc(photo)} src={photo} />;
}

/* ----------------------------------------------------------- person card */

export function PersonCard({
  photo,
  name,
  code,
  meta,
  status,
  selected,
  onToggle,
  action,
  footer,
}: {
  photo?: string | null;
  name: string;
  code: string;
  meta?: ReactNode;
  status?: { label: string; tone?: "green" | "rose" | "slate" | "amber" | "teal" };
  selected?: boolean;
  onToggle?: () => void;
  action?: ReactNode;
  footer?: ReactNode;
}) {
  const toneClass = {
    green: styles.tagGreen,
    rose: styles.tagRose,
    slate: styles.tagSlate,
    amber: styles.tagAmber,
    teal: styles.tagTeal,
  }[status?.tone ?? "slate"];
  return (
    <article className={`${styles.personCard} ${selected ? styles.personCardOn : ""}`}>
      {onToggle ? (
        <button
          aria-label={`${selected ? "Deselect" : "Select"} ${name}`}
          aria-pressed={selected}
          className={`${styles.pickBadge} ${selected ? styles.pickBadgeOn : ""}`}
          onClick={onToggle}
          type="button"
        >
          <CheckIcon />
        </button>
      ) : null}
      <div className={styles.personCardTop}>
        <span className={styles.personPhoto}>
          <SmartPhoto name={name} photo={photo} />
        </span>
        <span className={styles.personBody}>
          <span className={styles.personName}>{name}</span>
          <span className={styles.personCode}>{code}</span>
          {meta ? <span className={styles.personMeta}>{meta}</span> : null}
        </span>
      </div>
      <div className={styles.personCardFoot}>
        {status ? <span className={`${styles.tag} ${toneClass}`}>{status.label}</span> : <span />}
        {action}
      </div>
      {footer}
    </article>
  );
}

function CheckIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="13" viewBox="0 0 24 24" width="13">
      <path d="m4 12.5 5 5L20 6.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.2" />
    </svg>
  );
}

/* --------------------------------------------------- class distribution bar */

const BAR_COLORS = ["#0d9488", "#22d3ee", "#7c5cff", "#f59e0b", "#f43f5e", "#10b981", "#3b82f6", "#e11d48"];

export function SplitBar({ rows, label }: { rows: { name: string; count: number }[]; label?: string }) {
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (!total) return null;
  return (
    <div className={styles.distribution}>
      {label ? <div className={styles.spreadHead}><span>{label}</span><small>{total} total</small></div> : null}
      <div className={styles.distributionTrack}>
        {rows.map((row, index) => (
          <span
            className={styles.distributionSeg}
            key={row.name}
            style={{ background: BAR_COLORS[index % BAR_COLORS.length], width: `${(row.count / total) * 100}%` }}
            title={`${row.name}: ${row.count}`}
          />
        ))}
      </div>
      <div className={styles.distributionLegend}>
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

/** Backwards-compatible alias for the class spread bar. */
export const ClassDistribution = SplitBar;

/* --------------------------------------------------------- hero ribbon */

export function RosterRibbon({
  people,
  caption,
}: {
  people: { name: string; photo?: string | null }[];
  caption: string;
}) {
  if (!people.length) return null;
  return (
    <div className={styles.heroRoster}>
      <span className={styles.ribbonAvatars}>
        {people.slice(0, 7).map((person, index) => (
          <span key={`${person.name}-${index}`} title={person.name}>
            <SmartPhoto name={person.name} photo={person.photo} />
          </span>
        ))}
      </span>
      <span className={styles.ribbonCopy}>
        <strong>{caption}</strong>
        <small>Live from the school register</small>
      </span>
    </div>
  );
}

/** Initials for the avatar chip used by the person card grid. */
export function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "?"
  );
}

export { styles as studentStyles };
