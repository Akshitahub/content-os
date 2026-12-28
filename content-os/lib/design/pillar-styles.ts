import type { PostDesign, PostStyle } from "./post-design-fields"
import { POST_STYLES } from "./post-design-fields"

/**
 * Content pillars -> post style (Brand Kit). Each kind of post a brand makes
 * (Autopilot's pillars, lib/ai/autopilot-content-mix.ts) has one style
 * family, so a brand's product posts always look like its product posts and
 * its tips like its tips. The brand can change any pillar's style on the
 * brand page (brands.pillar_styles, migration 078); unset pillars use the
 * defaults below. Pure and client-safe.
 */

export const POST_PILLARS = ["product", "educational", "testimonial", "announcement", "occasion", "inspiration", "behind_scenes", "founder_story", "humor_meme"] as const
export type PostPillar = (typeof POST_PILLARS)[number]

export const PILLAR_LABEL: Record<PostPillar, string> = {
  product: "Product",
  educational: "Tips & how-to",
  testimonial: "Customer love",
  announcement: "Launches & offers",
  occasion: "Festivals & moments",
  inspiration: "Quotes & values",
  behind_scenes: "Behind the scenes",
  founder_story: "Founder story",
  humor_meme: "Humour",
}

export const DEFAULT_PILLAR_STYLE: Record<PostPillar, PostStyle> = {
  product: "clean",
  educational: "bold",
  testimonial: "editorial",
  announcement: "bold",
  occasion: "editorial",
  inspiration: "editorial",
  behind_scenes: "clean",
  founder_story: "editorial",
  humor_meme: "playful",
}

export type PillarStyles = Partial<Record<PostPillar, PostStyle>>

export function isPostPillar(v: unknown): v is PostPillar {
  return typeof v === "string" && (POST_PILLARS as readonly string[]).includes(v)
}

/** The brand's saved pillar styles, only valid entries (anything else in the column is ignored). */
export function parsePillarStyles(raw: unknown): PillarStyles {
  if (!raw || typeof raw !== "object") return {}
  const out: PillarStyles = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isPostPillar(k) && typeof v === "string" && (POST_STYLES as readonly string[]).includes(v)) out[k] = v as PostStyle
  }
  return out
}

/** The editor's content angles, as the pillar they make. */
const ANGLE_PILLAR: Record<string, PostPillar> = {
  problem_solution: "educational",
  quick_tip: "educational",
  myth_contrarian: "educational",
  launch_offer: "announcement",
}

/** A pillar (or an editor angle) -> its pillar id; null for "auto" / unknown. */
export function pillarFor(pillarOrAngle: string | null | undefined): PostPillar | null {
  if (!pillarOrAngle) return null
  if (isPostPillar(pillarOrAngle)) return pillarOrAngle
  return ANGLE_PILLAR[pillarOrAngle] ?? null
}

/** The style for a pillar: the brand's choice, else the default. Null without a pillar. */
export function styleForPillar(pillarOrAngle: string | null | undefined, brandStyles: unknown): PostStyle | null {
  const pillar = pillarFor(pillarOrAngle)
  if (!pillar) return null
  return parsePillarStyles(brandStyles)[pillar] ?? DEFAULT_PILLAR_STYLE[pillar]
}

/** Templates whose own occasion decides the style (a festival poster, a real review, a note) -- a pillar never overrides them. */
const OWN_STYLE_TEMPLATES = new Set<PostDesign["template"]>(["festive_poster", "review_card", "notes_app", "before_after"])

/** The design in its pillar's style, unless it has no pillar or its template sets its own. */
export function withPillarStyle<D extends PostDesign>(design: D, pillarOrAngle: string | null | undefined, brandStyles: unknown): D {
  if (OWN_STYLE_TEMPLATES.has(design.template)) return design
  const style = styleForPillar(pillarOrAngle, brandStyles)
  return style ? { ...design, style } : design
}
