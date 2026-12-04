import { getEnv } from "@/core/env";
// Run service: messages, runs and trace events. Reads for the manager inbox use the read-only inbox
// view scope; every write, and every pipeline query, uses the strict organisation + resident scope
// taken from the stored message row, never from the request or the model.
import { createHash, randomUUID } from "node:crypto";
import { budgetDay, dailyBudgetMicroUsd, demoAsOf, maxMessagesPerHour, maxRunsPerDay, maxRunsPerHour, maxRunsPerIpPerDay, maxRunsPerIpPerHour, maxRunsPerVisitorPerDay, secondsToUtcMidnight } from "@/core/config";
import { logRun, visitorPrefix } from "@/core/log";
import { reasonText } from "@/core/reasons";
import { redact } from "@/core/redact";
import { runPipeline, type PipelineOutput, type TraceEvent } from "@/core/pipeline";
import type { LLMProvider } from "@/core/provider";
import type { Language } from "@/core/types";
import { dbBudget } from "./budget";
import { clearInboxCache } from "./inbox-cache";
import { appUrl, queryOnce, withScope } from "./client";
import { DEMO_ORG_ID } from "./ids";
import type { ReviewRow } from "./review";
import { makeScopedStore } from "./store";
import { createTraceWriter, WRITE_TRACE } from "./trace-writer";

export const MAX_MESSAGE_CHARS = 1000;
const STALE_RUN_SECONDS = 90;

export interface InboxRow {
  message_id: string; text: string; created_at: string; scenario_label: string | null; source: "seeded" | "live";
  resident_id: string; resident_name: string; unit: string; preferred_language: Language;
  run: null | { id: string; intent: string | null; urgency: string | null; language: string | null; route: string | null; status: string; mode: string; reason: string | null };
}

/** Seeded scenarios plus the caller's own live messages; other visitors' messages are never shown.
 *  Per message, the run shown is the caller's own latest, else the shared baseline run (decision D3). */
export async function listInbox(visitor: string | null = null): Promise<InboxRow[]> {
  return withScope(appUrl(), { orgId: DEMO_ORG_ID, view: "inbox" }, async (db) => {
    const r = await db.query(`
      SELECT m.id AS message_id, m.text, m.created_at, m.scenario_label, m.source, r.id AS resident_id, r.name AS resident_name, r.unit, r.preferred_language,
             lr.id AS run_id, lr.intent, lr.urgency, lr.language, lr.route, lr.status, lr.mode, lr.route_reasons->>0 AS reason_code
        FROM messages m JOIN residents r ON r.id = m.resident_id
        -- D3: the visitor's own latest run if one exists, otherwise the shared baseline (visitor_hash IS NULL). A visitor's run never alters what others see.
        LEFT JOIN LATERAL (SELECT * FROM runs WHERE message_id = m.id AND (visitor_hash = $1 OR visitor_hash IS NULL)
                            ORDER BY (visitor_hash IS NULL), created_at DESC LIMIT 1) lr ON true
       WHERE m.source = 'seeded' OR (m.visitor_hash IS NOT NULL AND m.visitor_hash = $1)
       ORDER BY (m.scenario_label IS NULL), m.scenario_label, m.created_at DESC`, [visitor]);
    return r.rows.map((x) => ({
      message_id: x.message_id, text: x.text, created_at: new Date(x.created_at).toISOString(), scenario_label: x.scenario_label, source: x.source,
      resident_id: x.resident_id, resident_name: x.resident_name, unit: x.unit, preferred_language: x.preferred_language,
      run: x.run_id ? { id: x.run_id, intent: x.intent, urgency: x.urgency, language: x.language, route: x.route, status: x.status, mode: x.mode, reason: x.reason_code ? reasonText(x.reason_code, { intent: x.intent }) : null } : null,
    }));
  });
}

export async function listResidents(): Promise<{ id: string; name: string; unit: string; preferred_language: Language }[]> {
  return withScope(appUrl(), { orgId: DEMO_ORG_ID, view: "inbox" }, async (db) =>
    (await db.query(`SELECT id, name, unit, preferred_language FROM residents ORDER BY unit`)).rows);
}

/** A custom message: the resident is chosen from the seeded list; the database rejects anything outside the fixed organisation.
 *  The per-visitor hourly cap is checked under an advisory lock, so concurrent posts cannot slip past it. */
