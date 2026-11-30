import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveHub, affectsVisitor, supportsListen, type ListenClient } from "../db/live";

class FakeClient implements ListenClient {
  static all: FakeClient[] = [];
  queries: string[] = []; ended = false; failConnect = false;
  private h: Record<string, ((a?: unknown) => void)[]> = {};
  constructor() { FakeClient.all.push(this); }
  async connect() { if (this.failConnect) throw new Error("refused"); }
  async query(sql: string) { this.queries.push(sql); }
  async end() { this.ended = true; }
  on(ev: string, cb: (a: never) => void): this { (this.h[ev] ??= []).push(cb as (a?: unknown) => void); return this; }
  removeAllListeners() { this.h = {}; return this; }
  emit(ev: string, a?: unknown) { for (const f of this.h[ev] ?? []) f(a); }
  notify(channel: string, payload: string) { this.emit("notification", { channel, payload }); }
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const hub = (url = "postgres://u:p@db.internal:5432/x") => new LiveHub(() => url, () => new FakeClient());

describe("LiveHub", () => {
  beforeEach(() => { FakeClient.all = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("holds one connection for any number of subscribers, listens on both channels and routes by key", async () => {
    const h = hub(); const a = vi.fn(), b = vi.fn(), all = vi.fn();
    const offs = [h.subscribe("tmc_run", "r1", a), h.subscribe("tmc_run", "r2", b), h.subscribe("tmc_inbox", null, all)];
    await flush();
    expect(FakeClient.all).toHaveLength(1);
    expect(FakeClient.all[0]!.queries).toEqual(["LISTEN tmc_run; LISTEN tmc_inbox"]);
    expect(h.state()).toBe("live");
    FakeClient.all[0]!.notify("tmc_run", "r1:3");
    FakeClient.all[0]!.notify("tmc_inbox", "r9");
    expect(a).toHaveBeenCalledWith("r1:3"); expect(b).not.toHaveBeenCalled(); expect(all).toHaveBeenCalledWith("r9");
    offs.forEach((o) => o());
  });

  it("closes the connection and clears every timer when the last subscriber leaves, and unsubscribing twice is harmless", async () => {
    const h = hub(); const off = h.subscribe("tmc_run", "r1", () => {});
    await flush();
    off(); off(); await flush();
    expect(FakeClient.all[0]!.ended).toBe(true);
    expect(h.health().subscribers).toBe(0);
    expect(h.state()).toBe("polling");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports polling, then reconnects with backoff after the connection drops, and recovers to live", async () => {
    const h = hub(); const seen: string[] = []; h.onState((s) => seen.push(s));
    const got = vi.fn(); const off = h.subscribe("tmc_run", "r1", got);
    await flush();
    FakeClient.all[0]!.emit("error", new Error("terminated"));
    await flush();
    expect(h.state()).toBe("polling"); expect(FakeClient.all[0]!.ended).toBe(true);
    await vi.advanceTimersByTimeAsync(1000); await flush();
    expect(FakeClient.all).toHaveLength(2); expect(h.state()).toBe("live");
    FakeClient.all[1]!.notify("tmc_run", "r1:1");
    expect(got.mock.calls.map((c) => c[0])).toEqual(["r1:", "r1:1"]);
    expect(seen).toEqual(["connecting", "live", "polling", "connecting", "live"]);
    expect(h.health().reconnects).toBe(1);
    off(); await flush();
  });

  it("tells every subscriber to read again once the connection is back, because notifications sent meanwhile are lost", async () => {
    const h = hub(); const run = vi.fn(), inbox = vi.fn();
    const o1 = h.subscribe("tmc_run", "r1", run), o2 = h.subscribe("tmc_inbox", null, inbox);
    await flush();
    expect(run).not.toHaveBeenCalled();
    FakeClient.all[0]!.emit("error", new Error("terminated")); await flush();
    await vi.advanceTimersByTimeAsync(1000); await flush();
    expect(run).toHaveBeenCalledTimes(1); expect(inbox).toHaveBeenCalledTimes(1);
    expect(affectsVisitor(inbox.mock.calls[0]![0] as string, "any")).toBe(true);
    o1(); o2(); await flush();
  });

  it("backs off while the database stays down, and a subscriber leaving during the wait cancels the retry", async () => {
    const h = new LiveHub(() => "postgres://u:p@db.internal:5432/x", () => { const c = new FakeClient(); c.failConnect = true; return c; });
    const off = h.subscribe("tmc_run", "r1", () => {});
    await flush();
    await vi.advanceTimersByTimeAsync(1000); await flush();
    await vi.advanceTimersByTimeAsync(2000); await flush();
    expect(FakeClient.all).toHaveLength(3);
    off(); await flush();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeClient.all).toHaveLength(3);
  });

  it("ignores a notification from a connection it has already replaced", async () => {
    const h = hub(); const got = vi.fn(); const off = h.subscribe("tmc_run", "r1", got);
    await flush();
    const first = FakeClient.all[0]!;
    first.emit("end"); await flush();
    await vi.advanceTimersByTimeAsync(1000); await flush();
    first.notify("tmc_run", "r1:9");
    expect(got).not.toHaveBeenCalledWith("r1:9");
    off(); await flush();
  });

  it("one failing subscriber does not stop the others", async () => {
    const h = hub(); const ok = vi.fn();
    const o1 = h.subscribe("tmc_inbox", null, () => { throw new Error("boom"); }); const o2 = h.subscribe("tmc_inbox", null, ok);
    await flush();
    FakeClient.all[0]!.notify("tmc_inbox", "r1");
    expect(ok).toHaveBeenCalled();
    o1(); o2(); await flush();
  });

  it("does not open a connection through a pooled endpoint and reports polling", async () => {
    expect(supportsListen("postgres://u:p@ep-cool-123-pooler.eu-central-1.aws.neon.tech/db")).toBe(false);
    expect(supportsListen("postgres://u:p@ep-cool-123.eu-central-1.aws.neon.tech/db")).toBe(true);
    const h = hub("postgres://u:p@ep-cool-123-pooler.eu-central-1.aws.neon.tech/db");
    const off = h.subscribe("tmc_run", "r1", () => {}); await flush();
    expect(FakeClient.all).toHaveLength(0); expect(h.state()).toBe("polling");
    off();
  });
});

describe("affectsVisitor", () => {
  it("wakes a visitor for shared data and their own changes, and not for another visitor's", () => {
    expect(affectsVisitor("run1:", "abc")).toBe(true);
    expect(affectsVisitor("run1:abc", "abc")).toBe(true);
    expect(affectsVisitor("run1:other", "abc")).toBe(false);
    expect(affectsVisitor("run1", "abc")).toBe(true);
  });
});
