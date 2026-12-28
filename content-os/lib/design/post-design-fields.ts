import { z } from "zod"
import type { PostTemplateId } from "./post-templates"

/**
 * The copy and settings of a designed feed post (lib/image/post-design.ts) --
 * shared by the client (Full Post editor, calendar re-edit) and the server,
 * so it has no server imports. Stored on a scheduled post as
 * platform_specific_data.post_design next to its clean base_image_url.
 */

/** Templates drawn in the story frame language; blank, hard_truth_checklist and annotated_product keep their own rendering. */
export const POST_DESIGN_TEMPLATES = ["bold_statement", "product_focus", "quote_card", "minimal", "listicle_cover", "festive_poster", "review_card", "stat_callout", "before_after", "notes_app"] as const
export type PostDesignTemplate = (typeof POST_DESIGN_TEMPLATES)[number]
/** The looks any post can switch between; the data-bound three need their own data. */
export const POST_DESIGN_LOOKS = ["bold_statement", "product_focus", "quote_card", "minimal"] as const satisfies readonly PostDesignTemplate[]

/**
 * The post's style family -- how its words are set, on any template:
 *   clean     -- small sans words, lots of open photo (catalog / minimal)
 *   bold      -- one huge condensed line in the brand colour (sport / launch)
 *   editorial -- a serif headline with a small caps line (premium / festive)
 *   playful   -- the hand-made look: rotation, a handwritten line, underline, grain
 * Absent on designs saved before styles existed: they keep the hand-made look.
 */
export const POST_STYLES = ["clean", "bold", "editorial", "playful"] as const
export type PostStyle = (typeof POST_STYLES)[number]
export const POST_STYLE_LABEL: Record<PostStyle, string> = { clean: "Clean", bold: "Bold", editorial: "Editorial", playful: "Playful" }

/** The style a new design of this template starts in (the user can switch). */
export function defaultPostStyle(template: PostDesignTemplate): PostStyle {
  switch (template) {
    case "product_focus":
    case "minimal":
      return "clean"
    case "quote_card":
    case "festive_poster":
    case "review_card":
      return "editorial"
    case "notes_app":
      return "playful"
    default:
      return "bold"
  }
}

// Room for a specific headline: "Linen that stays crisp till 6pm" (the
// compositor breaks it into at most 3 balanced lines).
export const POST_BIG_WORDS_MAX = 7
export const POST_SCRIPT_LINE_MAX = 6

export interface PostDesign {
  template: PostDesignTemplate
  big_words: string
  script_line: string
  /** Rotations / offsets / grain -- the same render every time. */
  seed: number
  /** The canvas it was made for; absent = 4:5. */
  aspect?: "4:5" | "1:1" | "9:16"
  /** listicle_cover: the real item count; festive_poster: the occasion (lib/ai/post-template-rules.ts). */
  badge?: string
  /** review_card: the customer's words, as given. */
  quote?: string
  /** listicle_cover: the list itself -- drawn under the number, which is its count. */
  items?: string[]
  /** stat_callout: the real number (checked against the topic / product / brand profile). */
  stat?: string
  /** before_after: the two panels' lines (checked: lib/ai/post-template-rules.ts). */
  panels?: { before: string; after: string }
  /** notes_app: the note's lines (no photo -- the card is the post). */
  note_lines?: string[]
  /** Where the user dragged the words: a shift from the design's own spot,
   * as fractions of the canvas (x right, y down). Absent = where the design put them. */
  text_offset?: { x: number; y: number }
  /** false = no accent underline under the last line. Absent = the design's default. */
  underline?: boolean
  /** The style family (POST_STYLES). Absent = the hand-made look of designs made before styles. */
  style?: PostStyle
}

/** How far the words may be dragged, as a fraction of the canvas each way. */
export const TEXT_OFFSET_MAX = 0.45
const clampOffset = (n: number) => Math.max(-TEXT_OFFSET_MAX, Math.min(TEXT_OFFSET_MAX, Math.round(n * 1000) / 1000))
/** A text offset kept inside the canvas (rounded; zero = none). */
export function clampTextOffset(o: { x: number; y: number } | null | undefined): { x: number; y: number } | undefined {
  if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.y)) return undefined
  const x = clampOffset(o.x), y = clampOffset(o.y)
  return x === 0 && y === 0 ? undefined : { x, y }
}

const STAT_MAX_CHARS = 14
const PANEL_MAX_WORDS = 12

