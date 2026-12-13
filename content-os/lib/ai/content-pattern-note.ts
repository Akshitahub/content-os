import { buildSemanticPatternNote } from "./semantic-pattern-match"
import { resolveEngagementRatings, type EngagementLinkColumn, type RatableItem } from "./engagement-ratings"
import { getRecurringFeedbackNotes } from "./feedback-notes"

// The captions route's pattern note (app/api/v1/ai/captions/generate/
// route.ts), extended to carousels, stories and ad copies: the brand's own
// rated rows of that type, with real engagement taking priority where a
// published post links back to the row (calendar_entries.carousel_id/
// story_id/ad_copy_id), plus its "what didn't work" notes, compared
// against the new draft by one Groq call (buildSemanticPatternNote).

export type PatternNoteKind = "carousel" | "story" | "ad_copy"

/** Same pool size the captions route uses. */
const RATED_POOL = 20
/** Keeps each past example short -- up to 16 of them go into one prompt. */
const MAX_TEXT_CHARS = 280

function clip(text: string): string {
  const t = text.replace(/\s+/g, " ").trim()
  return t.length > MAX_TEXT_CHARS ? `${t.slice(0, MAX_TEXT_CHARS - 1)}…` : t
}

function strings(values: unknown[]): string[] {
  return values.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim())
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === "object") : []
}

/** A carousel as its title and slide headlines -- the angle, not every bullet. */
export function carouselPatternText(c: { title?: unknown; cover_hook?: unknown; slides?: unknown }): string {
  const headlines = strings(records(c.slides).map((s) => s.headline))
  return clip([...strings([c.title, c.cover_hook]), ...headlines].filter((v, i, all) => all.indexOf(v) === i).join(" / "))
}

/** A story sequence as its topic and each frame's main line. */
export function storyPatternText(s: { topic?: unknown; frames?: unknown }): string {
  const lines = strings(records(s.frames).map((f) => f.big_words ?? f.text))
  return clip([...strings([s.topic]), ...lines].join(" / "))
}

/** An ad as its headline and primary text. */
export function adCopyPatternText(a: { headline?: unknown; primary_text?: unknown }): string {
  return clip(strings([a.headline, a.primary_text]).join(" -- "))
}

const SOURCES: Record<PatternNoteKind, { table: string; columns: string; link: EngagementLinkColumn; toText: (row: Record<string, unknown>) => string }> = {
  carousel: { table: "carousels", columns: "id, title, slides, user_rating", link: "carousel_id", toText: (r) => carouselPatternText(r) },
  story: { table: "stories", columns: "id, topic, stories, user_rating", link: "story_id", toText: (r) => storyPatternText({ topic: r.topic, frames: r.stories }) },
  ad_copy: { table: "ad_copies", columns: "id, headline, primary_text, user_rating", link: "ad_copy_id", toText: (r) => adCopyPatternText(r) },
}

/**
 * The pattern note for a freshly generated carousel/story/ad. Fails soft
 * exactly like captions: fewer than 3 rated rows, any query error, a Groq
 * error or a timeout all return null, and generation carries on without a
 * note. `timeoutMs` is the time the route can spare (capped at 10s inside
 * buildSemanticPatternNote; under 2s the Groq call is skipped).
 */
export async function buildContentPatternNote(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  brandId: string,
  kind: PatternNoteKind,
  newText: string,
  timeoutMs?: number,
): Promise<string | null> {
  try {
    if (!newText.trim()) return null
    const source = SOURCES[kind]
    const { data, error } = await supabase
      .from(source.table)
      .select(source.columns)
      .eq("brand_id", brandId)
      .not("user_rating", "is", null)
      .order("created_at", { ascending: false })
      .limit(RATED_POOL) as { data: Record<string, unknown>[] | null; error: { message: string } | null }
    if (error) {
      console.error(`[content-pattern-note] ${kind} rated query failed (non-fatal):`, error.message)
      return null
    }
    const items: RatableItem[] = (data ?? [])
      .map((r) => ({ id: String(r.id), text: source.toText(r), user_rating: Number(r.user_rating) }))
      .filter((r) => r.text && Number.isFinite(r.user_rating))
    if (items.length < 3) return null

    const [rated, feedbackNotes] = await Promise.all([
      resolveEngagementRatings(supabase, items, source.link),
      getRecurringFeedbackNotes(supabase, brandId, kind),
    ])
    return await buildSemanticPatternNote(newText, rated, feedbackNotes, { kind, timeoutMs })
  } catch (err) {
    console.error(`[content-pattern-note] ${kind} failed (non-fatal):`, err instanceof Error ? err.message : err)
    return null
  }
}

/**
 * Time a generation route with a copy deadline can give the note: the
 * routes stop copy work at `deadlineAt` (270s) inside a 300s maxDuration,
 * so this leaves 10s of the remaining slack for saving and responding.
 */
export function patternNoteBudget(deadlineAt: number): number {
  return deadlineAt + 20_000 - Date.now()
}
