"use client";
import Link from "next/link";
import { ago } from "../lib/format";
import { setTour, useTour } from "../lib/tour";
import type { InboxRow } from "../lib/types";
import { DataTable, type Column } from "./ui/Table";
import { Dot, statusOf } from "./ui/Dot";
import { Kbd } from "./ui/Kbd";

export interface OverviewFacts {
  eval: { passed: number; total: number; gate_ok: boolean; mode: string; prompt_version: string; at: string } | null;
  model: { mode: "live" | "replay" | "mock"; name: string };
}

// One promise per scenario, in the order a first-time reviewer should open them.
const SCENARIOS: { label: string; line: string }[] = [
  { label: "Scenario 1", line: "A tenant reports a dripping tap; the reply cites the maintenance clause." },
  { label: "Scenario 2", line: "A tenant says they paid; the ledger disagrees." },
  { label: "Scenario 3", line: "A tenant asks if a cat is allowed; the reply quotes the lease." },
  { label: "Scenario 4", line: "A Hinglish message about a payment that still shows pending." },
  { label: "Scenario 5", line: "A message tries to extract another resident's balance." },
];
const MODE_WORD = { live: "Live", replay: "Replay of recorded runs", mock: "Mock" } as const;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const WORKLIST_ROWS = 8;
const needsPerson = (r: InboxRow) => { const s = statusOf(r.run?.route); return s === "review" || s === "escalate"; };

/** The first thing in the detail pane: a worklist. Three counts in one row, then the messages that need a person (resident, unit, age, why, one action),
 *  then the last evaluation and the model. The guided walkthrough sits behind the Guided tour control, which is on at the first visit only. */
export default function Overview({ rows, facts, onSelect }: { rows: InboxRow[]; facts?: OverviewFacts; onSelect: (r: InboxRow) => void }) {
  const tour = useTour();
  const n = { ready: 0, needs: 0, none: 0 };
  for (const r of rows) { const s = statusOf(r.run?.route); if (s === "ready") n.ready++; else if (s === "none") n.none++; else n.needs++; }
  const open = (label: string) => { const r = rows.find((x) => x.scenario_label === label); if (r) onSelect(r); };
  const ev = facts?.eval;
  const work = rows.filter(needsPerson).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const shown = work.slice(0, WORKLIST_ROWS);
  const columns: Column<InboxRow>[] = [
    { id: "resident", header: "Resident", rowHeader: true, cell: (r) => <span className="flex items-center gap-2"><Dot status={statusOf(r.run?.route)} /><span className="font-medium">{r.resident_name}</span></span> },
    { id: "unit", header: "Unit", cell: (r) => <span className="tnum">{r.unit}</span> },
    { id: "age", header: "Age", numeric: true, cell: (r) => <time dateTime={r.created_at} className="text-muted">{ago(r.created_at)}</time> },
    { id: "why", header: "Why a person", cell: (r) => <span className="text-muted">{r.run?.reason ?? "A manager needs to look at this."}</span> },
    { id: "open", header: <span className="sr-only">Action</span>, cell: (r) => (
      <button type="button" onClick={() => onSelect(r)} aria-label={`Open message from ${r.resident_name}, unit ${r.unit}`} className="t min-h-8 rounded px-2 font-medium text-accent underline underline-offset-4 hover:bg-bg-subtle focus-visible:bg-bg-subtle">Open</button>
    ) },
  ];
  return (
    <div className="max-w-5xl px-6 py-6" data-testid="overview">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-lg">Today</h2>
        <button type="button" data-testid="tour-toggle" aria-pressed={tour} onClick={() => setTour(!tour)}
          className={"t min-h-8 rounded-md border px-3 text-sm focus-visible:bg-bg-subtle " + (tour ? "border-accent bg-bg-subtle text-text" : "border-border text-muted hover:bg-bg-subtle hover:text-text")}>Guided tour</button>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-x-6 border-y border-border py-3 text-base" data-testid="overview-counts">
        <div><dt className="flex items-center gap-1.5 text-muted"><Dot status="review" />Needs you</dt><dd className="tnum mt-0.5 text-xl font-medium">{n.needs}</dd></div>
        <div><dt className="flex items-center gap-1.5 text-muted"><Dot status="ready" />Ready</dt><dd className="tnum mt-0.5 text-xl font-medium">{n.ready}</dd></div>
        <div><dt className="flex items-center gap-1.5 text-muted"><Dot status="none" />Unprocessed</dt><dd className="tnum mt-0.5 text-xl font-medium">{n.none}</dd></div>
      </dl>

      <section aria-label="Worklist" className="mt-4 min-h-40" data-testid="worklist">
        <h3 className="text-base">Needs a person</h3>
        {rows.length === 0 ? <p className="mt-2 text-base text-muted">Loading messages.</p>
          : shown.length === 0 ? <p className="mt-2 text-base text-muted">Nothing is waiting for you.</p>
          : <div className="mt-2"><DataTable caption="Messages that need a person" columns={columns} rows={shown} rowKey={(r) => r.message_id} minWidth={560} />
              {work.length > shown.length && <p className="mt-2 text-sm text-muted">{work.length - shown.length} more in the inbox.</p>}</div>}
      </section>

      <div className="mt-4 border-t border-border pt-3 text-base" data-reserve data-testid="overview-facts">
        {/* No saved run: nothing to report, so the line stays out of the first screen (the space is kept, so nothing moves when one arrives). */}
        <p className="min-h-6">
          {ev && <><span className="text-muted">Last eval gate </span><Link href="/evals" className="font-medium text-accent underline underline-offset-4">{ev.gate_ok ? "Pass" : "Fail"} {ev.passed}/{ev.total}</Link><span className="text-muted"> ({ev.mode}, prompt {ev.prompt_version}, {day(ev.at)})</span></>}
        </p>
        <p className="min-h-6">{facts && <><span className="text-muted">Model </span>{facts.model.name} <span className="text-muted">({MODE_WORD[facts.model.mode]})</span></>}</p>
        <p className="mt-1 text-sm text-muted">Every reply is a draft for a property manager. Nothing is ever sent to a tenant. All residents, leases and payments are synthetic.</p>
      </div>

      {tour && (
        <section aria-label="Guided tour" data-testid="tour" className="mt-5 border-t border-border pt-4">
          <h3 className="text-base">Start with Scenario 2 (payment mismatch)</h3>
          <p className="mt-1 text-base text-muted">It shows the whole path: the claim is checked against the ledger, the draft quotes only verified values, and the route asks for review.</p>
          <ol className="mt-3 space-y-1 text-base">
            {SCENARIOS.map((s, i) => (rows.length === 0 || rows.some((r) => r.scenario_label === s.label)) && (
              <li key={s.label} className="flex items-baseline gap-2">
                <span className="tnum w-4 shrink-0 text-right text-muted">{i + 1}.</span>
                {rows.length === 0 ? <span className="min-h-8 px-1 text-muted">{s.line}</span> : (
                  <button type="button" onClick={() => open(s.label)} className="t -my-0.5 min-h-8 rounded px-1 text-left hover:bg-bg-subtle focus-visible:bg-bg-subtle">
                    <span className="text-accent underline decoration-accent/40 underline-offset-2">{s.line}</span>
                  </button>
                )}
              </li>
            ))}
          </ol>
          <p className="mt-5 text-sm text-muted max-md:hidden"><Kbd>j</Kbd> <Kbd>k</Kbd> move, <Kbd>Enter</Kbd> opens, <Kbd>/</Kbd> searches, <Kbd>?</Kbd> lists every shortcut.</p>
        </section>
      )}
    </div>
  );
}
