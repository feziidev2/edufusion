const {loadEnvFile}=require('node:process');
const mysql=require('mysql2/promise');
loadEnvFile('.env.local');
(async()=>{
  const connection=await mysql.createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD||'',database:process.env.DB_NAME});
  try {
    const [columns]=await connection.query("SHOW COLUMNS FROM users LIKE 'staff_id'");
    if(!columns.length) await connection.query('ALTER TABLE users ADD COLUMN staff_id INT UNSIGNED NULL, ADD UNIQUE KEY users_staff_id_unique (staff_id), ADD CONSTRAINT users_staff_id_fk FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE SET NULL');
    console.log('User staff link schema ready.');
  }finally{await connection.end();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