export async function createMessage(residentId: string, text: string, visitor: string | null = null): Promise<string> {
  const id = randomUUID();
  await withScope(appUrl(), { orgId: DEMO_ORG_ID, residentId, view: "inbox" }, async (db) => {
    const ok = await db.query(`SELECT 1 FROM residents WHERE id = $1`, [residentId]);
    if (ok.rowCount !== 1) throw new HttpError(404, "unknown resident");
    if (visitor) {
      await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`msg:${visitor}`]);
      const n = Number((await db.query(`SELECT count(*)::int AS n FROM messages WHERE visitor_hash = $1 AND created_at > now() - interval '60 minutes'`, [visitor])).rows[0]!.n);
      if (n >= maxMessagesPerHour()) throw new HttpError(429, "message limit reached for this demo", { retry_after_s: Math.min(86_400, Math.max(1, Number((await db.query(`SELECT CEIL(EXTRACT(EPOCH FROM (min(created_at) + interval '60 minutes' - now())))::int AS s FROM messages WHERE visitor_hash = $1 AND created_at > now() - interval '60 minutes'`, [visitor])).rows[0]?.s ?? 3600))) });
    }
    await db.query(`INSERT INTO messages (id, organization_id, resident_id, text, source, visitor_hash) VALUES ($1, $2, $3, $4, 'live', $5)`, [id, DEMO_ORG_ID, residentId, text, visitor]);
  });
  clearInboxCache();
  return id;
}

export class HttpError extends Error { constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); } }

/** IP only: the User-Agent is attacker-controlled, so hashing it would let anyone dodge the limit by changing it. */
/** Salted hash of the client address a trusted proxy reported (the per-network ceiling key). Never the raw address. */
export const netHash = (addr: string) => createHash("sha256").update(`${getEnv().VISITOR_SALT ?? "demo"}|net|${addr}`).digest("hex").slice(0, 32);
export const visitorHash = (ip: string) => createHash("sha256").update(`${getEnv().VISITOR_SALT ?? "demo"}|${ip}`).digest("hex").slice(0, 32);

export async function recentRunCount(hash: string, windowMinutes: number): Promise<number> {
  return withScope(appUrl(), { orgId: DEMO_ORG_ID, view: "inbox" }, async (db) =>
    Number((await db.query(`SELECT count(*)::int AS n FROM runs WHERE visitor_hash = $1 AND created_at > now() - ($2 || ' minutes')::interval`, [hash, String(windowMinutes)])).rows[0]!.n));
}

export interface RunView {
  id: string; message_id: string; message_text: string; resident: { name: string; unit: string; preferred_language: Language };
  prompt_version: string; mode: string; intent: string | null; urgency: string | null; language: string | null; route: string | null; route_reasons: string[];
  segments: unknown[]; facts: unknown[]; verification: unknown[]; flags: string[]; status: string; created_at: string; finished_at: string | null;
  banner: "budget_exhausted" | "provider_failed" | null;
}
export interface TraceRow { seq: number; stage: string; model: string | null; tokens_in: number; tokens_out: number; cost_micro_usd: number; latency_ms: number; outcome: string; payload: unknown; created_at: string }

type TraceDbRow = { seq: number; stage: string; model: string | null; tokens_in: number; tokens_out: number; cost: string | number; latency_ms: number; outcome: string; payload: unknown; created_at: string | Date };
type RunRow = Record<string, unknown> & { id: string; message_id: string; resident_id: string; message_text: string; name: string; unit: string; preferred_language: Language; prompt_version: string; mode: string; intent: string | null; urgency: string | null; language: string | null; route: string | null; status: string; created_at: string | Date; finished_at: string | Date | null; flags: string[] | null; route_reasons: string[] | null; segments: RunView["segments"] | null; facts: RunView["facts"] | null; verification: RunView["verification"] | null };
const toTraceRow = (t: TraceDbRow): TraceRow => ({ seq: t.seq, stage: t.stage, model: t.model, tokens_in: t.tokens_in, tokens_out: t.tokens_out, cost_micro_usd: Number(t.cost), latency_ms: t.latency_ms, outcome: t.outcome, payload: redact(t.payload), created_at: new Date(t.created_at).toISOString() });
export const toReviewRow = (r: ReviewRow): ReviewRow => ({ id: r.id, run_id: r.run_id, action: r.action, edited_text: r.edited_text, created_at: new Date(r.created_at).toISOString() });
function toView(x: RunRow): RunView {
  const flags: string[] = x.flags ?? [];
  return {
    id: x.id, message_id: x.message_id, message_text: x.message_text, resident: { name: x.name, unit: x.unit, preferred_language: x.preferred_language },
    prompt_version: x.prompt_version, mode: x.mode, intent: x.intent, urgency: x.urgency, language: x.language, route: x.route, route_reasons: x.route_reasons ?? [],
    segments: x.segments ?? [], facts: x.facts ?? [], verification: x.verification ?? [], flags, status: x.status,
    created_at: new Date(x.created_at).toISOString(), finished_at: x.finished_at ? new Date(x.finished_at).toISOString() : null,
    banner: flags.includes("budget_exhausted") ? "budget_exhausted" : flags.includes("provider_failed") ? "provider_failed" : null,
  };
}
const RUN_COLUMNS = `r.*, m.text AS message_text, s.name, s.unit, s.preferred_language`;
const RUN_FROM = `FROM runs r JOIN messages m ON m.id = r.message_id JOIN residents s ON s.id = r.resident_id`;
const TRACE_JSON = `COALESCE((SELECT json_agg(x ORDER BY x.seq) FROM (SELECT seq, stage, model, tokens_in, tokens_out, cost_micro_usd::text AS cost, latency_ms, outcome, payload, created_at
                          FROM trace_events WHERE run_id = r.id ORDER BY seq) x), '[]'::json)`;

