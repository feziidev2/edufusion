"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CirclePlay,
  Download,
  Eye,
  LogOut,
  MessageSquare,
  MonitorUp,
  Radio,
  Send,
  Square,
  Users,
  Video,
  X,
} from "lucide-react";
import {
  LIVE_CALL_LIMIT, LIVE_MESH_LIMIT, type LiveClassStatus, type LiveMessage, type LiveRequest,
} from "@/lib/live-class";
import { liveSocket, type SignalPayload, type SocketChat, type SocketPeer } from "@/lib/live-socket";
import {
  attachMediaStream,
  audioLevel,
  connectionMediaAction,
  keepCapturedStream,
  resumeMediaOutputs,
  selectLatestRemoteTracks,
} from "@/lib/live-media";
import styles from "./live-class-room.module.css";

/**
 * The live classroom.
 *
 * Video is WebRTC peer-to-peer: the teacher publishes their camera and every
 * peer in the room connects to every other peer (a small mesh), with the
 * signalling, the chat and the join requests carried over the Socket.IO
 * connection that the school server hosts. Nothing leaves the school server.
 */

type Props = {
  code: string;
  /** "class" = students watch; "call" = a full meeting, everybody has a camera. */
  kind?: "class" | "call";
  role: "teacher" | "admin" | "student";
  name: string;
  studentId?: number | null;
  ticket?: string | null;
  canManage: boolean;
  onClose: () => void;
};

type RoomInfo = {
  id: number;
  title: string;
  roomCode: string;
  courseTitle: string;
  className: string;
  subject: string;
  teacherName: string;
  status: LiveClassStatus;
  durationMinutes: number;
  meetingLink: string;
  notes: string;
};

