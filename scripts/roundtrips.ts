// Counts database round trips (one per query sent to the server) for each hot operation, under the application role and scope.
// Run: npm run roundtrips   (needs DATABASE_URL_APP and a migrated, seeded database; it creates two runs with the mock provider)
import { randomUUID } from "node:crypto";
import pg from "pg";
import { MockProvider } from "../core/providers/mock";
import { closeAllPools } from "../db/client";
import { createRun, getRun, listInbox, pollRun, runVersion, visitorHash } from "../db/runs";
import { listReviews } from "../db/review";
import { DEMO_ORG_ID } from "../db/ids";

let sent = 0;
const original = pg.Client.prototype.query;
pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) { sent++; return (original as (...a: unknown[]) => unknown).apply(this, args); } as typeof original;

async function count<T>(fn: () => Promise<T>): Promise<{ out: T; trips: number }> {
  const before = sent;
  const out = await fn();
  await new Promise((r) => setTimeout(r, 50)); // read-only transactions commit after the caller has its answer
  return { out, trips: sent - before };
}

const url = process.env.DATABASE_URL_APP;
if (!url) { console.error("DATABASE_URL_APP is not set"); process.exit(1); }
const probe = new pg.Pool({ connectionString: url, max: 1 });
const message = (await (async () => {
  const c = await probe.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.org_id', $1, true), set_config('app.resident_id', '', true), set_config('app.view', 'inbox', true)", [DEMO_ORG_ID]);
    return (await c.query(`SELECT id FROM messages WHERE source = 'seeded' ORDER BY scenario_label LIMIT 1`)).rows[0]?.id as string | undefined;
  } finally { await c.query("ROLLBACK"); c.release(); await probe.end(); }
})());
if (!message) { console.error("No seeded message found: run npm run seed first."); process.exit(1); }

const visitor = visitorHash(`roundtrips-${randomUUID()}`);
const warm = await count(() => listInbox(visitor)); // opens the pool and checks the schema once; not reported
void warm;
const created = await count(() => createRun({ messageId: message, idempotencyKey: randomUUID(), provider: new MockProvider(), visitor }));
const executed = await count(() => created.out.execute!());
const id = created.out.runId;
const rows: [string, number][] = [
  ["create run (POST /api/runs, before the pipeline)", created.trips],
  ["pipeline and persistence (after the response)", executed.trips],
  ["inbox (GET /api/inbox, uncached)", (await count(() => listInbox(visitor))).trips],
  ["304 revalidation (GET /api/runs/:id)", (await count(() => runVersion(id, visitor))).trips],
  ["stored run, unconditional (GET /api/runs/:id)", (await count(async () => { await runVersion(id, visitor); await getRun(id); await listReviews(id, visitor); })).trips],
  ["live stream poll (one per open stream per tick)", (await count(() => pollRun(id, 0))).trips],
];
console.log("| operation | round trips |\n|---|---|");
for (const [name, n] of rows) console.log(`| ${name} | ${n} |`);
await closeAllPools();
