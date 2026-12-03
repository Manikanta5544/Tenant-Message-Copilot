// Live events over Server-Sent Events. Streams wake on the shared Postgres change feed (db/live.ts), so an idle stream costs no queries.
// When the feed is unavailable (a pooled Postgres cannot hold a LISTEN) each stream polls instead, at pollMs; with the feed up the same
// timer is only a safety net against a missed notification. The cost either way is bounded by the connection caps below.
import type { InboxRow, TraceRow } from "@/db/runs";

export interface StreamDeps {
  poll: (afterSeq: number) => Promise<{ status: string; age_s: number; events: TraceRow[] } | null>;
  /** The same payload GET /api/runs/:id returns. Sent once, as the final `done` event. */
  final: () => Promise<unknown>;
  signal: AbortSignal;
  afterSeq?: number;
  pollMs?: number; heartbeatMs?: number; maxMs?: number; staleAfterS?: number;
  now?: () => number;
  /** Subscribes to change notifications for this stream's run; returns the unsubscribe function. */
  wake?: (fn: () => void) => () => void;
  /** True while notifications are flowing, so the poll timer can relax to a safety net. */
  live?: () => boolean;
}
/** Timer between database reads while notifications are flowing; a missed notification is repaired within this time. */
const SAFETY_POLL_MS = 5_000;
const enc = new TextEncoder();
export const frame = (event: string, data: unknown, id?: number) => `${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** How long one stream stays open before it ends itself and the browser reconnects. It must stay below the routes' `maxDuration` (60 s): on a
 *  serverless host the platform kills a function that runs to its limit, which cuts the connection mid-frame and is logged as a timeout error. */
export const STREAM_MAX_MS = 50_000;

/** Streams `trace` events as they are stored, then `done`. Closes on a finished run, on abort, or after maxMs (the browser then resumes with Last-Event-ID). */
export function runEventStream(d: StreamDeps): ReadableStream<Uint8Array> {
  const pollMs = d.pollMs ?? 250, heartbeatMs = d.heartbeatMs ?? 15_000, maxMs = d.maxMs ?? STREAM_MAX_MS, stale = d.staleAfterS ?? 90;
  const now = d.now ?? Date.now;
  let stopped = false; const wakeUp: { fn: (() => void) | null } = { fn: null };
  return new ReadableStream<Uint8Array>({
    async start(c) {
      const send = (s: string) => { if (!stopped) c.enqueue(enc.encode(s)); };
      const stop = () => { if (stopped) return; stopped = true; wakeUp.fn?.(); try { c.close(); } catch { /* already closed */ } };
      d.signal.addEventListener("abort", stop, { once: true });
      send("retry: 2000\n\n");
      const t0 = now(); let last = d.afterSeq ?? 0; let lastSend = now();
      let dirty = false;
      const off = d.wake?.(() => { dirty = true; wakeUp.fn?.(); });
      const nap = (ms: number) => new Promise<void>((res) => {
        if (dirty || stopped) { dirty = false; res(); return; }
        const t = setTimeout(done, ms);
        function done() { clearTimeout(t); wakeUp.fn = null; dirty = false; res(); }
        wakeUp.fn = done;
      });
      try {
        while (!stopped) {
          const r = await d.poll(last);
          if (!r) { send(frame("error", { error: "run not found" })); break; }
          for (const e of r.events) { send(frame("trace", e, e.seq)); last = e.seq; lastSend = now(); }
          if (r.status !== "running" || r.age_s > stale) { send(frame("done", await d.final())); break; }
          if (now() - t0 >= maxMs) break;
          if (now() - lastSend >= heartbeatMs) { send(": heartbeat\n\n"); lastSend = now(); }
          await nap(d.live?.() ? Math.min(SAFETY_POLL_MS, heartbeatMs) : pollMs);
        }
      } catch { send(frame("error", { error: "stream interrupted" })); }
      off?.(); wakeUp.fn?.();
      stop();
    },
    cancel() { stopped = true; wakeUp.fn?.(); },
  });
}

export interface InboxStreamDeps {
  /** The caller's inbox rows, read through the caller's scope. */
  rows: () => Promise<InboxRow[]>;
  signal: AbortSignal;
  /** Subscribes to inbox change notifications; `fn` is called for each one that can affect this caller. Returns the unsubscribe function. */
  wake?: (fn: () => void) => () => void;
  live?: () => boolean;
  pollMs?: number; heartbeatMs?: number; maxMs?: number; debounceMs?: number;
  now?: () => number;
}

/** Sends `rows` (the rows that are new or different since the last send, plus `order`, every current message id in display order) and `mode` when the
 *  change feed goes up or down. The first send is every row. A row missing from `order` has gone. */
export function inboxEventStream(d: InboxStreamDeps): ReadableStream<Uint8Array> {
  const pollMs = d.pollMs ?? 1000, heartbeatMs = d.heartbeatMs ?? 15_000, maxMs = d.maxMs ?? STREAM_MAX_MS, debounce = d.debounceMs ?? 40;
  const now = d.now ?? Date.now;
  let stopped = false; const wakeUp: { fn: (() => void) | null } = { fn: null };
  return new ReadableStream<Uint8Array>({
    async start(c) {
      const send = (s: string) => { if (!stopped) c.enqueue(enc.encode(s)); };
      const stop = () => { if (stopped) return; stopped = true; wakeUp.fn?.(); try { c.close(); } catch { /* already closed */ } };
      d.signal.addEventListener("abort", stop, { once: true });
      send("retry: 2000\n\n");
      const t0 = now(); let lastSend = now(); let mode: "live" | "polling" | null = null;
      const known = new Map<string, string>(); let first = true;
      let dirty = false;
      const off = d.wake?.(() => { dirty = true; wakeUp.fn?.(); });
      const nap = (ms: number) => new Promise<void>((res) => {
        if (stopped) { res(); return; }
        const t = setTimeout(done, ms);
        function done() { clearTimeout(t); wakeUp.fn = null; res(); }
        wakeUp.fn = done;
      });
      try {
        while (!stopped) {
          dirty = false;
          const m = d.live?.() ? "live" : "polling";
          if (m !== mode) { mode = m; send(frame("mode", { mode: m })); lastSend = now(); }
          const rows = await d.rows();
          const gone = [...known.keys()].filter((id) => !rows.some((r) => r.message_id === id)); for (const id of gone) known.delete(id);
          const changed = rows.filter((r) => { const j = JSON.stringify(r); if (known.get(r.message_id) === j) return false; known.set(r.message_id, j); return true; });
          if (changed.length || gone.length || first) { send(frame("rows", { rows: changed, order: rows.map((r) => r.message_id) })); lastSend = now(); first = false; }
          if (now() - t0 >= maxMs) break;
          if (now() - lastSend >= heartbeatMs) { send(": heartbeat\n\n"); lastSend = now(); }
          if (!dirty) await nap(d.live?.() ? Math.min(SAFETY_POLL_MS, heartbeatMs) : pollMs);
          if (dirty && !stopped) await new Promise((res) => setTimeout(res, debounce));
        }
      } catch { send(frame("error", { error: "stream interrupted" })); }
      off?.(); wakeUp.fn?.();
      stop();
    },
    cancel() { stopped = true; wakeUp.fn?.(); },
  });
}

/** Connection caps. Per IP is skipped when the client address is unknown (no trusted proxy), where it would cap everyone together. */
export class StreamCaps {
  private perIp = new Map<string, number>(); private total = 0;
  constructor(public maxPerIp: number, public maxGlobal: number) {}
  acquire(ip: string, perIpApplies = true): (() => void) | null {
    if (this.total >= this.maxGlobal) return null;
    if (perIpApplies && (this.perIp.get(ip) ?? 0) >= this.maxPerIp) return null;
    this.total++; if (perIpApplies) this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    let done = false;
    return () => { if (done) return; done = true; this.total--; if (perIpApplies) { const n = (this.perIp.get(ip) ?? 1) - 1; if (n <= 0) this.perIp.delete(ip); else this.perIp.set(ip, n); } };
  }
  get open() { return this.total; }
}
export const caps = new StreamCaps(4, 200);
