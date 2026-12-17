import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db } from "@/lib/db";

/**
 * Find a live class by class name, subject, teacher or title.
 *
 * Students have no session, so this is open — it only lists classes that are
 * live or scheduled for today, with the code needed to join.
 */

type Row = Record<string, unknown>;

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = clean(params.get("q")).slice(0, 80);

  // A class code (the link a teacher shares, /live/join/CODE) is how a
  // student finds their room far more often than by name, so the room
  // code is searched too — and an exact code match comes first.
  const where = query
    ? "WHERE (lc.class_name LIKE ? OR lc.subject LIKE ? OR lc.teacher_name LIKE ? OR lc.title LIKE ? OR lc.room_code LIKE ?)"
    : "";
  const paramsList = query ? [`%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`] : [];

  const [rows] = await db.query(
    `SELECT lc.id, lc.kind, lc.title, lc.class_name, lc.subject, lc.teacher_name, lc.status, lc.starts_at, lc.room_code
       FROM live_classes lc
      ${where}
      ORDER BY ${query ? "(lc.room_code = ?) DESC," : ""} (lc.status = 'Live') DESC, lc.starts_at ASC
      LIMIT 25`,
    query ? [query.toUpperCase(), ...paramsList] : paramsList,
  );

  const classes = (rows as Row[])
    .filter((row) => row.status === "Live" || row.status === "Scheduled")
    .map((row) => ({
      id: Number(row.id),
      kind: String(row.kind || "class"),
      title: String(row.title || ""),
      className: String(row.class_name || ""),
      subject: String(row.subject || ""),
      teacherName: String(row.teacher_name || ""),
      status: String(row.status || ""),
      startsAt: row.starts_at ? String(row.starts_at) : "",
      roomCode: String(row.room_code || ""),
    }));

  // The mobile app's code screen reads this from its own origin.
  return corsResponse(request, json({ classes }));
}
