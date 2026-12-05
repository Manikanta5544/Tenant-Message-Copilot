import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const HOST = "db.private.test";

// The certificates are made with OpenSSL. Git for Windows ships one that is not on PATH, so it is looked for there too.
const openssl = [process.env.OPENSSL, "openssl", "C:\\Program Files\\Git\\usr\\bin\\openssl.exe", "C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe"]
  .find((c): c is string => !!c && (path.isAbsolute(c) ? existsSync(c) : spawnSync(c, ["version"], { stdio: "ignore" }).status === 0));
// Where CI runs, a missing OpenSSL is a broken runner and fails the suite. On a developer machine the test is skipped, and the reason is printed.
if (!openssl && !process.env.CI) console.warn("private-ca: OpenSSL not found (set OPENSSL to its path); the private-CA connection tests are skipped on this machine.");

// A database behind a private certificate authority: a server that speaks just enough of the Postgres protocol to accept a verified TLS
// connection and answer the start-up message, with a certificate signed by a CA that no system trusts. The client is a separate process because
// Node reads NODE_EXTRA_CA_CERTS once, at start.
describe.skipIf(!openssl && !process.env.CI)("a database behind a private certificate authority", () => {
  let dir: string, port: number, server: net.Server;
  const open: net.Socket[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "private-ca-"));
    const sh = (...args: string[]) => execFileSync(openssl ?? "openssl", args, { cwd: dir, stdio: "ignore" });
    sh("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-subj", "/CN=Private test CA", "-days", "2");
    sh("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", `/CN=${HOST}`);
    writeFileSync(path.join(dir, "ext.cnf"), `subjectAltName=DNS:${HOST}\n`);
    sh("x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "srv.pem", "-days", "2", "-extfile", "ext.cnf");
    const key = readFileSync(path.join(dir, "srv.key")), cert = readFileSync(path.join(dir, "srv.pem"));
    server = net.createServer((raw) => {
      open.push(raw);
      raw.once("data", () => {
        raw.write("S"); // SSLRequest accepted: the next bytes are TLS
        const secure = new tls.TLSSocket(raw, { isServer: true, key, cert });
        secure.on("error", () => {});
        secure.once("data", () => secure.write(Buffer.concat([Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]), Buffer.from([0x5a, 0, 0, 0, 5, 0x49])])));
      });
      raw.on("error", () => {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(() => { for (const s of open) s.destroy(); server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  const connect = async (extraCa: string | null) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_EXTRA_CA_CERTS;
    if (extraCa) env.NODE_EXTRA_CA_CERTS = extraCa;
    // The host name in the URL is what the certificate is checked against; the socket goes to the local test server.
    const code = `
      import net from "node:net"; import pg from "pg"; import { pgConfig } from "./db/tls.mjs";
      const c = new pg.Client(pgConfig("postgresql://u:p@${HOST}:5432/d?sslmode=require", "DATABASE_URL_APP", { stream: () => { const s = new net.Socket(); const go = s.connect.bind(s); s.connect = () => go(${port}, "127.0.0.1"); return s; } }));
      try { await c.connect(); console.log("connected"); c.end(); } catch (e) { console.log("failed: " + e.message); }
      process.exit(0);`;
    return (await run(process.execPath, ["--input-type=module", "-e", code], { cwd: process.cwd(), env, timeout: 20_000 })).stdout.trim();
  };

  it("connects when NODE_EXTRA_CA_CERTS names the authority", async () => {
    expect(await connect(path.join(dir, "ca.pem"))).toBe("connected");
  });
  it("is refused, with a certificate error, when it does not", async () => {
    expect(await connect(null)).toMatch(/^failed: .*(self[- ]signed|unable to (verify|get local issuer)|certificate)/i);
  });
});
