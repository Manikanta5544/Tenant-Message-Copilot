// One shared change feed per instance: a single dedicated Postgres connection runs LISTEN, and notifications fan out in process to whoever is
// subscribed. Many open streams therefore cost one database connection and no per-stream polling. Notifications carry identifiers only
// (see migration 0013); subscribers read the data through their own scope. A pooled endpoint (PgBouncer transaction mode) cannot hold a LISTEN,
// so there the hub reports "polling" and callers keep their own timers.
import pg from "pg";
import { getEnv } from "../core/env";
import { pgConfig } from "./tls.mjs";
import { appUrl } from "./client";

export type LiveChannel = "tmc_run" | "tmc_inbox";
export type LiveState = "live" | "connecting" | "polling";
/** Why the feed is in its state. `lost`, `unavailable` and `misconfigured` are the unexpected ones; the rest are normal operation. */
export type FeedReason = "connected" | "connecting" | "idle" | "pooled" | "misconfigured" | "lost" | "unavailable" | "retry_failed";
export interface FeedEvent { state: LiveState; reason: FeedReason; reconnects: number }
const UNEXPECTED = new Set<FeedReason>(["lost", "unavailable", "misconfigured"]);
/** Log level for a feed transition: warn only when a listener that should work does not, and once per outage (retries inside it are info). `null`: not logged. */
export const feedLogLevel = (reason: FeedReason): "info" | "warn" | null => (reason === "connecting" ? null : UNEXPECTED.has(reason) ? "warn" : "info");
type Handler = (payload: string) => void;
export interface ListenClient {
  query(sql: string): Promise<unknown>;
  connect(): Promise<unknown>;
  end(): Promise<void>;
  on(event: "notification" | "error" | "end", cb: (arg: never) => void): unknown;
  removeAllListeners(): unknown;
}
const MIN_RETRY_MS = 1000, MAX_RETRY_MS = 30_000;

/** A pooled endpoint multiplexes statements over shared server connections, so session state such as LISTEN does not survive. */
export const supportsListen = (url: string) => !new URL(url).hostname.split(".")[0]!.endsWith("-pooler");

/** An inbox notification is `<id>:<owning visitor hash>`, the owner empty for shared data. It can change this visitor's rows only if shared or theirs. */
export const affectsVisitor = (payload: string, visitor: string): boolean => { const owner = payload.split(":")[1] ?? ""; return owner === "" || owner === visitor; };

export class LiveHub {
  private subs = new Map<string, Set<Handler>>();
  private count = 0;
  private client: ListenClient | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private gen = 0;
  private lastNotifyAt = 0;
  private reconnects = 0;
  private current: LiveState = "polling";
  private onChange = new Set<(s: LiveState) => void>();
  private events = new Set<(e: FeedEvent) => void>();
  private gapWarned = false;
  private reason: FeedReason = "idle";

  constructor(private readonly url: () => string, private readonly make: (url: string) => ListenClient = (u) => new pg.Client(pgConfig(u, u === getEnv().DATABASE_URL_LISTEN ? "DATABASE_URL_LISTEN" : "DATABASE_URL_APP", { keepAlive: true })) as unknown as ListenClient, private readonly now = Date.now) {}

  /** `key` selects one run or message; null receives every notification on the channel. Returns the unsubscribe function. */
  subscribe(channel: LiveChannel, key: string | null, fn: Handler): () => void {
    const id = `${channel}|${key ?? ""}`;
    let set = this.subs.get(id);
    if (!set) this.subs.set(id, (set = new Set()));
    set.add(fn); this.count++;
    if (this.count === 1) this.start();
    let done = false;
    return () => {
      if (done) return; done = true;
      set.delete(fn); this.count--;
      if (!set.size) this.subs.delete(id);
      if (this.count === 0) void this.stop();
    };
  }

