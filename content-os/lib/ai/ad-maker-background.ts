import {
  fetchBackgroundImage,
  wrapForReferenceImage,
  PHOTOGRAPHY_STYLE,
  NO_PEOPLE_BY_DEFAULT_GUARD,
  REFERENCE_IMAGE_PEOPLE_GUARD,
  POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD,
  CENTERED_COMPOSITION_GUARD,
  type BackgroundImageResult,
  type ImageDimensions,
} from "./post-image-pipeline"
import type { UserPlan } from "@/types/app"
import { briefScene, type VisualBrief, artDirectionImageClause, artDirectionShortClause } from "./visual-brief"
import type { ArtDirection } from "./brand-brain"

// Kept in sync with the SCENE_PROMPTS dict in components/generate/AdMaker.tsx
// (that file stays "use client" for its own preset picker UI, so this
// server-only module carries its own copy rather than importing across that
// boundary) -- same preset ids, same descriptions.
const SCENE_PROMPTS: Record<string, string> = {
  white_studio: "pure white studio background, soft box lighting, minimal shadows, professional product photography, no props",
  dark_studio: "dark charcoal studio background, dramatic side lighting, luxury product photography, moody atmosphere",
  marble_surface: "white marble surface, soft window light, minimal aesthetic, luxury lifestyle photography, elegant",
  wooden_table: "rustic wooden table, warm morning sunlight, cozy lifestyle photography, natural wood texture",
  nature_green: "lush green nature background, golden hour sunlight, bokeh effect, organic lifestyle photography",
  beach_summer: "sandy beach, turquoise water, bright summer day, lifestyle photography, fun and vibrant",
  urban_street: "urban city street, brick wall background, trendy editorial fashion photography, street art",
  cozy_cafe: "cozy cafe interior, warm lighting, wooden tables, coffee aesthetic, lifestyle photography",
  diwali_glow: "Diwali festival decoration, earthen diyas, marigold flowers, warm golden light, Indian festive celebration",
  christmas: "Christmas decorations, pine branches, fairy lights, warm bokeh, festive gifting photography",
  party_fun: "colorful party background, balloons, confetti, celebration, fun and energetic",
}

export type AdMakerFormat = "square" | "portrait" | "story"

const FORMAT_DIMENSIONS: Record<AdMakerFormat, ImageDimensions> = {
  square: { width: 1080, height: 1080, aspectRatio: "1:1" },
  portrait: { width: 1080, height: 1350, aspectRatio: "3:4" },
  story: { width: 1080, height: 1920, aspectRatio: "9:16" },
}

function resolveSceneDescription(scene: string, customScene?: string): string {
  if (scene === "custom") return customScene?.trim() || SCENE_PROMPTS.white_studio
  return SCENE_PROMPTS[scene] ?? SCENE_PROMPTS.white_studio
}

export interface GenerateAdMakerBackgroundOptions {
  scene: string
  customScene?: string
  brandNiche: string | null
  format: AdMakerFormat
  plan: UserPlan
  isInternalUnlimitedUser: boolean
  /** Real uploaded product photo (products.image_urls[0]), if the user picked
   * a product for this ad. Used as an image-to-image reference (see
   * lib/ai/image-provider.ts) -- also switches the
   * assembled prompt onto the reference-aware REFERENCE_IMAGE_PEOPLE_GUARD/
   * wrapForReferenceImage path below, same as generatePostImage. */
  productImageUrl?: string | null
  /** SocioPosts-authored (and possibly user-edited) scene prompt from the
   * new prompt-writing stage (see lib/ai/image-prompt-writer.ts and
   * AdMaker.tsx) -- replaces the scene preset's own hardcoded description
   * as the creative core when present. All the guard/style scaffolding
   * below (PHOTOGRAPHY_STYLE, people/quality/composition guards,
   * reference-image wrapping) still applies exactly as before regardless
   * of what this contains -- soft creative input, not a replacement for
   * those code-enforced constraints. */
  customPrompt?: string | null
  /** This variation's own visual brief (lib/ai/ad-strategy.ts, already
   * sanitized and restricted to product-led kinds). When present it becomes
   * the creative core and the scene preset / custom scene / customPrompt
   * becomes the setting ("set in: ..."). Omitted = today's behaviour. */
  visualBrief?: VisualBrief
  /** The user's own raw typed scene text (null/omitted if they typed
   * nothing) -- appended as "user direction: ..." on a brief-driven image.
   * The AI-expanded customPrompt is never used once a brief exists. */
  userDirection?: string | null
  /** The brand's art direction (lib/ai/brand-brain.ts). Omitted = unchanged. */
  artDirection?: ArtDirection | null
  /** This variant's creative concept, written into a scene by the
   * image-prompt writer (lib/ai/creative-concept.ts). When present it IS
   * the creative core -- the brief and scene preset only shaped it -- and
   * every guard below still applies. Omitted = the brief, as before. */
  conceptPrompt?: string | null
}

