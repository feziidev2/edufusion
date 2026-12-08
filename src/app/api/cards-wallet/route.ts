import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { text } from "@/lib/fee-rules";

/**
 * Cards & Wallet — campus spending wallet.
 *
 * GET  -> cards with today's POS usage, recent transactions, summary,
 *         active-student picker, canManage.
 * POST kinds:
 *   issue-card      mint a card for a student (balance starts at 0)
 *   top-up          create a Pending top-up (credits only on verify)
 *   verify-top-up   Pending -> Posted, balance credited
 *   reject-top-up   Pending -> Rejected, no balance change
 *   pos-debit       atomic POS debit: Active card, daily limit, no negative
 *   refund          credit the original transaction (reference_id linked)
 *   freeze / unfreeze / report-lost   status changes, history retained
 *   replace         new card ref + balance carried over, old card Retired
 *
 * The wallet ledger is separate from the fee ledger — nothing here reads
 * or writes fee tables.
 */

type Row = Record<string, unknown>;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

const money = (value: unknown) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
};

async function loadAll(request: Request) {
  const campus = campusFromCookie(request);
  const [cardRows, txRows, studentRows, campusRows] = await Promise.all([
    db.query(
      `SELECT id, card_ref AS cardRef, holder_type AS holderType, holder_id AS holderId,
              holder_name AS holderName, guardian_name AS guardianName, campus,
              status, daily_limit AS dailyLimit, balance, pin_required AS pinRequired,
              replaced_from AS replacedFrom,
              (SELECT COALESCE(SUM(-amount), 0) FROM wallet_transactions
                WHERE card_id = wallet_cards.id AND tx_type = 'POS' AND status = 'Posted'
                  AND DATE(created_at) = CURDATE()) AS spentToday
         FROM wallet_cards
        ${campus ? "WHERE wallet_cards.campus = ?" : ""}
        ORDER BY id DESC`,
      campus ? [campus] : [],
    ),
    db.query(
      `SELECT t.id, t.card_id AS cardId, c.card_ref AS cardRef, c.holder_name AS holderName,
              t.tx_type AS txType, t.amount, t.method, t.status, t.receipt_no AS receiptNo,
              t.reference_id AS referenceId, t.note,
              DATE_FORMAT(t.created_at, '%d %b %Y %H:%i') AS createdAt
         FROM wallet_transactions t
         JOIN wallet_cards c ON c.id = t.card_id
        ${campus ? "WHERE c.campus = ?" : ""}
        ORDER BY t.id DESC LIMIT 100`,
      campus ? [campus] : [],
    ),
    db.query(
      `SELECT id, admission_no AS admissionNo, full_name AS fullName,
              COALESCE(guardian_name, '') AS guardianName, COALESCE(campus, '') AS campus
         FROM students WHERE status = 'Active' ${campus ? "AND campus = ?" : ""}
        ORDER BY full_name, id LIMIT 200`,
      campus ? [campus] : [],
    ),
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name"),
  ]);

  const cards = (cardRows[0] as Row[]).map((row) => ({
    id: Number(row.id),
    cardRef: String(row.cardRef),
    holderType: String(row.holderType),
    holderId: Number(row.holderId) || 0,
    holderName: String(row.holderName),
    guardianName: String(row.guardianName ?? ""),
    campus: String(row.campus ?? ""),
    status: String(row.status),
    dailyLimit: Number(row.dailyLimit),
    balance: Number(row.balance),
    pinRequired: Number(row.pinRequired) === 1,
    replacedFrom: Number(row.replacedFrom) || 0,
    spentToday: Number(row.spentToday) || 0,
  }));

  return {
    cards,
    transactions: (txRows[0] as Row[]).map((row) => ({
      id: Number(row.id),
      cardId: Number(row.cardId),
      cardRef: String(row.cardRef),
      holderName: String(row.holderName),
      txType: String(row.txType),
      amount: Number(row.amount),
      method: String(row.method ?? ""),
      status: String(row.status),
      receiptNo: String(row.receiptNo),
      referenceId: Number(row.referenceId) || 0,
      note: String(row.note ?? ""),
      createdAt: String(row.createdAt ?? ""),
    })),
    summary: {
      cards: cards.length,
      active: cards.filter((c) => c.status === "Active").length,
      frozen: cards.filter((c) => c.status === "Frozen" || c.status === "Lost").length,
      outstanding: Math.round(cards.filter((c) => c.status !== "Retired").reduce((sum, c) => sum + c.balance, 0) * 100) / 100,
      pendingTopups: (txRows[0] as Row[]).filter((t) => String(t.status) === "Pending" && String(t.txType) === "Top-up").length,
    },
    students: (studentRows[0] as Row[]).map((row) => ({
      id: Number(row.id),
      admissionNo: String(row.admissionNo ?? ""),
      fullName: String(row.fullName),
      guardianName: String(row.guardianName ?? ""),
      campus: String(row.campus ?? ""),
    })),
    campuses: (campusRows[0] as Row[]).map((row) => String(row.name)),
  };
}

