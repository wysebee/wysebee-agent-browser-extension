// Signing in to Wysebee from the extension, so pairing needs no code (2026-12-09).
//
// Pure, like link.js: requests are built here and sent by the worker (background.js), so
// `node --test` covers every rule. The flow:
//
//   GET  <cloud>/api/v1/web/config          which sign-in the cloud has (signInModeOf)
//   GET  <issuer>.well-known/openid-configuration   where to sign in (endpointsOf)
//   chrome.identity.launchWebAuthFlow(authorizeUrl)  the person signs in or signs up
//   POST <token endpoint> (code + PKCE)     the person's tokens (tokenRequest)
//   POST <cloud>/api/v1/browser-links/offers (Bearer)   a pairing offered to this browser
//   POST <cloud>/api/v1/browser-links/start (offer)     paired at once, as a new agent
//
// The extension signs in as the website does: the cloud's own Auth0 application (the web
// config's client_id), authorization code + PKCE, asking for the cloud's API as
// `audience`. The redirect is the extension's own (https://<extension id>.chromiumapp.org/),
// which the Auth0 application must allow. The access token is used for the offer and, when
// the person chooses to reconnect an agent of the name they gave, for that claim: it is kept
// in memory (session storage) only until the pairing is made or the offer runs out, and never
// on disk. The pairing's own secret is what the extension talks to the cloud with.
//
// A self-hosted server with no sign-in ("none") offers without a token. A server whose
// sign-in the extension cannot do (a self-hosted access token, or none configured) pairs
// with a code typed in Wysebee, as before.

export const WEB_CONFIG = "/api/v1/web/config";
export const OFFERS = "/api/v1/browser-links/offers";
export const CLAIM = "/api/v1/browser-links/claim";

/** What the extension asks for: who the person is, and the cloud's API. Nothing offline. */
export const SCOPE = "openid profile email";

/** GET the cloud's web config: its edition and sign-in (apps/cloud/web.py). */
export function webConfigRequest(server) {
  return { url: `${server}${WEB_CONFIG}`, init: { method: "GET", headers: { Accept: "application/json" } } };
}

/**
 * How this cloud is signed in to, from its web config:
 *   "oidc" — an OpenID provider (Auth0): `{mode, issuer, clientId, audience, connection}`;
 *   "open" — a self-hosted server with no sign-in: anyone here is its owner;
 *   "code" — none the extension can do: pair with a code instead.
 */
export function signInModeOf(config) {
  const auth = config && typeof config === "object" ? config.auth : null;
  if (auth && typeof auth.issuer === "string" && auth.issuer && typeof auth.client_id === "string" && auth.client_id) {
    return {
      mode: "oidc",
      issuer: auth.issuer.endsWith("/") ? auth.issuer : `${auth.issuer}/`,
      clientId: auth.client_id,
      audience: typeof auth.audience === "string" ? auth.audience : "",
      connection: typeof auth.connection === "string" ? auth.connection : "",
    };
  }
  if (config?.edition === "selfhost" && auth?.mode === "none") return { mode: "open" };
  return { mode: "code" };
}

/** GET the issuer's OpenID configuration. */
export function discoveryRequest(issuer) {
  return { url: `${issuer}.well-known/openid-configuration`, init: { method: "GET", headers: { Accept: "application/json" } } };
}

/** The authorize and token endpoints from the discovery document; null when it has none. */
export function endpointsOf(discovery) {
  const authorize = discovery?.authorization_endpoint;
  const token = discovery?.token_endpoint;
  if (typeof authorize !== "string" || typeof token !== "string") return null;
  try {
    const a = new URL(authorize);
    const t = new URL(token);
    if (![a, t].every((u) => u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1")) return null;
  } catch {
    return null;
  }
  return { authorize, token };
}

function base64url(bytes) {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A random URL-safe string of `bytes` random bytes. */
export function randomString(bytes = 32, random = (b) => crypto.getRandomValues(b)) {
  return base64url(random(new Uint8Array(bytes)));
}

/** A PKCE pair: the verifier kept here, and its S256 challenge sent to the provider. */
export async function makePkce(random, subtle = crypto.subtle) {
  const verifier = randomString(32, random);
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

/**
 * The provider's sign-in page. `intent` "sign_up" opens Auth0's sign-up form
 * (`screen_hint=signup`); `fresh` asks for the person again (`prompt=login`), after a sign
 * out, so another account can be chosen.
 */
export function authorizeUrl(endpoint, { clientId, redirectUri, audience, connection, challenge, state, intent = "sign_in", fresh = false }) {
  const url = new URL(endpoint);
  const params = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  };
  if (audience) params.audience = audience;
  if (connection) params.connection = connection;
  if (intent === "sign_up") params.screen_hint = "signup";
  if (fresh) params.prompt = "login";
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * The code the provider sent back to `redirectUri`, or why there is none:
 * `{code}` or `{error}` ("cancelled" when the person said no, "state" when it is not ours).
 */
export function parseRedirect(redirected, state) {
  let url;
  try {
    url = new URL(String(redirected ?? ""));
  } catch {
    return { error: "failed" };
  }
  const params = url.searchParams;
  if (params.get("error")) return { error: params.get("error") === "access_denied" ? "cancelled" : "failed" };
  if (params.get("state") !== state) return { error: "state" };
  const code = params.get("code");
  return code ? { code } : { error: "failed" };
}

/** POST the code and its PKCE verifier to the token endpoint. */
export function tokenRequest(endpoint, { clientId, code, verifier, redirectUri }) {
  return {
    url: endpoint,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri }).toString(),
    },
  };
}

/**
 * Who signed in, from the ID token's claims, for the side panel to show: `{email, name}`.
 * Read, not verified: it is only shown here, and the cloud checks the access token itself.
 */
export function accountOf(idToken) {
  try {
    const part = String(idToken ?? "").split(".")[1];
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0))));
    const email = typeof claims.email === "string" ? claims.email : "";
    const name = typeof claims.name === "string" && claims.name !== email ? claims.name : "";
    return { email, name };
  } catch {
    return { email: "", name: "" };
  }
}

/** POST /offers: a pairing offered to this browser, by the person the token is (or, on an
 * open self-hosted server, its owner: no token). */
export function offerRequest(server, accessToken) {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return { url: `${server}${OFFERS}`, init: { method: "POST", headers, body: "{}" } };
}

/**
 * POST /claim as the signed-in person (or, on an open self-hosted server, its owner): give
 * the link waiting with `code` to them. With `reconnect`, to the agent of that name, which
 * the cloud allows only for an agent made for this kind of device that no browser holds now
 * — what the person confirmed here after a `name_taken` (2026-12-09). With `replace` too, an
 * agent another of the person's browsers holds is given to this one, that browser unpaired.
 */
export function claimRequest(server, accessToken, { code, name, reconnect = false, replace = false }) {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const body = { code, name };
  if (reconnect) body.reconnect = true;
  // With `replace`, the browser that holds the agent now is unpaired first (2026-12-09).
  if (reconnect && replace) body.replace = true;
  return { url: `${server}${CLAIM}`, init: { method: "POST", headers, body: JSON.stringify(body) } };
}

/** The offer's token and when it runs out (ms), from /offers' answer; null when none. */
export function offerOf(body, now) {
  if (!body || typeof body.token !== "string" || !body.token) return null;
  const seconds = Number(body.expires_in) > 0 ? Number(body.expires_in) : 600;
  return { token: body.token, expiresAt: now + seconds * 1000 };
}
