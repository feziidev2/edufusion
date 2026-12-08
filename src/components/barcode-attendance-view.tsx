"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, BadgeCheck, Camera, CheckCircle2, Clock3, Keyboard, ScanLine, Search, ShieldCheck, ShieldX, UserRound, VideoOff, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";

type Card = { code: string; status: "Active" | "Revoked"; personId: string; name: string; personType: "Student" | "Staff"; detail: string };
type EventType = "Arrival" | "Departure";
type ScanEvent = { id: number; cardCode: string; personId: string; name: string; personType: "Student" | "Staff"; detail: string; eventType: EventType; time: string; device: string; corrected?: boolean };
type Rejection = { id: number; code: string; time: string; reason: string };
type Correction = { id: number; eventId: number; name: string; oldType: EventType; newType: EventType; oldTime: string; newTime: string; reason: string; authorizedBy: string };
type ScanResult = { kind: "success" | "rejected" | "dedup"; title: string; detail: string; person?: Card; eventType?: EventType };
export default function BarcodeAttendanceView({ page }: { page: PageSpec }) {
  const [campus, setCampus] = useState("Main Campus");
  const [device, setDevice] = useState("Main Gate Scanner 01");
  const [session, setSession] = useState("Morning Arrival / Departure");
  const [scanCode, setScanCode] = useState("");
  const [scannerMode, setScannerMode] = useState<"Camera" | "Hardware">("Camera");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [cameraLabel, setCameraLabel] = useState("Default camera");
  const [events, setEvents] = useState<ScanEvent[]>([]);
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [today, setToday] = useState("");
  const [scanBusy, setScanBusy] = useState(false);
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [tab, setTab] = useState<"Live" | "Rejected" | "Corrections">("Live");
  const [query, setQuery] = useState("");
  const [correctionEvent, setCorrectionEvent] = useState<ScanEvent | null>(null);
  const [correctedType, setCorrectedType] = useState<EventType>("Arrival");
  const [correctedTime, setCorrectedTime] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");
  const [notice, setNotice] = useState("");
  const busyRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastCameraScan = useRef<{ code: string; at: number } | null>(null);
  const scannerInputRef = useRef<HTMLInputElement>(null);
  const processScanRef = useRef<(code: string) => void>(() => undefined);

  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 3000); };
  useEffect(() => {
    let cancelled = false;
    fetch("/api/staff-barcode-attendance").then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Attendance could not be loaded.");
      if (!cancelled) { setEvents(data.events); setToday(data.date); }
    }).catch((error) => { if (!cancelled) setNotice(error.message); });
    return () => { cancelled = true; };
  }, []);
  const processScan = async (rawCode?: string) => {
    const code = (rawCode ?? scanCode).trim();
    if (!code || busyRef.current) return;
    busyRef.current = true; setScanBusy(true);
    try {
      const response = await fetch("/api/staff-barcode-attendance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, campus, device, session }) });
      const data = await response.json();
      if (!response.ok) {
        const reason = data.error || "Scan was rejected.";
        setRejections((all) => [{ id: Date.now(), code, time: new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Karachi", hour12: false }), reason }, ...all]);
        setResult({ kind: data.code === "DUPLICATE" ? "dedup" : "rejected", title: data.code === "DUPLICATE" ? "Repeat scan ignored" : "Card rejected", detail: reason });
        return;
      }
      const event = data.event as ScanEvent;
      setEvents((all) => [event, ...all]);
      setResult({ kind: "success", title: `${event.eventType} recorded`, detail: `${event.time} · ${event.device}`, person: { code: event.cardCode, status: "Active", personId: event.personId, name: event.name, personType: "Staff", detail: event.detail }, eventType: event.eventType });
    } catch { setResult({ kind: "rejected", title: "Scanner unavailable", detail: "Attendance could not be saved. Try the scan again." }); }
    finally { setScanCode(""); busyRef.current = false; setScanBusy(false); }
  };
  useEffect(() => {
    processScanRef.current = processScan;
  });

  useEffect(() => {
    if (!cameraActive) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      return;
    }

    let cancelled = false;
    let stopDecoder: (() => void) | null = null;
    const startCamera = async () => {
      try {
        setCameraError("");
        const { BrowserMultiFormatReader, BarcodeFormat } = await import("@zxing/browser");
        if (cancelled) return;
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (cancelled) { stream.getTracks().forEach((track) => track.stop()); return; }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        setCameraLabel(track?.label || "Active camera");
        if (!videoRef.current) throw new Error("Camera preview is unavailable.");
        const reader = new BrowserMultiFormatReader();
        reader.possibleFormats = [BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39];
        const controls = await reader.decodeFromStream(stream, videoRef.current, (result) => {
          if (!result || cancelled) return;
          const code = result.getText().trim();
          if (!code) return;
          const previous = lastCameraScan.current;
          if (previous?.code === code && Date.now() - previous.at < 30_000) return;
          lastCameraScan.current = { code, at: Date.now() };
          processScanRef.current(code);
        });
        if (cancelled) controls.stop(); else stopDecoder = () => controls.stop();
      } catch (error) {
        setCameraActive(false);
        setCameraError(error instanceof Error && error.name === "NotAllowedError" ? "Camera permission was denied. Allow camera access or use the hardware scanner." : "Camera scanner could not start. Check the device and try again.");
      }
    };
    void startCamera();
    return () => {
      cancelled = true;
      stopDecoder?.();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [cameraActive]);

  useEffect(() => {
    if (scannerMode === "Hardware") window.setTimeout(() => scannerInputRef.current?.focus(), 50);
  }, [scannerMode, result]);
  const applyCorrection = () => {
    if (!correctionEvent || !correctionReason.trim() || !correctedTime) return;
    const old = correctionEvent;
    setEvents((all) => all.map((event) => event.id === old.id ? { ...event, eventType: correctedType, time: `${correctedTime}:00`, corrected: true } : event));
    setCorrections((all) => [{ id: Date.now(), eventId: old.id, name: old.name, oldType: old.eventType, newType: correctedType, oldTime: old.time, newTime: `${correctedTime}:00`, reason: correctionReason.trim(), authorizedBy: "Admin User · Attendance Edit" }, ...all]);
    setCorrectionEvent(null); flash("Authorized correction applied and added to audit history."); setTab("Corrections");
  };
  const filteredEvents = events.filter((event) => `${event.name} ${event.personId} ${event.cardCode} ${event.eventType}`.toLowerCase().includes(query.toLowerCase()));
  const arrivals = events.filter((event) => event.eventType === "Arrival").length;
  const departures = events.filter((event) => event.eventType === "Departure").length;

  return <div className="barcode-page">
    <section className="page-head"><div><p className="eyebrow">{page.module}</p><h1>Barcode Attendance</h1><p>Scan issued staff QR codes or barcodes to record arrival and departure.</p></div><div className="scanner-online"><span/><div><strong>Scanner online</strong><small>{device}</small></div></div></section>
    {notice && <div className="notice success"><CheckCircle2 size={16}/>{notice}</div>}
    <section className="scanner-config"><div className="scanner-config-grid"><label>Campus<select value={campus} onChange={(e) => setCampus(e.target.value)}><option>Main Campus</option><option>North Campus</option></select></label><label>Device<select value={device} onChange={(e) => setDevice(e.target.value)}><option>Main Gate Scanner 01</option><option>Reception Scanner 02</option><option>Staff Gate Scanner 03</option></select></label><label>Attendance session<select value={session} onChange={(e) => setSession(e.target.value)}><option>Morning Arrival / Departure</option><option>Afternoon Arrival / Departure</option><option>Event Check-in / Check-out</option></select></label><div className="dedup-policy"><Clock3 size={16}/><span><strong>30-second dedup</strong><small>Repeat scans never create a second event</small></span></div></div></section>
    <section className="scanner-workspace"><article className="scan-panel camera-scan-panel"><div className="scan-panel-head"><div className="scan-icon"><ScanLine size={30}/></div><div><p className="eyebrow">Scanner station</p><h2>Scan active card</h2><span>Use the device camera or a connected barcode scanner.</span></div></div><div className="scanner-mode-switch" role="tablist" aria-label="Barcode capture method"><button className={scannerMode === "Camera" ? "active" : ""} onClick={() => setScannerMode("Camera")}><Camera size={16}/>Camera scanner</button><button className={scannerMode === "Hardware" ? "active" : ""} onClick={() => { setCameraActive(false); setScannerMode("Hardware"); }}><Keyboard size={16}/>USB / Bluetooth scanner</button></div>{scannerMode === "Camera" ? <div className="camera-capture"><div className={`camera-viewport ${cameraActive ? "active" : ""}`}><video ref={videoRef} muted playsInline aria-label="Live barcode camera preview"/>{cameraActive ? <div className="camera-target"><span/><span/><span/><span/><div>Align barcode inside frame</div></div> : <div className="camera-placeholder"><Camera size={38}/><strong>Camera is off</strong><span>Start the camera and hold the card barcode inside the frame.</span></div>}</div><div className="camera-controls"><div><span className={cameraActive ? "live" : ""}/><p><strong>{cameraActive ? "Camera live" : "Camera ready"}</strong><small>{cameraActive ? cameraLabel : "No image is stored"}</small></p></div><button className={`btn ${cameraActive ? "secondary" : "primary"}`} onClick={() => setCameraActive((active) => !active)}>{cameraActive ? <><VideoOff size={15}/>Stop Camera</> : <><Camera size={15}/>Start Camera</>}</button></div>{cameraError && <div className="camera-warning"><AlertTriangle size={15}/>{cameraError}</div>}</div> : <form className="hardware-scanner" onSubmit={(e) => { e.preventDefault(); void processScan(); }}><div className="hardware-icon"><ScanLine size={34}/></div><div><p className="eyebrow">Hardware scanner ready</p><h3>Scan the card now</h3><span>Keep this station open. The scanner sends the code automatically and Enter completes the scan.</span></div><label>Scanner capture<input ref={scannerInputRef} autoFocus inputMode="none" autoComplete="off" value={scanCode} onChange={(e) => setScanCode(e.target.value)} placeholder="Waiting for scanner…" aria-label="Hardware barcode scanner capture" disabled={scanBusy}/></label><small><Keyboard size={14}/>USB and Bluetooth HID scanners are supported.</small></form>}</article><article className={`scan-result ${result?.kind ?? "empty"}`}>{!result ? <><ScanLine size={32}/><strong>Waiting for a scan</strong><span>Staff identity and scan status will appear here.</span></> : <>{result.kind === "success" ? <BadgeCheck size={34}/> : <ShieldX size={34}/>}<div><p className="eyebrow">{result.kind === "success" ? "Accepted" : result.kind === "dedup" ? "Deduplicated" : "Rejected"}</p><h2>{result.title}</h2><span>{result.detail}</span></div>{result.person && <div className="scan-person"><i><UserRound size={18}/></i><div><strong>{result.person.name}</strong><small>{result.person.personId} · {result.person.personType} · {result.person.detail}</small></div></div>}</>}</article></section>
    <section className="metric-grid barcode-metrics"><article className="metric tone-blue"><div className="metric-icon"><ScanLine size={18}/></div><span>Accepted Events</span><strong>{events.length}</strong><small>{campus} · today</small></article><article className="metric tone-green"><div className="metric-icon"><ArrowDownToLine size={18}/></div><span>Arrivals</span><strong>{arrivals}</strong><small>First valid event</small></article><article className="metric tone-purple"><div className="metric-icon"><ArrowUpFromLine size={18}/></div><span>Departures</span><strong>{departures}</strong><small>After arrival</small></article><article className="metric tone-red"><div className="metric-icon"><ShieldX size={18}/></div><span>Rejected / Dedup</span><strong>{rejections.length}</strong><small>No attendance created</small></article></section>
    <div className="tabs" role="tablist" aria-label="Barcode attendance logs"><button className={tab === "Live" ? "active" : ""} onClick={() => setTab("Live")}>Live Event Log</button><button className={tab === "Rejected" ? "active" : ""} onClick={() => setTab("Rejected")}>Rejected Scans <span className="subject-count">{rejections.length}</span></button><button className={tab === "Corrections" ? "active" : ""} onClick={() => setTab("Corrections")}>Correction History <span className="subject-count">{corrections.length}</span></button></div>
    {tab === "Live" ? <section className="records-table-card barcode-log"><div className="attendance-toolbar"><label><Search size={16}/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search person, ID, card or event"/></label><div className="event-rule"><ShieldCheck size={15}/>First valid scan = arrival · next valid scan = departure</div></div><div className="table-wrap"><table><thead><tr><th>Time</th><th>Person</th><th>Card</th><th>Event</th><th>Device</th><th>Action</th></tr></thead><tbody>{filteredEvents.map((event) => <tr key={event.id}><td><strong>{event.time}</strong><small className="muted">{today}</small></td><td><div className="attendance-student barcode-person"><i>{event.personType === "Student" ? "ST" : "SF"}</i><div><strong>{event.name}</strong><small>{event.personId} · {event.detail}</small></div></div></td><td><code>{event.cardCode}</code></td><td><span className={`barcode-event ${event.eventType.toLowerCase()}`}>{event.eventType === "Arrival" ? <ArrowDownToLine size={13}/> : <ArrowUpFromLine size={13}/>} {event.eventType}</span>{event.corrected && <small className="corrected-label">Corrected</small>}</td><td>{event.device}</td><td><span className="muted">Saved</span></td></tr>)}</tbody></table></div></section> : tab === "Rejected" ? <section className="records-table-card rejection-log"><div className="rejection-note"><AlertTriangle size={16}/><span>Unknown, revoked and duplicate scans appear here for this scanner session and never create attendance events.</span></div><div className="table-wrap"><table><thead><tr><th>Time</th><th>Scanned code</th><th>Decision</th><th>Attendance impact</th></tr></thead><tbody>{rejections.map((item) => <tr key={item.id}><td>{item.time}</td><td><code>{item.code}</code></td><td><span className="rejected-pill"><ShieldX size={13}/>{item.reason}</span></td><td>None — event rejected</td></tr>)}</tbody></table></div></section> : <section className="records-table-card correction-history"><div className="correction-history-head"><div><h2>Authorized correction history</h2><p>Original values, reasons and approving staff are retained for audit.</p></div><ShieldCheck size={20}/></div>{corrections.length ? <div className="table-wrap"><table><thead><tr><th>Person</th><th>Original</th><th>Corrected</th><th>Reason</th><th>Authorized by</th></tr></thead><tbody>{corrections.map((item) => <tr key={item.id}><td>{item.name}</td><td>{item.oldType} · {item.oldTime}</td><td>{item.newType} · {item.newTime}</td><td>{item.reason}</td><td>{item.authorizedBy}</td></tr>)}</tbody></table></div> : <div className="empty-state">No corrections have been made.</div>}</section>}
    {correctionEvent && <div className="modal-backdrop" onMouseDown={() => setCorrectionEvent(null)}><div className="modal-card barcode-correction-modal" onMouseDown={(e) => e.stopPropagation()}><div className="modal-heading"><div><p className="eyebrow">Authorized attendance edit</p><h2>Correct scan event</h2><span>{correctionEvent.name} · original {correctionEvent.eventType} at {correctionEvent.time}</span></div><button className="icon-btn" onClick={() => setCorrectionEvent(null)}><X size={18}/></button></div><div className="barcode-correction-form"><label>Correct event type<select value={correctedType} onChange={(e) => setCorrectedType(e.target.value as EventType)}><option>Arrival</option><option>Departure</option></select></label><label>Correct timestamp<input type="time" value={correctedTime} onChange={(e) => setCorrectedTime(e.target.value)}/></label><label className="wide-field">Reason *<textarea rows={4} value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} placeholder="Reason for authorized correction"/></label></div><div className="permission-note"><ShieldCheck size={16}/>Authorized as Admin User. The original event remains in correction history.</div><div className="head-actions"><button className="btn secondary" onClick={() => setCorrectionEvent(null)}>Cancel</button><button className="btn primary" disabled={!correctionReason.trim() || !correctedTime} onClick={applyCorrection}>Apply Authorized Correction</button></div></div></div>}
  </div>;
}
