import { safeFetch } from "@/lib/web/safe-fetch"
import sharp from "sharp"
import { stampLogo } from "@/lib/image/post-compositor"
import { generateOpenAIImage, resolveImageQuality, IMAGE_PROVIDER, type ImageDimensions, type ImageQuality } from "@/lib/ai/image-provider"
import { sumCostUsd } from "@/lib/ai/pricing"
import { compositeAnnotatedProduct, compositePostImageWithWarnings, compositeHardTruthChecklistWithWarnings } from "@/lib/image/post-compositor"
import { removeBackground } from "@/lib/image/remove-background"
import { computeTextStyleSafe } from "@/lib/image/text-contrast"
import { generateWithSplitLayer, type SplitLayerInfo } from "./split-layer"
import { postTextRegion, type TextStyle } from "@/lib/design/text-style"
import type { TextLayoutId } from "@/lib/design/text-layouts"
import type { SlideWarning } from "@/lib/design/slide-text-layout"
import type { PostTemplateId } from "@/lib/design/post-templates"
import type { ColorTheme } from "@/lib/design/color-themes"
import type { UserPlan } from "@/types/app"
import { download } from "@/lib/brand-photos"
import { CANDID_PEOPLE_DIRECTION, CANDID_PHOTO_GUARD, CANDID_PHOTO_STYLE, artDirectionImageClause, briefUsesProductReference, candidPhotoStyle, halfUsesProductReference, type VisualBrief } from "./visual-brief"
import type { ArtDirection } from "./brand-brain"

export type { ImageDimensions }

const CANVAS_SIZE = 1080
const MIN_BUFFER_BYTES = 5000
// Near-black or near-blank/white images are treated as a failed attempt
// even on a 200 response — OpenAI occasionally returns a placeholder-like
// image rather than a clean error for a moderation refusal.
const NEAR_BLACK_MEAN = 8
const NEAR_BLANK_MEAN = 247

// Variance of a Laplacian convolution — a standard blur-detection metric
// (low variance = few sharp edges = blurry/flat). Threshold calibrated
// live against real generated output: genuinely sharp generations
// (including deliberately low-texture "minimal studio" compositions, the
// realistic false-positive risk) scored 4.1-30.9; the same images with a
// mild synthetic blur applied scored 1.4-1.9, heavy blur 0.7-1.2. 2.5 sits
// with over 1.6x margin below the lowest observed sharp score and above
// the highest observed mild-blur score.
const BLUR_VARIANCE_THRESHOLD = 2.5
const LAPLACIAN_KERNEL = { width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0] }

async function isTooBlurry(buffer: Buffer): Promise<boolean> {
  const { data } = await sharp(buffer).greyscale().convolve(LAPLACIAN_KERNEL).raw().toBuffer({ resolveWithObject: true })
  const n = data.length
  let sum = 0
  for (let i = 0; i < n; i++) sum += data[i]
  const mean = sum / n
  let sqDiff = 0
  for (let i = 0; i < n; i++) sqDiff += (data[i] - mean) ** 2
  return sqDiff / n < BLUR_VARIANCE_THRESHOLD
}

// Square — kept available (not deleted) for a future square option or any
// caller that explicitly wants it, but no longer the default (see
// PORTRAIT_DIMENSIONS below).
const SQUARE_DIMENSIONS: ImageDimensions = { width: CANVAS_SIZE, height: CANVAS_SIZE, aspectRatio: "1:1" }

// Instagram's 2026 feed default is 4:5 portrait, not square — taller in the
// scroll and less cropped by the 3:4 profile-grid preview than 1:1 was. Now
// the default for every existing caller of fetchBackgroundImage (Post,
// Carousel via lib/ai/carousel-slide-background.ts, Autopilot/Fastlane via
// generatePostImage) so this stays behavior-preserving for them without each
// needing to pass dimensions explicitly. Stories keeps its own explicit 9:16
// STORY_DIMENSIONS (lib/ai/story-slide-background.ts) — untouched by this.
//
// lib/ai/image-provider.ts's resolveImageSize picks the native generation
// size from these width/height (IMAGE_PROVIDER_CONFIG.sizes.portrait, an
// exact 4:5), so the `sharp(...).resize(width, height, { fit: "cover" })`
// here and in compositePostImage only scales -- it no longer crops the
// top/bottom ~17% the old 2:3 (1024x1536) generation size lost.
const PORTRAIT_DIMENSIONS: ImageDimensions = { width: 1080, height: 1350, aspectRatio: "4:5" }

// 9:16 — reuses the exact same dimensions Stories already generates at
// (lib/ai/story-slide-background.ts's STORY_DIMENSIONS), kept as its own
// constant here since that file's export isn't public API for this module.
const STORY_LIKE_DIMENSIONS: ImageDimensions = { width: 1080, height: 1920, aspectRatio: "9:16" }

// Maps the client-facing aspect ratio choice (generatePostImageSchema's
// aspectRatio) to the actual pixel dimensions fetchBackgroundImage and the
// no-composite resize path should target. Only consulted on the
// non-composited (no caption text) path — see the willCompositeText branch
// below for why the composited path stays locked to PORTRAIT_DIMENSIONS.
function resolvePostImageDimensions(aspectRatio: "4:5" | "1:1" | "9:16" | undefined): ImageDimensions {
  if (aspectRatio === "1:1") return SQUARE_DIMENSIONS
  if (aspectRatio === "9:16") return STORY_LIKE_DIMENSIONS
  return PORTRAIT_DIMENSIONS
}

export type PostImagePipelineResult =
  | {
      success: true; buffer: Buffer; mimeType: string; fullPrompt: string; provider: typeof IMAGE_PROVIDER | "none" | "brand_photo"; attempts: ImageGenerationAttempt[]; textComposited: boolean
      /** From the raw background at the text's region (null for the flat checklist card or on failure). */
      textStyle?: TextStyle | null
      /** "text_overflow" when the composited text didn't fit at the smallest size. */
      warnings?: SlideWarning[]
      /** Present when the brief was a split with both halves (lib/ai/split-layer.ts). */
      split?: SplitLayerInfo
    }
  | { success: false; error: string; attempts: ImageGenerationAttempt[] }

// Structured failure classification — distinct from the free-text `error`
// message so it's actually queryable once persisted (see
// ImageGenerationAttempt below). Split "near_black"/"near_blank" out from
// "too_small"/"unreadable" specifically because the open diagnostic
// question is whether the near-black/near-blank quality check is
// over-triggering on legitimate photography — that's unanswerable if every
// failure mode collapses into one generic reason.
export type ImageAttemptFailureReason = "too_small" | "near_black" | "near_blank" | "blurry" | "unreadable" | "network_error" | "api_error" | "moderation_blocked"

/**
 * One row per real attempt inside fetchBackgroundImage below — not just
 * the final call outcome. Returned up through generatePostImage so the
 * calling route can persist each one (see
 * app/api/v1/ai/post-image/generate/route.ts) — this is what makes "how
 * often does the near-blank/near-black check trip, and at which attempt"
 * actually answerable going forward, per
 * docs/research/post-imagery-diagnosis.md's issue 3 (LOW-MEDIUM
 * confidence specifically because this data didn't exist before now).
 */
export interface ImageGenerationAttempt {
  attemptNumber: number
  provider: typeof IMAGE_PROVIDER
  promptVariant: "primary" | "fallback"
  success: boolean
  failureReason: ImageAttemptFailureReason | null
  /** The provider's or quality check's own error text for a failed
   * attempt -- logged by the calling route; not persisted
   * (image_generation_attempts has no column for it). */
  errorMessage?: string | null
  /** What OpenAI billed for this attempt (lib/ai/pricing.ts) -- a
   * quality-check failure was still billed. Null if unknown. Not persisted
   * to image_generation_attempts (no column); summed into
   * ai_generation_logs.cost_usd by the calling route via attemptsCostUsd. */
  costUsd: number | null
}

