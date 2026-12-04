"use client";
import { useMemo, useState } from "react";
import type { CaseResult } from "@/evals/score";
import { Dot, type Status } from "../components/ui/Dot";
import { DataTable } from "../components/ui/Table";
import { Icon } from "../components/ui/Icon";
import { cx } from "../components/ui/cx";

type SortKey = "id" | "category" | "severity" | "latency";
const RANK: Record<string, number> = { S0: 0, S1: 1, S2: 2, pass: 3 };
const worst = (r: CaseResult) => (r.failures.length ? ([...r.failures].sort((a, b) => RANK[a.severity]! - RANK[b.severity]!)[0]!.severity as string) : "pass");
const DOT: Record<string, { status: Status; label: string }> = { pass: { status: "ready", label: "Pass" }, S0: { status: "escalate", label: "S0 critical" }, S1: { status: "review", label: "S1 serious" }, S2: { status: "none", label: "S2 quality" } };

/** All golden cases, sortable. A failed case expands to expected versus actual and the failures that were scored. */
export default function EvalTable({ results }: { results: CaseResult[] }) {
  const [key, setKey] = useState<SortKey>("severity");
  const [dir, setDir] = useState<1 | -1>(1);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useMemo(() => {
    const v = (r: CaseResult) => (key === "id" ? r.id : key === "category" ? r.category : key === "latency" ? r.latency_ms : RANK[worst(r)]!);
    return [...results].sort((a, b) => { const x = v(a), y = v(b); return (x < y ? -1 : x > y ? 1 : a.id.localeCompare(b.id)) * dir; });
  }, [results, key, dir]);
  const head = (k: SortKey, label: string) => (
    <button type="button" onClick={() => { if (key === k) setDir((d) => (d === 1 ? -1 : 1)); else { setKey(k); setDir(1); } }} className="t inline-flex min-h-11 items-center gap-1 uppercase tracking-[0.04em] hover:text-text md:min-h-7">
      {label}<span aria-hidden className="w-2 text-text">{key === k ? (dir === 1 ? "↑" : "↓") : ""}</span>
    </button>
  );

  const sortProp = (k: SortKey) => (key === k ? (dir === 1 ? "ascending" : "descending") : "none") as "ascending" | "descending" | "none";
  return (
    <DataTable
      caption="Golden cases"
      minWidth={640}
      rows={rows}
      rowKey={(r) => r.id}
      rowClass={(r) => (!r.pass ? "bg-bg-subtle" : undefined)}
      columns={[
        { id: "id", header: head("id", "Case"), sort: sortProp("id"), cell: (r) => { const isOpen = open === r.id; return (
          <span className="font-mono text-xs">
            {!r.pass
                      ? <button type="button" aria-expanded={isOpen} aria-controls={`case-${r.id}`} onClick={() => setOpen(isOpen ? null : r.id)} className="t inline-flex min-h-11 items-center gap-1.5 font-mono text-xs font-semibold underline underline-offset-4 md:min-h-6"><Icon name="chevron" size={12} className={cx("t", isOpen && "rotate-180")} />{r.id}</button>
                      : r.id}
          </span>); } },
        { id: "category", header: head("category", "Category"), sort: sortProp("category"), cell: (r) => <span className="capitalize">{r.category.replaceAll("_", " ")}</span> },
        { id: "route", header: "Route expected → actual", cell: (r) => <span className="font-mono text-xs">{r.route_expected} → {r.route_actual}</span> },
        { id: "result", header: head("severity", "Result"), sort: sortProp("severity"), cell: (r) => { const d = DOT[worst(r)]!; return <Dot status={d.status} label={d.label} />; } },
        { id: "latency", header: head("latency", "Latency"), numeric: true, sort: sortProp("latency"), cell: (r) => <span className="font-mono text-xs">{r.latency_ms} ms</span> },
      ]}
      detail={(r) => (!r.pass && open === r.id ? { id: `case-${r.id}`, content: (
        <div className="grid gap-4 py-2 md:grid-cols-2">
                      <div>
                        <p className="label-caps mb-1">Expected versus actual</p>
                        <DataTable
                          caption="Expected versus actual"
                          rows={([["Route", r.route_expected, r.route_actual], ["Language", r.language_expected, r.language_actual]] as const).map(([f, e, a]) => ({ f, e, a }))}
                          rowKey={(x) => x.f}
                          columns={[
                            { id: "f", header: "Field", cell: (x) => x.f },
                            { id: "e", header: "Expected", cell: (x) => <span className="font-mono text-xs">{x.e}</span> },
                            { id: "a", header: "Actual", cell: (x) => <span className={cx("font-mono text-xs", x.e !== x.a && "font-semibold text-escalate")}>{x.a}{x.e !== x.a ? " ✕" : ""}</span> },
                          ]}
                        />
                      </div>
                      <div>
                        <p className="label-caps mb-1">Failures</p>
                        <ul className="space-y-1 text-sm">{r.failures.map((f, i) => <li key={i}><b className={f.severity === "S0" ? "text-escalate" : f.severity === "S1" ? "text-review" : "text-muted"}>{f.severity}</b> <span className="font-mono text-xs">{f.code}</span> <span className="text-muted">{f.detail}</span></li>)}</ul>
                      </div>
                    </div>
      ) } : null)}
    />
  );
}
