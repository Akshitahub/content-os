import {
  fetchBackgroundImage,
  wrapForReferenceImage,
  PHOTOGRAPHY_STYLE,
  REFERENCE_IMAGE_PEOPLE_GUARD,
  POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD,
} from "./post-image-pipeline"
import type { ImageQuality } from "./image-provider"
import { type Vibe, DEFAULT_VIBE, VIBE_BACKGROUND_STYLES, VIBE_FALLBACK_COLORS, ABSTRACT_SAFETY_BOILERPLATE, describeColor } from "./vibe-background-styles"
import type { UserPlan } from "@/types/app"
import { SPLIT_LABEL_GUARD, briefScene as sharedBriefScene, briefUsesProductReference, halfBrief, halfUsesProductReference, type VisualBrief, artDirectionColors, artDirectionImageClause, artDirectionShortClause } from "./visual-brief"
import { generateWithSplitLayer, type SplitBackgroundResult } from "./split-layer"
import type { BrandRow } from "@/types/database"
import { artDirectionFrom } from "./brand-brain"

// Preserves the pre-existing export name for callers (e.g.
// app/api/v1/ai/carousel/slide-image/generate/route.ts) — the type itself
// now lives in vibe-background-styles.ts, shared with
// lib/ai/story-slide-background.ts.
export type CarouselVibe = Vibe

// fetchBackgroundImage's default canvas (PORTRAIT_DIMENSIONS) -- the split layer composites at it.
const CAROUSEL_DIMENSIONS = { width: 1080, height: 1350, aspectRatio: "4:5" }

function resolveBrandColors(brand: BrandRow): string[] {
  const colors: string[] = []
  if (brand.primary_color) colors.push(brand.primary_color)
  if (Array.isArray(brand.color_palette)) {
    for (const c of brand.color_palette) {
      if (typeof c === "string" && c && !colors.includes(c)) colors.push(c)
    }
  }
  return colors
}

// Confirmed live (2026-08-27): generated several real carousels and found
// hallucinated on-image text on CTA slides (e.g. a background that
// rendered "Upgrade Your Commute" and "with Noise" as real, legible
// typography). The fix at the time was to stop quoting the CTA's literal
// tagline and describe a generic closing mood instead, on the theory that
// a hook's headline is safely "topic-shaped" (e.g. "5 Morning Habits for
// Productivity") rather than a quotable branded line.
//
// Confirmed live AGAIN (2026-08-29): that theory was wrong. Reproduced a
// hook slide whose headline ("Your brand voice, AI-enhanced") is itself
// punchy, tagline-shaped copy — this function's old
// `evokes the mood of: "${headline}"` line quoted it directly, and the
// diffusion model rendered it as literal on-image text, at a different
// position than SlidePreview's real overlaid <h2>. The two together read
// as duplicated, offset text on the same slide (the actual bug report).
// "Topic-shaped vs. tagline-shaped" isn't a reliable distinction to make
// from the headline text alone, so both roles now get the same
// treatment: never quote the literal headline into the prompt. Brand
// niche (already a short, generic category descriptor like "skincare" or
// "handmade jewelry" — not a message anyone would expect rendered as
// text) replaces it for whatever topical grounding is still useful,
// falling back to the vibe/colors alone when a brand has no niche set.
// Names the region reserved for the productImage corner overlay
// CarouselBuilder.tsx's SlidePreview already draws per slide type (see its
// "Product image — cover: right side; content: top-right badge; cta:
// centered top" comment) as the one to keep visually simple, so a real
// photorealistic background doesn't compete with that overlay for the same
// space. Falls back to a generic calm-negative-space line for a slide type
// this function doesn't otherwise recognize.
function resolveProductSafeZoneGuard(slideType?: "cover" | "content" | "cta"): string {
  if (slideType === "cover") {
    return "the product fills the right two-thirds of the frame, keeping the left third simple and uncluttered for a text overlay"
  }
  if (slideType === "content") {
    return "keep the top-right corner of the frame simple and reserved for a small badge overlay, with the product and scene filling the rest of the frame"
  }
  if (slideType === "cta") {
    return "the product occupies the upper-center of the frame, keeping the lower two-thirds of the frame calm and uncluttered for a text overlay"
  }
  return "leave generous calm negative space for a text overlay"
}

