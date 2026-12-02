export class DbUrlError extends Error {}
export interface TlsResolution { host: string; loopback: boolean; requested: string | null; verified: boolean; summary: string }
export function isLoopback(host: string): boolean;
/** What will happen on the wire for `url`; throws DbUrlError naming `variable` when the URL is not allowed. */
export function resolveTls(url: string, variable: string): TlsResolution;
export function pgConfig<T extends object>(url: string, variable: string, extra?: T): T & { connectionString: string; ssl: false | { rejectUnauthorized: true } };
