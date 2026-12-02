import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Node 24 and later print DEP0190 when a child process is started with `shell: true` and an argument array. Tools are started through
// process.execPath and their JavaScript entry instead. A whole command string run by the shell (scripts/with-server.mjs) takes no arguments array and is fine.
describe("child processes", () => {
  it("none is started with a shell and an argument array", () => {
    const root = path.resolve(__dirname, "..");
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { if ([".next", "node_modules", ".git"].includes(n)) continue; const f = path.join(d, n); if (statSync(f).isDirectory()) walk(f); else if (/\.(ts|mjs)$/.test(n)) files.push(f); } };
    for (const d of ["tests", "scripts", "e2e", "db", "evals", "core"]) walk(path.join(root, d));
    const calls = /\b(spawn|spawnSync|execFile|execFileSync)\(([^;]*?)\)\s*;?/gs;
    const offenders = files.filter((f) => f !== __filename).flatMap((f) => {
      const src = readFileSync(f, "utf8");
      return [...src.matchAll(calls)].filter((m) => /shell:/.test(m[2]!) && /\[[^\]]*\]/.test(m[2]!)).map(() => path.relative(root, f));
    });
    expect(offenders).toEqual([]);
  });
});
