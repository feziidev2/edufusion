import "server-only";
import mysql from "mysql2/promise";

for (const key of ["DB_HOST", "DB_USER", "DB_NAME"] as const) {
  if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);
}

export const db = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD ?? "",
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  namedPlaceholders: true,
});

export async function query<T>(sql: string, values: Record<string, string | number | boolean | null | Date> | (string | number | boolean | null)[] = []) {
  const [rows] = await db.execute(sql, values);
  return rows as T[];
}
