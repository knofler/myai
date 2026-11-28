/**
 * Auth0 OIDC sign-in — authorization code + PKCE (S256), the fleet standard
 * (config/auth0_apps.txt + scripts/auth0_provision.sh; skill: add-auth0).
 *
 * ADDITIVE to the single-operator password login (app/lib/operator-auth.ts):
 * a verified Auth0 identity is exchanged for the SAME operator session cookie,
 * so proxy.ts needs no second code path.
 *
 * ── FAIL CLOSED ─────────────────────────────────────────────────────────────
 * Enabled only when ALL of these are set (server-only env, never NEXT_PUBLIC_):
 *   AUTH0_ISSUER          https://<tenant>.auth0.com/   (trailing slash normalised)
 *   AUTH0_CLIENT_ID
 *   AUTH0_CLIENT_SECRET
 *   AUTH0_ALLOWED_EMAILS  comma list of emails allowed to become the operator
 *   MYAI_ADMIN_SESSION_SECRET  signs the operator session (shared with password login)
 * Anything missing → the button is hidden and /api/auth/auth0/start is a 404.
 * An empty allowlist admits NOBODY: a public Auth0 sign-up must never mint a
 * control-plane session.
 *
 * Web Crypto only (no jose / node:crypto), matching operator-auth.ts.
 * The id_token is verified against the tenant's JWKS: RS256 only, kid match,
 * iss, aud, exp/nbf (60 s skew), nonce, and email_verified === true.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export const AUTH0_TX_COOKIE = "myai_auth0_tx";
export const AUTH0_TX_MAX_AGE = 600;
export const AUTH0_CALLBACK_PATH = "/api/auth/callback/auth0";
const CLOCK_SKEW_SECONDS = 60;

export interface Auth0Config {
  issuer: string;
  clientId: string;
  clientSecret: string;
  allowedEmails: string[];
}

export interface OidcDiscovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

export interface Auth0TxPayload {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
}

export interface VerifiedAuth0User {
  email: string;
  name: string;
  sub: string;
}

// ── config ───────────────────────────────────────────────────────────────

export function normalizeIssuer(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

export function parseAllowedEmails(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@"));
}

export function getAuth0Config(): Auth0Config | null {
  const issuer = process.env.AUTH0_ISSUER?.trim();
  const clientId = process.env.AUTH0_CLIENT_ID?.trim();
  const clientSecret = process.env.AUTH0_CLIENT_SECRET?.trim();
  const allowedEmails = parseAllowedEmails(process.env.AUTH0_ALLOWED_EMAILS);
  if (!issuer || !clientId || !clientSecret) return null;
  if (allowedEmails.length === 0) return null;
  if (!process.env.MYAI_ADMIN_SESSION_SECRET) return null;
  return { issuer: normalizeIssuer(issuer), clientId, clientSecret, allowedEmails };
}

export function auth0Configured(): boolean {
  return getAuth0Config() !== null;
}

export function emailAllowed(email: string, cfg: Pick<Auth0Config, "allowedEmails">): boolean {
  return cfg.allowedEmails.includes(email.trim().toLowerCase());
}

// ── request helpers ──────────────────────────────────────────────────────

export function auth0RedirectUri(origin: string): string {
  return `${origin}${AUTH0_CALLBACK_PATH}`;
}

/**
 * The public origin the browser used. Behind Vercel/Docker the Host is the
 * proxy's, so prefer x-forwarded-*. The redirect_uri built from it must be in
 * the Auth0 app's callback list, which is the allowlist that makes trusting
 * the header safe: Auth0 refuses any origin it was not told about.
 */
export function originOf(req: Request): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const local = host?.startsWith("localhost") || host?.startsWith("127.0.0.1");
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ??
    (local ? "http" : new URL(req.url).protocol.replace(":", ""));
  return host ? `${proto}://${host}` : new URL(req.url).origin;
}

/** Only same-site relative paths survive the round trip (no open redirect). */
export function safeNext(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  return raw;
}

export function readCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const prefix = `${name}=`;
  const match = cookieHeader.split(/;\s*/).find((part) => part.startsWith(prefix));
  if (!match) return undefined;
  const raw = match.slice(prefix.length);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function auth0TxCookieOptions(maxAge = AUTH0_TX_MAX_AGE) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production" && process.env.MYAI_E2E_INSECURE_COOKIES !== "1",
    path: AUTH0_CALLBACK_PATH,
    maxAge,
  };
}

// ── base64url + randomness + PKCE ────────────────────────────────────────

