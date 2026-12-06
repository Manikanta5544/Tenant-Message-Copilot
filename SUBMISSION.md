# Tenant Message Copilot: submission note

Live app: https://tenant-message-copilot.vercel.app/

## What it does

A drafting assistant for a property manager. A tenant writes something like "I paid ₹8,000 last week, so why is my balance still ₹12,000?" The app reads the message, pulls that tenant's own lease clauses and payments, and drafts a reply with the evidence shown beside it. Nothing is ever sent. A person approves, edits, escalates or discards every draft, and that decision is recorded. All the data is synthetic.

## Design decisions

- **The model never writes facts.** It writes only the connecting sentences. Every amount, date and lease quote is inserted by code straight from the database, word for word, and balances are calculated in whole paise.
- **Six checks, most cautious route wins.** Each draft passes schema, evidence, exactness, policy, a second model that looks for unsupported claims, and abstention. The route is the most cautious result: ready, needs review, or escalate only. Time promises such as "shortly" are caught by code in English, Hinglish, Hindi and Telugu rather than left to a judge model.
- **Isolation lives in the database.** Postgres row-level security keeps residents apart even if application code were wrong. A request for someone else's balance, or an instruction to ignore the rules, is escalated.
- **Built for the bad days.** If the model provider is slow, rate-limited or returns something malformed, the app falls back to a standard reply and says so. Budget caps, rate limits and verified database TLS protect a public link from cost and abuse.

## What it runs on

Vercel, Neon Postgres and Groq. gpt-oss-120b writes the drafts; gpt-oss-20b classifies and checks them. The full test suite, including the cross-resident isolation tests, passes against Neon.

## What I measured on the live app

- **End-to-end checks:** `npm run smoke:live` runs the five seeded scenarios against the deployed link. In the latest run all 37 checks passed: every scenario ran on the live model with no fallback, the right route came back for each, approvals were recorded once, and an escalate-only run could not be approved. A draft took between 1.1 and 3.7 seconds from request to a finished, checked reply.
- **Platform:** the live-update stream closes itself at about 50 seconds, before the host's 60 second limit, and the security headers, secure cookie and database health check all passed.
- **PageSpeed Insights:** mobile scores 97 for performance and 100 for accessibility, best practices and SEO; desktop scores 100 on all four.

These are a handful of runs on the model, not a quality score. The model can still fail the checks twice on a draft, and then the app shows a standard reply instead.

## How I would evaluate it

Score a golden set by severity, with wrong amounts, invented lease quotes and cross-tenant leaks first, and let one critical failure fail the build. Keep mock, replayed and live runs separate. In use, track how often managers edit a draft, how long a decision takes, how often the second check disagrees with a person, and quality in Hinglish, Hindi and Telugu.

## What is and is not proven

The 20 critical cases pass on the mock provider, which tests the checks and routing rather than the model. A live evaluation has not been run, so no claim is made about the model's quality. See "Verified vs not verified" in the [README](README.md).