/**
 * Fetches Ad Maker's background image via the shared fetchBackgroundImage
 * pipeline (OpenAI's gpt-image-2, retry-with-fallback, blur/near-black/near-blank
 * quality checks) instead of Ad Maker's old client-side, Pollinations-only,
 * bespoke-retry fetch. Never throws -- same never-throw contract as
 * fetchBackgroundImage.
 */
export async function generateAdMakerBackground(
  options: GenerateAdMakerBackgroundOptions
): Promise<BackgroundImageResult> {
  // With a brief, the variation's own subject leads and the setting is the
  // scene preset / custom scene ONLY -- the AI-expanded customPrompt is not
  // used (its invented props cluttered every variation); the user's own
  // typed text rides along as direction. Without a brief: unchanged.
  const brief = options.visualBrief
  const conceptPrompt = options.conceptPrompt?.trim() || null
  const sceneDesc = brief
    ? resolveSceneDescription(options.scene, options.customScene)
    : options.customPrompt?.trim() || resolveSceneDescription(options.scene, options.customScene)
  const userDirection = options.userDirection?.trim().slice(0, 300)
  const briefCore = brief
    ? [briefScene(brief, "an abstract atmospheric background"), brief.composition ? `composition: ${brief.composition}` : "", userDirection ? `user direction: ${userDirection}` : ""].filter(Boolean).join(", ")
    : ""
  const niche = options.brandNiche || "lifestyle brand"
  const hasReferenceImage = !!options.productImageUrl
  const dimensions = FORMAT_DIMENSIONS[options.format] ?? FORMAT_DIMENSIONS.square

  // Same reference-aware prompt assembly generatePostImage uses
  // (post-image-pipeline.ts) — deterministic photography style + people/
  // quality/composition guards layered on top of the scene description,
  // wrapped for a real product reference photo when one's attached.
  const sceneDescription = [
    conceptPrompt ?? (brief ? `${briefCore}, set in: ${sceneDesc}` : sceneDesc),
    `${niche} brand`,
    PHOTOGRAPHY_STYLE,
    hasReferenceImage ? REFERENCE_IMAGE_PEOPLE_GUARD : NO_PEOPLE_BY_DEFAULT_GUARD,
    CENTERED_COMPOSITION_GUARD,
    POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD,
    artDirectionImageClause(options.artDirection),
  ].filter(Boolean).join(", ")
  const prompt = hasReferenceImage ? wrapForReferenceImage(sceneDescription, options.brandNiche) : sceneDescription

  // Mirrors generatePostImage's retryPrompt/simplifyPrompt pattern: same
  // guard stack, but built from a shorter core (the scene preset's first
  // comma-separated segment) instead of its full description.
  const core = sceneDesc.split(",")[0]?.trim() || sceneDesc.slice(0, 150)
  const fallbackSceneDescription = [
    brief ? `${briefScene(brief, "an abstract atmospheric background")}, set in: ${core}` : core,
    `${niche} brand`,
    PHOTOGRAPHY_STYLE,
    hasReferenceImage ? REFERENCE_IMAGE_PEOPLE_GUARD : NO_PEOPLE_BY_DEFAULT_GUARD,
    CENTERED_COMPOSITION_GUARD,
    POST_IMAGE_QUALITY_AND_NEGATIVE_GUARD,
    artDirectionShortClause(options.artDirection),
  ].filter(Boolean).join(", ")
  const fallbackPrompt = hasReferenceImage ? wrapForReferenceImage(fallbackSceneDescription, options.brandNiche) : fallbackSceneDescription

  return fetchBackgroundImage(prompt, fallbackPrompt, options.plan, options.isInternalUnlimitedUser, dimensions, options.productImageUrl)
}
