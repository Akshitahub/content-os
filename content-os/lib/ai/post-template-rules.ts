import type { GeneratedCaption } from "@/types/app"
import type { BrandRow, ProductRow } from "@/types/database"
import { FESTIVAL_CATALOG } from "@/lib/occasions/festival-catalog"
import { getFestivalOccasionsInWindow } from "@/lib/occasions/get-upcoming-occasions"
import { parseBrandBrain } from "@/lib/brand-brain-profile"
import { topicQuotes } from "./story-frames"

/**
 * The three data-bound post templates and their server-side requirements --
 * offered to the caption model only when their data exists, then checked
 * again on its answer (finishPostTemplates); a post that fails its check
 * becomes bold_statement and loses the template's fields. Nothing here is
 * ever invented:
 * - listicle_cover: the number on the image IS the count of real items the
 *   caption lists -- computed here, never taken from the model.
 * - festive_poster: only when the topic names an occasion or the post's
 *   date is one (lib/occasions); the occasion name is ours, not the model's.
 * - review_card: only for review text the user actually gave (a quote in
 *   the topic), copied word for word; a reviewer's name only if given.
 * - before_after: the before and after lines, short and different, with no
 *   number the topic / product / brand profile doesn't state.
 * - notes_app: 2-7 short casual lines, no number nobody stated.
 * - stat_callout: only when the user's topic, the product or the brand
 *   profile states a number (statFacts); the number on the image must be
 *   one of those, and the line under it may carry no other number.
 */

export const LISTICLE_MIN_ITEMS = 3
export const LISTICLE_MAX_ITEMS = 10
const LISTICLE_ITEM_MAX_WORDS = 10
const LISTICLE_TITLE_MAX_WORDS = 5
const FESTIVE_GREETING_MAX_WORDS = 5
const FESTIVE_LINE_MAX_WORDS = 6
const REVIEW_MAX_WORDS = 24
const STAT_VALUE_MAX_CHARS = 14
const STAT_LINE_MAX_WORDS = 8
const STAT_FACT_MAX_WORDS = 24
const MAX_STAT_FACTS = 8
const BEFORE_AFTER_MAX_WORDS = 10
const NOTES_MIN_LINES = 2
const NOTES_MAX_LINES = 7
const NOTES_LINE_MAX_WORDS = 14
const FALLBACK = "bold_statement" as const

export interface PostTemplateContext {
  /** The topic (the user's brief / the slot's brief). */
  topic: string
  /** An occasion the topic names or the post's date falls on; null = no festive poster. */
  occasion: string | null
  /** Real review text the user gave (quotes in the topic); empty = no review card. */
  reviews: string[]
  /** Short lines stating a real number (statFacts); empty = no stat callout. */
  stats: string[]
}

/** Where a stat callout's number may come from -- never the model. */
export interface StatSources {
  brand?: Pick<BrandRow, "description" | "positioning" | "brand_brain"> | null
  product?: Pick<ProductRow, "name" | "description" | "key_benefits" | "ingredients" | "price" | "currency"> | null
  /** The topic counts only when the user typed it -- an Autopilot slot's brief is model-written. */
  topicFromUser?: boolean
}

