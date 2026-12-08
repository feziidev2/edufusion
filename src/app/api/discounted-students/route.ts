import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Discounted Students (PRD: accounting > discounted students).
 *
 *   "Campus/class/head/discount type/expiry filters > list: base rate,
 *    discount, net rate, approver aur validity. Add/Edit request >
 *    eligible heads aur stacking rule preview > approval >
 *    effective-date apply. Expired concession auto stop future fees
 *    par; paid history unaffected. Report mein concession amount aur
 *    discounted student count alag hon."
 *
 * How the books stay honest:
 *
 *   - A concession is a REQUEST with an approval trail: Draft ->
 *     Pending Approval -> Approved / Rejected, and an Approved one can
 *     later be Cancelled with a reason. Only the billing engine ever
 *     reads status = 'Approved', and only while its effective window
 *     (effective_from..effective_to, NULL = open-ended) holds - so an
 *     expired or cancelled concession simply stops being read by FUTURE
 *     billing runs. Money already billed or paid is never touched.
 *   - Stacking rule, previewed on the screen and enforced in the engine:
 *     ONE discount per head, never summed. The family discount (applied
 *     first) wins its heads, the concession fills the rest, and where
 *     two concessions claim the same head the first approved wins.
 *   - The engine stamps fee_charges.concession_id on every discounted
 *     line, so the report's "concession amount" is the REAL discount
 *     money inside issued bills - and the "discounted students" count
 *     stays a separate, honest measure of who holds a live concession.
 */

const DECIDER_ROLES = ["admin"];

const EXPIRY_WINDOW_DAYS = 30;

type HeadPick = { headName: string; headCode: string };

/* ------------------------------- helpers ------------------------------- */

async function currentSession(): Promise<string> {
  const [rows] = await db.query(
    "SELECT DISTINCT session_name FROM fee_structures WHERE session_name IS NOT NULL ORDER BY session_name DESC LIMIT 1",
  );
  return (rows as { session_name: string }[])[0]?.session_name || "2026 - 2027";
}

async function planRates(): Promise<Record<string, Record<string, number>>> {
  const [rows] = await db.query(
    "SELECT class_name AS className, fee_head AS feeHead, amount FROM fee_plans WHERE is_active = 1 ORDER BY class_name, fee_head",
  );
  const map: Record<string, Record<string, number>> = {};
  for (const row of rows as { className: string; feeHead: string; amount: string }[]) {
    if (!map[row.className]) map[row.className] = {};
    map[row.className][row.feeHead] = Number(row.amount) || 0;
  }
  return map;
}

/** What a concession is worth per month at today's base rates. */
function headPreview(
  heads: { headName: string }[],
  className: string,
  discountType: string,
  discountValue: number,
  rates: Record<string, Record<string, number>>,
) {
  const perHead = rates[className] || {};
  let fixedPool = discountType === "Fixed" ? round2(discountValue) : 0;
  let baseTotal = 0;
  let discountTotal = 0;
  const lines = heads.map((head) => {
    const base = round2(perHead[head.headName] ?? 0);
    let discount = 0;
    if (base > 0) {
      if (discountType === "Percent") {
        discount = round2((base * discountValue) / 100);
      } else {
        discount = Math.min(fixedPool, base);
        fixedPool = round2(fixedPool - discount);
      }
      discount = Math.min(discount, base);
    }
    baseTotal = round2(baseTotal + base);
    discountTotal = round2(discountTotal + discount);
    return { headName: head.headName, base, discount, net: round2(base - discount) };
  });
  return { lines, baseTotal, discountTotal, netTotal: round2(baseTotal - discountTotal) };
}

function deriveStatus(row: { status: string; effectiveFrom: string | null; effectiveTo: string | null }, today: string) {
  if (row.status !== "Approved") return row.status;
  if (row.effectiveFrom && row.effectiveFrom > today) return "Scheduled";
  if (row.effectiveTo && row.effectiveTo < today) return "Expired";
  return "Active";
}

/* ================================ GET ===================================== */