function buildSlidePrompt(niche: string | null, vibe: Vibe, colors: string[], role: "hook" | "cta" | "body", productImageUrl?: string | null, slideType?: "cover" | "content" | "cta", customPrompt?: string, userDirection?: string | null, point?: SlidePoint | null): string {
  // Descriptive color names, not raw hex — diffusion models reliably follow
  // "a vibrant orange-red" but ignore "#FF5733" outright, confirmed via real
  // testing (see docs/research/seedream-5-lite-evaluation.md).
  const colorNames = colors.map(describeColor).filter((c): c is string => !!c).slice(0, 3)
  const trimmedCustom = customPrompt?.trim()

  // A real uploaded product photo switches this from an abstract gradient
  // background to a genuine photorealistic scene with the product placed
  // in it (same reference-image prompt pieces Post/Ad Maker/Stories
  // already use, see lib/ai/post-image-pipeline.ts) — the slide's own
  // headline/CTA text is still overlaid client-side afterward
  // (CarouselBuilder.tsx's SlidePreview), so this only needs to keep that
  // text's (and the productImage overlay's) safe zone calm, not avoid
  // rendering text itself the way the abstract-only prompt below does.
  if (productImageUrl) {
    // The direction (a catalogue photo's candid scene, the slide's point) is
    // the scene -- it was dropped here when a slide had no visual brief.
    const sceneDescription = [
      trimmedCustom,
      userDirectionLine(userDirection),
      PHOTOGRAPHY_STYLE,
      // With a point, the reference's own person / outfit is NOT kept.
      point ? "" : REFERENCE_IMAGE_PEOPLE_GUARD,
      niche ? `${niche} brand` : "",
      VIBE_BACKGROUND_STYLES[vibe],
      colorNames.length > 0 ? `color palette inspired by ${colorNames.join(" and ")}` : "",
      resolveProductSafeZoneGuard(slideType),
      POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD,
    ].filter(Boolean).join(", ")
    return point ? wrapForStyledReference(sceneDescription, point) : wrapForReferenceImage(sceneDescription, niche)
  }

  // The SocioPosts-authored (and possibly user-edited) scene, when present,
  // replaces the old generic "abstract atmospheric background..." opener
  // as the creative core -- every guard after it (vibe style, color
  // palette, and critically the hard "no text/words/letters" and centering
  // rules) still applies in code exactly as before regardless of what that
  // opener says, since a hallucinated slide-text artifact is exactly what
  // this function's own history (see the two "Confirmed live" comments
  // above) already burned an incident on.
  return [
    trimmedCustom || "abstract atmospheric background image for a social media carousel slide",
    VIBE_BACKGROUND_STYLES[vibe],
    colorNames.length > 0 ? `color palette inspired by ${colorNames.join(" and ")}` : "",
    niche ? `evokes the mood of a ${niche} brand` : "",
    role === "cta" ? "evokes a warm, inviting, confident closing/call-to-action mood" : "",
    "no text, no words, no letters, no numbers, no logos anywhere in the image",
    "no rendered slogans, taglines, or typography of any kind, however short",
    "no literal photos of people, products, or objects — purely abstract shapes, gradients, and textures",
    "leave calm, uncluttered negative space so text stays readable when overlaid on top",
    "keep the composition's key visual interest centered in the frame — avoid placing it in the outer ~10% margin on any side",
    ABSTRACT_SAFETY_BOILERPLATE,
  ].filter(Boolean).join(", ")
}

// ─── Per-slide visual briefs ────────────────────────────────────────────────
// Every non-hook slide with a visual brief (lib/ai/visual-brief.ts's
// sanitizeVisualBrief -- quoted text already stripped, never combined with
// the slide's headline/subtext/points) gets its OWN scene from that brief,
// instead of the one shared customPrompt scene every slide used to reuse.
// The no-text/no-typography, centering and negative-space guards below are
// identical to buildSlidePrompt's -- only the "purely abstract" line is
// dropped for concrete kinds, since it contradicts the brief outright.

const BRIEF_ABSTRACT_OPENER = "abstract atmospheric background image for a social media carousel slide"

