"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, BookOpen, Cake, CheckCircle2, Eye, Gift, LayoutGrid, Lock, Printer,
  RefreshCw, Rows3, Send, Sparkles, User, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  PersonCard,
  ViewToggle,
  studentStyles,
} from "@/components/student-management-ui";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";
import {
  ALL_MONTHS,
  CHANNELS,
  MONTH_NAMES,
  api,
  type Channel,
} from "@/lib/student-birthdays";

type Birthday = {
  admissionNo: string;
  name: string;
  dateOfBirth: string;
  birthdayLabel: string;
  age: number | null;
  ageHidden: boolean;
  className: string;
  section: string;
  campus: string;
  guardianName: string;
  guardianMobile: string;
  guardianMobileMasked: string;
  guardianOptOut: boolean;
  greeted: boolean;
  greetingStatus: string;
};

type DobError = {
  admissionNo: string;
  name: string;
  className: string;
  campus: string;
  storedDob: string;
  reason: string;
};

type Payload = {
  year: number;
  total: number;
  greetingCount: number;
  birthdays: Birthday[];
  dobErrors: DobError[];
  settings: {
    autoGreeting: boolean;
    templateCode: string;
    showAge: boolean;
    showGuardianContact: boolean;
  };
};

type Result = { admissionNo: string; name: string; status: string; reason?: string };

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function StudentBirthdaysView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null);
  const [boot, setBoot] = useState<{ classes: { name: string }[]; campuses: string[] }>({ classes: [], campuses: [] });
  const [month, setMonth] = useState<string>(ALL_MONTHS);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [campus, setCampus] = useState("");
  const [className, setClassName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [selected, setSelected] = useState<string[]>([]);
  const [channel, setChannel] = useState<Channel>("SMS");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [card, setCard] = useState<Birthday | null>(null);
  const [cardPhoto, setCardPhoto] = useState<{ admissionNo: string; photo: string } | null>(null);
  const [schoolBrand, setSchoolBrand] = useState({ name: "EduFusion School of Excellence", logo: "" });
  const [results, setResults] = useState<Result[] | null>(null);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (from && to) {
        params.set("from", from);
        params.set("to", to);
      } else {
        params.set("month", month);
      }
      if (campus) params.set("campus", campus);
      if (className) params.set("class", className);
      setData((await api(`/api/student-birthdays?${params.toString()}`)) as Payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Birthday list could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [month, from, to, campus, className]);

  useEffect(() => {
    let active = true;
    api("/api/admission-applications/boot")
      .then((bootData) => {
        if (!active) return;
        const raw = bootData as { classes?: { name: string }[]; campuses?: string[] };
        setBoot({ classes: raw.classes ?? [], campuses: raw.campuses ?? [] });
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    api("/api/general-settings")
      .then((settings) => {
        if (!active) return;
        const versions = (settings as { versions?: { schoolName: string; logo: string; isActive: boolean }[] }).versions ?? [];
        const current = versions.find((version) => version.isActive);
        if (current) setSchoolBrand({ name: current.schoolName || "EduFusion School of Excellence", logo: current.logo || "" });
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  // Every filter change routes through `apply`, which owns the loading flag.
  // The first paint is fetched here so no setState runs synchronously inside
  // the effect body.
  // Read at click time so it always uses the committed filter values.
  const apply = useCallback(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let active = true;
    const first = async () => {
      try {
        const initial = (await api(`/api/student-birthdays?month=${ALL_MONTHS}`)) as Payload;
        if (active) setData(initial);
      } catch {
        /* Apply Filters retries it */
      } finally {
        if (active) setLoading(false);
      }
    };
    void first();
    return () => { active = false; };
  }, []);

  const birthdays = data?.birthdays ?? [];
  const dobErrors = data?.dobErrors ?? [];
  const pending = birthdays.filter((row) => !row.greeted);

  const toggle = (admissionNo: string) =>
    setSelected((current) => current.includes(admissionNo)
      ? current.filter((item) => item !== admissionNo)
      : [...current, admissionNo]);

  const toggleAll = () => setSelected((current) =>
    current.length === pending.length ? [] : pending.map((row) => row.admissionNo));

  const sendGreeting = async (target: string[], sendChannel: Channel) => {
    setError("");
    setMessage("");
    setSending(true);
    try {
      const payload = (await api("/api/student-birthdays", {
        method: "POST",
        body: JSON.stringify({ action: "send", admissionNos: target, channel: sendChannel, approve: true }),
      })) as { results: Result[] };
      setResults(payload.results);
      const sent = payload.results.filter((r) => r.status === "Sent" || r.status === "Printed").length;
      const skipped = payload.results.filter((r) => r.status === "Skipped").length;
      const failed = payload.results.filter((r) => r.status === "Failed").length;
      setMessage(`Done — ${sent} ${sendChannel === "Card" ? "printed" : "sent"}, ${skipped} skipped, ${failed} failed.`);
      setSelected([]);
      setCard(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The greeting could not be sent.");
    } finally {
      setSending(false);
    }
  };

  const exportCsv = () => {
    if (!birthdays.length) return;
    const header = ["Admission No", "Student", "Birthday", "Age", "Class", "Section", "Campus", "Guardian", "Mobile", "Greeting Status"];
    const rows = birthdays.map((r) => [
      r.admissionNo, r.name, r.birthdayLabel, r.ageHidden ? "Hidden" : String(r.age ?? ""),
      r.className, r.section, r.campus, r.guardianName,
      r.guardianMobile || r.guardianMobileMasked || "", r.greeted ? r.greetingStatus : "Not sent",
    ].map(csvCell).join(","));
    const errors = dobErrors.map((r) => ["ERROR", r.name, r.storedDob, "", r.className, r.campus, "", "", "", r.reason].map(csvCell).join(","));
    downloadFile("student-birthdays.csv", [header.join(","), ...rows, ...errors].join("\n"));
  };

  const openCard = async (row: Birthday) => {
    setCard(row);
    setCardPhoto(null);
    try {
      const profile = (await api(`/api/students/${encodeURIComponent(row.admissionNo)}`)) as { student?: { photo?: string } };
      const photo = profile.student?.photo || "";
      setCardPhoto({ admissionNo: row.admissionNo, photo: photo.startsWith("data:image/") ? photo : "" });
    } catch {
      // The illustrated card remains usable when the profile photo is unavailable.
    }
  };

  const greetingCard = useMemo(() => {
    if (!card) return null;
    return (
      <div className="student-form-section birthday-preview-section">
        <h3><Gift size={16} />Greeting Card Preview</h3>
        <div className="birthday-card">
          <div className="birthday-card-content">
            <div className="birthday-card-brand">
              <span className="birthday-card-logo">
                {schoolBrand.logo ? <img alt="" src={schoolBrand.logo} /> : <BookOpen size={24} />}
              </span>
              <span>{schoolBrand.name}</span>
            </div>
            <p className="birthday-card-kicker"><Sparkles size={15} /> A special day for you <Sparkles size={15} /></p>
            <h3><Cake size={27} /> Happy Birthday!</h3>
            <div className="birthday-card-photo">
              {cardPhoto?.admissionNo === card.admissionNo && cardPhoto.photo
                ? <img alt={`Photo of ${card.name}`} onError={() => setCardPhoto({ admissionNo: card.admissionNo, photo: "" })} src={cardPhoto.photo} />
                : <User size={34} aria-hidden="true" />}
            </div>
            <p className="birthday-card-name">{card.name}</p>
            <p className="birthday-card-meta">
              {card.birthdayLabel}{!card.ageHidden && card.age !== null ? ` · turning ${card.age}` : ""}
              {card.className ? ` · ${card.className}${card.section ? `-${card.section}` : ""}` : ""}
            </p>
            <p className="birthday-card-from">With warm wishes from {card.campus || schoolBrand.name}</p>
          </div>
        </div>
      </div>
    );
  }, [card, cardPhoto, schoolBrand]);

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={loading} onClick={apply} type="button"><RefreshCw size={15} />{loading ? "Refreshing…" : "Refresh"}</button>
          <button
            className={staffStyles.heroLink}
            disabled={!birthdays.length}
            onClick={exportCsv}
            style={{ border: 0, cursor: !birthdays.length ? "not-allowed" : "pointer", opacity: !birthdays.length ? 0.55 : 1 }}
            type="button"
          >
            <Printer size={15} />Print / Export
          </button>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<Cake size={17} />}
        tag={data?.settings.autoGreeting ? "Auto ON" : "Manual Only"}
        tagOn={Boolean(data?.settings.autoGreeting)}
        title="Birthday greeting policy"
      >
        {birthdays.length
          ? `${birthdays.length} birthdays in this window · ${pending.length} still awaiting greeting · Each student can be greeted once per year.`
          : "No birthdays fall in this window. Pick a different month or clear the date range."}
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Birthdays", value: data?.total ?? 0, icon: <Cake size={18} /> },
        { label: "Awaiting Greeting", value: pending.length, icon: <Gift size={18} /> },
        { label: "Greeted", value: data?.greetingCount ?? 0, icon: <CheckCircle2 size={18} /> },
        { label: "DOB Errors", value: dobErrors.length, icon: <AlertTriangle size={18} /> },
      ]} />

      <StaffRail active={selected.length ? 2 : 1} steps={["Window", "Pick students", "Send greeting"]} />

      <StaffPanel
        controls={<span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>Showing {birthdays.length}</span>}
        step="01"
        subtitle="Narrow the window by month or date range, then by campus and class."
        title="Birthday filters"
      >
        {error ? <div className="form-message error">{error}</div> : null}
        {message ? <div className="form-message saved">{message}</div> : null}
        <div className={studentStyles.fieldGrid}>
          <label><span>Month</span>
            <select onChange={(e) => { setMonth(e.target.value); setFrom(""); setTo(""); }} value={from && to ? "" : month}>
              <option value={ALL_MONTHS}>All Months</option>
              {MONTH_NAMES.map((name, index) => <option key={name} value={String(index + 1)}>{name}</option>)}
            </select>
          </label>
          <label><span>Date From</span><input onChange={(e) => { setFrom(e.target.value); setMonth(ALL_MONTHS); }} type="date" value={from} /></label>
          <label><span>Date To</span><input onChange={(e) => { setTo(e.target.value); setMonth(ALL_MONTHS); }} type="date" value={to} /></label>
          <label><span>Campus</span>
            <select onChange={(e) => setCampus(e.target.value)} value={campus}>
              <option value="">All Campuses</option>
              {boot.campuses.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label><span>Class</span>
            <select onChange={(e) => setClassName(e.target.value)} value={className}>
              <option value="">All Classes</option>
              {boot.classes.map((c) => <option key={c.name}>{c.name}</option>)}
            </select>
          </label>
          <div className={studentStyles.controls}>
            <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={loading} onClick={apply} type="button">
              {loading ? "Loading…" : "Apply filters"}
            </button>
          </div>
        </div>
        {data ? (
          <p className={studentStyles.fieldHint}>
            {data.settings.showAge && data.settings.showGuardianContact ? (
              "Age and guardian contact are visible (restricted view is off)."
            ) : (
              <><Lock size={12} /> Restricted view is on — {data.settings.showAge ? "" : "age and "}{!data.settings.showGuardianContact ? "guardian contact" : ""} are hidden. Change it in Settings → General Settings.</>
            )}
          </p>
        ) : null}
      </StaffPanel>

      <StaffPanel
        controls={<>
          <span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{pending.length} Pending</span>
          <label className={studentStyles.inlineField}><span>Channel</span>
            <select onChange={(e) => setChannel(e.target.value as Channel)} value={channel}>
              {CHANNELS.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <button className={staffStyles.btn} onClick={toggleAll} type="button">
            {selected.length === pending.length && pending.length ? "Clear all" : "Select all"}
          </button>
          <ViewToggle
            onChange={setView}
            options={[
              { value: "cards", label: "Cards", icon: <LayoutGrid size={13} /> },
              { value: "table", label: "Table", icon: <Rows3 size={13} /> },
            ]}
            value={view}
          />
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={!selected.length || sending} onClick={() => void sendGreeting(selected, channel)} type="button">
            <Send size={15} />{sending ? "Sending…" : `Send greeting${selected.length ? ` (${selected.length})` : ""}`}
          </button>
        </>}
        step="02"
        subtitle="Select students to send an approved greeting. Each student can only be greeted once per year."
        title={`Birthday list${data ? ` (${data.year})` : ""}`}
      >
        {view === "cards" ? (
          <div className={studentStyles.personGrid}>
            {loading ? (
              <p className="birthdays-table-message" role="status">Loading birthdays...</p>
            ) : birthdays.length ? birthdays.map((row) => (
              <PersonCard
                action={<button className={studentStyles.cardAction} onClick={() => { void openCard(row); }} type="button"><Eye size={13} />Preview card</button>}
                code={row.admissionNo}
                key={row.admissionNo}
                meta={<>
                  <strong>{row.birthdayLabel}</strong>{row.ageHidden ? " · age restricted" : row.age !== null ? ` · turning ${row.age}` : ""}
                  <br />{row.className || "Unassigned"}{row.section ? ` · Section ${row.section}` : ""}
                  <br />{row.guardianName}{row.guardianMobile ? ` · ${row.guardianMobile}` : ""}
                </>}
                name={row.name}
                onToggle={row.greeted ? undefined : () => toggle(row.admissionNo)}
                selected={selected.includes(row.admissionNo)}
                status={{ label: row.greeted ? row.greetingStatus : "Pending", tone: row.greeted ? (row.greetingStatus === "Failed" ? "rose" : "green") : "amber" }}
              />
            )) : (
              <p className="birthdays-table-message">No birthdays fall in this window. Try another month or clear the date range.</p>
            )}
          </div>
        ) : (
        <div className={studentStyles.tableScroll}>
        <div className="records-table birthdays-table">
          <div className="records-row promotion-row records-row-head birthdays-row">
            <span>Select</span><span>Student</span><span>Birthday</span><span>Age</span>
            <span>Class / Section</span><span>Guardian</span><span>Status</span><span>Actions</span>
          </div>
          {loading ? (
            <p className="birthdays-table-message" role="status">Loading birthdays...</p>
          ) : birthdays.length ? birthdays.map((row) => (
            <div className="records-row promotion-row birthdays-row" key={row.admissionNo}>
              <span className="birthdays-select">
                <input
                  aria-label={`Select ${row.name}`}
                  checked={selected.includes(row.admissionNo)}
                  disabled={row.greeted}
                  onChange={() => toggle(row.admissionNo)}
                  type="checkbox"
                />
              </span>
              <span className="birthdays-student"><span className="record-student"><span className="student-avatar"><User size={18} /></span><span><strong>{row.name}</strong><small>{row.admissionNo}</small></span></span></span>
              <span className="birthdays-date" data-label="Birthday">{row.birthdayLabel}</span>
              <span className="birthdays-age" data-label="Age">{row.ageHidden ? <em className="muted"><Lock size={12} /> Restricted</em> : row.age ?? "—"}</span>
              <span className="birthdays-class" data-label="Class / Section"><strong>{row.className || "—"}</strong><small>{row.section ? `Section ${row.section}` : ""}</small></span>
              <span className="birthdays-guardian" data-label="Guardian">
                <strong>{row.guardianName}</strong>
                <small>
                  {row.guardianMobile || row.guardianMobileMasked || "no contact"}
                  {row.guardianOptOut ? " · opted out" : ""}
                </small>
              </span>
              <span className="birthdays-status" data-label="Status">
                {row.greeted
                  ? <b className={`status-badge ${row.greetingStatus === "Failed" ? "rejected" : "active"}`}>{row.greetingStatus}</b>
                  : <b className="status-badge info">Pending</b>}
              </span>
              <span className="record-actions birthdays-actions">
                <button aria-label={`Preview birthday card for ${row.name}`} onClick={() => { void openCard(row); }} type="button"><Eye size={14} />Preview card</button>
              </span>
            </div>
          )) : (
            <p className="birthdays-table-message">No birthdays fall in this window. Try another month or clear the date range.</p>
          )}
        </div>
        </div>
        )}
      </StaffPanel>

      {dobErrors.length ? (
        <StaffPanel
          controls={<span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{dobErrors.length} Errors</span>}
          step="03"
          subtitle="These students are excluded from the birthday list because their date of birth is missing or invalid. Fix it in Student Information."
          title="DOB error list"
        >
          <div className={studentStyles.tableScroll}>
          <div className="records-table birthdays-errors-table">
            <div className="records-row promotion-row records-row-head birthdays-error-row">
              <span>Student</span><span>Admission No</span><span>Stored DOB</span><span>Class</span><span>Campus</span><span>Problem</span>
            </div>
            {dobErrors.map((row) => (
              <div className="records-row promotion-row birthdays-error-row" key={row.admissionNo}>
                <span data-label="Student"><strong>{row.name}</strong></span>
                <span data-label="Admission No">{row.admissionNo}</span>
                <span data-label="Stored DOB">{row.storedDob}</span>
                <span data-label="Class">{row.className || "—"}</span>
                <span data-label="Campus">{row.campus || "—"}</span>
                <span data-label="Problem"><b className="status-badge rejected">{row.reason}</b></span>
              </div>
            ))}
          </div>
          </div>
        </StaffPanel>
      ) : null}

      <StaffPanel
        step="04"
        subtitle="Automated messages follow these settings and are off unless explicitly enabled."
        title="Greeting settings"
      >
        <div className={studentStyles.fieldGrid}>
          <label><span>Automated Birthday Messages</span>
            <input readOnly value={data?.settings.autoGreeting ? "ON — sent daily by the school" : "OFF — manual send only"} />
          </label>
          <label><span>Default Template</span><input readOnly value={data?.settings.templateCode ?? "—"} /></label>
          <label><span>Age Visible</span><input readOnly value={data?.settings.showAge ? "Yes" : "Restricted"} /></label>
          <label><span>Guardian Contact Visible</span><input readOnly value={data?.settings.showGuardianContact ? "Yes" : "Restricted"} /></label>
        </div>
        <p className={studentStyles.fieldHint}>
          Change these in Settings → General Settings (<code>birthday_auto_greeting</code>, <code>birthday_show_age</code>, <code>birthday_show_guardian_contact</code>).
        </p>
      </StaffPanel>

      {card ? (
        <div className="xml-modal-backdrop" onClick={() => setCard(null)}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Birthday card">
            <div className="xml-modal-head">
              <div>
                <h2><Gift size={18} />{card.name}</h2>
                <p>{card.birthdayLabel}{card.age !== null && !card.ageHidden ? ` · turning ${card.age}` : ""}</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setCard(null)} type="button"><X size={18} /></button>
            </div>
            <div className="student-form form-modal-body">
              {greetingCard}
              {card.greeted ? (
                <div className="form-message saved">This student was already greeted this year ({card.greetingStatus}). Sending again would be a duplicate, so the system will skip it.</div>
              ) : (
                <div className="form-message error">
                  {card.guardianMobile
                    ? "This sends a real message to the guardian's number. Confirm only after reviewing the preview."
                    : "No guardian mobile on record — use the printed card instead."}
                </div>
              )}
            </div>
            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" onClick={() => window.print()} type="button"><Printer size={15} />Print Card</button>
              <button
                className="btn primary"
                disabled={sending || !card.guardianMobile || card.greeted}
                onClick={() => void sendGreeting([card.admissionNo], "SMS")}
                type="button"
              >
                <Send size={15} />Send Greeting
              </button>
              <button className="btn secondary" onClick={() => setCard(null)} type="button">Close</button>
            </div>
          </div>
        </div>
      ) : null}

      {results ? (
        <div className="xml-modal-backdrop" onClick={() => setResults(null)}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Greeting results">
            <div className="xml-modal-head">
              <div>
                <h2><CheckCircle2 size={18} />Greeting Results</h2>
                <p>{results.length} student(s) processed</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setResults(null)} type="button"><X size={18} /></button>
            </div>
            <div className="student-form form-modal-body">
              <div className="records-table birthdays-results-table">
                <div className="records-row promotion-row records-row-head birthdays-result-row">
                  <span>Student</span><span>Admission No</span><span>Status</span><span>Reason</span>
                </div>
                {results.map((r) => (
                  <div className="records-row promotion-row birthdays-result-row" key={r.admissionNo}>
                    <span data-label="Student">{r.name}</span>
                    <span data-label="Admission No">{r.admissionNo}</span>
                    <span data-label="Status"><b className={`status-badge ${r.status === "Sent" || r.status === "Printed" ? "active" : r.status === "Skipped" ? "info" : "rejected"}`}>{r.status}</b></span>
                    <span data-label="Reason">{r.reason || "—"}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="student-form-actions form-modal-foot">
              <button className="btn primary" onClick={() => setResults(null)} type="button">Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}