const LIST_SELECT = `
  SELECT c.id, c.admission_no AS admissionNo, c.student_name AS studentName, c.class_name AS className,
         c.campus, c.session_name AS sessionName, c.discount_type AS discountType, c.discount_value AS discountValue,
         c.status, DATE_FORMAT(c.effective_from, '%Y-%m-%d') AS effectiveFrom,
         DATE_FORMAT(c.effective_to, '%Y-%m-%d') AS effectiveTo,
         COALESCE(c.reason, '') AS reason, COALESCE(c.notes, '') AS notes,
         COALESCE(c.requested_by, '') AS requestedBy,
         COALESCE(DATE_FORMAT(c.submitted_at, '%Y-%m-%d %H:%i'), '') AS submittedAt,
         COALESCE(c.approved_by, '') AS approvedBy,
         COALESCE(DATE_FORMAT(c.approved_at, '%Y-%m-%d %H:%i'), '') AS approvedAt,
         COALESCE(c.decision_reason, '') AS decisionReason,
         COALESCE(c.cancelled_by, '') AS cancelledBy,
         COALESCE(DATE_FORMAT(c.cancelled_at, '%Y-%m-%d %H:%i'), '') AS cancelledAt,
         COALESCE(DATE_FORMAT(c.created_at, '%Y-%m-%d %H:%i'), '') AS createdAt
    FROM fee_concessions c`;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);

  /* a tiny lookup so the request form can show the student's class and
     compute the base -> net preview against real plan rates */
  const lookupNo = (url.searchParams.get("admissionNo") || "").trim();
  if (lookupNo) {
    const [studentRows] = await db.query(
      "SELECT admission_no AS admissionNo, full_name AS fullName, grade, campus, status FROM students WHERE admission_no = ?",
      [lookupNo],
    );
    const student = (studentRows as { admissionNo: string; fullName: string; grade: string; campus: string; status: string }[])[0];
    if (!student) return NextResponse.json({ error: `No student carries admission number "${lookupNo}".` }, { status: 404 });
    return NextResponse.json({ student, planRates: await planRates() });
  }

  const campus = (url.searchParams.get("campus") || "").trim();
  const className = (url.searchParams.get("class") || "").trim();
  const head = (url.searchParams.get("head") || "").trim();
  const discountType = (url.searchParams.get("discountType") || "").trim();
  const expiry = (url.searchParams.get("expiry") || "").trim();
  const session = (url.searchParams.get("session") || "").trim();

  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + EXPIRY_WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);

  const where: string[] = [];
  const params: unknown[] = [];
  if (campus) { where.push("c.campus = ?"); params.push(campus); }
  if (className) { where.push("c.class_name = ?"); params.push(className); }
  if (discountType) { where.push("c.discount_type = ?"); params.push(discountType); }
  if (session) { where.push("c.session_name = ?"); params.push(session); }
  const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";

  const [campusList, classList, headRows, sessionList, rates, sessionNow, concessionRows] = await Promise.all([
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db.query("SELECT DISTINCT class_name AS className FROM fee_plans WHERE is_active = 1 ORDER BY class_name").then(([r]) => (r as { className: string }[]).map((x) => x.className)),
    db.query("SELECT DISTINCT fee_head AS feeHead FROM fee_plans WHERE is_active = 1 ORDER BY fee_head").then(([r]) => (r as { feeHead: string }[]).map((x) => x.feeHead)),
    db.query("SELECT DISTINCT session_name AS sessionName FROM fee_structures ORDER BY session_name DESC").then(([r]) => (r as { sessionName: string }[]).map((x) => x.sessionName)),
    planRates(),
    currentSession(),
    db.query(`${LIST_SELECT}${clause} ORDER BY c.status = 'Pending Approval' DESC, c.id DESC LIMIT 300`, params).then(([r]) => r as Record<string, unknown>[]),
  ]);

  /* heads + billed money per concession */
  const rows = [] as Record<string, unknown>[];
  const billedMap = new Map<number, { amount: number; students: Set<string> }>();
  for (const raw of concessionRows) {
    const pairs = (await Promise.all([
      db.query("SELECT head_name AS headName, head_code AS headCode FROM fee_concession_heads WHERE concession_id = ? ORDER BY priority, id", [raw.id]),
      raw.status === "Approved"
        ? db.query("SELECT COALESCE(SUM(discount_amount), 0) AS amount, COUNT(DISTINCT admission_no) AS students FROM fee_charges WHERE concession_id = ?", [raw.id])
        : Promise.resolve([[{ amount: 0, students: 0 }], []]),
    ])) as unknown as [[{ headName: string; headCode: string }[]], [{ amount: number; students: number }[]]];
    const headList = pairs[0][0].map((h) => ({ headName: h.headName, headCode: h.headCode }));
    const preview = headPreview(headList, String(raw.className || ""), String(raw.discountType), Number(raw.discountValue) || 0, rates);
    const billedAmount = round2(Number(pairs[1][0][0]?.amount) || 0);
    if (billedAmount > 0) {
      const entry = billedMap.get(Number(raw.id)) || { amount: 0, students: new Set<string>() };
      entry.amount = round2(entry.amount + billedAmount);
      billedMap.set(Number(raw.id), entry);
    }
    rows.push({
      ...raw,
      heads: headList,
      previewLines: preview.lines,
      baseTotal: preview.baseTotal,
      monthlyValue: preview.discountTotal,
      netTotal: preview.netTotal,
      billedAmount,
      derivedStatus: deriveStatus(
        { status: String(raw.status), effectiveFrom: raw.effectiveFrom as string | null, effectiveTo: raw.effectiveTo as string | null },
        today,
      ),
    });
  }

  /* head filter (client-side set after SQL: cheap at this size) */
  const filtered = head
    ? rows.filter((row) => (row.heads as HeadPick[]).some((h) => h.headName === head))
    : rows;

  /* expiry filter */
  const withExpiry = filtered.filter((row) => {
    const derived = String(row.derivedStatus);
    if (!expiry || expiry === "All") return true;
    if (expiry === "Active") return derived === "Active";
    if (expiry === "Expired") return derived === "Expired";
    if (expiry === "Ending Soon") {
      return derived === "Active" && Boolean(row.effectiveTo) && String(row.effectiveTo) <= soon;
    }
    if (expiry === "No Expiry") return derived === "Active" && !row.effectiveTo;
    return true;
  });

  /* the two REPORT measures, kept deliberately separate */
  const [reportRow] = await db.query(
    `SELECT COALESCE(SUM(discount_amount), 0) AS concessionAmount,
            COUNT(DISTINCT admission_no) AS billedStudents
       FROM fee_charges WHERE concession_id IS NOT NULL`,
  );
  const report = (reportRow as { concessionAmount: string; billedStudents: number }[])[0];
  const activeRows = rows.filter((row) => row.derivedStatus === "Active");
  const discountedStudents = new Set(activeRows.map((row) => String(row.admissionNo))).size;
  const monthlyValue = round2(activeRows.reduce((sum, row) => sum + Number(row.monthlyValue || 0), 0));

  return NextResponse.json({
    options: {
      campuses: campusList,
      classes: classList,
      heads: headRows,
      sessions: sessionList,
      currentSession: session || sessionNow,
      planRates: rates,
      expiryChoices: ["Active", "Ending Soon", "No Expiry", "Expired", "All"],
    },
    rows: withExpiry,
    report: {
      concessionAmount: round2(Number(report.concessionAmount) || 0),
      discountedStudents,
      billedStudents: Number(report.billedStudents) || 0,
      monthlyValue,
      activeConcessions: activeRows.length,
    },
    counters: {
      total: rows.length,
      pending: rows.filter((row) => row.status === "Pending Approval").length,
      drafts: rows.filter((row) => row.status === "Draft").length,
      active: activeRows.length,
      expired: rows.filter((row) => row.derivedStatus === "Expired").length,
    },
    userRole: user.role,
  });
}

