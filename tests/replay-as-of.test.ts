import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LLMProvider } from "../core/provider";
import { RecordingProvider, ReplayProvider } from "../core/providers/replay";

const usage = { model: "m", tokens_in: 1, tokens_out: 1, cost_micro_usd: 0, latency_ms: 1 };
const inner = { label: "live", classify: async () => ({ value: { ok: true }, usage }) } as unknown as LLMProvider;
const input = { message: "hello", asOf: "2026-12-03", preferredLanguage: "English" } as Parameters<LLMProvider["classify"]>[0];

let dir: string | null = null;
const fixtureFile = () => path.join((dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-")), dir), "recorded.json");
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = null; });

// The date is part of every recorded request. A recording replayed at another date matches nothing, and every case falls back to a template reply.
describe("a recording carries the date it was made at", () => {
  it("writes the date, and replay reports it", async () => {
    const file = fixtureFile();
    const rec = new RecordingProvider(inner, file, "2026-12-03");
    await rec.classify(input);
    rec.flush();
    const replay = new ReplayProvider(file);
    expect(replay.asOf).toBe("2026-12-03");
    expect((await replay.classify(input)).value).toEqual({ ok: true });
  });

  it("serves nothing at a different date", async () => {
    const file = fixtureFile();
    const rec = new RecordingProvider(inner, file, "2026-12-03");
    await rec.classify(input);
    rec.flush();
    await expect(new ReplayProvider(file).classify({ ...input, asOf: "2026-11-19" })).rejects.toThrow(/no recorded classify/);
  });

  it("does not carry responses from another date into a new recording", async () => {
    const file = fixtureFile();
    const first = new RecordingProvider(inner, file, "2026-11-19");
    await first.classify({ ...input, asOf: "2026-11-19" });
    first.flush();
    const second = new RecordingProvider(inner, file, "2026-12-03");
    await second.classify(input);
    second.flush();
    const replay = new ReplayProvider(file);
    expect(replay.asOf).toBe("2026-12-03");
    expect(replay.size).toBe(1);
  });
});
