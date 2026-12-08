import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { isoDate } from "@/lib/admission-inquiries";

/**
 * Generate Fee Decrement (PRD: accounting > generate fee decrement).
 *
 *   "Selected heads/students*, percentage ya amount*, reason*, effective
 *    date* > old/new preview > nonnegative validation > approve > future
 *    plan version update. Existing billed fee reduce karna ho to credit
 *    adjustment issue karein. Temporary decrement ka end date ho."
 *
 * How that lives here (the increment's mirror, pointed DOWN):
 *
 *   - SCOPE is explicit: chosen heads for chosen students. The base rate
 *     for a student+head is the published fee-structure version line -
 *     or an approved per-student override when one already stands (so a
 *     second decrement chains, never double-counts).
 *   - PREVIEW lays old -> new per student, with a nonnegative check: a
 *     cut that would drag a rate below zero refuses the whole preview.
 *   - BILLLED ARREARS are read-only: unpaid invoices are NOT reduced by
 *     the decrement - the screen lists them with a suggested one-cycle
 *     credit (charge x (old - new) / old for monthly heads) and an admin
 *     can ISSUE credit adjustments (fee_adjustments, applied) as its own
 *     action.
 *   - APPROVE then PUBLISH: per class+head, selecting EVERY active
 *     student updates the future plan version (new version_no, reduced
 *     line, old plans end the day before); a TEMPORARY batch additionally
 *     publishes a reversion version from the day after its end date, so
 *     rates come back on their own. A partial selection applies per-
 *     student approved overrides instead. Issued invoices are never
 *     edited on either path.
 */

const FREQUENCIES = ["Monthly", "One-Time", "Annual", "Term"];
const CHARGE_TYPE_BY_CATEGORY: Record<string, string> = {
  Tuition: "Tuition",
  Transport: "Transport",
  Admission: "Admission",
  Library: "Library",
  Examination: "Exam",
};

type VersionCore = {
  id: number;
  campus: string;
  session_name: string;
  class_name: string;
  version_no: number;
  effective_from: string;
  effective_to: string | null;
  default_due_day: number;
  status: string;
};

function round(amount: number, mode: string): number {
  if (mode === "Nearest 10") return round2(Math.round(amount / 10) * 10);
  if (mode === "Nearest 100") return round2(Math.round(amount / 100) * 100);
  if (mode === "Round Up 10") return round2(Math.ceil(amount / 10) * 10);
  if (mode === "Round Up 100") return round2(Math.ceil(amount / 100) * 100);
  return round2(amount);
}

function chargeTypeFor(category: string) {
  return CHARGE_TYPE_BY_CATEGORY[category] ?? "Other";
}

