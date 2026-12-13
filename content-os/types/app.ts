import type { BrandRow, ProductRow, CalendarEntryRow } from "./database"
import type { PostTemplateId } from "@/lib/design/post-templates"
import type { FontId } from "@/lib/design/fonts"
import type { VisualBrief } from "@/lib/ai/visual-brief"
import type { TextLayoutId } from "@/lib/design/text-layouts"

/**
 * App-level types — these are what components and hooks work with.
 * They may extend or combine database row types.
 */

export type Platform =
  | "instagram"
  | "facebook"
  | "tiktok"
  | "youtube"
  | "linkedin"
  | "twitter"

export type ContentType = "reel" | "post" | "story" | "carousel" | "thread"

export type HookType =
  | "question"
  | "bold_statement"
  | "story"
  | "statistic"
  | "controversial"
  | "how_to"

export type ContentStatus =
  | "draft"
  | "review"
  | "approved"
  | "scheduled"
  | "published"

export type CalendarStatus =
  | "planned"
  | "content_ready"
  | "scheduled"
  | "published"
  | "missed"

export type UserPlan = "starter" | "pro" | "agency"

// Extended types with relations
export type BrandWithProducts = BrandRow & {
  products: ProductRow[]
}

// Generation types (for UI state, not DB)
export type GeneratedHook = {
  hook_text: string
  hook_type: HookType
  reasoning: string
}

export type GeneratedCaption = {
  caption_text: string
  hashtags: string[]
  cta: string
  character_count: number
  /** Honest, non-predictive pattern-match note vs. the brand's own rating history. */
  pattern_note?: string | null
  /** Only populated when requested via includeImagePrompt (Create → Full Post flow) — a visual scene description grounded in this same caption's specific message, for the AI post-image pipeline. */
  image_prompt?: string | null
  /** Only populated when includeImagePrompt is requested — the model's
   * own pick of layout/color/overlay text for this specific post,
   * replacing what used to be three separate manual pickers. */
  suggested_template?: PostTemplateId | null
  suggested_color_theme_id?: string | null
  /** Typeface for the on-image overlay text -- always a valid id once the
   * fullpost route has resolved it (model pick, else the brand-vibe
   * fallback in lib/design/fonts.ts). */
  suggested_font_id?: FontId | null
  /** Short on-image overlay text, or empty string if a clean text-free
   * image fits this post better — the model decides, not a toggle. */
  suggested_overlay_text?: string | null
  /** The designed post's 1-4 display words and its handwritten script line
   * (lib/image/post-design.ts) -- Full Post with includeImagePrompt only. */
  post_big_words?: string | null
  post_script_line?: string | null
  /** Only populated when suggested_template is "hard_truth_checklist" --
   * see lib/image/post-compositor.ts's buildHardTruthChecklist for how
   * these render (no AI photo, a flat off-white card). */
  checklist_headline?: string | null
  /** A short, exact substring of checklist_headline to visually highlight
   * — must actually appear in checklist_headline verbatim (case-
   * insensitive) for the highlight to render; silently skipped otherwise. */
  checklist_highlighted_phrase?: string | null
  checklist_wrong_items?: string[] | null
  checklist_right_items?: string[] | null
  checklist_closing_line?: string | null
  /** Only populated when suggested_template is "annotated_product" (a post
   * with a product photo) -- see lib/ai/annotated-product.ts. The keyword is
   * a verbatim part of the headline, set in script; callouts are 3-4 facts
   * from the product / brand, already grounded. */
  annotated_headline?: string | null
  annotated_keyword?: string | null
  annotated_callouts?: string[] | null
  /** listicle_cover / festive_poster / review_card only -- checked and set by
   * lib/ai/post-template-rules.ts. listicle_count is the number of real
   * items (computed, never the model's); festive_occasion is the occasion
   * the topic or date names; review_quote is the user's own review text. */
  listicle_title?: string | null
  listicle_items?: string[] | null
  listicle_count?: number | null
  festive_occasion?: string | null
  festive_greeting?: string | null
  festive_line?: string | null
  review_quote?: string | null
  review_author?: string | null
  /** stat_callout only -- checked and set by lib/ai/post-template-rules.ts:
   * stat_value is a number the topic, product or brand profile states
   * (never the model's own), stat_line what it means, stat_fact the source
   * line it came from (logged, never drawn). */
  stat_value?: string | null
  stat_line?: string | null
  stat_fact?: string | null
  /** before_after only -- checked by lib/ai/post-template-rules.ts: the
   * state before and after, short, with no number nobody stated. */
  before_text?: string | null
  after_text?: string | null
  /** notes_app only -- the note's lines (casual, first person), checked by
   * lib/ai/post-template-rules.ts; the title is post_big_words. */
  notes_lines?: string[] | null
  /** Full Post only (includeImagePrompt): the ONE message the post commits
   * to before any copy. Returned with the caption; not persisted (the
   * captions row has no column for it). */
  post_plan?: PostPlan | null
  /** Full Post only: what the image must show, already sanitized
   * (lib/ai/visual-brief.ts). Sent to the image-prompt writer and the
   * post-image route as visualBrief. */
  visual?: VisualBrief | null
  /** Content-matched text layout for the on-image text (lib/design/
   * text-layouts.ts) + its kicker / highlight, already sanitized. */
  text_layout?: TextLayoutId | null
  kicker?: string | null
  highlight?: string | null
  text_layout_source?: "auto" | "user" | null
  /** The brand colour the layout uses for accents / the split panel. */
  accent_color?: string | null
}

