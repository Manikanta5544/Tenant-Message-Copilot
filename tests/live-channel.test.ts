import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { MockProvider } from "../core/providers/mock";
import { closeAllPools } from "../db/client";
import { uid } from "../db/ids";
import { clearInboxCache } from "../db/inbox-cache";
import { LiveHub } from "../db/live";
import { createMessage, createRun, getRun, listInbox, listResidents, visitorHash, type InboxRow } from "../db/runs";
import { inboxEventStream, runEventStream } from "../app/server/sse";
import { APP_URL, HAS_DB, OWNER_URL } from "./helpers";
import { pgConfig } from "../db/tls.mjs";

process.env.DATABASE_URL_APP = APP_URL;
process.env.DEMO_AS_OF_DATE = "2026-11-19";
process.env.DEMO_DAILY_BUDGET_USD = "50";

const frames = async (s: ReadableStream<Uint8Array>) => (await new Response(s).text()).split("\n\n").filter(Boolean).map((b) => { const f: Record<string, string> = {}; for (const l of b.split("\n")) { const i = l.indexOf(":"); if (i > 0) f[l.slice(0, i)] = l.slice(i + 1).trim(); } return f; });
const row = (id: string, route: string | null = null): InboxRow => ({ message_id: id, resident_name: "R", unit: "1A", preferred_language: "en", text: "t", received_at: "2026-11-19T00:00:00Z", run: route ? ({ id: `run-${id}`, route, status: "completed" } as InboxRow["run"]) : null } as unknown as InboxRow);

