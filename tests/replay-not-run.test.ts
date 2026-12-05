import { spawnSync } from "node:child_process";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// tsx is started through the current Node binary: `npx` is a .cmd on Windows, and spawning it needs a shell, which Node 24 and later deprecate when arguments are passed.
const tsxBin = path.join(path.dirname(createRequire(import.meta.url).resolve("tsx/package.json")), "dist", "cli.mjs");

// Without a recording, `npm run eval:replay` must say NOT RUN and exit 0: never a fake pass, never a CI failure. The recording is named explicitly, so the
// test does not depend on whether one is committed.
describe("eval:replay with no recording", () => {
  it("prints NOT RUN and exits 0", () => {
    const missing = path.join(os.tmpdir(), "no-such-recording", "recorded.json");
    const r = spawnSync(process.execPath, [tsxBin, "evals/run.ts", "--mode", "replay", "--fixture", missing], { encoding: "utf8", env: { ...process.env, DATABASE_URL_APP: process.env.TEST_DATABASE_URL_APP ?? "postgres://x:x@127.0.0.1:1/x", DATABASE_URL_OWNER: process.env.TEST_DATABASE_URL_OWNER ?? "postgres://x:x@127.0.0.1:1/x" } });
    expect(r.stdout).toMatch(/^NOT RUN: replay found no recording/m);
    expect(r.status).toBe(0);
  });
});