/** Total billed across every attempt of one generation (see ImageGenerationAttempt.costUsd). */
export function attemptsCostUsd(attempts: ImageGenerationAttempt[]): number | null {
  return sumCostUsd(...attempts.map((a) => a.costUsd))
}

// A failed generation can come back as a 200 with a placeholder/refusal
// image just as easily as a network error, so every fetched buffer goes
// through the same size + blank/black check before being treated as usable.
async function checkImageQuality(buffer: Buffer): Promise<{ ok: true } | { error: string; reason: ImageAttemptFailureReason }> {
  if (buffer.length < MIN_BUFFER_BYTES) {
    return { error: `Image response was too small to be a real photo (${buffer.length} bytes).`, reason: "too_small" }
  }

  try {
    const stats = await sharp(buffer).stats()
    const means = stats.channels.slice(0, 3).map((c) => c.mean)
    const isNearBlack = means.every((m) => m <= NEAR_BLACK_MEAN)
    const isNearBlank = means.every((m) => m >= NEAR_BLANK_MEAN)
    if (isNearBlack || isNearBlank) {
      console.error(`[post-image-pipeline] image failed quality check: channel means=${JSON.stringify(means)}`)
      return { error: "Generated image was mostly blank or black.", reason: isNearBlack ? "near_black" : "near_blank" }
    }

    if (await isTooBlurry(buffer)) {
      console.error(`[post-image-pipeline] image failed quality check: too blurry`)
      return { error: "Generated image was too blurry to use.", reason: "blurry" }
    }
  } catch (err) {
    console.error(`[post-image-pipeline] sharp couldn't read the response as an image:`, err instanceof Error ? err.message : err)
    return { error: "Generated image could not be read.", reason: "unreadable" }
  }

  return { ok: true }
}

// Thin wrapper around lib/ai/image-provider.ts's generateOpenAIImage --
// this file owns the quality check (blank/black/blurry), the provider
// module owns everything about actually talking to OpenAI. `attemptLabel`
// is for logging only -- there's no seed param in the images API to vary
// generations by.
async function fetchAndCheckImage(prompt: string, attemptLabel: string, dimensions: ImageDimensions, productImageUrl: string | null | undefined, imageQuality: ImageQuality): Promise<{ buffer: Buffer; costUsd: number | null } | { error: string; reason: ImageAttemptFailureReason; costUsd: number | null; timedOut?: boolean; billed?: boolean }> {
  console.log(`[post-image-pipeline] attempt=${attemptLabel} dimensions=${dimensions.width}x${dimensions.height} productReference=${productImageUrl ? "yes" : "no"}`)

  const result = await generateOpenAIImage(prompt, dimensions, productImageUrl, imageQuality)
  if ("error" in result) return result

  console.log(`[post-image-pipeline] image buffer: ${result.buffer.length} bytes`)

  const quality = await checkImageQuality(result.buffer)
  // An image came back (and was billed) but failed the check.
  if ("error" in quality) return { ...quality, costUsd: result.costUsd, billed: true }
  return { buffer: result.buffer, costUsd: result.costUsd }
}

// Deterministic reinforcement layered on top of the LLM-generated
// image_prompt (see lib/ai/prompts.ts's IMAGE_PROMPT_INSTRUCTION) — a
// code-level guarantee of industry-appropriate specificity, since the LLM
// step can't be relied on alone to avoid generic stock-photo results.
// Keyword-matched against the brand's niche; falls back to a neutral
// editorial-product-photography default when the niche doesn't match a
// known category or isn't set at all.
interface NicheStyleProfile {
  keywords: string[]
  setting: string
}

// Real, everyday Indian settings per industry -- candid phone-photo
// territory (CANDID_PHOTO_STYLE), never a studio set.
const NICHE_STYLE_PROFILES: NicheStyleProfile[] = [
  {
    keywords: ["skincare", "beauty", "cosmetic", "makeup", "haircare", "wellness", "spa"],
    setting: "a real bathroom shelf or dressing table at home by a window, everyday things softly out of focus",
  },
  {
    keywords: ["food", "beverage", "snack", "drink", "coffee", "tea", "restaurant", "bakery", "culinary", "kitchen"],
    setting: "a home kitchen counter, a dining table mid-meal or a busy street-side stall, natural light",
  },
  {
    keywords: ["apparel", "fashion", "clothing", "wear", "garment", "footwear", "shoe", "accessor"],
    setting: "a city street, a college campus or a cafe, the piece worn by a real person going about their day",
  },
  {
    keywords: ["tech", "software", "saas", "app", "digital product", "startup"],
    setting: "a real desk at home or a cafe table, the product in use by a person, natural light",
  },
  {
    keywords: ["home", "decor", "furniture", "interior", "candle", "fragrance"],
    setting: "a lived-in Indian home, natural window light falling on wood, linen or ceramic",
  },
  {
    keywords: ["jewelry", "jewellery", "watch"],
    setting: "worn by a real person, a close crop at home or at a festive gathering, soft window light",
  },
  {
    keywords: ["fitness", "gym", "sport", "activewear", "supplement", "nutrition"],
    setting: "a park, a rooftop or a neighbourhood gym in early-morning daylight",
  },
]

const DEFAULT_NICHE_SETTING = "a real everyday Indian setting that fits the brand's own industry"

const TECH_NICHE_KEYWORDS = ["tech", "software", "saas", "app", "digital product", "startup"]

// Concrete photography-technical language (specific lens/aperture/lighting
// direction) instead of the old vague "natural editorial lighting" — gives
// the diffusion model something specific to aim for rather than falling
// back to its generic stock-photo default. See
// docs/research/post-imagery-diagnosis.md, issue 2.
export const PHOTOGRAPHY_STYLE = "professional product photography shot on a full-frame DSLR with an 85mm lens at f/2.8 for natural background blur, soft directional key light from the upper left with gentle fill, premium D2C brand aesthetic, high-detail commercial quality"

// Alternative to PHOTOGRAPHY_STYLE above -- selected via
// GeneratePostImageOptions.visualStyle === "editorial_graphic" (Create →
// Full Post's visual-direction picker). A flat, styled-composition look
// rather than a photorealistic studio shot, for brands whose product
// doesn't suit (or doesn't exist as) a physical photographed scene.
/** Opens every editorial-graphic prompt. */
export const EDITORIAL_LEAD = "A flat 2D editorial graphic illustration -- NOT a photograph, no photorealism:"

export const EDITORIAL_GRAPHIC_STYLE = "a FLAT 2D editorial graphic layout, not a photograph: the subject drawn as clean flat shapes and simple objects on a soft paper or fabric texture background, clean geometric shapes, bold brand colours for the background and shapes with strong contrast (the subject itself keeps its own real colours), one dominant focal point, magazine-editorial print aesthetic — no photorealism, no photographic lighting, no depth of field, no 3D render"

/**
 * What an editorial graphic must depict, faithfully: the post's product as
 * the reference photo shows it, or -- with no product -- the post's own
 * subject (a white pure-linen shirt for a linen post), in its real colour
 * and material. The brand's colours go on the background and shapes only;
 * a subject recoloured to the palette (an olive shirt for a white-linen
 * post) is the failure this exists to stop.
 */
export function editorialSubjectLine(opts: { productName?: string | null; hasReference: boolean; topic?: string | null }): string {
  if (opts.hasReference || opts.productName?.trim()) {
    const name = opts.productName?.trim() ? `the ${opts.productName.trim()}` : "the product"
    return `the graphic's subject is ${name}${opts.hasReference ? " exactly as the reference photo shows it" : ""}: its real colour, material and silhouette, never recoloured to the palette`
  }
  const topic = opts.topic?.replace(/\s+/g, " ").trim().slice(0, 200)
  return topic
    ? `the graphic's subject is exactly what this post is about -- "${topic}" -- drawn faithfully in its real colour and material (white pure linen stays white linen); the brand colours belong to the background and shapes, never to the subject`
    : "the subject keeps its own real colours and material, never recoloured to the palette"
}

