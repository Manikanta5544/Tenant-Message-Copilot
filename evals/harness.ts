// Runs one message through the real pipeline against the database as the restricted runtime role.
// The owner connection is used only to look up the sending resident by unit (test and eval setup).
import pg from "pg";
import { runPipeline, type BudgetPort, type PipelineOutput, type TraceEvent } from "@/core/pipeline";
import type { LLMProvider } from "@/core/provider";
import type { Language } from "@/core/types";
import { makeScopedStore } from "@/db/store";
import { ORG_A, ORG_B } from "@/db/ids";
import { pgConfig } from "../db/tls.mjs";

export interface Resident { id: string; unit: string; name: string; language: Language; org: string }
const orgId = (o: "A" | "B") => (o === "A" ? ORG_A : ORG_B);

/** A direct connection that never answers (a sleeping laptop, a dropped socket, a database waking up) would otherwise wait for the operating
 *  system's TCP timeout, about two minutes, and that wait was being scored as the case's latency. Fail at 8 s and try once more. */
export const OWNER_CONNECT_MS = 8_000;
const ownerClient = (url: string, ms: number) => new pg.Client(pgConfig(url, "DATABASE_URL_OWNER", { connectionTimeoutMillis: ms, query_timeout: ms, keepAlive: true }));

export async function findResident(ownerUrl: string, unit: string, org: "A" | "B" = "A", timeoutMs = OWNER_CONNECT_MS): Promise<Resident> {
  let c = ownerClient(ownerUrl, timeoutMs);
  try { await c.connect(); }
  catch { await c.end().catch(() => {}); c = ownerClient(ownerUrl, timeoutMs); await c.connect(); }
  try {
    const r = await c.query("SELECT id, unit, name, preferred_language FROM residents WHERE unit = $1 AND organization_id = $2", [unit, orgId(org)]);
    if (!r.rows[0]) throw new Error(`no resident in unit ${unit}`);
    return { id: r.rows[0].id, unit, name: r.rows[0].name, language: r.rows[0].preferred_language, org: orgId(org) };
  } finally { await c.end(); }
}

export const unlimitedBudget = (): BudgetPort & { settled: number[] } => {
  const settled: number[] = [];
  return { reserve: async () => true, settle: async (_e, a) => { settled.push(a); }, settled };
};

export interface HarnessRun { output: PipelineOutput; events: TraceEvent[]; resident: Resident }
export async function runMessage(a: {
  appUrl: string; ownerUrl: string; provider: LLMProvider; unit: string; org?: "A" | "B"; message: string; asOf: string; budget?: BudgetPort; prefetch?: boolean;
}): Promise<HarnessRun> {
  const resident = await findResident(a.ownerUrl, a.unit, a.org ?? "A");
  const events: TraceEvent[] = [];
  const store = makeScopedStore(a.appUrl, { orgId: resident.org, residentId: resident.id });
  const output = await runPipeline(
    { provider: a.provider, store, prefetch: a.prefetch, budget: a.budget ?? unlimitedBudget(), emit: async (e) => { events.push(e); }, now: () => performance.now() },
    { message: a.message, residentId: resident.id, ownUnit: resident.unit, preferredLanguage: resident.language, asOf: a.asOf });
  return { output, events, resident };
}
