// Ordered, batched writes of a run's trace events.
export interface TraceInsert {
  seq: number; stage: string; model: string | null; tokens_in: number; tokens_out: number; cost_micro_usd: number; latency_ms: number; outcome: string; payload: unknown;
}

/** One statement for a whole batch: the scope is set in a CTE that the INSERT reads from, so row security sees it, and the batch becomes
 *  visible to readers all at once, never with a gap in `seq`. */
export const WRITE_TRACE = `WITH s AS (SELECT set_config('app.org_id', $1, true), set_config('app.resident_id', $2, true), set_config('app.view', '', true))
  INSERT INTO trace_events (id, organization_id, resident_id, run_id, seq, stage, model, tokens_in, tokens_out, cost_micro_usd, latency_ms, outcome, payload)
  SELECT gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, x.seq, x.stage, x.model, x.tokens_in, x.tokens_out, x.cost_micro_usd, x.latency_ms, x.outcome, x.payload
    FROM s, jsonb_to_recordset($4::jsonb) AS x(seq int, stage text, model text, tokens_in int, tokens_out int, cost_micro_usd bigint, latency_ms int, outcome text, payload jsonb)`;

/** Writes rows in the order added. A row added while a write is in flight joins the next write; when idle, a row is written at once.
 *  `drain` waits for everything added so far and throws the first write error, so a lost event fails the run instead of vanishing. */
export function createTraceWriter(write: (batch: TraceInsert[]) => Promise<void>) {
  let queue: TraceInsert[] = [];
  let active = false; // a flag, not the promise: a pump that ends without awaiting would otherwise be stored after it had already finished
  let running: Promise<void> = Promise.resolve();
  let failure: unknown;
  const pump = async () => {
    try {
      while (queue.length > 0 && failure === undefined) {
        const batch = queue;
        queue = [];
        try { await write(batch); } catch (e) { failure = e; }
      }
    } finally { active = false; }
  };
  return {
    add(row: TraceInsert) {
      queue.push(row);
      if (!active) { active = true; running = pump(); }
    },
    async drain() {
      while (active) await running;
      if (failure !== undefined) throw failure;
    },
  };
}
