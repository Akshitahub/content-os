// The direct Instagram connector's login (lib/social/meta-instagram-client.ts)
// on the Instagram API with Unified Login, against stubbed Meta responses:
// the login URL carries the Meta app id, config id, redirect URL and state;
// the code exchange uses graph.facebook.com with the Meta app secret; the
// shared Instagram account and client business id are read back; a token
// with no expires_in is stored as never expiring; and tokens/secrets never
// reach a log line.
//   npx tsx scripts/test-meta-unified-login.ts
import assert from "node:assert/strict"

let passed = 0
async function test(name: string, fn: () => Promise<void> | void) {
  await fn()
  passed++
  console.log(`ok - ${name}`)
}

process.env.META_APP_ID = "1979309220114505"
process.env.META_APP_SECRET = "meta-app-secret"
process.env.META_INSTAGRAM_CONFIG_ID = "1189288040419140"

const TOKEN = "EAAB-system-user-token"
const REDIRECT = "https://www.socioposts.com/api/v1/social/instagram-direct/callback"
const calls: URL[] = []
const logged: string[] = []
for (const k of ["log", "error"] as const) {
  const orig = console[k]
  console[k] = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); if (k === "log") orig(...args) }
}

let accounts: unknown[] = [{ id: "17841400000000001", username: "socioposts" }]
let tokenBody: Record<string, unknown> = { access_token: TOKEN, token_type: "bearer" }

globalThis.fetch = (async (input: string | URL) => {
  const url = new URL(String(input))
  calls.push(url)
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  if (url.pathname === "/v26.0/oauth/access_token") {
    return url.searchParams.get("code") === "good-code" ? json(tokenBody) : json({ error: { message: "Invalid verification code format.", code: 100 } }, 400)
  }
  if (url.pathname === "/v26.0/me") return json({ id: "app-scoped-1", client_business_id: "123456789" })
  if (url.pathname === "/v26.0/me/assigned_instagram_accounts") return json({ data: accounts })
  if (url.pathname === "/v26.0/revoked-ig/media") return json({ error: { message: "Error validating access token: The user has not authorized application.", type: "OAuthException", code: 190 } }, 400)
  if (url.pathname === "/v26.0/busy-ig/media") return json({ error: { message: "Media upload failed", code: 9004 } }, 400)
  return json({ error: { message: `unexpected ${url.pathname}` } }, 404)
}) as typeof fetch

async function main() {
  const { buildAuthorizeUrl, exchangeCode, publishImage, NO_INSTAGRAM_ACCOUNT_ERROR } = await import("../lib/social/meta-instagram-client")

  await test("the login URL is Facebook's dialog with the Meta app id, config id, redirect URL and state", () => {
    const r = buildAuthorizeUrl("signed.state", REDIRECT)
    assert.ok(r.ok)
    const url = new URL(r.url)
    assert.equal(url.origin + url.pathname, "https://www.facebook.com/dialog/oauth")
    assert.equal(url.searchParams.get("client_id"), "1979309220114505")
    assert.equal(url.searchParams.get("config_id"), "1189288040419140")
    assert.equal(url.searchParams.get("redirect_uri"), REDIRECT)
    assert.equal(url.searchParams.get("response_type"), "code")
    assert.equal(url.searchParams.get("state"), "signed.state")
    assert.equal(url.searchParams.get("override_default_response_type"), "true")
    assert.equal(url.searchParams.get("prompt"), "login")
    assert.equal(url.searchParams.get("scope"), null, "permissions come from the configuration, not a scope")
  })

  await test("the code exchange returns the token, the shared account and the business id", async () => {
    const r = await exchangeCode("good-code", REDIRECT)
    assert.ok(r.ok)
    assert.equal(r.token, TOKEN)
    assert.equal(r.igUserId, "17841400000000001")
    assert.equal(r.username, "socioposts")
    assert.equal(r.clientBusinessId, "123456789")
    assert.equal(r.expiresAt, null, "a token with no expires_in never expires")
    assert.equal(r.otherAccountCount, 0)
    const exchange = calls.find((u) => u.pathname === "/v26.0/oauth/access_token")!
    assert.equal(exchange.host, "graph.facebook.com")
    assert.equal(exchange.searchParams.get("client_id"), "1979309220114505")
    assert.equal(exchange.searchParams.get("client_secret"), "meta-app-secret")
    assert.equal(exchange.searchParams.get("redirect_uri"), REDIRECT)
  })

  await test("an expires_in from Meta becomes an expiry date", async () => {
    tokenBody = { access_token: TOKEN, expires_in: 3600 }
    const r = await exchangeCode("good-code", REDIRECT)
    assert.ok(r.ok && r.expiresAt)
    const ms = new Date(r.expiresAt).getTime() - Date.now()
    assert.ok(ms > 3500_000 && ms <= 3600_000)
    tokenBody = { access_token: TOKEN }
  })

  await test("several shared accounts: the first is used and the rest are counted", async () => {
    accounts = [{ id: "a1", username: "one" }, { id: "a2", username: "two" }]
    const r = await exchangeCode("good-code", REDIRECT)
    assert.ok(r.ok)
    assert.equal(r.igUserId, "a1")
    assert.equal(r.otherAccountCount, 1)
  })

  await test("no shared Instagram account is its own error", async () => {
    accounts = []
    const r = await exchangeCode("good-code", REDIRECT)
    assert.ok(!r.ok)
    assert.equal(r.error, NO_INSTAGRAM_ACCOUNT_ERROR)
    accounts = [{ id: "17841400000000001", username: "socioposts" }]
  })

  await test("a refused code comes back as Meta's message", async () => {
    const r = await exchangeCode("bad-code", REDIRECT)
    assert.ok(!r.ok)
    assert.equal(r.error, "Invalid verification code format.")
  })

  await test("missing configuration is an error, not a throw", async () => {
    delete process.env.META_INSTAGRAM_CONFIG_ID
    const r = buildAuthorizeUrl("s", REDIRECT)
    assert.ok(!r.ok)
    process.env.META_INSTAGRAM_CONFIG_ID = "1189288040419140"
  })

  await test("a revoked token (OAuthException 190) is flagged so publishing asks for a reconnect", async () => {
    const r = await publishImage("revoked-ig", TOKEN, { imageUrl: "https://cdn/x.jpg", caption: "hi" })
    assert.ok(!r.ok)
    assert.equal(r.tokenInvalid, true)
    const other = await publishImage("busy-ig", TOKEN, { imageUrl: "https://cdn/x.jpg", caption: "hi" })
    assert.ok(!other.ok)
    assert.equal(other.tokenInvalid, undefined, "any other error stays a normal, retryable failure")
  })

  await test("the token and app secret never appear in a log line", () => {
    for (const line of logged) {
      assert.ok(!line.includes(TOKEN), line)
      assert.ok(!line.includes("meta-app-secret"), line)
    }
  })

  console.log(`\n${passed} passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
