"use client";

import { useEffect, useMemo, useState } from "react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { AlertTriangle, CheckCircle2, Clock3, CloudOff, Fingerprint, Laptop, Link2, RefreshCw, Search, ShieldCheck, TimerReset, Unplug, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";

type Device = { id: string; name: string; location: string; status: "Online" | "Offline"; pending: number; lastSync: string; timezone: string };
type PunchStatus = "Ready" | "Unmatched" | "Duplicate Suppressed";
type Punch = { id: number; device: string; deviceUserId: string; personId: string; name: string; personType: "Student" | "Staff" | "Unknown"; event: "IN" | "OUT"; originalTime: string; receivedTime: string; source: "Live" | "Offline Sync"; status: PunchStatus };
type Mapping = { deviceUserId: string; personId: string; name: string; personType: "Student" | "Staff"; device: string };
type SyncBatch = { id: number; device: string; received: number; duplicates: number; unmatched: number; syncedAt: string; originalRange: string };
type LaptopStatus = "unchecked" | "checking" | "available" | "unavailable";
type Person = { key: string; personId: string; dbId: number; name: string; personType: "Student" | "Staff"; campus: string };

const deviceSeed: Device[] = [
  { id: "BIO-01", name: "ZKTeco Main Gate", location: "Main entrance", status: "Online", pending: 3, lastSync: "08:06:12", timezone: "Asia/Karachi" },
  { id: "BIO-02", name: "Staff Entrance Device", location: "Staff gate", status: "Offline", pending: 5, lastSync: "07:45:03", timezone: "Asia/Karachi" },
  { id: "BIO-03", name: "North Wing Device", location: "North block", status: "Online", pending: 0, lastSync: "08:07:49", timezone: "Asia/Karachi" },
];

const mappingSeed: Mapping[] = [
  { deviceUserId: "101", personId: "EF2026001", name: "Aarav Sharma", personType: "Student", device: "All Devices" },
  { deviceUserId: "102", personId: "EF2026002", name: "Ananya Patel", personType: "Student", device: "All Devices" },
  { deviceUserId: "201", personId: "EMP001", name: "Priya Nair", personType: "Staff", device: "All Devices" },
  { deviceUserId: "202", personId: "EMP002", name: "Rahul Verma", personType: "Staff", device: "All Devices" },
];

const punchSeed: Punch[] = [
  { id: 1, device: "ZKTeco Main Gate", deviceUserId: "101", personId: "EF2026001", name: "Aarav Sharma", personType: "Student", event: "IN", originalTime: "08:01:22", receivedTime: "08:01:23", source: "Live", status: "Ready" },
  { id: 2, device: "Staff Entrance Device", deviceUserId: "201", personId: "EMP001", name: "Priya Nair", personType: "Staff", event: "IN", originalTime: "07:56:14", receivedTime: "08:05:31", source: "Offline Sync", status: "Ready" },
  { id: 3, device: "Staff Entrance Device", deviceUserId: "201", personId: "EMP001", name: "Priya Nair", personType: "Staff", event: "IN", originalTime: "07:56:18", receivedTime: "08:05:31", source: "Offline Sync", status: "Duplicate Suppressed" },
  { id: 4, device: "ZKTeco Main Gate", deviceUserId: "778", personId: "", name: "Unmatched device user 778", personType: "Unknown", event: "IN", originalTime: "08:04:06", receivedTime: "08:04:07", source: "Live", status: "Unmatched" },
];

