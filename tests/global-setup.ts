// Resets and prepares the test database once per run: drop schema, migrate, seed.
import pg from "pg";
import { classifyDbError } from "../core/db-errors";
import { migrate } from "../db/migrate";
import { seed } from "../db/seed";
import { pgConfig } from "../db/tls.mjs";

export default async function setup() {
  const owner = process.env.TEST_DATABASE_URL_OWNER;
  if (!owner) { console.warn("TEST_DATABASE_URL_OWNER not set: database tests will be skipped (unverified)."); return; }
  const c = new pg.Client(pgConfig(owner, "TEST_DATABASE_URL_OWNER"));
  try { await c.connect(); } catch (e) {
    // The raw driver error ("connect ECONNREFUSED") does not say which variable to fix.
    throw new Error(`Cannot reach the test database (TEST_DATABASE_URL_OWNER): ${classifyDbError(e, owner).hint}`, { cause: e });
  }
  await c.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO PUBLIC;");
  await c.end();
  await migrate(owner, "app");
  await seed(owner);
}
