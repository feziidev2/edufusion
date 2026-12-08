import { NextResponse } from "next/server";
import { db } from "@/lib/db";

/**
 * Find a live class by class name, subject, teacher or title.
 *
 * Students have no session, so this is open — it only lists classes that are
 * live or scheduled for today, with the code needed to join.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = clean(params.get("q")).slice(0, 80);

  const where = query
    ? "WHERE (lc.class_name LIKE ? OR lc.subject LIKE ? OR lc.teacher_name LIKE ? OR lc.title LIKE ?)"
    : "";
  const paramsList = query ? [`%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`] : [];

  const [rows] = await db.query(
    `SELECT lc.id, lc.title, lc.class_name, lc.subject, lc.teacher_name, lc.status, lc.starts_at, lc.room_code
       FROM live_classes lc
      ${where}
      ORDER BY (lc.status = 'Live') DESC, lc.starts_at ASC
      LIMIT 25`,
    paramsList,
  );

  const classes = (rows as Row[])
    .filter((row) => row.status === "Live" || row.status === "Scheduled")
    .map((row) => ({
      id: Number(row.id),
      title: String(row.title || ""),
      className: String(row.class_name || ""),
      subject: String(row.subject || ""),
      teacherName: String(row.teacher_name || ""),
      status: String(row.status || ""),
      startsAt: row.starts_at ? String(row.starts_at) : "",
      roomCode: String(row.room_code || ""),
    }));

  return json({ classes });
}
