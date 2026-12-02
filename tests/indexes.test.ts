import pg from "pg";
import { describe, expect, it } from "vitest";
import { HAS_DB, OWNER_URL } from "./helpers";
import { pgConfig } from "../db/tls.mjs";

describe.skipIf(!HAS_DB)("inbox indexes", () => {
  it("the partial indexes that serve the inbox predicate exist with the predicates the query uses", async () => {
    const c = new pg.Client(pgConfig(OWNER_URL!, "TEST_DATABASE_URL_OWNER"));
    await c.connect();
    const r = await c.query(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'messages' AND indexname IN ('messages_seeded_idx', 'messages_visitor_idx') ORDER BY indexname`);
    await c.end();
    expect(r.rows.map((x) => x.indexname)).toEqual(["messages_seeded_idx", "messages_visitor_idx"]);
    expect(r.rows[0].indexdef).toMatch(/WHERE \(source = 'seeded'/);
    expect(r.rows[1].indexdef).toMatch(/WHERE \(visitor_hash IS NOT NULL\)/);
  });
});
