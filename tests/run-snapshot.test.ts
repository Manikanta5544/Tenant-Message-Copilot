import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { MockProvider } from "../core/providers/mock";
import { closeAllPools } from "../db/client";
import { uid } from "../db/ids";
import { recordReview } from "../db/review";
import { getRun, runVersion, startRun, visitorHash } from "../db/runs";
import { APP_URL, HAS_DB } from "./helpers";

process.env.DATABASE_URL_APP = APP_URL;
process.env.DEMO_AS_OF_DATE = "2026-11-19";
process.env.DEMO_DAILY_BUDGET_USD = "50";

describe.skipIf(!HAS_DB)("stored run snapshot and version token", () => {
  afterAll(closeAllPools);

  async function completedRun(visitor: string) {
    for (const n of [1, 2, 3, 4]) {
      const { runId } = await startRun({ messageId: uid("message", n), idempotencyKey: randomUUID(), provider: new MockProvider(), visitor });
      const g = (await getRun(runId, visitor))!;
      if (g.run.route !== "escalate_only") return runId;
    }
    throw new Error("no reviewable run");
  }

  it("the token keeps its format and equals the cheap version query for the same state", async () => {
    const v = visitorHash(`snap-${randomUUID()}`);
    const runId = await completedRun(v);
    const snap = (await getRun(runId, v))!;
    expect(snap.version.token).toMatch(new RegExp(`^${runId}\\.completed\\.\\d+\\.\\d+\\.${snap.trace.length}\\.0$`));
    expect((await runVersion(runId, v))!.token).toBe(snap.version.token);
  });

  it("recording a review changes the token, so a client holding the old ETag gets the new body", async () => {
    const v = visitorHash(`snap-${randomUUID()}`);
    const runId = await completedRun(v);
    const before = (await runVersion(runId, v))!.token;
    await recordReview({ runId, visitor: v, action: "approved", idempotencyKey: randomUUID() });
    const after = (await runVersion(runId, v))!.token;
    expect(after).not.toBe(before);
    expect(after.endsWith(".1")).toBe(true);
    expect((await getRun(runId, v))!.version.token).toBe(after);
  });

  it("the snapshot lists the caller's own reviews only: another visitor and no visitor get none", async () => {
    const v = visitorHash(`snap-${randomUUID()}`), other = visitorHash(`snap-${randomUUID()}`);
    const runId = await completedRun(v);
    await recordReview({ runId, visitor: v, action: "approved", idempotencyKey: randomUUID() });
    expect((await getRun(runId, v))!.reviews.map((r) => r.action)).toEqual(["approved"]);
    expect((await getRun(runId, other))!.reviews).toEqual([]);
    expect((await getRun(runId))!.reviews).toEqual([]);
    expect((await runVersion(runId, other))!.token.endsWith(".0")).toBe(true);
  });

  it("an unknown run is null", async () => {
    expect(await getRun(randomUUID(), "x")).toBeNull();
    expect(await runVersion(randomUUID(), "x")).toBeNull();
  });
});