/** The caller's own review rows for the run's message, counted and listed in the same statement as the run. review_actions is readable only under the
 *  strict resident scope while the run is read under the inbox view, so the resident is switched in a LATERAL step that the review subquery
 *  depends on: the planner must run it first, so row-level security sees the resident and the rows come out. */
const REVIEWS_LATERAL = `
  CROSS JOIN LATERAL (SELECT set_config('app.resident_id', r.resident_id::text, true) AS scoped) sc
  CROSS JOIN LATERAL (SELECT count(*)::int AS n,
          COALESCE(json_agg(json_build_object('id', ra.id, 'run_id', ra.run_id, 'action', ra.action, 'edited_text', ra.edited_text, 'created_at', ra.created_at) ORDER BY ra.created_at, ra.id), '[]'::json) AS rows
        FROM review_actions ra JOIN runs q ON q.id = ra.run_id
       WHERE q.message_id = r.message_id AND ra.visitor_hash = $2 AND sc.scoped IS NOT NULL) rv`;

const versionToken = (runId: string, x: { status: string; fin: string | null; n: number; rev: number }) => `${runId}.${x.status}.${x.fin ?? "-"}.${x.n}.${x.rev}`;
const isStale = (status: string, ageS: number) => status === "running" && ageS > STALE_RUN_SECONDS;

/** A cheap version token for conditional GETs: one small query, no run body. It changes when the run's status, its trace or the caller's reviews change. */
export async function runVersion(runId: string, visitor: string | null): Promise<{ token: string; stale: boolean } | null> {
  return withScope(appUrl(), { orgId: DEMO_ORG_ID, view: "inbox" }, async (db) => {
    const r = await db.query(
      `SELECT r.status, extract(epoch FROM r.finished_at)::text AS fin, extract(epoch FROM (now() - r.created_at)) AS age_s,
              (SELECT count(*) FROM trace_events t WHERE t.run_id = r.id)::int AS n, rv.n AS rev
         FROM runs r ${REVIEWS_LATERAL} WHERE r.id = $1`, [runId, visitor]);
    const x = r.rows[0] as { status: string; fin: string | null; age_s: number; n: number; rev: number } | undefined;
    return x ? { token: versionToken(runId, x), stale: isStale(x.status, x.age_s) } : null;
  });
}

export interface RunSnapshot { run: RunView; trace: TraceRow[]; reviews: ReviewRow[]; version: { token: string; stale: boolean } }