/** The reference-photo wrapper for the flat editorial look: the real product, drawn -- not a photograph of it. */
export function wrapForEditorialReference(sceneDescription: string): string {
  return `The attached reference photo shows the real product. Draw THAT product -- the same colour, material and silhouette, recognisably the same item -- as the subject of a flat 2D editorial graphic: ${sceneDescription}. Not a photograph and not a different product or colourway; one single composition, not a collage or before/after.`
}

/** Editorial graphic: people only when the user's own brief asks for them. */
// People only when the concept's story needs them (lib/ai/creative-concept.ts);
// the anatomy guard stays for any that are drawn.
export const EDITORIAL_NO_PEOPLE_GUARD = "people only when the scene's story needs them, otherwise objects and shapes only; any person drawn as a simple flat figure with anatomically normal proportions: exactly two arms and two hands, five fingers per hand, no extra, duplicated or merged limbs"
/** Editorial graphic's own quality guard (the photo guard rejects illustration). */
export const EDITORIAL_QUALITY_GUARD = "no text, no watermarks, no logos, no letters or numbers, crisp clean edges, balanced flat composition, few elements with generous empty space, print-quality finish, no visual artifacts"

/**
 * An image prompt written for a photo (a candid scene, a person) made fit
 * for the flat editorial look: photo words dropped, and -- unless people
 * were asked for -- every sentence about a person dropped too.
 */
export function editorialCore(prompt: string, allowPeople: boolean): string {
  const PHOTO = /\b(photo(?:realistic|graph(?:ic|y)?)?|candid|phone[- ]photo|dslr|depth of field|bokeh|film grain|shallow focus|lens|shot on)\b/gi
  const PERSON = /\b(man|men|woman|women|person|people|guy|girl|boy|model|he|she|his|her|him|they|someone|hands?|face|wearing|worn)\b/i
  // A sentence about a person still names the subject ("a man wearing a
  // white linen shirt"): the garment / object is kept, on its own.
  const OBJECT = /\b(?:wearing|wears|in|holding|holds|carrying|with)\s+((?:an?|the|a pair of)\s+[^,.;]+)/i
  // ...up to the next verb / preposition ("a white linen shirt walks to work" -> "a white linen shirt").
  const STOP = /\s+(?:walks?|walking|sits?|sitting|stands?|standing|leans?|leaning|smiles?|is|are|was|as|while|and|on|at|through|into|by|near|against|holding|looking|with)\b.*$/i
  const sentences = prompt.split(/(?<=[.;])\s+/)
  const kept = sentences.map((s) => {
    if (allowPeople || !PERSON.test(s)) return s
    const object = s.match(OBJECT)?.[1]?.replace(STOP, "").trim()
    return object ? `${object}, shown on its own.` : ""
  }).map((s) => s.replace(PHOTO, "").replace(/\s{2,}/g, " ").trim()).filter(Boolean)
  return kept.join(" ") || "the product as clean flat shapes"
}

/** The user asked for people in their own brief. */
export const asksForPeople = (brief: string | null | undefined) => /\b(person|people|man|men|woman|women|model|someone|wearing|worn|on a body|influencer|customer)\b/i.test(brief ?? "")

// The single most effective lever against anatomy anomalies: a shot with
// no people in it can't have an extra-limb problem at all. Biases every
// post image toward product-only or environmental/lifestyle framing by
// default, only allowing a person into frame when the scene genuinely
// needs one (worn apparel, a hand demonstrating use, etc.) — the
// counting-language strengthening of POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD
// below is the second layer of defense for the cases where a person is
// still shown, not the only one.
export const NO_PEOPLE_BY_DEFAULT_GUARD = "prefer product-only or environmental/lifestyle framing with no visible people, unless the product or scene specifically requires a person (e.g. an apparel item worn on a body, a hand actively demonstrating product use) — when a person isn't genuinely needed, exclude people from the frame entirely rather than including one incidentally"

// Used instead of NO_PEOPLE_BY_DEFAULT_GUARD on the reference-image path
// only. Confirmed live (2026-08-26): for a real product whose only
// reference photo shows it worn on a person (e.g. apparel shot on a
// model), the blanket no-people bias above forces the model into
// isolating a worn garment into a standalone flat-lay it has never
// actually seen — a much harder edit than keeping the person — and it was
// observed resolving that conflict by dropping the product from the scene
// entirely rather than attempting the isolation. Copying the real person
// already in the reference photo carries much lower anatomy-defect risk
// than NO_PEOPLE_BY_DEFAULT_GUARD's original invented-from-scratch case
// (see that constant's comment above), since the model is tracing real
// proportions from an attached photo rather than hallucinating a person —
// so relaxing the bias specifically here doesn't reintroduce the problem
// that guard exists to prevent.
export const REFERENCE_IMAGE_PEOPLE_GUARD = "if the reference photo shows the product being worn, held, or used by a person, you may keep a person wearing or holding it in the new scene to preserve the product's real fit, drape, and appearance — do not try to isolate or extract the product away from a person if that would change how it naturally appears; if the reference photo shows the product on its own with no person, keep the new scene product-only as well"

// Posts-specific quality + negative-artifact language — deliberately NOT
// lib/ai/prompts.ts's shared IMAGE_QUALITY_SAFETY_BOILERPLATE (also used by
// the standalone Images tab). Two changes from
// that shared boilerplate: drops the redundant "professional photography"
// (already covered by PHOTOGRAPHY_STYLE above) and "8K ultra HD, sharp
// focus" (a generic superlative with nothing for the model to actually aim
// at), and adds explicit negative-artifact language — OpenAI's image
// models have no dedicated negative-prompt parameter, so every constraint
// has to be folded into the single positive prompt string, same as
// everything else here.
// "the main subject in crisp sharp focus... not soft, hazy, or out of
// focus" — contrastive rather than a bare superlative (the prior "8K ultra
// HD, sharp focus" removed in favor of PHOTOGRAPHY_STYLE's specific lens/
// lighting language was reasoned as "nothing for the model to actually aim
// at"; pairing a positive target with its negative opposite is the same
// pattern already used successfully elsewhere in this string, e.g.
// "authentic unretouched skin texture... avoid airbrushed or over-smoothed
// skin"). Scoped to "the main subject" specifically so it doesn't fight
// PHOTOGRAPHY_STYLE's own deliberate shallow-depth-of-field background blur.
// "no social media UI elements, no usernames or @handles, no URLs...,
// no 'link in bio'..., no fake app interface elements" — the existing
// "no text, no illegible text or symbols" wasn't specific enough:
// diffusion models hallucinate UI-like text (fake usernames, "link in
// bio", fake URLs) noticeably more often in photorealistic product-photo
// contexts than in the abstract Story/Carousel backgrounds, where the
// same generic guard already held up fine. Named explicitly here instead
// of trusting the generic phrase to cover it.
// Anatomy clause rewritten from vague "anatomically correct... correct
// number of fingers and limbs" to specific counting language — diffusion
// models respond far more reliably to concrete counts ("exactly two arms
// and two hands per person, five fingers per hand") than generic
// correctness phrasing, which reportedly wasn't enough to reliably prevent
// extra-limb anomalies (e.g. a woman with three hands). Also adds general
// surface-cleanliness language the guard previously lacked entirely.
/**
 * A guard minus its "no text / no letters" bans, for an image whose concept
 * puts real words in the scene -- "no watermarks", "no @handles", "no URLs"
 * and "no fake UI" stay. Exported for scripts/test-creative-concept.ts.
 */
