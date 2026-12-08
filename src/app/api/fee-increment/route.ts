import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { isoDate } from "@/lib/admission-inquiries";

/**
 * Generate Fee Increment By Percentage (PRD: accounting > generate fee
 * increment > increment by percentage).
 *
 *   "Campus/class/fee heads*, base version*, percentage*, rounding*,
 *    effective date* enter > old/new per-student rate preview > excluded
 *    students/discount treatment check > approval > publish new fee-plan
 *    version. Misal PKR 5,000 par 10% increment se PKR 5,500 base rate.
 *    Issued invoices change na hon."
 *
 * How that lives here:
 *
 *   - The BASE is the published fee-structure version whose window covers
 *     the effective date, one per class. The percentage applies only to
 *     the chosen fee heads; the rest of the version's lines copy across
 *     unchanged.
 *   - The PREVIEW is computed, never trusted from the client: base line
 *     amounts are re-read from the base version, lifted by the percentage,
 *     rounded by the chosen rule (misal PKR 5,000 + 10% = PKR 5,500), and
 *     laid out per student - who carries an approved discount, who is
 *     override-locked, and who is excluded, each explicit.
 *   - SUBMIT freezes that computed preview into a batch with
 *     Pending Approval status; APPROVE stamps the admin decision;
 *     PUBLISH re-computes once more (a drift between submit-time and
 *     publish-time base rates refuses the publish) and only then:
 *     a new version_no of the fee structure is published with the lifted
 *     amounts, old plans end the day before the effective date, fresh
 *     fee_plans install from it, and excluded students lock their old
 *     rate through approved overrides. Discounts were never stored as
 *     amounts on the plans - they keep applying on the NEW base rate.
 *   - Issued invoices are read NOWHERE on this path. They carry their own
 *     charge lines, so whatever they were billed stays as billed.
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

function lift(base: number, percentage: number, rounding: string): number {
  if (base <= 0) return 0; /* a zero line stays zero - there is nothing to lift */
  return round(base * (1 + percentage / 100), rounding);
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

/** The first approved family-discount rule still in force for each family. */
async function loadFamilyDiscounts(campus: string, sessionName: string, onDate: string) {
  const [rules] = await db.query(
    `SELECT r.id, r.family_code AS familyCode, r.rule_name AS ruleName, r.discount_type AS discountType,
            r.discount_value AS discountValue
       FROM fee_family_discount_rules r
      WHERE r.campus = ? AND r.session_name = ? AND r.status = 'Approved'
        AND r.effective_from <= ?
        AND (r.effective_to IS NULL OR r.effective_to >= ?)
      ORDER BY r.effective_from DESC, r.id DESC`,
    [campus, sessionName, onDate, onDate],
  );
  const map = new Map<string, string>();
  for (const rule of rules as { familyCode: string; ruleName: string }[]) {
    if (!rule.familyCode || map.has(rule.familyCode)) continue;
    map.set(rule.familyCode, rule.ruleName);
  }
  return map;
}

/** Approved per-student overrides, by admission no -> head name. */
async function loadOverrides(campus: string) {
  const [rows] = await db.query(
    `SELECT o.admission_no AS admissionNo, o.head_name AS headName, o.amount
       FROM fee_structure_overrides o
       JOIN students s ON s.admission_no = o.admission_no
      WHERE o.status = 'Approved' AND s.campus = ?`,
    [campus],
  );
  const map = new Map<string, Set<string>>();
  for (const row of rows as { admissionNo: string; headName: string }[]) {
    const set = map.get(row.admissionNo) ?? new Set<string>();
    set.add(row.headName);
    map.set(row.admissionNo, set);
  }
  return map;
}

/* ================= the per-student lift, computed in one place ============== */

type LiftInput = {
  campus: string;
  session: string;
  classes: string[];
  heads: string[];
  percentage: number;
  rounding: string;
  effective: string;
  excludedAdmissions: string[];
};

type LiftLine = {
  className: string;
  feeHead: string;
  headCode: string;
  baseVersionId: number | null;
  baseVersionNo: number | null;
  oldAmount: number;
  newAmount: number;
  frequency: string;
  dueDay: number | null;
  affectedStudents: number;
};