/** What the render / schedule / re-edit routes accept as a post's design. */
export const postDesignSchema = z.object({
  template: z.enum(POST_DESIGN_TEMPLATES),
  big_words: z.string().trim().min(1).max(80),
  script_line: z.string().max(120).default(""),
  seed: z.number().int().min(0).max(2 ** 31),
  aspect: z.enum(["4:5", "1:1", "9:16"]).optional(),
  badge: z.string().max(40).optional(),
  items: z.array(z.string().max(120)).max(10).optional(),
  quote: z.string().max(240).optional(),
  stat: z.string().trim().max(STAT_MAX_CHARS).optional(),
  note_lines: z.array(z.string().trim().min(1).max(160)).min(1).max(8).optional(),
  panels: z.object({ before: z.string().trim().min(1).max(120), after: z.string().trim().min(1).max(120) }).optional(),
  text_offset: z.object({ x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }).optional(),
  underline: z.boolean().optional(),
  style: z.enum(POST_STYLES).optional(),
})

export function isPostDesignTemplate(id: PostTemplateId | string | null | undefined): id is PostDesignTemplate {
  return !!id && (POST_DESIGN_TEMPLATES as readonly string[]).includes(id)
}

const clampWords = (s: string | null | undefined, max: number) => (s?.trim().match(/\S+/g) ?? []).slice(0, max).join(" ").replace(/[,;:\-–—]+$/, "")

/** Word limits applied (1-4 display words, a script line of <= 6). */
export function clampPostDesign(d: PostDesign): PostDesign {
  return {
    ...d,
    big_words: clampWords(d.big_words, d.template === "listicle_cover" ? 5 : d.template === "stat_callout" ? POST_BIG_WORDS_MAX + 1 : POST_BIG_WORDS_MAX),
    script_line: clampWords(d.script_line, POST_SCRIPT_LINE_MAX),
    seed: Math.abs(Math.floor(d.seed)) % 2 ** 30,
    ...(d.badge ? { badge: clampWords(d.badge, 3) } : {}),
    ...(d.quote ? { quote: clampWords(d.quote, 24) } : {}),
    ...(d.stat ? { stat: d.stat.trim().slice(0, STAT_MAX_CHARS) } : {}),
    ...(d.note_lines ? { note_lines: d.note_lines.map((l) => clampWords(l, 16)).filter(Boolean).slice(0, 7) } : {}),
    ...(d.panels ? { panels: { before: clampWords(d.panels.before, PANEL_MAX_WORDS), after: clampWords(d.panels.after, PANEL_MAX_WORDS) } } : {}),
    text_offset: clampTextOffset(d.text_offset),
  }
}

/**
 * The design for a new post: the caption call's post_big_words /
 * post_script_line, else display words from the overlay text or hook.
 * Null when the template draws something else.
 */
export interface PostDesignCaptionFields {
  post_big_words?: string | null
  post_script_line?: string | null
  fallbackWords?: (string | null | undefined)[]
  // The data-bound templates' checked fields (lib/ai/post-template-rules.ts).
  listicle_title?: string | null
  listicle_count?: number | null
  listicle_items?: string[] | null
  festive_occasion?: string | null
  festive_greeting?: string | null
  festive_line?: string | null
  review_quote?: string | null
  review_author?: string | null
  stat_value?: string | null
  stat_line?: string | null
  before_text?: string | null
  after_text?: string | null
  notes_lines?: string[] | null
}

export function initialPostDesign(template: PostTemplateId | string | null | undefined, fields: PostDesignCaptionFields, seed = Math.floor(Math.random() * 2 ** 30)): PostDesign | null {
  const design = initialDesignWords(template, fields, seed)
  return design ? { ...design, style: defaultPostStyle(design.template) } : null
}

