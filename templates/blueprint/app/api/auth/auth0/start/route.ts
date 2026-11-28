/**
 * GET /api/auth/auth0/start?next=/path — begin Auth0 sign-in (code + PKCE).
 *
 * Mints state, nonce and a PKCE verifier, seals them in a short-lived HMAC'd
 * cookie scoped to the callback path, and 302s to the tenant's authorize
 * endpoint. 404 when Auth0 is not fully configured (see app/lib/auth0.ts).
 */
import { NextResponse } from "next/server";
import {
  AUTH0_TX_COOKIE,
  auth0RedirectUri,
  auth0TxCookieOptions,
  fetchOidcDiscovery,
  getAuth0Config,
  originOf,
  pkceChallenge,
  randomToken,
  safeNext,
  signAuth0Tx,
} from "@/app/lib/auth0";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const cfg = getAuth0Config();
  if (!cfg) {
    return NextResponse.json({ error: "Auth0 sign-in is not configured" }, { status: 404 });
  }

  let discovery;
  try {
    discovery = await fetchOidcDiscovery(cfg.issuer);
  } catch {
    return NextResponse.json({ error: "Auth0 is unreachable" }, { status: 502 });
  }

  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  const next = safeNext(new URL(req.url).searchParams.get("next"));

  const authorize = new URL(discovery.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: auth0RedirectUri(originOf(req)),
    scope: "openid profile email",
    state,
    nonce,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();

  const res = NextResponse.redirect(authorize.toString(), 302);
  res.cookies.set(
    AUTH0_TX_COOKIE,
    await signAuth0Tx({ state, nonce, verifier, next }, cfg.clientSecret),
    auth0TxCookieOptions(),
  );
  return res;
}
