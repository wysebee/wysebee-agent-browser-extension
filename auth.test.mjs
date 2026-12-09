// auth.js: signing in to Wysebee from the extension, so pairing needs no code.
import test from "node:test";
import assert from "node:assert/strict";
import {
  OFFERS,
  SCOPE,
  WEB_CONFIG,
  CLAIM,
  accountOf,
  authorizeUrl,
  claimRequest,
  discoveryRequest,
  endpointsOf,
  makePkce,
  offerOf,
  offerRequest,
  parseRedirect,
  randomString,
  signInModeOf,
  tokenRequest,
  webConfigRequest,
} from "./auth.js";

const S = "https://cloud.example.test";
const b64url = (text) => Buffer.from(text).toString("base64url");
const jwt = (claims) => `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(claims))}.sig`;

test("the web config and discovery are plain GETs", () => {
  assert.deepEqual(webConfigRequest(S), { url: `${S}${WEB_CONFIG}`, init: { method: "GET", headers: { Accept: "application/json" } } });
  assert.equal(WEB_CONFIG, "/api/v1/web/config");
  assert.equal(discoveryRequest("https://id.example.test/").url, "https://id.example.test/.well-known/openid-configuration");
});

test("the sign-in mode follows the cloud's web config", () => {
  const auth = { issuer: "https://id.example.test", client_id: "abc", audience: "https://wysebee.ai/api", connection: "email" };
  assert.deepEqual(signInModeOf({ edition: "cloud", auth }), {
    mode: "oidc",
    issuer: "https://id.example.test/",
    clientId: "abc",
    audience: "https://wysebee.ai/api",
    connection: "email",
  });
  // An issuer already ending in "/" is kept; no audience or connection is "".
  assert.deepEqual(signInModeOf({ auth: { issuer: "https://id.example.test/", client_id: "abc", audience: null } }), {
    mode: "oidc",
    issuer: "https://id.example.test/",
    clientId: "abc",
    audience: "",
    connection: "",
  });
  // Self-hosted: open with no sign-in, else (an access token) a code.
  assert.deepEqual(signInModeOf({ edition: "selfhost", auth: { mode: "none", issuer: null, client_id: null } }), { mode: "open" });
  assert.deepEqual(signInModeOf({ edition: "selfhost", auth: { mode: "token", issuer: null, client_id: null } }), { mode: "code" });
  // No sign-in configured, half a config, or no config at all: a code.
  assert.deepEqual(signInModeOf({ edition: "cloud", auth: { issuer: null, client_id: null } }), { mode: "code" });
  assert.deepEqual(signInModeOf({ auth: { issuer: "https://id.example.test", client_id: "" } }), { mode: "code" });
  assert.deepEqual(signInModeOf({ auth: { issuer: 7, client_id: "abc" } }), { mode: "code" });
  assert.deepEqual(signInModeOf(null), { mode: "code" });
  assert.deepEqual(signInModeOf("config"), { mode: "code" });
  assert.deepEqual(signInModeOf({ edition: "selfhost" }), { mode: "code" });
});

test("the endpoints come from discovery, on https or this computer only", () => {
  const good = { authorization_endpoint: "https://id.example.test/authorize", token_endpoint: "https://id.example.test/oauth/token" };
  assert.deepEqual(endpointsOf(good), { authorize: good.authorization_endpoint, token: good.token_endpoint });
  const local = { authorization_endpoint: "http://localhost:8000/mock-auth/authorize", token_endpoint: "http://127.0.0.1:8000/mock-auth/oauth/token" };
  assert.deepEqual(endpointsOf(local), { authorize: local.authorization_endpoint, token: local.token_endpoint });
  assert.equal(endpointsOf({ ...good, token_endpoint: "http://id.example.test/oauth/token" }), null);
  assert.equal(endpointsOf({ ...good, authorization_endpoint: "not a url" }), null);
  assert.equal(endpointsOf({ authorization_endpoint: good.authorization_endpoint }), null);
  assert.equal(endpointsOf({ token_endpoint: good.token_endpoint }), null);
  assert.equal(endpointsOf(null), null);
});

