// Holds N live inbox streams open for S seconds against a running server and samples the server while they are open: RSS, CPU, open file
// descriptors, Postgres connections and the latency of a plain request (a stalled event loop shows up there first). One write per `--write-every`
// seconds goes through the API so the streams are exercised, not idle. Needs TRUST_PROXY=1 on the server so each stream is a different client, and
// SSE_MAX_GLOBAL >= N. The server's process id is passed with --pid to read /proc (Linux).
//   node scripts/streams.mjs --n 1000 --seconds 300 --pid <server pid> [--write-every 5]
import fs from "node:fs";
import http from "node:http";
import pg from "pg";
import { pgConfig } from "../db/tls.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg("n", "1000")), SECONDS = Number(arg("seconds", "300")), PID = arg("pid", ""), WRITE_EVERY = Number(arg("write-every", "5"));
const BASE = new URL(process.env.BASE_URL ?? "http://127.0.0.1:3000");
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const ip = (i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;

let open = 0, opened = 0, refused = 0, frames = 0, stop = false;
const reqs = new Set();
function stream(i) {
  if (stop) return;
  const req = http.get({ host: BASE.hostname, port: BASE.port, path: "/api/inbox/events", agent, headers: { "x-forwarded-for": ip(i), accept: "text/event-stream" } }, (res) => {
    if (res.statusCode !== 200) { refused++; res.resume(); setTimeout(() => stream(i), 2000); return; }
    open++; opened++;
    res.on("data", () => { frames++; });
    const again = () => { reqs.delete(req); if (res.destroyed && !res.__counted) { res.__counted = true; open--; } setTimeout(() => stream(i), 100 + Math.random() * 900); };
    res.on("end", () => { if (!res.__counted) { res.__counted = true; open--; } again(); });
    res.on("error", () => { if (!res.__counted) { res.__counted = true; open--; } again(); });
  });
  reqs.add(req);
  req.on("error", () => { reqs.delete(req); setTimeout(() => stream(i), 1000); });
}

const ticks = () => { try { const f = fs.readFileSync(`/proc/${PID}/stat`, "utf8").split(") ")[1].split(" "); return Number(f[11]) + Number(f[12]); } catch { return 0; } };
const rssMb = () => { try { return Math.round(Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${PID}/status`, "utf8"))[1]) / 1024); } catch { return 0; } };
const fds = () => { try { return fs.readdirSync(`/proc/${PID}/fd`).length; } catch { return 0; } };
const probe = async () => { const t = performance.now(); await fetch(new URL("/api/health", BASE)).then((r) => r.arrayBuffer()).catch(() => {}); return performance.now() - t; };
const db = process.env.DATABASE_URL_OWNER ? new pg.Client(pgConfig(process.env.DATABASE_URL_OWNER, "DATABASE_URL_OWNER")) : null;
await db?.connect();
const conns = async () => db ? Number((await db.query("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND usename = 'copilot_app'")).rows[0].count) : -1;

for (let i = 0; i < N; i++) { stream(i + 1); if (i % 50 === 49) await new Promise((r) => setTimeout(r, 100)); }
await new Promise((r) => setTimeout(r, 5000));
const rows = []; let lastCpu = ticks(), lastAt = Date.now(), n = 0;
const residents = await (await fetch(new URL("/api/inbox", BASE))).json().then((j) => j.residents[0].id);
const t0 = Date.now();
while (Date.now() - t0 < SECONDS * 1000) {
  await new Promise((r) => setTimeout(r, 10_000));
  const c = ticks(), now = Date.now();
  const sys = await (await fetch(new URL("/api/system", BASE))).json().catch(() => null);
  rows.push({ t: Math.round((now - t0) / 1000), open, streams_open: sys?.limits.streams_open ?? -1, rss_mb: rssMb(), cpu_pct: Math.round(((c - lastCpu) / 100 / ((now - lastAt) / 1000)) * 100), fds: fds(), db_conns: await conns(), probe_ms: Math.round(await probe()), feed: sys?.change_feed.state ?? "?", pool_wait: sys?.pool.waiting ?? -1 });
  lastCpu = c; lastAt = now; n++;
  if (WRITE_EVERY && n % Math.max(1, Math.round(WRITE_EVERY / 10)) === 0) await fetch(new URL("/api/messages", BASE), { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.200.0.1" }, body: JSON.stringify({ resident_id: residents, text: `stream probe ${n}` }) }).catch(() => {});
}
stop = true; for (const r of reqs) r.destroy();
console.log(`opened ${opened} streams (${refused} refused), ${frames} frames received`);
console.log("| t (s) | client open | server open | RSS MB | CPU % | fds | DB conns | /api/health ms | feed | pool waiting |\n|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.t} | ${r.open} | ${r.streams_open} | ${r.rss_mb} | ${r.cpu_pct} | ${r.fds} | ${r.db_conns} | ${r.probe_ms} | ${r.feed} | ${r.pool_wait} |`);
let after = null; const closedAt = Date.now();
while (Date.now() - closedAt < 30_000) {
  after = await (await fetch(new URL("/api/system", BASE))).json();
  if (after.limits.streams_open === 0 && after.change_feed.subscribers === 0) break;
  await new Promise((r) => setTimeout(r, 500));
}
console.log(`${Math.round((Date.now() - closedAt) / 100) / 10} s after the clients closed: server streams open ${after.limits.streams_open}, feed subscribers ${after.change_feed.subscribers}, feed ${after.change_feed.state}`);
await db?.end(); process.exit(0);
