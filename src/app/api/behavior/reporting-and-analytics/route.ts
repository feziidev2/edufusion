import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { schoolReportDates } from "@/lib/report-format";

type Rows = Record<string, unknown>[];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const search = new URL(request.url).searchParams;
    const q = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([rows]) => rows as Rows);
    const isAdmin = user.role === "admin";
    const campus = text(search.get("campus"), 100);
    const grade = text(search.get("grade"), 40);
    const section = text(search.get("section"), 40);
    const categoryId = Number(search.get("categoryId"));
    const tone = text(search.get("tone"), 10);
    const from = text(search.get("from"), 40);
    const to = text(search.get("to"), 40);
    const drillStudent = Number(search.get("drillStudent"));

    if ([from, to].some((date) => date && !schoolReportDates(date, date)) || (from && to && from > to)) {
      return NextResponse.json({ error: "Enter a valid date range." }, { status: 400 });
    }
    if ([categoryId, drillStudent].some((id) => !Number.isSafeInteger(id) || id < 0) || (tone && !["Positive", "Concern"].includes(tone))) {
      return NextResponse.json({ error: "Choose a valid student, category and type." }, { status: 400 });
    }

    const incidentScope = isAdmin ? "1=1" : "i.recorded_by_id = ?";
    const planScope = isAdmin ? "1=1" : "(p.mentor_id = ? OR p.created_by_id = ?)";
    const incidentParams: unknown[] = isAdmin ? [] : [user.id];
    const planParams: unknown[] = isAdmin ? [] : [user.id, user.id];
    const dimensions = [["campus", campus], ["grade", grade], ["section", section]].filter(([, value]) => value);
    const incidentFilters = [incidentScope, ...dimensions.map(([field]) => "i." + field + " = ?")];
    const planFilters = [planScope, ...dimensions.map(([field]) => "p." + field + " = ?")];
    incidentParams.push(...dimensions.map(([, value]) => value));
    planParams.push(...dimensions.map(([, value]) => value));

    if (categoryId) { incidentFilters.push("i.category_id = ?"); incidentParams.push(categoryId); }
    if (tone) { incidentFilters.push("i.tone = ?"); incidentParams.push(tone); }
    if (from) {
      incidentFilters.push("i.incident_date >= ?"); incidentParams.push(from);
      planFilters.push("p.created_at >= ?"); planParams.push(from);
    }
    if (to) {
      incidentFilters.push("i.incident_date <= ?"); incidentParams.push(to);
      planFilters.push("p.created_at < DATE_ADD(?, INTERVAL 1 DAY)"); planParams.push(to);
    }
    if (drillStudent) {
      incidentFilters.push("i.student_id = ?"); incidentParams.push(drillStudent);
      planFilters.push("p.student_id = ?"); planParams.push(drillStudent);
    }

    const incidentWhere = incidentFilters.join(" AND ");
    const planWhere = planFilters.join(" AND ");
    const categoriesSql = `SELECT i.category_name, i.tone, COUNT(*) AS n, SUM(i.points) AS points
      FROM behavior_incidents i WHERE ${incidentWhere}
      GROUP BY i.category_name, i.tone ORDER BY n DESC, i.category_name, i.tone`;
    const mapCategory = (row: Record<string, unknown>) => ({
      name: String(row.category_name || "Uncategorized"), tone: String(row.tone), count: Number(row.n), points: Number(row.points),
    });

    if (drillStudent) {
      if (!isAdmin) {
        const access = await q(
          `SELECT 1 FROM behavior_incidents i WHERE i.student_id = ? AND ${incidentScope}
           UNION ALL SELECT 1 FROM behavior_progress_plans p WHERE p.student_id = ? AND ${planScope} LIMIT 1`,
          [drillStudent, user.id, drillStudent, user.id, user.id],
        );
        if (!access.length) return NextResponse.json({ error: "You do not have access to this student's behavior report." }, { status: 403 });
      }
      const [students, incidents, plans, categories] = await Promise.all([
        q("SELECT id, admission_no, full_name, grade, section, campus FROM students WHERE id = ?", [drillStudent]),
        q(`SELECT i.incident_no, DATE_FORMAT(i.incident_date, '%Y-%m-%d') AS incident_day, i.tone, i.category_name,
                  i.severity, i.points, i.status
             FROM behavior_incidents i WHERE ${incidentWhere}
            ORDER BY i.incident_date DESC, i.id DESC LIMIT 50`, incidentParams),
        q(`SELECT p.plan_no, p.goal, p.status, p.points_delta, DATE_FORMAT(p.review_date, '%Y-%m-%d') AS review_day,
                  DATE_FORMAT(p.created_at, '%Y-%m-%d %H:%i') AS created_at, COUNT(*) OVER () AS total_count
             FROM behavior_progress_plans p WHERE ${planWhere}
            ORDER BY p.created_at DESC, p.id DESC LIMIT 20`, planParams),
        q(categoriesSql, incidentParams),
      ]);
      const student = students[0];
      if (!student) return NextResponse.json({ error: "That student could not be found." }, { status: 404 });
      const byCategory = categories.map(mapCategory);
      return NextResponse.json({
        drill: {
          student: {
            id: Number(student.id), admissionNo: String(student.admission_no || ""), name: String(student.full_name || ""),
            grade: String(student.grade || ""), section: String(student.section || ""), campus: String(student.campus || ""),
          },
          counts: {
            total: byCategory.reduce((sum, row) => sum + row.count, 0),
            positive: byCategory.filter((row) => row.tone === "Positive").reduce((sum, row) => sum + row.count, 0),
            concern: byCategory.filter((row) => row.tone === "Concern").reduce((sum, row) => sum + row.count, 0),
            points: byCategory.reduce((sum, row) => sum + row.points, 0),
          },
          byCategory,
          incidents: incidents.map((row) => ({
            incidentNo: String(row.incident_no), incidentDate: String(row.incident_day), tone: String(row.tone),
            categoryName: String(row.category_name || ""), severity: String(row.severity), points: Number(row.points), status: String(row.status),
          })),
          planCount: Number(plans[0]?.total_count ?? 0),
          plans: plans.map((row) => ({
            planNo: String(row.plan_no), goal: String(row.goal || ""), status: String(row.status), pointsDelta: Number(row.points_delta),
            reviewDate: String(row.review_day || ""), createdAt: String(row.created_at || ""),
          })),
        },
        userRole: user.role,
      });
    }

    const [monthly, statuses, categories, students, plans, dimensionsRows, categoryOptions] = await Promise.all([
      q(`SELECT DATE_FORMAT(i.incident_date, '%Y-%m') AS ym, SUM(i.tone = 'Positive') AS positive,
                SUM(i.tone = 'Concern') AS concern, SUM(i.points) AS points
           FROM behavior_incidents i WHERE ${incidentWhere} GROUP BY ym ORDER BY ym`, incidentParams),
      q(`SELECT i.status, COUNT(*) AS n FROM behavior_incidents i WHERE ${incidentWhere} GROUP BY i.status ORDER BY i.status`, incidentParams),
      q(categoriesSql, incidentParams),
      q(`SELECT student_id, student_name, admission_no, grade, section, campus, positive_count, concern_count, positive_points, concern_points
           FROM (
             SELECT i.student_id, i.student_name, i.admission_no, i.grade, i.section, i.campus,
                    ROW_NUMBER() OVER (PARTITION BY i.student_id ORDER BY i.incident_date DESC, i.id DESC) AS newest,
                    SUM(i.tone = 'Positive') OVER (PARTITION BY i.student_id) AS positive_count,
                    SUM(i.tone = 'Concern') OVER (PARTITION BY i.student_id) AS concern_count,
                    SUM(CASE WHEN i.tone = 'Positive' THEN i.points ELSE 0 END) OVER (PARTITION BY i.student_id) AS positive_points,
                    SUM(CASE WHEN i.tone = 'Concern' THEN i.points ELSE 0 END) OVER (PARTITION BY i.student_id) AS concern_points
               FROM behavior_incidents i WHERE ${incidentWhere}
           ) student_counts WHERE newest = 1 ORDER BY student_name, admission_no, student_id`, incidentParams),
      q(`SELECT p.status, COUNT(*) AS n, SUM(p.points_delta) AS points FROM behavior_progress_plans p
           WHERE ${planWhere} GROUP BY p.status`, planParams),
      q(`SELECT DISTINCT i.campus, i.grade, i.section FROM behavior_incidents i WHERE ${incidentScope}
          UNION SELECT DISTINCT p.campus, p.grade, p.section FROM behavior_progress_plans p WHERE ${planScope}`,
        isAdmin ? [] : [user.id, user.id, user.id]),
      q("SELECT id, name, tone, is_active FROM behavior_categories ORDER BY is_active DESC, name"),
    ]);

    const trend = monthly.map((row) => ({
      month: String(row.ym), positive: Number(row.positive), concern: Number(row.concern), points: Number(row.points),
    }));
    const statusBreakdown = statuses.map((row) => ({ status: String(row.status), count: Number(row.n) }));
    const totals = {
      total: statusBreakdown.reduce((sum, row) => sum + row.count, 0),
      positive: trend.reduce((sum, row) => sum + row.positive, 0),
      concern: trend.reduce((sum, row) => sum + row.concern, 0),
      points: trend.reduce((sum, row) => sum + row.points, 0),
      students: students.length,
    };
    const mapStudent = (row: Record<string, unknown>) => ({
      studentId: Number(row.student_id), studentName: String(row.student_name || ""), admissionNo: String(row.admission_no || ""),
      grade: String(row.grade || ""), section: String(row.section || ""), campus: String(row.campus || ""),
    });
    const plansByStatus = ["Active", "Reopened", "Closed", "Completed"].map((status) => {
      const row = plans.find((item) => item.status === status);
      return { status, count: Number(row?.n ?? 0), points: Number(row?.points ?? 0) };
    });
    const planSummary = { statusBreakdown: plansByStatus, pointsDelta: plansByStatus.reduce((sum, row) => sum + row.points, 0) };
    const dimensionsOptions = dimensionsRows.map((row) => ({
      campus: String(row.campus || ""), grade: String(row.grade || ""), section: String(row.section || ""),
    }));

    return NextResponse.json({
      filters: { campus, grade, section, categoryId, tone, from, to }, totals, trend, statusBreakdown,
      categoryBreakdown: categories.map(mapCategory),
      students: students.map(mapStudent),
      repeatConcerns: students.filter((row) => Number(row.concern_count) >= 2).slice(0, 50).map((row) => ({
        ...mapStudent(row), count: Number(row.concern_count), points: Number(row.concern_points),
      })),
      positiveRecognition: students.filter((row) => Number(row.positive_count) > 0).slice(0, 50).map((row) => ({
        ...mapStudent(row), count: Number(row.positive_count), points: Number(row.positive_points),
      })),
      planSummary,
      options: {
        dimensions: dimensionsOptions,
        categories: categoryOptions.map((row) => ({
          id: Number(row.id), name: String(row.name), tone: String(row.tone), active: Number(row.is_active) === 1,
        })),
      },
      userRole: user.role,
    });
  } catch (error) {
    console.error("reporting-and-analytics GET failed", error);
    return NextResponse.json({ error: "Report could not be generated." }, { status: 500 });
  }
}
