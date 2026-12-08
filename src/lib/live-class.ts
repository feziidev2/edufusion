/**
 * Live classroom — shared contract.
 *
 * A live class is a room (short code) inside the school. A teacher or an
 * admin starts it and streams video over WebRTC; students join the room,
 * watch the teacher's video and talk in the side chat. Students never send
 * video — they are viewers. Nothing here reaches out to a third party: the
 * streaming and the signalling both stay on this server.
 */

export const liveClassStatuses = ["Scheduled", "Live", "Completed", "Cancelled"] as const;
export type LiveClassStatus = typeof liveClassStatuses[number];

export const liveParticipantRoles = ["teacher", "admin", "student"] as const;
export type LiveParticipantRole = typeof liveParticipantRoles[number];

export type LiveClassSummary = {
  id: number;
  title: string;
  roomCode: string;
  courseTitle: string;
  className: string;
  subject: string;
  teacherName: string;
  campus: string;
  startsAt: string;
  startsDay: string;
  startsTime: string;
  durationMinutes: number;
  meetingLink: string;
  status: LiveClassStatus;
  notes: string;
  participants: number;
  pendingRequests: number;
};

export type LiveMessage = {
  id: string | number;
  name: string;
  role: string;
  body: string;
  at: string;
};

export type LiveRequest = {
  id: number | string;
  studentId: number | null;
  studentName: string;
  requestedBy: string;
  requestType: "invite" | "join" | "answer";
  message: string;
  status: "Pending" | "Accepted" | "Declined";
  createdAt: string;
};

/** A mesh keeps every peer connected to every other peer, so it is capped. */
export const LIVE_MESH_LIMIT = 6;
/** A video call is a meeting, so it holds more people than a viewer class. */
export const LIVE_CALL_LIMIT = 12;

/** How long a room stays open for late arrivals after it ended. */
export const liveRoomCodeLength = 6;

export const liveStatusTone = (status: LiveClassStatus) =>
  status === "Live" ? "live" : status === "Scheduled" ? "scheduled" : status === "Completed" ? "done" : "cancelled";