type LiftResult =
  | { ok: false; error: string }
  | {
      ok: true;
      lines: LiftLine[];
      blocked: { className: string; reason: string }[];
      students: {
        admissionNo: string;
        studentName: string;
        className: string;
        linesOldNew: { feeHead: string; oldAmount: number; newAmount: number }[];
        totalOld: number;
        totalNew: number;
        discountName: string;
        discountNote: string;
        overrideHeads: string[];
        excluded: boolean;
      }[];
      discountTreatment: string;
    };

async function computeLift(input: LiftInput): Promise<LiftResult> {
  if (!input.campus) return { ok: false, error: "Choose the campus the increment applies to." };
  if (!input.session) return { ok: false, error: "Choose the session." };
  if (!input.classes.length) return { ok: false, error: "Pick at least one class." };
  if (!input.heads.length) return { ok: false, error: "Pick at least one fee head to lift." };
  if (!Number.isFinite(input.percentage) || input.percentage === 0)
    return { ok: false, error: "Write a percentage - 0 lifts nothing." };
  if (!input.effective) return { ok: false, error: "Choose the effective date." };

  const excludedSet = new Set(input.excludedAdmissions);
  const lines: LiftLine[] = [];
  const blocked: { className: string; reason: string }[] = [];

  for (const className of input.classes) {
    const baseVersion = await resolveBaseVersion(input.campus, input.session, className, input.effective);
    if (!baseVersion) {
      blocked.push({
        className,
        reason: `No published fee-structure version of this class covers ${input.effective} - publish one from Fee Structure first.`,
      });
      continue;
    }
    const baseLines = await loadBaseLines(baseVersion.id);
    for (const headName of input.heads) {
      const baseLine = baseLines.find((line) => line.headName === headName);
      if (!baseLine) {
        blocked.push({
          className,
          reason: `Version ${baseVersion.version_no} does not carry the head "${headName}" - it cannot be lifted for this class.`,
        });
        continue;
      }
      const students = await loadClassStudents(input.campus, className);
      lines.push({
        className,
        feeHead: baseLine.headName,
        headCode: baseLine.headCode,
        baseVersionId: baseVersion.id,
        baseVersionNo: baseVersion.version_no,
        oldAmount: round2(baseLine.amount),
        newAmount: lift(baseLine.amount, input.percentage, input.rounding),
        frequency: baseLine.frequency,
        dueDay: baseLine.dueDay,
        affectedStudents: students.filter((s) => !excludedSet.has(s.admissionNo)).length,
      });
    }
  }

  if (!lines.length) {
    const first = blocked[0];
    return { ok: false, error: first ? `Nothing to lift: ${first.reason}` : "Nothing to lift under this selection." };
  }

  /* the per-student view: every student's old vs new monthly load */
  const discounts = await loadFamilyDiscounts(input.campus, input.session, input.effective);
  const overrides = await loadOverrides(input.campus);
  const students: NonNullable<Extract<LiftResult, { ok: true }>["students"]> = [];
  const seen = new Set<string>();

  for (const className of input.classes) {
    const classLines = lines.filter((line) => line.className === className);
    if (!classLines.length) continue;
    const roster = await loadClassStudents(input.campus, className);
    for (const student of roster) {
      const excluded = excludedSet.has(student.admissionNo);
      const headsOldNew = classLines.map((line) => ({
        feeHead: line.feeHead,
        oldAmount: line.oldAmount,
        newAmount: excluded || line.newAmount === line.oldAmount ? line.oldAmount : line.newAmount,
      }));
      students.push({
        admissionNo: student.admissionNo,
        studentName: student.studentName,
        className,
        linesOldNew: headsOldNew,
        totalOld: round2(headsOldNew.reduce((sum, h) => sum + h.oldAmount, 0)),
        totalNew: round2(headsOldNew.reduce((sum, h) => sum + h.newAmount, 0)),
        discountName: discounts.get(student.familyCode) ?? "",
        discountNote: discounts.get(student.familyCode)
          ? "Approved discount re-applies on the NEW base rate - the percentage grows it too."
          : "",
        overrideHeads: Array.from(overrides.get(student.admissionNo) ?? []).filter((h) =>
          classLines.some((line) => line.feeHead === h),
        ),
        excluded,
      });
      seen.add(student.admissionNo);
    }
  }

  const discountTreatment =
    "Approved family discounts are stored as their own rule values, never as plan amounts - so only the base rate grows here and every discount keeps applying on the new base. An approved per-student override WINS over the new plan, so an override-locked head is marked below: the increment will not reach that student's bill while the override stands.";

  return { ok: true, lines, blocked, students, discountTreatment };
}

