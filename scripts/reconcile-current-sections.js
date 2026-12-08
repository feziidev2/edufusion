// Preview: node --env-file=.env.local scripts/reconcile-current-sections.js
// Apply:   node --env-file=.env.local scripts/reconcile-current-sections.js --apply
const mysql = require("mysql2/promise");

async function main() {
  const connection = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME });
  try {
    const [rows] = await connection.query(`SELECT e.id AS enrollmentId,e.section_id AS oldSectionId,
      c.name AS className,e.section_name AS sectionName,target.id AS targetSectionId,target.status AS targetStatus,
      st.status AS studentStatus
      FROM student_enrollments e JOIN students st ON st.admission_no=e.admission_no
      JOIN classes c ON c.name=e.class_name
      JOIN sections target ON target.class_id=c.id AND target.name=e.section_name
      WHERE e.status='Active' AND c.status='Active'
        AND (e.section_id IS NULL OR e.section_id<>target.id OR target.status<>'Active')
      ORDER BY e.id`);
    const targetsToRestore = [...new Set(rows.filter((row) => row.targetStatus !== "Active" && ["Active", "On Leave"].includes(row.studentStatus)).map((row) => row.targetSectionId))];
    const updates = rows.filter((row) => row.targetStatus === "Active" || targetsToRestore.includes(row.targetSectionId));
    console.log(JSON.stringify({ restoreSectionIds: targetsToRestore, updateEnrollmentIds: updates.map((row) => row.enrollmentId) }));
    if (!process.argv.includes("--apply")) return;
    await connection.beginTransaction();
    for (const id of targetsToRestore) await connection.query("UPDATE sections SET status='Active' WHERE id=? AND status='Inactive'", [id]);
    for (const row of updates) await connection.query("UPDATE student_enrollments SET section_id=? WHERE id=?", [row.targetSectionId, row.enrollmentId]);
    await connection.commit();
    console.log("Current enrollment section links reconciled.");
  } catch (error) {
    try { await connection.rollback(); } catch { /* no transaction started */ }
    throw error;
  } finally { await connection.end(); }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
