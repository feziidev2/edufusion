"use client";

import { useEffect, useState } from "react";
import { CirclePlay, LogIn, Search, Video } from "lucide-react";
import LiveClassRoom from "@/components/live-class-room";
import styles from "@/app/live/join/[code]/join.module.css";

/**
 * Public student entry to a live class.
 *
 * A student searches for the class (or uses the code the teacher shared) and
 * joins with their admission number — no school login. The room itself
 * (video, chat, requests) runs on the school server.
 */

type SearchHit = {
  id: number;
  title: string;
  className: string;
  subject: string;
  teacherName: string;
  status: string;
  startsAt: string;
  roomCode: string;
};

type JoinResult = {
  ticket: string;
  studentId: number;
  name: string;
  registerName: string;
  className: string;
  sectionName: string;
  class: {
    id: number;
    kind: string;
    title: string;
    roomCode: string;
    className: string;
    subject: string;
    teacherName: string;
    status: string;
  };
};

export default function LiveJoinPanel({ initialCode = "" }: { initialCode?: string }) {
  const [code, setCode] = useState(initialCode);
  const [admissionNo, setAdmissionNo] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState<JoinResult | null>(null);
  const [resolvedCode, setResolvedCode] = useState<string>("");

  /* The mobile app joins first (it already knows the student), then opens
     this page inside its own classroom screen with ?ticket=...&embed=1.
     The ticket is the proof the join route issued, so the room opens
     straight away instead of asking for the admission number again — and
     leaving the room tells the app, which shows its own screen again. */
  const [ticketRoom, setTicketRoom] = useState<{
    ticket: string;
    name: string;
    title: string;
    teacherName: string;
    kind: "class" | "call";
    roomCode: string;
  } | null>(null);
  const [ticketLoading, setTicketLoading] = useState(false);
  const [ticketError, setTicketError] = useState("");
  const [embedded, setEmbedded] = useState(false);
  const [ticketLeft, setTicketLeft] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticket = params.get("ticket") || "";
    setEmbedded(params.get("embed") === "1");
    if (!ticket) return;
    let active = true;
    setTicketLoading(true);
    void (async () => {
      try {
        const response = await fetch(
          `/api/lms/live-classes/room?code=${encodeURIComponent(initialCode)}&ticket=${encodeURIComponent(ticket)}`,
          { cache: "no-store" },
        );
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "This classroom link has expired. Please join again.");
        if (!active) return;
        setTicketRoom({
          ticket,
          name: String(payload.viewer?.name || "Student"),
          title: String(payload.class?.title || "Live class"),
          teacherName: String(payload.class?.teacherName || ""),
          kind: payload.class?.kind === "call" ? "call" : "class",
          roomCode: String(payload.class?.roomCode || initialCode),
        });
      } catch (err) {
        if (active) setTicketError(err instanceof Error ? err.message : "The classroom could not be opened.");
      } finally {
        if (active) setTicketLoading(false);
      }
    })();
    return () => { active = false; };
  }, [initialCode]);

  const leaveTicketRoom = () => {
    setTicketRoom(null);
    if (embedded) {
      type HostBridge = { ReactNativeWebView?: { postMessage: (message: string) => void } };
      (window as unknown as HostBridge).ReactNativeWebView?.postMessage("ef-live-leave");
      window.parent?.postMessage("ef-live-leave", "*");
      setTicketLeft(true);
    }
  };

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    setSearching(true);
    try {
      const response = await fetch(`/api/lms/live-classes/search?q=${encodeURIComponent(query)}`);
      const payload = (await response.json()) as { classes?: SearchHit[] };
      setHits(Array.isArray(payload.classes) ? payload.classes : []);
      setSearched(true);
    } catch {
      setHits([]);
      setSearched(true);
    } finally {
      setSearching(false);
    }
  };

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/lms/live-classes/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, admissionNo, name }),
      });
      const payload = (await response.json()) as JoinResult & { error?: string };
      if (!response.ok) throw new Error(payload.error || "The class could not be joined.");
      setJoined(payload);
      setResolvedCode(payload.class.roomCode || code.toUpperCase());
    } catch (err) {
      setError(err instanceof Error ? err.message : "The class could not be joined.");
    } finally {
      setBusy(false);
    }
  };

  if (ticketLeft) {
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <h1>You left the classroom</h1>
          <p>Close this screen to go back to the app.</p>
        </div>
      </div>
    );
  }

  if (ticketRoom) {
    return (
      <div className={embedded ? `${styles.page} ${styles.pageEmbedded}` : styles.page}>
        {embedded ? null : (
          <header className={styles.head}>
            <span className={styles.brand}>EduFusion Suite</span>
            <span className={styles.className}>{ticketRoom.title} · {ticketRoom.teacherName}</span>
          </header>
        )}
        <LiveClassRoom
          canManage={false}
          code={ticketRoom.roomCode}
          kind={ticketRoom.kind}
          name={ticketRoom.name}
          onClose={leaveTicketRoom}
          role="student"
          ticket={ticketRoom.ticket}
        />
      </div>
    );
  }

  if (ticketLoading || ticketError) {
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <h1>{ticketError ? "The classroom could not be opened" : "Opening the classroom…"}</h1>
          <p>{ticketError || "One moment, we are putting you in your class."}</p>
          {ticketError ? <p className={styles.error} role="alert">{ticketError}</p> : null}
        </div>
      </div>
    );
  }

  if (joined) {
    return (
      <div className={styles.page}>
        <header className={styles.head}>
          <span className={styles.brand}>EduFusion Suite</span>
          <span className={styles.className}>{joined.class.title} · {joined.class.teacherName}</span>
        </header>
        <LiveClassRoom
          canManage={false}
          code={resolvedCode}
          kind={joined.class.kind === "call" ? "call" : "class"}
          name={joined.name}
          onClose={() => setJoined(null)}
          role="student"
          studentId={joined.studentId}
          ticket={joined.ticket}
        />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <span className={styles.brand}>EduFusion Suite</span>
        <span className={styles.className}>Live class</span>
      </header>

      <div className={styles.wrap}>
        <form className={styles.card} onSubmit={search}>
          <span className={styles.icon}><Search size={20} /></span>
          <h2>Find your class</h2>
          <p>Search by class, subject or teacher name.</p>
          <div className={styles.searchRow}>
            <input
              maxLength={80}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Grade 1, Science, Ahmed…"
              value={query}
            />
            <button disabled={searching} type="submit">
              {searching ? "Searching…" : "Search"}
            </button>
          </div>
          {searched ? (
            hits.length ? (
              <ul className={styles.hits}>
                {hits.map((hit) => (
                  <li key={hit.id}>
                    <button
                      onClick={() => { setCode(hit.roomCode); setError(""); }}
                      type="button"
                    >
                      <strong>{hit.title}</strong>
                      <span>{[hit.className, hit.subject, hit.teacherName].filter(Boolean).join(" · ")}</span>
                      <em data-live={hit.status === "Live" ? "yes" : "no"}>
                        {hit.status === "Live" ? "Live now" : hit.roomCode}
                      </em>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.noHits}>No class found. Ask your teacher for the class code.</p>
            )
          ) : null}
        </form>

        <form className={styles.card} onSubmit={start}>
          <span className={styles.icon}><Video size={22} /></span>
          <h1>Join the live class</h1>
          <p>Enter the class code your teacher shared and your admission number.</p>
          <p className={styles.note}>
            You will watch the teacher&apos;s live video and can use the class chat. Students do not send video.
          </p>
          <label>
            <span>Class code</span>
            <input
              maxLength={6}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="A1B2C3"
              required
              value={code}
            />
          </label>
          <label>
            <span>Admission number</span>
            <input
              onChange={(event) => setAdmissionNo(event.target.value)}
              placeholder="ADM-0001"
              required
              value={admissionNo}
            />
          </label>
          <label>
            <span>Your name</span>
            <input
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              placeholder="How the class should see you"
              value={name}
            />
          </label>
          {error ? <p className={styles.error} role="alert">{error}</p> : null}
          <button disabled={busy} type="submit">
            {busy ? "Checking…" : <><LogIn size={15} /> Join class</>}
          </button>
          <small className={styles.note}>
            <CirclePlay size={12} /> The video and the chat run on this school server — nothing is sent outside.
          </small>
        </form>
      </div>
    </div>
  );
}