export function withoutTextBans(guard: string): string {
  return guard
    .replace(/\bno text, /g, "")
    .replace(/no illegible text or symbols, /g, "")
    .replace(/no 'link in bio' or similar caption-style text, /g, "")
    .replace(/no letters or numbers, /g, "")
}

// Short on purpose (2026-12-23): the old guard was ~1,000 characters of
// "no X" items plus contradictions ("authentic, unretouched, like a customer
// photo" next to "8K, professionally lit, scroll-stopping"), which drowned
// the scene and pulled every image toward generic stock. The scene itself
// (the creative concept) is what makes an image good; this only keeps the
// hard bans: words / UI the image model hallucinates, and anatomy.
const TEXT_AND_UI_BANS = "no text, no illegible text or symbols, no 'link in bio' or similar caption-style text, no watermarks, no logos, no usernames or @handles, no URLs, no fake app interface elements"
const ANATOMY_GUARD = "any person has normal anatomy: two arms, two hands, five fingers per hand"
// Invented writing the model scatters on props (a fake address on a parcel, notes on sticky notes).
const PROP_WRITING_BAN = "no sticky notes, parcel labels, written addresses or screens full of text"
// Clutter is the commonest reason a post looks cheap.
const UNCLUTTERED = "uncluttered: one clear subject and only a few supporting props, generous empty space"
export const POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD = `${TEXT_AND_UI_BANS}, ${ANATOMY_GUARD}, natural textures, not a 3D render or CGI look, the main subject in sharp focus, clean polished commercial finish`
// The candid photo version: the same bans, with a real-photo finish instead of a polished one.
export const CANDID_QUALITY_AND_NEGATIVE_GUARD = `${TEXT_AND_UI_BANS}, ${PROP_WRITING_BAN}, ${ANATOMY_GUARD}, ${UNCLUTTERED}, natural skin and textures, not a 3D render or CGI look, the main subject in sharp focus, clean and fresh with no grain or noise, looks like a real professionally styled brand photo, not a stock photo`

// Now that the target canvas is 4:5 portrait (see PORTRAIT_DIMENSIONS
// above), Instagram's profile-grid preview crops it further to 3:4 — tighter
// than the 4:5 feed view. Keeping the subject and any key visual detail
// centered means it survives that extra crop instead of being clipped at
// the top/bottom edges.
export const CENTERED_COMPOSITION_GUARD = "keep the main subject, text, logos, and key visual elements centered in the frame — avoid placing them in the outer ~10% margin on any side"
// The candid photo version: subject off-centre like a real phone photo, but
// still clear of the edges a crop or overlay would cut.
export const CANDID_COMPOSITION_GUARD = "keep the main subject slightly off-centre but fully inside the frame, clear of the outer ~10% margin on every side"

// The only two genuinely unbounded pieces of the assembled prompt below —
// everything else (niche setting, negative guard, photography style,
// quality boilerplate) is a short, fixed, code-authored string. Capping
// these two directly (rather than checking the assembled total after the
// fact) guarantees the combined prompt can never silently balloon
// regardless of how verbose a future LLM response or a brand's
// target_audience field gets. generatePostImageSchema's own zod .max()
// (lib/validations/ai.ts) already rejects anything over the same limit
// before it reaches here, but this pipeline is reachable without going
// through that specific client path (e.g. "Regenerate image"), so it needs
// its own server-side floor — never trust a length limit enforced only by
// the caller.
//
// Was 600 -- shorter than the prompt-authoring stage's real target output
// (80-150 words, lib/ai/image-prompt-writer.ts), so a genuine, complete
// AI-authored prompt was being cut off before ever reaching the image
// provider -- the direct cause of the "generated prompt is too short/cut off" image
// quality issue this constant exists to guard against, not to cause. 1500
// gives real headroom above that target length while still bounding
// worst-case (e.g. a hand-pasted essay) length.
const MAX_IMAGE_PROMPT_CHARS = 1500
const MAX_TARGET_AUDIENCE_CHARS = 150

// Cuts at the last sentence boundary within budget, not mid-sentence/
// mid-word -- a raw slice() previously here could (and did) chop a
// complete AI-authored prompt off mid-clause, handing the image provider a
// garbled trailing fragment instead of a clean, complete description. Falls back
// to a word boundary when no sentence end falls in the back half of the
// budget (e.g. one unbroken run-on clause), and only cuts mid-word as an
// absolute last resort (a single "word" longer than the entire budget).
function capLength(text: string, max: number): string {
  if (text.length <= max) return text
  const truncated = text.slice(0, max)
  const lastSentenceEnd = Math.max(truncated.lastIndexOf(". "), truncated.lastIndexOf("! "), truncated.lastIndexOf("? "))
  if (lastSentenceEnd > max * 0.5) return truncated.slice(0, lastSentenceEnd + 1).trim()
  const lastSpace = truncated.lastIndexOf(" ")
  return (lastSpace > 0 ? truncated.slice(0, lastSpace) : truncated).trim()
}

// Word-boundary match, not a raw substring — a plain .includes() would
// false-positive on e.g. "apparel" containing the tech keyword "app", or
// "instead" containing the food keyword "tea".
function matchesKeyword(text: string, keyword: string): boolean {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`\\b${escaped}\\b`, "i").test(text)
}

function resolveNicheSetting(niche: string | null): string {
  if (!niche) return DEFAULT_NICHE_SETTING
  const match = NICHE_STYLE_PROFILES.find((profile) => profile.keywords.some((k) => matchesKeyword(niche, k)))
  return match?.setting ?? DEFAULT_NICHE_SETTING
}

function isTechLikeNiche(niche: string | null): boolean {
  if (!niche) return false
  return TECH_NICHE_KEYWORDS.some((k) => matchesKeyword(niche, k))
}

// Only applied for non-tech niches — a laptop/office scene is often
// actually correct for a genuine SaaS/tech brand, so the guard would be
// counterproductive there.
function buildNegativeGuard(niche: string | null): string {
  if (isTechLikeNiche(niche)) return ""
  return "avoid generic corporate stock-photo clichés — no laptops on a desk, no empty office interiors, no generic handshake or boardroom meeting scenes"
}

