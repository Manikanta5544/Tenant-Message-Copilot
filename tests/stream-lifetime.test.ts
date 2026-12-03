import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STREAM_MAX_MS } from "../app/server/sse";

const ROUTES = ["app/api/inbox/events/route.ts", "app/api/runs/[id]/events/route.ts"];

describe("stream lifetime", () => {
  it.each(ROUTES)("%s: the stream ends itself at least 5 s before the platform limit", (route) => {
    const src = fs.readFileSync(path.join(__dirname, "..", route), "utf8");
    const limit = Number(/export const maxDuration = (\d+)/.exec(src)?.[1]);
    expect(Number.isFinite(limit), `${route} declares maxDuration`).toBe(true);
    expect(STREAM_MAX_MS).toBeLessThanOrEqual(limit * 1000 - 5000);
  });
});
