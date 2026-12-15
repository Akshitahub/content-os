import { createClient } from "@/lib/supabase/server"
import { PLAN_LIMITS } from "@/types/app"
import type { UserPlan } from "@/types/app"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/types/database"
import { isInternalUnlimited } from "./is-internal-unlimited"

export type ReelUsageCheckResult =
  | { ok: true }
  | { ok: false; status: 429; message: string }

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** `client`: pass the admin client from background work (Autopilot) -- there's no signed-in request there. */
export async function checkAndIncrementReelUsage(userId: string, client?: SupabaseClient<Database>): Promise<ReelUsageCheckResult> {
  if (isInternalUnlimited(userId)) {
    console.log(`[check-and-increment-reel-usage] internal unlimited bypass for ${userId}`)
    return { ok: true }
  }

  const supabase = client ?? await createClient()

  const { data: user, error } = await supabase
    .from("users")
    .select("plan, reel_count_this_week, reel_count_reset_at")
    .eq("id", userId)
    .single<{
      plan: UserPlan
      reel_count_this_week: number
      reel_count_reset_at: string | null
    }>()

  if (error || !user) {
    return { ok: false, status: 429, message: "Could not verify usage limits." }
  }

  // The one-time free reel this used to grant `plan === "free"` accounts
  // (via the now-unused free_reel_used_at column) doesn't carry over to a
  // trialing account: a trial is gated as "starter" for every check in
  // this codebase (see PLAN_LIMITS in types/app.ts), and Starter itself
  // has never included any reel allowance, free or otherwise — it falls
  // straight through to the block below, same as a paying Starter
  // subscriber. Reels stay a Pro/Agency differentiator rather than
  // something a $0 tier needed a taste of.
  if (user.plan === "starter") {
    return {
      ok: false,
      status: 429,
      message: "AI video reels are available on Pro and Agency plans. Upgrade to unlock this feature.",
    }
  }

  // pro / agency — weekly recurring allowance
  const limit = PLAN_LIMITS[user.plan].reelsPerWeek
  let count = user.reel_count_this_week ?? 0

  const resetAt = user.reel_count_reset_at ? new Date(user.reel_count_reset_at) : null
  const needsReset = !resetAt || resetAt <= new Date()

  if (needsReset) count = 0

  if (count >= limit) {
    return {
      ok: false,
      status: 429,
      message: `You've used all ${limit} AI video reels this week. Your quota resets weekly.`,
    }
  }

  const nextResetDate = new Date(Date.now() + WEEK_MS)

  if (needsReset) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from("users") as any)
      .update({ reel_count_this_week: count + 1, reel_count_reset_at: nextResetDate.toISOString() })
      .eq("id", userId)
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from("users") as any)
      .update({ reel_count_this_week: count + 1 })
      .eq("id", userId)
  }

  return { ok: true }
}

/**
 * Undoes checkAndIncrementReelUsage's charge — called when a reel video job
 * fails at any step (no finished video), so a pro/agency user's weekly
 * allowance is never spent on a video that was never produced
 * (lib/video/reel-job-completion.ts, the video route, Autopilot).
 *
 * Takes the caller's own Supabase client rather than creating one via
 * createClient() — this is meant to be called from background work (e.g.
 * a Next.js `after()` callback) that already has its own client (usually
 * the admin client, since a request-scoped cookie client isn't reliable
 * once the response has already been sent).
 */
export async function refundReelUsage(supabase: SupabaseClient<Database>, userId: string): Promise<void> {
  const { data: user, error } = await supabase
    .from("users")
    .select("plan, reel_count_this_week")
    .eq("id", userId)
    .single<{ plan: UserPlan; reel_count_this_week: number }>()

  if (error || !user) {
    console.error(`[check-and-increment-reel-usage] refund lookup failed for user ${userId}:`, error?.message)
    return
  }

  if (user.plan === "pro" || user.plan === "agency") {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from("users") as any)
      .update({ reel_count_this_week: Math.max(0, (user.reel_count_this_week ?? 0) - 1) })
      .eq("id", userId)
  }
  // starter never reaches this — checkAndIncrementReelUsage already rejects
  // it before incrementing anything, so there's nothing to refund.
}
