# Runbook

## Environment variables
All variables are declared and validated in `core/env.ts`; a bad value fails readiness with a readable message.

| Variable | Required | Purpose |
|---|---|---|
| `PROVIDER_MODE` | prod: live | `live` (model), `replay` (recorded real responses), `mock` (tests/CI/local only; **refused in production**) |
| `LLM_API_KEY` / `ANTHROPIC_API_KEY` | live | key for the OpenAI-compatible endpoint (default Groq) or Anthropic (`LLM_PROVIDER=anthropic`) |
| `LLM_BASE_URL`, `LLM_MODEL_TRIAGE/DRAFT/CHECK` | live | endpoint and model IDs; confirm with `npm run models` |
| `LLM_REASONING_EFFORT`, `LLM_OUTPUT_HEADROOM`, `LLM_JSON_MODE`, `LLM_PRICES_JSON` | no | reasoning-model tuning, JSON-mode toggle, prices for cost accounting |
| `DATABASE_URL_APP` | prod | pooled URL of the restricted role `copilot_app` |
| `DATABASE_URL_LISTEN` | no | direct (host without `-pooler`) URL of the same role. Used only for the one `LISTEN` connection per instance that pushes live updates. Unset on a pooled `DATABASE_URL_APP`, streams poll instead |
| `DATABASE_URL_OWNER`, `APP_ROLE_PASSWORD` | migrate/seed only | direct owner URL (never on Vercel); password given to `copilot_app` |
| `VISITOR_SALT` | prod: 32+ chars | salt for the visitor hash used by rate limits and visitor-scoped runs |
| `DEMO_AS_OF_DATE` | no | the "today" scenarios are computed against |
| `DEMO_DAILY_BUDGET_USD`, `DEMO_MAX_RUNS_PER_DAY`, `RATE_LIMIT_PER_HOUR/DAY`, `MESSAGE_LIMIT_PER_HOUR` | no | cost and abuse limits |
| `TRUSTED_PROXY_HOPS`, `RATE_LIMIT_PER_IP_PER_HOUR/DAY` | no | proxy depth, and per-network run ceilings that do not depend on the cookie (effective only behind a trusted proxy) |
| `DB_POOL_MAX` | no | database connections per instance (default 10) |
| `TRUST_PROXY` | no | `1` to trust `x-forwarded-for` behind your own proxy. Vercel (`VERCEL=1`) is trusted automatically. |
| `TRUSTED_PROXY_HOPS` | no | Trusted proxies in front of the app (default `1`). The client address is the Nth entry from the right of `x-forwarded-for`. |
| `HSTS_PRELOAD` | no | `1` adds `preload` to Strict-Transport-Security. Leave off unless you intend to submit the domain to the preload list (hard to undo, covers all subdomains). |
| `REPO_URL` | no | links the recorded commit on the evals page |

**Rate-limit identity.** Behind a trusted proxy (`VERCEL=1` or `TRUST_PROXY=1`) the client is `x-vercel-forwarded-for`, else `x-real-ip`, else the Nth address from the RIGHT of `x-forwarded-for` (`TRUSTED_PROXY_HOPS`, default 1); the left side is client-supplied and never used. An address that is not a valid IP is ignored. With no trusted proxy every forwarding header is ignored and the visitor is the signed `tmc_v` cookie a page load sets (HttpOnly, SameSite=Lax, one year). API calls without a valid cookie share one `untrusted` bucket, so a script gets a small shared ceiling rather than an identity per request. With a trusted proxy a per-network ceiling (`net_hash`) also applies, so a client that discards cookies is stopped by its address. **Without a trusted proxy the per-visitor limits are cookie-only and advisory**: a client that discards the cookie can obtain fresh identities, and only the global daily run cap and budget (atomic in Postgres) stop it. Model concurrency is `LLM_MAX_CONCURRENCY` x instances; SSE caps are per instance. Every 429 carries `Retry-After` and `retry_after_s`.

## Checks
- `GET /api/health`: liveness (process is up, no dependencies).
- `GET /api/ready`: readiness (configuration, database, migrations, role). 503 means do not route traffic; the body says why.
- `npm run doctor`: the full pre-flight, including billed one-token model round trips.

## Deploying a schema change

Run `npm run migrate` against the direct owner URL before the new application version takes traffic: migrations 0011 (run functions), 0012 (message indexes), 0013 (change notifications) and 0014 (review decisions) are required by the code that calls them, and `/api/ready` reports `migrations` as failing until they are applied. During a rolling deploy the older version keeps working against the newer schema, because the advisory-lock keys and the ETag token format are unchanged.

## Live updates