// When a real product photo is attached as an image-to-image reference
// (see lib/ai/image-provider.ts's images.edit call), the prompt needs to describe
// the SCENE/setting/lighting around the product rather than re-describing
// the product's own appearance — the LLM-generated imagePrompt does the
// latter by design (IMAGE_PROMPT_INSTRUCTION in prompts.ts explicitly asks
// for "the actual skincare product/routine/texture"), which would
// otherwise fight the reference image with conflicting appearance
// language. Wraps rather than strips, since that LLM-generated text still
// carries genuinely useful context (the post's specific message/theme)
// beyond just what the product looks like.
//
// Confirmed live (2026-08-27): this reference-image path — and only this
// path, matching the "some posts, not every post" report exactly, since
// it's the one case where productImageUrl is actually set — was
// intermittently coming back as a split/collage panel (two distinct
// scenes side by side) instead of one seamless photo. The prior wording
// ("keep its real appearance... completely unchanged... Place it into
// this new scene") asks for two things that read as two separate states
// — "unchanged from the reference" and "placed into a new scene" — a
// known image-to-image failure mode is rendering both states at once
// (the reference as shown, plus its new placement) rather than one
// integrated shot. Rewritten to ask for a single output unambiguously,
// with explicit negative language against the exact artifact seen,
// matching how POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD above already
// pairs a positive target with its specific negative opposite rather
// than trusting a generic quality phrase to cover it.
//
// Separately observed (2026-08-26), after the split-panel fix above was
// verified live: across several generations the reference product itself
// wasn't always clearly recognizable in the finished scene — the
// product-fidelity instruction was frontloaded once, then followed by
// `sceneDescription`'s own large block of unrelated styling/negative-guard
// text (PHOTOGRAPHY_STYLE, POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD, etc.),
// diluting how much weight the model gave it. Reinforced the instruction a
// second time at the end of the prompt (immediately alongside the
// single-photo language, the other place this function already asks for
// something the model must not drop), with explicit negative language
// against the product being omitted, obscured, or swapped — same
// positive+negative pairing convention as the rest of this file.
//
// Clothing (2027-01-01): "shape, color, packaging, and label" says nothing
// a garment is made of, and tiered / ruffled pieces came back with tiers
// added or merged. For a fashion / apparel brand the wrapper names the
// construction instead; every other category keeps the wording above.
export function wrapForReferenceImage(sceneDescription: string, brandNiche?: string | null): string {
  const apparel = isApparelNiche(brandNiche ?? null)
  const replicate = apparel
    ? "The attached reference photo shows the real garment — reproduce its construction exactly: the neckline, straps, hardware, closures, sleeves, waist, length, the exact number of layers or tiers, the hem shape, and the print's scale and colours. Do not add, remove or merge layers, tiers or ruffles, and do not restyle it. Put that exact garment, faithfully, into a single new photograph of this scene"
    : "The attached reference photo shows the real product — replicate its exact appearance (shape, color, packaging, and label) faithfully into a single new photograph of this scene"
  const placed = apparel ? "the exact reference garment, its construction unchanged," : "the exact reference product"
  return `${replicate}: ${sceneDescription}. The reference product must be clearly visible, in focus, and recognizable as the central subject — do not omit it, crop it out of frame, obscure it behind other objects, or substitute a different item in its place. Output must be ONE seamless photograph only, photographed once from a single camera angle — not a comparison, not a before/after, not a split image, not a side-by-side, not a collage, not multiple panels or frames; one continuous scene with ${placed} naturally placed in it and clearly visible.`
}

/** A fashion / apparel brand: the same keywords as the apparel scene profile above. */
export function isApparelNiche(niche: string | null): boolean {
  if (!niche) return false
  const apparel = NICHE_STYLE_PROFILES.find((profile) => profile.keywords.includes("apparel"))
  return !!apparel?.keywords.some((k) => matchesKeyword(niche, k))
}

function simplifyPrompt(prompt: string, brandNiche: string | null, hasReferenceImage: boolean, editorial = false, subject = "", inSceneText: string | null = null): string {
  const core = prompt.split(",")[0]?.trim() || prompt.slice(0, 150)
  const quality = editorial ? EDITORIAL_QUALITY_GUARD : CANDID_QUALITY_AND_NEGATIVE_GUARD
  const sceneDescription = [
    core,
    inSceneText ? `the text reads exactly "${inSceneText}", spelled correctly, on a real object in the scene` : "",
    subject,
    brandNiche ? `${brandNiche} brand` : "",
    resolveNicheSetting(brandNiche),
    editorial ? EDITORIAL_GRAPHIC_STYLE : CANDID_PHOTO_STYLE,
    hasReferenceImage && !editorial ? REFERENCE_IMAGE_PEOPLE_GUARD : editorial ? EDITORIAL_NO_PEOPLE_GUARD : CANDID_PEOPLE_DIRECTION,
    editorial ? CENTERED_COMPOSITION_GUARD : CANDID_COMPOSITION_GUARD,
    editorial ? "" : CANDID_PHOTO_GUARD,
    inSceneText ? withoutTextBans(quality) : quality,
  ].filter(Boolean).join(", ")
  if (!hasReferenceImage) return editorial ? `${EDITORIAL_LEAD} ${sceneDescription}` : sceneDescription
  return editorial ? wrapForEditorialReference(sceneDescription) : wrapForReferenceImage(sceneDescription, brandNiche)
}

export type BackgroundImageResult =
  | { success: true; buffer: Buffer; mimeType: string; provider: typeof IMAGE_PROVIDER; attempts: ImageGenerationAttempt[] }
  | { success: false; error: string; attempts: ImageGenerationAttempt[] }

/**
 * Fetches a single background image buffer via OpenAI's gpt-image-2 (see
 * lib/ai/image-provider.ts) — every plan, every trial, no provider
 * branching — retrying once with `fallbackPrompt` on failure. Never
 * throws. This is the shared "get me a good image buffer" half of
 * generatePostImage below, minus its niche-specific prompt-building and
 * template compositing — reused as-is by any caller that just wants a
 * plain, uncomposited background image (e.g. carousel slide backgrounds in
 * lib/ai/carousel-slide-background.ts).
 *
 * `plan`/`isInternalUnlimitedUser` are kept as parameters (unused for
 * provider selection now that every plan resolves to the same provider)
 * rather than removed, since every call site still has them on hand from
 * resolving the caller's plan for credit-charging purposes, and removing
 * them here would just be a cosmetic signature change across every caller
 * for no behavioral gain.
 */
export async function fetchBackgroundImage(
  prompt: string,
  fallbackPrompt: string,
  _plan: UserPlan,
  _isInternalUnlimitedUser: boolean,
  dimensions: ImageDimensions = PORTRAIT_DIMENSIONS,
  /** Real uploaded product photo (products.image_urls[0]) — sent as an
   * image-to-image reference via OpenAI's images.edit endpoint (see
   * lib/ai/image-provider.ts). */
  productImageUrl?: string | null,
  /** gpt-image-2 quality; omitted = "medium". "low" is raised to "medium"
   * when productImageUrl is set (see resolveImageQuality). */
  requestedQuality?: ImageQuality
): Promise<BackgroundImageResult> {
  const quality = resolveImageQuality(requestedQuality, !!productImageUrl)
  console.log(`[post-image-pipeline] fetchBackgroundImage provider=${IMAGE_PROVIDER} quality=${quality} dimensions=${dimensions.width}x${dimensions.height} productReference=${productImageUrl ? "yes" : "no"}`)

  // One entry per real attempt (not just the final outcome) — this is what
  // makes "how often does the near-blank/near-black check trip, and at
  // which attempt" answerable going forward once the caller persists it
  // (see app/api/v1/ai/post-image/generate/route.ts). Previously only the
  // whole call's outcome was ever logged, so a moderate silent-retry rate
  // inside this function was invisible in the data entirely.
  const attempts: ImageGenerationAttempt[] = []

  let attempt = await fetchAndCheckImage(prompt, "1-primary", dimensions, productImageUrl, quality)
  attempts.push({ attemptNumber: 1, provider: IMAGE_PROVIDER, promptVariant: "primary", success: !("error" in attempt), failureReason: "error" in attempt ? attempt.reason : null, errorMessage: "error" in attempt ? attempt.error : null, costUsd: attempt.costUsd })

  if ("error" in attempt && attempt.timedOut) {
    // A simplified prompt doesn't make the provider any faster -- a second
    // attempt after a timeout would just double the wait before failing.
    console.error(`[post-image-pipeline] first attempt timed out, skipping the fallback attempt:`, attempt.error)
    return { success: false, error: `Couldn't generate a usable image. Attempt 1 (primary): ${attempt.error}`, attempts }
  }

  if ("error" in attempt && attempt.billed) {
    // One image per item: attempt 1 returned an image (billed) that failed
    // the quality check (near-blank / near-black) -- no second image; the
    // caller refunds the credits instead.
    console.error(`[post-image-pipeline] first attempt returned an unusable image, no fallback attempt:`, attempt.error)
    return { success: false, error: `Couldn't generate a usable image. Attempt 1 (primary): ${attempt.error}`, attempts }
  }

  if ("error" in attempt) {
    // No image was produced (an error or a policy rejection), so nothing
    // was billed -- the one case a second attempt is allowed.
    const firstError = attempt.error
    console.error(`[post-image-pipeline] first attempt failed:`, attempt.error)
    attempt = await fetchAndCheckImage(fallbackPrompt, "2-fallback", dimensions, productImageUrl, quality)
    attempts.push({ attemptNumber: 2, provider: IMAGE_PROVIDER, promptVariant: "fallback", success: !("error" in attempt), failureReason: "error" in attempt ? attempt.reason : null, errorMessage: "error" in attempt ? attempt.error : null, costUsd: attempt.costUsd })

    if ("error" in attempt) {
      console.error(`[post-image-pipeline] retry also failed:`, attempt.error)
      // Both attempts' errors, not just the last -- they can differ (e.g. a
      // moderation block, then a timeout).
      return { success: false, error: `Couldn't generate a usable image after two attempts. Attempt 1 (primary): ${firstError} | Attempt 2 (fallback): ${attempt.error}`, attempts }
    }
  }

  return { success: true, buffer: attempt.buffer, mimeType: "image/png", provider: IMAGE_PROVIDER, attempts }
}

