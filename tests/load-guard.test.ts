import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let server: http.Server, port = 0;
beforeAll(async () => {
  server = http.createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ provider_mode: "live" })); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as import("node:net").AddressInfo).port;
});
afterAll(() => { server.close(); });

const run = (base: string, ...args: string[]) => new Promise<{ code: number | null; err: string }>((resolve) => {
  const cp = import("node:child_process").then(({ spawn }) => {
    const c = spawn(process.execPath, ["scripts/load.mjs", "5", ...args], { env: { ...process.env, BASE_URL: base } });
    let err = ""; c.stderr.on("data", (d) => { err += d; });
    c.on("close", (code) => resolve({ code, err }));
  });
  void cp;
});

describe("load script guard", () => {
  it("refuses a server in live mode", async () => {
    const r = await run(`http://127.0.0.1:${port}`);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/live mode/);
  });
  it("refuses a deployed address", async () => {
    const r = await run("https://tenant-message-copilot.vercel.app");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/not on this machine/);
  });
});
