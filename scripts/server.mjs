/**
 * EduFusion Suite — dev/prod server with the live-class socket attached.
 *
 * Next handles every page and API route; the same HTTP server also carries
 * the Socket.IO endpoint used by the live classroom (WebRTC signalling, chat,
 * join requests and class status). A separate socket server would break the
 * single-origin rule for the browser, which is why the socket lives here.
 *
 *   node scripts/server.mjs
 */
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { verifyLiveTicket } from "../src/lib/live-ticket.ts";
import next from "next";
import { Server } from "socket.io";
import mysql from "mysql2/promise";

if (existsSync(".env.local")) loadEnvFile(".env.local");

// "node scripts/server.mjs --prod" runs the production build; without the
// flag it runs Next in development mode.
const dev = !process.argv.includes("--prod") && process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT || 3000);
const hostname = process.env.HOST || "localhost";

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

/* ------------------------------------------------------------------ database */

const pool = mysql.createPool({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "schoollms",
  connectionLimit: 6,
  waitForConnections: true,
});

const query = async (sql, params = []) => {
  const [rows] = await pool.query(sql, params);
  return rows;
};

/* ------------------------------------------------------------------ session */

/**
 * The staff session, verified exactly like the app does (HMAC over the
 * payload with AUTH_SECRET). The socket needs it so that only a signed-in
 * teacher can start a class, accept a student or end the session.
 */
function verifySession(token) {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = createHmac("sha256", process.env.AUTH_SECRET || "").update(body).digest("base64url");
  if (expected.length !== mac.length) return null;
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function sessionFromCookies(header) {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "ef_session") return verifySession(decodeURIComponent(rest.join("=")));
  }
  return null;
}

const isStaff = (user) => !!user && ["admin", "teacher", "staff", "principal"].includes(String(user.role).toLowerCase());

/* -------------------------------------------------------------- room helpers */

/** Short, human-typeable room code: 6 letters, no ambiguous characters. */
const roomCode = () => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i += 1) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return code;
};

async function uniqueRoomCode() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = roomCode();
    const rows = await query("SELECT id FROM live_classes WHERE room_code = ? LIMIT 1", [code]);
    if (!rows.length) return code;
  }
  return `${roomCode()}${Date.now() % 100}`;
}

async function recordParticipant(classId, participant) {
  await query(
    `INSERT INTO live_class_participants (class_id, socket_id, user_id, student_id, name, role, joined_at)
     VALUES (?,?,?,?,?,?,NOW())
     ON DUPLICATE KEY UPDATE socket_id = VALUES(socket_id), name = VALUES(name), role = VALUES(role), joined_at = NOW(), left_at = NULL`,
    [classId, participant.socketId, participant.userId || null, participant.studentId || null, participant.name, participant.role],
  );
}

async function clearParticipant(socketId) {
  await query(
    "UPDATE live_class_participants SET left_at = NOW() WHERE socket_id = ? AND left_at IS NULL",
    [socketId],
  );
}

async function saveMessage(classId, message) {
  await query(
    "INSERT INTO live_class_messages (class_id, name, role, body) VALUES (?,?,?,?)",
    [classId, message.name, message.role, message.body],
  );
}

/* ---------------------------------------------------------------- starting up */

await app.prepare();

const httpServer = createServer((req, res) => handle(req, res));
const io = new Server(httpServer, {
  path: "/api/live/socket",
  cors: { origin: true, credentials: true },
  maxHttpBufferSize: 1e6,
});

// The API routes run inside this same process, so they can reach the socket
// through the global bridge to broadcast a room event after a decision.
globalThis.__liveIo = io;

