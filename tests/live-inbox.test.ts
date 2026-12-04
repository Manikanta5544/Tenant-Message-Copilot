import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxRow } from "../db/runs";
import { describeChanges, mergeRows, watchInbox, type FeedState } from "../app/lib/live-inbox";

const row = (id: string, route: string | null = null, status = "completed", name = `R-${id}`): InboxRow => ({
  message_id: id, text: "t", created_at: "2026-11-19T00:00:00.000Z", scenario_label: null, source: "seeded", resident_id: "r", resident_name: name, unit: "1A", preferred_language: "English",
  run: route ? { id: `run-${id}`, intent: null, urgency: null, language: null, route, status, mode: "mock", reason: null } : null,
});

describe("mergeRows", () => {
  it("keeps the object of every row that did not change, so memoised rows do not re-render", () => {
    const prev = [row("a"), row("b"), row("c")];
    const next = mergeRows(prev, { rows: [row("b", "draft_ready")], order: ["a", "b", "c"] });
    expect(next[0]).toBe(prev[0]); expect(next[2]).toBe(prev[2]); expect(next[1]).not.toBe(prev[1]);
    expect(next[1]!.run?.route).toBe("draft_ready");
  });
  it("returns the same array when nothing changed", () => {
    const prev = [row("a"), row("b")];
    expect(mergeRows(prev, { rows: [row("a")], order: ["a", "b"] })).toBe(prev);
  });
  it("adds a row at the server's position and drops a row that is gone", () => {
    const prev = [row("a"), row("b")];
    expect(mergeRows(prev, { rows: [row("n")], order: ["n", "a"] }).map((r) => r.message_id)).toEqual(["n", "a"]);
  });
});

describe("describeChanges", () => {
  it("announces a new message and a route change, and nothing for an unchanged list", () => {
    const prev = [row("a"), row("b", "needs_review")];
    expect(describeChanges(prev, prev)).toEqual([]);
    expect(describeChanges(prev, [row("a", "draft_ready"), row("b", "needs_review"), row("n", null, "completed", "Asha")])).toEqual(["R-a, unit 1A: draft ready", "New message from Asha, unit 1A"]);
  });
  it("does not announce a run that is still running, and caps the list at three", () => {
    expect(describeChanges([row("a")], [row("a", "draft_ready", "running")])).toEqual([]);
    const many = ["1", "2", "3", "4", "5"].map((i) => row(i));
    const out = describeChanges([], many);
    expect(out).toHaveLength(4); expect(out[3]).toBe("and 2 more updates");
  });
});

class FakeSource {
  static last: FakeSource | null = null; static CLOSED = 2; static CONNECTING = 0;
  readyState = 0; closed = false; onopen: (() => void) | null = null; onerror: (() => void) | null = null;
  private h: Record<string, ((e: MessageEvent<string>) => void)[]> = {};
  constructor(public url: string) { FakeSource.last = this; }
  addEventListener(t: string, f: (e: MessageEvent<string>) => void) { (this.h[t] ??= []).push(f); }
  close() { this.closed = true; this.readyState = 2; }
  emit(t: string, data: unknown) { for (const f of this.h[t] ?? []) f({ data: JSON.stringify(data) } as MessageEvent<string>); }
}

describe("watchInbox", () => {
  const states: FeedState[] = []; const got: unknown[] = [];
  beforeEach(() => { vi.useFakeTimers(); states.length = 0; got.length = 0; FakeSource.last = null; vi.stubGlobal("EventSource", FakeSource); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const start = () => watchInbox({ onRows: (e) => got.push(e), onState: (s) => states.push(s) });

  it("goes live on open, delivers rows, and shows the polling fallback when the server says the change feed is down", () => {
    const stop = start(); const src = FakeSource.last!;
    src.onopen!(); src.emit("rows", { rows: [row("a")], order: ["a"] });
    expect(states).toEqual(["connecting", "live"]); expect(got).toHaveLength(1);
    src.emit("mode", { mode: "polling" });
    expect(states.at(-1)).toBe("polling");
    stop(); expect(src.closed).toBe(true);
  });
  it("hides the routine reconnect and reports reconnecting only when it lasts", () => {
    const stop = start(); const src = FakeSource.last!; src.onopen!();
    src.onerror!(); src.onopen!(); vi.advanceTimersByTime(5000);
    expect(states).not.toContain("reconnecting");
    src.onerror!(); vi.advanceTimersByTime(1600);
    expect(states.at(-1)).toBe("reconnecting");
    stop();
  });
  it("falls back to conditional polling when the server refuses the stream, and stops every timer on close", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [row("a")] }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
    const stop = start(); const src = FakeSource.last!;
    src.readyState = 2; src.onerror!();
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("polling"); expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock).toHaveBeenCalledTimes(2); expect(got.length).toBeGreaterThan(0);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
