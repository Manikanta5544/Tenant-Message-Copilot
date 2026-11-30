import { noteEvent } from "@/core/counters";
import { getEnv } from "@/core/env";
import { clientKey, fail } from "@/app/server/http";
import { cachedInbox } from "@/app/server/inbox";
import { caps, inboxEventStream } from "@/app/server/sse";
import { clearInboxCache } from "@/db/inbox-cache";
import { affectsVisitor, liveHub } from "@/db/live";
import { visitorHash } from "@/db/runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/inbox/events: the caller's inbox rows as they change. Scoped exactly like GET /api/inbox; shares the live-stream caps with run streams. */
export async function GET(req: Request) {
  try {
    const env = getEnv();
    caps.maxPerIp = env.SSE_MAX_PER_IP; caps.maxGlobal = env.SSE_MAX_GLOBAL;
    const { ip, net } = clientKey(req);
    const release = caps.acquire(net ?? ip, (net ?? ip) !== "untrusted");
    if (!release) {
      noteEvent("stream_cap");
      return Response.json({ error: "too many live streams; the page falls back to polling", code: "stream_cap" }, { status: 429, headers: { "retry-after": "5" } });
    }
    const visitor = visitorHash(ip);
    const stream = inboxEventStream({
      rows: () => cachedInbox(visitor),
      // A change made by another instance does not clear this process's cache, so the notification does. A change owned by another visitor cannot alter
      // this caller's rows, so it is skipped: one visitor's activity costs the other open streams nothing.
      wake: (fn) => {
        const off = liveHub.subscribe("tmc_inbox", null, (payload) => { if (affectsVisitor(payload, visitor)) { clearInboxCache(); fn(); } });
        // The stream also tells the page when the change feed goes up or down, so the indicator is not a poll interval behind.
        const offState = liveHub.onState(fn);
        return () => { off(); offState(); };
      },
      live: () => liveHub.state() === "live",
      signal: req.signal,
    });
    const reader = stream.getReader();
    const out = new ReadableStream<Uint8Array>({
      async pull(c) { const { done, value } = await reader.read(); if (done) { release(); c.close(); } else c.enqueue(value); },
      cancel() { release(); return reader.cancel(); },
    });
    return new Response(out, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } });
  } catch (e) { return fail(e, req); }
}