/* ================================ GET ===================================== */

const BATCH_SELECT = `
  SELECT b.id, b.campus, b.session_name AS sessionName, b.percentage, b.rounding,
         DATE_FORMAT(b.effective_from, '%Y-%m-%d') AS effectiveFrom, b.status,
         b.affected_students AS affectedStudents, b.excluded_students AS excludedStudents,
         COALESCE(b.published_version_nos, '') AS publishedVersionNos, COALESCE(b.notes, '') AS notes,
         COALESCE(b.created_by, '') AS createdBy,
         COALESCE(DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i'), '') AS createdAt,
         COALESCE(DATE_FORMAT(b.approved_at, '%Y-%m-%d %H:%i'), '') AS approvedAt,
         COALESCE(b.approved_by, '') AS approvedBy,
         COALESCE(DATE_FORMAT(b.published_at, '%Y-%m-%d %H:%i'), '') AS publishedAt,
         COALESCE(b.published_by, '') AS publishedBy
    FROM fee_increment_batches b`;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const query = rawQuery(request);

  if (pickQuery(query, "view") === "preview") {
    const classes = (pickQuery(query, "classes") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    const heads = (pickQuery(query, "heads") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
    const excludedAdmissions = (pickQuery(query, "excluded") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    const result = await computeLift({
      campus: text(pickQuery(query, "campus"), 100),
      session: text(pickQuery(query, "session"), 32),
      classes,
      heads,
      percentage: Number(pickQuery(query, "percentage")),
      rounding: text(pickQuery(query, "rounding"), 12),
      effective: isoDate(pickQuery(query, "effective")) ?? todayIso(),
      excludedAdmissions,
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json(result);
  }

  const [campusList, yearList, classRows, headRows, versionRows, batchRows, counterRows] = await Promise.all([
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
    db.query(`${BATCH_SELECT} ORDER BY b.id DESC LIMIT 50`).then(([r]) => r as unknown[]),
    db.query(
      `SELECT
         (SELECT COUNT(*) FROM fee_increment_batches) AS batches,
         (SELECT COUNT(*) FROM fee_increment_batches WHERE status = 'Pending Approval') AS pending,
         (SELECT COUNT(*) FROM fee_increment_batches WHERE status = 'Published') AS published,
         (SELECT COALESCE(SUM(affected_students), 0) FROM fee_increment_batches WHERE status = 'Published') AS studentsLifted`,
    ).then(([r]) => (r as unknown as { batches: number; pending: number; published: number; studentsLifted: number }[])[0]),
  ]);

  const batches = [];
  for (const batch of batchRows as Record<string, unknown>[]) {
    const [items] = await db.query(
      `SELECT class_name AS className, fee_head AS feeHead, base_version_no AS baseVersionNo,
              old_amount AS oldAmount, new_amount AS newAmount, affected_students AS affectedStudents
         FROM fee_increment_items WHERE batch_id = ? ORDER BY class_name, fee_head`,
      [batch.id],
    );
    const [exclusions] = await db.query(
      `SELECT admission_no AS admissionNo, student_name AS studentName, class_name AS className, reason
         FROM fee_increment_exclusions WHERE batch_id = ?`,
      [batch.id],
    );
    batches.push({ ...batch, items, exclusions });
  }

  return NextResponse.json({
    options: {
      campuses: campusList,
      sessions: yearList.length ? yearList : ["2026 - 2027"],
      classes: classRows,
      feeHeads: (headRows as { name: string }[]).map((row) => row.name),
      publishedVersions: versionRows,
    },
    batches,
    counters: {
      batches: Number(counterRows.batches),
      pending: Number(counterRows.pending),
      published: Number(counterRows.published),
      studentsLifted: Number(counterRows.studentsLifted),
    },
    userRole: user.role,
    today: todayIso(),
  });
}

/* ================================ POST ==================================== */

/** Plan install shared with the fee-structure publish (same rules). */
async function installIncrementPlans(
  version: VersionCore,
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
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, 1, ?)`,
      [
        version.campus,
        version.session_name,
        version.class_name,
        line.headName,
        chargeTypeFor(type.category),
        line.amount,
        line.frequency === "One-time" ? "One-Time" : line.frequency,
        version.effective_from,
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

    /* ---------------- submit: freeze the computed preview into a batch ------- */
    if (kind === "submit") {
      const excludedPayload = Array.isArray(body.exclusions)
        ? (body.exclusions as { admissionNo?: string; studentName?: string; className?: string; reason?: string }[])
        : [];
      const result = await computeLift({
        campus: text(body.campus, 100),
        session: text(body.session, 32),
        classes: parseCsv(body.classes),
        heads: parseCsv(body.heads),
        percentage: Number(body.percentage),
        rounding: text(body.rounding, 12),
        effective: isoDate(String(body.effective ?? "")) ?? todayIso(),
        excludedAdmissions: excludedPayload.map((x) => String(x.admissionNo ?? "")).filter(Boolean),
      });
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

      const [res] = await db.query(
        `INSERT INTO fee_increment_batches
           (campus, session_name, percentage, rounding, effective_from, status,
            affected_students, excluded_students, notes, is_demo, created_by)
         VALUES (?, ?, ?, ?, ?, 'Pending Approval', ?, ?, ?, ?, ?)`,
        [
          text(body.campus, 100),
          text(body.session, 32),
          round2(Number(body.percentage)),
          text(body.rounding, 12),
          isoDate(String(body.effective ?? "")) ?? todayIso(),
          result.students.filter((s) => !s.excluded).length,
          excludedPayload.filter((x) => x.admissionNo).length,
          text(body.notes, 255),
          0,
          actor,
        ],
      );
      const batchIdNew = Number((res as { insertId: number }).insertId);
      for (const line of result.lines) {
        await db.query(
          `INSERT INTO fee_increment_items
             (batch_id, class_name, fee_head, head_code, base_version_id, base_version_no,
              old_amount, new_amount, frequency, due_day, affected_students)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [batchIdNew, line.className, line.feeHead, line.headCode, line.baseVersionId,
           line.baseVersionNo, line.oldAmount, line.newAmount, line.frequency, line.dueDay, line.affectedStudents],
        );
      }
      for (const exclusion of excludedPayload) {
        if (!exclusion.admissionNo) continue;
        await db.query(
          `INSERT INTO fee_increment_exclusions (batch_id, admission_no, student_name, class_name, reason)
           VALUES (?, ?, ?, ?, ?)`,
          [batchIdNew, exclusion.admissionNo, text(exclusion.studentName, 160), text(exclusion.className, 60),
           text(exclusion.reason, 255) || "Excluded from the increment at request time."],
        );
      }
      return NextResponse.json({
        message: `Increment batch #${batchIdNew} submitted for approval - ${result.lines.length} line(s) frozen at old -> new rates.`,
        batchId: batchIdNew,
      });
    }

    /* approval and publishing move money rules; non-admins get the honest 403 */
    if (kind === "approve" || kind === "publish" || kind === "discard") {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Approving, publishing and discarding increments needs admin permission." }, { status: 403 });
      }
      if (!batchId) return NextResponse.json({ error: "Choose a batch to act on." }, { status: 400 });

      const [batchRows] = await db.query(
        `SELECT id, campus, session_name, percentage, rounding, DATE_FORMAT(effective_from, '%Y-%m-%d') AS effectiveFrom,
                status, approved_at, published_at
           FROM fee_increment_batches WHERE id = ?`,
        [batchId],
      );
      const batch = (batchRows as {
        id: number; campus: string; session_name: string; percentage: number; rounding: string;
        effectiveFrom: string; status: string; approved_at: string | null; published_at: string | null;
      }[])[0];
      if (!batch) return NextResponse.json({ error: "That increment batch does not exist." }, { status: 404 });

      if (kind === "approve") {
        if (batch.status !== "Pending Approval") {
          return NextResponse.json(
            { error: batch.status === "Published" ? "This batch is already published." : "Only a submitted batch can be approved." },
            { status: 409 },
          );
        }
        if (batch.approved_at) {
          return NextResponse.json({ error: `Already approved by an admin earlier.` }, { status: 409 });
        }
        await db.query(
          `UPDATE fee_increment_batches SET approved_at = NOW(), approved_by = ? WHERE id = ? AND approved_at IS NULL`,
          [actor, batchId],
        );
        return NextResponse.json({ message: `Batch #${batchId} approved - publish when ready.` });
      }

      if (kind === "discard") {
        if (batch.status === "Published") {
          return NextResponse.json({ error: "A published increment cannot be discarded from here - retire it through negative increments or the fee structure screen." }, { status: 409 });
        }
        await db.query(`UPDATE fee_increment_batches SET status = 'Discarded', approved_by = COALESCE(approved_by, ?) WHERE id = ?`, [actor, batchId]);
        return NextResponse.json({ message: `Batch #${batchId} discarded - nothing was lifted.` });
      }

      /* kind === publish */
      if (batch.status !== "Pending Approval") {
        return NextResponse.json({ error: "Only an approved-pending batch can publish." }, { status: 409 });
      }
      if (!batch.approved_at) {
        return NextResponse.json({ error: "An admin must approve this batch before it publishes." }, { status: 409 });
      }

      /* drift check: the publish recomputes from the LIVE base versions, and
         refuses if any frozen old rate has moved since submit */
      const [itemRows] = await db.query(
        `SELECT class_name AS className, fee_head AS feeHead, head_code AS headCode,
                base_version_id AS baseVersionId, base_version_no AS baseVersionNo,
                old_amount AS oldAmount, new_amount AS newAmount, frequency, due_day AS dueDay,
                affected_students AS affectedStudents
           FROM fee_increment_items WHERE batch_id = ? ORDER BY class_name, fee_head`,
        [batchId],
      );
      const itemsTyped = itemRows as {
        className: string; feeHead: string; headCode: string; baseVersionId: number | null;
        baseVersionNo: number | null; oldAmount: number; newAmount: number; frequency: string;
        dueDay: number | null; affectedStudents: number;
      }[];
      const [exclusionRows] = await db.query(
        `SELECT admission_no AS admissionNo, student_name AS studentName, class_name AS className, reason
           FROM fee_increment_exclusions WHERE batch_id = ?`,
        [batchId],
      );
      const exclusions = exclusionRows as { admissionNo: string; studentName: string; className: string; reason: string }[];

      const newVersions: { version: VersionCore; lines: BaseLine[] }[] = [];
      for (const className of Array.from(new Set(itemsTyped.map((item) => item.className)))) {
        const baseVersion = await resolveBaseVersion(batch.campus, batch.session_name, className, batch.effectiveFrom);
        if (!baseVersion) {
          return NextResponse.json(
            { error: `Class ${className} no longer has a published base version - re-check before publishing.` },
            { status: 409 },
          );
        }
        const baseLines = await loadBaseLines(baseVersion.id);
        const classItems = itemsTyped.filter((item) => item.className === className);
        const drifted = classItems.find(
          (item) =>
            item.baseVersionId !== baseVersion.id ||
            (baseLines.find((bl) => bl.headName === item.feeHead)
              ? round2(Number(baseLines.find((bl) => bl.headName === item.feeHead)!.amount)) !== round2(Number(item.oldAmount))
              : true),
        );
        if (drifted) {
          return NextResponse.json(
            { error: `Rates moved since the batch was submitted (${className} - ${drifted.feeHead}). Discard it and raise a fresh increment on the current rates.` },
            { status: 409 },
          );
        }
        /* the new version's lines: lifted heads carry the frozen NEW amount,
           untouched heads copy across unchanged */
        const liftedHeadNames = new Map(classItems.map((item) => [item.feeHead, item]));
        const newLines: BaseLine[] = baseLines.map((line) => {
          const item = liftedHeadNames.get(line.headName);
          return item
            ? { ...line, amount: round2(Number(item.newAmount)) }
            : line;
        });
        newVersions.push({ version: baseVersion, lines: newLines });
      }

      if (!newVersions.length) {
        return NextResponse.json({ error: "The batch carries no lines to publish." }, { status: 409 });
      }

      const connection = await db.getConnection();
      const publishedVersionNos: string[] = [];
      try {
        await connection.beginTransaction();
        for (const entry of newVersions) {
          const [maxRows] = await connection.query(
            "SELECT COALESCE(MAX(version_no), 0) + 1 AS nextNo FROM fee_structure_versions WHERE campus = ? AND session_name = ? AND class_name = ?",
            [entry.version.campus, entry.version.session_name, entry.version.class_name],
          );
          const nextNo = Number((maxRows as { nextNo: number }[])[0].nextNo);
          const [insertVersion] = await connection.query(
            `INSERT INTO fee_structure_versions
               (campus, session_name, class_name, version_no, effective_from, effective_to, default_due_day,
                status, notes, is_demo, created_by, approved_at, approved_by, published_at, published_by)
             VALUES (?, ?, ?, ?, ?, NULL, ?, 'Published', ?, 0, ?, NOW(), ?, NOW(), ?)`,
            [
              entry.version.campus,
              entry.version.session_name,
              entry.version.class_name,
              nextNo,
              batch.effectiveFrom,
              entry.version.default_due_day,
              `Fee increment batch #${batchId} - ${round2(Number(batch.percentage))}% ${batch.rounding} lift on ${itemsTyped.filter((item) => item.className === entry.version.class_name).map((item) => item.feeHead).join(", ")}`,
              actor,
              actor,
              actor,
            ],
          );
          const newVersionId = Number((insertVersion as { insertId: number }).insertId);
          for (const line of entry.lines) {
            await connection.query(
              `INSERT INTO fee_structure_lines
                 (version_id, head_code, head_name, amount, frequency, due_day, is_optional, sort_order)
               VALUES (?, ?, ?, ?, ?, ?, 0, 0)`,
              [newVersionId, line.headCode, line.headName, line.amount, line.frequency === "One-time" ? "One-Time" : line.frequency, line.dueDay || entry.version.default_due_day],
            );
          }
          /* the base version ends the day before the increment takes over */
          await connection.query(
            `UPDATE fee_structure_versions SET effective_to = DATE_SUB(?, INTERVAL 1 DAY)
              WHERE id = ? AND (effective_to IS NULL OR effective_to >= ?)`,
            [batch.effectiveFrom, entry.version.id, batch.effectiveFrom],
          );
          publishedVersionNos.push(`${entry.version.class_name} v${nextNo}`);
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }

      /* plans install + exclusion overrides happen outside the version
         transaction, reusing the same helpers the fee-structure publish uses */
      const publishedVersions: VersionCore[] = [];
      for (const entry of newVersions) {
        const [versionRows] = await db.query(
          `SELECT id, campus, session_name, class_name, version_no, DATE_FORMAT(effective_from, '%Y-%m-%d') AS effective_from,
                  effective_to, default_due_day, status
             FROM fee_structure_versions
            WHERE campus = ? AND session_name = ? AND class_name = ? AND status = 'Published'
            ORDER BY version_no DESC LIMIT 1`,
          [entry.version.campus, entry.version.session_name, entry.version.class_name],
        );
        const publishedVersion = (versionRows as VersionCore[])[0];
        if (publishedVersion) {
          publishedVersions.push(publishedVersion);
          const newAmountByHead = new Map(
            itemsTyped.filter((item) => item.className === entry.version.class_name).map((item) => [item.feeHead, round2(Number(item.newAmount))]),
          );
          const linesForPlans = entry.lines.map((line) => ({
            headName: line.headName,
            amount: newAmountByHead.get(line.headName) ?? line.amount,
            frequency: line.frequency,
            dueDay: line.dueDay,
          }));
          await installIncrementPlans(publishedVersion, linesForPlans, actor);
        }
      }

      /* excluded students lock their old rate through the approved override mechanism */
      for (const exclusion of exclusions) {
        const classItems = itemsTyped.filter((item) => item.className === exclusion.className);
        for (const item of classItems) {
          await db.query(
            `INSERT INTO fee_structure_overrides
               (admission_no, version_id, head_code, head_name, amount, reason, status,
                requested_by, approved_at, approved_by, decided_at, is_demo)
             VALUES (?, NULL, ?, ?, ?, ?, 'Approved', ?, NOW(), ?, NOW(), 0)`,
            [
              exclusion.admissionNo,
              item.headCode ?? "",
              item.feeHead,
              round2(Number(item.oldAmount)),
              `Increment batch #${batchId} excluded this student (base rate locked): ${exclusion.reason}`,
              actor,
              actor,
            ],
          );
        }
      }

      await db.query(
        `UPDATE fee_increment_batches SET status = 'Published', published_at = NOW(), published_by = ?, published_version_nos = ? WHERE id = ?`,
        [actor, publishedVersionNos.join(", "), batchId],
      );

      return NextResponse.json({
        message: `Published: ${publishedVersionNos.join(", ")} from ${batch.effectiveFrom} - future bills bill at the new rates; issued invoices stay as issued.`,
      });
    }

    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("Fee increment action failed:", error);
    return NextResponse.json({ error: "The action could not be completed." }, { status: 500 });
  }
}

/* a tiny helper so the exclusions parse identically everywhere */
function parseCsv(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