io.on("connection", (socket) => {
  socket.data.code = null;
  socket.data.participant = null;
  // The web room carries the session cookie; the teacher app carries the
  // same signed session in the socket auth (or the X-Ef-Session header),
  // because a phone keeps no cookies. Same token, same verification.
  socket.data.user =
    sessionFromCookies(socket.handshake.headers.cookie) ||
    verifySession(String(socket.handshake.auth?.session || socket.handshake.headers["x-ef-session"] || ""));

  socket.on("live:join", async (payload, ack) => {
    const code = String(payload?.code || "").trim().toUpperCase();
    const staff = socket.data.user;
    const ticket = verifyLiveTicket(payload?.ticket);

    try {
      const classes = await query("SELECT id, title, status FROM live_classes WHERE room_code = ? LIMIT 1", [code]);
      const live = classes[0];
      if (!live) {
        ack?.({ ok: false, error: "That class code does not match any live class." });
        return;
      }

      // A teacher needs a staff session; a student needs the ticket that was
      // issued when their admission number was checked.
      if (isStaff(staff)) {
        socket.data.role = "teacher";
      } else if (ticket && ticket.classId === Number(live.id)) {
        socket.data.role = "student";
      } else {
        ack?.({ ok: false, error: "This class needs a staff session or a valid student pass." });
        return;
      }

      const role = socket.data.role;
      const name = isStaff(staff)
        ? String(staff.name || "Teacher").slice(0, 80)
        : String(ticket?.name || payload?.name || "Student").slice(0, 80);

      socket.data.code = code;
      socket.data.participant = {
        socketId: socket.id,
        name,
        role,
        userId: isStaff(staff) ? Number(staff.id) : null,
        studentId: role === "student" ? Number(ticket?.studentId || 0) : null,
      };
      await socket.join(code);
      await recordParticipant(live.id, socket.data.participant);

      const peers = [];
      for (const peer of await io.in(code).fetchSockets()) {
        if (peer.id === socket.id || !peer.data.participant) continue;
        peers.push({ socketId: peer.id, ...peer.data.participant, socketId: peer.id });
      }

      socket.to(code).emit("live:peer-join", { ...socket.data.participant, socketId: socket.id });
      ack?.({ ok: true, classId: live.id, title: live.title, status: live.status, peers });
    } catch (error) {
      ack?.({ ok: false, error: "The live class could not be opened." });
    }
  });

  socket.on("live:signal", (payload) => {
    const to = String(payload?.to || "");
    if (!to || !socket.data.code) return;
    io.to(to).emit("live:signal", { from: socket.id, data: payload?.data });
  });

  socket.on("live:chat", async (payload) => {
    const body = String(payload?.body || "").trim().slice(0, 500);
    if (!body || !socket.data.code || !socket.data.participant) return;
    const message = {
      id: `${socket.id}-${Date.now()}`,
      name: socket.data.participant.name,
      role: socket.data.participant.role,
      body,
      at: new Date().toISOString(),
    };
    io.to(socket.data.code).emit("live:chat", message);
    const classes = await query("SELECT id FROM live_classes WHERE room_code = ? LIMIT 1", [socket.data.code]);
    if (classes[0]) await saveMessage(classes[0].id, message).catch(() => undefined);
  });

  socket.on("live:request", async (payload) => {
    if (!socket.data.code || !socket.data.participant) return;
    // Students watch and chat; only a teacher asks a student to answer.
    const action = payload?.action === "answer" ? "answer" : null;
    if (!action || !isStaff(socket.data.user)) return;
    const classes = await query("SELECT id FROM live_classes WHERE room_code = ? LIMIT 1", [socket.data.code]);
    const live = classes[0];
    if (!live) return;
    const target = payload?.studentId ? Number(payload.studentId) : null;
    await query(
      `INSERT INTO live_class_requests (class_id, student_id, requested_by, requested_by_role, request_type, message, status)
       VALUES (?,?,?,?,?,?,'Pending')`,
      [
        live.id,
        target,
        socket.data.participant.name,
        socket.data.participant.role,
        action,
        String(payload?.message || "").slice(0, 255),
      ],
    );
    io.to(socket.data.code).emit("live:request", {
      action,
      from: socket.data.participant.name,
      role: socket.data.participant.role,
      studentId: target,
      message: String(payload?.message || "").slice(0, 255),
      at: new Date().toISOString(),
    });
  });

  socket.on("live:screen", (payload) => {
    if (!socket.data.code || !isStaff(socket.data.user)) return;
    io.to(socket.data.code).emit("live:screen", {
      on: !!payload?.on,
      by: socket.data.participant?.name || "",
    });
  });

  socket.on("live:decision", async (payload) => {
    if (!socket.data.code || !isStaff(socket.data.user)) return;
    io.to(socket.data.code).emit("live:request", {
      action: "decision",
      status: payload?.status === "Accepted" ? "Accepted" : "Declined",
      studentId: payload?.studentId ?? null,
      from: socket.data.participant?.name || "",
      role: socket.data.participant?.role || "teacher",
      message: "",
      at: new Date().toISOString(),
    });
  });

  socket.on("live:class", async (payload) => {
    if (!socket.data.code || !isStaff(socket.data.user)) return;
    const status = ["Scheduled", "Live", "Completed", "Cancelled"].includes(payload?.status) ? payload.status : null;
    if (!status) return;
    const classes = await query("SELECT id FROM live_classes WHERE room_code = ? LIMIT 1", [socket.data.code]);
    if (classes[0]) {
      await query("UPDATE live_classes SET status = ?, updated_at = NOW() WHERE id = ?", [status, classes[0].id]);
    }
    io.to(socket.data.code).emit("live:class", { status, by: socket.data.participant?.name || "" });
  });

  // A viewer who leaves the room (the panel is closed) is still on the same
  // socket, so the room has to be told explicitly — otherwise the teacher
  // keeps seeing them as "watching now".
  socket.on("live:leave", async () => {
    if (!socket.data.code || !socket.data.participant) return;
    const code = socket.data.code;
    socket.to(code).emit("live:peer-leave", { socketId: socket.id });
    await clearParticipant(socket.id).catch(() => undefined);
    socket.data.participant = null;
    socket.data.code = null;
    // socket.leave() returns void in some Socket.IO versions, so it is not
    // chained as a promise here.
    try { socket.leave(code); } catch { /* the socket is going away anyway */ }
  });

  socket.on("disconnect", async () => {
    if (!socket.data.code) return;
    socket.to(socket.data.code).emit("live:peer-leave", { socketId: socket.id });
    await clearParticipant(socket.id).catch(() => undefined);
  });
});

httpServer.listen(port, () => {
  console.log(`> EduFusion Suite ready on http://${hostname}:${port} (live socket on /api/live/socket)`);
});

const shutdown = () => {
  io.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
