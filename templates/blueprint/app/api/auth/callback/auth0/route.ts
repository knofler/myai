/**
 * GET /api/auth/callback/auth0 — finish Auth0 sign-in.
 *
 * Verifies the sealed transaction cookie and state, exchanges the code with
 * the PKCE verifier, verifies the id_token (RS256/JWKS, iss, aud, exp, nonce,
 * email_verified), then mints the SAME operator session the password login
 * mints, but only when the verified email is in AUTH0_ALLOWED_EMAILS.
 * Every failure lands on /login?error=<code>, never a stack trace.
 */
import { NextResponse } from "next/server";
import {
  AUTH0_TX_COOKIE,
  auth0RedirectUri,
  auth0TxCookieOptions,
  emailAllowed,
  fetchOidcDiscovery,
  getAuth0Config,
  originOf,
  readCookieValue,
  verifyAuth0IdToken,
  verifyAuth0Tx,
} from "@/app/lib/auth0";
import { OPERATOR_COOKIE, OPERATOR_SESSION_SECONDS, issueOperatorToken } from "@/app/lib/operator-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const COOKIE_SECURE =
  process.env.NODE_ENV === "production" && process.env.MYAI_E2E_INSECURE_COOKIES !== "1";

function fail(origin: string, code: string) {
  const res = NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(code)}`, 302);
  res.cookies.set(AUTH0_TX_COOKIE, "", auth0TxCookieOptions(0));
  return res;
}

export async function GET(req: Request) {
  const origin = originOf(req);
  const cfg = getAuth0Config();
  if (!cfg) return fail(origin, "auth0_not_configured");

  const url = new URL(req.url);
  if (url.searchParams.get("error")) return fail(origin, "auth0_denied");

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const tx = await verifyAuth0Tx(readCookieValue(req.headers.get("cookie"), AUTH0_TX_COOKIE), cfg.clientSecret);
  if (!code || !state || !tx || tx.state !== state) return fail(origin, "auth0_state");

  let user;
  try {
    const discovery = await fetchOidcDiscovery(cfg.issuer);
    const tokenRes = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        code_verifier: tx.verifier,
        redirect_uri: auth0RedirectUri(origin),
      }),
      cache: "no-store",
    });
    if (!tokenRes.ok) return fail(origin, "auth0_token");
    const tokens = (await tokenRes.json()) as { id_token?: unknown };
    if (typeof tokens.id_token !== "string") return fail(origin, "auth0_token");
    user = await verifyAuth0IdToken(tokens.id_token, {
      issuer: cfg.issuer,
      clientId: cfg.clientId,
      nonce: tx.nonce,
      jwksUri: discovery.jwks_uri,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    return fail(origin, msg.includes("verified") ? "auth0_email_unverified" : "auth0_verify");
  }

  if (!emailAllowed(user.email, cfg)) return fail(origin, "auth0_not_allowed");

  const token = await issueOperatorToken(user.email);
  if (!token) return fail(origin, "session_unavailable");

  const res = NextResponse.redirect(`${origin}${tx.next}`, 302);
  res.cookies.set(OPERATOR_COOKIE, token, {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: "lax",
    path: "/",
    maxAge: OPERATOR_SESSION_SECONDS,
  });
  res.cookies.set(AUTH0_TX_COOKIE, "", auth0TxCookieOptions(0));
  return res;
}
