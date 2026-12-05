import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { MockProvider } from "../core/providers/mock";
import { closeAllPools } from "../db/client";
import { USABLE_BASELINE_SQL, countStaleBaselines, seedBaselines } from "../db/baselines";
import { APP_URL, HAS_DB, OWNER_URL } from "./helpers";
import { pgConfig } from "../db/tls.mjs";

process.env.DATABASE_URL_APP = APP_URL;
process.env.DEMO_AS_OF_DATE = "2026-11-19";
process.env.DEMO_DAILY_BUDGET_USD = "50";
afterAll(async () => { await closeAllPools(); });

describe.skipIf(!HAS_DB)("refreshing a baseline that is a failed draft", () => {
  it("replaces a verification_failed fallback and leaves the old run as history", async () => {
    await seedBaselines(new MockProvider());
    const owner = new pg.Client(pgConfig(OWNER_URL!, "DATABASE_URL_OWNER")); await owner.connect();
    try {
      const { rows: [m] } = await owner.query(`SELECT m.id FROM messages m WHERE m.source='seeded' AND m.scenario_label = 'Scenario 2'`);
      const { rows: [r] } = await owner.query(`SELECT id FROM runs r WHERE r.message_id = $1 AND r.visitor_hash IS NULL AND ${USABLE_BASELINE_SQL} ORDER BY created_at DESC LIMIT 1`, [m.id]);
      await owner.query(`UPDATE runs SET mode = 'fallback', flags = '["verification_failed"]'::jsonb WHERE id = $1`, [r.id]);
      expect(await countStaleBaselines()).toBeGreaterThanOrEqual(1);

      const res = await seedBaselines(new MockProvider(), () => {}, { refresh: true });
      expect(res.created).toBeGreaterThanOrEqual(1);

      const { rows: [newest] } = await owner.query(`SELECT id, mode FROM runs r WHERE r.message_id = $1 AND r.visitor_hash IS NULL AND ${USABLE_BASELINE_SQL} ORDER BY created_at DESC LIMIT 1`, [m.id]);
      expect(newest.id).not.toBe(r.id);
      expect(newest.mode).not.toBe("fallback");
      expect((await owner.query(`SELECT 1 FROM runs WHERE id = $1`, [r.id])).rowCount).toBe(1);
    } finally { await owner.end(); }
  });
});