async function nextReceipt(q: (sql: string, v?: unknown[]) => Promise<unknown>, table = "wallet_transactions") {
  const [rows] = (await q("SELECT COALESCE(MAX(id), 0) AS n FROM " + table)) as unknown as [Row[]];
  return `WLT-${String(Number(rows[0]?.n ?? 0) + 1).padStart(5, "0")}`;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  try {
    return NextResponse.json({ ...(await loadAll(request)), canManage: user.role === "admin" });
  } catch (error) {
    console.error("Cards & wallet GET failed:", error);
    return NextResponse.json({ error: "Wallet data could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only admins can manage wallet cards." }, { status: 403 });

  const actor = text(user.name, 120) || text(user.email, 120) || "unknown";
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const kind = text(body.kind, 24);

  try {
    if (kind === "issue-card") {
      const studentId = Number(body.studentId);
      if (!studentId) return bad("Choose the student this card belongs to.");
      const [rows] = await db.query(
        "SELECT id, full_name, guardian_name, campus FROM students WHERE id = ? AND status = 'Active'",
        [studentId],
      );
      const student = (rows as Row[])[0];
      if (!student) return bad("That student is not active.");
      const dailyLimit = money(body.dailyLimit) || 3000;
      if (dailyLimit <= 0) return bad("Enter a daily limit greater than zero.");
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [next] = (await connection.query("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM wallet_cards")) as unknown as [Row[]];
        const cardRef = `EDU-${String(Number(next[0]?.n ?? 1)).padStart(4, "0")}`;
        const [result] = (await connection.query(
          `INSERT INTO wallet_cards (card_ref, holder_type, holder_id, holder_name, guardian_name, campus, daily_limit, pin_required, created_by)
           VALUES (?, 'Student', ?, ?, ?, ?, ?, ?, ?)`,
          [cardRef, studentId, String(student.full_name), String(student.guardian_name ?? ""), String(student.campus ?? ""), dailyLimit, body.pinRequired === false ? 0 : 1, actor],
        )) as unknown as [{ insertId: number }];
        const id = Number(result.insertId);
        await connection.query(
          "INSERT INTO wallet_transactions (card_id, tx_type, amount, method, status, receipt_no, note, created_by) VALUES (?, 'Top-up', 0, 'Card issued', 'Posted', ?, 'Opening balance', ?)",
          [id, await nextReceipt((sql, v) => connection.query(sql, v as never)), actor],
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
      return NextResponse.json({ ...(await loadAll(request)), message: `${String(student.full_name)}'s card issued.` });
    }

    const cardId = Number(body.cardId);
    if (!cardId) return bad("Choose a card first.");
    const [cardRows] = await db.query("SELECT * FROM wallet_cards WHERE id = ?", [cardId]);
    const card = (cardRows as Row[])[0];
    if (!card) return NextResponse.json({ error: "That card no longer exists." }, { status: 404 });

    const withCard = async (sql: string, values: unknown[]) => db.query(sql, values);

    if (kind === "top-up") {
      const amount = money(body.amount);
      const method = text(body.method, 60);
      if (amount <= 0) return bad("Enter a top-up amount greater than zero.");
      if (!method) return bad("Enter the top-up method (e.g. Online payment).");
      if (String(card.status) === "Retired") return bad("A retired card cannot be topped up.");
      await withCard(
        "INSERT INTO wallet_transactions (card_id, tx_type, amount, method, status, receipt_no, note, created_by) VALUES (?, 'Top-up', ?, ?, 'Pending', ?, ?, ?)",
        [cardId, amount, method, await nextReceipt((sql, v) => db.query(sql, v as never)), text(body.note, 255), actor],
      );
      return NextResponse.json({ ...(await loadAll(request)), message: "Top-up recorded as Pending — verify it to credit the balance." });
    }

    if (kind === "verify-top-up" || kind === "reject-top-up") {
      const txId = Number(body.txId);
      const [txRows] = await db.query("SELECT * FROM wallet_transactions WHERE id = ? AND card_id = ?", [txId, cardId]);
      const tx = (txRows as Row[])[0];
      if (!tx || String(tx.tx_type) !== "Top-up" || String(tx.status) !== "Pending") {
        return bad("Only a pending top-up can be verified or rejected.", 409);
      }
      if (kind === "verify-top-up") {
        await db.query("UPDATE wallet_transactions SET status = 'Posted' WHERE id = ?", [txId]);
        await db.query("UPDATE wallet_cards SET balance = balance + ? WHERE id = ?", [Number(tx.amount), cardId]);
        return NextResponse.json({ ...(await loadAll(request)), message: `Top-up ${String(tx.receipt_no)} verified — balance credited.` });
      }
      await db.query("UPDATE wallet_transactions SET status = 'Rejected' WHERE id = ?", [txId]);
      return NextResponse.json({ ...(await loadAll(request)), message: `Top-up ${String(tx.receipt_no)} rejected.` });
    }

    if (kind === "pos-debit") {
      const amount = money(body.amount);
      const note = text(body.note, 255) || "Cafeteria";
      if (amount <= 0) return bad("Enter a debit amount greater than zero.");
      if (String(card.status) !== "Active") return bad(`This card is ${String(card.status).toLowerCase()} — POS debit is blocked.`, 409);
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [locked] = (await connection.query("SELECT * FROM wallet_cards WHERE id = ? FOR UPDATE", [cardId])) as unknown as [Row[]];
        const fresh = locked[0];
        const balance = Number(fresh.balance);
        if (amount > balance) {
          await connection.rollback();
          return bad(`Insufficient balance — this card holds ${balance.toLocaleString()}.`, 409);
        }
        const [spentRows] = (await connection.query(
          "SELECT COALESCE(SUM(-amount), 0) AS spent FROM wallet_transactions WHERE card_id = ? AND tx_type = 'POS' AND status = 'Posted' AND DATE(created_at) = CURDATE()",
          [cardId],
        )) as unknown as [Row[]];
        const spentToday = Number(spentRows[0]?.spent ?? 0);
        if (spentToday + amount > Number(fresh.daily_limit)) {
          await connection.rollback();
          return bad(`Daily limit reached — ${spentToday.toLocaleString()} of ${Number(fresh.daily_limit).toLocaleString()} already spent today.`, 409);
        }
        const receipt = await nextReceipt((sql, v) => connection.query(sql, v as never));
        await connection.query(
          "INSERT INTO wallet_transactions (card_id, tx_type, amount, method, status, receipt_no, note, created_by) VALUES (?, 'POS', ?, 'Card/PIN', 'Posted', ?, ?, ?)",
          [cardId, -amount, receipt, note, actor],
        );
        await connection.query("UPDATE wallet_cards SET balance = balance - ? WHERE id = ?", [amount, cardId]);
        await connection.commit();
        return NextResponse.json({ ...(await loadAll(request)), message: `POS debit posted — receipt ${receipt}. New balance ${(balance - amount).toLocaleString()}.` });
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    }

    if (kind === "refund") {
      const txId = Number(body.txId);
      const [txRows] = await db.query("SELECT * FROM wallet_transactions WHERE id = ? AND card_id = ?", [txId, cardId]);
      const tx = (txRows as Row[])[0];
      if (!tx) return bad("Choose the transaction to refund.");
      if (String(tx.status) !== "Posted" || String(tx.tx_type) === "Refund") {
        return bad("Only a posted debit or top-up can be refunded.", 409);
      }
      const amount = Math.abs(Number(tx.amount));
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const receipt = await nextReceipt((sql, v) => connection.query(sql, v as never));
        await connection.query(
          "INSERT INTO wallet_transactions (card_id, tx_type, amount, method, status, receipt_no, reference_id, note, created_by) VALUES (?, 'Refund', ?, 'Refund', 'Posted', ?, ?, ?, ?)",
          [cardId, amount, receipt, txId, `Refund of ${String(tx.receipt_no)}`, actor],
        );
        await connection.query("UPDATE wallet_transactions SET status = 'Refunded' WHERE id = ?", [txId]);
        await connection.query("UPDATE wallet_cards SET balance = balance + ? WHERE id = ?", [amount, cardId]);
        await connection.commit();
        return NextResponse.json({ ...(await loadAll(request)), message: `Refund ${receipt} credited to ${String(card.card_ref)} — original transaction marked Refunded.` });
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    }

    if (kind === "freeze" || kind === "unfreeze" || kind === "report-lost") {
      const next = kind === "freeze" ? "Frozen" : kind === "unfreeze" ? "Active" : "Lost";
      if (String(card.status) === "Retired") return bad("A retired card is history — replace it instead.", 409);
      if (kind === "unfreeze" && String(card.status) !== "Frozen") return bad("Only a frozen card can be unfrozen.", 409);
      await db.query("UPDATE wallet_cards SET status = ? WHERE id = ?", [next, cardId]);
      return NextResponse.json({ ...(await loadAll(request)), message: `${String(card.card_ref)} is now ${next}. The wallet link and history are kept.` });
    }

    if (kind === "replace") {
      if (String(card.status) === "Retired") return bad("This card has already been replaced.", 409);
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [next] = (await connection.query("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM wallet_cards")) as unknown as [Row[]];
        const cardRef = `EDU-${String(Number(next[0]?.n ?? 1)).padStart(4, "0")}`;
        const [result] = (await connection.query(
          `INSERT INTO wallet_cards (card_ref, holder_type, holder_id, holder_name, guardian_name, campus, daily_limit, balance, pin_required, replaced_from, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [cardRef, card.holder_type, card.holder_id, card.holder_name, card.guardian_name, card.campus, card.daily_limit, card.balance, card.pin_required, cardId, actor],
        )) as unknown as [{ insertId: number }];
        const newId = Number(result.insertId);
        await connection.query(
          "INSERT INTO wallet_transactions (card_id, tx_type, amount, method, status, receipt_no, note, created_by) VALUES (?, 'Transfer', 0, 'Replacement', 'Posted', ?, ?, ?)",
          [newId, await nextReceipt((sql, v) => connection.query(sql, v as never)), `Replaces ${String(card.card_ref)}; balance carried over.`, actor],
        );
        await connection.query("UPDATE wallet_cards SET status = 'Retired' WHERE id = ?", [cardId]);
        await connection.commit();
        return NextResponse.json({ ...(await loadAll(request)), message: `${cardRef} replaces ${String(card.card_ref)} — balance and history carried over.` });
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (error) {
    console.error("Cards & wallet POST failed:", error);
    return NextResponse.json({ error: "The wallet action could not be completed." }, { status: 500 });
  }
}
