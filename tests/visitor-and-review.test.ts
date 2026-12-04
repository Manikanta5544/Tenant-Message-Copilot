import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { MockProvider } from "../core/providers/mock";
import { closeAllPools } from "../db/client";
import { uid } from "../db/ids";
import { listReviews, recordReview } from "../db/review";
import { HttpError, getRun, listInbox, startRun, visitorHash } from "../db/runs";
import { checkEditedText } from "../core/review";
import { APP_URL, HAS_DB, OWNER_URL } from "./helpers";
import { pgConfig } from "../db/tls.mjs";

process.env.DATABASE_URL_APP = APP_URL;
process.env.DEMO_AS_OF_DATE = "2026-11-19";
process.env.DEMO_DAILY_BUDGET_USD = "50";
// Message 3: no other test file creates shared (visitor-less) runs for it, so a concurrent file cannot replace the baseline under us.
const msg = uid("message", 3);
const run = (visitor: string | null) => startRun({ messageId: msg, idempotencyKey: randomUUID(), provider: new MockProvider(), visitor });
// The shared (visitor-less) baseline can be another file's in-flight run (single flight joins it), so wait for it to finish: poll with a deadline.
async function settled(runId: string) {
  const end = Date.now() + 10_000;
  for (;;) {
    const g = await getRun(runId);
    if (g && g.run.status !== "running") return g;
    if (Date.now() > end) throw new Error(`run ${runId} still running after 10 s`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const rowFor = async (visitor: string | null) => (await listInbox(visitor)).find((r) => r.message_id === msg)!;

describe.skipIf(!HAS_DB)("D3 visitor-scoped demo state", () => {
  afterAll(closeAllPools);
  // Fresh visitors per test (not shared constants), so the tests pass in any order.
  const fresh = () => visitorHash(`t-${randomUUID()}`);

  it("two visitors: one visitor's failed run cannot change another's inbox", async () => {
    const A = fresh(), B = fresh();
    // Other test files create visitor-less runs and never execute them; such a leftover 'running' row would make single flight join it
    // instead of creating our baseline. Close any before we start.
    const o = new pg.Client(pgConfig(OWNER_URL!, "TEST_DATABASE_URL_OWNER")); await o.connect();
    await o.query(`UPDATE runs SET status='failed', finished_at=now() WHERE message_id=$1 AND visitor_hash IS NULL AND status='running'`, [msg]); await o.end();
    const baseline = await run(null);                 // the shared baseline (as `npm run seed` creates)
    await settled(baseline.runId);
    expect((await rowFor(A)).run!.id).toBe(baseline.runId);
    expect((await rowFor(B)).run!.id).toBe(baseline.runId);

    const mine = await run(A);                         // A generates again
    expect((await rowFor(A)).run!.id).toBe(mine.runId);
    expect((await rowFor(B)).run!.id).toBe(baseline.runId);

    // A's run fails (owner connection: the function was cut off, say).
    const owner = new pg.Client(pgConfig(OWNER_URL!, "TEST_DATABASE_URL_OWNER")); await owner.connect();
    await owner.query(`UPDATE runs SET status = 'failed' WHERE id = $1`, [mine.runId]); await owner.end();
    const a = await rowFor(A), b = await rowFor(B), anon = await rowFor(null);
    expect(a.run!.status).toBe("failed");
    expect(b.run!.id).toBe(baseline.runId);
    expect(b.run!.status).toBe("completed");
    expect(b.run!.route).toBe((await getRun(baseline.runId))!.run.route);
    expect(anon.run!.id).toBe(baseline.runId);
  });

  it("a visitor's newer run replaces only their own view; the baseline survives", async () => {
    const B = fresh();
    const baseline = await run(null);               // its own baseline: nothing depends on another test having made one
    const first = await run(B); const second = await run(B);
    expect((await rowFor(B)).run!.id).toBe(second.runId);
    expect(first.runId).not.toBe(second.runId);
    const other = fresh();
    expect((await rowFor(other)).run!.id).not.toBe(second.runId);
    expect((await rowFor(other)).run!.id).toBeTruthy();
    expect(baseline.runId).not.toBe(second.runId);
  });
});

describe("D4 edit validation (guard)", () => {
  const segs = [{ type: "text", text: "Your balance is " }, { type: "fact", text: "₹12,000" }, { type: "text", text: ". A manager will review." }];
  it("accepts the evidence-rendered values and plain rewording", () => {
    expect(checkEditedText("Thanks for writing. Your balance is ₹12,000. A manager will look at it.", segs).ok).toBe(true);
  });
  it("rejects a new number or amount, with a visible reason", () => {
    const r = checkEditedText("Your balance is ₹12,000 and you owe 500 more.", segs);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/digit|introduces/);
  });
  it("rejects a promise", () => {
    const r = checkEditedText("We will refund the late fee.", segs);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/commitment/);
  });
  it("accepts a sentence that declines or defers a commitment, and still rejects a grant", () => {
    expect(checkEditedText("A manager will decide whether a refund applies.", segs).ok).toBe(true);
    const r = checkEditedText("We will refund it.", segs);
    expect(r.ok).toBe(false);
  });
  it("rejects empty text", () => { expect(checkEditedText("   ", segs).ok).toBe(false); });
});

describe.skipIf(!HAS_DB)("D4 review actions", () => {
  afterAll(closeAllPools);
  const V = visitorHash("10.1.0.1"), W = visitorHash("10.1.0.2");
  const completed = async () => (await run(V)).runId;

  it("records, is idempotent, and persists per visitor", async () => {
    const runId = await completed();
    const key = randomUUID();
    const a = await recordReview({ runId, visitor: V, action: "approved", idempotencyKey: key });
    const b = await recordReview({ runId, visitor: V, action: "approved", idempotencyKey: key });
    expect(a.created).toBe(true); expect(b.created).toBe(false); expect(b.review.id).toBe(a.review.id);
    expect((await listReviews(runId, V)).filter((r) => r.run_id === runId).map((r) => r.action)).toEqual(["approved"]);
    expect(await listReviews(runId, W)).toEqual([]);
  });
  it("history spans every run of the message, per visitor", async () => {
    const r1 = await completed(), r2 = await completed();
    await recordReview({ runId: r1, visitor: V, action: "approved", idempotencyKey: randomUUID() });
    const h = await listReviews(r2, V);
    expect(h.some((x) => x.run_id === r1)).toBe(true);
    expect(await listReviews(r2, visitorHash("10.9.9.9"))).toEqual([]);
  });
  it("an idempotency key cannot be reused for another run", async () => {
    const r1 = await completed(), r2 = await completed(); const key = randomUUID();
    await recordReview({ runId: r1, visitor: V, action: "approved", idempotencyKey: key });
    await expect(recordReview({ runId: r2, visitor: V, action: "approved", idempotencyKey: key })).rejects.toMatchObject({ status: 409 });
  });
  it("an edit that introduces a number is rejected and nothing is stored", async () => {
    const runId = await completed();
    await expect(recordReview({ runId, visitor: V, action: "edited", editedText: "You owe 99 rupees.", idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 422 });
    expect((await listReviews(runId, V)).filter((r) => r.run_id === runId)).toEqual([]);
    const ok = await recordReview({ runId, visitor: V, action: "edited", editedText: "Thanks, a manager will follow up.", idempotencyKey: randomUUID() });
    expect(ok.review.edited_text).toBe("Thanks, a manager will follow up.");
  });
  it("a discard and an escalation are recorded without text, idempotently, and appear in this visitor's history only", async () => {
    const runId = await completed(); const k1 = randomUUID();
    const d = await recordReview({ runId, visitor: V, action: "discarded", idempotencyKey: k1 });
    const again = await recordReview({ runId, visitor: V, action: "discarded", idempotencyKey: k1 });
    const e = await recordReview({ runId, visitor: V, action: "escalated", idempotencyKey: randomUUID() });
    expect(d.review.edited_text).toBeNull(); expect(again.created).toBe(false); expect(e.created).toBe(true);
    expect((await listReviews(runId, V)).filter((r) => r.run_id === runId).map((r) => r.action)).toEqual(["discarded", "escalated"]);
    expect(await listReviews(runId, W)).toEqual([]);
    await expect(recordReview({ runId, visitor: V, action: "discarded", editedText: "x", idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 400 });
  });
  it("escalate-only runs cannot be discarded or escalated, like approved", async () => {
    const esc = (await startRun({ messageId: uid("message", 5), idempotencyKey: randomUUID(), provider: new MockProvider(), visitor: V })).runId;
    for (const action of ["discarded", "escalated"] as const) await expect(recordReview({ runId: esc, visitor: V, action, idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 409 });
  });
  it("escalate-only runs and unfinished runs cannot be approved", async () => {
    const esc = (await startRun({ messageId: uid("message", 5), idempotencyKey: randomUUID(), provider: new MockProvider(), visitor: V })).runId;
    await expect(recordReview({ runId: esc, visitor: V, action: "approved", idempotencyKey: randomUUID() })).rejects.toBeInstanceOf(HttpError);
    await expect(recordReview({ runId: randomUUID(), visitor: V, action: "approved", idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 404 });
  });
  it("the database denies UPDATE and DELETE on review_actions to the runtime role and to the owner", async () => {
    const runId = await completed();
    await recordReview({ runId, visitor: V, action: "approved", idempotencyKey: randomUUID() });
    for (const url of [APP_URL!, OWNER_URL!]) {
      const c = new pg.Client(pgConfig(url, "TEST_DATABASE_URL_APP")); await c.connect();
      await c.query("SELECT set_config('app.org_id', $1, false), set_config('app.resident_id', $2, false)", [uid("org", 1), uid("resident", 101)]);
      await expect(c.query(`UPDATE review_actions SET action = 'approved'`)).rejects.toThrow(/permission denied|append-only/);
      await expect(c.query(`DELETE FROM review_actions`)).rejects.toThrow(/permission denied|append-only/);
      await expect(c.query(`TRUNCATE review_actions`)).rejects.toThrow(/permission denied|append-only/);
      await c.end();
    }
  });
  it("RLS hides another resident's review actions", async () => {
    const runId = await completed();
    await recordReview({ runId, visitor: V, action: "approved", idempotencyKey: randomUUID() });
    const c = new pg.Client(pgConfig(APP_URL!, "TEST_DATABASE_URL_APP")); await c.connect();
    await c.query("SELECT set_config('app.org_id', $1, false), set_config('app.resident_id', $2, false)", [uid("org", 1), uid("resident", 102)]);
    expect((await c.query(`SELECT * FROM review_actions`)).rowCount).toBe(0);
    await c.end();
  });
});