// Framing, product-reference kinds and the split-label guard live in
// lib/ai/visual-brief.ts (shared with stories).
function briefScene(brief: VisualBrief): string {
  return sharedBriefScene(brief, BRIEF_ABSTRACT_OPENER)
}


// The user's own typed scene text (never the AI-expanded customPrompt),
// kept as soft direction on a brief-driven image -- capped at 300 chars.
function userDirectionLine(userDirection?: string | null): string {
  const text = userDirection?.trim().slice(0, 300)
  return text ? `user direction: ${text}` : ""
}

function buildBriefSlidePrompt(brief: VisualBrief, niche: string | null, vibe: Vibe, colors: string[], role: "hook" | "cta" | "body", productImageUrl?: string | null, slideType?: "cover" | "content" | "cta", userDirection?: string | null, point?: SlidePoint | null): string {
  const colorNames = colors.map(describeColor).filter((c): c is string => !!c).slice(0, 3)
  const composition = brief.composition ? `composition: ${brief.composition}` : ""
  const direction = userDirectionLine(userDirection)
  const isSplit = brief.kind === "side_by_side" || brief.kind === "before_after"

  // product_scene / detail_closeup / before_after with a real product photo
  // attached -- same reference-image path as buildSlidePrompt, with the
  // brief as the scene and the hard no-text lines added on top.
  if (productImageUrl) {
    return (point ? (scene: string) => wrapForStyledReference(scene, point) : (scene: string) => wrapForReferenceImage(scene, niche))([
      briefScene(brief),
      composition || resolveProductSafeZoneGuard(slideType),
      direction,
      PHOTOGRAPHY_STYLE,
      point ? "" : REFERENCE_IMAGE_PEOPLE_GUARD,
      niche ? `${niche} brand` : "",
      VIBE_BACKGROUND_STYLES[vibe],
      colorNames.length > 0 ? `color palette inspired by ${colorNames.join(" and ")}` : "",
      "no text, no words, no letters, no numbers, no logos anywhere in the image",
      "no rendered slogans, taglines, or typography of any kind, however short",
      isSplit ? SPLIT_LABEL_GUARD : "",
      POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD,
    ].filter(Boolean).join(", "))
  }

  return [
    briefScene(brief),
    // The slide's point, when it names something to show (not for pure mood).
    point && brief.kind !== "abstract_mood" ? `the photo must clearly show: ${point.show}` : "",
    composition,
    direction,
    VIBE_BACKGROUND_STYLES[vibe],
    colorNames.length > 0 ? `color palette inspired by ${colorNames.join(" and ")}` : "",
    niche ? `evokes the mood of a ${niche} brand` : "",
    role === "cta" ? "evokes a warm, inviting, confident closing/call-to-action mood" : "",
    "no text, no words, no letters, no numbers, no logos anywhere in the image",
    "no rendered slogans, taglines, or typography of any kind, however short",
    brief.kind === "abstract_mood" ? "no literal photos of people, products, or objects — purely abstract shapes, gradients, and textures" : "",
    isSplit ? SPLIT_LABEL_GUARD : "",
    "leave calm, uncluttered negative space so text stays readable when overlaid on top",
    "keep the composition's key visual interest centered in the frame — avoid placing it in the outer ~10% margin on any side",
    ABSTRACT_SAFETY_BOILERPLATE,
  ].filter(Boolean).join(", ")
}

function simplifyBriefSlidePrompt(brief: VisualBrief, vibe: Vibe, productImageUrl?: string | null): string {
  if (productImageUrl) {
    return wrapForReferenceImage([briefScene(brief), PHOTOGRAPHY_STYLE, REFERENCE_IMAGE_PEOPLE_GUARD, VIBE_BACKGROUND_STYLES[vibe], "no text, no words, no letters"].join(", "))
  }
  return [
    briefScene(brief),
    VIBE_BACKGROUND_STYLES[vibe],
    "no text, no words, no letters",
    "keep the composition centered, avoid the outer ~10% margin",
  ].join(", ")
}