/* ================================ POST ==================================== */

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 12);

    const readForm = () => {
      const admissionNo = text(body.admissionNo, 32);
      const discountType = text(body.discountType, 10) === "Fixed" ? "Fixed" : "Percent";
      const discountValue = round2(Number(body.discountValue) || 0);
      const effectiveFrom = text(body.effectiveFrom, 10);
      const effectiveTo = text(body.effectiveTo, 10);
      const reason = text(body.reason, 255);
      const notes = text(body.notes, 255);
      const heads = (Array.isArray(body.heads) ? body.heads : [])
        .map((h) => {
          const item = h as { headName?: unknown; headCode?: unknown };
          return { headName: text(item?.headName, 120), headCode: text(item?.headCode, 30) };
        })
        .filter((h) => h.headName);
      return { admissionNo, discountType, discountValue, effectiveFrom, effectiveTo, reason, notes, heads };
    };

    const validate = (form: ReturnType<typeof readForm>) => {
      if (!form.admissionNo) return "Enter the student's admission number.";
      if (!(form.discountValue > 0)) return "The discount value must be more than zero.";
      if (form.discountType === "Percent" && form.discountValue > 100) return "A percent discount cannot exceed 100.";
      if (!form.effectiveFrom) return "An effective date is required - the concession applies from that date on.";
      if (form.effectiveTo && form.effectiveTo < form.effectiveFrom) return "The expiry cannot fall before the effective date.";
      if (!form.heads.length) return "Pick at least one eligible fee head.";
      if (!form.reason) return "Write the reason - every concession request carries one.";
      return "";
    };

    /* ---------------- create ---------------- */
    if (kind === "create") {
      const form = readForm();
      const invalid = validate(form);
      if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

      const [studentRows] = await db.query(
        "SELECT admission_no AS admissionNo, full_name AS fullName, grade, campus, status FROM students WHERE admission_no = ?",
        [form.admissionNo],
      );
      const student = (studentRows as { admissionNo: string; fullName: string; grade: string; campus: string; status: string }[])[0];
      if (!student) return NextResponse.json({ error: `No student carries admission number "${form.admissionNo}".` }, { status: 404 });
      if (student.status !== "Active") return NextResponse.json({ error: `${student.fullName} is ${student.status} - only an active student can hold a concession.` }, { status: 400 });

      const session = text(body.sessionName, 32) || (await currentSession());
      const [res] = await db.query(
        `INSERT INTO fee_concessions
           (admission_no, student_name, class_name, campus, session_name, discount_type, discount_value, status,
            effective_from, effective_to, reason, notes, requested_by, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, NOW())`,
        [
          student.admissionNo, student.fullName, student.grade || "",
          student.campus || "Main Campus", session, form.discountType, form.discountValue,
          form.effectiveFrom, form.effectiveTo || null, form.reason, form.notes || null, actor,
        ],
      );
      const id = Number((res as { insertId: number }).insertId);
      for (const [index, head] of form.heads.entries()) {
        await db.query(
          "INSERT INTO fee_concession_heads (concession_id, head_code, head_name, priority) VALUES (?, ?, ?, ?)",
          [id, head.headCode, head.headName, index + 1],
        );
      }
      return NextResponse.json({
        message: `Concession request CONC-${String(id).padStart(4, "0")} saved as Draft for ${student.fullName}. Submit it for admin approval.`,
        id,
      });
    }

    const id = Number(body.id) || 0;
    if (!id) return NextResponse.json({ error: "Choose a concession request to act on." }, { status: 400 });
    const [rowRows] = await db.query(`${LIST_SELECT} WHERE c.id = ?`, [id]);
    const concession = (rowRows as Record<string, unknown>[])[0];
    if (!concession) return NextResponse.json({ error: "That concession request does not exist." }, { status: 404 });
    const status = String(concession.status);

    /* ---------------- edit ---------------- */
    if (kind === "edit") {
      if (status !== "Draft" && status !== "Pending Approval") {
        return NextResponse.json({ error: `An ${status.toLowerCase()} concession cannot be edited - submit a fresh request instead.` }, { status: 409 });
      }
      const form = readForm();
      const invalid = validate(form);
      if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
      await db.query(
        `UPDATE fee_concessions SET discount_type = ?, discount_value = ?, effective_from = ?, effective_to = ?,
                reason = ?, notes = ? WHERE id = ?`,
        [form.discountType, form.discountValue, form.effectiveFrom, form.effectiveTo || null, form.reason, form.notes || null, id],
      );
      await db.query("DELETE FROM fee_concession_heads WHERE concession_id = ?", [id]);
      for (const [index, head] of form.heads.entries()) {
        await db.query(
          "INSERT INTO fee_concession_heads (concession_id, head_code, head_name, priority) VALUES (?, ?, ?, ?)",
          [id, head.headCode, head.headName, index + 1],
        );
      }
      return NextResponse.json({ message: `Concession CONC-${String(id).padStart(4, "0")} updated.` });
    }

    /* ---------------- submit ---------------- */
    if (kind === "submit") {
      if (status !== "Draft") return NextResponse.json({ error: "Only a Draft request can be submitted for approval." }, { status: 409 });
      await db.query("UPDATE fee_concessions SET status = 'Pending Approval', submitted_at = NOW(), requested_by = COALESCE(requested_by, ?) WHERE id = ?", [actor, id]);
      return NextResponse.json({ message: `CONC-${String(id).padStart(4, "0")} submitted - the admin decides next.` });
    }

    /* ---------------- decisions ---------------- */
    if (kind === "approve" || kind === "reject" || kind === "cancel" || kind === "discard") {
      if (!DECIDER_ROLES.includes(user.role)) {
        return NextResponse.json({ error: "Concession decisions need admin permission." }, { status: 403 });
      }

      if (kind === "discard") {
        if (status !== "Draft" && status !== "Pending Approval") {
          return NextResponse.json({ error: "Only a request that never took effect can be discarded." }, { status: 409 });
        }
        await db.query("DELETE FROM fee_concession_heads WHERE concession_id = ?", [id]);
        await db.query("DELETE FROM fee_concessions WHERE id = ?", [id]);
        return NextResponse.json({ message: `CONC-${String(id).padStart(4, "0")} discarded - nothing was ever applied.` });
      }

      if (kind === "approve") {
        if (status !== "Pending Approval") return NextResponse.json({ error: "Only a submitted request can be approved." }, { status: 409 });
        await db.query(
          "UPDATE fee_concessions SET status = 'Approved', approved_by = ?, approved_at = NOW(), decided_at = NOW() WHERE id = ?",
          [actor, id],
        );
        return NextResponse.json({
          message: `CONC-${String(id).padStart(4, "0")} approved - it applies from ${concession.effectiveFrom} on future billing; bills already issued stay exactly as they are.`,
        });
      }

      const reason = text(body.reason, 255);
      if (!reason) return NextResponse.json({ error: "Write the reason - every decision carries one." }, { status: 400 });

      if (kind === "reject") {
        if (status !== "Pending Approval") return NextResponse.json({ error: "Only a submitted request can be rejected." }, { status: 409 });
        await db.query(
          "UPDATE fee_concessions SET status = 'Rejected', decided_at = NOW(), decision_reason = ? WHERE id = ?",
          [reason, id],
        );
        return NextResponse.json({ message: `CONC-${String(id).padStart(4, "0")} rejected: ${reason}` });
      }

      /* cancel: an approved concession stops future fees; paid history stays */
      if (status !== "Approved") return NextResponse.json({ error: "Only an approved concession can be cancelled." }, { status: 409 });
      await db.query(
        "UPDATE fee_concessions SET status = 'Cancelled', cancelled_by = ?, cancelled_at = NOW(), decision_reason = ? WHERE id = ?",
        [actor, reason, id],
      );
      return NextResponse.json({
        message: `CONC-${String(id).padStart(4, "0")} cancelled - future billing stops applying it; bills already issued and paid stay untouched.`,
      });
    }

    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("Discounted students action failed:", error);
    return NextResponse.json(
      { error: `The action could not be completed${error instanceof Error ? `: ${error.message}` : "."}` },
      { status: 500 },
    );
  }
}
