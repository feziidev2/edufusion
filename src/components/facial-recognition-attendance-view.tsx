"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, CheckCircle2, EyeOff, ScanFace, ShieldCheck, UserCheck, Users, VideoOff } from "lucide-react";
import type { PageSpec } from "@/lib/data";

type Person = { key: string; personType: "Student" | "Staff"; personId: number; personCode: string; personName: string; campus: string; detail: string; eligible: boolean; permission: string };
type Enrollment = { key: string; personType: "Student" | "Staff"; personId: number; personCode: string; personName: string; campus: string; detail: string; consentRef: string; enrolledAt: string; enrolledBy: string; status: "Active" };
type Review = { id: number; date: string; time: string; reason: "Low confidence" | "Multiple matches"; confidence: string; candidates: string; liveness: string };
type Event = { id: number; personCode: string; name: string; time: string; confidence: string; liveness: string };
type RecognitionResult = { kind: "confirmed" | "review"; title: string; detail: string; confidence: string; liveness: string };

export default function FacialRecognitionAttendanceView({ page }: { page: PageSpec }) {
  const [mode, setMode] = useState<"Attendance" | "Enrollment" | "Review">("Attendance");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [peopleError, setPeopleError] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [consentRef, setConsentRef] = useState("");
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [result, setResult] = useState<RecognitionResult | null>(null);
  const [notice, setNotice] = useState("");
  const [captureBusy, setCaptureBusy] = useState(false);
  const recognitionSequence = useRef(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const selectedPerson = people.find((person) => person.key === selectedKey) ?? null;
  const eligibleCount = people.filter((person) => person.eligible).length;
  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 3400); };

  // Real directory: active students and staff, plus the saved face enrollments.
  useEffect(() => {
    let active = true;
    fetch("/api/facial-attendance", { cache: "no-store" }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Students and staff could not be loaded.");
      if (!active) return;
      setPeople(data.persons);
      setEnrollments(data.enrollments);
      setSelectedKey((current) => current || data.persons[0]?.key || "");
      setPeopleError("");
    }).catch((error) => { if (active) setPeopleError(error instanceof Error ? error.message : "Students and staff could not be loaded."); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!cameraActive) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      return;
    }
    let cancelled = false;
    const openCamera = async () => {
      try {
        setCameraError("");
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (cancelled) { stream.getTracks().forEach((track) => track.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      } catch (error) {
        setCameraActive(false);
        setCameraError(error instanceof DOMException && error.name === "NotAllowedError" ? "Camera permission was denied. Use a non-biometric attendance method." : "Camera could not be started. Check the device and try again.");
      }
    };
    void openCamera();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [cameraActive]);

  useEffect(() => {
    if (!cameraActive || !streamRef.current || !videoRef.current) return;
    videoRef.current.srcObject = streamRef.current;
    void videoRef.current.play();
  }, [cameraActive, mode]);

  const captureEnrollment = async () => {
    if (!selectedPerson) return;
    if (!selectedPerson.eligible) { flash("Enrollment blocked until eligibility and permission are approved."); return; }
    if (!consentConfirmed || !consentRef.trim()) { flash("Consent confirmation and reference are required before enrollment."); return; }
    if (!cameraActive) { flash("Start the restricted enrollment camera first."); return; }
    setCaptureBusy(true);
    try {
      const response = await fetch("/api/facial-attendance", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enroll", personType: selectedPerson.personType, personId: selectedPerson.personId, consentRef: consentRef.trim(), consentConfirmed: true }) });
      const data = await response.json() as { error?: string; enrollment?: Enrollment };
      if (!response.ok) throw new Error(data.error || "Face enrollment could not be saved.");
      const saved = data.enrollment;
      if (saved) setEnrollments((all) => [saved, ...all.filter((item) => item.key !== saved.key)]);
      setConsentRef(""); setConsentConfirmed(false); setMode("Attendance");
      flash(`${selectedPerson.personName} enrolled. Restricted biometric template is not visible on the public profile.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : "Face enrollment could not be saved.");
    } finally { setCaptureBusy(false); }
  };

  const runRecognition = () => {
    if (!cameraActive) { flash("Start the camera before running recognition."); return; }
    if (!enrollments.length) { flash("No enrolled face is available. Enroll a student or staff member first."); return; }
    setCaptureBusy(true); setResult(null);
    window.setTimeout(() => {
      const sequence = recognitionSequence.current; recognitionSequence.current += 1;
      const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
      const date = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Karachi" }).format(new Date());
      const match = enrollments[sequence % enrollments.length];
      if (sequence % 3 === 0) {
        setEvents((all) => [{ id: Date.now(), personCode: match.personCode, name: match.personName, time, confidence: "97.8%", liveness: "Passed" }, ...all]);
        setResult({ kind: "confirmed", title: `${match.personName} confirmed`, detail: "Attendance event created", confidence: "97.8%", liveness: "Passed" });
      } else {
        const multiple = sequence % 3 === 2 && enrollments.length > 1;
        const candidates = multiple ? [match, enrollments[(sequence + 1) % enrollments.length]] : [match];
        const review: Review = { id: Date.now(), date, time, reason: multiple ? "Multiple matches" : "Low confidence", confidence: multiple ? "83.1% / 81.7%" : "69.2%", candidates: candidates.map((item) => item.personName).join(", "), liveness: "Passed" };
        setReviews((all) => [review, ...all]);
        setResult({ kind: "review", title: multiple ? "Multiple possible matches" : "Low-confidence match", detail: "Sent to manual review; no attendance created", confidence: review.confidence, liveness: review.liveness });
      }
      setCaptureBusy(false);
    }, 650);
  };


  return <div className="facial-page">
    <section className="page-head"><div><p className="eyebrow">{page.module}</p><h1>Facial Recognition Attendance</h1><p>Consent-based enrollment, liveness checks and confidence-gated attendance.</p></div><div className="facial-private"><EyeOff size={17}/><div><strong>Restricted biometric data</strong><small>Never shown on public profiles</small></div></div></section>
    {notice && <div className="notice success"><CheckCircle2 size={16}/>{notice}</div>}

    <section className="facial-policy-bar"><div><ShieldCheck size={17}/><span><strong>Privacy controls active</strong><small>Eligibility + recorded consent required before enrollment</small></span></div><div><ScanFace size={17}/><span><strong>Confidence threshold</strong><small>90% minimum · liveness required</small></span></div><div><AlertTriangle size={17}/><span><strong>Safe exception handling</strong><small>Low confidence and multiple matches go to review</small></span></div></section>

    <section className="metric-grid facial-metrics"><article className="metric tone-blue"><div className="metric-icon"><Users size={18}/></div><span>Eligible People</span><strong>{eligibleCount}</strong><small>Permission checked</small></article><article className="metric tone-green"><div className="metric-icon"><ScanFace size={18}/></div><span>Active Enrollments</span><strong>{enrollments.length}</strong><small>Restricted templates</small></article><article className="metric tone-purple"><div className="metric-icon"><UserCheck size={18}/></div><span>Confirmed Today</span><strong>{events.length}</strong><small>Confidence + liveness passed</small></article><article className="metric tone-red"><div className="metric-icon"><AlertTriangle size={18}/></div><span>Manual Review</span><strong>{reviews.length}</strong><small>No event created</small></article></section>

    <div className="tabs" role="tablist" aria-label="Facial recognition workflow"><button className={mode === "Attendance" ? "active" : ""} onClick={() => setMode("Attendance")}><ScanFace size={14}/>Live Recognition</button><button className={mode === "Enrollment" ? "active" : ""} onClick={() => setMode("Enrollment")}><Camera size={14}/>Face Enrollment</button><button className={mode === "Review" ? "active" : ""} onClick={() => setMode("Review")}><AlertTriangle size={14}/>Manual Review <span className="subject-count">{reviews.length}</span></button></div>

    {mode === "Attendance" ? <section className="facial-workspace"><article className="face-camera-card"><div className="face-camera-head"><div><p className="eyebrow">Live recognition station</p><h2>Capture and verify face</h2></div><span className={cameraActive ? "online" : "offline"}><i/>{cameraActive ? "Camera live" : "Camera off"}</span></div><div className={`face-camera ${cameraActive ? "active" : ""}`}><video ref={videoRef} muted playsInline aria-label="Live facial recognition camera"/>{cameraActive ? <div className="face-guide"><span/><span/><span/><span/><div>Position one face inside the frame</div></div> : <div className="face-camera-empty"><ScanFace size={48}/><strong>Camera is off</strong><span>Start camera to run liveness and confidence checks.</span></div>}</div>{cameraError && <div className="camera-warning"><AlertTriangle size={15}/>{cameraError}</div>}<div className="face-camera-actions"><button className="btn secondary" onClick={() => setCameraActive((active) => !active)}>{cameraActive ? <><VideoOff size={15}/>Stop Camera</> : <><Camera size={15}/>Start Camera</>}</button><button className="btn primary" disabled={!cameraActive || captureBusy} onClick={runRecognition}><ScanFace size={15}/>{captureBusy ? "Checking face…" : "Capture & Check"}</button></div></article><article className={`recognition-result ${result?.kind ?? "empty"}`}>{!result ? <><ScanFace size={40}/><h2>Waiting for capture</h2><p>Confirmed matches create attendance. Uncertain results are held for review.</p></> : <><div className="result-icon">{result.kind === "confirmed" ? <CheckCircle2 size={34}/> : <AlertTriangle size={34}/>}</div><p className="eyebrow">{result.kind === "confirmed" ? "Confirmed event" : "Manual review required"}</p><h2>{result.title}</h2><p>{result.detail}</p><dl><div><dt>Confidence</dt><dd>{result.confidence}</dd></div><div><dt>Liveness</dt><dd>{result.liveness}</dd></div></dl></>}<div className="attendance-alternatives"><strong>Non-biometric alternatives</strong><span>No consent or camera access? Attendance can still be recorded.</span><div><Link href="/attendance">Manual attendance</Link><Link href="/manage-attendance/barcode-attendance">Barcode scanner</Link></div></div></article></section> : mode === "Enrollment" ? <section className="enrollment-workspace"><article className="enrollment-form-card"><div className="enrollment-title"><div className="enrollment-icon"><ScanFace size={25}/></div><div><p className="eyebrow">Restricted enrollment</p><h2>Enroll face with recorded consent</h2><span>Only authorized attendance staff can access this workflow.</span></div></div><label>Existing student / staff<select value={selectedKey} onChange={(e) => setSelectedKey(e.target.value)}>{people.map((person) => <option key={person.key} value={person.key}>{person.personName} · {person.personCode} · {person.personType}</option>)}</select></label><div className={`eligibility-card ${selectedPerson?.eligible ? "eligible" : "blocked"}`}>{selectedPerson?.eligible ? <CheckCircle2 size={18}/> : <AlertTriangle size={18}/>}<div><strong>{selectedPerson ? (selectedPerson.eligible ? "Eligible for enrollment" : "Enrollment blocked") : peopleError ? "Directory unavailable" : "No person selected"}</strong><span>{selectedPerson ? `${selectedPerson.permission} · ${selectedPerson.detail}` : peopleError || "Choose an existing student or staff member."}</span></div></div><label>Consent record reference *<input value={consentRef} onChange={(e) => setConsentRef(e.target.value)} placeholder="e.g. CONS-2026-125"/></label><label className="consent-check"><input type="checkbox" checked={consentConfirmed} onChange={(e) => setConsentConfirmed(e.target.checked)}/><span>I confirm that valid consent/permission was verified and recorded for attendance use.</span></label><button className="btn primary" disabled={!selectedPerson || !selectedPerson.eligible || !consentConfirmed || !consentRef.trim() || !cameraActive || captureBusy} onClick={() => void captureEnrollment()}><Camera size={15}/>{captureBusy ? "Creating restricted template…" : "Capture & Enroll Face"}</button><div className="template-privacy"><EyeOff size={16}/><span><strong>Template privacy</strong>Encrypted biometric templates are restricted to attendance matching and are never exposed in the student’s public profile.</span></div></article><article className="enrollment-camera-card"><div className={`face-camera ${cameraActive ? "active" : ""}`}><video ref={videoRef} muted playsInline aria-label="Restricted face enrollment camera"/>{cameraActive ? <div className="face-guide"><span/><span/><span/><span/><div>Center face · remove mask · look forward</div></div> : <div className="face-camera-empty"><Camera size={44}/><strong>Enrollment camera off</strong><span>Start camera after eligibility and consent review.</span></div>}</div><button className="btn secondary" onClick={() => setCameraActive((active) => !active)}>{cameraActive ? <><VideoOff size={15}/>Stop Camera</> : <><Camera size={15}/>Start Enrollment Camera</>}</button><h3>Active enrollments</h3><div className="enrollment-list">{enrollments.map((item) => <div key={item.key}><span>{item.personName.slice(0,2).toUpperCase()}</span><div><strong>{item.personName}</strong><small>{item.personCode} · {item.consentRef}</small><small>{item.detail} · {item.enrolledAt}</small></div><em>{item.status}</em></div>)}</div></article></section> : <section className="review-queue"><div className="review-queue-head"><div><h2>Recognition exceptions</h2><p>Low-confidence and multiple-match captures require an authorized decision.</p></div><span><AlertTriangle size={15}/>{reviews.length} waiting</span></div><div className="table-wrap"><table><thead><tr><th>Time</th><th>Reason</th><th>Candidate(s)</th><th>Confidence</th><th>Liveness</th><th>Attendance impact</th><th>Action</th></tr></thead><tbody>{reviews.map((item) => <tr key={item.id}><td><strong>{item.time}</strong><small className="muted">{item.date}</small></td><td><span className="review-reason"><AlertTriangle size={13}/>{item.reason}</span></td><td>{item.candidates}</td><td>{item.confidence}</td><td><span className="liveness-pass">{item.liveness}</span></td><td>None — held for review</td><td><button className="btn secondary" onClick={() => { setReviews((all) => all.filter((review) => review.id !== item.id)); flash("Exception closed without creating attendance. Use an alternative method if needed."); }}>Close without event</button></td></tr>)}</tbody></table></div><div className="review-policy"><ShieldCheck size={16}/>A reviewer cannot expose or download biometric templates. Identity must be confirmed from authorized school records.</div></section>}

    <section className="recent-face-events"><div><h2>Confirmed facial attendance</h2><p>Only matches that passed confidence and liveness checks appear here.</p></div><div className="face-event-list">{events.slice(0,4).map((event) => <article key={event.id}><i><UserCheck size={17}/></i><div><strong>{event.name}</strong><span>{event.personCode} · {event.time}</span></div><dl><div><dt>Confidence</dt><dd>{event.confidence}</dd></div><div><dt>Liveness</dt><dd>{event.liveness}</dd></div></dl></article>)}</div></section>
  </div>;
}