export type PostPlan = {
  message?: string
  audience_reason?: string
}

export type AspectRatio = "1:1" | "4:5" | "9:16" | "16:9"

export type ImageStyle =
  | "product_photography"
  | "lifestyle"
  | "flat_lay"
  | "minimal_studio"
  | "festive"
  | "ugc_style"

// Generation types (for UI state, not DB)
export type GeneratedImage = {
  prompt: string
  full_prompt?: string
  style: ImageStyle | null
  aspect_ratio: AspectRatio
  public_url: string
  storage_path: string
}

// Generation request options
export type HookGenerationOptions = {
  brandId: string
  productId?: string
  hookTypes?: HookType[]
  count?: number
  platform?: Platform
  additionalContext?: string
}

export type CaptionGenerationOptions = {
  brandId: string
  productId?: string
  hookId?: string
  hookText?: string
  platform: Platform
  contentType: ContentType
  additionalContext?: string
}

export type ImageGenerationOptions = {
  brandId: string
  productId?: string
  prompt: string
  style?: ImageStyle
  aspectRatio?: AspectRatio
}

// ─── Content format types ──────────────────────────────────────────────────

export type ContentFormat =
  | "social_post"
  | "reel_script"
  | "story"
  | "carousel"
  | "blog_post"
  | "ad_copy"

export type ReelScene = {
  visual_direction: string
  voiceover_or_text_overlay: string
  duration_seconds: number
}

export type ReelScript = {
  hook: string
  scenes: ReelScene[]
  caption: string
  hashtags: string[]
}

export type StoryContent = {
  text: string
  sticker_suggestion: string
}

export type CarouselSlide = {
  slide_number: number
  headline: string
  body: string
}

/** The plan the carousel model writes before its slides (lib/ai/carousel-generator.ts). Returned with the generated carousel; not persisted (the carousels row has no column for it). */
export type CarouselNarrativePlan = {
  /** ways | mistake_fix | before_after | myth_truth | mini_guide | product_breakdown -- what the carousel pays off. */
  payoff_type?: string
  /** The cover's one-line promise. */
  payoff?: string
  audience_question?: string
  takeaway?: string
  arc?: { slide_number: number; role: string; new_information: string }[]
}

// Moved to lib/ai/visual-brief.ts (shared with stories) -- kept here as
// aliases so existing imports don't break.
export { VISUAL_KINDS as CAROUSEL_VISUAL_KINDS } from "@/lib/ai/visual-brief"
export type { VisualKind as CarouselVisualKind, VisualBrief as CarouselVisualBrief } from "@/lib/ai/visual-brief"

export type CarouselContent = {
  slides: CarouselSlide[]
  caption: string
  hashtags: string[]
}

export type BlogPost = {
  title: string
  body: string
  meta_description: string
  /** Only populated by the dedicated Blog Post generator (lib/ai/blog-generator.ts) — optional so the generic content-generator.ts path is unaffected. */
  suggested_tags?: string[]
}

export type AdCopy = {
  headline: string
  primary_text: string
  description: string
  cta_button: string
  /** Strategy decided before the copy (lib/ai/prompts.ts buildAdCopyUserPrompt). Returned only; not persisted. */
  ad_brief?: AdBrief
  angle?: AdAngle
  /** Honest, non-predictive pattern-match note vs. the brand's own rated ads. Returned only; not persisted. */
  pattern_note?: string | null
}

