import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findResident } from "../evals/harness";

// A server that accepts the connection and never speaks: the shape of a half-dead socket.
let server: net.Server, port = 0;
const sockets: net.Socket[] = [];
beforeAll(async () => {
  server = net.createServer((s) => { sockets.push(s); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as net.AddressInfo).port;
});
afterAll(() => { sockets.forEach((s) => s.destroy()); server.close(); });

describe("eval owner connection", () => {
  it("gives up on a silent database in seconds, not after the operating system's two minutes", async () => {
    const t0 = performance.now();
    await expect(findResident(`postgres://x:y@127.0.0.1:${port}/db?sslmode=disable`, "101", "A", 400)).rejects.toThrow();
    expect(performance.now() - t0).toBeLessThan(5_000);
  });
});