/** The run, its trace, the caller's reviews and the version token, read in one statement and one transaction. */
export async function getRun(runId: string, visitor: string | null = null): Promise<RunSnapshot | null> {
  const url = appUrl();
  const found = await withScope(url, { orgId: DEMO_ORG_ID, view: "inbox" }, async (db) => {
    const r = await db.query(
      `SELECT ${RUN_COLUMNS}, ${TRACE_JSON} AS trace_json, rv.n AS rev, rv.rows AS review_rows, extract(epoch FROM r.finished_at)::text AS fin, extract(epoch FROM (now() - r.created_at)) AS age_s
         ${RUN_FROM} ${REVIEWS_LATERAL} WHERE r.id = $1`, [runId, visitor]);
    return r.rows[0] as (RunRow & { trace_json: TraceDbRow[]; rev: number; review_rows: ReviewRow[]; fin: string | null; age_s: number }) | undefined;
  });
  if (!found) return null;
  let row: RunRow = found;
  let stale = isStale(found.status, found.age_s);
  // An unfinished run past its timeout is marked failed on the next read (the function may have been cut).
  if (stale) {
    await withScope(url, { orgId: DEMO_ORG_ID, residentId: row.resident_id }, (db) =>
      db.query(`UPDATE runs SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'running'`, [runId]));
    clearInboxCache();
    row = { ...row, status: "failed" };
  }
  return {
    run: toView(row),
    trace: found.trace_json.map(toTraceRow),
    reviews: found.review_rows.map(toReviewRow),
    version: { token: versionToken(runId, { status: found.status, fin: found.fin, n: found.trace_json.length, rev: found.rev }), stale },
  };
}

/** One cheap query for the live stream: the run's status plus the trace rows after `afterSeq`. Same scope as getRun. */
export async function pollRun(runId: string, afterSeq: number): Promise<{ status: string; age_s: number; events: TraceRow[] } | null> {
  return withScope(appUrl(), { orgId: DEMO_ORG_ID, view: "inbox" }, async (db) => {
    const r = await db.query(
      `SELECT r.status, extract(epoch FROM (now() - r.created_at))::float AS age_s,
              COALESCE((SELECT json_agg(x ORDER BY x.seq) FROM (SELECT seq, stage, model, tokens_in, tokens_out, cost_micro_usd::text AS cost, latency_ms, outcome, payload, created_at
                          FROM trace_events WHERE run_id = r.id AND seq > $2 ORDER BY seq) x), '[]'::json) AS ev
         FROM runs r WHERE r.id = $1`, [runId, afterSeq]);
    const x = r.rows[0] as { status: string; age_s: number; ev: TraceDbRow[] } | undefined;
    if (!x) return null;
    return { status: x.status, age_s: x.age_s, events: x.ev.map(toTraceRow) };
  });
}

export interface RunHandle {
  runId: string; created: boolean;
  /** Present only when this call created the run; executes the pipeline and persists every step. */
  execute: (() => Promise<void>) | null;
}

/** A 'running' row older than this belongs to a dead process (maxDuration is 60 s). */
const STALE_RUN_S = 120;

interface CreatedRun { run_id: string; created: boolean; message_id: string; resident_id: string; message_text: string; unit: string; preferred_language: Language }

/** Maps the SQLSTATEs raised by create_run (see migration 0011) to the HTTP errors the routes return. */
function createRunError(e: unknown): unknown {
  const { code, detail, message } = e as { code?: string; detail?: string; message?: string };
  if (code === "P0404") return new HttpError(404, "message not found");
  if (code === "P0409") return new HttpError(409, "idempotency key already used for a different message");
  if (code === "P0429") {
    const wait = Number(detail);
    return new HttpError(429, message ?? "rate limit reached", { retry_after_s: wait > 0 ? wait : secondsToUtcMidnight() });
  }
  return e;
}

/** Creates the run (or returns the existing one for this idempotency key) in ONE database round trip: create_run checks the limits, takes
 *  the single-flight slot, inserts and reserves the daily slot in one transaction, so a rejected run leaves no row and no used slot. */
