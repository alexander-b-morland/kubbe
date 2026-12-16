// Run one SQL statement against the database the app uses and print the rows, one per
// line, columns separated by " | ". For the browser tests, which sometimes need to look
// at, or change, what is stored (a note deleted behind someone's back, a household made
// older). It connects the way the app does, so it works wherever the app's database does.
//   node e2e/query.mjs "select count(*) from note"
import { Pool } from "@neondatabase/serverless";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  const result = await pool.query({ text: process.argv[2], rowMode: "array" });
  for (const row of result.rows ?? []) console.log(row.map((value) => (value === null ? "" : String(value))).join(" | "));
} finally {
  await pool.end();
}
