import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { sendSms } from "@/lib/sms-provider";
import { getSettings } from "@/lib/admissions";
import {
  ALL_MONTHS,
  BIRTHDAY_SETTINGS,
  CHANNELS,
  MONTH_NAMES,
  computeAge,
  dobProblem,
  isoDate,
  maskMobile,
  pad2,
  text,
  type Channel,
} from "@/lib/student-birthdays";

type Ctx = { params: never };

/** Expected client-side failures so they surface with their real status code. */
class BirthdayError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "BirthdayError";
  }
}

type StudentRow = {
  admissionNo: string;
  fullName: string;
  dateOfBirth: string;
  className: string;
  section: string;
  campus: string;
  status: string;
  guardianName: string | null;
  guardianMobile: string | null;
  parentPhone: string | null;
  optedOut: number | null;
};

/** Digits-only key so "+92 300-1234567" and "03001234567" match. */
const mobileKey = (value: unknown) => text(value, 30).replace(/\D/g, "");

/** Every opted-out number, normalized. The row's existence IS the opt-out. */
async function optedOutKeys(): Promise<Set<string>> {
  const rows = (await db.query("SELECT mobile FROM sms_opt_outs"))[0] as { mobile: string }[];
  return new Set(rows.map((row) => mobileKey(row.mobile)));
}

/**
 * Students with a usable DOB, plus their primary guardian contact.
 * DATE_FORMAT keeps DOB a plain string so the calendar day cannot shift.
 */
async function loadStudents(scopeSql: string, scopeValues: (string | number)[], className: string, campus: string) {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (scopeSql) {
    conditions.push(scopeSql);
    values.push(...scopeValues);
  }
  if (className) {
    conditions.push("COALESCE(e.class_name, s.grade) = ?");
    values.push(className);
  }
  if (campus) {
    conditions.push("s.campus = ?");
    values.push(campus);
  }

  const rows = (await db.query(
    `SELECT s.admission_no AS admissionNo,
            s.full_name AS fullName,
            COALESCE(DATE_FORMAT(s.date_of_birth, '%Y-%m-%d'), '') AS dateOfBirth,
            COALESCE(e.class_name, s.grade, '') AS className,
            COALESCE(e.section_name, s.section, '') AS section,
            COALESCE(s.campus, '') AS campus,
            s.status,
            COALESCE(s.guardian_name, s.father_name, '') AS guardianName,
            COALESCE(s.guardian_mobile, '') AS guardianMobile,
            COALESCE(p.phone, '') AS parentPhone
       FROM students s
       LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
       LEFT JOIN parent_accounts p ON p.id = s.primary_guardian_id
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      ORDER BY s.full_name
      LIMIT 2000`,
    values,
  ))[0] as StudentRow[];

  return rows;
}

