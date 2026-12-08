import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { sendSms } from "@/lib/sms-provider";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const text = (value: unknown, max = 255) => typeof value === "string" ? value.trim().slice(0, max) : "";
const pad = (value: number) => String(value).padStart(2, "0");
const isoDate = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const validDate = (value: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(text(value, 10)) ? text(value, 10) : "";

type StaffRow = {
  id: number; employeeId: string; name: string; dateOfBirth: string; mobile: string;
  email: string; departmentName: string; campus: string; designation: string;
};

async function settings() {
  const [rows] = await db.query(
    "SELECT setting_key AS settingKey, setting_value AS settingValue FROM school_settings WHERE setting_key IN ('staff_birthday_window_days', 'staff_birthday_greeting_template')",
  );
  const values = Object.fromEntries((rows as { settingKey: string; settingValue: string }[]).map((row) => [row.settingKey, row.settingValue]));
  const days = Math.min(31, Math.max(0, Number(values.staff_birthday_window_days) || 0));
  return { days, template: values.staff_birthday_greeting_template || "Happy Birthday {staff_name}! Wishing you a wonderful year ahead from everyone at {school}." };
}

function occurrence(dateOfBirth: string, year: number) {
  return `${year}-${dateOfBirth.slice(5)}`;
}

function fallsBetween(dateOfBirth: string, from: string, to: string) {
  const startYear = Number(from.slice(0, 4));
  const endYear = Number(to.slice(0, 4));
  for (let year = startYear; year <= endYear; year += 1) {
    const date = occurrence(dateOfBirth, year);
    if (date >= from && date <= to) return date;
  }
  return "";
}

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "s.campus");

  try {
    const config = await settings();
    const now = new Date();
    const today = isoDate(now);
    const windowEndDate = new Date(now);
    windowEndDate.setDate(windowEndDate.getDate() + config.days);
    const configuredTo = isoDate(windowEndDate);
    const windowLabel = config.days === 0 ? "Today only" : `Today through the next ${config.days} day${config.days === 1 ? "" : "s"}`;

    if (params.get("summary") === "1") {
      const [rows] = await db.query(
        `SELECT COUNT(*) AS total FROM staff s
         WHERE s.status = 'Active' AND s.dob IS NOT NULL
           AND MONTH(s.dob) = MONTH(CURDATE()) AND DAY(s.dob) = DAY(CURDATE())
           ${scope.sql ? `AND ${scope.sql}` : ""}`,
        scope.values,
      );
      return NextResponse.json({ todayCount: Number((rows as { total: number }[])[0]?.total ?? 0), windowDays: config.days, windowLabel: `Configured birthday window: ${windowLabel}` });
    }

    if (params.get("log") === "1") {
      const [rows] = await db.query(
        `SELECT g.id, s.employee_id AS employeeId, CONCAT_WS(' ', s.first_name, NULLIF(s.last_name, '')) AS name,
                g.channel, g.status, COALESCE(g.recipient, '') AS recipient,
                COALESCE(g.error, '') AS error, g.sent_by AS sentBy,
                DATE_FORMAT(g.sent_at, '%Y-%m-%d %H:%i') AS sentAt
         FROM staff_birthday_greetings g JOIN staff s ON s.id = g.staff_id
         ${scope.sql ? `WHERE ${scope.sql}` : ""}
         ORDER BY g.sent_at DESC LIMIT 200`,
        scope.values,
      );
      return NextResponse.json({ logs: rows });
    }

    const conditions = ["s.status = 'Active'", "s.dob IS NOT NULL"];
    const values: (string | number)[] = [];
    if (scope.sql) { conditions.push(scope.sql); values.push(...scope.values); }
    const campus = text(params.get("campus"), 100);
    const department = Number(params.get("department"));
    if (campus) { conditions.push("s.campus = ?"); values.push(campus); }
    if (Number.isInteger(department) && department > 0) { conditions.push("s.department_id = ?"); values.push(department); }

    const [staffRows] = await db.query(
      `SELECT s.id, s.employee_id AS employeeId,
              CONCAT_WS(' ', s.first_name, NULLIF(s.last_name, '')) AS name,
              DATE_FORMAT(s.dob, '%Y-%m-%d') AS dateOfBirth,
              s.mobile, COALESCE(s.email, '') AS email,
              COALESCE(d.name, 'Unassigned') AS departmentName,
              s.campus, s.designation
       FROM staff s LEFT JOIN departments d ON d.id = s.department_id
       WHERE ${conditions.join(" AND ")} ORDER BY MONTH(s.dob), DAY(s.dob), name`,
      values,
    );

    const monthRaw = params.get("month");
    const month = monthRaw && /^\d{1,2}$/.test(monthRaw) ? Number(monthRaw) : null;
    if (month !== null && (month < 1 || month > 12)) return NextResponse.json({ error: "Invalid month." }, { status: 400 });
    const requestedFrom = validDate(params.get("from"));
    const requestedTo = validDate(params.get("to"));
    const from = requestedFrom && requestedTo ? requestedFrom : today;
    const to = requestedFrom && requestedTo ? requestedTo : configuredTo;
    const year = now.getFullYear();

    const [greetingRows] = await db.query(
      `SELECT staff_id AS staffId,
              MAX(CASE WHEN status IN ('Sent', 'Printed') THEN 1 ELSE 0 END) AS greeted,
              SUBSTRING_INDEX(GROUP_CONCAT(status ORDER BY id DESC), ',', 1) AS status
       FROM staff_birthday_greetings WHERE greeting_year = ? GROUP BY staff_id`,
      [year],
    );
    const greetingByStaff = new Map(
      (greetingRows as { staffId: number; greeted: number; status: string }[]).map((row) => [row.staffId, row]),
    );

    const birthdays = (staffRows as StaffRow[]).flatMap((row) => {
      const dobMonth = Number(row.dateOfBirth.slice(5, 7));
      const birthdayDate = month !== null ? (dobMonth === month ? occurrence(row.dateOfBirth, year) : "") : fallsBetween(row.dateOfBirth, from, to);
      if (!birthdayDate) return [];
      return [{
        ...row,
        birthdayDate,
        birthdayLabel: `${Number(row.dateOfBirth.slice(8, 10))} ${MONTHS[dobMonth - 1]}`,
        turningAge: Number(birthdayDate.slice(0, 4)) - Number(row.dateOfBirth.slice(0, 4)),
        greeted: Boolean(greetingByStaff.get(row.id)?.greeted),
        greetingStatus: greetingByStaff.get(row.id)?.status ?? "Not sent",
        isToday: row.dateOfBirth.slice(5) === today.slice(5),
      }];
    });

    return NextResponse.json({
      birthdays,
      total: birthdays.length,
      todayCount: birthdays.filter((row) => row.isToday).length,
      greetedCount: birthdays.filter((row) => row.greeted).length,
      from: month !== null ? "" : from,
      to: month !== null ? "" : to,
      month,
      settings: { windowDays: config.days, windowLabel, template: config.template },
    });
  } catch (error) {
    console.error("Staff birthdays query failed:", error);
    return NextResponse.json({ error: "Staff birthdays could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid greeting payload." }, { status: 400 });
  const staffIds = Array.isArray(body.staffIds) ? body.staffIds.map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, 200) : [];
  if (!staffIds.length) return NextResponse.json({ error: "Select at least one staff member." }, { status: 400 });
  const channel = (["SMS", "WhatsApp", "Card"] as const).includes(String(body.channel) as "SMS") ? String(body.channel) as "SMS" | "WhatsApp" | "Card" : "Card";
  const config = await settings();
  const message = text(body.message, 1000) || config.template;
  const year = new Date().getFullYear();
  const placeholders = staffIds.map(() => "?").join(",");
  const [rows] = await db.query(
    `SELECT id, CONCAT_WS(' ', first_name, NULLIF(last_name, '')) AS name, mobile, COALESCE(email, '') AS email, campus
     FROM staff WHERE status = 'Active' AND id IN (${placeholders})`, staffIds,
  );
  const results: { id: number; name: string; status: string; reason?: string }[] = [];

  for (const staff of rows as { id: number; name: string; mobile: string; email: string; campus: string }[]) {
    const filled = message.replace(/\{staff_name\}/g, staff.name).replace(/\{school\}/g, process.env.SCHOOL_NAME || "the school").replace(/\{campus\}/g, staff.campus);
    let status = channel === "Card" ? "Printed" : "Failed";
    let error = "";
    if (channel === "SMS") {
      const sent = await sendSms(staff.mobile, filled);
      status = sent.ok ? "Sent" : "Failed";
      error = sent.ok ? "" : sent.error;
    } else if (channel === "WhatsApp") {
      error = "WhatsApp provider is not configured.";
    }
    try {
      await db.query(
        `INSERT INTO staff_birthday_greetings (staff_id, greeting_year, channel, status, recipient, body, error, sent_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [staff.id, year, channel, status, channel === "Card" ? null : staff.mobile, filled, error || null, user.name],
      );
      results.push({ id: staff.id, name: staff.name, status, reason: error || undefined });
    } catch (insertError) {
      throw insertError;
    }
  }
  return NextResponse.json({ results });
}