function initialDesignWords(template: PostTemplateId | string | null | undefined, fields: PostDesignCaptionFields, seed: number): PostDesign | null {
  if (!isPostDesignTemplate(template)) return null
  // A data-bound template draws only its own checked data -- without it, the bold look.
  // The number only with its list on the image: no items, no listicle.
  const items = (fields.listicle_items ?? []).map((i) => i.trim()).filter(Boolean)
  if (template === "listicle_cover" && fields.listicle_count && fields.listicle_title?.trim() && items.length === fields.listicle_count) {
    return { template, big_words: clampWords(fields.listicle_title, 5), script_line: clampWords(fields.post_script_line, POST_SCRIPT_LINE_MAX), badge: String(items.length), items, seed }
  }
  if (template === "festive_poster" && fields.festive_occasion?.trim() && fields.festive_greeting?.trim()) {
    return { template, big_words: clampWords(fields.festive_greeting, POST_BIG_WORDS_MAX + 1), script_line: clampWords(fields.festive_line, POST_SCRIPT_LINE_MAX), badge: fields.festive_occasion.trim(), seed }
  }
  if (template === "review_card" && fields.review_quote?.trim()) {
    return { template, big_words: clampWords(fields.review_quote, POST_BIG_WORDS_MAX), script_line: clampWords(fields.review_author, POST_SCRIPT_LINE_MAX), quote: fields.review_quote.trim(), seed }
  }
  // The number is the checked one (lib/ai/post-template-rules.ts); the line under it is its meaning.
  if (template === "stat_callout" && fields.stat_value?.trim() && fields.stat_line?.trim()) {
    return { template, big_words: clampWords(fields.stat_line, POST_BIG_WORDS_MAX + 1), script_line: clampWords(fields.post_script_line, POST_SCRIPT_LINE_MAX), stat: fields.stat_value.trim().slice(0, STAT_MAX_CHARS), seed }
  }
  // The note's title and lines.
  const noteLines = (fields.notes_lines ?? []).map((l) => l.trim()).filter(Boolean)
  if (template === "notes_app" && noteLines.length >= 2) {
    const title = clampWords(fields.post_big_words, POST_BIG_WORDS_MAX) || clampWords(fields.fallbackWords?.find((w) => w?.trim()), POST_BIG_WORDS_MAX)
    if (title) return { template, big_words: title, script_line: clampWords(fields.post_script_line, POST_SCRIPT_LINE_MAX), note_lines: noteLines.slice(0, 7), seed }
  }
  // The post's hook over the two panels.
  if (template === "before_after" && fields.before_text?.trim() && fields.after_text?.trim()) {
    const head = clampWords(fields.post_big_words, POST_BIG_WORDS_MAX) || clampWords(fields.fallbackWords?.find((w) => w?.trim()), POST_BIG_WORDS_MAX)
    if (head) return { template, big_words: head, script_line: clampWords(fields.post_script_line, POST_SCRIPT_LINE_MAX), panels: { before: clampWords(fields.before_text, PANEL_MAX_WORDS), after: clampWords(fields.after_text, PANEL_MAX_WORDS) }, seed }
  }
  const look = (POST_DESIGN_LOOKS as readonly string[]).includes(template) ? template as PostDesignTemplate : "bold_statement"
  const bigWords = clampWords(fields.post_big_words, POST_BIG_WORDS_MAX) || clampWords(fields.fallbackWords?.find((w) => w?.trim()), POST_BIG_WORDS_MAX)
  if (!bigWords) return null
  return { template: look, big_words: bigWords, script_line: clampWords(fields.post_script_line, POST_SCRIPT_LINE_MAX), seed }
}

/** The looks this design can switch between: the four, plus its own data-bound template. */
export function postDesignLooks(d: PostDesign): PostDesignTemplate[] {
  // A note has no photo under it: the other looks would draw on a blank card.
  if (d.template === "notes_app") return ["notes_app"]
  const own = d.quote ? "review_card" : d.stat ? "stat_callout" : d.panels ? "before_after" : d.badge ? (/^\d+$/.test(d.badge) ? "listicle_cover" : "festive_poster") : null
  return own ? [...POST_DESIGN_LOOKS, own] : [...POST_DESIGN_LOOKS]
}

export interface PostDesignFields extends PostDesignCaptionFields {
  template?: string | null
  hasProduct: boolean
  fallbackWords: (string | null | undefined)[]
}

/**
 * The design for a generated post, or null with no words. Autopilot / the
 * daily draft had no on-image text before: an undesignable template falls
 * back to the post's own look. `template` overrides the caption's pick (an
 * Autopilot candidate in another look).
 */
export function postDesignFor(fields: PostDesignFields, template?: PostDesign["template"], seed?: number): PostDesign | null {
  const picked = template ?? (isPostDesignTemplate(fields.template) ? fields.template : fields.hasProduct ? "product_focus" : "bold_statement")
  const design = initialPostDesign(picked, fields, seed)
  return design ? { ...design, aspect: "4:5" } : null
}

/** Up to `count` designs in different looks -- the caption's pick first. */
export function candidatePostDesigns(fields: PostDesignFields, count: number): PostDesign[] {
  const first = postDesignFor(fields)
  if (!first) return []
  if (first.template === "notes_app") return [first]
  const others = (["bold_statement", "product_focus", "quote_card"] as const).filter((t) => t !== first.template && (t !== "product_focus" || fields.hasProduct))
  return [first, ...others.map((t, i) => postDesignFor(fields, t, first.seed + 7919 * (i + 1))!)].slice(0, Math.max(1, count))
}
