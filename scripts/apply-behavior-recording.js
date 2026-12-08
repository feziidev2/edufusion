/**
 * Manage Student Behavior > Behavior Recording schema.
 *
 *   "Teacher student/date select > category*, positive/concern*,
 *    factual description*, severity, location, points if used,
 *    action, attachment aur visibility enter > submit. Serious
 *    incident designated reviewer ko jaye; sensitive evidence
 *    restricted ho. Parent notification approval se; other
 *    students ki identities reveal na hon."
 *
 * Tables:
 *   behavior_categories        - Positive / Concern category master
 *                                (shared by Behavior Categories module)
 *   behavior_incidents          - one row per recorded incident;
 *                                serious (High/Critical) incidents go
 *                                to the designated reviewer;
 *                                parent notification needs approval
 *   behavior_incident_events    - audit trail (review, notify approval)
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-behavior-recording.js
 */
const mysql = require("mysql2/promise");

async function tableExists(conn, name) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
  );
  return Number(rows[0].n) > 0;
}

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    user: "root",
    password: process.env.DB_PASSWORD || "",
    database: "schoollms",
    dateStrings: true,
  });

  if (!(await tableExists(conn, "behavior_categories"))) {
    await conn.query(`
      CREATE TABLE behavior_categories (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        code VARCHAR(24) NOT NULL,
        tone ENUM('Positive','Concern') NOT NULL DEFAULT 'Concern',
        description VARCHAR(255) NOT NULL DEFAULT '',
        is_active TINYINT NOT NULL DEFAULT 1,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_behavior_cat_name (name)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await conn.query(`
      INSERT INTO behavior_categories (name, code, tone, description, created_by) VALUES
        ('Discipline violation', 'DISC', 'Concern', 'Rule breaking, fighting, disrespect in class or campus', 'system'),
        ('Late / Absence', 'LATE', 'Concern', 'Repeated late arrival or unexcused absence', 'system'),
        ('Uniform / Grooming', 'UNIF', 'Concern', 'Uniform, homework diary na hone, cleanliness', 'system'),
        ('Good conduct', 'GOOD', 'Positive', 'Discipline, punctuality, respectful behaviour', 'system'),
        ('Academic achievement', 'ACA', 'Positive', 'Excellent classwork, test or exam performance', 'system'),
        ('Helping others', 'HELP', 'Positive', 'Peer help, school service, volunteering', 'system');
    `);
    console.log("behavior_categories created + seeded");
  }

  if (!(await tableExists(conn, "behavior_incidents"))) {
    await conn.query(`
      CREATE TABLE behavior_incidents (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        incident_no VARCHAR(24) NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        student_name VARCHAR(150) NOT NULL DEFAULT '',
        grade VARCHAR(40) NOT NULL DEFAULT '',
        section VARCHAR(40) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
        incident_date DATE NOT NULL,
        category_id BIGINT UNSIGNED NOT NULL,
        category_name VARCHAR(120) NOT NULL DEFAULT '',
        tone ENUM('Positive','Concern') NOT NULL DEFAULT 'Concern',
        severity ENUM('Low','Medium','High','Critical') NOT NULL DEFAULT 'Low',
        description TEXT NOT NULL,
        location VARCHAR(120) NOT NULL DEFAULT '',
        points INT NOT NULL DEFAULT 0,
        action_taken VARCHAR(255) NOT NULL DEFAULT '',
        attachment_name VARCHAR(180) NOT NULL DEFAULT '',
        attachment_path VARCHAR(400) NOT NULL DEFAULT '',
        visibility ENUM('All teachers','Class teachers','Admin only') NOT NULL DEFAULT 'All teachers',
        status ENUM('Recorded','Sent for review','Reviewed','Closed') NOT NULL DEFAULT 'Recorded',
        is_serious TINYINT NOT NULL DEFAULT 0,
        reviewer_id BIGINT UNSIGNED NULL,
        reviewer_name VARCHAR(120) NOT NULL DEFAULT '',
        review_status ENUM('None','Pending','Approved','Rejected') NOT NULL DEFAULT 'None',
        review_notes VARCHAR(255) NOT NULL DEFAULT '',
        reviewed_by VARCHAR(120) NOT NULL DEFAULT '',
        reviewed_at DATETIME NULL,
        parent_notify ENUM('Not requested','Pending approval','Notified') NOT NULL DEFAULT 'Not requested',
        parent_notify_approved_by VARCHAR(120) NOT NULL DEFAULT '',
        parent_notify_at DATETIME NULL,
        recorded_by VARCHAR(120) NOT NULL DEFAULT '',
        recorded_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_behavior_incident_no (incident_no),
        KEY idx_behavior_student (student_id),
        KEY idx_behavior_date (incident_date),
        KEY idx_behavior_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("behavior_incidents created");
  }

  if (!(await tableExists(conn, "behavior_incident_events"))) {
    await conn.query(`
      CREATE TABLE behavior_incident_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        incident_id BIGINT UNSIGNED NOT NULL,
        event VARCHAR(40) NOT NULL DEFAULT '',
        actor VARCHAR(120) NOT NULL DEFAULT '',
        note VARCHAR(255) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_behavior_event_incident (incident_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("behavior_incident_events created");
  }

  const [t] = await conn.query("SHOW TABLES");
  t.map((r) => Object.values(r)[0])
    .filter((n) => /^behavior/i.test(String(n)))
    .forEach((n) => console.log("exists:", n));
  await conn.end();
  console.log("behavior recording applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