  state(): LiveState { return this.current; }
  onState(fn: (s: LiveState) => void) { this.onChange.add(fn); return () => { this.onChange.delete(fn); }; }
  onEvent(fn: (e: FeedEvent) => void) { this.events.add(fn); return () => { this.events.delete(fn); }; }
  /** "idle" while nobody is subscribed, when the connection is deliberately closed. */
  health() { return { state: this.count === 0 ? "idle" : this.current, subscribers: this.count, reconnects: this.reconnects, last_notify_s_ago: this.lastNotifyAt ? Math.round((this.now() - this.lastNotifyAt) / 1000) : null }; }

  private set(s: LiveState, reason: FeedReason) {
    if (s === this.current && reason === this.reason) return;
    const changed = s !== this.current;
    this.current = s; this.reason = reason;
    if (changed) for (const f of this.onChange) f(s);
    const e = { state: s, reason, reconnects: this.reconnects };
    for (const f of this.events) f(e);
  }

  private start() {
    let url: string;
    try { url = this.url(); } catch { this.set("polling", "misconfigured"); return; }
    if (!supportsListen(url)) { this.set("polling", "pooled"); return; }
    this.set("connecting", "connecting");
    void this.open(url, ++this.gen);
  }

  private async open(url: string, gen: number) {
    const c = this.make(url);
    this.client = c;
    const lost = () => { if (gen === this.gen && this.client === c) this.retry(url, c); };
    c.on("error", lost); c.on("end", lost);
    c.on("notification", (m: { channel: string; payload?: string }) => { if (gen === this.gen) this.dispatch(m.channel, m.payload ?? ""); });
    try {
      await c.connect();
      await c.query("LISTEN tmc_run; LISTEN tmc_inbox");
      if (gen !== this.gen) { await this.dispose(c); return; }
      const regained = this.reconnects > 0;
      this.attempt = 0; this.gapWarned = false; this.set("live", "connected");
      if (regained) this.resync();
    } catch { lost(); }
  }

  private retry(url: string, c: ListenClient) {
    void this.dispose(c);
    this.client = null; this.reconnects++;
    const reason: FeedReason = this.current === "live" ? "lost" : this.gapWarned ? "retry_failed" : "unavailable";
    this.gapWarned = true;
    this.set("polling", reason);
    if (this.count === 0) return;
    const gen = this.gen;
    const wait = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** this.attempt++);
    this.timer = setTimeout(() => { this.timer = null; if (gen === this.gen && this.count > 0) { this.set("connecting", "connecting"); void this.open(url, gen); } }, wait);
    this.timer.unref?.();
  }

  private async dispose(c: ListenClient) {
    c.removeAllListeners(); c.on("error", () => {});
    try { await c.end(); } catch { /* already closed */ }
  }

  private async stop() {
    this.gen++;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const c = this.client; this.client = null; this.attempt = 0; this.gapWarned = false;
    // A deployment that cannot listen stays "pooled" (or "misconfigured") rather than flapping to "idle" with every page that opens and closes.
    this.set("polling", this.reason === "pooled" || this.reason === "misconfigured" ? this.reason : "idle");
    if (c) await this.dispose(c);
  }

  /** Notifications sent while the connection was down are gone, so every subscriber is told to read once more. */
  private resync() {
    for (const [id, set] of this.subs) {
      const key = id.split("|")[1] ?? "";
      for (const f of set) { try { f(`${key}:`); } catch { /* one subscriber's failure must not stop the others */ } }
    }
  }

  private dispatch(channel: string, payload: string) {
    this.lastNotifyAt = this.now();
    const key = payload.split(":")[0] ?? "";
    for (const id of [`${channel}|${key}`, `${channel}|`]) for (const f of this.subs.get(id) ?? []) { try { f(payload); } catch { /* one subscriber's failure must not stop the others */ } }
  }
}

export const liveHub = new LiveHub(() => getEnv().DATABASE_URL_LISTEN ?? appUrl());
liveHub.onEvent((e) => { const level = feedLogLevel(e.reason); if (level) console.log(JSON.stringify({ level, msg: "change feed", state: e.state, reason: e.reason, reconnects: e.reconnects, ts: new Date().toISOString() })); });
