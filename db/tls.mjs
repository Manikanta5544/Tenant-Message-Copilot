// The one place that decides how the application talks TLS to Postgres. Every client in the tree (app pool, change-feed listener, migrations,
// scripts, tests) builds its configuration here, so none of them hands a raw `sslmode` to the driver: the driver's reading of `require`,
// `prefer` and `verify-ca` changed between releases, and a future upgrade must not be able to weaken certificate checks silently.
// Plain JavaScript so that the Node scripts which run without a TypeScript loader can use it too; the types are in tls.d.mts.

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;
/** Modes that ask for encryption. Each is treated as full verification: encrypted, certificate chain checked, host name checked. */
const VERIFIED = new Set(["require", "prefer", "allow", "verify-ca", "verify-full"]);
const REFUSED = new Set(["disable", "no-verify"]);
/** Parameters that would give the driver its own TLS settings and override ours. */
const OVERRIDING = ["ssl", "sslcert", "sslkey", "sslrootcert", "sslcrl", "uselibpqcompat"];

export class DbUrlError extends Error {
  constructor(message) { super(message); this.name = "DbUrlError"; }
}

export const isLoopback = (host) => LOOPBACK.test(host);

/** Resolves a database URL to what will actually happen on the wire. Throws DbUrlError, naming `variable`, for anything that is not allowed. */
export function resolveTls(url, variable) {
  let u;
  try { u = new URL(url); } catch { throw new DbUrlError(`${variable} is not a valid connection URL.`); }
  // A Unix-socket URL (`?host=/var/run/postgresql`) has no network host and never leaves the machine.
  const host = u.hostname || (u.searchParams.get("host")?.startsWith("/") ? "localhost" : "");
  const requested = u.searchParams.get("sslmode");
  for (const k of OVERRIDING) {
    if (u.searchParams.has(k)) throw new DbUrlError(`${variable} sets ${k}, which is not supported: TLS settings are applied by the application. Remove ${k} from the URL (a publicly trusted certificate, as Neon and other managed hosts use, needs nothing else). A database behind a private certificate authority is reached by starting the process with NODE_EXTRA_CA_CERTS set to the authority's file; see docs/RUNBOOK.md.`);
  }
  if (requested !== null && !VERIFIED.has(requested) && !REFUSED.has(requested)) throw new DbUrlError(`${variable} has sslmode=${requested}, which is not a Postgres SSL mode. Use verify-full.`);
  if (isLoopback(host)) {
    // Traffic to this machine never leaves it; a verification mode asked for explicitly is still honoured.
    const verified = requested === "verify-full" || requested === "verify-ca";
    return { host, loopback: true, requested, verified, summary: verified ? `verified TLS (sslmode=${requested}), loopback` : `no TLS, loopback${requested ? ` (sslmode=${requested} not applied)` : ""}` };
  }
  if (requested !== null && REFUSED.has(requested)) throw new DbUrlError(`${variable} has sslmode=${requested} for ${host}. A database that is not on this machine must be reached over verified TLS: use sslmode=verify-full or remove sslmode.`);
  const how = requested === null ? "sslmode not set" : requested === "verify-full" ? "sslmode=verify-full" : `sslmode=${requested} applied as verify-full`;
  return { host, loopback: false, requested, verified: true, summary: `verified TLS (${how})` };
}

/** Client or pool configuration for `url`: the string without any TLS parameter, and TLS stated explicitly. `extra` is merged in unchanged. */
export function pgConfig(url, variable, extra = {}) {
  const t = resolveTls(url, variable);
  const u = new URL(url);
  u.searchParams.delete("sslmode");
  return { ...extra, connectionString: u.toString(), ssl: t.verified ? { rejectUnauthorized: true } : false };
}
