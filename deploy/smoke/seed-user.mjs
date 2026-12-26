import { createDatabasePool } from "@argus/database";
import { randomBytes } from "node:crypto";
import argon2 from "argon2";

const target = new URL(process.env.DATABASE_URL);
if (target.hostname !== "postgres" || target.pathname !== "/argus_step58") {
  throw new Error("Use the disposable argus_step58 database for this fixture.");
}
const pool = createDatabasePool(target.href, { max: 1 });
const email = "smoke@example.test";
const password = randomBytes(24).toString("base64url");
try {
  await pool.query(`INSERT INTO users (name, email, password_hash, email_verified_at)
    VALUES ('Deployment smoke', $1, $2, now())
    ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash`,
    [email, await argon2.hash(password)]);
  console.log(JSON.stringify({ email, password }));
} finally {
  await pool.end();
}
