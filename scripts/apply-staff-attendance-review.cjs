const mysql = require('mysql2/promise');
const { loadEnvFile } = require('node:process');
loadEnvFile('.env.local');
(async () => {
  const connection = await mysql.createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT || 3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD || '',database:process.env.DB_NAME});
  try {
    await connection.query(`CREATE TABLE IF NOT EXISTS staff_attendance_reviews (
      staff_id INT NOT NULL, attendance_date DATE NOT NULL, policy VARCHAR(40) NOT NULL,
      fingerprint CHAR(64) NOT NULL, finalized_at DATETIME NOT NULL,
      finalized_by VARCHAR(255) NOT NULL, approved_at DATETIME NULL, approved_by VARCHAR(255) NULL,
      PRIMARY KEY (staff_id,attendance_date,policy)
    )`);
    await connection.query(`CREATE TABLE IF NOT EXISTS staff_attendance_review_events (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, staff_id INT NOT NULL,
      attendance_date DATE NOT NULL, policy VARCHAR(40) NOT NULL,
      action VARCHAR(30) NOT NULL, actor VARCHAR(255) NOT NULL,
      fingerprint CHAR(64) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    console.log('Staff attendance review tables ready.');
  } finally { await connection.end(); }
})().catch(error => { console.error(error.message); process.exitCode=1; });
