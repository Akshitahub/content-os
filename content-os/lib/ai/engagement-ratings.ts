import type { RatedItem } from "./pattern-match"

interface RatableCaption {
  id: string
  caption_text: string
  user_rating: number
}

/** A saved, rated content row reduced to the text the pattern note compares. */
export interface RatableItem {
  id: string
  text: string
  user_rating: number
}

/** The calendar_entries column linking a published post back to its source row. */
export type EngagementLinkColumn = "caption_id" | "carousel_id" | "story_id" | "ad_copy_id"

/** Captions' wrapper around resolveEngagementRatings -- see its comment. */
export async function resolveCaptionEngagementRatings(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  captions: RatableCaption[]
): Promise<RatedItem[]> {
  return resolveEngagementRatings(supabase, captions.map((c) => ({ id: c.id, text: c.caption_text, user_rating: c.user_rating })), "caption_id")
}

/**
 * Blends each item's real Instagram engagement (content_engagement,
 * reached via calendar_entries.<linkColumn>: caption_id, carousel_id,
 * story_id or ad_copy_id -- see supabase/migrations/
 * 052_calendar_entries_content_links.sql and lib/social/engagement-sync.ts's
 * own reachability notes) into the manual 1-5 user_rating buildPatternNote
 * expects, for whichever of these captions actually published and has
 * synced engagement -- most won't, today, and just fall back to their
 * plain user_rating below.
 *
 * Why relative rank, not raw counts: engagement_score is a plain
 * like_count + comments_count sum (supabase/migrations/
 * 051_content_engagement.sql) -- an account with 500 followers and one
 * with 50,000 are never comparable on that raw number, so a fixed
 * "> N counts as great" threshold would either be meaningless for small
 * accounts or trivially true for large ones. Ranking a caption's
 * engagement_score only against this SAME brand's other captions that also
 * have real engagement data (never a cross-brand or platform-wide scale)
 * sidesteps that: "this did better than most of what I've posted" holds
 * regardless of account size. That percentile rank is then mapped onto the
 * same 1-5 scale user_rating already uses, purely so buildPatternNote --
 * which only ever compares against that scale -- doesn't need to know
 * engagement data exists at all.
 *
 * Real engagement, when it exists, takes PRIORITY over the manual star
 * rating rather than being averaged with it: a caption a user rated 5
 * stars that actually underperformed everything else they've posted is a
 * worse "what's worked before" example than its real result says, and vice
 * versa for a caption they underrated at the time. A manual rating is a
 * guess made before anyone saw the post; a synced engagement number is
 * what actually happened.
 */
export async function resolveEngagementRatings(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  items: RatableItem[],
  linkColumn: EngagementLinkColumn
): Promise<RatedItem[]> {
  const fallback = (): RatedItem[] => items.map((c) => ({ text: c.text, rating: c.user_rating }))
  if (items.length === 0) return []

  try {
    const itemIds = items.map((c) => c.id)
    const { data: linkedEntries } = await supabase
      .from("calendar_entries")
      .select(`id, ${linkColumn}`)
      .in(linkColumn, itemIds) as { data: Record<string, string | null>[] | null }
    const entries = (linkedEntries ?? []).map((e) => ({ id: e.id as string, source_id: e[linkColumn] ?? null }))

    const entryIds = entries.map((e) => e.id)
    if (entryIds.length === 0) return fallback()

    const { data: engagementRows } = await supabase
      .from("content_engagement")
      .select("calendar_entry_id, engagement_score")
      .in("calendar_entry_id", entryIds) as { data: { calendar_entry_id: string; engagement_score: number }[] | null }

    if (!engagementRows || engagementRows.length === 0) return fallback()

    const scoreByEntryId = new Map(engagementRows.map((r) => [r.calendar_entry_id, r.engagement_score]))

    // One calendar entry per source row -- the column isn't guaranteed
    // unique, though one entry per item is the common case.
    const entryIdBySourceId = new Map<string, string>()
    for (const e of entries) {
      if (e.source_id && !entryIdBySourceId.has(e.source_id)) entryIdBySourceId.set(e.source_id, e.id)
    }

    const scoreBySourceId = new Map<string, number>()
    for (const c of items) {
      const entryId = entryIdBySourceId.get(c.id)
      const score = entryId !== undefined ? scoreByEntryId.get(entryId) : undefined
      if (score !== undefined) scoreBySourceId.set(c.id, score)
    }

    if (scoreBySourceId.size === 0) return fallback()

    // Ranked only among items that actually have real engagement data --
    // mixing in never-published/never-synced siblings (score undefined)
    // would dilute the ranking with entries that aren't a real result at
    // all, rather than a genuinely low one.
    const sortedScores = Array.from(scoreBySourceId.values()).sort((a, b) => a - b)

    const percentileToRating = (score: number): number => {
      // A single data point has nothing to rank against -- treat it as the
      // scale's midpoint rather than arbitrarily calling it best or worst.
      if (sortedScores.length === 1) return 3
      const strictlyBelow = sortedScores.filter((s) => s < score).length
      const percentile = strictlyBelow / (sortedScores.length - 1)
      return Math.round((1 + percentile * 4) * 10) / 10
    }

    return items.map((c) => {
      const score = scoreBySourceId.get(c.id)
      return { text: c.text, rating: score !== undefined ? percentileToRating(score) : c.user_rating }
    })
  } catch (err) {
    console.error(`[engagement-ratings] resolveEngagementRatings(${linkColumn}) failed (non-fatal):`, err)
    return fallback()
  }
}
