import { randomUUID } from "node:crypto";
import { generateRegistrationOptions, verifyRegistrationResponse, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

type Person = { id: number; code: string; name: string; campus: string; status: string; email?: string | null; className?: string; sectionName?: string };
type Challenge = { token: string; challenge: string; person_type: "Student" | "Staff"; person_id: number; campus: string };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff") return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const url = new URL(request.url);
  if (url.searchParams.get("list") === "1") {
    if (user.role !== "admin") return NextResponse.json({ error: "Registration list access denied." }, { status: 403 });
    const campus = url.searchParams.get("campus")?.trim() || "";
    const scope = campusFromCookie(request);
    if (!campus || (scope && scope !== campus))
      return NextResponse.json({ error: "Choose an authorized campus." }, { status: 400 });
    try {
      const [rows] = await db.query(`SELECT saved.person_type AS personType,saved.person_id AS personId,
          saved.campus,COALESCE(st.full_name,TRIM(CONCAT(sf.first_name,' ',COALESCE(sf.last_name,''))),'Removed person') AS name,
          COALESCE(st.admission_no,sf.employee_id,'') AS personCode,
          COALESCE(st.status,sf.status,'Removed') AS personStatus,
          saved.credentialCount,DATE_FORMAT(saved.lastRegisteredAt,'%d %b %Y, %h:%i %p') AS registeredAt
        FROM (SELECT person_type,person_id,campus,COUNT(*) AS credentialCount,MAX(created_at) AS lastRegisteredAt
          FROM biometric_credentials WHERE revoked_at IS NULL AND campus=?
          GROUP BY person_type,person_id,campus) saved
        LEFT JOIN students st ON saved.person_type='Student' AND st.id=saved.person_id
        LEFT JOIN staff sf ON saved.person_type='Staff' AND sf.id=saved.person_id
        ORDER BY saved.lastRegisteredAt DESC,saved.person_type,saved.person_id`, [campus]);
      return NextResponse.json({ registrations: rows });
    } catch (error) {
      console.error("Biometric registration list failed:", error);
      return NextResponse.json({ error: "Registration list could not be loaded." }, { status: 500 });
    }
  }
  const personType = url.searchParams.get("personType");
  const personId = Number(url.searchParams.get("personId"));
  const campus = url.searchParams.get("campus")?.trim() || "";
  const scope = campusFromCookie(request);
  if ((personType !== "Student" && personType !== "Staff") || !Number.isSafeInteger(personId) || personId < 1 ||
    !campus || (scope && scope !== campus))
    return NextResponse.json({ error: "Choose a person from the authorized campus." }, { status: 400 });
  try {
    const [rows] = await db.query(`SELECT COUNT(*) AS count FROM biometric_credentials
      WHERE person_type=? AND person_id=? AND campus=? AND revoked_at IS NULL`, [personType, personId, campus]);
    return NextResponse.json({ count: Number((rows as { count: number }[])[0]?.count) || 0 });
  } catch (error) {
    console.error("Biometric registration status failed:", error);
    return NextResponse.json({ error: "Registration status could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff") return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const body = await request.json().catch(() => null) as {
    action?: string; personType?: unknown; personId?: unknown; campus?: unknown;
    token?: unknown; response?: RegistrationResponseJSON;
  } | null;
  const scope = campusFromCookie(request);
  const rp = new URL(request.url);
  try {
    if (body?.action === "options") {
      const personType = body.personType;
      const personId = Number(body.personId);
      const campus = typeof body.campus === "string" ? body.campus.trim() : "";
      if ((personType !== "Student" && personType !== "Staff") || !Number.isSafeInteger(personId) || personId < 1 || !campus || (scope && scope !== campus))
        return NextResponse.json({ error: "Choose a person from the authorized campus." }, { status: 400 });
      let person: Person | undefined;
      if (personType === "Student") {
        // Best enrollment = the one attendance sheets already show for this
        // student: current session first (regardless of Active/Completed — the
        // promotion flow can complete the current session and open the next
        // one early), then any Active enrollment, then the most recent row.
        const [rows] = await db.query(`SELECT s.id,s.admission_no AS code,s.full_name AS name,
          COALESCE(e.campus,s.campus) AS campus,s.status,e.id AS enrollmentId,
          COALESCE(e.class_name,s.grade) AS className,COALESCE(e.section_name,s.section) AS sectionName
          FROM students s LEFT JOIN student_enrollments e ON e.admission_no=s.admission_no
          WHERE s.id=?
          ORDER BY (e.session_name=(SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1)) DESC,
            (e.status='Active') DESC,e.id DESC LIMIT 1`, [personId]);
        person = (rows as Person[])[0];
        if (person && user.role === "staff") {
          const [assigned] = await db.query(`SELECT 1 FROM staff s WHERE s.email=? AND s.status NOT IN ('Resigned','Terminated')
            AND EXISTS (SELECT 1 FROM staff_teaching_assignments a WHERE a.staff_id=s.id AND a.active=1
              AND a.class_name=? AND (a.section_name IS NULL OR a.section_name=?)) LIMIT 1`,
          [user.email, person.className, person.sectionName]);
          if (!(assigned as object[]).length) return NextResponse.json({ error: "You cannot register this student's credential." }, { status: 403 });
        }
      } else {
        const [rows] = await db.query(`SELECT id,employee_id AS code,TRIM(CONCAT(first_name,' ',COALESCE(last_name,''))) AS name,
          campus,status,email FROM staff WHERE id=? LIMIT 1`, [personId]);
        person = (rows as Person[])[0];
        if (person && user.role === "staff" && person.email !== user.email)
          return NextResponse.json({ error: "You can register only your own credential." }, { status: 403 });
      }
      if (!person || !["Active", "On Leave", "Probation"].includes(person.status) || person.campus !== campus)
        return NextResponse.json({ error: "Person is not active in this campus." }, { status: 404 });
      const [rows] = await db.query(`SELECT credential_id AS id,transports FROM biometric_credentials
        WHERE person_type=? AND person_id=? AND revoked_at IS NULL`, [personType, personId]);
      const existing = (rows as { id: string; transports: string | null }[]).map((row) => ({
        id: row.id, transports: row.transports ? JSON.parse(row.transports) : undefined,
      }));
      const options = await generateRegistrationOptions({
        rpName: "EduFusion Suite", rpID: rp.hostname,
        userName: person.code, userDisplayName: person.name,
        userID: new TextEncoder().encode(`${personType}:${person.id}`),
        attestationType: "none", excludeCredentials: existing,
        authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      });
      const token = randomUUID();
      await db.query(`INSERT INTO biometric_challenges
        (token,challenge,purpose,person_type,person_id,campus,actor_id,expires_at)
        VALUES (?,?,'Register',?,?,?,?,DATE_ADD(NOW(),INTERVAL 5 MINUTE))`,
      [token, options.challenge, personType, personId, campus, user.id]);
      return NextResponse.json({ token, options });
    }
    if (body?.action === "verify") {
      if (typeof body.token !== "string" || !body.response)
        return NextResponse.json({ error: "Registration response is missing." }, { status: 400 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query(`SELECT token,challenge,person_type,person_id,campus FROM biometric_challenges
          WHERE token=? AND purpose='Register' AND actor_id=? AND used_at IS NULL AND expires_at>NOW() FOR UPDATE`,
        [body.token, user.id]);
        const saved = (rows as Challenge[])[0];
        if (!saved || (scope && scope !== saved.campus)) {
          await connection.rollback();
          return NextResponse.json({ error: "Registration session expired. Try again." }, { status: 409 });
        }
        const result = await verifyRegistrationResponse({ response: body.response,
          expectedChallenge: saved.challenge, expectedOrigin: rp.origin, expectedRPID: rp.hostname,
          requireUserVerification: true });
        if (!result.verified || !result.registrationInfo) {
          await connection.rollback();
          return NextResponse.json({ error: "Fingerprint credential could not be verified." }, { status: 400 });
        }
        const credential = result.registrationInfo.credential;
        await connection.query(`INSERT INTO biometric_credentials
          (person_type,person_id,campus,credential_id,public_key,counter,transports,registered_by)
          VALUES (?,?,?,?,?,?,?,?)`,
        [saved.person_type, saved.person_id, saved.campus, credential.id, Buffer.from(credential.publicKey),
          credential.counter, JSON.stringify(credential.transports || []), user.name]);
        await connection.query("UPDATE biometric_challenges SET used_at=NOW() WHERE token=?", [saved.token]);
        await connection.commit();
        return NextResponse.json({ ok: true });
      } catch (error) {
        await connection.rollback();
        console.error("Biometric registration failed:", error);
        return NextResponse.json({ error: "Fingerprint registration could not be saved." }, { status: 400 });
      } finally { connection.release(); }
    }
    return NextResponse.json({ error: "Unknown biometric registration action." }, { status: 400 });
  } catch (error) {
    console.error("Biometric registration failed:", error);
    return NextResponse.json({ error: "Fingerprint registration could not be started." }, { status: 500 });
  }
}
