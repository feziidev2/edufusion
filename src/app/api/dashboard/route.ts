import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

type Conn = Awaited<ReturnType<typeof db.getConnection>>;

/** mysql2 returns [rows, fields]; the codebase convention is to cast [0]. */
const rows = (result: unknown) => (result as [unknown])[0] as Record<string, unknown>[];

const num = (value: unknown) => Number(value ?? 0);
const money = (value: unknown) => Math.round(num(value) * 100) / 100;
/** Formatted rupee amount for human-facing strings in this payload. */
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-01`;

/**
 * GET /api/dashboard
 *
 * One aggregated, read-only snapshot of the live school data. Every number on
 * the dashboard screen comes from this route — nothing is hard-coded or
 * mocked, so the screen always reflects the real database state.
 */
export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function GET(request: Request) {
  return corsResponse(request, await readDashboard(request));
}

async function readDashboard(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const selectedCampus = campusFromCookie(request);
  /**
   * Per-alias campus scope. Every query below joins different tables, so the
   * campus column has to be qualified — an unqualified `campus = ?` is
   * ambiguous as soon as two scoped tables meet in one FROM clause.
   */
  const scopeFor = (alias: string) =>
    selectedCampus ? { sql: `${alias}.campus = ?`, values: [selectedCampus] } : { sql: "", values: [] };

  const conn: Conn = await db.getConnection();

  try {
    const now = today();
    const month = monthStart();

    /* -------------------------------------------------- portal scope --- */
    /**
     * Parents and students only ever see their own records. Staff-facing
     * numbers stay school-wide, narrowed by the campus switch cookie.
     */
    const isParent = user.role === "parent";
    const isStudent = user.role === "student";
    const isPortal = isParent || isStudent;
    let linkedAdmissionNos: string[] = [];
    if (isParent) {
      const links = rows(await conn.query("SELECT admission_no FROM parent_student_links WHERE parent_id = ?", [user.id]));
      linkedAdmissionNos = links.map((r) => String(r.admission_no ?? "")).filter(Boolean);
    } else if (isStudent) {
      const invites = rows(await conn.query("SELECT admission_no FROM portal_invites WHERE email = ?", [user.email]));
      linkedAdmissionNos = [...new Set(invites.map((r) => String(r.admission_no ?? "")).filter(Boolean))];
    }
    /** SQL fragment restricting students/invoices to the linked records. */
    const linkedStudentsSql = isPortal
      ? `AND s.admission_no IN (${linkedAdmissionNos.length ? linkedAdmissionNos.map(() => "?").join(", ") : "NULL"})`
      : "";
    const linkedInvoicesSql = isPortal
      ? `AND i.admission_no IN (${linkedAdmissionNos.length ? linkedAdmissionNos.map(() => "?").join(", ") : "NULL"})`
      : "";

    /* ------------------------------------------------------ students --- */
    const studentScope = scopeFor("s");
    const studentRows = rows(await conn.query(
      `SELECT s.id, s.admission_no AS admissionNo, s.full_name AS name,
              s.grade AS className, s.section AS section, s.campus, s.status,
              s.guardian_mobile AS guardianMobile, DATE_FORMAT(s.admission_date, '%Y-%m-%d') AS admissionDate,
              s.roll_number AS rollNumber
         FROM students s
        WHERE 1=1 ${studentScope.sql ? `AND ${studentScope.sql}` : ""}
          ${linkedStudentsSql}
        ORDER BY s.status = 'Active' DESC, s.full_name`,
      [...studentScope.values, ...(isPortal ? linkedAdmissionNos : [])],
    ));

    /* ------------------------------------------- per-student aggregates --- */
    const invoiceScope = scopeFor("i");
    const feeByStudent = rows(await conn.query(
      `SELECT i.admission_no AS admissionNo,
              SUM(i.total) AS billed, SUM(i.paid_amount) AS paid,
              SUM(GREATEST(i.total - i.paid_amount, 0)) AS balance,
              SUM(i.status = 'Overdue') AS overdueCount,
              SUM(i.status IN ('Draft','Issued','Partially Paid','Overdue')) AS openCount
         FROM fee_invoices i
        WHERE i.admission_no IS NOT NULL AND i.admission_no <> ''
          ${invoiceScope.sql ? `AND ${invoiceScope.sql}` : ""}
          ${linkedInvoicesSql}
        GROUP BY i.admission_no`,
      [...invoiceScope.values, ...(isPortal ? linkedAdmissionNos : [])],
    ));
    const feeMap = new Map(feeByStudent.map((r) => [String(r.admissionNo), r]));

    const attendanceByStudent = rows(await conn.query(
      `SELECT person_id AS personId,
              SUM(status IN ('Present','Late','Field Duty')) AS present,
              SUM(status = 'Absent') AS absent,
              SUM(status = 'Approved Leave') AS leaveCount,
              SUM(status = 'Half Day') AS halfDay,
              COUNT(*) AS marked
         FROM attendance_records
        WHERE person_type = 'Student'
        GROUP BY person_id`,
    ));
    const attendanceMap = new Map(attendanceByStudent.map((r) => [num(r.personId), r]));

    /* ------------------------------------------------- student scores --- */
    const examGrades = rows(await conn.query(
      `SELECT g.student_id AS studentId, g.admission_no AS admissionNo, g.student_name AS name,
              g.marks, g.max_marks AS maxMarks, g.calculated_grade AS grade,
              e.name AS examName, e.assessment_date AS assessmentDate
         FROM exam_student_grades g
         LEFT JOIN exams e ON e.id = g.exam_id
        ORDER BY g.created_at DESC`,
    ));
    const testMarks = rows(await conn.query(
      `SELECT m.student_id AS studentId, t.name AS examName, t.assessment_date AS assessmentDate,
              m.obtained AS marks, t.max_marks AS maxMarks
         FROM test_marks m
         LEFT JOIN tests t ON t.id = m.test_id
        ORDER BY m.updated_at DESC`,
    ));

    /** Latest score per student — exam grades win over test marks. */
    const scoreMap = new Map<number, { marks: number; maxMarks: number; percent: number; grade: string; label: string }>();
    for (const row of testMarks) {
      const id = num(row.studentId);
      if (!id || scoreMap.has(id)) continue;
      const marks = num(row.marks);
      const maxMarks = num(row.maxMarks);
      scoreMap.set(id, {
        marks,
        maxMarks,
        percent: maxMarks ? Math.round((marks / maxMarks) * 1000) / 10 : 0,
        grade: "",
        label: String(row.examName ?? "Test"),
      });
    }
    for (const row of examGrades) {
      const id = num(row.studentId);
      if (!id) continue;
      const marks = num(row.marks);
      const maxMarks = num(row.maxMarks);
      scoreMap.set(id, {
        marks,
        maxMarks,
        percent: maxMarks ? Math.round((marks / maxMarks) * 1000) / 10 : 0,
        grade: String(row.grade ?? ""),
        label: String(row.examName ?? "Exam"),
      });
    }

    const students = studentRows.map((row) => {
      const id = num(row.id);
      const admissionNo = String(row.admissionNo ?? "");
      const fee = feeMap.get(admissionNo);
      const att = attendanceMap.get(id);
      const score = scoreMap.get(id);
      const marked = num(att?.marked);
      const present = num(att?.present) + num(att?.halfDay) * 0.5;
      return {
        id,
        admissionNo,
        name: String(row.name ?? ""),
        className: String(row.className ?? ""),
        section: String(row.section ?? ""),
        campus: String(row.campus ?? ""),
        status: String(row.status ?? ""),
        guardianMobile: String(row.guardianMobile ?? ""),
        rollNumber: String(row.rollNumber ?? ""),
        admissionDate: String(row.admissionDate ?? ""),
        score: score ? score.marks : null,
        maxScore: score ? score.maxMarks : null,
        scorePercent: score ? score.percent : null,
        grade: score?.grade ?? "",
        scoreLabel: score?.label ?? "",
        attendancePercent: marked ? Math.round((present / marked) * 1000) / 10 : null,
        attendanceMarked: marked,
        absent: num(att?.absent),
        feeBilled: money(fee?.billed),
        feePaid: money(fee?.paid),
        feeBalance: money(fee?.balance),
        feeOverdue: num(fee?.overdueCount),
      };
    });

    /* --------------------------------------------------- fee snapshot --- */
    const feeTotals = rows(await conn.query(
      `SELECT COUNT(*) AS invoices,
              SUM(CASE WHEN i.status <> 'Voided' THEN i.total ELSE 0 END) AS billed,
              SUM(i.paid_amount) AS collected,
              SUM(GREATEST(i.total - i.paid_amount, 0)) AS outstanding,
              SUM(i.status = 'Overdue') AS overdueCount,
              SUM(i.status IN ('Draft','Issued','Partially Paid','Overdue')) AS openCount
         FROM fee_invoices i
        WHERE 1=1 ${invoiceScope.sql ? `AND ${invoiceScope.sql}` : ""}
          ${linkedInvoicesSql}`,
      [...invoiceScope.values, ...(isPortal ? linkedAdmissionNos : [])],
    ))[0] ?? {};

    const defaulters = rows(await conn.query(
      `SELECT i.admission_no AS admissionNo, i.student_name AS name, i.class_name AS className,
              i.invoice_no AS invoiceNo, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
              GREATEST(i.total - i.paid_amount, 0) AS balance
         FROM fee_invoices i
        WHERE i.status IN ('Issued','Partially Paid','Overdue')
          AND i.total > i.paid_amount
          ${invoiceScope.sql ? `AND ${invoiceScope.sql}` : ""}
          ${linkedInvoicesSql}
        ORDER BY balance DESC, i.due_date
        LIMIT 25`,
      [...invoiceScope.values, ...(isPortal ? linkedAdmissionNos : [])],
    ));

    const recentPayments = rows(await conn.query(
      `SELECT p.id, DATE_FORMAT(p.received_at, '%Y-%m-%d %H:%i') AS receivedAt, p.amount, p.method, p.status,
              p.received_by AS receivedBy, i.student_name AS studentName, i.invoice_no AS invoiceNo
         FROM fee_payments p
         LEFT JOIN fee_invoices i ON i.id = p.invoice_id
        WHERE 1=1 ${invoiceScope.sql ? `AND ${invoiceScope.sql}` : ""}
          ${linkedInvoicesSql}
        ORDER BY p.received_at DESC
        LIMIT 10`,
      [...invoiceScope.values, ...(isPortal ? linkedAdmissionNos : [])],
    ));

    const monthlyCollection = rows(await conn.query(
      `SELECT DATE_FORMAT(p.received_at, '%Y-%m') AS month,
              SUM(p.amount) AS collected, COUNT(*) AS payments
         FROM fee_payments p
         LEFT JOIN fee_invoices i ON i.id = p.invoice_id
        WHERE p.status = 'Posted'
          ${invoiceScope.sql ? `AND ${invoiceScope.sql}` : ""}
          ${linkedInvoicesSql}
        GROUP BY DATE_FORMAT(p.received_at, '%Y-%m')
        ORDER BY month DESC
        LIMIT 6`,
      [...invoiceScope.values, ...(isPortal ? linkedAdmissionNos : [])],
    ));

    /* ---------------------------------------------- attendance today --- */
    const attendanceScope = scopeFor("ar");
    /** Portal users only see attendance for their own children. */
    const linkedStudentIds = studentRows.map((r) => num(r.id)).filter(Boolean);
    const attendanceIdsSql = isPortal
      ? `AND ar.person_id IN (${linkedStudentIds.length ? linkedStudentIds.join(", ") : "NULL"})`
      : "";
    const attendanceToday = rows(await conn.query(
      `SELECT DATE_FORMAT(ar.unit_date, '%Y-%m-%d') AS unitDate, ar.status, COUNT(*) AS n
         FROM attendance_records ar
        WHERE ar.person_type = 'Student' AND DATE(ar.unit_date) = ?
          ${attendanceScope.sql ? `AND ${attendanceScope.sql}` : ""}
          ${attendanceIdsSql}
        GROUP BY ar.unit_date, ar.status`,
      [now, ...attendanceScope.values],
    ));

    const attendanceByClass = rows(await conn.query(
      `SELECT ar.class_name AS className,
              COUNT(*) AS marked,
              SUM(ar.status IN ('Present','Late','Field Duty')) AS present,
              SUM(ar.status = 'Absent') AS absent,
              SUM(ar.status = 'Approved Leave') AS leaveCount,
              SUM(ar.status = 'Unmarked') AS unmarked
         FROM attendance_records ar
        WHERE ar.person_type = 'Student' AND DATE(ar.unit_date) = ?
          ${attendanceScope.sql ? `AND ${attendanceScope.sql}` : ""}
          ${attendanceIdsSql}
        GROUP BY ar.class_name
        ORDER BY ar.class_name`,
      [now, ...attendanceScope.values],
    ));

    const lastMarkedDate = rows(await conn.query(
      `SELECT DATE_FORMAT(MAX(DATE(unit_date)), '%Y-%m-%d') AS lastDate
         FROM attendance_records
        ${isPortal ? "WHERE person_type = 'Student'" : ""}`,
    ))[0]?.lastDate;

    /* --------------------------- attendance report: day / week / month --- */
    /**
     * One window of raw rows serves every range: the buckets are built in JS so
     * day, week and month stay consistent with each other. Portal logins only
     * ever receive their own children's rows (attendanceIdsSql).
     */
    const attendanceWindow = rows(await conn.query(
      `SELECT DATE_FORMAT(ar.unit_date, '%Y-%m-%d') AS day,
              ar.person_type AS personType,
              ar.person_name AS personName,
              ar.person_code AS personCode,
              ar.class_name AS className,
              ar.section_name AS sectionName,
              ar.department_name AS departmentName,
              ar.status AS status,
              ar.source AS source,
              ar.worked_minutes AS workedMinutes
         FROM attendance_records ar
        WHERE ar.unit_date >= DATE_SUB(CURDATE(), INTERVAL 130 DAY)
          ${attendanceScope.sql ? `AND ${attendanceScope.sql}` : ""}
          ${attendanceIdsSql}
        ORDER BY ar.unit_date ASC
        LIMIT 5000`,
      attendanceScope.values,
    ));

    const blankCounts = () => ({
      marked: 0, present: 0, late: 0, absent: 0, leave: 0, halfDay: 0, duty: 0, unmarked: 0, rate: 0,
    });

    const countStatus = (bucket: ReturnType<typeof blankCounts>, status: string) => {
      bucket.marked += 1;
      if (status === "Present") bucket.present += 1;
      else if (status === "Absent") bucket.absent += 1;
      else if (status === "Approved Leave") bucket.leave += 1;
      else if (status === "Half Day") bucket.halfDay += 1;
      else if (status === "Field Duty") bucket.duty += 1;
      else if (status === "Unmarked") bucket.unmarked += 1;
      else if (status === "Late") bucket.late += 1;
    };

    const rateOf = (bucket: ReturnType<typeof blankCounts>) => {
      if (!bucket.marked) return 0;
      const counted = bucket.present + bucket.late + bucket.duty + bucket.halfDay * 0.5;
      return Math.round((counted / bucket.marked) * 1000) / 10;
    };

    /** Shift a YYYY-MM-DD key by whole days without any timezone drift. */
    const shiftDay = (iso: string, days: number) => {
      const base = new Date(`${iso}T00:00:00Z`);
      base.setUTCDate(base.getUTCDate() + days);
      return base.toISOString().slice(0, 10);
    };

    /** Monday of the ISO week the date falls in. */
    const weekStart = (iso: string) => {
      const date = new Date(`${iso}T00:00:00Z`);
      const offset = (date.getUTCDay() + 6) % 7;
      date.setUTCDate(date.getUTCDate() - offset);
      return date.toISOString().slice(0, 10);
    };

    const isoWeekNumber = (iso: string) => {
      const date = new Date(`${iso}T00:00:00Z`);
      const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
      thursday.setUTCDate(thursday.getUTCDate() - ((thursday.getUTCDay() + 6) % 7) + 3);
      const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
      firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3);
      return 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 86400000));
    };

    const dayLabel = (iso: string) =>
      new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

    const monthLabelFor = (key: string) => {
      const date = new Date(`${key}-01T00:00:00Z`);
      return date.toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
    };

    type Bucket = ReturnType<typeof blankCounts> & {
      key: string;
      label: string;
      student: ReturnType<typeof blankCounts>;
      staff: ReturnType<typeof blankCounts>;
    };

    const makeBucket = (key: string, label: string): Bucket => ({
      key, label, ...blankCounts(), student: blankCounts(), staff: blankCounts(),
    });

    const dayBuckets = new Map<string, Bucket>();
    for (let offset = 13; offset >= 0; offset -= 1) {
      const key = shiftDay(now, -offset);
      dayBuckets.set(key, makeBucket(key, dayLabel(key)));
    }

    const weekBuckets = new Map<string, Bucket>();
    const currentWeekStart = weekStart(now);
    for (let offset = 7; offset >= 0; offset -= 1) {
      const key = shiftDay(currentWeekStart, -7 * offset);
      weekBuckets.set(key, makeBucket(key, `W${isoWeekNumber(key)}`));
    }

    const monthBuckets = new Map<string, Bucket>();
    const currentMonth = now.slice(0, 7);
    for (let offset = 5; offset >= 0; offset -= 1) {
      const date = new Date(`${currentMonth}-01T00:00:00Z`);
      date.setUTCMonth(date.getUTCMonth() - offset);
      const key = date.toISOString().slice(0, 7);
      monthBuckets.set(key, makeBucket(key, monthLabelFor(key)));
    }

    for (const row of attendanceWindow) {
      const day = String(row.day ?? "");
      if (!day) continue;
      const status = String(row.status ?? "");
      const isStaff = row.personType === "Staff";

      const dayBucket = dayBuckets.get(day);
      if (dayBucket) {
        countStatus(dayBucket, status);
        countStatus(isStaff ? dayBucket.staff : dayBucket.student, status);
      }

      const weekBucket = weekBuckets.get(weekStart(day));
      if (weekBucket) {
        countStatus(weekBucket, status);
        countStatus(isStaff ? weekBucket.staff : weekBucket.student, status);
      }

      const monthBucket = monthBuckets.get(day.slice(0, 7));
      if (monthBucket) {
        countStatus(monthBucket, status);
        countStatus(isStaff ? monthBucket.staff : monthBucket.student, status);
      }
    }

    const finishBucket = (bucket: Bucket) => {
      bucket.rate = rateOf(bucket);
      bucket.student.rate = rateOf(bucket.student);
      bucket.staff.rate = rateOf(bucket.staff);
      const counted = bucket.present + bucket.late + bucket.duty + bucket.halfDay * 0.5;
      const absent = bucket.absent;
      const other = Math.max(0, bucket.marked - counted - absent);
      const total = bucket.marked || 1;
      return {
        key: bucket.key,
        label: bucket.label,
        marked: bucket.marked,
        present: bucket.present,
        late: bucket.late,
        absent: bucket.absent,
        leave: bucket.leave,
        halfDay: bucket.halfDay,
        duty: bucket.duty,
        unmarked: bucket.unmarked,
        rate: bucket.rate,
        presentShare: Math.round((counted / total) * 1000) / 10,
        absentShare: Math.round((absent / total) * 1000) / 10,
        otherShare: Math.round((other / total) * 1000) / 10,
        student: bucket.student,
        staff: bucket.staff,
      };
    };

    const sumBuckets = (buckets: Bucket[]) => {
      const total = blankCounts();
      const student = blankCounts();
      const staff = blankCounts();
      for (const bucket of buckets) {
        for (const key of Object.keys(total) as (keyof typeof total)[]) {
          if (key === "rate") continue;
          total[key] += bucket[key];
          student[key] += bucket.student[key];
          staff[key] += bucket.staff[key];
        }
      }
      total.rate = rateOf(total);
      student.rate = rateOf(student);
      staff.rate = rateOf(staff);
      return { total, student, staff };
    };

    const todayRows = attendanceWindow.filter((row) => String(row.day ?? "") === now);

    const attendanceReport = {
      today: {
        date: now,
        student: {
          ...sumBuckets([...(dayBuckets.get(now) ? [dayBuckets.get(now)!] : [])]).student,
          records: todayRows
            .filter((row) => row.personType !== "Staff")
            .map((row) => ({
              name: String(row.personName ?? ""),
              code: String(row.personCode ?? ""),
              className: String(row.className ?? ""),
              sectionName: String(row.sectionName ?? ""),
              status: String(row.status ?? ""),
              source: String(row.source ?? ""),
            })),
        },
        staff: {
          ...sumBuckets([...(dayBuckets.get(now) ? [dayBuckets.get(now)!] : [])]).staff,
          records: todayRows
            .filter((row) => row.personType === "Staff")
            .map((row) => ({
              name: String(row.personName ?? ""),
              code: String(row.personCode ?? ""),
              departmentName: String(row.departmentName ?? ""),
              status: String(row.status ?? ""),
              source: String(row.source ?? ""),
              workedMinutes: num(row.workedMinutes),
            })),
        },
      },
      ranges: {
        day: {
          label: "Last 14 days",
          points: Array.from(dayBuckets.values()).map(finishBucket),
          totals: sumBuckets(Array.from(dayBuckets.values())),
        },
        week: {
          label: "Last 8 weeks",
          points: Array.from(weekBuckets.values()).map(finishBucket),
          totals: sumBuckets(Array.from(weekBuckets.values())),
        },
        month: {
          label: "Last 6 months",
          points: Array.from(monthBuckets.values()).map(finishBucket),
          totals: sumBuckets(Array.from(monthBuckets.values())),
        },
      },
      lastMarked: lastMarkedDate ? String(lastMarkedDate) : null,
    };

    /* ------------------------------------------------ admissions flow --- */
    const admissionScope = scopeFor("a");
    const admissionCounts = isPortal
      ? []
      : rows(await conn.query(
          `SELECT a.status, COUNT(*) AS n FROM admissions a
            WHERE 1=1 ${admissionScope.sql ? `AND ${admissionScope.sql}` : ""}
            GROUP BY a.status`,
          admissionScope.values,
        ));
    const requestCounts = isPortal
      ? []
      : rows(await conn.query(
          `SELECT status, COUNT(*) AS n FROM admission_requests GROUP BY status`,
        ));
    const recentAdmissions = isPortal
      ? []
      : rows(await conn.query(
          `SELECT a.id, a.application_no AS applicationNo, a.full_name AS name, a.class_name AS className,
                  a.status, a.admission_source AS source, DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i') AS createdAt
             FROM admissions a
            WHERE 1=1 ${admissionScope.sql ? `AND ${admissionScope.sql}` : ""}
            ORDER BY a.created_at DESC LIMIT 8`,
          admissionScope.values,
        ));

    /* ------------------------------------------------------ inventory --- */
    const inventory = isPortal
      ? {}
      : rows(await conn.query(
      `SELECT
        (SELECT COUNT(*) FROM staff WHERE status = 'Active') AS staffActive,
        (SELECT COUNT(*) FROM staff WHERE status = 'On Leave') AS staffOnLeave,
        (SELECT COUNT(*) FROM classes WHERE status = 'Active') AS classes,
        (SELECT COUNT(*) FROM sections) AS sections,
        (SELECT COUNT(*) FROM subjects WHERE status = 'Active') AS subjects,
        (SELECT COUNT(*) FROM exams WHERE status = 'Published') AS publishedExams,
        (SELECT COUNT(*) FROM exams) AS exams,
        (SELECT COUNT(*) FROM tests WHERE status = 'Published') AS publishedTests,
        (SELECT COUNT(*) FROM tasks WHERE status IN ('Open','In Progress','Submitted for Review','Reopened')) AS openTasks,
        (SELECT COUNT(*) FROM tasks WHERE status IN ('Open','In Progress','Submitted for Review','Reopened') AND due_at < NOW()) AS overdueTasks,
        (SELECT COUNT(*) FROM leave_applications WHERE status = 'Pending') AS pendingLeaves,
        (SELECT COUNT(*) FROM parent_complaints WHERE status NOT IN ('Resolved','Closed')) AS openComplaints`,
      ))[0] ?? {};

    const openTasks = isPortal
      ? []
      : rows(await conn.query(
          `SELECT id, task_no AS taskNo, title, priority, status, DATE_FORMAT(due_at, '%Y-%m-%d %H:%i') AS dueAt,
                  created_by_name AS createdBy
             FROM tasks
            WHERE status IN ('Open','In Progress','Submitted for Review','Reopened')
            ORDER BY due_at IS NULL, due_at
            LIMIT 10`,
        ));

    const staffScope = scopeFor("st");
    const recentStaff = isPortal
      ? []
      : rows(await conn.query(
          `SELECT st.id, st.employee_id AS employeeId,
                  CONCAT(TRIM(st.first_name), ' ', TRIM(COALESCE(st.last_name, ''))) AS name,
                  st.designation, st.department_id AS departmentId, st.status
             FROM staff st
            WHERE 1=1 ${staffScope.sql ? `AND ${staffScope.sql}` : ""}
            ORDER BY st.created_at DESC LIMIT 6`,
          staffScope.values,
        ));

    const staffDepartments = isPortal
      ? []
      : rows(await conn.query(
          `SELECT s.department_id AS departmentId, d.name AS department, COUNT(*) AS n
             FROM staff s LEFT JOIN departments d ON d.id = s.department_id
            WHERE s.status = 'Active'
            GROUP BY s.department_id, d.name
            ORDER BY n DESC`,
        ));

    /* ------------------------------------------------------- summary --- */
    const activeStudents = students.filter((s) => s.status === "Active").length;
    const newThisMonth = students.filter((s) => s.admissionDate && s.admissionDate >= month).length;
    const scoredStudents = students.filter((s) => s.scorePercent !== null);
    const averageScore = scoredStudents.length
      ? Math.round((scoredStudents.reduce((sum, s) => sum + num(s.scorePercent), 0) / scoredStudents.length) * 10) / 10
      : null;

    const attendanceCounts = attendanceToday.reduce<Record<string, number>>((acc, row) => {
      acc[String(row.status)] = num(row.n);
      return acc;
    }, {});
    const markedToday = Object.values(attendanceCounts).reduce((sum, n) => sum + n, 0);
    const presentToday =
      num(attendanceCounts.Present) +
      num(attendanceCounts.Late) +
      num(attendanceCounts["Field Duty"]) +
      num(attendanceCounts["Half Day"]) * 0.5;
    const attendancePercent = markedToday ? Math.round((presentToday / markedToday) * 1000) / 10 : null;

    const billed = money(feeTotals.billed);
    const collected = money(feeTotals.collected);
    const outstanding = money(feeTotals.outstanding);

    const pendingAdmissions = admissionCounts
      .filter((r) => ["Submitted", "Under Review", "Pending Documents", "Changes Requested"].includes(String(r.status)))
      .reduce((sum, r) => sum + num(r.n), 0);

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      user: { name: user.name, role: user.role },
      campusScoped: Boolean(selectedCampus),
      /** True for parent/student logins — the screen then shows only their own records. */
      restricted: isPortal,
      metrics: {
        activeStudents,
        totalStudents: students.length,
        newThisMonth,
        attendancePercent,
        attendanceMarked: markedToday,
        lastMarkedDate: lastMarkedDate ? String(lastMarkedDate) : null,
        feeBilled: billed,
        feeCollected: collected,
        feeOutstanding: outstanding,
        collectionRate: billed ? Math.round((collected / billed) * 1000) / 10 : 0,
        overdueInvoices: num(feeTotals.overdueCount),
        openInvoices: num(feeTotals.openCount),
        invoiceCount: num(feeTotals.invoices),
        pendingAdmissions,
        draftAdmissions: num(admissionCounts.find((r) => r.status === "Draft")?.n),
        activeAdmissions: num(admissionCounts.find((r) => r.status === "Active")?.n),
        pendingRequests: requestCounts.filter((r) => r.status !== "Approved" && r.status !== "Rejected").reduce((sum, r) => sum + num(r.n), 0),
        openTasks: num(inventory.openTasks),
        overdueTasks: num(inventory.overdueTasks),
        staffActive: num(inventory.staffActive),
        staffOnLeave: num(inventory.staffOnLeave),
        classes: num(inventory.classes),
        sections: num(inventory.sections),
        subjects: num(inventory.subjects),
        exams: num(inventory.exams),
        publishedExams: num(inventory.publishedExams),
        publishedTests: num(inventory.publishedTests),
        pendingLeaves: num(inventory.pendingLeaves),
        openComplaints: num(inventory.openComplaints),
        scoredStudents: scoredStudents.length,
        averageScore,
      },
      students,
      attendance: {
        date: now,
        counts: attendanceCounts,
        present: presentToday,
        marked: markedToday,
        percent: attendancePercent,
        byClass: attendanceByClass.map((r) => ({
          className: String(r.className ?? "Unassigned"),
          marked: num(r.marked),
          present: num(r.present),
          absent: num(r.absent),
          leave: num(r.leaveCount),
          unmarked: num(r.unmarked),
          percent: num(r.marked) ? Math.round((num(r.present) / num(r.marked)) * 1000) / 10 : 0,
        })),
      },
      attendanceReport,
      fees: {
        billed,
        collected,
        outstanding,
        collectionRate: billed ? Math.round((collected / billed) * 1000) / 10 : 0,
        overdueCount: num(feeTotals.overdueCount),
        openCount: num(feeTotals.openCount),
        defaulters: defaulters.map((r) => ({
          admissionNo: String(r.admissionNo ?? ""),
          name: String(r.name ?? ""),
          className: String(r.className ?? ""),
          invoiceNo: String(r.invoiceNo ?? ""),
          dueDate: String(r.dueDate ?? ""),
          balance: money(r.balance),
        })),
        recentPayments: recentPayments.map((r) => ({
          id: num(r.id),
          receivedAt: String(r.receivedAt ?? ""),
          amount: money(r.amount),
          method: String(r.method ?? ""),
          status: String(r.status ?? ""),
          receivedBy: String(r.receivedBy ?? ""),
          studentName: String(r.studentName ?? ""),
          invoiceNo: String(r.invoiceNo ?? ""),
        })),
        monthly: monthlyCollection.map((r) => ({
          month: String(r.month ?? ""),
          collected: money(r.collected),
          payments: num(r.payments),
        })),
      },
      admissions: {
        counts: admissionCounts.map((r) => ({ status: String(r.status), count: num(r.n) })),
        requests: requestCounts.map((r) => ({ status: String(r.status), count: num(r.n) })),
        recent: recentAdmissions.map((r) => ({
          id: num(r.id),
          applicationNo: String(r.applicationNo ?? ""),
          name: String(r.name ?? ""),
          className: String(r.className ?? ""),
          status: String(r.status ?? ""),
          source: String(r.source ?? ""),
          createdAt: String(r.createdAt ?? ""),
        })),
      },
      tasks: openTasks.map((r) => ({
        id: num(r.id),
        taskNo: String(r.taskNo ?? ""),
        title: String(r.title ?? ""),
        priority: String(r.priority ?? ""),
        status: String(r.status ?? ""),
        dueAt: String(r.dueAt ?? ""),
        createdBy: String(r.createdBy ?? ""),
      })),
      staff: {
        recent: recentStaff.map((r) => ({
          id: num(r.id),
          employeeId: String(r.employeeId ?? ""),
          name: String(r.name ?? "").trim(),
          designation: String(r.designation ?? ""),
          departmentId: r.departmentId === null ? "" : String(r.departmentId),
          status: String(r.status ?? ""),
        })),
        departments: staffDepartments.map((r) => ({
          departmentId: r.departmentId === null ? "" : String(r.departmentId),
          department: String(r.department ?? "Unassigned"),
          count: num(r.n),
        })),
      },
    });
  } catch (error) {
    console.error("Dashboard aggregation failed:", error);
    return NextResponse.json({ error: "The dashboard data could not be loaded." }, { status: 500 });
  } finally {
    conn.release();
  }
}