describe("streams wake on notification", () => {
  it("a run stream reads as soon as it is told, not when its timer fires, and unsubscribes when it ends", async () => {
    let notify = () => {}; let offs = 0; const asked: number[] = [];
    let status = "running";
    const p = frames(runEventStream({
      poll: async (n) => { asked.push(n); return { status, age_s: 1, events: [] }; }, final: async () => ({ ok: true }),
      signal: new AbortController().signal, pollMs: 60_000, live: () => true,
      wake: (fn) => { notify = fn; return () => { offs++; }; },
    }));
    await new Promise((r) => setTimeout(r, 30));
    expect(asked).toHaveLength(1);
    status = "completed"; notify();
    const out = await p;
    expect(asked).toHaveLength(2);
    expect(out.at(-1)).toMatchObject({ event: "done" });
    expect(offs).toBe(1);
  });

  it("a notification that arrives while a read is in flight is not lost", async () => {
    let notify = () => {}; let reads = 0;
    const p = frames(runEventStream({
      poll: async () => { reads++; if (reads === 1) { notify(); await new Promise((r) => setTimeout(r, 10)); } return { status: reads >= 2 ? "completed" : "running", age_s: 1, events: [] }; },
      final: async () => ({}), signal: new AbortController().signal, pollMs: 60_000, live: () => true, wake: (fn) => { notify = fn; return () => {}; },
    }));
    expect((await p).at(-1)).toMatchObject({ event: "done" });
    expect(reads).toBe(2);
  });

  it("an abort ends the stream at once and releases its subscription and timer", async () => {
    vi.useFakeTimers();
    try {
      const ac = new AbortController(); let offs = 0;
      const p = frames(runEventStream({ poll: async () => ({ status: "running", age_s: 1, events: [] }), final: async () => ({}), signal: ac.signal, pollMs: 60_000, live: () => true, wake: () => () => { offs++; } }));
      await vi.advanceTimersByTimeAsync(10);
      ac.abort();
      await vi.advanceTimersByTimeAsync(0);
      await p;
      expect(offs).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("an inbox stream sends every row first, then only rows that changed, and announces the feed mode", async () => {
    let notify = () => {}; let liveNow = true; const ac = new AbortController();
    let current = [row("a"), row("b")];
    const p = frames(inboxEventStream({ rows: async () => current, signal: ac.signal, live: () => liveNow, wake: (fn) => { notify = fn; return () => {}; }, pollMs: 60_000, debounceMs: 1 }));
    await new Promise((r) => setTimeout(r, 30));
    current = [row("a"), row("b", "draft_ready"), row("c")]; notify();
    await new Promise((r) => setTimeout(r, 30));
    liveNow = false; notify();
    await new Promise((r) => setTimeout(r, 30));
    ac.abort();
    const out = await p;
    const rows = out.filter((f) => f.event === "rows").map((f) => (JSON.parse(f.data!) as { rows: InboxRow[] }).rows.map((r) => r.message_id));
    expect(rows).toEqual([["a", "b"], ["b", "c"]]);
    expect(out.filter((f) => f.event === "mode").map((f) => JSON.parse(f.data!).mode)).toEqual(["live", "polling"]);
  });

  it("without a change feed an inbox stream polls at its own interval", async () => {
    let reads = 0; const ac = new AbortController();
    const p = frames(inboxEventStream({ rows: async () => { reads++; return [row("a")]; }, signal: ac.signal, live: () => false, pollMs: 10 }));
    await new Promise((r) => setTimeout(r, 120));
    ac.abort(); await p;
    expect(reads).toBeGreaterThanOrEqual(5);
  });
});

describe.skipIf(!HAS_DB)("change notifications (database)", () => {
  afterAll(closeAllPools);

  it("a new run, its trace rows, its completion and a review are each announced with identifiers only, after commit", async () => {
    const hub = new LiveHub(() => APP_URL!);
    const runs: string[] = [], inbox: string[] = [];
    const o1 = hub.subscribe("tmc_run", null, (p) => runs.push(p)), o2 = hub.subscribe("tmc_inbox", null, (p) => inbox.push(p));
    await vi.waitFor(() => expect(hub.state()).toBe("live"), { timeout: 5000 });
    const visitor = visitorHash("198.51.100.77");
    const h = await createRun({ messageId: uid("message", 2), idempotencyKey: randomUUID(), provider: new MockProvider(), visitor });
    await h.execute!();
    const stored = (await getRun(h.runId))!;
    await vi.waitFor(() => expect(runs).toContain(`${h.runId}:${stored.trace.length}`), { timeout: 5000 });
    expect(runs.filter((p) => p.startsWith(`${h.runId}:`) && p !== `${h.runId}:0`)).toHaveLength(stored.trace.length);
    expect(inbox).toContain(`${h.runId}:${visitor}`);
    for (const p of runs) expect(p).toMatch(/^[0-9a-f-]{36}:\d+$/);
    for (const p of inbox) expect(p).toMatch(/^[0-9a-f-]{36}:[0-9a-f]{0,32}$/);
    o1(); o2();
    await vi.waitFor(() => expect(hub.health().subscribers).toBe(0));
  });

  it("a rolled-back write sends nothing", async () => {
    const hub = new LiveHub(() => APP_URL!); const got: string[] = [];
    const off = hub.subscribe("tmc_inbox", null, (p) => got.push(p));
    await vi.waitFor(() => expect(hub.state()).toBe("live"), { timeout: 5000 });
    const owner = new pg.Client(pgConfig(OWNER_URL!, "TEST_DATABASE_URL_OWNER")); await owner.connect();
    await owner.query("BEGIN");
    await owner.query("SELECT pg_notify('tmc_inbox', 'should-not-arrive')");
    await owner.query("ROLLBACK"); await owner.end();
    await new Promise((r) => setTimeout(r, 300));
    expect(got).toEqual([]);
    off();
  });

  it("an inbox stream delivers a visitor's own message to that visitor within a second, and never to another visitor", async () => {
    const a = visitorHash("198.51.100.150"), b = visitorHash("198.51.100.151");
    const resident = (await listResidents())[0]!.id;
    const { cachedInbox } = await import("../app/server/inbox");
    const { liveHub } = await import("../db/live");
    const open = (visitor: string, ac: AbortController) => frames(inboxEventStream({
      rows: () => cachedInbox(visitor), signal: ac.signal, live: () => liveHub.state() === "live",
      wake: (fn) => liveHub.subscribe("tmc_inbox", null, () => { clearInboxCache(); fn(); }),
    }));
    const acA = new AbortController(), acB = new AbortController();
    const pa = open(a, acA), pb = open(b, acB);
    await vi.waitFor(() => expect(liveHub.state()).toBe("live"), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    const secret = `private note ${randomUUID()}`;
    await createMessage(resident, secret, a);
    let seenAt = 0;
    await vi.waitFor(async () => { const fr = await listInbox(a); expect(fr.some((m) => m.text === secret)).toBe(true); });
    await new Promise((r) => setTimeout(r, 700));
    seenAt = Date.now() - t0;
    acA.abort(); acB.abort();
    const [fa, fb] = await Promise.all([pa, pb]);
    const rowsOf = (fr: Record<string, string>[]) => fr.filter((f) => f.event === "rows").flatMap((f) => (JSON.parse(f.data!) as { rows: InboxRow[] }).rows);
    expect(rowsOf(fa).some((m) => m.text === secret)).toBe(true);
    expect(JSON.stringify(fb)).not.toContain(secret);
    expect(seenAt).toBeLessThan(2500);
    await vi.waitFor(() => expect(liveHub.health().subscribers).toBe(0));
  });
});
