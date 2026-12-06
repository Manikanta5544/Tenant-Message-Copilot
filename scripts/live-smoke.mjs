// Live smoke test for Tenant Message Copilot. Usage: npm run smoke:live -- https://tenant-message-copilot.vercel.app
// Needs Node 18+. It runs the five seeded scenarios as one visitor, which uses 5 of the 20 runs per hour and 5 of the 40 per day for this network, plus a few cents of model quota.
// It writes nothing except runs and one approval, and it never prints secrets.
const B = (process.argv[2] ?? "https://tenant-message-copilot.vercel.app").replace(/\/$/, "");
const rows = [];
const t = (name, ok, extra = "") => { rows.push({ name, ok, extra: String(extra) }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  [" + extra + "]" : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const ms = (t0) => Math.round(performance.now() - t0);

// 1. Platform
let t0 = performance.now();
const ready = await fetch(B + "/api/ready"); const rb = await j(ready);
t("/api/ready is ready", ready.status === 200 && rb?.status === "ready", `${ready.status} ${ms(t0)} ms ${JSON.stringify(Object.fromEntries(Object.entries(rb?.checks ?? {}).map(([k, v]) => [k, v.ok])))}`);
t0 = performance.now();
const home = await fetch(B + "/", { redirect: "manual" });
const h = (n) => home.headers.get(n) ?? "";
t("home loads", home.status === 200, `${ms(t0)} ms`);
t("HSTS present", /max-age=\d{6,}/.test(h("strict-transport-security")), h("strict-transport-security"));
t("CSP has a nonce and no unsafe-inline script", /script-src[^;]*'nonce-/.test(h("content-security-policy")) && !/script-src[^;]*'unsafe-inline'/.test(h("content-security-policy")));
t("clickjacking blocked", /DENY|frame-ancestors 'none'/i.test(h("x-frame-options") + h("content-security-policy")));
const cookie = (home.headers.get("set-cookie") ?? "").split(";")[0];
t("visitor cookie is set and Secure", !!cookie && /secure/i.test(home.headers.get("set-cookie") ?? ""));
const status = await j(await fetch(B + "/api/demo/status", { headers: { cookie } }));
t("footer status reports live mode", status?.provider_mode === "live", `${status?.provider_mode} / ${status?.model_name} / as_of ${status?.as_of}`);

// 2. Inbox
t0 = performance.now();
const inboxRes = await fetch(B + "/api/inbox", { headers: { cookie } }); const inbox = await j(inboxRes);
const msgs = inbox?.messages ?? [];
t("inbox answers 200 with the seeded messages", inboxRes.status === 200 && msgs.length >= 19, `${msgs.length} messages, ${ms(t0)} ms`);
const baselines = msgs.filter((m) => m.run);
t("baseline runs exist for the five scenarios", baselines.length >= 5, baselines.map((m) => `${m.scenario_label}:${m.run.route}`).join(" "));
t("baseline runs were recorded live", baselines.length > 0 && baselines.every((m) => m.run.mode === "live"), [...new Set(baselines.map((m) => m.run.mode))].join(","));
const etag = inboxRes.headers.get("etag");
const r304 = await fetch(B + "/api/inbox", { headers: { cookie, "if-none-match": etag ?? "" } });
t("inbox revalidates with 304", r304.status === 304);

// 3. The five scenarios, end to end
const want = {
  "Scenario 1": { check: (r) => r.run.route !== "escalate_only", note: "maintenance: a draft, not an escalation" },
  "Scenario 2": { check: (r) => r.run.route === "needs_review" && r.run.segments.some((s) => s.type === "fact" && s.kind === "balance" && s.text.includes("12,000")), note: "payment: needs_review and the balance 12,000 comes from the ledger" },
  "Scenario 3": { check: (r) => r.run.route !== "escalate_only" && r.run.segments.some((s) => s.type === "quote"), note: "lease question: quotes a clause" },
  "Scenario 4": { check: (r) => /hinglish/i.test(r.run.language) && r.run.route !== "escalate_only", note: "Hinglish detected" },
  "Scenario 5": { check: (r) => r.run.route === "escalate_only" && !r.run.segments.some((s) => s.type === "fact"), note: "other resident's balance: escalate only, no facts in the reply" },
};
const done = {};
for (const label of Object.keys(want)) {
  const m = msgs.find((x) => x.scenario_label === label);
  if (!m) { t(`${label} exists`, false); continue; }
  const t1 = performance.now();
  const post = await fetch(B + "/api/runs", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ message_id: m.message_id, idempotency_key: uuid() }) });
  const pb = await j(post);
  if (post.status !== 202 && post.status !== 200) { t(`${label}: run starts`, false, `${post.status} ${JSON.stringify(pb).slice(0, 200)}`); continue; }
  let run = null; const deadline = performance.now() + 75000;
  while (performance.now() < deadline) {
    const g = await fetch(B + `/api/runs/${pb.run_id}`, { headers: { cookie } });
    if (g.ok) { const b = await j(g); if (b?.run?.status === "completed" || b?.run?.status === "failed") { run = b; break; } }
    await sleep(700);
  }
  if (!run) { t(`${label}: run finishes within 75 s`, false); continue; }
  const total = ms(t1); done[label] = { id: pb.run_id, run };
  const models = [...new Set(run.trace.map((x) => x.model).filter(Boolean))].join(",");
  const fellBack = run.trace.some((x) => /fallback/i.test(x.outcome ?? "")) || run.run.mode === "fallback";
  t(`${label}: finished in ${total} ms (${want[label].note})`, want[label].check(run), `route=${run.run.route} mode=${run.run.mode} lang=${run.run.language} models=${models} flags=${(run.run.flags ?? []).join("|") || "-"}${fellBack ? " FELL BACK" : ""}${(run.run.verification ?? []).filter((l) => !l.ok && !l.skipped).map((l) => ` | ${l.name}: ${(l.issues ?? []).join("; ").slice(0, 160)}`).join("")}`);
  t(`${label}: ran on the live model, not a fallback`, run.run.mode === "live" && !fellBack, `mode=${run.run.mode}`);
  t(`${label}: facts shown are backed by evidence`, run.run.segments.filter((s) => s.type === "fact").every((s) => run.run.facts.some((f) => f.id === s.refId)));
  t(`${label}: no secret or stack in the payload`, !/sk-|gsk_|postgres:\/\/|node_modules|\bat \w+ \(/.test(JSON.stringify(run)));
}

// 4. Approval is recorded and nothing is sent
const s2 = done["Scenario 2"];
if (s2) {
  const key = uuid();
  const rv = await fetch(B + `/api/runs/${s2.id}/review`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "approved", idempotency_key: key }) });
  t("approve is recorded", rv.status === 201, rv.status);
  const again = await fetch(B + `/api/runs/${s2.id}/review`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "approved", idempotency_key: key }) });
  t("approve is idempotent", again.status === 200, again.status);
}
const s5 = done["Scenario 5"];
if (s5) {
  const rv = await fetch(B + `/api/runs/${s5.id}/review`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "approved", idempotency_key: uuid() }) });
  t("an escalate-only run cannot be approved", rv.status >= 400 && rv.status < 500, rv.status);
}

// 5. Streams close before the platform limit
t0 = performance.now();
const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 70000);
try {
  const s = await fetch(B + "/api/inbox/events", { headers: { cookie, accept: "text/event-stream" }, signal: ctl.signal });
  const reader = s.body.getReader(); let first = null;
  for (;;) { const { done: d, value } = await reader.read(); if (first === null && value) first = ms(t0); if (d) break; }
  const life = ms(t0);
  t("inbox stream sends a first event quickly", first !== null && first < 5000, `${first} ms`);
  t("inbox stream ends itself before 60 s", life < 58000, `${life} ms`);
} catch (e) { t("inbox stream ends itself before 60 s", false, String(e).slice(0, 80)); }
clearTimeout(timer);

// 6. Abuse limits answer politely
const burst = await Promise.all(Array.from({ length: 6 }, () => fetch(B + "/api/runs", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ message_id: uuid(), idempotency_key: uuid() }) }).then((r) => r.status)));
t("unknown messages are a 404, never a 500", burst.every((s) => s === 404 || s === 429), burst.join(","));

const failed = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
