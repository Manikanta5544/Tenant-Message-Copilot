// Shared set-up for end-to-end files that act as their own visitor. A visitor is a fresh browser context with a fresh cookie and, when the server
// trusts a proxy header, a fresh address, so nothing a previous run (or another file) did to the shared inbox can change what this one sees.
import { randomUUID } from "node:crypto";

export const randomAddress = () => `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

export async function newVisitor(browser, options = {}) {
  return browser.newContext({ ...options, extraHTTPHeaders: { ...(options.extraHTTPHeaders ?? {}), "x-forwarded-for": randomAddress() } });
}

const reviewable = (m) => !!m.run && m.run.route && m.run.route !== "escalate_only" && m.run.mode !== "fallback";

/**
 * Messages for which this visitor has a finished run with a draft to review. Runs that are missing or are not reviewable (replaced by a fallback,
 * or still running) are created through the API as this visitor, one message at a time, until `count` are available.
 * Returns { messages, missing }: `missing` names the precondition when fewer than `count` could be made, and is null otherwise.
 */
export async function reviewableMessages(ctx, BASE, count) {
  const read = async () => (await (await ctx.request.get(`${BASE}/api/inbox`)).json()).messages;
  let messages = await read();
  const ready = messages.filter(reviewable);
  for (const m of messages) {
    if (ready.length >= count) break;
    if (reviewable(m)) continue;
    const res = await ctx.request.post(`${BASE}/api/runs`, { data: { message_id: m.message_id, idempotency_key: randomUUID() } });
    if (!res.ok()) continue;
    const { run_id: runId } = await res.json();
    for (let i = 0; i < 60; i++) {
      const view = await (await ctx.request.get(`${BASE}/api/runs/${runId}`)).json();
      if (view.run?.status !== "running") break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  messages = await read();
  const found = messages.filter(reviewable).slice(0, count);
  return {
    messages: found,
    missing: found.length >= count ? null : `${count} messages with a reviewable draft (the server returned ${found.length}; run it with PROVIDER_MODE=mock, or replay with a committed recording, so that new runs produce drafts)`,
  };
}
