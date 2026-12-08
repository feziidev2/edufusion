import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  INQUIRY_SOURCES,
  INQUIRY_SELECT_COLUMNS,
  OPEN_INQUIRY_STATUSES,
  isInquiryStatus,
  isDialable,
  isoDateTime,
  presentInquiry,
  text,
} from "@/lib/admission-inquiries";
import { campusScope } from "@/lib/campus-scope";

const year = () => new Date().getFullYear();

/** INQ-<year>-0001 style number, mirroring nextRequestNo in admission-requests. */
async function nextInquiryNo(conn: Awaited<ReturnType<typeof db.getConnection>>): Promise<string> {
  const rows = (await conn.query(
    "SELECT inquiry_no AS no FROM admission_inquiries WHERE inquiry_no LIKE ? ORDER BY inquiry_no DESC LIMIT 1",
    [`INQ-${year()}-%`],
  ))[0] as { no: string }[];
  const current = rows[0]?.no?.match(/(\d+)$/)?.[1];
  return `INQ-${year()}-${String(Number(current ?? 0) + 1).padStart(4, "0")}`;
}

/**
 * PRD 03.3: "Converted ka matlab student active hona ho; sirf application
 * create karne par converted na count karein."
 *
 * Creating an application only reaches 'Application Started'. This promotion
 * runs on every read so an inquiry flips to 'Converted' exactly when its
 * linked application becomes an actual Active student â€” never sooner, and
 * with no background job to keep in sync.
 */
async function syncConvertedInquiries(conn: Awaited<ReturnType<typeof db.getConnection>>) {
  const { syncConvertedInquiries: run } = await import("@/lib/inquiry-conversion");
  await run(conn);
}


/**
 * GET /api/admission-inquiries                â€” list with q/stage/source/officer filters.
 * GET /api/admission-inquiries?summary=1      â€” dynamic badge + officer dashboard counts.
 * GET /api/admission-inquiries?overdue=1      â€” inquiries past their follow-up time.
 */
