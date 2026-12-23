// Which calendar entries the brand-level "pause Autopilot posting" switch
// (brands.autopost_paused_at) holds. Only Autopilot's posts: a post the user
// scheduled themselves always publishes on time, paused or not.
//
// Autopilot stamps platform_specific_data.source = "autopilot" (lib/ai/
// autopilot-worker.ts). Entries from before that stamp existed are told apart
// conservatively so a resume never fires off weeks-old posts by surprise:
//   - an older Autopilot entry carries platform_specific_data.learning
//     (written only by the worker), so it is still held;
//   - anything else created before the stamp existed keeps the old rule
//     (held while paused) -- it can't be told apart reliably.

/** When Autopilot started stamping its entries; older unstamped entries are held as before. */
export const AUTOPILOT_SOURCE_TAGGED_SINCE = "2026-12-23T07:00:00Z"

export const AUTOPILOT_SOURCE = "autopilot"

type EntryLike = {
  platform_specific_data?: unknown
  created_at?: string | null
}

export function isHeldByAutopilotPause(entry: EntryLike): boolean {
  const data = (entry.platform_specific_data ?? {}) as Record<string, unknown>
  if (data.source === AUTOPILOT_SOURCE) return true
  if (data.learning && typeof data.learning === "object") return true
  const created = entry.created_at ? Date.parse(entry.created_at) : NaN
  // Unknown age: hold, the safe side for an old entry.
  if (Number.isNaN(created)) return true
  return created < Date.parse(AUTOPILOT_SOURCE_TAGGED_SINCE)
}
