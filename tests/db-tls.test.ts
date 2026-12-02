import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import pg from "pg";
import { classifyDbError } from "../core/db-errors";
import { parseEnv } from "../core/env";
import { DbUrlError, isLoopback, pgConfig, resolveTls } from "../db/tls.mjs";

const remote = (q = "") => `postgres://u:p@ep-x-123.eu-central-1.aws.neon.tech/db${q}`;
const local = (q = "", host = "127.0.0.1") => `postgres://u:p@${host}:5432/db${q}`;
const VERIFIED = { rejectUnauthorized: true };

describe("database TLS", () => {
  it.each(["require", "prefer", "allow", "verify-ca", "verify-full"])("a remote host with sslmode=%s is reached over verified TLS", (mode) => {
    const c = pgConfig(remote(`?sslmode=${mode}`), "DATABASE_URL_APP");
    expect(c.ssl).toEqual(VERIFIED);
    expect(c.connectionString).not.toMatch(/sslmode/);
  });

  it("a remote host with no sslmode is verified too, so omitting the parameter is not a downgrade", () => {
    expect(pgConfig(remote(), "DATABASE_URL_APP").ssl).toEqual(VERIFIED);
  });

  it.each(["disable", "no-verify"])("a remote host with sslmode=%s is refused, naming the variable and the host", (mode) => {
    expect(() => pgConfig(remote(`?sslmode=${mode}`), "DATABASE_URL_OWNER")).toThrow(/DATABASE_URL_OWNER.*sslmode=.*ep-x-123/);
  });

  it("other parameters in the URL survive, and only the TLS ones are removed", () => {
    const c = pgConfig(remote("?sslmode=require&channel_binding=require&application_name=x"), "DATABASE_URL_APP", { max: 3 });
    expect(new URL(c.connectionString).searchParams.get("channel_binding")).toBe("require");
    expect(new URL(c.connectionString).searchParams.get("application_name")).toBe("x");
    expect(c.max).toBe(3);
  });

  it.each(["127.0.0.1", "localhost", "[::1]", "127.1.2.3"])("loopback host %s may stay unencrypted, whatever sslmode says short of an explicit verification mode", (host) => {
    expect(isLoopback(host)).toBe(true);
    for (const mode of ["", "?sslmode=disable", "?sslmode=require", "?sslmode=prefer"]) expect(pgConfig(local(mode, host), "DATABASE_URL_APP").ssl).toBe(false);
    expect(pgConfig(local("?sslmode=verify-full", host), "DATABASE_URL_APP").ssl).toEqual(VERIFIED);
  });

  it("a host that only starts like a loopback name is not one", () => {
    for (const h of ["localhost.evil.example", "127.0.0.1.evil.example", "notlocalhost"]) expect(isLoopback(h)).toBe(false);
    expect(() => pgConfig(`postgres://u:p@localhost.evil.example/db?sslmode=disable`, "DATABASE_URL_APP")).toThrow(DbUrlError);
  });

  it("parameters that would give the driver its own TLS settings are refused", () => {
    for (const p of ["ssl=true", "sslrootcert=/x", "sslcert=/x", "sslkey=/x", "uselibpqcompat=true"]) expect(() => pgConfig(remote(`?${p}`), "DATABASE_URL_APP")).toThrow(/DATABASE_URL_APP sets/);
  });

  it("an unknown sslmode and a malformed URL are refused with the variable named", () => {
    expect(() => pgConfig(remote("?sslmode=sometimes"), "DATABASE_URL_APP")).toThrow(/DATABASE_URL_APP has sslmode=sometimes/);
    expect(() => pgConfig("not a url", "DATABASE_URL_LISTEN")).toThrow(/DATABASE_URL_LISTEN is not a valid/);
  });

  it("describes the effective mode for each case", () => {
    expect(resolveTls(remote("?sslmode=require"), "V").summary).toBe("verified TLS (sslmode=require applied as verify-full)");
    expect(resolveTls(remote("?sslmode=verify-full"), "V").summary).toBe("verified TLS (sslmode=verify-full)");
    expect(resolveTls(remote(), "V").summary).toBe("verified TLS (sslmode not set)");
    expect(resolveTls(local(), "V").summary).toBe("no TLS, loopback");
  });

  it("a configuration it produced reaches the driver without TLS parameters in the string, and the driver prints no warning", () => {
    const warnings: string[] = [];
    const on = (w: Error) => warnings.push(w.message);
    process.on("warning", on);
    try {
      const c = new pg.Client(pgConfig(remote("?sslmode=require"), "DATABASE_URL_APP"));
      expect((c as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl).toEqual(VERIFIED);
    } finally { process.off("warning", on); }
    expect(warnings).toEqual([]);
  });

  it("the driver does warn on the raw string, so the check above can fail (run in a fresh process: the warning is once per process)", () => {
    const run = (code: string) => execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_OPTIONS: "" } });
    const raw = `import pg from "pg"; process.on("warning", w => console.log("WARNED " + w.message.slice(0, 20))); new pg.Client({ connectionString: ${JSON.stringify(remote("?sslmode=require"))} }); await new Promise(r => setTimeout(r, 50));`;
    const ours = raw.replace(/\{ connectionString: [^}]+\}/, `(await import("./db/tls.mjs")).pgConfig(${JSON.stringify(remote("?sslmode=require"))}, "V")`);
    expect(run(raw)).toMatch(/WARNED SECURITY WARNING/);
    expect(run(ours)).not.toMatch(/WARNED/);
  });

  it("the environment check refuses an unencrypted remote URL and names the variable", () => {
    const base = { NODE_ENV: "test" as const };
    expect(() => parseEnv({ ...base, DATABASE_URL_APP: remote("?sslmode=disable") } as never)).toThrow(/DATABASE_URL_APP has sslmode=disable/);
    expect(() => parseEnv({ ...base, DATABASE_URL_LISTEN: remote("?sslmode=no-verify") } as never)).toThrow(/DATABASE_URL_LISTEN/);
    expect(parseEnv({ ...base, DATABASE_URL_APP: remote("?sslmode=require") } as never).DATABASE_URL_APP).toContain("sslmode=require");
  });

  it("a refused URL is reported as a TLS problem with the full message as its hint", () => {
    let err: unknown;
    try { pgConfig(remote("?sslmode=disable"), "DATABASE_URL_APP"); } catch (e) { err = e; }
    const info = classifyDbError(err, remote());
    expect(info.kind).toBe("tls");
    expect(info.hint).toMatch(/DATABASE_URL_APP/);
  });

  it("no source file builds a client from a raw connection string", () => {
    const skip = new Set(["node_modules", ".next", ".git", "test-results"]);
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { if (skip.has(n)) continue; const f = path.join(d, n); if (statSync(f).isDirectory()) walk(f); else if (/\.(ts|tsx|mjs)$/.test(n)) files.push(f); } };
    walk(path.resolve(__dirname, ".."));
    const offenders = files.filter((f) => !f.endsWith(path.join("db", "tls.mjs")) && !f.endsWith("db-tls.test.ts") && /connectionString:/.test(readFileSync(f, "utf8").replace(/\/\/.*$/gm, "")));
    expect(offenders.map((f) => path.relative(path.resolve(__dirname, ".."), f))).toEqual([]);
  });
});
