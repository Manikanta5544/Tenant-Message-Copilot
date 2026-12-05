import type { InboxRow } from "./types";

export type FeedState = "connecting" | "live" | "reconnecting" | "polling";
export interface RowsEvent { rows: InboxRow[]; order: string[] }

const same = (a: InboxRow, b: InboxRow) => JSON.stringify(a) === JSON.stringify(b);

/** Applies a rows event to the current list. A row that did not change keeps its object, so memoised rows do not re-render; rows are placed in
 *  the server's order and a row that is not listed has gone. */
export function mergeRows(prev: InboxRow[], ev: RowsEvent): InboxRow[] {
  const byId = new Map(prev.map((r) => [r.message_id, r]));
  for (const r of ev.rows) { const old = byId.get(r.message_id); byId.set(r.message_id, old && same(old, r) ? old : r); }
  const next = ev.order.flatMap((id) => { const r = byId.get(id); return r ? [r] : []; });
  return next.length === prev.length && next.every((r, i) => r === prev[i]) ? prev : next;
}

const ROUTE_NOTE: Record<string, string> = { draft_ready: "draft ready", needs_review: "needs your review", escalate_only: "needs you" };

/** Short, polite announcements for rows that are new or whose route changed. At most three are spelled out. */
export function describeChanges(prev: InboxRow[], next: InboxRow[]): string[] {
  const before = new Map(prev.map((r) => [r.message_id, r]));
  const notes: string[] = [];
  for (const r of next) {
    const old = before.get(r.message_id);
    if (!old) notes.push(`New message from ${r.resident_name}, unit ${r.unit}`);
    else if (r.run?.route && r.run.route !== old.run?.route && r.run.status !== "running" && ROUTE_NOTE[r.run.route]) notes.push(`${r.resident_name}, unit ${r.unit}: ${ROUTE_NOTE[r.run.route]}`);
  }
  return notes.length > 3 ? [...notes.slice(0, 3), `and ${notes.length - 3} more updates`] : notes;
}

const POLL_MS = 3000, RETRY_STREAM_MS = 30_000, RECONNECT_GRACE_MS = 1500;

/** Keeps the inbox current: a live stream when the server offers one, conditional polling when it does not (stream cap reached, blocked by a proxy).
 *  Returns a function that closes everything. */
export function watchInbox(h: { onRows: (e: RowsEvent) => void; onState: (s: FeedState) => void }): () => void {
  let es: EventSource | null = null, poll: ReturnType<typeof setInterval> | null = null, retry: ReturnType<typeof setTimeout> | null = null, closed = false;
  let serverMode: "live" | "polling" = "live"; let blip: ReturnType<typeof setTimeout> | null = null;
  const clearBlip = () => { if (blip) { clearTimeout(blip); blip = null; } };

  const stopPolling = () => { if (poll) { clearInterval(poll); poll = null; } if (retry) { clearTimeout(retry); retry = null; } };
  const pollOnce = async () => {
    try {
      const r = await fetch("/api/inbox", { cache: "no-cache" });
      if (!r.ok || closed) return;
      const j = (await r.json()) as { messages?: InboxRow[] };
      if (Array.isArray(j.messages) && !closed) h.onRows({ rows: j.messages, order: j.messages.map((m) => m.message_id) });
    } catch { /* offline: the next tick tries again */ }
  };
  const fallBack = () => {
    es?.close(); es = null;
    if (closed || poll) return;
    h.onState("polling");
    void pollOnce(); poll = setInterval(() => void pollOnce(), POLL_MS);
    retry = setTimeout(() => { stopPolling(); open(); }, RETRY_STREAM_MS);
  };
  const open = () => {
    if (closed || typeof EventSource === "undefined") { fallBack(); return; }
    h.onState("connecting");
    const src = new EventSource("/api/inbox/events"); es = src;
    src.addEventListener("mode", (e) => { serverMode = (JSON.parse((e as MessageEvent<string>).data) as { mode: "live" | "polling" }).mode; h.onState(serverMode === "live" ? "live" : "polling"); });
    src.addEventListener("rows", (e) => { h.onRows(JSON.parse((e as MessageEvent<string>).data) as RowsEvent); });
    src.onopen = () => { clearBlip(); h.onState(serverMode === "live" ? "live" : "polling"); };
    // CLOSED means the server refused (stream cap) or the response was not a stream; the browser does not retry then. CONNECTING means it will.
    // A stream is closed on purpose shortly before the platform's function limit and the browser reopens it at once, so "reconnecting" is shown only when that takes longer than this.
    src.onerror = () => { if (src.readyState === EventSource.CLOSED) { clearBlip(); fallBack(); } else if (!blip) blip = setTimeout(() => { blip = null; h.onState("reconnecting"); }, RECONNECT_GRACE_MS); };
  };
  open();
  return () => { closed = true; clearBlip(); es?.close(); es = null; stopPolling(); };
}
