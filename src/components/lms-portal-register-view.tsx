"use client";

import {
  AlertTriangle, CheckCircle2, KeyRound, Link2, Lock, RefreshCw, Search, ShieldCheck, Unlock, UserRound,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { PageSpec } from "@/lib/data";
import styles from "./lms-portal-register-view.module.css";
import wa from "./exam-marksheets-wa-view.module.css";

/**
 * Student Portal Register.
 *
 * The staff side of the student portal: who may use it, what their PIN is,
 * and whether the door is open. Nobody reaches the portal without a PIN the
 * school handed them, and every sign-in attempt is written down.
 */

const ENDPOINT = "/api/lms/portal/register";

type PortalStudent = {
  id: number;
  name: string;
  admissionNo: string;
  className: string;
  sectionName: string;
  campus: string;
  courses: number;
  hasAccount: boolean;
  portalStatus: string;
  pinHint: string;
  lastLoginAt: string;
};

type Login = {
  id: number;
  admissionNo: string;
  outcome: string;
  ipAddress: string;
  at: string;
};

type Feedback = { tone: "good" | "bad"; text: string };

const OUTCOME_TAG: Record<string, string> = {
  Success: "tagGreen",
  Setup: "tagGreen",
  "Wrong PIN": "tagRed",
  "Setup Failed": "tagAmber",
  "No Account": "tagAmber",
  Locked: "tagRed",
  "Inactive Student": "tagSlate",
};

export default function LmsPortalRegisterView({ page }: { page: PageSpec }) {
  const [students, setStudents] = useState<PortalStudent[]>([]);
  const [logins, setLogins] = useState<Login[]>([]);
  const [search, setSearch] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [pending, setPending] = useState("");
  const [issuedPin, setIssuedPin] = useState<Record<number, string>>({});

  const load = useCallback(async (term = "", clearFeedback = false) => {
    setPending("load");
    try {
      const response = await fetch(`${ENDPOINT}?search=${encodeURIComponent(term)}`, { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as
        | { students?: PortalStudent[]; logins?: Login[]; error?: string }
        | null;
      if (!response.ok || !data) {
        setFeedback({ tone: "bad", text: data?.error || "The register could not be opened." });
        return;
      }
      setStudents(data.students || []);
      setLogins(data.logins || []);
      // A refresh that follows an action must not wipe the message that
      // action left behind — the issued PIN is only shown once.
      if (clearFeedback) setFeedback(null);
    } catch {
      setFeedback({ tone: "bad", text: "The register could not be opened." });
    } finally {
      setPending("");
    }
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => { void load(search, true); }, 280);
    return () => window.clearTimeout(handle);
  }, [load, search]);

  const act = async (student: PortalStudent, action: string, payload: Record<string, unknown> = {}) => {
    setPending(`${action}:${student.id}`);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, studentId: student.id, ...payload }),
      });
      const data = (await response.json().catch(() => null)) as { ok?: boolean; pin?: string; error?: string } | null;
      if (!response.ok || !data?.ok) {
        setFeedback({ tone: "bad", text: data?.error || "That action could not be completed." });
        return;
      }
      if (action === "set-pin" && data.pin) {
        setIssuedPin((current) => ({ ...current, [student.id]: data.pin as string }));
        setFeedback({ tone: "good", text: `PIN issued for ${student.name}. Write it down before it leaves this screen.` });
      } else if (action === "set-status") {
        setFeedback({ tone: "good", text: `Portal access ${payload.status === "Active" ? "opened" : "closed"} for ${student.name}.` });
      } else {
        setFeedback({ tone: "good", text: `The lock on ${student.name}'s portal account has been cleared.` });
      }
      await load(search);
    } catch {
      setFeedback({ tone: "bad", text: "That action could not be completed." });
    } finally {
      setPending("");
    }
  };

  const metrics = useMemo(() => {
    const withAccount = students.filter((student) => student.hasAccount).length;
    const open = students.filter((student) => student.portalStatus === "Active").length;
    const recent = logins.filter((login) => login.outcome === "Success").length;
    const blocked = logins.filter((login) => login.outcome !== "Success").length;
    return [
      { label: "Students listed", value: students.length, icon: UserRound },
      { label: "Portal accounts", value: withAccount, icon: KeyRound },
      { label: "Access open", value: open, icon: ShieldCheck },
      { label: "Recent sign-ins", value: `${recent} ok · ${blocked} blocked`, icon: Lock },
    ];
  }, [students, logins]);

  return (
    <section className={styles.page}>
      <header className={wa.head}>
        <div className={wa.heroCopy}>
          <p className={wa.eyebrow}>{page.module}</p>
          <h1>Student Portal</h1>
          <p className={wa.lead}>
            The separate door for students: they sign in with their admission number and a PIN you set here.
            Each student sees only their own courses, lessons and live sessions.
          </p>
          <div className={wa.actions}>
            <Link className={wa.heroLink} href="/portal" target="_blank">Open portal <Link2 size={15} /></Link>
            <button className={wa.btn} disabled={pending === "load"} onClick={() => void load(search, true)} type="button">
              <RefreshCw size={15} /> {pending === "load" ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={wa.heroArt} aria-hidden="true">
          <div className={wa.artSheet}><UserRound size={30} strokeWidth={1.5} /><span /><span /><span /></div>
          <div className={wa.artSend}><KeyRound size={24} strokeWidth={1.8} /></div>
          <i className={wa.artDot} />
        </div>
      </header>

      {feedback ? (
        <div className={feedback.tone === "bad" ? styles.notice : styles.toast} role="status">
          <span>{feedback.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {feedback.text}</span>
          <button onClick={() => setFeedback(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      <div className={wa.metrics} aria-label="Student portal totals">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className={wa.metric} key={label}>
            <Icon size={19} aria-hidden="true" />
            <div><strong>{value ?? "—"}</strong><span>{label}</span></div>
          </div>
        ))}
      </div>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Students and portal access</h2>
              <p>A PIN is only shown once. Issue it, write it on the slip, and hand it over.</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name or admission no"
                value={search}
              />
            </label>
          </div>
        </div>

        {students.length ? (
          <div className={styles.table}>
            <div className={`${styles.row} ${styles.head}`}>
              <span>Student</span>
              <span>Admissions</span>
              <span>Courses</span>
              <span>Portal PIN</span>
              <span>Access</span>
              <span style={{ justifyContent: "flex-end" }}>Actions</span>
            </div>
            {students.map((student) => {
              const pin = issuedPin[student.id] || "";
              return (
                <div className={styles.row} key={student.id}>
                  <span className={styles.nameCell}>
                    <strong>{student.name}</strong>
                    <small>
                      {[student.className, student.sectionName, student.campus].filter(Boolean).join(" · ") || "No class"}
                    </small>
                  </span>
                  <span className={styles.nameCell}>
                    <strong>{student.admissionNo}</strong>
                    <small>{student.lastLoginAt ? `Last in ${student.lastLoginAt.replace("T", " ")}` : "Never signed in"}</small>
                  </span>
                  <span>{student.courses}</span>
                  <span className={styles.pinCell}>
                    {pin && student.hasAccount ? <span className={styles.pinValue}>{pin}</span> : null}
                    {!student.hasAccount ? <span className={styles.tag}>No PIN yet</span> : null}
                    {student.hasAccount && !pin ? <span className={styles.tag}>{student.pinHint ? `PIN · ${student.pinHint}` : "PIN set"}</span> : null}
                  </span>
                  <span>
                    {!student.hasAccount ? (
                      <span className={styles.tag}>No account</span>
                    ) : student.portalStatus === "Active" ? (
                      <span className={styles.tagGreen}>Open</span>
                    ) : (
                      <span className={styles.tagRed}>Disabled</span>
                    )}
                  </span>
                  <span className={styles.actions}>
                    <button
                      className={wa.btn}
                      disabled={Boolean(pending)}
                      onClick={() => void act(student, "set-pin")}
                      type="button"
                    >
                      <KeyRound size={13} /> {student.hasAccount ? "New PIN" : "Issue PIN"}
                    </button>
                    {student.hasAccount ? (
                      <>
                        <button
                          className={wa.btn}
                          disabled={Boolean(pending)}
                          onClick={() => void act(student, "set-status", { status: student.portalStatus === "Active" ? "Disabled" : "Active" })}
                          type="button"
                        >
                          {student.portalStatus === "Active" ? <Unlock size={13} /> : <ShieldCheck size={13} />}
                          {student.portalStatus === "Active" ? "Close" : "Open"}
                        </button>
                        <button
                          className={wa.btn}
                          disabled={Boolean(pending)}
                          onClick={() => void act(student, "reset-lock")}
                          type="button"
                        >
                          <RefreshCw size={13} /> Unlock
                        </button>
                      </>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className={styles.empty}>No student matches that search.</p>
        )}
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Recent sign-in attempts</h2>
              <p>Every attempt is written down — the portal never stays quiet about who tried what.</p>
            </div>
          </div>
        </div>
        {logins.length ? (
          <ul className={styles.logList}>
            {logins.map((login) => (
              <li className={styles.logRow} key={login.id}>
                <strong>{login.admissionNo || "—"}</strong>
                <span>
                  <span className={styles[OUTCOME_TAG[login.outcome] || "tag"]}>{login.outcome}</span>
                </span>
                <span>{login.at.replace("T", " ")}</span>
                <span>{login.ipAddress || "—"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>No sign-in has been attempted yet.</p>
        )}
      </section>

      <p className={styles.hint}>
        <ShieldCheck size={15} />
        <span>
          The portal sits beside the live class join page: both are reachable without a school login, and both
          check the signer against the register before they show anything. A PIN is 4 to 12 digits; five wrong
          tries lock the account for fifteen minutes, and the Unlock button here clears that lock.
        </span>
      </p>
    </section>
  );
}
