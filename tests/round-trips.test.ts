import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { MockProvider } from "../core/providers/mock";
import { closeAllPools } from "../db/client";
import { uid } from "../db/ids";
import { createRun, getRun, listInbox, runVersion, visitorHash } from "../db/runs";
import { APP_URL, HAS_DB } from "./helpers";

process.env.DATABASE_URL_APP = APP_URL;
process.env.DEMO_AS_OF_DATE = "2026-11-19";
process.env.DEMO_DAILY_BUDGET_USD = "50";

let sent = 0;
const original = pg.Client.prototype.query;
const settle = () => new Promise((r) => setTimeout(r, 50)); // read-only transactions commit after the caller already has its answer
async function trips(fn: () => Promise<unknown>) { const before = sent; await fn(); await settle(); return sent - before; }

describe.skipIf(!HAS_DB)("database round trips", () => {
  beforeAll(() => { pg.Client.prototype.query = function (this: pg.Client, ...a: unknown[]) { sent++; return (original as (...x: unknown[]) => unknown).apply(this, a); } as typeof original; });
  afterAll(async () => { pg.Client.prototype.query = original; await closeAllPools(); });

  it("creating a run costs one round trip, and reading a run back at most three", async () => {
    const visitor = visitorHash(`trips-${randomUUID()}`);
    await listInbox(visitor); // opens the pool and checks the schema once
    let runId = "";
    expect(await trips(async () => { runId = (await createRun({ messageId: uid("message", 1), idempotencyKey: randomUUID(), provider: new MockProvider(), visitor })).runId; })).toBe(1);
    expect(await trips(() => getRun(runId, visitor))).toBeLessThanOrEqual(3);
    expect(await trips(() => runVersion(runId, visitor))).toBeLessThanOrEqual(3);
  });
});