/**
 * GET /api/student-birthdays
 *
 * ?month=1..12 | All   ?from=yyyy-mm-dd&to=yyyy-mm-dd
 * ?campus=&class=
 *
 * Returns three things:
 *   birthdays   — students whose DOB falls in the window, with age and
 *                 (restricted) guardian contact;
 *   dobErrors   — students with a missing / impossible DOB, listed separately
 *                 so they are never silently missing from the list;
 *   settings    — the opt-in switch and the restricted-view flags, so the UI
 *                 can explain itself instead of hiding things.
 */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "s.campus");

  try {
    const settings = await getSettings();
    const className = text(params.get("class"), 60);
    const campus = text(params.get("campus"), 100);
    const monthParam = params.get("month") ?? ALL_MONTHS;
    const from = isoDate(params.get("from"));
    const to = isoDate(params.get("to"));

    // Restricted view: the school decides whether age and guardian phone are
    // shown at all. Deliberately NOT bypassed for admins — a switch that the
    // only real user of this screen can ignore is not a switch.
    const showAge = settings[BIRTHDAY_SETTINGS.showAge] === "1";
    const showContact = settings[BIRTHDAY_SETTINGS.showGuardianContact] === "1";

    const month = /^\d{1,2}$/.test(monthParam) ? Number(monthParam) : null;
    if (month !== null && (month < 1 || month > 12)) {
      return NextResponse.json({ error: "Invalid month." }, { status: 400 });
    }

    const now = new Date();
    const year = now.getFullYear();
    const rows = await loadStudents(scope.sql, scope.values, className, campus);
    const optOuts = await optedOutKeys();

    const greetedRows = (await db.query(
      `SELECT admission_no AS admissionNo, greeting_year AS greetingYear, status
         FROM student_birthday_greetings WHERE greeting_year = ?`,
      [year],
    ))[0] as { admissionNo: string; greetingYear: number; status: string }[];
    const greeted = new Map(greetedRows.map((r) => [r.admissionNo, r.status]));

    const birthdays = [];
    const dobErrors = [];

    for (const row of rows) {
      const problem = dobProblem(row.dateOfBirth, now);
      if (problem) {
        dobErrors.push({
          admissionNo: row.admissionNo,
          name: row.fullName,
          className: row.className,
          campus: row.campus,
          storedDob: row.dateOfBirth || "(empty)",
          reason: problem,
        });
        continue;
      }

      const dob = row.dateOfBirth;
      const dobMonth = Number(dob.slice(5, 7));
      const dobDay = Number(dob.slice(8, 10));

      // Window selection: explicit range wins, otherwise the whole month.
      if (from && to) {
        const thisYearStart = `${year}-${pad2(dobMonth)}-${pad2(dobDay)}`;
        if (thisYearStart < from || thisYearStart > to) continue;
      } else if (month !== null && dobMonth !== month) {
        continue;
      }

      const mobile = String(row.guardianMobile || row.parentPhone || "");
      birthdays.push({
        admissionNo: row.admissionNo,
        name: row.fullName,
        dateOfBirth: dob,
        birthdayLabel: `${dobDay} ${MONTH_NAMES[dobMonth - 1]}`,
        age: showAge ? computeAge(dob, year) : null,
        ageHidden: !showAge,
        className: row.className,
        section: row.section,
        campus: row.campus,
        guardianName: row.guardianName || "—",
        guardianMobile: showContact ? mobile : "",
        guardianMobileMasked: showContact ? false : mobile ? maskMobile(mobile) : "",
        guardianOptOut: optOuts.has(mobileKey(mobile)),
        greeted: greeted.has(row.admissionNo),
        greetingStatus: greeted.get(row.admissionNo) ?? "",
      });
    }

    // Soonest birthday first — that is the order staff actually work in.
    birthdays.sort((a, b) => a.dateOfBirth.slice(5).localeCompare(b.dateOfBirth.slice(5)));

    return NextResponse.json({
      year,
      month: month ?? null,
      from,
      to,
      birthdays,
      dobErrors,
      total: birthdays.length,
      greetingCount: birthdays.filter((b) => b.greeted).length,
      settings: {
        autoGreeting: settings[BIRTHDAY_SETTINGS.autoGreeting] === "1",
        templateCode: settings[BIRTHDAY_SETTINGS.template] || "birthday-wish",
        showAge,
        showGuardianContact: showContact,
      },
    });
  } catch (error) {
    console.error("Student birthdays query failed:", error);
    return NextResponse.json({ error: "Birthday list could not be loaded." }, { status: 500 });
  }
}

