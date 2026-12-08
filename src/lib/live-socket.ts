"use client";

import { io, type Socket } from "socket.io-client";

/**
 * Live classroom socket.
 *
 * One connection per browser tab carries the WebRTC signalling, the chat, the
 * join requests and the class status. It rides on the same origin as the app
 * (scripts/server.mjs attaches Socket.IO to the Next server), so no extra
 * host, port or CORS setup is involved.
 */

export const LIVE_SOCKET_PATH = "/api/live/socket";

let connection: Socket | null = null;

export function liveSocket(): Socket {
  if (!connection) {
    connection = io({
      path: LIVE_SOCKET_PATH,
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionDelay: 700,
      timeout: 8000,
    });
  }
  return connection;
}

export function closeLiveSocket() {
  if (!connection) return;
  connection.removeAllListeners();
  connection.disconnect();
  connection = null;
}

export type SocketPeer = {
  socketId: string;
  name: string;
  role: "teacher" | "admin" | "student";
  userId?: number | null;
  studentId?: number | null;
};

export type SocketChat = {
  id: string | number;
  name: string;
  role: string;
  body: string;
  at: string;
};

export type SocketRequest = {
  action: "join" | "answer";
  from: string;
  role: string;
  studentId?: number | null;
  message: string;
  at: string;
};

export type SignalPayload =
  | { kind: "offer"; sdp: RTCSessionDescriptionInit }
  | { kind: "answer"; sdp: RTCSessionDescriptionInit }
  | { kind: "candidate"; candidate: RTCIceCandidateInit };