export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "campus");

  try {
    const conn = await db.getConnection();
    try {
      // Keeps every count below (and the list itself) honest about conversions.
      await syncConvertedInquiries(conn);
    } finally {
      conn.release();
    }

    if (params.get("summary") === "1") {
      const placeholders = OPEN_INQUIRY_STATUSES.map(() => "?").join(", ");
      const [counts] = await db.query(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status IN (${placeholders}) THEN 1 ELSE 0 END) AS openCount,
                SUM(CASE WHEN status = 'New' THEN 1 ELSE 0 END) AS newCount,
                SUM(CASE WHEN status = 'Converted' THEN 1 ELSE 0 END) AS convertedCount,
                SUM(CASE WHEN status IN (${placeholders}) AND next_follow_up_at IS NOT NULL
                          AND next_follow_up_at < NOW() THEN 1 ELSE 0 END) AS overdueCount,
                SUM(CASE WHEN status IN (${placeholders}) AND assigned_officer <> ''
                          THEN 1 ELSE 0 END) AS assignedCount
         FROM admission_inquiries
         ${scope.sql ? `WHERE ${scope.sql}` : ""}`,
        // Status placeholders appear in the CASE expressions, before the WHERE.
        [...OPEN_INQUIRY_STATUSES, ...OPEN_INQUIRY_STATUSES, ...OPEN_INQUIRY_STATUSES, ...OPEN_INQUIRY_STATUSES, ...scope.values],
      );
      const row = (counts as Record<string, number | null>[])[0] ?? {};
      return NextResponse.json({
        total: Number(row.total ?? 0),
        openCount: Number(row.openCount ?? 0),
        newCount: Number(row.newCount ?? 0),
        convertedCount: Number(row.convertedCount ?? 0),
        overdueCount: Number(row.overdueCount ?? 0),
        assignedCount: Number(row.assignedCount ?? 0),
      });
    }

    const conditions: string[] = [];
    const values: (string | number)[] = [];

    if (scope.sql) {
      conditions.push(scope.sql);
      values.push(...scope.values);
    }

    const stage = params.get("status") ?? "";
    if (stage && isInquiryStatus(stage)) {
      conditions.push("status = ?");
      values.push(stage);
    }
    const source = params.get("source") ?? "";
    if (source && INQUIRY_SOURCES.includes(source)) {
      conditions.push("source = ?");
      values.push(source);
    }
    const officer = text(params.get("officer"), 100);
    if (officer) {
      conditions.push("assigned_officer = ?");
      values.push(officer);
    }
    if (params.get("overdue") === "1") {
      conditions.push(`status IN (${OPEN_INQUIRY_STATUSES.map(() => "?").join(", ")})`);
      values.push(...OPEN_INQUIRY_STATUSES);
      conditions.push("next_follow_up_at IS NOT NULL AND next_follow_up_at < NOW()");
    }
    const q = text(params.get("q"), 100);
    if (q) {
      conditions.push("(contact_name LIKE ? OR student_name LIKE ? OR mobile LIKE ? OR inquiry_no LIKE ? OR assigned_officer LIKE ?)");
      const like = `%${q}%`;
      values.push(like, like, like, like, like);
    }

    const rows = await db.query(
      `SELECT ${INQUIRY_SELECT_COLUMNS}
       FROM admission_inquiries
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY
         CASE WHEN status IN (${OPEN_INQUIRY_STATUSES.map(() => "?").join(", ")}) THEN 0 ELSE 1 END,
         CASE WHEN next_follow_up_at IS NOT NULL AND next_follow_up_at < NOW() THEN 0 ELSE 1 END,
         next_follow_up_at IS NULL, next_follow_up_at, created_at DESC
       LIMIT 500`,
      // The ORDER BY CASE repeats the open-stage list ahead of the page values.
      [...OPEN_INQUIRY_STATUSES, ...values],
    ).then(([rows]) => rows as Record<string, unknown>[]);

    return NextResponse.json(rows.map(presentInquiry));
  } catch (error) {
    console.error("Admission inquiries query failed:", error);
    return NextResponse.json({ error: "Admission inquiries could not be loaded." }, { status: 500 });
  }
}

/** POST /api/admission-inquiries â€” front-desk intake for a walk-in / phone parent. */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid inquiry payload." }, { status: 400 });
  }

  const contactName = text(body.contactName, 160);
  const mobile = text(body.mobile, 30);
  const desiredClass = text(body.desiredClass, 60);

  if (!contactName) return NextResponse.json({ error: "Parent / contact name is required." }, { status: 400 });
  if (!mobile) return NextResponse.json({ error: "Mobile number is required." }, { status: 400 });
  if (!isDialable(mobile)) return NextResponse.json({ error: "Enter a valid mobile number." }, { status: 400 });
  if (!desiredClass) return NextResponse.json({ error: "Desired class is required." }, { status: 400 });

  const source = INQUIRY_SOURCES.includes(text(body.source, 40)) ? text(body.source, 40) : "Walk-In";
  const preferredChannel = (["Call", "SMS", "WhatsApp", "Email"] as const).includes(
    text(body.preferredChannel, 20) as "Call",
  )
    ? text(body.preferredChannel, 20)
    : "Call";
  const followUpAt = isoDateTime(body.nextFollowUpAt);

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const inquiryNo = await nextInquiryNo(connection);

    const result = (await connection.query(
      `INSERT INTO admission_inquiries
         (inquiry_no, contact_name, mobile, student_name, desired_class, campus, source, email,
          preferred_channel, assigned_officer, status, next_follow_up_at, notes, sms_consent, created_by)
       VALUES (:inquiryNo, :contactName, :mobile, :studentName, :desiredClass, :campus, :source, :email,
               :preferredChannel, :assignedOfficer, 'New', :nextFollowUpAt, :notes, :smsConsent, :createdBy)`,
      {
        inquiryNo,
        contactName,
        mobile,
        studentName: text(body.studentName, 160),
        desiredClass,
        campus: text(body.campus, 100) || "Main Campus",
        source,
        email: text(body.email, 150),
        preferredChannel,
        assignedOfficer: text(body.assignedOfficer, 100),
        nextFollowUpAt: followUpAt,
        notes: text(body.notes, 4000),
        smsConsent: body.smsConsent === false || body.smsConsent === 0 ? 0 : 1,
        createdBy: user.name,
      },
    ))[0] as { insertId: number };

    await connection.query(
      `INSERT INTO admission_inquiry_events (inquiry_id, event_type, to_status, note, actor, happened_at)
       VALUES (:inquiryId, 'Created', 'New', :note, :actor, NOW())`,
      { inquiryId: result.insertId, actor: user.name, note: `Inquiry received via ${source}.` },
    );

    await connection.commit();
    return NextResponse.json({ id: result.insertId, inquiryNo, status: "New" }, { status: 201 });
  } catch (error) {
    await connection.rollback();
    console.error("Admission inquiry creation failed:", error);
    return NextResponse.json({ error: "The inquiry could not be created." }, { status: 500 });
  } finally {
    connection.release();
  }
}