/** Structured brand profile in brands.brand_brain (060) -- every field optional; parse with lib/brand-brain-profile.ts. */
export type BrandBrain = {
  facts?: {
    differentiators?: string[]
    customer_problems?: string[]
    /** Claims the brand itself states, with the page they came from -- the fact guard treats their numbers as supported. */
    verified_claims?: { claim: string; source_url: string }[]
  }
  voice?: {
    phrases_to_use?: string[]
    phrases_to_avoid?: string[]
    claims_never_to_make?: string[]
  }
  visual?: {
    photography_style?: string
    avoid_visuals?: string[]
    /** Brand-level typography (lib/design/fonts.ts resolveTypography) -- set on first generation or in the Brand Brain section. */
    heading_font?: FontId
    body_font?: FontId
  }
  strategy?: {
    audience_segments?: string[]
    objections?: string[]
    campaign_goal?: string
    seasonal_context?: string
  }
}

export type AdAngle = "pain_point" | "benefit" | "proof" | "demonstration" | "objection"

/** Who an ad is for and the ONE thing it sells -- decided before any copy or image (lib/ai/ad-strategy.ts). */
export type AdBrief = {
  audience: string
  desired_action: string
  funnel_stage: "awareness" | "consideration" | "conversion"
  value_proposition: string
  /** Only when stated in the brand/product facts; otherwise null. */
  offer: string | null
  proof: string | null
}

/** One Ad Maker creative hypothesis: an angle, its copy and what its image must show. */
export type AdVariant = {
  angle: AdAngle
  hypothesis: string
  /** Also the on-image text when the user didn't type one. */
  headline: string
  primary_text: string
  cta_button: string
  visual?: VisualBrief
  /** On-image extras (lib/design/text-layouts.ts), already sanitized. */
  kicker?: string | null
  highlight?: string | null
}

// Maps each ContentFormat to its output type.
// social_post reuses the existing GeneratedCaption shape.
export type ContentFormatOutputMap = {
  social_post: GeneratedCaption
  reel_script: ReelScript
  story: StoryContent
  carousel: CarouselContent
  blog_post: BlogPost
  ad_copy: AdCopy
}

// ─── Plan limits ────────────────────────────────────────────────────────────

// Explicit, plan-aware Autopilot tiers — free gets a scaled preview (same
// strategy engine, fewer days/posts, cheaper), paid plans get the full run.
// Read by both the fastlane API route (server-side gating) and the
// Autopilot page (client-side copy/cost display) so the two can never
// drift out of sync with each other.
//
// `creditCost` is a static default estimate only — a real run's actual
// charge is computed server-side from its exact slot mix by
// lib/ai/fastlane.ts's estimateAutopilotCreditCost (sum of each slot's
// real weighted content-type cost, not a flat number; see
// lib/usage/credit-costs.ts). This field exists purely for upfront UI
// display before a run starts, and can differ slightly from the real
// charge if the user's chosen focusAreas shift the slot mix away from the
// default distribution these numbers were computed against.
//
// The per-feature weights this is built from (lib/usage/credit-costs.ts)
// are ESTIMATES, not measured from real usage — see the note at the top
// of that file for what to check once real Groq/OpenAI billing
// history exists.
export interface AutopilotTier {
  days: number
  slots: number
  creditCost: number
  /** Hard cap on Autopilot RUNS per calendar month — independent of, and
   * enforced in addition to, the shared credit pool (a user with credits
   * to spare still can't exceed this). Applies per-user across all of
   * their brands (not per-brand): Agency's 4 runs/month against its 5
   * brands is intentional — the user manually chooses which brands to
   * spend their runs on each month, no automatic rotation. Enforced in
   * app/api/v1/brands/fastlane/route.ts via users.autopilot_run_count. */
  maxRunsPerMonth: number
}