export interface GeneratePostImageOptions {
  imagePrompt: string
  /** The concept's words on a real prop (lib/ai/creative-concept.ts, <= 6
   * words). Only for these images the "no text / no letters" bans are
   * dropped (watermarks, @handles, URLs and fake UI stay banned), the exact
   * text is quoted in the prompt, and the brand logo is stamped on the
   * text-free result instead of an overlay. */
  inSceneText?: string | null
  brandNiche: string | null
  targetAudience: string | null
  template: PostTemplateId
  colorTheme: ColorTheme
  /** The one piece of user-typed text to composite onto the image — fully
   * optional. Omitted/empty means no text overlay of any kind: no
   * auto-filled headline from a picked hook, no auto-filled CTA from
   * brand.cta_phrase, nothing generated ever gets stamped on the photo
   * unless the caller explicitly provides this. */
  captionText?: string | null
  /** Which curated font (lib/design/fonts.ts) renders captionText, if any
   * is provided — falls back to the pre-existing Anton font when omitted. */
  fontId?: string
  /** Multiplies captionText's headline font size — falls back to 1.0 (the
   * pre-existing fixed sizes) when omitted. See CompositePostImageOptions'
   * own comment for why this can't overflow the template's box. */
  textSizeScale?: number | null
  logoUrl: string | null
  /** Kept for credit-charging/logging call sites that already have this on
   * hand -- every plan resolves to the same provider now (see fetchBackgroundImage). */
  plan: UserPlan
  /** Internal owner-bypass -- same reasoning as `plan` above, no longer
   * changes which provider is used. */
  isInternalUnlimitedUser: boolean
  /** Real uploaded product photo (products.image_urls[0]), if the user
   * picked a product for this post. Used as an image-to-image
   * reference (see lib/ai/image-provider.ts) -- also switches the assembled
   * prompt onto the scene-focused hasReferenceImage path below rather than
   * re-describing the product's appearance from scratch. */
  productImageUrl?: string | null
  /** gpt-image-2 quality for the background; omitted = "medium". "low"
   * is raised to "medium" when productImageUrl is set. */
  quality?: ImageQuality
  /** The brand's own photo to use as the background (lib/brand-photos.ts
   * + lib/ai/photo-fit.ts) -- a real photo that fits the post first. Set = no image is generated; the
   * photo goes through the same text-style / compositing / resize steps.
   * Unreachable = generated as usual. */
  brandPhotoUrl?: string | null
  /** Never generate an AI image: an unreachable brand photo fails instead
   * (the daily draft, which no one asked for, must never bill an image). */
  brandPhotoOnly?: boolean
  /** Client-chosen aspect ratio (generatePostImageSchema's aspectRatio) —
   * only actually changes the output when there's no text overlay
   * (captionText empty). See resolvePostImageDimensions and the
   * willCompositeText branch below. Omitted defaults to 4:5 portrait. */
  aspectRatio?: "4:5" | "1:1" | "9:16"
  /** Which background style to render -- PHOTOGRAPHY_STYLE (photorealistic
   * studio product shot) or EDITORIAL_GRAPHIC_STYLE (flat editorial
   * composition). Omitted defaults to PHOTOGRAPHY_STYLE, today's existing
   * behavior, so every caller that doesn't pass this (Carousel, Story,
   * Autopilot) is unaffected. */
  visualStyle?: "studio_scene" | "editorial_graphic"
  /** The user's own brief -- editorial graphic shows people only when it asks for them. */
  userBrief?: string | null
  /** The post's product (its name) -- what an editorial graphic depicts, faithfully. */
  productName?: string | null
  /** Only meaningful when template is "hard_truth_checklist" -- the
   * caption's own checklist_* fields (see types/app.ts's GeneratedCaption),
   * threaded straight through to lib/image/post-compositor.ts's
   * compositeHardTruthChecklist. This template has no photo at all, so
   * imagePrompt/captionText/aspectRatio/visualStyle above are all ignored
   * for it -- see generatePostImage's own early-exit branch. Omitted (or
   * checklistHeadline empty) falls through to the normal AI-image path
   * instead of a broken empty checklist card -- see that branch's own
   * comment for why. */
  checklistHeadline?: string
  checklistHighlightedPhrase?: string | null
  checklistWrongItems?: string[]
  checklistRightItems?: string[]
  checklistClosingLine?: string | null
  /** Only meaningful when template is "annotated_product" -- the caption's
   * annotated_* fields (lib/ai/annotated-product.ts). Needs productImageUrl;
   * without it (or without the copy) the post renders as product_focus. */
  annotatedHeadline?: string
  annotatedKeyword?: string | null
  annotatedCallouts?: string[]
  /** annotated_product's bottom strip. */
  brandName?: string | null
  ctaText?: string | null
  /** The caption's visual brief (already sanitized). A kind that isn't
   * "the product in a setting" (sketch, swatches, a sequence, a side-by-side
   * comparison) drops the product reference photo for this image. */
  visualBrief?: VisualBrief
  /** The brand's art direction (lib/ai/brand-brain.ts) -- palette, props,
   * setting, photo style and never-show list for every scene. Omitted = unchanged. */
  artDirection?: ArtDirection | null
  /** Content-matched layout for captionText (lib/design/text-layouts.ts) --
   * replaces the template's text treatment when set. */
  textLayout?: TextLayoutId | null
  kicker?: string | null
  highlight?: string | null
  bodyFontId?: string | null
}

async function annotatedProductImage(options: GeneratePostImageOptions, photoUrl: string, callouts: string[]): Promise<PostImagePipelineResult> {
  try {
    const { res, body: photo } = await safeFetch(photoUrl, { maxBytes: 20 * 1024 * 1024, timeoutMs: 20_000, accept: (type) => !type || type.startsWith("image/") })
    if (!res.ok) throw new Error(`product photo fetch failed (${res.status})`)
    let cutout: Buffer | null = null
    try {
      cutout = await removeBackground(new Blob([new Uint8Array(photo)], { type: res.headers.get("content-type") ?? "image/png" }), { timeoutMs: 30_000 })
    } catch (err) {
      console.error("[post-image-pipeline] annotated_product background removal failed, using the framed photo:", err instanceof Error ? err.message : err)
    }
    const { buffer, warnings } = await compositeAnnotatedProduct({
      palette: options.colorTheme.palette,
      productImage: cutout ?? photo,
      cutout: !!cutout,
      headline: options.annotatedHeadline!,
      keyword: options.annotatedKeyword ?? null,
      callouts,
      brandName: options.brandName ?? "",
      ctaText: options.ctaText ?? null,
      fontId: options.fontId,
      motifs: options.artDirection?.motifs ?? null,
    })
    console.log(`[post-image-pipeline] annotated_product composited: ${buffer.length} bytes (${cutout ? "cut-out" : "framed photo"}, no AI image call made)`)
    return {
      success: true,
      buffer,
      mimeType: "image/png",
      fullPrompt: `annotated_product (product photo, ${cutout ? "background removed" : "framed"}, no AI scene)`,
      provider: "none",
      attempts: [],
      textComposited: true,
      textStyle: null,
      warnings,
    }
  } catch (err) {
    console.error("[post-image-pipeline] annotated_product compositing failed:", err instanceof Error ? `${err.name}: ${err.message}` : err)
    return { success: false, error: "Couldn't finish styling the product image. Please try again.", attempts: [] }
  }
}