function todayIso(): string {
  const now = new Date();
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The raw cut BELOW ZERO stays negative on purpose: computeCut's
 * nonnegative rule must SEE it refuse the whole preview - rates are never
 * silently clamped to zero.
 */
function cut(oldRate: number, usePercentage: boolean, value: number, rounding: string): number {
  if (oldRate <= 0) return 0; /* a zero line stays zero */
  const raw = usePercentage ? oldRate * (1 - value / 100) : oldRate - value;
  return round(raw, rounding);
}

/** The published version whose window covers the date, for this slab. */
async function resolveBaseVersion(campus: string, sessionName: string, className: string, onDate: string) {
  const [rows] = await db.query(
    `SELECT id, campus, session_name, class_name, version_no, effective_from, effective_to, default_due_day, status
       FROM fee_structure_versions
      WHERE campus = ? AND session_name = ? AND class_name = ?
        AND status = 'Published'
        AND effective_from <= ?
        AND (effective_to IS NULL OR effective_to >= ?)
      ORDER BY effective_from DESC, version_no DESC
      LIMIT 1`,
    [campus, sessionName, className, onDate, onDate],
  );
  return ((rows as VersionCore[])[0] ?? null) as VersionCore | null;
}

type BaseLine = { headCode: string; headName: string; amount: number; frequency: string; dueDay: number | null };

async function loadBaseLines(versionId: number) {
  const [rows] = await db.query(
    `SELECT head_code AS headCode, head_name AS headName, amount, frequency, due_day AS dueDay
       FROM fee_structure_lines WHERE version_id = ? ORDER BY sort_order, id`,
    [versionId],
  );
  return (rows as BaseLine[]).map((line) => ({
    ...line,
    headCode: String(line.headCode ?? ""),
    headName: String(line.headName),
    amount: Number(line.amount),
    frequency: FREQUENCIES.includes(line.frequency) ? line.frequency : "Monthly",
    dueDay: line.dueDay === null ? null : Number(line.dueDay),
  }));
}

/** Active students of one class on one campus. */
async function loadClassStudents(campus: string, className: string) {
  const [rows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, s.grade AS className,
            COALESCE(s.family_code, '') AS familyCode
       FROM students s
      WHERE s.status = 'Active' AND s.grade = ? AND (s.campus = ? OR ? = '')
      ORDER BY s.full_name
      LIMIT 300`,
    [className, campus, campus],
  );
  return rows as { admissionNo: string; studentName: string; className: string; familyCode: string }[];
}

/**
 * Approved per-student overrides with their AMOUNTS - a decrement chains
 * on whatever rate the student actually pays today.
 */
async function loadOverrides(campus: string) {
  const [rows] = await db.query(
    `SELECT o.admission_no AS admissionNo, o.head_name AS headName, o.amount
       FROM fee_structure_overrides o
       JOIN students s ON s.admission_no = o.admission_no
      WHERE o.status = 'Approved' AND s.campus = ?`,
    [campus],
  );
  const map = new Map<string, Map<string, number>>();
  for (const row of rows as { admissionNo: string; headName: string; amount: string }[]) {
    const inner = map.get(row.admissionNo) ?? new Map<string, number>();
    inner.set(row.headName, Number(row.amount));
    map.set(row.admissionNo, inner);
  }
  return map;
}

/** Unpaid invoice lines that may be relieved by a credit adjustment. */
async function loadArrears(campus: string, admissions: string[], heads: string[]) {
  if (!admissions.length || !heads.length) return [];
  const [rows] = await db.query(
    `SELECT i.id AS invoiceId, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo,
            x.id AS itemId, x.fee_type AS feeHead, x.description AS description,
            x.amount AS chargedAmount
       FROM fee_invoices i
       JOIN fee_invoice_items x ON x.invoice_id = i.id
      WHERE i.admission_no IN (?) AND i.status IN ('Issued', 'Partially Paid', 'Overdue')
        AND x.fee_type IN (?) AND x.amount > 0
      ORDER BY i.issue_date, i.invoice_no`,
    [admissions, heads],
  );
  return rows as {
    invoiceId: number;
    invoiceNo: string;
    admissionNo: string;
    itemId: number;
    feeHead: string;
    description: string;
    chargedAmount: string;
  }[];
}

/* ================= the per-student cut, computed in one place ============== */

type CutInput = {
  campus: string;
  session: string;
  heads: string[];
  students: { admissionNo: string; className: string; studentName?: string }[];
  usePercentage: boolean;
  percentage: number;
  amount: number;
  rounding: string;
  effective: string;
};

type CutLine = {
  className: string;
  admissionNo: string;
  studentName: string;
  feeHead: string;
  headCode: string;
  baseVersionId: number | null;
  baseVersionNo: number | null;
  oldAmount: number;
  newAmount: number;
  frequency: string;
  dueDay: number | null;
  overrideLed: boolean;
};

type CutResult =
  | { ok: false; error: string }
  | {
      ok: true;
      lines: CutLine[];
      blocked: { className: string; reason: string }[];
      students: {
        admissionNo: string;
        studentName: string;
        className: string;
        totalOld: number;
        totalNew: number;
      }[];
      arrears: {
        admissionNo: string;
        studentName: string;
        invoiceId: number;
        invoiceNo: string;
        feeHead: string;
        description: string;
        chargedAmount: number;
        suggestedCredit: number;
      }[];
      arrearsTreatment: string;
      monthlySaving: number;
    };

async function computeCut(input: CutInput): Promise<CutResult> {
  if (!input.campus) return { ok: false, error: "Choose the campus the decrement applies to." };
  if (!input.session) return { ok: false, error: "Choose the session." };
  if (!input.heads.length) return { ok: false, error: "Pick at least one fee head to cut." };
  if (!input.students.length) return { ok: false, error: "Pick at least one student." };
  const value = input.usePercentage ? input.percentage : input.amount;
  if (!Number.isFinite(value) || value <= 0) return { ok: false, error: "Write the cut - percentage ya amount 0 se bara hona chahiye." };
  if (!input.effective) return { ok: false, error: "Choose the effective date." };

  const overrides = await loadOverrides(input.campus);
  const lines: CutLine[] = [];
  const blocked: { className: string; reason: string }[] = [];

  const rosterCache = new Map<string, { admissionNo: string; studentName: string }[]>();
  const rosterFor = async (className: string) => {
    const hit = rosterCache.get(className);
    if (hit) return hit;
    const list = await loadClassStudents(input.campus, className);
    rosterCache.set(className, list);
    return list;
  };

  for (const student of input.students) {
    const className = student.className;
    if (!className) {
      blocked.push({ className: "-", reason: `Student ${student.admissionNo} carries no class - pick them from the student chips.` });
      continue;
    }
    const baseVersion = await resolveBaseVersion(input.campus, input.session, className, input.effective);
    if (!baseVersion) {
      blocked.push({ className, reason: `No published fee-structure version of this class covers ${input.effective} - publish one from Fee Structure first.` });
      continue;
    }
    const baseLines = await loadBaseLines(baseVersion.id);
    for (const headName of input.heads) {
      const baseLine = baseLines.find((line) => line.headName === headName);
      if (!baseLine) {
        blocked.push({ className, reason: `Version ${baseVersion.version_no} does not carry the head "${headName}" for ${className}.` });
        continue;
      }
      const overrideRate = overrides.get(student.admissionNo)?.get(headName);
      const oldAmount = round2(overrideRate ?? baseLine.amount);
      const newAmount = cut(oldAmount, input.usePercentage, value, input.rounding);
      const roster = await rosterFor(className);
      const rosterHit = roster.find((r) => r.admissionNo === student.admissionNo);
      lines.push({
        className,
        admissionNo: student.admissionNo,
        studentName: rosterHit?.studentName || student.studentName || student.admissionNo,
        feeHead: baseLine.headName,
        headCode: baseLine.headCode,
        baseVersionId: baseVersion.id,
        baseVersionNo: baseVersion.version_no,
        oldAmount,
        newAmount,
        frequency: baseLine.frequency,
        dueDay: baseLine.dueDay,
        overrideLed: overrideRate !== undefined,
      });
    }
  }

  if (!lines.length) {
    const first = blocked[0];
    return { ok: false, error: first ? `Nothing to cut: ${first.reason}` : "Nothing to cut under this selection." };
  }

  /* NONNEGATIVE validation - a cut below ZERO refuses the whole preview */
  const negative = lines.filter((line) => line.newAmount < 0);
  if (negative.length) {
    return {
      ok: false,
      error: `Nonnegative rule: ${negative
        .slice(0, 3)
        .map((line) => `${line.studentName} - ${line.feeHead} (PKR ${round2(line.oldAmount)} minus PKR ${round2(input.usePercentage ? line.oldAmount - line.newAmount || line.oldAmount * (input.percentage / 100) : input.amount)}) would go negative`)
        .join("; ")}${negative.length > 3 ? ` +${negative.length - 3} more` : ""}. Kam cut likhein.`,
    };
  }

  /* per-student old vs new monthly totals */
  const students = [] as NonNullable<Extract<CutResult, { ok: true }>["students"]>;
  const byStudent = new Map<string, CutLine[]>();
  for (const line of lines) {
    const list = byStudent.get(line.admissionNo) ?? [];
    list.push(line);
    byStudent.set(line.admissionNo, list);
  }
  for (const [admissionNo, list] of byStudent) {
    students.push({
      admissionNo,
      studentName: list[0].studentName,
      className: list[0].className,
      totalOld: round2(list.reduce((sum, l) => sum + l.oldAmount, 0)),
      totalNew: round2(list.reduce((sum, l) => sum + l.newAmount, 0)),
    });
  }

  /* billed arrears that deserve a CREDIT adjustment, shown read-only */
  const arrearsRows = await loadArrears(input.campus, Array.from(byStudent.keys()), input.heads);
  const arrears: NonNullable<Extract<CutResult, { ok: true }>["arrears"]> = [];
  for (const row of arrearsRows) {
    const line = byStudent.get(row.admissionNo)?.find((l) => l.feeHead === row.feeHead);
    if (!line || line.frequency !== "Monthly" || line.oldAmount <= 0) continue;
    const suggestedCredit = round2((Number(row.chargedAmount) * (line.oldAmount - line.newAmount)) / line.oldAmount);
    if (suggestedCredit <= 0) continue;
    arrears.push({
      admissionNo: row.admissionNo,
      studentName: line.studentName,
      invoiceId: Number(row.invoiceId),
      invoiceNo: row.invoiceNo,
      feeHead: row.feeHead,
      description: String(row.description ?? ""),
      chargedAmount: round2(Number(row.chargedAmount)),
      suggestedCredit,
    });
  }

  const monthlySaving = round2(lines.reduce((sum, l) => sum + (l.oldAmount - l.newAmount), 0));
  const arrearsTreatment =
    "The decrement only rewrites FUTURE billing. Unpaid invoices above stay exactly as issued - to reduce an existing bill, issue the suggested credit adjustments (one billing-cycle worth of relief) as a separate admin action.";

  return { ok: true, lines, blocked, students, arrears, arrearsTreatment, monthlySaving };
}

/* ================================ GET ===================================== */

const BATCH_SELECT = `
  SELECT b.id, b.campus, b.session_name AS sessionName, b.percentage, b.rounding,
         b.amount_per_head AS amountPerHead, b.basis, b.direction,
         DATE_FORMAT(b.effective_from, '%Y-%m-%d') AS effectiveFrom, b.status,
         b.duration, DATE_FORMAT(b.end_date, '%Y-%m-%d') AS endDate,
         COALESCE(b.reason, '') AS reason,
         b.affected_students AS affectedStudents, b.excluded_students AS excludedStudents,
         COALESCE(b.published_version_nos, '') AS publishedVersionNos, COALESCE(b.notes, '') AS notes,
         COALESCE(b.created_by, '') AS createdBy,
         COALESCE(DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i'), '') AS createdAt,
         COALESCE(DATE_FORMAT(b.approved_at, '%Y-%m-%d %H:%i'), '') AS approvedAt,
         COALESCE(b.approved_by, '') AS approvedBy,
         COALESCE(DATE_FORMAT(b.published_at, '%Y-%m-%d %H:%i'), '') AS publishedAt,
         COALESCE(b.published_by, '') AS publishedBy
    FROM fee_increment_batches b`;

const DECREMENT_BATCH_WHERE = ` WHERE b.direction = 'Decrease'`;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const query = rawQuery(request);

  if (pickQuery(query, "view") === "preview") {
    const heads = (pickQuery(query, "heads") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
    let students: { admissionNo: string; className: string; studentName?: string }[] = [];
    try {
      const parsed = JSON.parse(pickQuery(query, "students") ?? "[]") as { admissionNo?: string; className?: string; studentName?: string }[];
      students = parsed
        .filter((s) => s && s.admissionNo)
        .map((s) => ({ admissionNo: String(s.admissionNo), className: String(s.className ?? ""), studentName: s.studentName ? String(s.studentName) : undefined }));
    } catch {
      return NextResponse.json({ error: "The student selection could not be read." }, { status: 400 });
    }
    const usePercentage = (pickQuery(query, "mode") ?? "amount") === "percentage";
    const result = await computeCut({
      campus: text(pickQuery(query, "campus"), 100),
      session: text(pickQuery(query, "session"), 32),
      heads,
      students,
      usePercentage,
      percentage: Number(pickQuery(query, "percentage") ?? 0),
      amount: Number(pickQuery(query, "amount") ?? 0),
      rounding: text(pickQuery(query, "rounding"), 12) || "Exact",
      effective: isoDate(pickQuery(query, "effective")) ?? todayIso(),
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json(result);
  }

  const [campusList, yearList, classList, headRows, versionRows, studentRows, batchRows, counterRows] = await Promise.all([
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db.query("SELECT name FROM academic_years ORDER BY id DESC").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db.query(
      "SELECT name FROM classes WHERE status = 'Active' AND archived_at IS NULL GROUP BY name ORDER BY MIN(id)",
    ).then(([rows]) => (rows as { name: string }[]).map(({ name }) => name)),
    db.query("SELECT name, category FROM fee_types WHERE status = 'Active' ORDER BY name").then(([r]) => r as { name: string; category: string }[]),
    db.query(
      `SELECT id, campus, session_name AS sessionName, class_name AS className, version_no AS versionNo,
              DATE_FORMAT(effective_from, '%Y-%m-%d') AS effectiveFrom,
              COALESCE(DATE_FORMAT(effective_to, '%Y-%m-%d'), '') AS effectiveTo, status
         FROM fee_structure_versions
        WHERE status = 'Published'
        ORDER BY campus, class_name, version_no DESC
        LIMIT 200`,
    ).then(([r]) => r as unknown[]),
    db.query(
      `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, s.grade AS className,
              COALESCE(s.family_code, '') AS familyCode
         FROM students s
        WHERE s.status = 'Active' AND s.grade IS NOT NULL AND s.grade <> ''
        ORDER BY s.grade, s.full_name
        LIMIT 500`,
    ).then(([r]) => r as { admissionNo: string; studentName: string; className: string; familyCode: string }[]),
    db.query(`${BATCH_SELECT}${DECREMENT_BATCH_WHERE} ORDER BY b.id DESC LIMIT 50`).then(([r]) => r as unknown[]),
    db.query(
      `SELECT
         (SELECT COUNT(*) FROM fee_increment_batches WHERE direction = 'Decrease') AS batches,
         (SELECT COUNT(*) FROM fee_increment_batches WHERE direction = 'Decrease' AND status = 'Pending Approval') AS pending,
         (SELECT COUNT(*) FROM fee_increment_batches WHERE direction = 'Decrease' AND status = 'Published') AS published,
         (SELECT COALESCE(SUM(i.old_amount - i.new_amount), 0) FROM fee_increment_items i
            JOIN fee_increment_batches b2 ON b2.id = i.batch_id
           WHERE b2.direction = 'Decrease' AND b2.status = 'Published') AS monthlySaving`,
    ).then(([r]) => (r as unknown as { batches: number; pending: number; published: number; monthlySaving: number }[])[0]),
  ]);

  const batches = [];
  for (const batch of batchRows as Record<string, unknown>[]) {
    const [items] = await db.query(
      `SELECT admission_no AS admissionNo, class_name AS className, fee_head AS feeHead,
              base_version_no AS baseVersionNo, old_amount AS oldAmount, new_amount AS newAmount
         FROM fee_increment_items WHERE batch_id = ? ORDER BY class_name, fee_head, admission_no`,
      [batch.id],
    );
    batches.push({ ...batch, items });
  }

  return NextResponse.json({
    options: {
      campuses: campusList,
      sessions: yearList.length ? yearList : ["2026 - 2027"],
      classes: classList,
      feeHeads: (headRows as { name: string }[]).map((row) => row.name),
      students: studentRows,
      publishedVersions: versionRows,
    },
    batches,
    counters: {
      batches: Number(counterRows.batches),
      pending: Number(counterRows.pending),
      published: Number(counterRows.published),
      monthlySaving: round2(Number(counterRows.monthlySaving)),
    },
    userRole: user.role,
    today: todayIso(),
  });
}

/* ================================ POST ==================================== */

/**
 * Plan install with an optional END DATE (a temporary interim version ends
 * when the decrement expires; the reversion version carries on after).
 */
async function installDecrementPlans(
  version: VersionCore,
  planEffectiveTo: string | null,
  lines: { headName: string; amount: number; frequency: string; dueDay: number | null }[],
  actor: string,
) {
  await db.query(
    `UPDATE fee_plans
        SET effective_to = DATE_SUB(?, INTERVAL 1 DAY)
      WHERE campus = ? AND session_name = ? AND class_name = ? AND is_active = 1
        AND effective_from <= DATE_SUB(?, INTERVAL 1 DAY)
        AND (effective_to IS NULL OR effective_to >= ?)`,
    [version.effective_from, version.campus, version.session_name, version.class_name, version.effective_from, version.effective_from],
  );
  await db.query(
    `UPDATE fee_plans SET is_active = 0
      WHERE campus = ? AND session_name = ? AND class_name = ? AND is_active = 1
        AND effective_from >= ?`,
    [version.campus, version.session_name, version.class_name, version.effective_from],
  );
  for (const line of lines) {
    const [types] = await db.query("SELECT category FROM fee_types WHERE name = ?", [line.headName]);
    const type = (types as { category: string }[])[0] ?? { category: "Other" };
    await db.query(
      `INSERT INTO fee_plans
         (campus, session_name, class_name, section_name, fee_head, charge_type, amount, frequency,
          effective_from, effective_to, due_day, version_id, is_active, created_by)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        version.campus,
        version.session_name,
        version.class_name,
        line.headName,
        chargeTypeFor(type.category),
        line.amount,
        line.frequency === "One-time" ? "One-Time" : line.frequency,
        version.effective_from,
        planEffectiveTo,
        line.dueDay || version.default_due_day,
        version.id,
        actor,
      ],
    );
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 12);
    const batchId = Number(body.batchId) || 0;

    /* ---------------- submit: freeze the computed cut into a batch ----------- */
    if (kind === "submit") {
      const studentPayload = Array.isArray(body.students)
        ? (body.students as { admissionNo?: string; studentName?: string; className?: string }[]).filter((s) => s.admissionNo)
        : [];
      const usePercentage = text(body.mode, 12) === "percentage";
      const duration = text(body.duration, 12) === "Temporary" ? "Temporary" : "Permanent";
      const effective = isoDate(String(body.effective ?? "")) ?? todayIso();
      const endDate = duration === "Temporary" ? isoDate(String(body.endDate ?? "")) : null;
      if (duration === "Temporary" && (!endDate || endDate <= effective)) {
        return NextResponse.json({ error: "A temporary decrement needs an end date AFTER its effective date." }, { status: 400 });
      }
      const reason = text(body.reason, 255);
      if (!reason) return NextResponse.json({ error: "Write the reason - every decrement must carry one." }, { status: 400 });

      const result = await computeCut({
        campus: text(body.campus, 100),
        session: text(body.session, 32),
        heads: parseCsv(body.heads),
        students: studentPayload.map((s) => ({ admissionNo: String(s.admissionNo), className: String(s.className ?? ""), studentName: s.studentName })),
        usePercentage,
        percentage: Number(body.percentage ?? 0),
        amount: Number(body.amount ?? 0),
        rounding: text(body.rounding, 12) || "Exact",
        effective,
      });
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

      /* a temporary cut must be class-WIDE so the end date can schedule its reversion */
      if (duration === "Temporary") {
        const roster = new Map<string, { admissionNo: string }[]>();
        for (const className of Array.from(new Set(result.lines.map((l) => l.className)))) {
          roster.set(
            className,
            (await loadClassStudents(text(body.campus, 100), className)).map((s) => ({ admissionNo: s.admissionNo })),
          );
        }
        for (const [className, members] of roster) {
          const selected = new Set(result.lines.filter((l) => l.className === className).map((l) => l.admissionNo));
          const missing = members.filter((m) => !selected.has(m.admissionNo));
          if (missing.length) {
            return NextResponse.json(
              { error: `Temporary decrement must be class-wide: select every active student of ${className} (missing: ${missing.slice(0, 3).map((m) => m.admissionNo).join(", ")}…) so the end date can schedule the reversion. Permanent decrements may target a few students.` },
              { status: 400 },
            );
          }
        }
      }

      const [res] = await db.query(
        `INSERT INTO fee_increment_batches
           (campus, session_name, percentage, rounding, amount_per_head, basis, direction, effective_from, status,
            duration, end_date, reason, affected_students, excluded_students, notes, is_demo, created_by)
         VALUES (?, ?, ?, ?, ?, 'Per Head', 'Decrease', ?, 'Pending Approval', ?, ?, ?, ?, 0, ?, ?, ?)`,
        [
          text(body.campus, 100),
          text(body.session, 32),
          usePercentage ? round2(Number(body.percentage)) : 0,
          text(body.rounding, 12) || "Exact",
          usePercentage ? 0 : round2(Number(body.amount)),
          effective,
          duration,
          endDate,
          reason,
          new Set(result.lines.map((l) => l.admissionNo)).size,
          text(body.notes, 255),
          0,
          actor,
        ],
      );
      const batchIdNew = Number((res as { insertId: number }).insertId);
      for (const line of result.lines) {
        await db.query(
          `INSERT INTO fee_increment_items
             (batch_id, admission_no, override_led, class_name, fee_head, head_code, base_version_id, base_version_no,
              old_amount, new_amount, frequency, due_day, affected_students)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [batchIdNew, line.admissionNo, line.overrideLed ? 1 : 0, line.className, line.feeHead, line.headCode, line.baseVersionId,
           line.baseVersionNo, line.oldAmount, line.newAmount, line.frequency, line.dueDay],
        );
      }
      return NextResponse.json({
        message: `Decrement batch #${batchIdNew} submitted for approval - ${result.lines.length} line(s) frozen at ${usePercentage ? `-${round2(Number(body.percentage))}%` : `-PKR ${round2(Number(body.amount))}`} per head (${duration.toLowerCase()}${endDate ? `, reverts after ${endDate}` : ""}).`,
        batchId: batchIdNew,
      });
    }

    /* every other action moves money rules; non-admins get the honest 403 */
    if (kind === "approve" || kind === "publish" || kind === "discard" || kind === "credit") {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Approving, publishing, discarding and issuing credit adjustments needs admin permission." }, { status: 403 });
      }
      if (!batchId) return NextResponse.json({ error: "Choose a batch to act on." }, { status: 400 });

      const [batchRows] = await db.query(
        `SELECT id, campus, session_name, percentage, rounding, amount_per_head, direction, basis,
                DATE_FORMAT(effective_from, '%Y-%m-%d') AS effectiveFrom,
                duration, DATE_FORMAT(end_date, '%Y-%m-%d') AS endDate,
                status, approved_at, published_at
           FROM fee_increment_batches WHERE id = ?`,
        [batchId],
      );
      const batch = (batchRows as {
        id: number; campus: string; session_name: string; percentage: number; rounding: string;
        amount_per_head: number | null; direction: string; basis: string;
        effectiveFrom: string; duration: string; endDate: string | null;
        status: string; approved_at: string | null; published_at: string | null;
      }[])[0];
      if (!batch) return NextResponse.json({ error: "That decrement batch does not exist." }, { status: 404 });
      if (batch.direction !== "Decrease") {
        return NextResponse.json({ error: "That batch is an increment, not a decrement." }, { status: 409 });
      }
      const usePercentage = Number(batch.amount_per_head ?? 0) === 0;
      const cutValue = usePercentage ? round2(Number(batch.percentage)) : round2(Number(batch.amount_per_head ?? 0));
      if (cutValue <= 0) return NextResponse.json({ error: "That batch carries no cut to apply." }, { status: 409 });

      if (kind === "approve") {
        if (batch.status !== "Pending Approval") {
          return NextResponse.json(
            { error: batch.status === "Published" ? "This batch is already published." : "Only a submitted batch can be approved." },
            { status: 409 },
          );
        }
        if (batch.approved_at) return NextResponse.json({ error: "Already approved by an admin earlier." }, { status: 409 });
        await db.query(
          `UPDATE fee_increment_batches SET approved_at = NOW(), approved_by = ? WHERE id = ? AND approved_at IS NULL`,
          [actor, batchId],
        );
        return NextResponse.json({ message: `Batch #${batchId} approved - publish when ready.` });
      }

      if (kind === "discard") {
        if (batch.status === "Published") {
          return NextResponse.json({ error: "A published decrement cannot be discarded - reverse it through a fresh increment and credit adjustments." }, { status: 409 });
        }
        await db.query(`UPDATE fee_increment_batches SET status = 'Discarded', approved_by = COALESCE(approved_by, ?) WHERE id = ?`, [actor, batchId]);
        return NextResponse.json({ message: `Batch #${batchId} discarded - nothing was cut.` });
      }

      if (kind === "credit") {
        /* THE billed-fee route: unpaid invoices are relieved through issued
           credit adjustments - one billing-cycle worth of relief per line */
        const [itemRows] = await db.query(
          `SELECT id, admission_no AS admissionNo, class_name AS className, fee_head AS feeHead,
                  old_amount AS oldAmount, new_amount AS newAmount, frequency
             FROM fee_increment_items WHERE batch_id = ?`,
          [batchId],
        );
        const items = itemRows as {
          id: number; admissionNo: string; className: string; feeHead: string;
          oldAmount: string; newAmount: string; frequency: string;
        }[];
        if (!items.length) return NextResponse.json({ error: "The batch carries no frozen lines to credit." }, { status: 409 });

        const arrearsRows = await loadArrears(
          batch.campus,
          Array.from(new Set(items.map((i) => i.admissionNo))),
          Array.from(new Set(items.map((i) => i.feeHead))),
        );
        const lineBy = new Map(items.map((i) => [`${i.admissionNo}::${i.feeHead}`, i]));
        /* Idempotency per invoice+head without a fee_head column here: the
           exact per-line ledger_ref is re-derived and checked for existence. */
        const ledgerRefBase = `DEC-BATCH-${batchId}`;
        const [covered] = await db.query(
          `SELECT ledger_ref FROM fee_adjustments WHERE ledger_ref LIKE ?`,
          [`${ledgerRefBase}-%`],
        );
        const coveredRefs = new Set((covered as { ledger_ref: string }[]).map((r) => r.ledger_ref));

        let issued = 0;
        let skipped = 0;
        const issuedNos: { adjustmentNo: string; amount: number }[] = [];
        for (const row of arrearsRows) {
          const line = lineBy.get(`${row.admissionNo}::${row.feeHead}`);
          if (!line || line.frequency !== "Monthly" || Number(line.oldAmount) <= 0) continue;
          const oldAmount = round2(Number(line.oldAmount));
          const newAmount = round2(Number(line.newAmount));
          const credit = round2((Number(row.chargedAmount) * (oldAmount - newAmount)) / oldAmount);
          if (credit <= 0) continue;
          const headToken = row.feeHead.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 28).replace(/-+$/, "").toLowerCase() || "head";
          const ledgerRef = `${ledgerRefBase}-${row.invoiceId}-${headToken}`.slice(0, 60);
          if (coveredRefs.has(ledgerRef)) {
            skipped += 1;
            continue;
          }
          const [adjRes] = await db.query(
            `INSERT INTO fee_adjustments
               (adjustment_no, type, target_type, invoice_id, amount, reason, status,
                requested_by, requested_at, approved_by, approved_at, applied_at, ledger_ref)
             VALUES (?, 'Credit Adjustment', 'Invoice', ?, ?, ?, 'Applied',
                     ?, NOW(), ?, NOW(), NOW(), ?)`,
            [
              `ADJ-DEC-${batchId}-${arrearsRows.indexOf(row) + 1}-${Date.now().toString(36).slice(-4)}`,
              Number(row.invoiceId),
              credit,
              `Fee decrement batch #${batchId}: one billing-cycle rate relief on ${row.feeHead} (${oldAmount} -> ${newAmount}); invoice ${row.invoiceNo}`,
              actor,
              actor,
              ledgerRef,
            ],
          );
          issued += 1;
          issuedNos.push({ adjustmentNo: String((adjRes as { insertId: number }).insertId), amount: credit });
        }
        if (!issued && !skipped) {
          return NextResponse.json({ error: "No unpaid invoice lines among the selected heads deserve a credit right now." }, { status: 409 });
        }
        return NextResponse.json({
          message: `Credit adjustments issued: ${issued} applied${skipped ? `, ${skipped} already covered by batch #${batchId}` : ""}. The affected bills' balances drop by the applied credits.`,
        });
      }

      /* kind === publish */
      if (batch.status !== "Pending Approval") {
        return NextResponse.json({ error: "Only an approved-pending batch can publish." }, { status: 409 });
      }
      if (!batch.approved_at) {
        return NextResponse.json({ error: "An admin must approve this batch before it publishes." }, { status: 409 });
      }

      const [itemRows] = await db.query(
        `SELECT id, admission_no AS admissionNo, override_led AS overrideLed, class_name AS className, fee_head AS feeHead, head_code AS headCode,
                base_version_id AS baseVersionId, base_version_no AS baseVersionNo,
                old_amount AS oldAmount, new_amount AS newAmount, frequency, due_day AS dueDay
           FROM fee_increment_items WHERE batch_id = ? ORDER BY class_name, fee_head, admission_no`,
        [batchId],
      );
      const itemsTyped = itemRows as {
        id: number; admissionNo: string; overrideLed: number; className: string; feeHead: string; headCode: string;
        baseVersionId: number | null; baseVersionNo: number | null;
        oldAmount: string; newAmount: string; frequency: string; dueDay: number | null;
      }[];
      if (!itemsTyped.length) return NextResponse.json({ error: "The batch carries no lines to publish." }, { status: 409 });

      /* group lines per class+head, split into class-wide vs per-student */
      const groups = new Map<string, typeof itemsTyped>();
      for (const item of itemsTyped) {
        const key = `${item.className}::${item.feeHead}`;
        const list = groups.get(key) ?? [];
        list.push(item);
        groups.set(key, list);
      }

      const publishedVersionNos: string[] = [];
      const planInstalls: { versionId: number; revertVersionId: number | null; revertAnchorOld: number; className: string; feeHead: string }[] = [];
      let perStudentCount = 0;
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        for (const [key, group] of groups) {
          const [className, feeHead] = key.split("::");
          const roster = await loadClassStudents(batch.campus, className);
          const selected = new Set(group.map((g) => g.admissionNo));
          const classWide = roster.every((r) => selected.has(r.admissionNo));
          const baseVersion = await resolveBaseVersion(batch.campus, batch.session_name, className, batch.effectiveFrom);
          if (!baseVersion) {
            await connection.rollback();
            connection.release();
            return NextResponse.json(
              { error: `Class ${className} no longer has a published base version - re-check before publishing.` },
              { status: 409 },
            );
          }
          const baseLines = await loadBaseLines(baseVersion.id);
          const baseLine = baseLines.find((line) => line.headName === feeHead);
          if (!baseLine) {
            await connection.rollback();
            connection.release();
            return NextResponse.json(
              { error: `Base version no longer carries the head ${feeHead} for ${className} - re-check before publishing.` },
              { status: 409 },
            );
          }

          if (classWide) {
            /* ---- future plan version update: the WHOLE class moves ---- */
            const baseOld = round2(baseLine.amount);
            /* the anchor is a student billed at the PLAIN base rate (never
               override-led): its frozen old amount must still equal today's
               base line or the rates moved since submit (drift). */
            const anchors = group.filter((item) => !item.overrideLed);
            const anchor = anchors.find(
              (item) => Number(item.baseVersionId) === baseVersion.id && round2(Number(item.oldAmount)) === baseOld,
            );
            if (!anchor) {
              const allOverrideLed = group.length > 0 && group.every((item) => item.overrideLed);
              await connection.rollback();
              connection.release();
              return NextResponse.json(
                {
                  error: allOverrideLed
                    ? `Every chosen student of ${className} is already on a per-student override - a class-wide cut cannot publish cleanly. Use per-student decrements, or start by reversing those overrides.`
                    : `Rates moved since the batch was submitted (${className} - ${feeHead}). Discard it and raise a fresh decrement on the current rates.`,
                },
                { status: 409 },
              );
            }
            const planNewAmount = round2(Number(anchor.newAmount));

            const [maxRows] = await connection.query(
              "SELECT COALESCE(MAX(version_no), 0) + 1 AS nextNo FROM fee_structure_versions WHERE campus = ? AND session_name = ? AND class_name = ?",
              [baseVersion.campus, baseVersion.session_name, baseVersion.class_name],
            );
            const nextNo = Number((maxRows as { nextNo: number }[])[0].nextNo);
            const [insertVersion] = await connection.query(
              `INSERT INTO fee_structure_versions
                 (campus, session_name, class_name, version_no, effective_from, effective_to, default_due_day,
                  status, notes, is_demo, created_by, approved_at, approved_by, published_at, published_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'Published', ?, 0, ?, NOW(), ?, NOW(), ?)`,
              [
                baseVersion.campus,
                baseVersion.session_name,
                baseVersion.class_name,
                nextNo,
                batch.effectiveFrom,
                batch.endDate, /* temporary's version expires on its end date */
                baseVersion.default_due_day,
                `Fee decrement batch #${batchId} - ${usePercentage ? `${cutValue}% cut` : `PKR ${cutValue} cut`} on ${feeHead}${batch.endDate ? `, reverts after ${batch.endDate}` : ""}`,
                actor,
                actor,
                actor,
              ],
            );
            const newVersionId = Number((insertVersion as { insertId: number }).insertId);
            for (const line of baseLines) {
              await connection.query(
                `INSERT INTO fee_structure_lines
                   (version_id, head_code, head_name, amount, frequency, due_day, is_optional, sort_order)
                 VALUES (?, ?, ?, ?, ?, ?, 0, 0)`,
                [
                  newVersionId,
                  line.headCode,
                  line.headName,
                  line.headName === feeHead ? planNewAmount : round2(line.amount),
                  line.frequency === "One-time" ? "One-Time" : line.frequency,
                  line.dueDay || baseVersion.default_due_day,
                ],
              );
            }
            /* the base version ends the day before the cut takes over */
            await connection.query(
              `UPDATE fee_structure_versions SET effective_to = DATE_SUB(?, INTERVAL 1 DAY)
                WHERE id = ? AND (effective_to IS NULL OR effective_to >= ?)`,
              [batch.effectiveFrom, baseVersion.id, batch.effectiveFrom],
            );
            publishedVersionNos.push(`${className} v${nextNo}`);
            /* a TEMPORARY cut schedules its reversion: the day after the end
               date, the original rates resume as their own version */
            let revertVersionId: number | null = null;
            if (batch.endDate) {
              const [revertMaxRows] = await connection.query(
                "SELECT COALESCE(MAX(version_no), 0) + 1 AS nextNo FROM fee_structure_versions WHERE campus = ? AND session_name = ? AND class_name = ?",
                [baseVersion.campus, baseVersion.session_name, baseVersion.class_name],
              );
              const revertNo = Number((revertMaxRows as { nextNo: number }[])[0].nextNo);
              const [insertRevert] = await connection.query(
                `INSERT INTO fee_structure_versions
                   (campus, session_name, class_name, version_no, effective_from, effective_to, default_due_day,
                    status, notes, is_demo, created_by, approved_at, approved_by, published_at, published_by)
                 VALUES (?, ?, ?, ?, DATE_ADD(?, INTERVAL 1 DAY), NULL, ?, 'Published', ?, 0, ?, NOW(), ?, NOW(), ?)`,
                [
                  baseVersion.campus,
                  baseVersion.session_name,
                  baseVersion.class_name,
                  revertNo,
                  batch.endDate,
                  baseVersion.default_due_day,
                  `Fee decrement batch #${batchId} reversion - original rates resume after ${batch.endDate}`,
                  actor,
                  actor,
                  actor,
                ],
              );
              revertVersionId = Number((insertRevert as { insertId: number }).insertId);
              /* the reversion carries the FULL structure back at the original
                 rates - the cut head returns to the base version's amount */
              for (const line of baseLines) {
                await connection.query(
                  `INSERT INTO fee_structure_lines
                     (version_id, head_code, head_name, amount, frequency, due_day, is_optional, sort_order)
                   VALUES (?, ?, ?, ?, ?, ?, 0, 0)`,
                  [
                    revertVersionId,
                    line.headCode,
                    line.headName,
                    line.headName === feeHead ? baseOld : round2(line.amount),
                    line.frequency === "One-time" ? "One-Time" : line.frequency,
                    line.dueDay || baseVersion.default_due_day,
                  ],
                );
              }
              publishedVersionNos.push(`${className} v${revertNo} reversion`);
            }
            planInstalls.push({
              versionId: newVersionId,
              revertVersionId,
              revertAnchorOld: round2(Number(anchor.oldAmount)),
              className,
              feeHead,
            });
          } else {
            /* ---- partial selection: per-student approved overrides ---- */
            for (const item of group) {
              await connection.query(
                `INSERT INTO fee_structure_overrides
                   (admission_no, version_id, head_code, head_name, amount, reason, status,
                    requested_by, approved_at, approved_by, decided_at, is_demo)
                 VALUES (?, NULL, ?, ?, ?, ?, 'Approved', ?, NOW(), ?, NOW(), 0)`,
                [
                  item.admissionNo,
                  item.headCode ?? "",
                  item.feeHead,
                  round2(Number(item.newAmount)),
                  `Fee decrement batch #${batchId}: rate cut${batch.endDate ? ` until ${batch.endDate}` : ""} - ${round2(Number(item.oldAmount))} -> ${round2(Number(item.newAmount))}`,
                  actor,
                  actor,
                ],
              );
              perStudentCount += 1;
            }
          }
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }

      /* plans install happens outside the version transaction */
      for (const install of planInstalls) {
        const [versionRows] = await db.query(
          `SELECT id, campus, session_name, class_name, version_no, DATE_FORMAT(effective_from, '%Y-%m-%d') AS effective_from,
                  effective_to, default_due_day, status
             FROM fee_structure_versions WHERE id = ?`,
          [install.versionId],
        );
        const interim = (versionRows as VersionCore[])[0];
        if (!interim) continue;
        const interimLines = await loadBaseLines(interim.id); /* already carries the cut head */
        await installDecrementPlans(
          interim,
          batch.endDate,
          interimLines.map((line) => ({ headName: line.headName, amount: round2(line.amount), frequency: line.frequency, dueDay: line.dueDay })),
          actor,
        );
        if (install.revertVersionId) {
          const [revertRows] = await db.query(
            `SELECT id, campus, session_name, class_name, version_no, DATE_FORMAT(effective_from, '%Y-%m-%d') AS effective_from,
                    effective_to, default_due_day, status
               FROM fee_structure_versions WHERE id = ?`,
            [install.revertVersionId],
          );
          const revert = (revertRows as VersionCore[])[0];
          if (revert) {
            const revertLines = interimLines.map((line) =>
              line.headName === install.feeHead
                ? { headName: line.headName, amount: install.revertAnchorOld, frequency: line.frequency, dueDay: line.dueDay }
                : { headName: line.headName, amount: round2(line.amount), frequency: line.frequency, dueDay: line.dueDay },
            );
            await installDecrementPlans(revert, null, revertLines, actor);
          }
        }
      }

      await db.query(
        `UPDATE fee_increment_batches SET status = 'Published', published_at = NOW(), published_by = ?, published_version_nos = ? WHERE id = ?`,
        [actor, publishedVersionNos.join(", "), batchId],
      );

      return NextResponse.json({
        message: `Published: ${publishedVersionNos.length ? `${publishedVersionNos.join(", ")}${perStudentCount ? ` + ${perStudentCount} per-student override(s)` : ""}` : `${perStudentCount} per-student override(s)`} from ${batch.effectiveFrom} - future bills bill at the cut rates${batch.endDate ? `, reverting after ${batch.endDate}` : ""}; issued invoices stay as issued.`,
      });
    }

    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("Fee decrement action failed:", error);
    return NextResponse.json(
      { error: `The action could not be completed${error instanceof Error ? `: ${error.message}` : "."}` },
      { status: 500 },
    );
  }
}

/* a tiny helper so the heads parse identically everywhere */
function parseCsv(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