// `price` is in whole rupees (₹/mo) — the single source Razorpay checkout
// and every UI price display should read from, rather than hand-copying
// the number. `carouselCtaAiBackground` gates the
// AI-generated background image on a carousel's closing (CTA) slide —
// Starter and above; the opening (hook) slide gets one on every plan
// unconditionally, so it has no flag of its own here.
// `annualPrice` is the full upfront yearly charge (not a monthly rate) —
// same unit as `price` (whole rupees). = monthly x 12 x 0.9 (the same
// ~10% annual discount used since annual billing launched), rounded down
// to whole rupees — confirmed: 499x12x0.9=5389.2, 1999x12x0.9=21589.2,
// 4999x12x0.9=53989.2, matching the values below exactly.
//
// autopilot.creditCost: the weighted default for each tier's slot count —
// estimateAutopilotCreditCost (lib/ai/autopilot-content-mix.ts) with
// undefined focusAreas (the default slot mix), rounded to the nearest 10
// for display. With the 2026-11-05 weights (POST 5, CAROUSEL 10): 78 for
// Starter's 14 slots -> 80, 171 for 30 slots -> 170 (were 74 / 162). The
// real charge is still that function's exact sum for the run's slot mix.
//
// autopilot.maxRunsPerMonth: a hard per-user monthly cap on Autopilot
// RUNS, separate from and enforced alongside the creditCost/generations
// check above (a user with credits to spare still can't exceed this).
// Deliberately not tied to brand count: Agency gets 4 runs/month against
// its 5 brands, and the user manually picks which brands to spend those
// runs on — no automatic rotation.
//
// Free tier removed entirely (2026-08-26 pricing revision) — Starter/Pro
// signups instead start on a 7-day no-card trial with a separate, much
// smaller credit cap than any paid tier's `generations` here (see
// TRIAL_CREDIT_CAP in lib/usage/credit-costs.ts and users.trial_ends_at/
// subscribed_at) rather than a standing free plan. Agency has no trial at
// all — its signup goes straight to checkout (see
// app/api/auth/callback/route.ts's isAgencyCheckout handling). `plan`
// itself is never "free" anymore — during a trial it still resolves to
// "starter" for every gate in this table (brands/products/features), the
// trial's own reduced credit cap is enforced separately in
// lib/usage/check-and-increment-usage.ts.
//
// `zernioSocialPlatforms` gates Threads/Pinterest/LinkedIn/YouTube/
// Twitter's plan tier (Pro/Agency vs. Starter) — but is currently moot for
// all of them beneath a separate, plan-independent gate:
// ENABLED_SOCIAL_PLATFORMS in lib/constants.ts restricts actual Zernio
// connections to Instagram only for now (a business-stage cost control,
// not a pricing decision), so this field only matters again once that
// list expands.
export const PLAN_LIMITS: Record<UserPlan, { price: number; annualPrice: number; generations: number; brands: number; products: number; zernioSocialPlatforms: boolean; reelsPerWeek: number; autopilot: AutopilotTier; carouselCtaAiBackground: boolean }> = {
  starter: { price: 499,  annualPrice: 5389,   generations: 150,  brands: 1, products: 30,   zernioSocialPlatforms: false, reelsPerWeek: 0, autopilot: { days: 14, slots: 14, creditCost: 80,  maxRunsPerMonth: 1 }, carouselCtaAiBackground: true },
  pro:     { price: 1999, annualPrice: 21589,  generations: 600,  brands: 2, products: 200,  zernioSocialPlatforms: true,  reelsPerWeek: 1, autopilot: { days: 30, slots: 30, creditCost: 170, maxRunsPerMonth: 3 }, carouselCtaAiBackground: true },
  agency:  { price: 4999, annualPrice: 53989,  generations: 1600, brands: 5, products: 1000, zernioSocialPlatforms: true,  reelsPerWeek: 4, autopilot: { days: 30, slots: 30, creditCost: 170, maxRunsPerMonth: 4 }, carouselCtaAiBackground: true },
}

// ─── Trending context ────────────────────────────────────────────────────────

export interface TrendingContext {
  topics: string[]
  scraped_at: string
  success: boolean
}

// ─── Content strategy (Fastlane) ─────────────────────────────────────────────

export interface ContentSlot {
  day: number
  platform: Platform
  content_type: "hooks" | "caption" | "reel_script" | "carousel" | "ad_copy"
  theme: string
  product_focus: string | null
  priority: "high" | "medium" | "low"
  content_pillar?: string
}

export interface ContentStrategy {
  strategy_summary: string
  recommended_platforms: Platform[]
  posting_frequency: { platform: string; posts_per_week: number }[]
  content_mix: { type: string; percentage: number; reasoning: string }[]
  monthly_themes: { week: number; theme: string; rationale: string }[]
  slots: ContentSlot[]
}

export interface FastlaneResult {
  brand_id: string
  slots_planned: number
  slots_generated: number
  calendar_entries_created: number
  strategy_summary: string
  errors: string[]
  created_entries: CalendarEntryRow[]
  /** Credits actually charged for the run (background Autopilot charges per completed slot). */
  credits_charged?: number
}