const wordsOf = (s: string | null | undefined) => (s?.trim().match(/\S+/g) ?? [])
const clampWords = (s: string | null | undefined, max: number) => wordsOf(s).slice(0, max).join(" ").replace(/[,;:\-–—]+$/, "")
const normalize = (s: string) => s.toLowerCase().replace(/[“”"'‘’.,!?;:()\-–—]/g, " ").replace(/\s+/g, " ").trim()
const numbersIn = (s: string) => s.match(/\d+(?:[.,]\d+)?/g) ?? []
/** "50,000" and "50000" are the same number. */
const sameNumber = (n: string) => n.replace(/,/g, "")
/** A phone / account number: 8+ digits in one run, spaces, dashes, dots or brackets between them allowed. */
const looksLikeContactNumber = (s: string) => (s.match(/\+?\d[\d\s().-]{5,}\d/g) ?? []).some((run) => run.replace(/\D/g, "").length >= 8)

const CURRENCY_SYMBOL: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" }

/** A source text cut into short statements: lines, list items, sentences. */
function statements(text: string | null | undefined): string[] {
  return (text ?? "")
    .split(/\n|;|•|(?<=[.!?])\s+(?=[A-Z0-9₹$])/)
    .map((s) => s.replace(/\s+/g, " ").trim().replace(/^[-*]\s*/, ""))
    .filter(Boolean)
}

/**
 * The real numbers a stat callout may use: short statements from the
 * user's own topic, the product (name, description, benefits,
 * ingredients, price) and the brand profile (description, positioning,
 * differentiators, verified claims) that contain a number. A phone number
 * or other long digit run is left out; so is the critic's "make it better"
 * fix appended to a regeneration's topic (model-written). Never throws.
 */
export function statFacts(topic: string | null | undefined, sources: StatSources = {}): string[] {
  const { brand, product } = sources
  const brain = brand ? parseBrandBrain(brand.brand_brain) : null
  const userTopic = sources.topicFromUser
    ? (topic ?? "").split("\n").filter((l) => !/^make it better than the last version:/i.test(l.trim())).join("\n")
    : ""
  const texts = [
    userTopic,
    product?.name, product?.description, ...(product?.key_benefits ?? []), product?.ingredients,
    brand?.description, brand?.positioning,
    ...(brain?.facts?.differentiators ?? []),
    ...(brain?.facts?.verified_claims ?? []).map((c) => c.claim),
  ]
  const lines = texts.flatMap(statements)
  if (product?.name && typeof product.price === "number" && product.price > 0) {
    const symbol = CURRENCY_SYMBOL[product.currency?.toUpperCase() ?? ""] ?? `${product.currency ?? ""} `
    lines.push(`${product.name} costs ${symbol}${Number.isInteger(product.price) ? product.price : product.price.toFixed(2)}`)
  }
  const seen = new Set<string>()
  return lines
    .filter((l) => numbersIn(l).length > 0 && !looksLikeContactNumber(l))
    .map((l) => clampWords(l, STAT_FACT_MAX_WORDS))
    .filter((l) => !seen.has(normalize(l)) && !!seen.add(normalize(l)))
    .slice(0, MAX_STAT_FACTS)
}

/** The catalog occasion the text names (its name or an API name variant), whole words only. */
export function occasionNamedIn(text: string): string | null {
  const t = ` ${normalize(text)} `
  for (const o of FESTIVAL_CATALOG) {
    for (const name of [o.name, ...(o.apiNameVariants ?? [])]) {
      const n = normalize(name)
      if (n && t.includes(` ${n} `)) return o.name
    }
  }
  return null
}

/**
 * What the post's data allows. `postDate` (YYYY-MM-DD) is the day it goes
 * out -- an occasion on that day or the next counts; without one only the
 * topic can name an occasion. Never throws.
 */
export async function postTemplateContext(topic: string | null | undefined, postDate?: string | null, statSources?: StatSources): Promise<PostTemplateContext> {
  const t = topic?.trim() ?? ""
  let occasion = occasionNamedIn(t)
  if (!occasion && postDate && /^\d{4}-\d{2}-\d{2}$/.test(postDate)) {
    try {
      const onDate = await getFestivalOccasionsInWindow(new Date(`${postDate}T00:00:00`), 1)
      occasion = onDate[0]?.name ?? null
    } catch (err) {
      console.error("[post-template-rules] couldn't read the occasion dates (no festive poster):", err instanceof Error ? err.message : err)
    }
  }
  return { topic: t, occasion, reviews: topicQuotes(t).filter((q) => wordsOf(q).length <= REVIEW_MAX_WORDS), stats: statFacts(t, statSources) }
}

/** The extra suggested_template guidance + fields for the caption prompt. */
export function postTemplatePromptBlock(ctx: PostTemplateContext): { rule: string; fields: string } {
  const rule = [
    ` Pick listicle_cover ONLY when the caption genuinely lists ${LISTICLE_MIN_ITEMS}-${LISTICLE_MAX_ITEMS} separate tips, ways or items (one per line) -- the image shows how many there are.`,
    ctx.occasion ? ` Pick festive_poster when this post is about ${ctx.occasion} -- a greeting poster for the occasion.` : "",
    ctx.reviews.length ? " Pick review_card when the post is built around the customer review quoted in the topic -- the image shows that review word for word." : "",
    ` Pick before_after ONLY when the post is genuinely about a change -- a real problem the reader has and what it's like after (the image shows the two side by side: the before in words, the after on the photo). Don't force it onto a post that isn't a change.`,
    ` Pick notes_app when the post reads best as a personal, honest note -- a founder's thought, a confession, a mini-rant, a list to self; it renders as a phone note (no photo) with post_big_words as its title.`,
    ctx.stats.length ? ` Pick stat_callout ONLY when one of these REAL NUMBERS is this post's point -- the image shows that one number huge with a short line under it: ${ctx.stats.map((f) => f.replace(/"/g, "'")).join(" | ")}. Never pick it for a number not stated there.` : "",
  ].join("")
  const fields = [
    `,\n  "listicle_title": "ONLY if suggested_template is listicle_cover -- what the list is, max ${LISTICLE_TITLE_MAX_WORDS} words, WITHOUT the number (e.g. ways to style chinos), otherwise omit"`,
    `,\n  "listicle_items": "ONLY if suggested_template is listicle_cover -- an array of the caption's own list items, each under ${LISTICLE_ITEM_MAX_WORDS + 1} words, copied from caption_text, otherwise omit"`,
    ctx.occasion ? `,\n  "festive_greeting": "ONLY if suggested_template is festive_poster -- the greeting for ${ctx.occasion}, max ${FESTIVE_GREETING_MAX_WORDS} words (e.g. Happy ${ctx.occasion}), no numbers, otherwise omit",\n  "festive_line": "ONLY if suggested_template is festive_poster -- a short handwritten wish from the brand, max ${FESTIVE_LINE_MAX_WORDS} words, no offers or numbers unless the topic gives them, otherwise omit"` : "",
    ctx.reviews.length ? `,\n  "review_quote": "ONLY if suggested_template is review_card -- the customer review from the topic, copied WORD FOR WORD (max ${REVIEW_MAX_WORDS} words), never invented or reworded, otherwise omit",\n  "review_author": "ONLY if suggested_template is review_card and the topic names the reviewer -- their name exactly as given, otherwise null"` : "",
    ctx.stats.length ? `,\n  "stat_value": "ONLY if suggested_template is stat_callout -- the number copied from one of the REAL NUMBERS with its unit, max ${STAT_VALUE_MAX_CHARS} characters (e.g. 12-hour, 4.8/5, ₹499, 50,000+), never rounded, changed or invented, otherwise omit",\n  "stat_line": "ONLY if suggested_template is stat_callout -- what that number means for the reader, max ${STAT_LINE_MAX_WORDS} words, no other numbers, otherwise omit"` : "",
    `,\n  "before_text": "ONLY if suggested_template is before_after -- the BEFORE state in the reader's own words, max ${BEFORE_AFTER_MAX_WORDS} words (e.g. Frizz by noon, every humid day), no numbers unless the topic gives them, otherwise omit",\n  "after_text": "ONLY if suggested_template is before_after -- the AFTER state, max ${BEFORE_AFTER_MAX_WORDS} words, specific and honest (no promises the caption doesn't make), no numbers unless the topic gives them, otherwise omit"`,
    `,\n  "notes_lines": "ONLY if suggested_template is notes_app -- an array of ${NOTES_MIN_LINES}-${NOTES_MAX_LINES} lines of the note, each under ${NOTES_LINE_MAX_WORDS + 1} words, casual and first person like someone typing on their phone (lowercase is fine, no hashtags, no emojis), saying what the caption says, no numbers unless the topic gives them, otherwise omit"`,
  ].join("")
  return { rule, fields }
}

/** A list item counts only when most of its words are in the caption -- it must really be listed there. */
function itemInCaption(item: string, caption: string): boolean {
  const words = normalize(item).split(" ").filter((w) => w.length > 2)
  if (words.length === 0) return false
  const text = ` ${normalize(caption)} `
  return words.filter((w) => text.includes(` ${w} `) || text.includes(` ${w}`)).length / words.length >= 0.6
}

function strip(c: GeneratedCaption): GeneratedCaption {
  const rest = { ...c }
  delete rest.listicle_title
  delete rest.listicle_items
  delete rest.listicle_count
  delete rest.festive_occasion
  delete rest.festive_greeting
  delete rest.festive_line
  delete rest.review_quote
  delete rest.review_author
  delete rest.stat_value
  delete rest.stat_line
  delete rest.stat_fact
  delete rest.before_text
  delete rest.after_text
  delete rest.notes_lines
  return rest
}

const fallback = (c: GeneratedCaption, why: string): GeneratedCaption => {
  console.error(`[post-template-rules] ${c.suggested_template}: ${why} -- using ${FALLBACK}`)
  return { ...strip(c), suggested_template: FALLBACK }
}

const DATA_BOUND = ["listicle_cover", "festive_poster", "review_card", "stat_callout", "before_after", "notes_app"] as const

/** Final say on the data-bound templates: requirement checked, fields cleaned, the number / occasion set here. */
export function finishPostTemplates(c: GeneratedCaption, ctx: PostTemplateContext | undefined): GeneratedCaption {
  const template = c.suggested_template
  if (!(DATA_BOUND as readonly string[]).includes(template ?? "")) return strip(c)
  if (!ctx) return fallback(c, "no template context")

  if (template === "stat_callout") {
    const value = c.stat_value?.trim().replace(/\s+/g, " ") ?? ""
    const nums = numbersIn(value).map(sameNumber)
    if (nums.length === 0 || nums.length > 2) return fallback(c, `stat_value "${value}" isn't one number`)
    if (value.length > STAT_VALUE_MAX_CHARS || wordsOf(value).length > 3) return fallback(c, `stat_value "${value}" is too long`)
    // Every number in it from ONE real statement -- "4.8/5" from "rated 4.8/5", never stitched together.
    const fact = (ctx.stats ?? []).find((f) => nums.every((n) => numbersIn(f).map(sameNumber).includes(n)))
    if (!fact) return fallback(c, `${value} isn't a number the topic, product or brand profile states`)
    const line = clampWords(c.stat_line, STAT_LINE_MAX_WORDS)
    if (!line) return fallback(c, "no line under the number")
    const real = new Set((ctx.stats ?? []).flatMap((f) => numbersIn(f).map(sameNumber)))
    if (numbersIn(line).some((n) => !real.has(sameNumber(n)))) return fallback(c, `stat_line "${line}" carries a number nobody stated`)
    return { ...strip(c), suggested_template: template, stat_value: value, stat_line: line, stat_fact: fact }
  }

  if (template === "notes_app") {
    const lines = (Array.isArray(c.notes_lines) ? c.notes_lines : [])
      .filter((l): l is string => typeof l === "string" && !!l.trim())
      .map((l) => clampWords(l.replace(/#\w+/g, " "), NOTES_LINE_MAX_WORDS))
      .filter(Boolean)
      .slice(0, NOTES_MAX_LINES)
    if (lines.length < NOTES_MIN_LINES) return fallback(c, `${lines.length} note line(s)`)
    const real = new Set([...numbersIn(ctx.topic), ...(ctx.stats ?? []).flatMap(numbersIn)].map(sameNumber))
    const unstated = numbersIn(lines.join(" ")).find((n) => !real.has(sameNumber(n)))
    if (unstated) return fallback(c, `${unstated} isn't a number the topic, product or brand profile states`)
    return { ...strip(c), suggested_template: template, notes_lines: lines }
  }

  if (template === "before_after") {
    const before = clampWords(c.before_text, BEFORE_AFTER_MAX_WORDS)
    const after = clampWords(c.after_text, BEFORE_AFTER_MAX_WORDS)
    if (!before || !after) return fallback(c, "no before / after line")
    if (normalize(before) === normalize(after)) return fallback(c, "the before and after say the same thing")
    // No number nobody stated (the topic, product or brand profile).
    const real = new Set([...numbersIn(ctx.topic), ...(ctx.stats ?? []).flatMap(numbersIn)].map(sameNumber))
    const unstated = numbersIn(`${before} ${after}`).find((n) => !real.has(sameNumber(n)))
    if (unstated) return fallback(c, `${unstated} isn't a number the topic, product or brand profile states`)
    return { ...strip(c), suggested_template: template, before_text: before, after_text: after }
  }

  if (template === "listicle_cover") {
    const seen = new Set<string>()
    const items = (Array.isArray(c.listicle_items) ? c.listicle_items : [])
      .filter((i): i is string => typeof i === "string" && !!i.trim())
      .map((i) => i.trim().replace(/^\d+[.)]\s*/, ""))
      .filter((i) => wordsOf(i).length <= LISTICLE_ITEM_MAX_WORDS && itemInCaption(i, c.caption_text ?? ""))
      .filter((i) => !seen.has(normalize(i)) && !!seen.add(normalize(i)))
    if (items.length < LISTICLE_MIN_ITEMS || items.length > LISTICLE_MAX_ITEMS) return fallback(c, `${items.length} real list item(s) in the caption`)
    // The title never carries its own number -- the count is drawn from the items.
    const title = clampWords(c.listicle_title?.replace(/\b\d+\b/g, " "), LISTICLE_TITLE_MAX_WORDS)
    if (!title) return fallback(c, "no title")
    return { ...strip(c), suggested_template: template, listicle_title: title, listicle_items: items, listicle_count: items.length }
  }

  if (template === "festive_poster") {
    if (!ctx.occasion) return fallback(c, "the topic and date aren't an occasion")
    // No numbers the topic doesn't give (a date, a discount).
    const topicNumbers = new Set(numbersIn(ctx.topic))
    const clean = (s: string | null | undefined, max: number) => {
      const v = clampWords(s, max)
      return numbersIn(v).every((n) => topicNumbers.has(n)) ? v : ""
    }
    const greeting = clean(c.festive_greeting, FESTIVE_GREETING_MAX_WORDS) || `Happy ${ctx.occasion}`
    return { ...strip(c), suggested_template: template, festive_occasion: ctx.occasion, festive_greeting: greeting, festive_line: clean(c.festive_line, FESTIVE_LINE_MAX_WORDS) || null }
  }

  // review_card: the quote must be one of the user's own reviews, word for word.
  const quote = c.review_quote?.trim() ?? ""
  const real = quote ? ctx.reviews.find((r) => normalize(r) === normalize(quote) || (normalize(r).includes(normalize(quote)) && wordsOf(quote).length >= 4)) : undefined
  if (!real) return fallback(c, "no review text the user gave")
  const author = c.review_author?.trim() ?? ""
  return {
    ...strip(c),
    suggested_template: template,
    review_quote: normalize(real) === normalize(quote) ? real : quote,
    review_author: author && normalize(ctx.topic).includes(normalize(author)) ? author : null,
  }
}