export default function LiveClassRoom({ code, kind = "class", role, name, studentId, ticket, canManage, onClose }: Props) {
  // A video call is a meeting: every participant may turn their camera on.
  const interactive = kind === "call";
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [peers, setPeers] = useState<SocketPeer[]>([]);
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [requests, setRequests] = useState<LiveRequest[]>([]);
  const [status, setStatus] = useState<LiveClassStatus>("Scheduled");
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [teacherSharing, setTeacherSharing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingFile, setRecordingFile] = useState<{ url: string; name: string; size: number } | null>(null);
  const [cameraOn, setCameraOn] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [joined, setJoined] = useState(false);

  const localVideo = useRef<HTMLVideoElement>(null);
  const localStream = useRef<MediaStream | null>(null);
  const screenStream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const recordingChunks = useRef<Blob[]>([]);
  const recordingTimer = useRef<number | null>(null);
  const recordingSecondsRef = useRef(0);
  const connections = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteStreams = useRef<Map<string, MediaStream>>(new Map());
  const socketRef = useRef<ReturnType<typeof liveSocket> | null>(null);
  const videoTiles = useRef<Map<string, HTMLVideoElement>>(new Map());
  const audioTiles = useRef<Map<string, HTMLAudioElement>>(new Map());
  const roomMounted = useRef(true);
  const pendingCandidates = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const initiators = useRef<Map<string, boolean>>(new Map());
  const [remoteIds, setRemoteIds] = useState<string[]>([]);
  // Sound diagnostics: is this microphone really capturing sound, and did
  // the browser let us play the other people's microphones?
  const [micState, setMicState] = useState<"off" | "live" | "silent" | "muted">("off");
  const [soundBlocked, setSoundBlocked] = useState(false);
  const micAnalyser = useRef<{ context: AudioContext; analyser: AnalyserNode; samples: Float32Array<ArrayBuffer> } | null>(null);
  const micTimer = useRef<number | null>(null);
  const micLevels = useRef<number[]>([]);

  useEffect(() => {
    roomMounted.current = true;
    return () => {
      roomMounted.current = false;
    };
  }, []);

  const say = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (tone === "bad") setError(text);
    else setNotice(text);
    window.setTimeout(() => {
      setNotice("");
      setError("");
    }, 4000);
  }, []);

  /* ------------------------------------------------------------ room loading */

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch(
          `/api/lms/live-classes/room?code=${encodeURIComponent(code)}${ticket ? `&ticket=${encodeURIComponent(ticket)}` : ""}`,
          { cache: "no-store" },
        );
        const payload = (await response.json()) as {
          class?: RoomInfo; messages?: LiveMessage[]; requests?: LiveRequest[]; error?: string;
        };
        if (!response.ok) throw new Error(payload.error || "The live class could not be opened.");
        if (!active) return;
        setRoom(payload.class ?? null);
        setMessages(payload.messages ?? []);
        setRequests(payload.requests ?? []);
        setStatus(payload.class?.status ?? "Scheduled");
      } catch (err) {
        if (active) say(err instanceof Error ? err.message : "The live class could not be opened.", "bad");
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [code, ticket, say]);

  /* -------------------------------------------------------------- webrtc core */

  const attachRemote = useCallback((peerId: string) => {
    const stream = remoteStreams.current.get(peerId);
    const video = videoTiles.current.get(peerId);
    if (video && stream) {
      void attachMediaStream(video, stream).catch(() => undefined);
    }

    // Audio has its own output. Keeping it out of the remote video element
    // avoids duplicate playback and lets the browser recover a blocked audio
    // output without restarting the camera or the peer connection.
    const audio = audioTiles.current.get(peerId);
    if (audio && stream) {
      void attachMediaStream(audio, stream)
        .then(() => setSoundBlocked(false))
        .catch(() => setSoundBlocked(true));
    }
  }, []);

  /** Offer to one peer. Used for the first handshake and after new tracks. */
  const sendOffer = useCallback(async (peerId: string) => {
    const connection = connections.current.get(peerId);
    if (!connection) return;
    try {
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      socketRef.current?.emit("live:signal", {
        to: peerId,
        data: { kind: "offer", sdp: offer },
      });
    } catch {
      // The connection was closed while the offer was being made.
    }
  }, []);

  const createConnection = useCallback((peerId: string, initiator: boolean) => {
    const connection = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    connections.current.set(peerId, connection);
    initiators.current.set(peerId, initiator);

    const stream = localStream.current;
    if (stream) {
      for (const track of stream.getTracks()) connection.addTrack(track, stream);
    } else {
      // A viewer has no camera of its own. It still needs a receive slot in
      // the offer, otherwise the teacher's video has nowhere to arrive.
      connection.addTransceiver("video", { direction: "recvonly" });
      connection.addTransceiver("audio", { direction: "recvonly" });
    }

    connection.onicecandidate = (event) => {
      if (!event.candidate) return;
      socketRef.current?.emit("live:signal", {
        to: peerId,
        data: { kind: "candidate", candidate: event.candidate.toJSON() },
      });
    };

    connection.ontrack = (event) => {
      const [incoming] = event.streams;
      // Some browsers hand over tracks without a stream attached, while a
      // replacement stream can contain only one kind. Reconcile by kind so
      // a new video track never discards an already-received microphone.
      const current = remoteStreams.current.get(peerId);
      const selected = selectLatestRemoteTracks(
        current?.getTracks() ?? [],
        incoming?.getTracks() ?? [event.track],
      );
      if (!selected.length) return;
      const stream = new MediaStream(selected);
      remoteStreams.current.set(peerId, stream);
      setRemoteIds((current) => (current.includes(peerId) ? current : [...current, peerId]));
      // A peer can publish a replacement stream without changing its socket
      // ID. Reattach it immediately instead of waiting for another render.
      attachRemote(peerId);
    };

    connection.onconnectionstatechange = () => {
      const action = connectionMediaAction(connection.connectionState);
      if (action === "remove") {
        connection.close();
        connections.current.delete(peerId);
        initiators.current.delete(peerId);
        pendingCandidates.current.delete(peerId);
        remoteStreams.current.delete(peerId);
        setRemoteIds((current) => current.filter((id) => id !== peerId));
        return;
      }
      // A disconnected connection can recover without another ontrack event.
      // Keep its audio output mounted and reattach it when connectivity returns.
      if (action === "reattach") attachRemote(peerId);
    };

    if (initiator) void sendOffer(peerId);
    return connection;
  }, [attachRemote, sendOffer]);

  /** Add the candidates that were waiting for the remote description. */
  const flushCandidates = useCallback(async (peerId: string, connection: RTCPeerConnection) => {
    const queue = pendingCandidates.current.get(peerId);
    if (!queue?.length) return;
    pendingCandidates.current.delete(peerId);
    for (const candidate of queue) {
      try {
        await connection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // A stale candidate does not break the connection.
      }
    }
  }, []);

  useEffect(() => {
    remoteIds.forEach((peerId) => attachRemote(peerId));
  }, [remoteIds, attachRemote]);

  // Some browsers block un-muted media until the page receives a user
  // gesture. Retry every remote microphone output on the first interaction.
  useEffect(() => {
    const resumeAudio = () => {
      void resumeMediaOutputs(audioTiles.current.values()).then((blocked) => setSoundBlocked(blocked));
      // The meter needs the same gesture to start reading the microphone.
      const node = micAnalyser.current;
      if (node && node.context.state === "suspended") void node.context.resume().catch(() => undefined);
    };
    window.addEventListener("pointerdown", resumeAudio);
    window.addEventListener("keydown", resumeAudio);
    return () => {
      window.removeEventListener("pointerdown", resumeAudio);
      window.removeEventListener("keydown", resumeAudio);
    };
  }, []);

  // Peers whose remote track is actually live — not just connected.
  const [liveStreams, setLiveStreams] = useState(0);
  useEffect(() => {
    const count = remoteIds.filter((peerId) => {
      const stream = remoteStreams.current.get(peerId);
      return !!stream && stream.getVideoTracks().some((track) => track.readyState === "live");
    }).length;
    setLiveStreams(count);
  }, [remoteIds]);

  /* ------------------------------------------------------------ socket wiring */

  useEffect(() => {
    const socket = liveSocket();
    socketRef.current = socket;

    const handleJoin = (payload: { ok: boolean; error?: string; peers?: SocketPeer[]; status?: string }) => {
      if (!payload.ok) {
        say(payload.error || "The room could not be joined.", "bad");
        return;
      }
      setJoined(true);
      if (payload.status) setStatus(payload.status as LiveClassStatus);
      const list = payload.peers ?? [];
      setPeers(list);
      // In a meeting the newcomer offers to everyone; in a class the students
      // only need the teacher's stream.
      const targets = interactive ? list : list.filter((peer) => peer.role !== "student");
      const limit = interactive ? LIVE_CALL_LIMIT : LIVE_MESH_LIMIT;
      targets.slice(0, limit).forEach((peer) => createConnection(peer.socketId, true));
      if (list.length >= limit) {
        say(
          interactive
            ? `This meeting is full — the first ${limit} people get video.`
            : `This mesh room is full — only the first ${limit} peers get video.`,
          "bad",
        );
      }
    };

    const handlePeerJoin = (peer: SocketPeer) => {
      setPeers((current) => (current.some((item) => item.socketId === peer.socketId) ? current : [...current, peer]));
      // Two students in a viewer class have no reason to talk to each other.
      if (!interactive && peer.role === "student" && role === "student") return;
      // The peer that was already here answers the newcomer's offer.
      createConnection(peer.socketId, false);
    };

    const handlePeerLeave = (peer: { socketId: string }) => {
      setPeers((current) => current.filter((item) => item.socketId !== peer.socketId));
      connections.current.get(peer.socketId)?.close();
      connections.current.delete(peer.socketId);
      initiators.current.delete(peer.socketId);
      pendingCandidates.current.delete(peer.socketId);
      remoteStreams.current.delete(peer.socketId);
      videoTiles.current.delete(peer.socketId);
      audioTiles.current.delete(peer.socketId);
      setRemoteIds((current) => current.filter((id) => id !== peer.socketId));
    };

    const handleSignal = async ({ from, data }: { from: string; data: SignalPayload }) => {
      const connection = connections.current.get(from) ?? createConnection(from, false);
      try {
        if (data.kind === "offer") {
          // Perfect negotiation: when two sides offer at the same moment, the
          // polite one (the lower socket id) steps back and takes the offer.
          const collision = connection.signalingState === "have-local-offer";
          const polite = (socketRef.current?.id ?? "").localeCompare(from) < 0;
          if (collision && !polite) return;
          if (collision) await connection.setLocalDescription({ type: "rollback" });
          await connection.setRemoteDescription(new RTCSessionDescription(data.sdp));
          await flushCandidates(from, connection);
          const answer = await connection.createAnswer();
          await connection.setLocalDescription(answer);
          socket.emit("live:signal", { to: from, data: { kind: "answer", sdp: answer } });
        } else if (data.kind === "answer") {
          // An answer only counts while our own offer is still on the table.
          if (connection.signalingState !== "have-local-offer") return;
          await connection.setRemoteDescription(new RTCSessionDescription(data.sdp));
          await flushCandidates(from, connection);
        } else if (data.kind === "candidate") {
          // A candidate that arrives before the remote description is kept
          // and added as soon as the description is in place.
          if (!connection.remoteDescription) {
            const queue = pendingCandidates.current.get(from) ?? [];
            queue.push(data.candidate);
            pendingCandidates.current.set(from, queue);
          } else {
            await connection.addIceCandidate(new RTCIceCandidate(data.candidate));
          }
        }
      } catch {
        // A candidate that arrives before the description is simply dropped.
      }
    };

    const handleChat = (message: SocketChat) => {
      setMessages((current) =>
        current.some((item) => String(item.id) === String(message.id))
          ? current
          : [...current, { id: message.id, name: message.name, role: message.role, body: message.body, at: message.at }],
      );
    };

    const handleRequest = (payload: { action: string; from: string; role: string; message: string; status?: string; studentId?: number | null; at?: string }) => {
      if (payload.action === "answer") {
        if (studentId && payload.studentId && Number(payload.studentId) !== Number(studentId)) return;
        say(`${payload.from} asks you to answer.`);
        setMessages((current) => [
          ...current,
          {
            id: `question-${Date.now()}`,
            name: payload.from,
            role: "teacher",
            body: payload.message || "Please answer this question.",
            at: payload.at ?? new Date().toISOString(),
          },
        ]);
        return;
      }
      if (payload.action === "decision") return;
      say(`${payload.from} asks to join the class.`);
      setRequests((current) => {
        if (current.some((item) => item.requestedBy === payload.from && item.status === "Pending")) return current;
        const entry: LiveRequest = {
          id: `live-${Number(payload.at ? Date.parse(payload.at) : Date.now())}`,
          studentId: payload.studentId ?? null,
          studentName: payload.from,
          requestedBy: payload.from,
          requestType: "join",
          message: payload.message,
          status: "Pending",
          createdAt: payload.at ?? new Date().toISOString(),
        };
        return [...current, entry];
      });
    };

    const handleScreen = (payload: { on: boolean }) => {
      setTeacherSharing(!!payload.on);
      if (payload.on) say("The teacher is sharing their screen.");
    };

    const handleClass = (payload: { status: LiveClassStatus }) => {
      setStatus(payload.status);
      if (payload.status === "Completed" || payload.status === "Cancelled") {
        say("The live class has ended.");
      }
    };

    socket.on("live:join-result", handleJoin);
    socket.on("live:peer-join", handlePeerJoin);
    socket.on("live:peer-leave", handlePeerLeave);
    socket.on("live:signal", handleSignal);
    socket.on("live:chat", handleChat);
    socket.on("live:request", handleRequest);
    socket.on("live:class", handleClass);
    socket.on("live:screen", handleScreen);

    socket.emit("live:join", { code, name, role, studentId: studentId ?? null, ticket: ticket ?? null }, handleJoin);

    const liveConnections = connections.current;
    const liveRemotes = remoteStreams.current;
    return () => {
      // Leaving the room panel is a real leave: the teacher must not keep
      // seeing this viewer as "watching now".
      socket.emit("live:leave");
      socket.off("live:join-result", handleJoin);
      socket.off("live:peer-join", handlePeerJoin);
      socket.off("live:peer-leave", handlePeerLeave);
      socket.off("live:signal", handleSignal);
      socket.off("live:chat", handleChat);
      socket.off("live:request", handleRequest);
      socket.off("live:class", handleClass);
      socket.off("live:screen", handleScreen);
      liveConnections.forEach((connection) => connection.close());
      liveConnections.clear();
      liveRemotes.clear();
      setRemoteIds([]);
    };
  }, [code, name, role, studentId, ticket, interactive, createConnection, flushCandidates, sendOffer, say]);

  /* -------------------------------------------------- recording & sharing */

  /**
   * MP4 when the browser can mux it, WebM when it cannot. The file name
   * always follows the real container — a WebM is never called an MP4.
   */
  const recordingFormat = useCallback(() => {
    const candidates = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4;codecs=avc1,mp4a.40.2",
      "video/mp4",
    ];
    for (const type of candidates) {
      if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) {
        return { mime: type, extension: "mp4" };
      }
    }
    return { mime: "video/webm;codecs=vp9,opus", extension: "webm" };
  }, []);

  /** What is recorded: the teacher's own camera/screen, or the video a student receives. */
  const recordingSource = useCallback((): MediaStream | null => {
    if (canManage) {
      const screen = screenStream.current;
      if (screen) {
        const tracks: MediaStreamTrack[] = [];
        const screenTrack = screen.getVideoTracks()[0];
        const micTrack = localStream.current?.getAudioTracks()[0] ?? null;
        if (screenTrack) tracks.push(screenTrack);
        if (micTrack) tracks.push(micTrack);
        return tracks.length ? new MediaStream(tracks) : null;
      }
      return localStream.current;
    }
    for (const peerId of remoteIds) {
      const stream = remoteStreams.current.get(peerId);
      if (stream) return stream;
    }
    return null;
  }, [canManage, remoteIds]);

  const uploadRecording = useCallback(async (blob: Blob, name: string, mime: string) => {
    try {
      const form = new FormData();
      form.append("file", new File([blob], name, { type: mime }));
      const response = await fetch(
        `/api/lms/live-classes/recordings?classId=${room?.id ?? 0}&duration=${recordingSecondsRef.current}`,
        { method: "POST", body: form },
      );
      const payload = (await response.json()) as { error?: string; sizeLabel?: string };
      if (!response.ok) throw new Error(payload.error || "The recording could not be saved on the server.");
      say(`The recording is saved with the class (${payload.sizeLabel}).`);
    } catch (error) {
      say(
        error instanceof Error
          ? `The recording stayed on this device — ${error.message}`
          : "The recording stayed on this device.",
        "bad",
      );
    }
  }, [room, say]);

  const startRecording = useCallback(() => {
    const source = recordingSource();
    if (!source || !source.getTracks().length) {
      say(canManage ? "Start the camera or the screen share first." : "The teacher's video has not arrived yet.", "bad");
      return;
    }
    const { mime, extension } = recordingFormat();
    try {
      const instance = new MediaRecorder(source, { mimeType: mime });
      recordingChunks.current = [];
      instance.ondataavailable = (event) => {
        if (event.data && event.data.size) recordingChunks.current.push(event.data);
      };
      instance.onstop = () => {
        const blob = new Blob(recordingChunks.current, { type: mime });
        recordingChunks.current = [];
        if (!blob.size) {
          say("The recording did not capture anything.", "bad");
          return;
        }
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
        const name = `live-class-${code}-${stamp}.${extension}`;
        const url = URL.createObjectURL(blob);
        setRecordingFile({ url, name, size: blob.size });
        // The recording lands in the device downloads straight away.
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        say(`Recording saved as ${name}.`);
        // The teacher's recording is also kept with the class on the server.
        if (canManage && room?.id) void uploadRecording(blob, name, mime);
      };
      instance.start(1000);
      recorder.current = instance;
      setRecording(true);
      setRecordingSeconds(0);
      recordingSecondsRef.current = 0;
      recordingTimer.current = window.setInterval(() => {
        recordingSecondsRef.current += 1;
        setRecordingSeconds(recordingSecondsRef.current);
      }, 1000);
      say("Recording started.");
    } catch {
      say("This browser could not start the recording.", "bad");
    }
  }, [canManage, code, recordingFormat, recordingSource, room?.id, say, uploadRecording]);

  const stopRecording = useCallback(() => {
    recorder.current?.stop();
    recorder.current = null;
    if (recordingTimer.current) {
      window.clearInterval(recordingTimer.current);
      recordingTimer.current = null;
    }
    setRecording(false);
  }, []);

  /**
   * Offer again on one peer — used when a camera is switched on mid-call.
   * The offer waits for the connection to settle so two cameras coming on at
   * the same moment cannot collide.
   */
  const renegotiate = useCallback(async (peerId: string) => {
    const connection = connections.current.get(peerId);
    if (!connection) return;
    // A short, slightly different pause per peer keeps two cameras that come
    // on together from colliding over the same connection.
    await new Promise((resolve) => window.setTimeout(resolve, 150 + Math.random() * 350));
    if (connection.signalingState !== "stable") {
      await new Promise<void>((resolve) => {
        const done = () => {
          connection.removeEventListener("signalingstatechange", done);
          resolve();
        };
        connection.addEventListener("signalingstatechange", done);
        window.setTimeout(() => {
          connection.removeEventListener("signalingstatechange", done);
          resolve();
        }, 2000);
      });
    }
    await sendOffer(peerId);
  }, [sendOffer]);

  /* --------------------------------------------------------- screen sharing */

  const stopScreenShare = useCallback(() => {
    if (!screenStream.current) return;
    const cameraTrack = localStream.current?.getVideoTracks()[0] ?? null;
    connections.current.forEach((connection) => {
      const sender = connection.getSenders().find((item) => item.track?.kind === "video");
      if (sender) void sender.replaceTrack(cameraTrack);
    });
    screenStream.current.getTracks().forEach((track) => track.stop());
    screenStream.current = null;
    if (localVideo.current && localStream.current) localVideo.current.srcObject = localStream.current;
    setScreenSharing(false);
    socketRef.current?.emit("live:screen", { on: false });
    say("Screen sharing stopped.");
  }, [say]);

  const startScreenShare = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: true });
      const screenTrack = stream.getVideoTracks()[0];
      if (!screenTrack) return;
      screenStream.current = stream;
      connections.current.forEach((connection) => {
        const sender = connection.getSenders().find((item) => item.track?.kind === "video");
        if (sender) void sender.replaceTrack(screenTrack);
        else connection.addTrack(screenTrack, stream);
      });
      if (localVideo.current) localVideo.current.srcObject = stream;
      screenTrack.onended = () => stopScreenShare();
      setScreenSharing(true);
      socketRef.current?.emit("live:screen", { on: true });
      say("You are sharing your screen.");
    } catch {
      say("The screen share was cancelled.", "bad");
    }
  }, [say, stopScreenShare]);

  /* ------------------------------------------------------------- camera / mic */

  const stopMicMeter = useCallback(() => {
    if (micTimer.current) {
      window.clearInterval(micTimer.current);
      micTimer.current = null;
    }
    micAnalyser.current?.context.close().catch(() => undefined);
    micAnalyser.current = null;
    micLevels.current = [];
    setMicState("off");
  }, []);

  /**
   * Watch how loud this microphone is. A muted device or a muted browser
   * tab shows up here as "no sound", which is the usual reason a call is
   * silent on the other side while the video keeps running.
   */
  const startMicMeter = useCallback((stream: MediaStream) => {
    stopMicMeter();
    if (!stream.getAudioTracks().length) {
      setMicState("off");
      return;
    }
    try {
      const context = new AudioContext();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      micAnalyser.current = {
        context,
        analyser,
        samples: new Float32Array(new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT)),
      };
      micTimer.current = window.setInterval(() => {
        const node = micAnalyser.current;
        if (!node) return;
        const track = localStream.current?.getAudioTracks()[0];
        if (track && !track.enabled) {
          setMicState("muted");
          return;
        }
        if (node.context.state !== "running") {
          setMicState("off");
          return;
        }
        node.analyser.getFloatTimeDomainData(node.samples);
        micLevels.current.push(audioLevel(node.samples));
        if (micLevels.current.length > 12) micLevels.current.shift();
        const peak = micLevels.current.reduce((highest, value) => Math.max(highest, value), 0);
        if (peak > 0.008) setMicState("live");
        else if (micLevels.current.length >= 12) setMicState("silent");
      }, 300);
    } catch {
      setMicState("off");
    }
  }, [stopMicMeter]);

  /** Ask the browser to start the remote microphones again. */
  const enableSound = useCallback(async () => {
    const blocked = await resumeMediaOutputs(audioTiles.current.values());
    setSoundBlocked(blocked);
    say(
      blocked
        ? "This browser is still blocking the sound — check the site permissions for this page."
        : "The sound is on.",
      blocked ? "bad" : "ok",
    );
  }, [say]);

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      if (!keepCapturedStream(roomMounted.current, stream)) return false;
      localStream.current = stream;
      setStreaming(true);
      startMicMeter(stream);
      if (localVideo.current) localVideo.current.srcObject = stream;
      // Add the tracks to peers that joined before the camera started.
      connections.current.forEach((connection) => {
        stream.getTracks().forEach((track) => {
          const already = connection.getSenders().some((sender) => sender.track === track);
          if (!already) connection.addTrack(track, stream);
        });
      });
      // The peers that joined before the camera started need a new offer,
      // otherwise they never hear about the tracks that were just added.
      connections.current.forEach((_connection, peerId) => {
        void renegotiate(peerId);
      });
      return true;
    } catch {
      say("The camera and microphone could not be opened — check the browser permission.", "bad");
      return false;
    }
  }, [renegotiate, say, startMicMeter]);

  const stopCamera = useCallback(() => {
    localStream.current?.getTracks().forEach((track) => track.stop());
    localStream.current = null;
    setStreaming(false);
    stopMicMeter();
    if (localVideo.current) localVideo.current.srcObject = null;
  }, [stopMicMeter]);

  const toggleCamera = () => {
    const track = localStream.current?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setCameraOn(track.enabled);
  };

  const toggleMic = () => {
    const track = localStream.current?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setMicOn(track.enabled);
  };

  useEffect(() => () => stopCamera(), [stopCamera]);

  /* In a meeting everybody is expected to be seen, so the camera is asked for
     straight away. If the browser blocks it, the button below comes back. */
  useEffect(() => {
    if (!interactive) return;
    const handle = window.setTimeout(() => {
      void startCamera().then((ok) => {
        if (!ok) say("Turn your camera on when you are ready to join the meeting.", "bad");
      });
    }, 400);
    return () => window.clearTimeout(handle);
  }, [interactive, say, startCamera]);

  /* clean up when the room closes */
  useEffect(
    () => () => {
      if (recordingTimer.current) window.clearInterval(recordingTimer.current);
      recorder.current?.stop();
      screenStream.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );

  /* ------------------------------------------------------------------ actions */

  const setClassStatus = async (next: LiveClassStatus) => {
    setStatus(next);
    socketRef.current?.emit("live:class", { status: next });
    try {
      await fetch("/api/lms/live-classes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "status", id: room?.id, status: next }),
      });
    } catch {
      say("The status could not be saved on the server.", "bad");
    }
  };

  const sendMessage = () => {
    const body = draft.trim();
    if (!body) return;
    socketRef.current?.emit("live:chat", { body });
    setDraft("");
  };

  const askStudentToAnswer = async (target: { studentId: number | null; studentName: string }) => {
    const question = interactive
      ? "Please turn on your camera and join the meeting."
      : "Please answer this question.";
    socketRef.current?.emit("live:request", {
      action: "answer",
      studentId: target.studentId,
      message: question,
    });
    await fetch("/api/lms/live-classes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "invite",
        classId: room?.id,
        studentId: target.studentId,
        requestType: "answer",
        message: question,
      }),
    }).catch(() => undefined);
    say(`Question sent to ${target.studentName || "the student"}.`);
  };

  const recordingLabel = `${String(Math.floor(recordingSeconds / 60)).padStart(2, "0")}:${String(recordingSeconds % 60).padStart(2, "0")}`;
  // Students watch the teacher's video; they never publish one.
  const studentPeers = peers.filter((peer) => peer.role === "student");
  const videoPeers = remoteIds.filter((peerId) => {
    const peer = peers.find((item) => item.socketId === peerId);
    return peer ? peer.role !== "student" : false;
  });
  const invitedStudents = requests.filter(
    (item) => item.requestType === "invite" && item.status === "Pending",
  );
  // In a meeting every participant gets a tile, even before their camera is
  // on — that is how a Zoom call looks.
  const tileIds = interactive ? peers.map((peer) => peer.socketId) : videoPeers;

  return (
    <div className={styles.room}>
      <header className={styles.roomHead}>
        <div className={styles.roomTitle}>
          <span className={styles.code}>{code}</span>
          <div>
            <strong>{room?.title ?? "Live class"}</strong>
            <small>
              {room?.teacherName}
              {room?.className ? ` · ${room.className}` : ""}
              {room?.subject ? ` · ${room.subject}` : ""}
            </small>
          </div>
        </div>
        <div className={styles.roomActions}>
          {recording ? (
            <span className={styles.recBadge}>
              <span className={styles.recDot} /> REC {recordingLabel}
            </span>
          ) : null}
          {screenSharing ? <span className={styles.shareBadge}>Sharing screen</span> : null}
          {!canManage && teacherSharing ? <span className={styles.shareBadge}>Teacher is sharing</span> : null}
          <span className={`${styles.status} ${styles[`status${status}`]}`}>{status}</span>
          <button aria-label="Close room" className={styles.close} onClick={onClose} type="button"><X size={16} /></button>
        </div>
      </header>

      {!canManage ? (
        <div className={styles.viewerBanner}>
          <Eye size={14} /> {interactive
            ? "You are in the meeting — turn your camera on and use the chat."
            : "You are watching this class — the teacher shares the video, you use the chat."}
        </div>
      ) : null}
      {!joined ? <div className={styles.notice} role="status">Connecting to the room…</div> : null}
          {notice ? <div className={styles.notice} role="status">{notice}</div> : null}
      {error ? <div className={styles.error} role="alert">{error}</div> : null}

      <div className={styles.body}>
        <section className={styles.stage}>
          <div className={styles.grid}>
            {canManage || interactive ? (
              <div className={styles.tile}>
                <video autoPlay muted playsInline ref={localVideo} />
                {!streaming ? (
                  <div className={styles.tileEmpty}>
                    <Video size={22} />
                    <span>Camera not started</span>
                  </div>
                ) : null}
                <span className={styles.tileName}>{name} (you)</span>
              </div>
            ) : null}

            {tileIds.map((peerId) => {
              const peer = peers.find((item) => item.socketId === peerId);
              const live = remoteIds.includes(peerId);
              return (
                <div className={styles.tile} key={peerId}>
                  {live ? (
                    <>
                      <video
                        autoPlay
                        data-live-video-peer={peerId}
                        muted
                        playsInline
                        ref={(element) => {
                          if (element) {
                            videoTiles.current.set(peerId, element);
                            attachRemote(peerId);
                          } else {
                            videoTiles.current.delete(peerId);
                          }
                        }}
                      />
                      <audio
                        autoPlay
                        data-live-audio-peer={peerId}
                        ref={(element) => {
                          if (element) {
                            audioTiles.current.set(peerId, element);
                            attachRemote(peerId);
                          } else {
                            audioTiles.current.delete(peerId);
                          }
                        }}
                      />
                    </>
                  ) : null}
                  {!live ? (
                    <div className={styles.tileEmpty}>
                      <Video size={22} />
                      <span>{peer?.name ?? "Participant"} — camera off</span>
                    </div>
                  ) : null}
                  <span className={styles.tileName}>{peer?.name ?? "Participant"}</span>
                </div>
              );
            })}

            {/* Students are viewers — they never publish a video. */}
            {canManage && !interactive && studentPeers.length ? (
              <div className={styles.tile}>
                <div className={styles.tileEmpty}>
                  <Users size={22} />
                  <span>
                    {studentPeers.length} student{studentPeers.length === 1 ? "" : "s"} watching
                  </span>
                  <small>{studentPeers.map((peer) => peer.name).join(", ")}</small>
                </div>
              </div>
            ) : null}

            {!canManage && !interactive && !videoPeers.length ? (
              <div className={styles.tile}>
                <div className={styles.tileEmpty}>
                  <CirclePlay size={22} />
                  <span>
                    {status === "Live"
                      ? "Waiting for the teacher's video…"
                      : "The teacher has not started the class yet"}
                  </span>
                </div>
              </div>
            ) : null}
          </div>

          <div className={styles.controls}>
            {micState !== "off" ? (
              <span className={styles.micBadge} data-mic-state={micState}>
                {micState === "live" ? "Mic: live" : micState === "muted" ? "Mic: muted" : "Mic: no sound"}
              </span>
            ) : null}
            {soundBlocked ? (
              <button className={styles.ghost} onClick={() => void enableSound()} type="button">
                Enable sound
              </button>
            ) : null}
            {canManage && status !== "Live" ? (
              <button
                className={styles.primary}
                onClick={() => { void startCamera().then((ok) => { if (ok) void setClassStatus("Live"); }); }}
                type="button"
              >
                <Radio size={15} /> {status === "Completed" ? "Start again" : "Go live"}
              </button>
            ) : null}
            {canManage && status === "Live" && !streaming ? (
              <button className={styles.primary} onClick={() => void startCamera()} type="button">
                <CirclePlay size={15} /> Start camera
              </button>
            ) : null}
            {canManage && status === "Live" ? (
              <button className={styles.primary} onClick={() => void setClassStatus("Completed")} type="button">
                <X size={15} /> End class
              </button>
            ) : null}
            {canManage && streaming ? (
              <>
                <button className={styles.ghost} onClick={toggleCamera} type="button">
                  {cameraOn ? "Camera off" : "Camera on"}
                </button>
                <button className={styles.ghost} onClick={toggleMic} type="button">
                  {micOn ? "Mute" : "Unmute"}
                </button>
                <button
                  className={screenSharing ? styles.shareActive : styles.ghost}
                  onClick={() => { if (screenSharing) stopScreenShare(); else void startScreenShare(); }}
                  type="button"
                >
                  <MonitorUp size={13} /> {screenSharing ? "Stop sharing" : "Share screen"}
                </button>
              </>
            ) : null}
            {!canManage && interactive && !streaming ? (
              <button className={styles.primary} onClick={() => void startCamera()} type="button">
                <CirclePlay size={15} /> Turn on camera
              </button>
            ) : null}
            {!canManage && interactive && streaming ? (
              <>
                <button className={styles.ghost} onClick={toggleCamera} type="button">
                  {cameraOn ? "Camera off" : "Camera on"}
                </button>
                <button className={styles.ghost} onClick={toggleMic} type="button">
                  {micOn ? "Mute" : "Unmute"}
                </button>
              </>
            ) : null}
            {recording ? (
              <button className={styles.danger} onClick={stopRecording} type="button">
                <Square size={13} /> Stop recording
              </button>
            ) : (
              <button className={styles.ghost} onClick={startRecording} type="button">
                <CirclePlay size={13} /> Record
              </button>
            )}

            <span className={styles.peers}>
              <Users size={14} /> {peers.length + 1} in room
              {canManage ? ` · ${studentPeers.length} ${interactive ? (studentPeers.length === 1 ? "student" : "students") : "watching"}` : ""}
              {streaming ? " · you are live" : liveStreams ? " · teacher is live" : ""}
            </span>
          </div>
          {recordingFile ? (
            <div className={styles.recordSaved}>
              <Download size={13} />
              <span>
                {recordingFile.name} · {(recordingFile.size / 1048576).toFixed(1)} MB
              </span>
              <a href={recordingFile.url} download={recordingFile.name}>Download again</a>
            </div>
          ) : null}
        </section>

        <aside className={styles.side}>
          {canManage && (studentPeers.length || invitedStudents.length) ? (
            <div className={styles.requests}>
              <span className={styles.sideTitle}><Users size={14} /> Students</span>
              {studentPeers.map((peer) => (
                <div className={styles.request} key={peer.socketId}>
                  <div>
                    <strong>{peer.name}</strong>
                    <small>watching now</small>
                  </div>
                  <span className={styles.requestActions}>
                    <button
                      onClick={() => void askStudentToAnswer({ studentId: peer.studentId ?? null, studentName: peer.name })}
                      type="button"
                    >
                      Ask
                    </button>
                  </span>
                </div>
              ))}
              {invitedStudents.map((request) => (
                <div className={styles.request} key={String(request.id)}>
                  <div>
                    <strong>{request.studentName || "Student"}</strong>
                    <small>invited — has not joined yet</small>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className={styles.chat}>
            <span className={styles.sideTitle}><MessageSquare size={14} /> Class chat</span>
            <div className={styles.chatList}>
              {messages.length ? messages.map((message) => (
                <p className={styles.chatMessage} key={String(message.id)}>
                  <strong>{message.name}</strong>
                  <span>{message.body}</span>
                </p>
              )) : <p className={styles.chatEmpty}>No messages yet — say hello to the class.</p>}
            </div>
            <div className={styles.chatInput}>
              <input
                aria-label="Message the class"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") sendMessage(); }}
                placeholder="Message the class…"
                value={draft}
              />
              <button aria-label="Send message" onClick={sendMessage} type="button"><Send size={14} /></button>
            </div>
          </div>

          <div className={styles.participants}>
            <span className={styles.sideTitle}><Users size={14} /> In the room</span>
            <ul>
              {peers.map((peer) => (
                <li key={peer.socketId}>
                  <span className={styles.dot} data-role={peer.role} />
                  {peer.name} <small>{peer.role}</small>
                </li>
              ))}
              <li><span className={styles.dot} data-role={role} /> {name} <small>you</small></li>
            </ul>
          </div>

          <button className={styles.leave} onClick={onClose} type="button"><LogOut size={14} /> Leave room</button>
        </aside>
      </div>
    </div>
  );
}
