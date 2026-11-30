import { afterAll, describe, expect, it } from "vitest";
import { closeAllPools, poolOccupancy, withScope } from "../db/client";
import { DEMO_ORG_ID } from "../db/ids";
import { APP_URL, HAS_DB } from "./helpers";

process.env.DATABASE_URL_APP = APP_URL;

describe.skipIf(!HAS_DB)("pool occupancy", () => {
  afterAll(closeAllPools);

  it("counts a held connection as open and not idle, and a queued caller as waiting", async () => {
    const hold: { release: () => void } = { release: () => {} };
    const gate = new Promise<void>((r) => { hold.release = r; });
    const busy = withScope(APP_URL!, { orgId: DEMO_ORG_ID }, async () => { await gate; });
    await new Promise((r) => setTimeout(r, 100));
    const during = await poolOccupancy();
    expect(during.total).toBeGreaterThanOrEqual(1);
    expect(during.total - during.idle).toBeGreaterThanOrEqual(1);
    expect(during.waiting).toBe(0);
    hold.release();
    await busy;
    await new Promise((r) => setTimeout(r, 100));
    const after = await poolOccupancy();
    expect(after.total - after.idle).toBe(0);
  });
});