export async function createRun(a: { messageId: string; idempotencyKey: string; provider: LLMProvider; visitor: string | null; net?: string | null }): Promise<RunHandle> {
  const url = appUrl();
  const asOf = demoAsOf();
  const runId = randomUUID();
  let row: CreatedRun;
  try {
    row = (await queryOnce<CreatedRun>(url,
      `SELECT * FROM create_run($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [DEMO_ORG_ID, a.messageId, runId, a.idempotencyKey, a.visitor, a.net ?? null, (await import("@/core/provider")).PROMPT_VERSION, a.provider.label, budgetDay(),
       dailyBudgetMicroUsd(), maxRunsPerDay(), maxRunsPerHour(), maxRunsPerVisitorPerDay(), maxRunsPerIpPerHour(), maxRunsPerIpPerDay(), STALE_RUN_S])).rows[0]!;
  } catch (e) { throw createRunError(e); }
  if (!row.created) return { runId: row.run_id, created: false, execute: null };
  clearInboxCache();
  const msg = { id: row.message_id, text: row.message_text, resident_id: row.resident_id, unit: row.unit, preferred_language: row.preferred_language };
  const scope = { orgId: DEMO_ORG_ID, residentId: row.resident_id };
  return { runId, created: true, execute: () => executeRun({ runId, msg, scope, asOf, provider: a.provider, visitor: a.visitor }) };
}

async function executeRun(c: { runId: string; msg: { id: string; text: string; resident_id: string; unit: string; preferred_language: Language }; scope: { orgId: string; residentId: string }; asOf: string; provider: LLMProvider; visitor: string | null }): Promise<void> {
  const url = appUrl();
  const { runId, msg, scope, asOf } = c;
  let seq = 0;
  const stages: Record<string, number> = {}; let tin = 0, tout = 0, cost = 0;
  // Events are written in order, and those that arrive while a write is in flight go out together in one statement, so a stage that
  // finishes quickly costs no extra round trip while a live viewer still sees each event within one write of it happening.
  const trace = createTraceWriter((batch) => queryOnce(url, WRITE_TRACE, [scope.orgId, scope.residentId, runId, JSON.stringify(batch)]).then(() => undefined));
  const emit = async (e: TraceEvent) => {
    stages[e.stage] = Math.round((stages[e.stage] ?? 0) + (e.latency_ms ?? 0)); tin += e.tokens_in ?? 0; tout += e.tokens_out ?? 0; cost += e.cost_micro_usd ?? 0;
    trace.add({ seq: ++seq, stage: e.stage, model: e.model ?? null, tokens_in: e.tokens_in ?? 0, tokens_out: e.tokens_out ?? 0, cost_micro_usd: e.cost_micro_usd ?? 0, latency_ms: Math.round(e.latency_ms ?? 0), outcome: e.outcome, payload: e.payload ?? {} });
  };

  let out: PipelineOutput | null = null;
  try {
    out = await runPipeline(
      { provider: c.provider, store: makeScopedStore(url, scope), budget: dbBudget(url, DEMO_ORG_ID, budgetDay(), dailyBudgetMicroUsd()), emit, now: () => performance.now() },
      { message: msg.text, residentId: msg.resident_id, ownUnit: msg.unit, preferredLanguage: msg.preferred_language, asOf });
    const o = out;
    await trace.drain();
    await queryOnce(url, `SELECT finish_run($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [scope.orgId, scope.residentId, runId, o.mode, o.intent, o.urgency, o.language, o.route, JSON.stringify(o.reasons), JSON.stringify(o.rendered), JSON.stringify(o.bundle.facts), JSON.stringify(o.verification), JSON.stringify(o.flags)]);
    clearInboxCache();
    logRun({ run_id: runId, route: o.route, outcome: "completed", mode: o.mode, stage_latency_ms: stages, tokens_in: tin, tokens_out: tout, cost_micro_usd: cost, visitor: visitorPrefix(c.visitor) });
  } catch (e) {
    logRun({ run_id: runId, route: null, outcome: "failed", mode: null, stage_latency_ms: stages, tokens_in: tin, tokens_out: tout, cost_micro_usd: cost, visitor: visitorPrefix(c.visitor), error: e instanceof Error ? e.name : "error" });
    await trace.drain().catch(() => {});
    await withScope(url, scope, (db) => db.query(`UPDATE runs SET status='failed', finished_at=now() WHERE id=$1`, [runId])).catch(() => {});
    clearInboxCache();
    throw e;
  }
}

/** Create and run to completion (tests, scripts). The HTTP route uses createRun and finishes the pipeline after responding. */
export async function startRun(a: { messageId: string; idempotencyKey: string; provider: LLMProvider; visitor: string | null }): Promise<{ runId: string; created: boolean }> {
  const h = await createRun(a);
  if (h.execute) await h.execute();
  return { runId: h.runId, created: h.created };
}

export async function latestEvalRuns(limit = 5) {
  return withScope(appUrl(), { orgId: DEMO_ORG_ID }, async (db) =>
    (await db.query(`SELECT id, prompt_version, git_commit, mode, summary, results, created_at FROM eval_runs ORDER BY created_at DESC LIMIT $1`, [limit])).rows.map((x) => ({
      id: x.id, prompt_version: x.prompt_version, git_commit: x.git_commit, mode: x.mode, summary: x.summary, results: x.results, created_at: new Date(x.created_at).toISOString() })));
}