export function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function randomToken(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
  return toBase64Url(new Uint8Array(digest));
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

// ── transaction cookie: <payloadB64url>.<hmacB64url>, 10-minute lifetime ─

async function txKey(clientSecret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(`myai:auth0-tx:${clientSecret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

export async function signAuth0Tx(payload: Auth0TxPayload, clientSecret: string, nowMs = Date.now()): Promise<string> {
  const body = toBase64Url(
    enc.encode(JSON.stringify({ ...payload, exp: Math.floor(nowMs / 1000) + AUTH0_TX_MAX_AGE })),
  );
  const sig = await crypto.subtle.sign("HMAC", await txKey(clientSecret), enc.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyAuth0Tx(
  token: string | undefined,
  clientSecret: string,
  nowMs = Date.now(),
): Promise<Auth0TxPayload | null> {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  try {
    const expected = new Uint8Array(
      await crypto.subtle.sign("HMAC", await txKey(clientSecret), enc.encode(body)),
    );
    if (!timingSafeEqual(fromBase64Url(token.slice(dot + 1)), expected)) return null;
    const p = JSON.parse(dec.decode(fromBase64Url(body))) as Record<string, unknown>;
    const { state, nonce, verifier, next, exp } = p;
    if (typeof state !== "string" || typeof nonce !== "string" || typeof verifier !== "string") return null;
    if (!state || !nonce || !verifier) return null;
    if (typeof exp !== "number" || exp * 1000 <= nowMs) return null;
    return { state, nonce, verifier, next: safeNext(typeof next === "string" ? next : "/") };
  } catch {
    return null;
  }
}

// ── OIDC discovery + id_token verification ───────────────────────────────

export async function fetchOidcDiscovery(issuer: string): Promise<OidcDiscovery> {
  const res = await fetch(`${normalizeIssuer(issuer)}.well-known/openid-configuration`, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`OIDC discovery failed (${res.status})`);
  const doc = (await res.json()) as Partial<OidcDiscovery>;
  if (
    typeof doc.authorization_endpoint !== "string" ||
    typeof doc.token_endpoint !== "string" ||
    typeof doc.jwks_uri !== "string"
  ) {
    throw new Error("OIDC discovery document is missing required endpoints");
  }
  return {
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
  };
}

interface Jwk extends JsonWebKey {
  kid?: string;
}

async function fetchJwks(jwksUri: string): Promise<Jwk[]> {
  const res = await fetch(jwksUri, { headers: { accept: "application/json" }, cache: "no-store" });
  if (!res.ok) throw new Error(`JWKS fetch failed (${res.status})`);
  const doc = (await res.json()) as { keys?: Jwk[] };
  return Array.isArray(doc.keys) ? doc.keys : [];
}

export async function verifyAuth0IdToken(
  idToken: string,
  opts: { issuer: string; clientId: string; nonce: string; jwksUri: string; nowMs?: number; keys?: Jwk[] },
): Promise<VerifiedAuth0User> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("malformed id_token");
  const [h, p, s] = parts as [string, string, string];

  const header = JSON.parse(dec.decode(fromBase64Url(h))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256") throw new Error("unexpected id_token alg");

  const keys = opts.keys ?? (await fetchJwks(opts.jwksUri));
  const jwk = keys.find((k) => k.kty === "RSA" && (!header.kid || k.kid === header.kid));
  if (!jwk) throw new Error("no matching signing key");

  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    fromBase64Url(s) as unknown as BufferSource,
    enc.encode(`${h}.${p}`),
  );
  if (!ok) throw new Error("bad id_token signature");

  const c = JSON.parse(dec.decode(fromBase64Url(p))) as Record<string, unknown>;
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (c.iss !== normalizeIssuer(opts.issuer)) throw new Error("issuer mismatch");
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(opts.clientId)) throw new Error("audience mismatch");
  if (typeof c.exp !== "number" || c.exp + CLOCK_SKEW_SECONDS <= now) throw new Error("id_token expired");
  if (typeof c.nbf === "number" && c.nbf - CLOCK_SKEW_SECONDS > now) throw new Error("id_token not yet valid");
  if (c.nonce !== opts.nonce) throw new Error("nonce mismatch");
  if (c.email_verified !== true) throw new Error("email is not verified");

  const email = typeof c.email === "string" ? c.email.trim().toLowerCase() : "";
  if (!email.includes("@")) throw new Error("verified email claim is missing");
  const name = typeof c.name === "string" && c.name.trim() ? c.name.trim() : email.split("@")[0] || "operator";
  const sub = typeof c.sub === "string" ? c.sub : "";
  return { email, name, sub };
}
