import { describe, expect, it } from "vitest";
import { createTraceWriter, type TraceInsert } from "../db/trace-writer";

const row = (seq: number): TraceInsert => ({ seq, stage: `s${seq}`, model: null, tokens_in: 0, tokens_out: 0, cost_micro_usd: 0, latency_ms: 0, outcome: "ok", payload: {} });
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };

describe("trace writer", () => {
  it("writes an idle row at once, without waiting for more", () => {
    const batches: number[][] = [];
    const w = createTraceWriter(async (b) => { batches.push(b.map((r) => r.seq)); });
    w.add(row(1));
    expect(batches).toEqual([[1]]);
  });

  it("rows added while a write is in flight go out together, in order, in the next write", async () => {
    const first = gate();
    const batches: number[][] = [];
    const w = createTraceWriter(async (b) => { batches.push(b.map((r) => r.seq)); if (batches.length === 1) await first.p; });
    w.add(row(1)); w.add(row(2)); w.add(row(3));
    first.open();
    await w.drain();
    expect(batches).toEqual([[1], [2, 3]]);
  });

  it("drain throws the first write error and writes nothing after it", async () => {
    const batches: number[][] = [];
    const w = createTraceWriter(async (b) => { batches.push(b.map((r) => r.seq)); throw new Error("write failed"); });
    w.add(row(1)); w.add(row(2));
    await expect(w.drain()).rejects.toThrow("write failed");
    w.add(row(3));
    await expect(w.drain()).rejects.toThrow("write failed");
    expect(batches).toEqual([[1]]);
  });

  it("drain resolves immediately when nothing was added", async () => {
    await expect(createTraceWriter(async () => undefined).drain()).resolves.toBeUndefined();
  });
});
