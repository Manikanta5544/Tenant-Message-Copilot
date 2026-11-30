// Atomic daily budget. reserve_budget is ONE conditional statement (migration 0011): it succeeds only if
// reserved + spent + estimate stays within the cap, so two simultaneous requests cannot both spend it.
import { queryOnce, withScope } from "./client";
import type { BudgetPort } from "@/core/pipeline";

export function dbBudget(url: string, orgId: string, day: string, capMicroUsd: number): BudgetPort {
  return {
    async reserve(estimate) {
      if (estimate > capMicroUsd) return false; // can never fit; also avoids the table CHECK firing on first insert
      return (await queryOnce<{ ok: boolean }>(url, `SELECT reserve_budget($1, $2, $3, $4) AS ok`, [orgId, day, capMicroUsd, estimate])).rows[0]!.ok;
    },
    async settle(estimate, actual) {
      await queryOnce(url, `SELECT settle_budget($1, $2, $3, $4)`, [orgId, day, estimate, actual]);
    },
  };
}

export async function budgetState(url: string, orgId: string, day: string, cap: number) {
  return withScope(url, { orgId }, async (db) => {
    const r = await db.query(`SELECT reserved_micro_usd::text AS reserved, spent_micro_usd::text AS spent, runs_used FROM budget_days WHERE day = $1`, [day]);
    const reserved = Number(r.rows[0]?.reserved ?? 0), spent = Number(r.rows[0]?.spent ?? 0);
    return { reserved, spent, remaining: Math.max(cap - reserved - spent, 0), runs_used: Number(r.rows[0]?.runs_used ?? 0) };
  });
}