function simplifySlidePrompt(vibe: Vibe, productImageUrl?: string | null, customPrompt?: string): string {
  const trimmedCustom = customPrompt?.trim()
  // Same shorter/simplified spirit as the abstract-only fallback below,
  // just reference-aware -- a retry with a real product photo attached
  // still needs to stay in the photorealistic reference-image path (see
  // buildSlidePrompt above), not fall back to an abstract gradient that
  // would drop the product from the scene entirely.
  if (productImageUrl) {
    return wrapForReferenceImage([trimmedCustom, PHOTOGRAPHY_STYLE, REFERENCE_IMAGE_PEOPLE_GUARD, VIBE_BACKGROUND_STYLES[vibe]].filter(Boolean).join(", "))
  }
  return [
    trimmedCustom || "abstract atmospheric gradient background",
    VIBE_BACKGROUND_STYLES[vibe],
    "no text, no words, no letters",
    "keep the composition centered, avoid the outer ~10% margin",
  ].join(", ")
}

export interface GenerateCarouselSlideBackgroundOptions {
  vibe?: CarouselVibe
  brand: BrandRow
  plan: UserPlan
  isInternalUnlimitedUser: boolean
  /** Which slide this background is for -- see buildSlidePrompt's comment
   * for why this changes the prompt, not just which plans can call this.
   * "body" (any content slide, not the cover or closing slide) is the
   * optional "AI background for every slide" mode -- unlike hook/cta,
   * generating one always costs real credits (see
   * lib/usage/credit-costs.ts's CAROUSEL_SLIDE_AI_BACKGROUND and the
   * charging logic in this route's caller). */
  role: "hook" | "cta" | "body"
  /** Real uploaded product photo, if the user attached one — switches the
   * prompt from abstract-only to a photorealistic reference-image scene
   * (see buildSlidePrompt) and is passed through to fetchBackgroundImage
   * as a genuine image-to-image reference. */
  productImageUrl?: string | null
  /** Which corner/region CarouselBuilder.tsx's SlidePreview will draw the
   * productImage overlay in for this slide -- used only to pick the
   * matching safe-zone line in the photorealistic prompt (see
   * resolveProductSafeZoneGuard); has no effect on the abstract-only
   * prompt. */
  slideType?: "cover" | "content" | "cta"
  /** SocioPosts-authored (and possibly user-edited) visual scene from the
   * new prompt-writing stage (see lib/ai/image-prompt-writer.ts and
   * CarouselBuilder.tsx) -- replaces the generic abstract-background
   * opener (or is prepended alongside PHOTOGRAPHY_STYLE on the
   * reference-image path) as the creative core, but every guard in
   * buildSlidePrompt/simplifySlidePrompt below still applies exactly as
   * before regardless of what this contains. */
  customPrompt?: string
  /** The user's own raw typed scene text (null/omitted if they typed
   * nothing) -- appended as "user direction: ..." on a brief-driven image.
   * The AI-expanded customPrompt is never used once a brief exists. */
  userDirection?: string | null
  /** This slide's own visual brief (already run through
   * sanitizeVisualBrief). On any non-hook slide it replaces customPrompt as
   * the scene -- the hook keeps the user-reviewed shared scene. Omitted =
   * today's behaviour. */
  visualBrief?: VisualBrief
  /** gpt-image-2 quality; omitted = "medium". The slide-image route
   * passes "low" (text is composited on top); raised to "medium" when
   * productImageUrl is set. */
  quality?: ImageQuality
  /** What THIS slide's photo must show (its headline and line, e.g. "White
   * tee -- olive chinos with a crisp white tee"), and the product's name.
   * With a reference photo, only the product is taken from it -- the rest
   * of its outfit and setting are replaced by the point. */
  point?: SlidePoint | null
}

export interface SlidePoint { show: string; productName?: string | null }

/**
 * The reference-image prompt for a slide with a point: the product exactly
 * as in the reference, and NOTHING else from it -- a styling slide shows
 * the product worn with the item its headline names, not the catalogue
 * shot's own shirt. Exported for scripts/test-slide-point.ts.
 */