/**
 * Generates the base image via OpenAI's gpt-image-2 (see
 * lib/ai/image-provider.ts) — every plan, no provider branching — retrying
 * once with a simplified prompt if the first attempt fails outright or
 * comes back low-quality — capped at 1 auto-retry, 2 attempts total — then
 * composites the chosen template's overlay onto it. Never throws — every
 * failure mode returns { success: false } so the route can surface a clean
 * inline error instead of a silent blank preview.
 */
export async function generatePostImage(rawOptions: GeneratePostImageOptions): Promise<PostImagePipelineResult> {
  // Single place the brief decides the product reference -- everything below
  // (prompt path, quality, the provider call) reads options.productImageUrl.
  const options: GeneratePostImageOptions = rawOptions.visualBrief && !briefUsesProductReference(rawOptions.visualBrief)
    ? { ...rawOptions, productImageUrl: null }
    : rawOptions
  // hard_truth_checklist has no photo at all -- a flat card composited
  // entirely from its own checklist_* fields, never from imagePrompt/
  // captionText. Skips fetchBackgroundImage (and the AI-image credit
  // spend that comes with it) entirely -- real credits saved per
  // generation for this template, not just a visual choice. Guarded on
  // checklistHeadline actually being present (not just the template id)
  // so a caller that picked this template but never forwarded checklist
  // data (there's exactly one today -- app/api/v1/dashboard/
  // generate-daily-draft/route.ts, which never composites ANY text
  // overlay for ANY template) falls through to the existing "no caption
  // text" plain-background path below instead of producing a broken,
  // empty checklist card.
  // notes_app: the note is drawn by the post design (lib/image/post-card-compositor.ts)
  // over this plain card -- no photo, so no image-model call and no spend.
  if (options.template === "notes_app") {
    const { width, height } = resolvePostImageDimensions(options.aspectRatio)
    const buffer = await sharp({ create: { width, height, channels: 3, background: "#fbf8f1" } }).jpeg({ quality: 90 }).toBuffer()
    return { success: true, buffer, mimeType: "image/jpeg", fullPrompt: "notes_app (plain card, no AI photo)", provider: "none", attempts: [], textComposited: false, textStyle: null }
  }

  if (options.template === "hard_truth_checklist" && options.checklistHeadline?.trim()) {
    try {
      const { buffer: composited, warnings } = await compositeHardTruthChecklistWithWarnings({
        colorTheme: options.colorTheme,
        logoUrl: options.logoUrl,
        fontId: options.fontId,
        textSizeScale: options.textSizeScale ?? undefined,
        headline: options.checklistHeadline,
        highlightedPhrase: options.checklistHighlightedPhrase ?? null,
        wrongItems: options.checklistWrongItems ?? [],
        rightItems: options.checklistRightItems ?? [],
        closingLine: options.checklistClosingLine ?? null,
      })
      console.log(`[post-image-pipeline] hard_truth_checklist composited successfully: ${composited.length} bytes (no AI image call made)`)
      return {
        success: true,
        buffer: composited,
        mimeType: "image/png",
        fullPrompt: "hard_truth_checklist (flat card, no AI photo)",
        provider: "none",
        attempts: [],
        textComposited: true,
        textStyle: null,
        warnings,
      }
    } catch (err) {
      console.error("[post-image-pipeline] hard_truth_checklist compositing failed:", err instanceof Error ? `${err.name}: ${err.message}` : err)
      return { success: false, error: "Couldn't finish styling the generated image. Please try again.", attempts: [] }
    }
  }

  // annotated_product: the real product photo (background removed via
  // remove.bg, lib/image/remove-background.ts) with handwritten callouts --
  // no AI scene, no image-model spend. A failed cut-out keeps the template
  // with the photo in a rounded frame. Without a product photo or the copy
  // it can't be drawn, so the post renders as product_focus instead.
  if (options.template === "annotated_product") {
    const photoUrl = rawOptions.productImageUrl
    const callouts = (options.annotatedCallouts ?? []).filter((c) => c.trim())
    if (!photoUrl || !options.annotatedHeadline?.trim() || callouts.length < 3) {
      console.error(`[post-image-pipeline] annotated_product without ${photoUrl ? "its copy" : "a product photo"} -- rendering product_focus`)
      return generatePostImage({ ...rawOptions, template: "product_focus" })
    }
    return annotatedProductImage(options, photoUrl, callouts)
  }

  // Deterministic grounding, independent of how well the LLM-generated
  // imagePrompt followed instructions — every image gets an
  // industry-appropriate setting, a consistent premium photography style,
  // and (for non-tech niches) a guard against generic corporate stock-photo
  // compositions, regardless of what the model itself produced. The two
  // caller-supplied pieces are length-capped before joining so neither an
  // unusually long LLM-generated imagePrompt nor a verbose brand
  // target_audience can push the assembled prompt toward an unwieldy
  // length — every other piece here is a short, fixed string.
  const cappedImagePrompt = capLength(options.imagePrompt, MAX_IMAGE_PROMPT_CHARS)
  const cappedTargetAudience = options.targetAudience ? capLength(options.targetAudience, MAX_TARGET_AUDIENCE_CHARS) : null
  const hasReferenceImage = !!options.productImageUrl
  const captionText = options.captionText?.trim() || ""
  const willCompositeText = !!captionText && options.template !== "blank"

  // One scene's full prompt text around its creative core -- the post's
  // imagePrompt, or (split layer) one half of a split brief.
  // A photo (the default) is a candid phone photo (CANDID_PHOTO_STYLE): a
  // person or hands using the product, off-centre, real setting. The
  // editorial graphic look keeps its flat, product-only composition.
  const editorial = options.visualStyle === "editorial_graphic"
  const editorialPeople = editorial && asksForPeople(options.userBrief)
  const inSceneText = options.inSceneText?.trim() || null
  // The image carries its own words: the text bans come off, the rest stay.
  const allowText = (guard: string) => (inSceneText ? withoutTextBans(guard) : guard)
  const sceneFor = (core: string, withReference: boolean) => [
    editorial ? editorialCore(core, editorialPeople) : core,
    inSceneText ? `the text reads exactly "${inSceneText}", spelled correctly, on a real object in the scene` : "",
    // The editorial graphic depicts the post's real product / subject, never a recoloured stand-in.
    editorial ? editorialSubjectLine({ productName: options.productName, hasReference: withReference, topic: options.userBrief ?? options.imagePrompt }) : "",
    options.brandNiche ? `${options.brandNiche} brand` : "",
    resolveNicheSetting(options.brandNiche),
    cappedTargetAudience ? `styled to appeal to ${cappedTargetAudience}` : "",
    editorial ? EDITORIAL_GRAPHIC_STYLE : candidPhotoStyle(options.artDirection),
    withReference && !editorial ? REFERENCE_IMAGE_PEOPLE_GUARD : editorial ? (editorialPeople ? NO_PEOPLE_BY_DEFAULT_GUARD : EDITORIAL_NO_PEOPLE_GUARD) : CANDID_PEOPLE_DIRECTION,
    editorial ? "" : buildNegativeGuard(options.brandNiche),
    // Only relevant when there's actually going to be a text overlay —
    // biasing every image toward a simpler lower third no longer makes
    // sense now that a clean, text-free image is the default (Commit 2:
    // text overlay is opt-in, not auto-injected).
    willCompositeText ? "leave the lower third of the frame visually simpler and less busy for a text overlay" : "",
    editorial ? CENTERED_COMPOSITION_GUARD : CANDID_COMPOSITION_GUARD,
    editorial ? "" : CANDID_PHOTO_GUARD,
    allowText(editorial ? EDITORIAL_QUALITY_GUARD : CANDID_QUALITY_AND_NEGATIVE_GUARD),
    // The editorial look keeps the brand's colours and motifs, never its photo direction.
    artDirectionImageClause(options.artDirection, { photography: !editorial }),
  ].filter(Boolean).join(", ")
  // The editorial look leads the prompt: image models weight the opening
  // most, and a photo-worded scene ahead of it turned "Editorial graphic"
  // posts into photographs.
  const sceneDescription = sceneFor(cappedImagePrompt, hasReferenceImage)
  const wrapReference = editorial ? wrapForEditorialReference : (scene: string) => wrapForReferenceImage(scene, options.brandNiche)
  const fullPrompt = hasReferenceImage ? wrapReference(sceneDescription) : editorial ? `${EDITORIAL_LEAD} ${sceneDescription}` : sceneDescription

  // Passes the UNwrapped sceneDescription, not fullPrompt -- simplifyPrompt
  // extracts its "core" topic from the first comma-separated segment, and
  // wrapForReferenceImage's own wrapper text starts with a comma right
  // after "reference photo", which would hijack that extraction if passed
  // the already-wrapped fullPrompt. simplifyPrompt applies the same
  // wrapping itself, once it has the real core.
  const editorialSubject = (withReference: boolean) => (editorial ? editorialSubjectLine({ productName: options.productName, hasReference: withReference, topic: options.userBrief ?? options.imagePrompt }) : "")
  const retryPrompt = simplifyPrompt(sceneDescription, options.brandNiche, hasReferenceImage, editorial, editorialSubject(hasReferenceImage), inSceneText)
  const requestedDimensions = resolvePostImageDimensions(options.aspectRatio)
  // A split brief with both halves becomes two images composited side by
  // side (lib/ai/split-layer.ts); otherwise the single prompt, as before.
  const brief = options.visualBrief
  // A brand photo is a photograph -- never the editorial graphic look.
  const brandPhoto = options.brandPhotoUrl && !editorial ? await download(options.brandPhotoUrl) : null
  if (options.brandPhotoOnly && !brandPhoto) return { success: false, error: "The brand photo couldn't be used (no AI image for this request).", attempts: [] }
  if (options.brandPhotoUrl && !brandPhoto) console.error("[post-image-pipeline] brand photo unreachable -- generating an image instead")
  const result = brandPhoto
    ? { success: true as const, buffer: brandPhoto, mimeType: "image/jpeg", provider: "brand_photo" as const, attempts: [] as ImageGenerationAttempt[], split: undefined }
    : await generateWithSplitLayer({
    brief, dims: requestedDimensions, plan: options.plan, isInternalUnlimitedUser: options.isInternalUnlimitedUser, quality: options.quality,
    fetchImage: fetchBackgroundImage,
    buildHalf: (text, side) => {
      const ref = brief && halfUsesProductReference(brief, side) ? options.productImageUrl : null
      const scene = sceneFor(`a photorealistic scene featuring ${text}, single subject centred in a narrow vertical frame`, !!ref)
      return { prompt: ref ? wrapReference(scene) : scene, fallbackPrompt: simplifyPrompt(scene, options.brandNiche, !!ref, editorial, editorialSubject(!!ref)), productImageUrl: ref }
    },
    single: () => fetchBackgroundImage(fullPrompt, retryPrompt, options.plan, options.isInternalUnlimitedUser, requestedDimensions, options.productImageUrl, options.quality),
  })
  if (!result.success) return result
  const split = result.split

  // Text treatment, computed once from the raw background at the region the
  // text will occupy (the template's zone, or FullPost's bottom-third overlay
  // when there's no caption) -- post text is always white, so preferLight.
  const textStyle = await computeTextStyleSafe(result.buffer, postTextRegion(options.template, willCompositeText), { preferLight: true })

  // No caption text (the new default) — skip compositePostImage entirely
  // rather than compositing an empty/placeholder overlay. Still needs the
  // same resize-to-target-canvas normalization compositePostImage's own
  // sharp call does, so the output is consistent regardless of which path
  // ran (and regardless of what resolution the provider actually returned).
  // This is the one path that actually honors a non-default aspectRatio —
  // see requestedDimensions above and the composited branch's comment below.
  if (!willCompositeText) {
    console.log(`[post-image-pipeline] no caption text provided -- skipping text compositing, returning plain background at ${requestedDimensions.aspectRatio}`)
    try {
      const resized = await sharp(result.buffer).resize(requestedDimensions.width, requestedDimensions.height, { fit: "cover" }).png().toBuffer()
      // Words in the picture: no overlay will be drawn, so the logo goes on here.
      const normalized = inSceneText && options.logoUrl ? await stampLogo(resized, options.logoUrl) : resized
      return { success: true, buffer: normalized, mimeType: "image/png", fullPrompt, provider: result.provider, attempts: result.attempts, textComposited: false, textStyle, warnings: [], split }
    } catch (err) {
      console.error("[post-image-pipeline] normalizing plain background failed:", err instanceof Error ? `${err.name}: ${err.message}` : err)
      return { success: false, error: "Couldn't finish preparing the generated image. Please try again.", attempts: result.attempts }
    }
  }

  // compositePostImage's SVG templates use fixed pixel anchors tuned for
  // the 1080x1350 canvas (see lib/image/post-compositor.ts's CANVAS_WIDTH/
  // CANVAS_HEIGHT) -- a requested 1:1 or 9:16 aspectRatio is silently
  // ignored on this path until the templates themselves become
  // dimension-aware. Logged (not surfaced as an error) since a captioned
  // image at 4:5 is still a fully valid, working result -- just not the
  // exact ratio asked for.
  if (options.aspectRatio && options.aspectRatio !== "4:5") {
    console.log(`[post-image-pipeline] aspectRatio=${options.aspectRatio} requested but ignored -- text compositing templates are locked to 4:5 for now`)
  }

  console.log(
    `[post-image-pipeline] compositing: template=${options.template} colorTheme=${options.colorTheme.id} logoUrl=${options.logoUrl ? "present" : "none"} captionLen=${captionText.length}`
  )

  try {
    const { buffer: composited, warnings } = await compositePostImageWithWarnings(result.buffer, {
      template: options.template,
      colorTheme: options.colorTheme,
      captionText,
      logoUrl: options.logoUrl,
      fontId: options.fontId,
      textSizeScale: options.textSizeScale ?? undefined,
      textStyle,
      textLayout: options.textLayout ?? null,
      kicker: options.kicker ?? null,
      highlight: options.highlight ?? null,
      bodyFontId: options.bodyFontId ?? null,
    })
    console.log(`[post-image-pipeline] composited successfully: ${composited.length} bytes${warnings.length ? ` warnings=${warnings.join(",")}` : ""}`)
    return { success: true, buffer: composited, mimeType: "image/png", fullPrompt, provider: result.provider, attempts: result.attempts, textComposited: true, textStyle, warnings, split }
  } catch (err) {
    console.error("[post-image-pipeline] compositing failed:", err instanceof Error ? `${err.name}: ${err.message}\n${err.stack}` : err)
    return { success: false, error: "Couldn't finish styling the generated image. Please try again.", attempts: result.attempts }
  }
}