test("random strings and PKCE pairs are URL-safe, and the challenge is the verifier's SHA-256", async () => {
  const fixed = (bytes) => bytes.fill(251);
  assert.equal(randomString(3, fixed), "-_v7");
  assert.match(randomString(), /^[A-Za-z0-9_-]{43}$/);
  const { verifier, challenge } = await makePkce(fixed);
  assert.equal(verifier, Buffer.alloc(32, 251).toString("base64url"));
  const { createHash } = await import("node:crypto");
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
  const real = await makePkce();
  assert.match(real.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.match(real.challenge, /^[A-Za-z0-9_-]{43}$/);
});

test("the sign-in page asks for a code with PKCE, the API, and sign-up or a fresh sign-in when wanted", () => {
  const base = { clientId: "abc", redirectUri: "https://ext.chromiumapp.org/", challenge: "ch", state: "st" };
  const plain = new URL(authorizeUrl("https://id.example.test/authorize?ui=1", { ...base, audience: "", connection: "" }));
  assert.equal(plain.origin + plain.pathname, "https://id.example.test/authorize");
  assert.deepEqual(Object.fromEntries(plain.searchParams), {
    ui: "1",
    response_type: "code",
    client_id: "abc",
    redirect_uri: "https://ext.chromiumapp.org/",
    scope: SCOPE,
    state: "st",
    code_challenge: "ch",
    code_challenge_method: "S256",
  });
  const full = new URL(authorizeUrl("https://id.example.test/authorize", { ...base, audience: "https://wysebee.ai/api", connection: "email", intent: "sign_up", fresh: true }));
  assert.equal(full.searchParams.get("audience"), "https://wysebee.ai/api");
  assert.equal(full.searchParams.get("connection"), "email");
  assert.equal(full.searchParams.get("screen_hint"), "signup");
  assert.equal(full.searchParams.get("prompt"), "login");
  assert.ok(!SCOPE.includes("offline_access"), "nothing kept: no refresh token asked for");
});

test("the redirect gives the code only when its state is ours", () => {
  const r = "https://ext.chromiumapp.org/";
  assert.deepEqual(parseRedirect(`${r}?code=c1&state=st`, "st"), { code: "c1" });
  assert.deepEqual(parseRedirect(`${r}?code=c1&state=other`, "st"), { error: "state" });
  assert.deepEqual(parseRedirect(`${r}?state=st`, "st"), { error: "failed" });
  assert.deepEqual(parseRedirect(`${r}?error=access_denied&state=st`, "st"), { error: "cancelled" });
  assert.deepEqual(parseRedirect(`${r}?error=server_error&state=st`, "st"), { error: "failed" });
  assert.deepEqual(parseRedirect("not a url", "st"), { error: "failed" });
  assert.deepEqual(parseRedirect(undefined, "st"), { error: "failed" });
});

test("the token request sends the code and its verifier, form-encoded", () => {
  const r = tokenRequest("https://id.example.test/oauth/token", { clientId: "abc", code: "c1", verifier: "v1", redirectUri: "https://ext.chromiumapp.org/" });
  assert.equal(r.url, "https://id.example.test/oauth/token");
  assert.equal(r.init.method, "POST");
  assert.equal(r.init.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(r.init.body)), {
    grant_type: "authorization_code",
    client_id: "abc",
    code: "c1",
    code_verifier: "v1",
    redirect_uri: "https://ext.chromiumapp.org/",
  });
});

test("who signed in is read from the ID token, never trusted beyond showing it", () => {
  assert.deepEqual(accountOf(jwt({ email: "ana@example.test", name: "Ana Lima" })), { email: "ana@example.test", name: "Ana Lima" });
  // A name that is the email is not said twice; non-strings are dropped; UTF-8 is kept.
  assert.deepEqual(accountOf(jwt({ email: "ana@example.test", name: "ana@example.test" })), { email: "ana@example.test", name: "" });
  assert.deepEqual(accountOf(jwt({ email: 7, name: "李娜" })), { email: "", name: "李娜" });
  assert.deepEqual(accountOf("not.a-token"), { email: "", name: "" });
  assert.deepEqual(accountOf(undefined), { email: "", name: "" });
});

test("an offer is asked for with the person's token, or with none on an open server", () => {
  const signed = offerRequest(S, "tok");
  assert.equal(signed.url, `${S}${OFFERS}`);
  assert.equal(OFFERS, "/api/v1/browser-links/offers");
  assert.equal(signed.init.method, "POST");
  assert.equal(signed.init.headers.Authorization, "Bearer tok");
  assert.equal(offerRequest(S, "").init.headers.Authorization, undefined);
  assert.deepEqual(offerOf({ token: "t1", expires_in: 60 }, 1000), { token: "t1", expiresAt: 61_000 });
  assert.deepEqual(offerOf({ token: "t1" }, 0), { token: "t1", expiresAt: 600_000 });
  assert.equal(offerOf({ token: "" }, 0), null);
  assert.equal(offerOf(null, 0), null);
});

test("a claim is made as the signed-in person, with reconnect only when asked", () => {
  const r = claimRequest(S, "tok", { code: "ABCD2345", name: "Research", reconnect: true });
  assert.equal(r.url, `${S}${CLAIM}`);
  assert.equal(CLAIM, "/api/v1/browser-links/claim");
  assert.equal(r.init.method, "POST");
  assert.equal(r.init.headers.Authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(r.init.body), { code: "ABCD2345", name: "Research", reconnect: true });
  // Replacing the browser that holds it: only with reconnect.
  assert.deepEqual(JSON.parse(claimRequest(S, "tok", { code: "C", name: "R", reconnect: true, replace: true }).init.body), { code: "C", name: "R", reconnect: true, replace: true });
  assert.deepEqual(JSON.parse(claimRequest(S, "tok", { code: "C", name: "R", replace: true }).init.body), { code: "C", name: "R" });
  const open = claimRequest(S, "", { code: "ABCD2345", name: "Research" });
  assert.equal(open.init.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(open.init.body), { code: "ABCD2345", name: "Research" });
});
