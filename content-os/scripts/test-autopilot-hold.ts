import { isHeldByAutopilotPause as h } from "../lib/calendar/autopilot-hold"
const cases: [string, boolean, boolean][] = [
  ["new manual", h({ platform_specific_data: {}, created_at: "2026-12-23T08:00:00Z" }), false],
  ["new autopilot", h({ platform_specific_data: { source: "autopilot" }, created_at: "2026-12-23T08:00:00Z" }), true],
  ["old autopilot w/ learning", h({ platform_specific_data: { learning: {} }, created_at: "2026-12-01T00:00:00Z" }), true],
  ["old unmarked", h({ platform_specific_data: null, created_at: "2026-11-01T00:00:00Z" }), true],
  ["new manual null data", h({ platform_specific_data: null, created_at: "2026-12-24T00:00:00+00:00" }), false],
]
let ok = true
for (const [n, got, want] of cases) { console.log(got === want ? "PASS" : "FAIL", n); if (got !== want) ok = false }
process.exit(ok ? 0 : 1)