`/api/system` reports `change_feed` (`live`, `polling`, `connecting` or `idle` when no stream is open, subscribers, reconnects, seconds since the last notification) and `limits.streams_open`; `pool` reports connections open, idle and waiting. `/api/ready` lists the feed as informational and never fails on it: with the feed down every stream polls, which is slower (inbox changes within about a second, run events within 250 ms) but correct. Logs carry one JSON line per feed state change (`"msg":"change feed"`, with `state`, `reason` and `reconnects`). Polling because there is no listener to run (`reason` `no_subscribers` or a pooled endpoint) is `info`; only the loss of a listener that should work (`lost`, `unavailable`, `misconfigured`) is `warn`, once per outage. A `polling` line followed by `connecting` is a reconnect with backoff (1 s doubling to 30 s), and every stream is told to read again once the feed is back, so nothing sent in the gap is missed. A feed that stays `polling` with a direct URL configured means the role cannot `LISTEN` or the database refuses the extra connection. Each instance with open streams holds one extra connection: count it in `max_connections` (instances x (`DB_POOL_MAX` + 1)).

## Rotate keys
- **Model key:** create a new key at the provider, set `LLM_API_KEY` in Vercel, redeploy, run `npm run doctor`, then revoke the old key.
- **App role password:** `ALTER ROLE copilot_app PASSWORD '...'` as owner, update `DATABASE_URL_APP`, redeploy.
- **VISITOR_SALT:** changing it resets every visitor's own runs and review history views (baselines are unaffected); rate-limit counters restart.

## Incidents
- **Groq/model down or rate limited.** Runs finish with a safe holding reply, route `escalate_only`, and the banner "The model is unavailable; showing a safe holding reply". Nothing is silently mocked. Check the provider status page, run `npm run models`, lower traffic, or wait for `Retry-After`. Free-tier 429s are retried with the provider's `Retry-After` (capped).
- **Budget exhausted.** The banner "Daily demo budget is used up" appears and runs return template replies. The budget and the run cap reset at 00:00 UTC. Raise `DEMO_DAILY_BUDGET_USD` or `DEMO_MAX_RUNS_PER_DAY` and redeploy if appropriate.
- **Database unreachable.** `/api/ready` returns 503 and API calls fail with a 5xx; the UI shows error states with Retry. Check Neon status and `DATABASE_URL_APP`; Neon may need a moment to wake a suspended compute.
- **A run stuck "running".** After 90 s the next read marks it failed and the UI offers Generate again. Cause is usually the function hitting `maxDuration` (60 s).
- **Boot refuses with "PROVIDER_MODE=mock is not allowed in production".** Set `PROVIDER_MODE=live` (or `replay`) and redeploy. The app shows a maintenance page until then.

## Baselines made by an older prompt or wording
The five baseline runs are stored output: changing the drafting prompt or the fixed reply wording does not change them. Until they are refreshed the front page keeps showing the stored drafts exactly as recorded, with their old text, and nothing in the inbox marks them as old. The Overview names the prompt version of the latest critical evaluation run, which can be newer than the baselines.

`npm run doctor` reports them: "Baseline drafts current" is a warning that counts the scenarios whose newest baseline was produced by an older prompt or wording version, with `npm run seed -- --refresh` as the fix. Refreshing needs the live provider (`PROVIDER_MODE=live` and a key); with `PROVIDER_MODE=mock` it regenerates them from the scripted replies, which is fine for a local check but not for a deployment. The old runs stay in the database as history; the new run becomes the one every visitor sees.

## A database behind a private certificate authority
The application never takes TLS settings from the database URL (`sslrootcert`, `sslcert`, `sslkey` and `sslcrl` are refused with a message naming the variable), so that a URL cannot weaken verification. A server whose certificate is signed by your own authority is trusted the way Node trusts anything: start every process that connects (the server, `npm run migrate`, `npm run seed`, `npm run doctor`) with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. The authority is added to the system roots, the certificate chain and the host name in the URL are still verified, and `sslmode=require` or `verify-full` in the URL stays as it is. Node reads the variable once at start, so a change needs a restart. `tests/private-ca.test.ts` covers both sides: a server with a private authority is reached when the variable names it and refused with a certificate error when it does not.

## Reset the demo
`npm run db:reset` (drops and rebuilds the schema, reseeds, recreates the baseline runs with the configured provider). Never run it against production data you want to keep.

## Reading the logs
One JSON line per run: `{"level","msg":"run","run_id","route","outcome","mode","stage_latency_ms":{...},"tokens_in","tokens_out","cost_micro_usd","visitor"}`. `visitor` is the first 8 characters of a hash. Message text, IP addresses and keys are never logged. Configuration problems log `{"msg":"configuration invalid","problems":[...]}`. UI errors show a reference id (Next's digest for server errors) that matches the server log. Filter in Vercel with `msg:"run" level:error` for failed runs. `Server-Timing` on `GET /api/runs/:id` shows `db` and `pipeline` time.