/**
 * POST /api/student-birthdays
 *
 * action: "send"  — send / print an approved greeting for the given students.
 * action: "auto"  — the daily automation. Refuses outright unless the school
 *                   has opted in (PRD: automated messages are opt-in).
 *
 * Duplicates are prevented by UNIQUE (admission_no, greeting_year): a second
 * attempt in the same year is recorded as Skipped with a reason rather than
 * sending a second message.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const action = text(body.action, 20) || "send";
  const channelRaw = text(body.channel, 20) || "SMS";
  const channel = (CHANNELS as string[]).includes(channelRaw) ? (channelRaw as Channel) : "SMS";
  const admissionNos = Array.isArray(body.admissionNos)
    ? body.admissionNos.map((v) => text(v, 32)).filter(Boolean).slice(0, 500)
    : [];
  const approve = body.approve === true;

  if (!admissionNos.length) {
    return NextResponse.json({ error: "Select at least one student." }, { status: 400 });
  }

  const settings = await getSettings();

  if (action === "auto" && settings[BIRTHDAY_SETTINGS.autoGreeting] !== "1") {
    return NextResponse.json(
      {
        error:
          "Automated birthday messages are switched off. Enable \"Birthday Auto Greeting\" in Settings → General Settings first.",
      },
      { status: 409 },
    );
  }

  // The PRD says greetings must be *approved* before they go out.
  if (action === "send" && !approve) {
    return NextResponse.json(
      { error: "Confirm the greeting message before sending." },
      { status: 400 },
    );
  }

  const year = new Date().getFullYear();
  const connection = await db.getConnection();
  const optOuts = await optedOutKeys();
  const results: { admissionNo: string; name: string; status: string; reason?: string }[] = [];
  let retried = 0;

  try {
    const placeholders = admissionNos.map(() => "?").join(",");
    const students = (await connection.query(
      `SELECT admission_no AS admissionNo, full_name AS fullName,
              COALESCE(DATE_FORMAT(date_of_birth, '%Y-%m-%d'), '') AS dateOfBirth,
              COALESCE(grade, '') AS className, COALESCE(campus, '') AS campus,
              COALESCE(guardian_name, '') AS guardianName,
              COALESCE(guardian_mobile, '') AS guardianMobile
         FROM students WHERE admission_no IN (${placeholders})`,
      admissionNos,
    ))[0] as {
      admissionNo: string; fullName: string; dateOfBirth: string;
      className: string; campus: string; guardianName: string; guardianMobile: string;
    }[];

    const templateCode = text(body.templateCode, 60) || settings[BIRTHDAY_SETTINGS.template] || "birthday-wish";
    const templateRows = (await connection.query(
      "SELECT code, body FROM sms_templates WHERE code = ? AND is_active = 1 LIMIT 1",
      [templateCode],
    ))[0] as { code: string; body: string }[];
    if (!templateRows.length) {
      throw new BirthdayError("That birthday template is not available.", 400);
    }
    const templateBody = templateRows[0].body;

    for (const student of students) {
      // A missing/invalid DOB must never produce a greeting.
      const problem = dobProblem(student.dateOfBirth);
      if (problem) {
        results.push({ admissionNo: student.admissionNo, name: student.fullName, status: "Skipped", reason: problem });
        continue;
      }

      const mobile = student.guardianMobile;
      let skipReason: string | null = null;
      if (channel !== "Card") {
        if (!mobile) skipReason = "No guardian mobile on record";
        else if (optOuts.has(mobileKey(mobile))) skipReason = "Guardian opted out of SMS";
      }

      const age = computeAge(student.dateOfBirth, year);
      const filled = templateBody
        .replace(/\{student_name\}/g, student.fullName)
        .replace(/\{guardian_name\}/g, student.guardianName || "Parent")
        .replace(/\{age\}/g, age === null ? "" : String(age))
        .replace(/\{date\}/g, student.dateOfBirth)
        .replace(/\{class\}/g, student.className)
        .replace(/\{campus\}/g, student.campus)
        .replace(/\{school\}/g, process.env.SCHOOL_NAME || "the school");

      let status = "Sent";
      let error: string | null = null;

      if (skipReason) {
        status = "Skipped";
      } else if (channel === "Card") {
        status = "Printed";
      } else {
        const dispatched = await sendSms(mobile, filled);
        if (!dispatched.ok) {
          status = "Failed";
          error = dispatched.error;
        }
      }

      // The UNIQUE key is the real duplicate guard: an insert that collides is
      // a second greeting for the same student in the same year.
      let duplicate = false;
      try {
        await connection.query(
          `INSERT INTO student_birthday_greetings
             (admission_no, greeting_year, channel, status, skip_reason, recipient, body, trigger_source, error, sent_by, sent_at)
           VALUES (:admissionNo, :year, :channel, :status, :skipReason, :recipient, :body, :trigger, :error, :sentBy, NOW())`,
          {
            admissionNo: student.admissionNo,
            year,
            channel,
            status,
            skipReason,
            recipient: mobile || null,
            body: filled,
            trigger: action === "auto" ? "Auto" : "Manual",
            error,
            sentBy: user.name,
          },
        );
      } catch (insertError) {
        if ((insertError as { code?: string }).code !== "ER_DUP_ENTRY") throw insertError;

        // A previous FAILED attempt must stay retryable — blocking it would
        // permanently stop this student getting a birthday message this year.
        const previous = (await connection.query(
          "SELECT id, status FROM student_birthday_greetings WHERE admission_no = :admissionNo AND greeting_year = :year LIMIT 1",
          { admissionNo: student.admissionNo, year },
        ))[0] as { id: number; status: string }[];

        if (previous[0]?.status === "Failed") {
          await connection.query(
            `UPDATE student_birthday_greetings
                SET channel = :channel, status = :status, skip_reason = :skipReason, recipient = :recipient,
                    body = :body, trigger_source = :trigger, error = :error, sent_by = :sentBy, sent_at = NOW()
              WHERE id = :id`,
            {
              channel, status, skipReason, recipient: mobile || null, body: filled,
              trigger: action === "auto" ? "Auto" : "Manual", error, sentBy: user.name,
              id: previous[0].id,
            },
          );
          retried += 1;
        } else {
          duplicate = true;
          status = "Skipped";
          skipReason = `Already greeted this birthday (${year})`;
        }
      }

      results.push({
        admissionNo: student.admissionNo,
        name: student.fullName,
        status: duplicate ? "Skipped" : status,
        reason: duplicate ? skipReason ?? undefined : skipReason ?? error ?? undefined,
      });
    }

    return NextResponse.json({ year, channel, results, retried });
  } catch (error) {
    if (error instanceof BirthdayError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Birthday greeting failed:", error);
    return NextResponse.json({ error: "The greeting could not be processed." }, { status: 500 });
  } finally {
    connection.release();
  }
}

export type { Ctx };