export default function BiometricAttendanceView({ page }: { page: PageSpec }) {
  const [devices, setDevices] = useState(deviceSeed);
  const [mappings, setMappings] = useState(mappingSeed);
  const [punches, setPunches] = useState(punchSeed);
  const [batches, setBatches] = useState<SyncBatch[]>([]);
  const [campus, setCampus] = useState("Main Campus");
  const [date, setDate] = useState(() => new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date()));
  const [timezone, setTimezone] = useState("Asia/Karachi (UTC+05:00)");
  const [shift, setShift] = useState("Morning · 08:00 - 16:00");
  const [graceMinutes, setGraceMinutes] = useState(30);
  const [tab, setTab] = useState<"Laptop" | "Sync" | "Mapping" | "Review" | "Finalization">("Laptop");
  const [query, setQuery] = useState("");
  const [mapPunch, setMapPunch] = useState<Punch | null>(null);
  const [directory, setDirectory] = useState<Person[]>([]);
  const [peopleError, setPeopleError] = useState("");
  const [attendanceError, setAttendanceError] = useState("");
  const [scanInfo, setScanInfo] = useState("");
  const [selectedPerson, setSelectedPerson] = useState("");
  const [notice, setNotice] = useState("");
  const [finalized, setFinalized] = useState(false);
  const [laptopStatus, setLaptopStatus] = useState<LaptopStatus>("unchecked");
  const [helloBusy, setHelloBusy] = useState(false);
  const [helloPersonId, setHelloPersonId] = useState("");
  const [registeredCount, setRegisteredCount] = useState<number | null>(null);
  const [enrolledPersonId, setEnrolledPersonId] = useState("");
  const [scannerStep, setScannerStep] = useState<"Register" | "Attendance">("Register");
  const [lastHelloScan, setLastHelloScan] = useState<{ name: string; time: string; manualPreserved: boolean } | null>(null);

  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 3300); };
  const people = useMemo(() => directory.filter((person) => person.campus === campus), [directory, campus]);
  const campuses = useMemo(() => [...new Set(directory.map((person) => person.campus).filter(Boolean))].sort(), [directory]);
  useEffect(() => {
    let active = true;
    fetch("/api/biometric-devices?persons=1", { cache: "no-store" }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Students and staff could not be loaded.");
      if (!active) return;
      const persons = (data.persons as { key: string; personType: "Student" | "Staff"; personId: number; personCode: string; personName: string; campus: string }[]).map((row) => ({
        key: row.key, personId: row.personCode, dbId: row.personId, name: row.personName, personType: row.personType, campus: row.campus,
      }));
      setDirectory(persons);
      const initialCampus = persons.some((person) => person.campus === "Main Campus") ? "Main Campus" : persons[0]?.campus || "Main Campus";
      setCampus(initialCampus);
      const first = persons.find((person) => person.campus === initialCampus);
      setHelloPersonId(first?.key || "");
      setSelectedPerson(first?.key || "");
      setPeopleError("");
    }).catch((error) => { if (active) setPeopleError(error instanceof Error ? error.message : "Students and staff could not be loaded."); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const person = directory.find((item) => item.key === helloPersonId && item.campus === campus);
    if (!person) return;
    let active = true;
    const params = new URLSearchParams({ personType: person.personType, personId: String(person.dbId), campus });
    fetch(`/api/biometric-credentials?${params}`, { cache: "no-store" }).then(async (response) => {
      const data = await response.json();
      if (active) setRegisteredCount(response.ok ? Number(data.count) || 0 : null);
    }).catch(() => { if (active) setRegisteredCount(null); });
    return () => { active = false; };
  }, [directory, helloPersonId, campus]);
  const unmatched = punches.filter((punch) => punch.status === "Unmatched").length;
  const duplicates = punches.filter((punch) => punch.status === "Duplicate Suppressed").length;
  const ready = punches.filter((punch) => punch.status === "Ready").length;
  const pendingSync = devices.reduce((sum, device) => sum + device.pending, 0);
  const offlineDevices = devices.filter((device) => device.status === "Offline").length;
  const visiblePunches = useMemo(() => punches.filter((punch) => `${punch.name} ${punch.personId} ${punch.deviceUserId} ${punch.device}`.toLowerCase().includes(query.toLowerCase())), [punches, query]);

  const syncAll = () => {
    const imported: Punch[] = [
      { id: Date.now(), device: "Staff Entrance Device", deviceUserId: "202", personId: "EMP002", name: "Rahul Verma", personType: "Staff", event: "IN", originalTime: "07:58:41", receivedTime: "08:12:20", source: "Offline Sync", status: "Ready" },
      { id: Date.now() + 1, device: "ZKTeco Main Gate", deviceUserId: "102", personId: "EF2026002", name: "Ananya Patel", personType: "Student", event: "IN", originalTime: "08:02:11", receivedTime: "08:12:20", source: "Offline Sync", status: "Ready" },
      { id: Date.now() + 2, device: "Staff Entrance Device", deviceUserId: "202", personId: "EMP002", name: "Rahul Verma", personType: "Staff", event: "IN", originalTime: "07:58:45", receivedTime: "08:12:20", source: "Offline Sync", status: "Duplicate Suppressed" },
    ];
    setPunches((all) => [...imported, ...all]);
    setDevices((all) => all.map((device) => ({ ...device, status: "Online", pending: 0, lastSync: "08:12:20" })));
    setBatches((all) => [{ id: Date.now(), device: "All configured devices", received: 3, duplicates: 1, unmatched: 0, syncedAt: "08:12:20", originalRange: "07:58:41 - 08:02:11" }, ...all]);
    flash("3 offline punches synced using their original device event times.");
  };
  const mapPerson = () => {
    if (!mapPunch) return; const person = people.find((item) => item.key === selectedPerson); if (!person) return;
    setMappings((all) => [...all, { deviceUserId: mapPunch.deviceUserId, personId: person.personId, name: person.name, personType: person.personType, device: mapPunch.device }]);
    setPunches((all) => all.map((punch) => punch.deviceUserId === mapPunch.deviceUserId ? { ...punch, personId: person.personId, name: person.name, personType: person.personType, status: "Ready" } : punch));
    setMapPunch(null); flash("Device person ID mapped. Existing unmatched punches moved to ready review.");
  };
  const finalize = () => {
    if (pendingSync) { flash(`${pendingSync} device punch(es) are still waiting to sync.`); return; }
    if (unmatched) { flash(`${unmatched} unmatched punch(es) must be mapped before finalization.`); return; }
    setFinalized(true); flash(`Attendance finalized from ${ready} valid punches. No-punch people remain grace pending, not absent.`);
  };
  const checkLaptopScanner = async () => {
    setLaptopStatus("checking");
    try {
      const available = Boolean(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
      setLaptopStatus(available ? "available" : "unavailable");
    } catch { setLaptopStatus("unavailable"); }
  };
  useEffect(() => {
    let active = true;
    const detect = async () => {
      try {
        const available = Boolean(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
        if (active) setLaptopStatus(available ? "available" : "unavailable");
      } catch { if (active) setLaptopStatus("unavailable"); }
    };
    void detect();
    return () => { active = false; };
  }, []);
  const enrollWindowsHello = async () => {
    const person = people.find((item) => item.key === helloPersonId); if (!person || laptopStatus !== "available") return;
    setHelloBusy(true);
    setAttendanceError("");
    setScanInfo("");
    try {
      const optionsResponse = await fetch("/api/biometric-credentials", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "options", personType: person.personType, personId: person.dbId, campus: person.campus }) });
      const challenge = await optionsResponse.json();
      if (!optionsResponse.ok) throw new Error(challenge.error || "Fingerprint registration could not start.");
      const credential = await startRegistration({ optionsJSON: challenge.options });
      const verifyResponse = await fetch("/api/biometric-credentials", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", token: challenge.token, response: credential }) });
      const result = await verifyResponse.json();
      if (!verifyResponse.ok) throw new Error(result.error || "Fingerprint registration could not be saved.");
      setEnrolledPersonId(person.key);
      setRegisteredCount((count) => (count ?? 0) + 1);
      flash(`${person.name}'s credential was saved. Use Mark Attendance to scan directly.`);
    } catch (error) {
      setAttendanceError(error instanceof Error ? error.message : "Fingerprint registration could not be completed.");
    } finally { setHelloBusy(false); }
  };
  const verifyLaptopAttendance = async () => {
    if (laptopStatus !== "available") return;
    setHelloBusy(true);
    setAttendanceError("");
    setScanInfo("");
    try {
      const optionsResponse = await fetch(`/api/biometric-attendance?campus=${encodeURIComponent(campus)}`, { cache: "no-store" });
      const challenge = await optionsResponse.json();
      if (!optionsResponse.ok) throw new Error(challenge.error || "Attendance scan could not start.");
      const assertion = await startAuthentication({ optionsJSON: challenge.options });
      const response = await fetch("/api/biometric-attendance", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: challenge.token, response: assertion }) });
      const result = await response.json() as { error?: string; direction?: "In" | "Out"; time?: string; name?: string; personCode?: string; personType?: "Student" | "Staff"; manualPreserved?: boolean; alreadyMarked?: boolean; message?: string };
      if (!response.ok) throw new Error(result.error || "Attendance could not be saved.");
      if (result.alreadyMarked) {
        setLastHelloScan(null);
        setScanInfo(result.message || "Attendance is already recorded today.");
        flash(result.message || "Attendance is already recorded today.");
        return;
      }
      const timestamp = result.time || new Date().toLocaleTimeString("en-GB", { hour12: false });
      const name = result.name || "Person";
      setPunches((all) => [{ id: Date.now(), device: "Laptop · Windows Hello", deviceUserId: `HELLO-${result.personCode || ""}`, personId: result.personCode || "", name, personType: result.personType || "Unknown", event: result.direction === "Out" ? "OUT" : "IN", originalTime: timestamp, receivedTime: timestamp, source: "Live", status: "Ready" }, ...all]);
      setLastHelloScan({ name, time: timestamp, manualPreserved: Boolean(result.manualPreserved) });
      flash(result.manualPreserved
        ? `${name}'s biometric scan was saved. The existing manual attendance status remains for review.`
        : `${name} ${result.direction === "Out" ? "check-out" : "attendance"} saved to the ${result.personType?.toLowerCase()} attendance sheet.`);
    } catch (error) {
      setAttendanceError(error instanceof Error ? error.message : "Attendance could not be saved.");
    } finally { setHelloBusy(false); }
  };

  return <div className="biometric-page">
    <section className="page-head"><div><p className="eyebrow">{page.module}</p><h1>Biometric Attendance</h1><p>Register a fingerprint once, then scan again to mark attendance.</p></div><div className="head-actions"><button className="btn secondary" onClick={() => setTab("Review")}><AlertTriangle size={15}/>Review Exceptions</button><button className="btn primary" onClick={() => setTab("Laptop")}><Laptop size={15}/>Open Fingerprint Scanner</button></div></section>
    {notice && <div className="notice success"><CheckCircle2 size={16}/>{notice}</div>}{peopleError && <div className="notice error"><AlertTriangle size={16}/>{peopleError}</div>}{attendanceError && <div className="notice error"><AlertTriangle size={16}/>{attendanceError}</div>}
    <section className="biometric-context"><div className="biometric-context-grid"><label>Campus<select value={campus} onChange={(e) => { const nextCampus = e.target.value; const first = directory.find((person) => person.campus === nextCampus); setCampus(nextCampus); setHelloPersonId(first?.key || ""); setSelectedPerson(first?.key || ""); setEnrolledPersonId(""); setRegisteredCount(null); setAttendanceError(""); setScanInfo(""); setLastHelloScan(null); }}>{campuses.length ? campuses.map((name) => <option key={name}>{name}</option>) : <option>{campus}</option>}</select></label><label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)}/></label><label>School timezone<select value={timezone} onChange={(e) => setTimezone(e.target.value)}><option>Asia/Karachi (UTC+05:00)</option><option>UTC</option></select></label><label>Shift rule<select value={shift} onChange={(e) => setShift(e.target.value)}><option>Morning · 08:00 - 16:00</option><option>Afternoon · 12:00 - 20:00</option></select></label><label>Missing-sync grace<input type="number" min="0" max="180" value={graceMinutes} onChange={(e) => setGraceMinutes(Number(e.target.value))}/><small>minutes before absence review</small></label></div><div className="grace-banner"><TimerReset size={17}/><div><strong>Absence safeguard active</strong><span>No-punch people stay “Grace Pending” for {graceMinutes} minutes after the expected arrival window. Missing sync never becomes an automatic absence.</span></div></div></section>
    <section className="metric-grid biometric-metrics"><article className="metric tone-blue"><div className="metric-icon"><Fingerprint size={18}/></div><span>Configured Devices</span><strong>{devices.length}</strong><small>{offlineDevices} offline</small></article><article className="metric tone-orange"><div className="metric-icon"><RefreshCw size={18}/></div><span>Pending Sync</span><strong>{pendingSync}</strong><small>Original times preserved</small></article><article className="metric tone-red"><div className="metric-icon"><Unplug size={18}/></div><span>Unmatched</span><strong>{unmatched}</strong><small>Person mapping required</small></article><article className="metric tone-purple"><div className="metric-icon"><ShieldCheck size={18}/></div><span>Duplicates</span><strong>{duplicates}</strong><small>Suppressed automatically</small></article><article className="metric tone-green"><div className="metric-icon"><CheckCircle2 size={18}/></div><span>Ready Punches</span><strong>{ready}</strong><small>Eligible to finalize</small></article></section>
    <div className="tabs" role="tablist" aria-label="Biometric attendance workflow"><button className={tab === "Laptop" ? "active" : ""} onClick={() => setTab("Laptop")}><Fingerprint size={14}/>Fingerprint Scanner</button><button className={tab === "Sync" ? "active" : ""} onClick={() => setTab("Sync")}>Devices & Sync</button><button className={tab === "Mapping" ? "active" : ""} onClick={() => setTab("Mapping")}>Person Mapping <span className="subject-count">{mappings.length}</span></button><button className={tab === "Review" ? "active" : ""} onClick={() => setTab("Review")}>Punch Review <span className="subject-count">{unmatched + duplicates}</span></button><button className={tab === "Finalization" ? "active" : ""} onClick={() => setTab("Finalization")}>Finalization</button></div>
    {tab === "Laptop" && <section className="simple-fingerprint-station"><div className="fingerprint-step-switch"><button className={scannerStep === "Register" ? "active" : ""} onClick={() => { setAttendanceError(""); setScanInfo(""); setScannerStep("Register"); }}><span>1</span>Register Fingerprint</button><i/><button className={scannerStep === "Attendance" ? "active" : ""} onClick={() => { setAttendanceError(""); setScanInfo(""); setScannerStep("Attendance"); }}><span>2</span>Mark Attendance</button></div><article className="fingerprint-scan-card"><div className={`fingerprint-reader ${helloBusy ? "scanning" : lastHelloScan && scannerStep === "Attendance" ? "verified" : ""}`}><div className="fingerprint-rings"><Fingerprint size={58}/><span/><span/></div><strong>{helloBusy ? "Touch the fingerprint sensor…" : scannerStep === "Register" ? "Ready to save fingerprint" : "Ready for attendance scan"}</strong><small>{helloBusy ? "Complete the Windows Hello prompt" : "Place your registered finger on the laptop sensor"}</small></div><div className="fingerprint-action-panel">{laptopStatus === "unavailable" ? <div className="fingerprint-error"><AlertTriangle size={18}/><div><strong>Fingerprint scanner unavailable</strong><span>Set up Windows Hello on this laptop, then try again.</span></div><button className="btn secondary" onClick={() => void checkLaptopScanner()}>Check Again</button></div> : scannerStep === "Register" ? <><p className="eyebrow">First scan · save fingerprint</p><h2>Select person and register</h2><p>Choose the student or staff member, then scan once. Windows securely saves the fingerprint credential.</p><label>Student / staff<select value={helloPersonId} onChange={(e) => { setHelloPersonId(e.target.value); setEnrolledPersonId(""); setRegisteredCount(null); setAttendanceError(""); setScanInfo(""); setLastHelloScan(null); }}>{people.map((person) => <option key={person.key} value={person.key}>{person.name} · {person.personId} · {person.personType}</option>)}</select></label><button className="btn primary fingerprint-main-action" disabled={laptopStatus !== "available" || helloBusy || !helloPersonId} onClick={() => void enrollWindowsHello()}><Fingerprint size={18}/>{helloBusy ? "Scanning fingerprint…" : "Scan & Save Fingerprint"}</button><small className="fingerprint-help"><ShieldCheck size={14}/>Fingerprint image app mein store nahi hoti; Windows Hello secure credential save karta hai.</small><small className="fingerprint-help">{registeredCount === null ? "Checking database registration…" : registeredCount ? `Saved in database · ${registeredCount} credential${registeredCount === 1 ? "" : "s"}` : "No fingerprint credential saved for this person yet."}</small></> : <><p className="eyebrow">Second scan · mark attendance</p><h2>Scan fingerprint to mark attendance</h2><p>Place a previously registered finger on the scanner. The saved credential identifies the student or staff member automatically.</p><button className="btn primary fingerprint-main-action" disabled={helloBusy || laptopStatus !== "available"} onClick={() => void verifyLaptopAttendance()}><Fingerprint size={18}/>{helloBusy ? "Verifying fingerprint…" : "Scan Fingerprint & Mark Attendance"}</button><small className="fingerprint-help"><ShieldCheck size={14}/>Windows Hello may offer fingerprint, face, or PIN according to this device.</small>{lastHelloScan && <div className="fingerprint-success"><CheckCircle2 size={22}/><div><strong>{lastHelloScan.manualPreserved ? "Biometric scan saved · manual status retained" : "Attendance marked"}</strong><span>{lastHelloScan.name} · {lastHelloScan.time}</span></div></div>}</>}{scanInfo && <div className="fingerprint-success" role="status"><CheckCircle2 size={22}/><div><strong>Attendance already complete</strong><span>{scanInfo}</span></div></div>}{attendanceError && <div className="fingerprint-error" role="alert"><AlertTriangle size={18}/><div><strong>Scan could not continue</strong><span>{attendanceError}</span></div></div>}</div></article><div className={`fingerprint-device-status ${laptopStatus}`}><i/>{laptopStatus === "available" ? "Laptop fingerprint security ready" : laptopStatus === "checking" ? "Checking laptop scanner…" : "Scanner not available"}</div></section>}
    {tab === "Laptop" ? <section className="laptop-biometric"><article className="laptop-sensor-card"><div className={`laptop-fingerprint ${laptopStatus}`}><Fingerprint size={44}/><i/></div><div><p className="eyebrow">Windows Hello · platform authenticator</p><h2>{laptopStatus === "available" ? "Laptop security is ready" : laptopStatus === "unavailable" ? "Windows Hello unavailable" : laptopStatus === "checking" ? "Checking this laptop…" : "Check the built-in fingerprint reader"}</h2><p>The browser asks Windows Hello to verify the person. EduFusion never receives or stores raw fingerprint data.</p></div><div className="laptop-status-row"><span className={laptopStatus}>{laptopStatus === "available" ? <CheckCircle2 size={15}/> : laptopStatus === "unavailable" ? <AlertTriangle size={15}/> : <Fingerprint size={15}/>} {laptopStatus === "available" ? "Platform authenticator detected" : laptopStatus === "unavailable" ? "No usable platform authenticator detected" : "Device not checked yet"}</span><button className="btn secondary" disabled={laptopStatus === "checking" || helloBusy} onClick={() => void checkLaptopScanner()}><RefreshCw size={14}/>Check This Laptop</button></div></article><article className="hello-attendance-card"><div className="hello-step"><span>1</span><div><strong>Select existing person</strong><small>Enrollment links Windows Hello to one school record on this station.</small></div></div><label>Student / staff<select value={helloPersonId} onChange={(e) => { setHelloPersonId(e.target.value); setEnrolledPersonId(""); }}>{people.map((person) => <option key={person.key} value={person.key}>{person.name} · {person.personId} · {person.personType}</option>)}</select></label><button className="btn secondary" disabled={laptopStatus !== "available" || helloBusy} onClick={() => void enrollWindowsHello()}><Fingerprint size={15}/>{helloBusy ? "Waiting for Windows Hello…" : enrolledPersonId === helloPersonId ? "Re-enroll Windows Hello" : "Enroll with Windows Hello"}</button><div className="hello-step"><span>2</span><div><strong>Verify attendance</strong><small>Windows controls the secure fingerprint/PIN prompt; a punch is created only after successful verification.</small></div></div><button className="btn primary hello-verify" disabled={helloBusy || laptopStatus !== "available"} onClick={() => void verifyLaptopAttendance()}><ShieldCheck size={16}/>{helloBusy ? "Verification in progress…" : "Verify & Record Attendance"}</button><div className="hello-security-note"><ShieldCheck size={16}/><span><strong>Security note</strong> Windows Hello may offer fingerprint, face or PIN according to this laptop’s policy. Web apps cannot force fingerprint-only verification.</span></div></article></section> : tab === "Sync" ? <section className="device-grid">{devices.map((device) => <article className={`device-card ${device.status.toLowerCase()}`} key={device.id}><div className="device-card-head"><div className="device-icon">{device.status === "Online" ? <Fingerprint size={22}/> : <CloudOff size={22}/>}</div><span className={`device-status ${device.status.toLowerCase()}`}><i/>{device.status}</span></div><h2>{device.name}</h2><p>{device.id} · {device.location}</p><dl><div><dt>Pending punches</dt><dd>{device.pending}</dd></div><div><dt>Last sync</dt><dd>{device.lastSync}</dd></div><div><dt>Timezone</dt><dd>{device.timezone}</dd></div></dl><button className="btn secondary" onClick={syncAll}><RefreshCw size={14}/>Sync Device</button></article>)}</section> : tab === "Mapping" ? <section className="records-table-card mapping-card"><div className="mapping-head"><div><h2>Biometric person mappings</h2><p>Every device user ID must resolve to one existing student or staff record.</p></div><span><Link2 size={15}/>{mappings.length} active mappings</span></div><div className="table-wrap"><table><thead><tr><th>Device user ID</th><th>Mapped person</th><th>Type</th><th>Person ID</th><th>Device scope</th><th>Status</th></tr></thead><tbody>{mappings.map((mapping) => <tr key={`${mapping.deviceUserId}-${mapping.personId}`}><td><code>{mapping.deviceUserId}</code></td><td><strong>{mapping.name}</strong></td><td>{mapping.personType}</td><td>{mapping.personId}</td><td>{mapping.device}</td><td><span className="mapping-active"><CheckCircle2 size={13}/>Active</span></td></tr>)}</tbody></table></div></section> : tab === "Review" ? <section className="records-table-card biometric-review"><div className="attendance-toolbar"><label><Search size={16}/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search person, ID, device user or device"/></label><div className="biometric-review-counts"><span>{unmatched} unmatched</span><span>{duplicates} duplicate suppressed</span></div></div><div className="table-wrap"><table><thead><tr><th>Original event time</th><th>Received / source</th><th>Device person</th><th>Mapped record</th><th>Event</th><th>Review state</th><th>Action</th></tr></thead><tbody>{visiblePunches.map((punch) => <tr className={punch.status === "Unmatched" ? "unmatched-row" : ""} key={punch.id}><td><strong>{punch.originalTime}</strong><small className="muted">17 Oct 2026 · device time</small></td><td><strong>{punch.receivedTime}</strong><small className="muted">{punch.source}</small></td><td><code>{punch.deviceUserId}</code><small className="muted">{punch.device}</small></td><td>{punch.personId ? <><strong>{punch.name}</strong><small className="muted">{punch.personId} · {punch.personType}</small></> : <span className="unmatched-text">Not mapped</span>}</td><td><span className={`punch-event ${punch.event.toLowerCase()}`}>{punch.event}</span></td><td><span className={`punch-status ${punch.status.toLowerCase().replaceAll(" ","-")}`}>{punch.status}</span></td><td>{punch.status === "Unmatched" ? <button className="btn primary" onClick={() => { setMapPunch(punch); setSelectedPerson(people[0]?.key || ""); }}><Link2 size={14}/>Map Person</button> : punch.status === "Duplicate Suppressed" ? <span className="suppressed-note">No attendance created</span> : <span className="ready-note"><CheckCircle2 size={13}/>Ready</span>}</td></tr>)}</tbody></table></div></section> : <section className="biometric-finalization"><article className="finalization-card"><div className={`finalization-icon ${finalized ? "done" : ""}`}>{finalized ? <CheckCircle2 size={28}/> : <ShieldCheck size={28}/>}</div><div><p className="eyebrow">Attendance finalization</p><h2>{finalized ? "Synced attendance finalized" : "Ready-state check"}</h2><p>{finalized ? `${ready} valid punch events were finalized. People without a punch remain Grace Pending until the configured safeguard expires.` : "Sync every device and resolve unmatched punches. Duplicate events are already suppressed and require no attendance change."}</p></div><div className="readiness-grid"><span className={pendingSync ? "blocked" : "ready"}>{pendingSync ? <AlertTriangle size={15}/> : <CheckCircle2 size={15}/>}<strong>Device sync</strong><small>{pendingSync ? `${pendingSync} pending` : "Complete"}</small></span><span className={unmatched ? "blocked" : "ready"}>{unmatched ? <AlertTriangle size={15}/> : <CheckCircle2 size={15}/>}<strong>Person mapping</strong><small>{unmatched ? `${unmatched} unmatched` : "Complete"}</small></span><span className="ready"><CheckCircle2 size={15}/><strong>Duplicates</strong><small>{duplicates} suppressed</small></span><span className="grace"><TimerReset size={15}/><strong>Missing punches</strong><small>Grace pending · not absent</small></span></div><button className="btn primary" disabled={finalized} onClick={finalize}>{finalized ? "Attendance Finalized" : "Finalize Synced Attendance"}</button></article><article className="sync-history-card"><h2>Sync history</h2>{batches.length ? batches.map((batch) => <div className="sync-batch" key={batch.id}><i/><div><strong>{batch.device}</strong><span>Received {batch.received} · {batch.duplicates} duplicate · {batch.unmatched} unmatched</span><small>Synced {batch.syncedAt} · original events {batch.originalRange}</small></div></div>) : <div className="empty-state">No manual sync batch in this session.</div>}<div className="offline-time-note"><Clock3 size={15}/>Offline punches always use original device event time for attendance calculations.</div></article></section>}
    {mapPunch && <div className="modal-backdrop" onMouseDown={() => setMapPunch(null)}><div className="modal-card biometric-map-modal" onMouseDown={(e) => e.stopPropagation()}><div className="modal-heading"><div><p className="eyebrow">Resolve unmatched punch</p><h2>Map device user {mapPunch.deviceUserId}</h2><span>Original punch: {mapPunch.originalTime} · {mapPunch.device}</span></div><button className="icon-btn" onClick={() => setMapPunch(null)}><X size={18}/></button></div><div className="map-form"><label>Existing student / staff<select value={selectedPerson} onChange={(e) => setSelectedPerson(e.target.value)}>{people.map((person) => <option value={person.key} key={person.key}>{person.name} · {person.personId} · {person.personType}</option>)}</select></label></div><div className="permission-note"><Link2 size={16}/>This mapping also resolves existing punches with device user ID {mapPunch.deviceUserId}; original event times remain unchanged.</div><div className="head-actions"><button className="btn secondary" onClick={() => setMapPunch(null)}>Cancel</button><button className="btn primary" onClick={mapPerson}>Save Mapping</button></div></div></div>}
  </div>;
}
