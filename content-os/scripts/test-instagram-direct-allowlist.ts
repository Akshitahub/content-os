import { isInstagramDirectEnabled as on } from "../lib/social/instagram-direct"
const set = (ids: string | undefined, creds = true) => {
  process.env.INSTAGRAM_DIRECT_USER_IDS = ids ?? ""
  for (const k of ["META_APP_ID", "META_APP_SECRET", "META_INSTAGRAM_CONFIG_ID"]) { if (creds) process.env[k] = "x"; else delete process.env[k] }
}
const cases: [string, () => boolean, boolean][] = [
  ["listed user", () => (set("a,b"), on("b")), true],
  ["unlisted user", () => (set("a,b"), on("c")), false],
  ["* opens to everyone", () => (set("*"), on("anyone")), true],
  ["* among ids", () => (set("a, *"), on("z")), true],
  ["empty list", () => (set(""), on("a")), false],
  ["no Meta creds = off even with *", () => (set("*", false), on("a")), false],
]
let ok = true
for (const [n, f, want] of cases) { const got = f(); console.log(got === want ? "PASS" : "FAIL", n); if (got !== want) ok = false }
process.exit(ok ? 0 : 1)
