import "server-only";
import { db } from "@/lib/db";

type Conn = Awaited<ReturnType<typeof db.getConnection>>;

/**
 * PRD 03.3: "Converted ka matlab student active hona ho; sirf application
 * create karne par converted na count karein."
 *
 * Promoting an inquiry to 'Converted' (or auto-closing one whose application
 * was rejected/withdrawn) is derived from the linked application, so it has to
 * be applied before ANY screen counts inquiries — the list, the badges and the
 * admission reports. Keeping it in one place stops a report from quietly
 * disagreeing with the inquiry list.
 *
 * Runs on read so there is no background job to keep in sync.
 */
export async function syncConvertedInquiries(conn: Conn) {
  await conn.query(
    `UPDATE admission_inquiries i
       JOIN admissions a ON a.id = i.application_id
      SET i.status = 'Converted',
          i.converted_at = COALESCE(i.converted_at, NOW())
      WHERE i.status = 'Application Started'
        AND a.status = 'Active'`,
  );
  // An inquiry whose application was rejected or withdrawn can never convert;
  // surface that back to the officer instead of leaving it stuck.
  await conn.query(
    `UPDATE admission_inquiries i
       JOIN admissions a ON a.id = i.application_id
      SET i.status = 'Closed',
          i.closed_reason = CONCAT('Application ', a.status, ' — auto-closed.'),
          i.converted_at = NULL
      WHERE i.status = 'Application Started'
        AND a.status IN ('Rejected', 'Withdrawn')`,
  );
}

/** Convenience wrapper for routes that do not already hold a connection. */
export async function syncConvertedWithPool() {
  const conn = await db.getConnection();
  try {
    await syncConvertedInquiries(conn);
  } finally {
    conn.release();
  }
}