export function wrapForStyledReference(sceneDescription: string, point: SlidePoint): string {
  const product = point.productName?.trim() ? `the ${point.productName.trim()}` : "the product"
  return `The attached reference photo shows the real product: ${product}. Reproduce ONLY ${product} exactly -- its colour, fabric, texture and cut -- in one new photograph. Do NOT copy anything else from the reference: replace the other clothing, the accessories, the pose and the setting. What this photo must clearly show, obvious at a glance: ${point.show}. When that names another item (a top, a jacket, shoes, a bag, accessories), ${product} is worn or used together with exactly that item, fully in view and unmistakable -- never the reference photo's own outfit. Scene: ${sceneDescription}. Output ONE seamless photograph from a single camera angle -- not a collage, not a split image, not a before/after; ${product} clearly visible and recognisable.`
}

/**
 * Generates an abstract, on-brand background image for a carousel slide
 * (hook, CTA, or an opted-in body slide) — reuses fetchBackgroundImage's
 * existing provider fetch, retry, and quality-check logic as-is; this module
 * only owns the carousel-specific prompt (brand
 * niche + vibe + brand colors, deliberately abstract rather than literal
 * photography). Never throws — same never-throw contract as
 * fetchBackgroundImage. Deliberately takes no headline/caption text at
 * all — see buildSlidePrompt's comment for why quoting any specific slide
 * text into the prompt is what caused real on-image text hallucination.
 */
export async function generateCarouselSlideBackground(
  options: GenerateCarouselSlideBackgroundOptions
): Promise<SplitBackgroundResult> {
  const vibe = options.vibe ?? DEFAULT_VIBE
  const brandColors = resolveBrandColors(options.brand)
  // Brand art direction (lib/ai/visual-brief.ts): its palette replaces the
  // generic vibe palette for a brand with no colours, and every prompt --
  // halves of a split included -- carries its clause. None = unchanged.
  const art = artDirectionFrom(options.brand)
  const withArt = (p: string) => [p, artDirectionImageClause(art)].filter(Boolean).join(", ")
  const withArtShort = (p: string) => [p, artDirectionShortClause(art)].filter(Boolean).join(", ")
  const colors = brandColors.length > 0 ? brandColors : art ? artDirectionColors(art) : VIBE_FALLBACK_COLORS[vibe]

  // Any slide with a brief -- the cover included -- gets its scene from it;
  // the AI-expanded customPrompt is then not used at all, only the user's own
  // typed text as direction. Slides without a brief keep the old behaviour.
  const brief = options.visualBrief
  if (brief) {
    const productImageUrl = briefUsesProductReference(brief) ? options.productImageUrl : undefined
    const prompt = withArt(buildBriefSlidePrompt(brief, options.brand.niche, vibe, colors, options.role, productImageUrl, options.slideType, options.userDirection, options.point))
    const fallbackPrompt = withArtShort(simplifyBriefSlidePrompt(brief, vibe, productImageUrl))
    // A split brief with both halves becomes two images composited side by
    // side (lib/ai/split-layer.ts); anything else is the single prompt.
    return generateWithSplitLayer({
      brief, dims: CAROUSEL_DIMENSIONS, plan: options.plan, isInternalUnlimitedUser: options.isInternalUnlimitedUser, quality: options.quality,
      buildHalf: (text, side) => {
        const half = halfBrief(text)
        const ref = halfUsesProductReference(brief, side) ? options.productImageUrl : undefined
        return {
          prompt: withArt(buildBriefSlidePrompt(half, options.brand.niche, vibe, colors, options.role, ref, options.slideType, options.userDirection, options.point)),
          fallbackPrompt: withArtShort(simplifyBriefSlidePrompt(half, vibe, ref)),
          productImageUrl: ref,
        }
      },
      fetchImage: fetchBackgroundImage,
      single: () => fetchBackgroundImage(prompt, fallbackPrompt, options.plan, options.isInternalUnlimitedUser, undefined, productImageUrl, options.quality),
    })
  }

  const prompt = withArt(buildSlidePrompt(options.brand.niche, vibe, colors, options.role, options.productImageUrl, options.slideType, options.customPrompt, options.userDirection, options.point))
  const fallbackPrompt = withArtShort(simplifySlidePrompt(vibe, options.productImageUrl, options.customPrompt))

  return fetchBackgroundImage(prompt, fallbackPrompt, options.plan, options.isInternalUnlimitedUser, undefined, options.productImageUrl, options.quality)
}
