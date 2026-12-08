import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie, campusScope } from "@/lib/campus-scope";

const PERMISSIONS = ["collection", "expenses", "payroll", "reports", "refunds"] as const;
const clean = (value: unknown, length: number) => typeof value === "string" ? value.trim().slice(0, length) : "";
const positiveId = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const money = (value: unknown) => Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 9999999999.99 ? Math.round(Number(value) * 100) / 100 : null;
const permissionsOf = (value: unknown) => {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return Object.fromEntries(PERMISSIONS.map((key) => [key, input[key] === true])) as Record<(typeof PERMISSIONS)[number], boolean>;
};

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const staffScope = campusScope(request, "s.campus");
  const profileScope = campusScope(request, "a.campus");
  const accountScope = campusScope(request, "campus");
  const handoverScope = campusScope(request, "h.campus");
  try {
    const [[staff], [profiles], [accounts], [handovers], [collection]] = await Promise.all([
      db.query(`SELECT s.id,s.employee_id AS employeeId,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,s.email,s.designation,s.campus,s.status FROM staff s ${staffScope.sql ? `WHERE ${staffScope.sql}` : ""} ORDER BY s.first_name,s.last_name`, staffScope.values),
      db.query(`SELECT a.id,a.staff_id AS staffId,a.campus,a.email,a.status,a.permissions_json AS permissions,a.approval_limit AS approvalLimit,DATE_FORMAT(a.updated_at,'%Y-%m-%d %H:%i') AS updatedAt,s.employee_id AS employeeId,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,s.designation FROM finance_accountants a JOIN staff s ON s.id=a.staff_id ${profileScope.sql ? `WHERE ${profileScope.sql}` : ""} ORDER BY a.updated_at DESC`, profileScope.values),
      db.query(`SELECT id,name,campus,account_type AS accountType,COALESCE(reference,'') AS reference,status FROM finance_cash_accounts ${accountScope.sql ? `WHERE ${accountScope.sql}` : ""} ORDER BY status,name`, accountScope.values),
      db.query(`SELECT h.id,h.accountant_id AS accountantId,h.cash_account_id AS cashAccountId,h.campus,DATE_FORMAT(h.handover_date,'%Y-%m-%d') AS handoverDate,h.amount,h.note,h.status,h.submitted_by AS submittedBy,COALESCE(h.reviewed_by,'') AS reviewedBy,COALESCE(h.review_note,'') AS reviewNote,a.name AS accountName,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS accountantName FROM finance_handovers h JOIN finance_cash_accounts a ON a.id=h.cash_account_id JOIN finance_accountants f ON f.id=h.accountant_id JOIN staff s ON s.id=f.staff_id ${handoverScope.sql ? `WHERE ${handoverScope.sql}` : ""} ORDER BY h.created_at DESC LIMIT 100`, handoverScope.values),
      db.query(`SELECT COALESCE(SUM(r.amount),0) AS total FROM fee_receipts r JOIN students s ON s.admission_no=r.admission_no WHERE DATE(r.issued_at)=CURDATE() AND r.is_demo=0 ${staffScope.sql ? `AND ${staffScope.sql}` : ""}`, staffScope.values).catch(() => [[{ total: 0 }], []]),
    ]);
    return NextResponse.json({
      staff,
      profiles: (profiles as { permissions: string | Record<string, boolean> }[]).map((row) => ({ ...row, permissions: permissionsOf(typeof row.permissions === "string" ? JSON.parse(row.permissions) : row.permissions) })),
      accounts, handovers, todayCollection: Number((collection as { total: number }[])[0]?.total || 0),
      canManage: user.role === "admin", selectedCampus: campusFromCookie(request),
    });
  } catch (error) {
    console.error("Accountants load failed:", error);
    return NextResponse.json({ error: "Finance workspace could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only an administrator can change finance assignments." }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const action = clean(body.action, 40);
  const selectedCampus = campusFromCookie(request);
  const campus = clean(body.campus, 100);
  if (campus && selectedCampus && campus !== selectedCampus) return NextResponse.json({ error: "Choose the matching campus in the campus switcher." }, { status: 400 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    let entity = "", entityId = 0, previous: unknown = null, next: unknown = null;
    if (action === "saveProfile") {
      const staffId = positiveId(body.staffId), approvalLimit = money(body.approvalLimit);
      if (!staffId || approvalLimit === null || !campus) throw new Error("Choose staff, campus, and a valid approval limit.");
      const [staffRows] = await connection.query("SELECT id,campus,status,email FROM staff WHERE id=? FOR UPDATE", [staffId]);
      const staff = (staffRows as { campus: string; status: string; email: string | null }[])[0];
      if (!staff || staff.campus !== campus || ["Resigned", "Terminated"].includes(staff.status)) throw new Error("Choose an eligible staff member from this campus.");
      const [oldRows] = await connection.query("SELECT * FROM finance_accountants WHERE staff_id=? FOR UPDATE", [staffId]);
      previous = (oldRows as unknown[])[0] || null;
      const permissions = permissionsOf(body.permissions);
      const email = clean(body.email, 150) || staff.email || null;
      const status = body.status === "Suspended" ? "Suspended" : "Active";
      await connection.query("INSERT INTO finance_accountants (staff_id,campus,email,status,permissions_json,approval_limit,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE campus=VALUES(campus),email=VALUES(email),status=VALUES(status),permissions_json=VALUES(permissions_json),approval_limit=VALUES(approval_limit),updated_by=VALUES(updated_by)", [staffId, campus, email, status, JSON.stringify(permissions), approvalLimit, user.name, user.name]);
      const [ids] = await connection.query("SELECT id FROM finance_accountants WHERE staff_id=?", [staffId]);
      entity = "Accountant"; entityId = (ids as { id: number }[])[0].id;
      next = { staffId, campus, email, status, permissions, approvalLimit };
    } else if (action === "saveAccount") {
      const id = positiveId(body.id), name = clean(body.name, 120), accountType = clean(body.accountType, 20), reference = clean(body.reference, 100);
      if (!name || !campus || !["Cash", "Bank", "Gateway"].includes(accountType)) throw new Error("Enter an account name, campus, and type.");
      if (id) {
        const [rows] = await connection.query("SELECT * FROM finance_cash_accounts WHERE id=? FOR UPDATE", [id]);
        previous = (rows as unknown[])[0] || null;
        if (!previous || (previous as { campus: string }).campus !== campus) throw new Error("Account not found in this campus.");
        await connection.query("UPDATE finance_cash_accounts SET name=?,account_type=?,reference=?,status=? WHERE id=?", [name, accountType, reference || null, body.status === "Archived" ? "Archived" : "Active", id]);
        entityId = id;
      } else {
        const [result] = await connection.query("INSERT INTO finance_cash_accounts (name,campus,account_type,reference,created_by) VALUES (?,?,?,?,?)", [name, campus, accountType, reference || null, user.name]);
        entityId = (result as { insertId: number }).insertId;
      }
      entity = "CashAccount"; next = { name, campus, accountType, reference, status: body.status === "Archived" ? "Archived" : "Active" };
    } else if (action === "createHandover") {
      const accountantId = positiveId(body.accountantId), cashAccountId = positiveId(body.cashAccountId), amount = money(body.amount);
      const handoverDate = clean(body.handoverDate, 10), note = clean(body.note, 500);
      if (!accountantId || !cashAccountId || !campus || !amount || !/^\d{4}-\d{2}-\d{2}$/.test(handoverDate)) throw new Error("Choose an accountant, account, date, and positive amount.");
      const [profiles] = await connection.query("SELECT id FROM finance_accountants WHERE id=? AND campus=? AND status='Active'", [accountantId, campus]);
      const [accounts] = await connection.query("SELECT id FROM finance_cash_accounts WHERE id=? AND campus=? AND status='Active'", [cashAccountId, campus]);
      if (!(profiles as unknown[]).length || !(accounts as unknown[]).length) throw new Error("Choose an active accountant and account from the same campus.");
      const [result] = await connection.query("INSERT INTO finance_handovers (accountant_id,cash_account_id,campus,handover_date,amount,note,submitted_by) VALUES (?,?,?,?,?,?,?)", [accountantId, cashAccountId, campus, handoverDate, amount, note, user.name]);
      entity = "Handover"; entityId = (result as { insertId: number }).insertId; next = { accountantId, cashAccountId, campus, handoverDate, amount, note, status: "Pending" };
    } else if (action === "reviewHandover") {
      const id = positiveId(body.id), decision = body.decision === "Approved" ? "Approved" : body.decision === "Rejected" ? "Rejected" : "";
      const reviewNote = clean(body.reviewNote, 500);
      if (!id || !decision || !reviewNote) throw new Error("Choose a decision and enter a review reason.");
      const [rows] = await connection.query("SELECT * FROM finance_handovers WHERE id=? FOR UPDATE", [id]);
      const existing = (rows as { campus: string; status: string }[])[0];
      previous = existing || null;
      if (!existing || existing.status !== "Pending" || (selectedCampus && existing.campus !== selectedCampus)) throw new Error("Pending handover not found for this campus.");
      await connection.query("UPDATE finance_handovers SET status=?,reviewed_by=?,reviewed_at=NOW(),review_note=? WHERE id=?", [decision, user.name, reviewNote, id]);
      entity = "Handover"; entityId = id; next = { status: decision, reviewNote };
    } else throw new Error("Unsupported finance action.");
    await connection.query("INSERT INTO finance_access_audit (entity_type,entity_id,action,old_value,new_value,actor) VALUES (?,?,?,?,?,?)", [entity, entityId, action, previous ? JSON.stringify(previous) : null, next ? JSON.stringify(next) : null, user.name]);
    await connection.commit();
    return NextResponse.json({ id: entityId, message: "Saved successfully." });
  } catch (error) {
    await connection.rollback();
    const message = error instanceof Error ? error.message : "Finance change could not be saved.";
    if (!/^(Choose|Enter|Pending|Account not found|Unsupported)/.test(message)) console.error("Accountants save failed:", error);
    return NextResponse.json({ error: /^(Choose|Enter|Pending|Account not found|Unsupported)/.test(message) ? message : "Finance change could not be saved." }, { status: 400 });
  } finally { connection.release(); }
}
