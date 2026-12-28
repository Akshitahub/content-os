"use client"

import { useState, useEffect, useRef, useMemo } from "react"
import { Loader2, Download, Copy, Check, RefreshCw, AlertCircle, Image, Upload, X, Plus, Minus, Palette, Move, Type, ListChecks } from "lucide-react"
import { resolveFonts, DEFAULT_FONT_ID, TEXT_SIZE_OPTIONS, DEFAULT_TEXT_SIZE_SCALE } from "@/lib/design/fonts"
import { PREVIEW_FONT_CLASS } from "@/lib/design/preview-fonts"
import { ProductPicker, type PickedProduct } from "@/components/shared/ProductPicker"
import type { StorySlide, StoryCaption, StoryPlan } from "@/app/api/v1/ai/stories/generate/route"
import type { VisualBrief } from "@/lib/ai/visual-brief"
import { downloadStorySlideAsImage, downloadStorySlidesAsImages, renderStorySlides, type StoryExportSlide } from "@/lib/utils/story-export"
import { BADGE_MAX_WORDS, BIG_WORDS_MAX, CALLOUT_MAX_WORDS, CTA_LABEL_MAX, SCRIPT_LINE_MAX, SENTENCE_MAX, type StoryFrame } from "@/lib/ai/story-frames"
import { GenerationWarning } from "@/components/shared/GenerationWarning"
import { UsageLimitBanner } from "@/components/generate/UsageLimitBanner"
import { TopicSuggestButton } from "@/components/shared/TopicSuggestButton"
import { ScheduleAction } from "@/components/shared/ScheduleAction"
import { frameLogo, type FrameLogo } from "@/lib/design/logo-settings"
import { CriticPanel } from "@/components/shared/CriticPanel"
import { isApiError } from "@/types/api"
import { ApiResponseError } from "@/hooks/useGeneration"
import { STORY as STORY_CREDIT_COST, STORY_SLIDE_AI_BACKGROUND } from "@/lib/usage/credit-costs"
import { usePromptWriter } from "@/hooks/usePromptWriter"
import { PromptWriterField } from "@/components/generate/PromptWriterField"
import { VibePicker, type Vibe } from "@/components/shared/VibePicker"
import { cssBackgroundFromColors, ColorWheelPicker } from "@/components/shared/ColorWheelPicker"
import { useDraggableText, type TextPosition } from "@/components/shared/useDraggableText"
import { useBrand } from "@/hooks/useBrand"
import type { BrandRow } from "@/types/database"
import Link from "next/link"
import { readJsonResponse } from "@/lib/utils/read-json-response"
import { runSlideBackgroundJobs, slideBackgroundErrorForStatus, type SlideBackgroundOutcome } from "@/lib/utils/slide-backgrounds"
import { BACKING_OPACITY, backingRgba, scrimRgba, type TextStyle } from "@/lib/design/text-style"
import { BRAND_PRESET_IDS, brandPreset, cssGradient, resolveBrandPalette, scrimGradientCss, styleTintCss, NEUTRAL_PALETTE, type BrandPalette } from "@/lib/design/color-themes"
import { brandPresetPreview } from "@/lib/design/carousel-slide-styles"
import { overflowingSlides, storySlideOverflows } from "@/lib/design/slide-text-layout"
import { repickSequenceLayouts, storyFramePlan, storyStepNumbers, type TextLayoutId } from "@/lib/design/text-layouts"
import { TextLayoutOverlay } from "@/components/shared/TextLayoutOverlay"
import { TextLayoutPicker } from "@/components/shared/TextLayoutPicker"

// ─── Story background gradients ────────────────────────────────────────────────

const STORY_BG: Record<string, { bg: string; text: string; sub: string }> = {
  gradient_violet: { bg: "bg-gradient-to-b from-violet-600 via-purple-600 to-indigo-700", text: "text-white", sub: "text-white/70" },
  gradient_pink:   { bg: "bg-gradient-to-b from-pink-500 via-rose-500 to-red-500", text: "text-white", sub: "text-white/70" },
  gradient_dark:   { bg: "bg-gradient-to-b from-gray-900 via-gray-800 to-black", text: "text-white", sub: "text-white/60" },
  gradient_warm:   { bg: "bg-gradient-to-b from-amber-400 via-orange-500 to-red-600", text: "text-white", sub: "text-white/70" },
  white:           { bg: "bg-white border border-gray-200", text: "text-gray-900", sub: "text-gray-500" },
  // Vibe-specific flat backgrounds — see VIBE_TO_STORY_BACKGROUND in
  // app/api/v1/ai/stories/generate/route.ts, which assigns these
  // deterministically from the selected vibe (clean_minimal/bold_dramatic/
  // warm_cozy reuse the keys above; these three vibes had no matching
  // pre-existing key).
  vibe_fun_playful:   { bg: "bg-gradient-to-b from-orange-400 via-yellow-400 to-teal-400", text: "text-white", sub: "text-white/70" },
  vibe_professional:  { bg: "bg-gradient-to-b from-blue-900 via-slate-800 to-gray-900", text: "text-white", sub: "text-white/70" },
  vibe_trendy_genz:   { bg: "bg-gradient-to-b from-violet-500 via-fuchsia-500 to-cyan-400", text: "text-white", sub: "text-white/80" },
  // Hard Truth Checklist vibe -- same cream/ink colors as the real
  // compositor's own checklist_cream preset (lib/image/story-compositor.ts),
  // which itself matches the Post template's checklist card exactly. The
  // live preview here only shows this flat background + plain text/subtext
  // -- it doesn't render the real ✗/✓ marks or headline highlight the
  // final exported/scheduled PNG does (see PhoneStory's own comment on
  // this being a plain DOM preview, not the exported asset).
  checklist_cream:    { bg: "bg-[#F7F1E7] border border-[#E5DDD0]", text: "text-[#1A1A1A]", sub: "text-[#57534E]" },
}

// The brand preset swatches offered by the inline color picker below --
// built from the brand palette (lib/design/color-themes.ts). Picking one is
// a local re-composite only: it swaps `background` and drops any AI
// `background_image_url` so the flat color actually shows, with no new
// generation call.
const STORY_BG_PRESET_LABELS: Record<(typeof BRAND_PRESET_IDS)[number], string> = {
  brand_deep: "Brand deep", brand_warm: "Brand warm", brand_light: "Brand light", brand_bold: "Brand bold",
}

// Shared by the per-slide "PNG" button, "Save all as PNG", and
// ScheduleAction below — all three need the same slide data handed to the
// server-side compositor (lib/image/story-compositor.ts via
// lib/utils/story-export.ts), just for a different number of slides at a
// time. productImageSource is safe to always pass regardless of slide
// type — the compositor itself gates whether it's actually used (reveal/
// cta, or hook for a single-slide sequence), same as the live preview.
/** The brand mark story frames draw on the hook / cta frames. */
type BrandMark = { name: string } & FrameLogo

function toExportSlide(story: StorySlide, productImageSource: string | null | undefined, palette: BrandPalette | null = null, mark: BrandMark | null = null): StoryExportSlide {
  return {
    type: story.type,
    text: story.text,
    subtext: story.subtext,
    background: story.background,
    text_position: story.text_position,
    has_poll: story.has_poll,
    poll_options: story.poll_options,
    background_image_url: story.background_image_url,
    custom_background_colors: story.custom_background_colors,
    productImageSource: productImageSource ?? null,
    text_position_x: story.text_position_x,
    text_position_y: story.text_position_y,
    // Resolved here (not left for the server to guess) since the
    // provider-based default -- hide once background_image_provider is
    // "openai" -- depends on a field the export/compositor side never sees.
    // Same default PhoneStory's own render condition uses.
    show_product_overlay: story.show_product_overlay ?? (story.background_image_provider !== "openai" && story.background_image_provider !== "brand_photo"),
    product_position_x: story.product_position_x,
    product_position_y: story.product_position_y,
    custom_text_color: story.custom_text_color,
    font_id: story.font_id,
    body_font_id: story.body_font_id,
    text_size_scale: story.text_size_scale,
    checklist_highlighted_phrase: story.checklist_highlighted_phrase,
    checklist_wrong_item: story.checklist_wrong_item,
    checklist_right_item: story.checklist_right_item,
    text_style: story.background_image_url ? story.text_style : null,
    text_layout: story.text_layout ?? null,
    kicker: story.kicker ?? null,
    highlight: story.highlight ?? null,
    accent_color: story.accent_color ?? null,
    // The brand's 4-role palette: the compositor's presets, scrims and checklist colours.
    palette,
    // Story frames (lib/ai/story-frames.ts) -- drawn by the frame compositor.
    frame: story.frame ?? null,
    big_words: story.big_words ?? null,
    script_line: story.script_line ?? null,
    badge: story.badge ?? null,
    callouts: story.callouts ?? null,
    quote: story.quote ?? null,
    cta_label: story.cta_label ?? null,
    seed: story.seed ?? null,
    tape: story.tape ?? null,
    brand_mark: story.brand_mark ?? null,
    brand_name: mark?.name ?? null,
    logo_url: mark?.logo_url ?? null,
    logo_variant_url: mark?.logo_variant_url ?? null,
    logo_position: mark?.logo_position ?? null,
    show_logo: mark?.show_logo ?? null,
    logo_size: mark?.logo_size ?? null,
  }
}

// Up to 3 of the brand's own colors, offered as text-color presets
// alongside plain white/black in PhoneStory's text-color swatch row --
// same source (primary_color + color_palette) lib/ai/story-slide-background.ts's
// resolveBrandColors reads for backgrounds, just capped tighter since this
// is a compact swatch row, not a full palette.
function resolveBrandTextColorPresets(brand: BrandRow | undefined): string[] {
  if (!brand) return []
  const colors: string[] = []
  if (brand.primary_color) colors.push(brand.primary_color)
  if (Array.isArray(brand.color_palette)) {
    for (const c of brand.color_palette) {
      if (typeof c === "string" && c && !colors.includes(c)) colors.push(c)
    }
  }
  return colors.slice(0, 3)
}

// ─── TOPIC CHIPS ────────────────────────────────────────────────────────────────

const QUICK_TOPICS = [
  "New product launch",
  "Behind the scenes",
  "Before & after",
  "Day in my life",
  "How it's made",
  "Customer review",
  "Limited offer",
]

// Deliberately doesn't send the slide's own text -- lib/ai/story-slide-
// background.ts no longer quotes it into the image prompt at all
// (confirmed live via the identical Carousel bug: doing so caused the
// model to render the text as real on-image text, which then visually
// duplicated the actual overlaid text in PhoneStory).
//
// Every slide's background (hook, cta and the reveal/buildup "body"
// slides) goes through fetchSlideBackgroundResult below and is run by
// lib/utils/slide-backgrounds.ts's runSlideBackgroundJobs (3 at a time,
// one automatic retry, stops once credits run out). Mirrors
// CarouselBuilder.tsx exactly.
// A selected product's photo is only ever actually shown on reveal/cta
// slides (and a hook slide when it's the *only* slide in the sequence) —
// see PhoneStory's identical gating for the raw-photo overlay below. Reused
// here so a story-background request only asks for a photorealistic
// reference-image scene on the same slides the product itself appears on.
// hook / cta slides are always given an AI background; reveal/buildup
// ("body") only with "AI background for every slide" on.
function storyBgRole(slide: StorySlide): "hook" | "cta" | "body" {
  return slide.type === "hook" || slide.type === "cta" ? slide.type : "body"
}

function slideShowsProduct(type: StorySlide["type"], total: number): boolean {
  return type === "reveal" || type === "cta" || (total === 1 && type === "hook")
}


async function fetchSlideBackgroundResult(
  brandId: string,
  // Widened to also accept "hard_truth_checklist" -- that Story-only 8th
  // vibe option (see the local state below) never actually reaches this
  // function at runtime (generate() skips the whole image-fetch step for
  // it entirely), but the shared `vibe` state's own type carries the
  // wider union regardless.
  vibe: Vibe | "hard_truth_checklist" | undefined,
  role: "hook" | "cta" | "body",
  productImageUrl?: string | null,
  textPosition?: StorySlide["text_position"],
  customPrompt?: string,
  visualBrief?: VisualBrief,
  userDirection?: string | null,
  // The picked product's id (its own brand photos first) and the brand
  // photos the sequence already uses -- the route tries a real photo first.
  productId?: string,
  excludePhotoIds?: string[],
  referenceIsBrandPhoto?: boolean,
  // The cta frame's product -- its photo shows it whole and recognisable.
  ctaSubject?: string | null,
  // The creative concept stage's input (this frame's own copy).
  conceptCopy?: { hook: string; caption?: string; improve?: string }
): Promise<SlideBackgroundOutcome> {
  try {
    const res = await fetch("/api/v1/ai/stories/slide-image/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Converts a null productImageUrl (the "no image on this product" or
      // "no product selected" case) to undefined so JSON.stringify omits
      // the key entirely -- the route's schema accepts productImageUrl as
      // optional, not nullable.
      // visualBrief: this frame's own scene (non-hook frames) -- see
      // lib/ai/story-slide-background.ts. Omitted when the frame has none.
      body: JSON.stringify({ brandId, vibe, role, productImageUrl: productImageUrl ?? undefined, textPosition, customPrompt: customPrompt || undefined, visualBrief, userDirection: userDirection || undefined, productId, excludePhotoIds: excludePhotoIds?.length ? excludePhotoIds : undefined, ...(referenceIsBrandPhoto ? { referenceIsBrandPhoto: true } : {}), ...(role === "cta" && ctaSubject ? { ctaSubject } : {}), ...(conceptCopy?.hook ? { conceptCopy } : {}) }),
    })
    if (!res.ok) {
      // The server's reason travels with the failure -- shown on the slide, never a silent flat background.
      const failure = await readJsonResponse(res).catch(() => null) as { error?: { message?: string } } | null
      return { error: slideBackgroundErrorForStatus(res.status), message: failure?.error?.message }
    }
    const json = await readJsonResponse(res) as { data?: { public_url?: string; provider?: "openai" | "brand_photo"; text_style?: TextStyle | null; photo_id?: string | null } }
    // A public_url with no provider would be an incomplete/malformed
    // response -- treated the same as any other failure rather than
    // storing a background with an unknown provider (which PhoneStory's
    // "!== openai" overlay gating needs to be trustworthy either way).
    return json.data?.public_url && json.data.provider ? { url: json.data.public_url, provider: json.data.provider, text_style: json.data.text_style ?? null, photo_id: json.data.photo_id ?? null } : { error: "failed" }
  } catch {
    return { error: "failed" }
  }
}

// ─── Draggable text positioning ────────────────────────────────────────────────

// Instagram's Stories UI overlays the top (profile/username) and bottom
// (reply bar, link stickers) of the real 1080x1920 canvas -- same ratio
// lib/image/story-compositor.ts's SAFE_ZONE/CANVAS_HEIGHT uses, expressed
// as a percentage here since the drag position is stored as one. Clamps
// dragging so the text block's center can never land in either overlay
// area (a small inward nudge on top of the raw ratio, since a real block
// has real height and a center-anchor sitting exactly on the line would
// still let half the block poke into it).
const STORY_SAFE_ZONE_PCT = (250 / 1920) * 100
const STORY_TEXT_BOUNDS = { minX: 15, maxX: 85, minY: STORY_SAFE_ZONE_PCT + 4, maxY: 100 - STORY_SAFE_ZONE_PCT - 4 }

// Wider than STORY_TEXT_BOUNDS -- the product photo box is meant to roam
// more freely than the text block (it's not centered dead-center by
// default the way text is), just still kept clear of Instagram's own
// top/bottom UI overlay.
const PRODUCT_IMAGE_BOUNDS = { minX: 10, maxX: 90, minY: STORY_SAFE_ZONE_PCT, maxY: 100 - STORY_SAFE_ZONE_PCT }

// Starting point for a freshly generated slide that's never been dragged
// -- approximates where the old fixed top/center/bottom flex layout used
// to land text, so switching to free drag positioning doesn't jump
// existing content around on first render. Once dragged even once,
// story.text_position_x/y take over completely and this is never
// consulted again for that slide.
function defaultStoryTextPosition(pos: StorySlide["text_position"]): TextPosition {
  if (pos === "top") return { x: 50, y: STORY_TEXT_BOUNDS.minY + 6 }
  if (pos === "bottom") return { x: 50, y: STORY_TEXT_BOUNDS.maxY - 6 }
  return { x: 50, y: 50 }
}

// Roughly where the old full-bleed object-contain image visually centered
// -- a freshly generated slide that's never had its product photo dragged
// starts here rather than dead-center, so it doesn't sit directly on top
// of the text block's own default position.
const DEFAULT_PRODUCT_POSITION: TextPosition = { x: 50, y: 65 }

// ─── Phone frame story card ────────────────────────────────────────────────────

function PhoneStory({
  story,
  index,
  total,
  uploadedImage,
  brandColors,
  onUpdateSlide,
  stepNumber = null,
  onApplyLayoutToAll,
  palette = null,
  backgroundFailed = false,
  onRetryBackground,
}: {
  /** This frame's AI background failed -- marked on the frame with a Retry, not left looking finished. */
  backgroundFailed?: boolean
  onRetryBackground?: () => void
  /** The brand's 4-role palette (lib/design/color-themes.ts) -- brand presets and scrims. */
  palette?: BrandPalette | null
  /** numbered layout: this frame's step (storyStepNumbers). */
  stepNumber?: number | null
  onApplyLayoutToAll?: (layout: TextLayoutId) => void
  story: StorySlide
  index: number
  total: number
  uploadedImage?: string
  /** Up to 3 of the brand's own colors, offered as text-color presets --
   * see resolveBrandTextColorPresets above. */
  brandColors?: string[]
  onUpdateSlide: (updates: Partial<StorySlide>) => void
}) {
  const [copied, setCopied] = useState(false)
  const [dlErr, setDlErr] = useState(false)
  const [showColors, setShowColors] = useState(false)
  const [showTextColorWheel, setShowTextColorWheel] = useState(false)
  const [showFont, setShowFont] = useState(false)
  const frameRef = useRef<HTMLDivElement>(null)
  const textBlockRef = useRef<HTMLDivElement>(null)
  const productBlockRef = useRef<HTMLDivElement>(null)
  // A brand preset (or an old id mapped onto one) from the palette; the old
  // classes only for a saved story with nothing to map onto.
  const brandBg = brandPresetPreview(story.background, palette, "to bottom")
  const s = brandBg ? { bg: "", text: brandBg.text, sub: brandBg.subtext } : STORY_BG[story.background] ?? STORY_BG.gradient_dark
  const elementId = `story-card-${index}`
  const hasBg = !!story.background_image_url
  // "Custom color" mode (see VibePicker/ColorWheelPicker in the main
  // component below) -- an exact user pick, takes priority over the
  // named `background` enum but never over a real AI photo (the two
  // can't coexist today anyway: picking Custom color skips AI background
  // generation entirely, see generate()).
  const customBg = !hasBg ? cssBackgroundFromColors(story.custom_background_colors) : undefined

  // contentEditable is inherently uncontrolled — commit on blur only
  // (never on every keystroke) so the cursor never jumps mid-typing.
  // Enter commits instead of inserting a newline, since both fields are
  // meant to stay short single-line copy.
  function commitEdit(field: "text" | "subtext", e: React.FocusEvent<HTMLParagraphElement>) {
    const value = e.currentTarget.innerText.trim()
    if (field === "text" && !value) {
      e.currentTarget.innerText = story.text
      return
    }
    if (value !== story[field]) onUpdateSlide({ [field]: value })
  }
  function commitOnEnter(e: React.KeyboardEvent<HTMLParagraphElement>) {
    if (e.key === "Enter") {
      e.preventDefault()
      e.currentTarget.blur()
    }
  }
  // A photo or custom color background's own contrast can't be predicted
  // the way the flat STORY_BG swatches can, so text always goes
  // white-on-scrim instead of following the slide's normal light/dark
  // text pairing.
  // An AI photo with a text_style uses its measured treatment instead (the
  // same values the compositor draws, so preview = export).
  const textStyle = hasBg ? story.text_style ?? null : null
  const textColor = textStyle ? (textStyle.text_color === "light" ? "text-white" : "text-gray-900") : hasBg || customBg ? "text-white" : s.text
  const subColor = textStyle ? (textStyle.text_color === "light" ? "text-white/85" : "text-gray-900/85") : hasBg || customBg ? "text-white/70" : s.sub
  // A frame with a text_layout draws the shared plan (storyFramePlan, the
  // same one the compositor renders) instead of the editable block below;
  // checklist frames keep their own design.
  const isChecklist = !!story.checklist_highlighted_phrase || (!!story.checklist_wrong_item && !!story.checklist_right_item)
  const layoutPlan = story.text_layout && !isChecklist ? storyFramePlan({ ...story, palette }, stepNumber, hasBg) : null
  const layoutFonts = { heading: story.font_id ?? DEFAULT_FONT_ID, body: story.body_font_id ?? story.font_id ?? DEFAULT_FONT_ID }
  // Exact user-picked hex, applied as an inline style (not a Tailwind
  // class -- it's an arbitrary value) so it overrides textColor/subColor
  // above via normal CSS cascade rather than replacing them outright.
  // Absent falls back to exactly the background-derived logic above, on
  // both the headline and subtext (and the poll line, which already
  // shares subColor's styling) -- unlike custom_background_colors, there's
  // no separate lighter/darker variant for text, just one color.
  // font_id/text_size_scale mirror the same defaults the server-side
  // compositor falls back to (lib/image/story-compositor.ts) -- previewFontClass
  // approximates the curated @fontsource face via next/font/google so the
  // editor actually shows what's selected; the real exported/scheduled PNG
  // was already correct before this, only the in-editor preview was stale.
  const scale = story.text_size_scale ?? DEFAULT_TEXT_SIZE_SCALE
  const previewFontClass = PREVIEW_FONT_CLASS[story.font_id ?? DEFAULT_FONT_ID]
  // Body lines use the brand's body face; a manual font pick clears it.
  const bodyFontClass = PREVIEW_FONT_CLASS[story.body_font_id ?? story.font_id ?? DEFAULT_FONT_ID]
  const headlineStyle = { ...(story.custom_text_color ? { color: story.custom_text_color } : {}), fontSize: `${1.125 * scale}rem` }
  const subtextStyle = { ...(story.custom_text_color ? { color: story.custom_text_color } : {}), fontSize: `${0.75 * scale}rem` }

  // Free-drag text positioning -- text_position (top/center/bottom) only
  // still matters as the starting point for a slide that's never been
  // dragged; once story.text_position_x/y exist, they're the sole source
  // of truth. Percentage-based against the whole 220x390 phone frame
  // (frameRef), the exact same box the real compositor treats as 0-100 --
  // see useDraggableText's own doc comment for why that's what makes one
  // stored position render correctly at both sizes.
  const storedPosition: TextPosition | null =
    story.text_position_x !== undefined && story.text_position_y !== undefined
      ? { x: story.text_position_x, y: story.text_position_y }
      : null
  const { onPointerDown: onDragHandleDown, current: textPos } = useDraggableText({
    containerRef: frameRef,
    measureRef: textBlockRef,
    position: storedPosition ?? defaultStoryTextPosition(story.text_position),
    bounds: STORY_TEXT_BOUNDS,
    onCommit: (p) => onUpdateSlide({ text_position_x: p.x, text_position_y: p.y }),
  })

  // Same generic drag hook as the text block above, for the separate
  // product-photo overlay -- useDraggableText has nothing text-specific
  // about it (just position/bounds/onCommit). Called unconditionally
  // (hooks can't be conditional) even on slides where the overlay itself
  // never renders; it's inert until its handle actually exists in the DOM.
  const storedProductPosition: TextPosition | null =
    story.product_position_x !== undefined && story.product_position_y !== undefined
      ? { x: story.product_position_x, y: story.product_position_y }
      : null
  const { onPointerDown: onProductDragHandleDown, current: productPos } = useDraggableText({
    containerRef: frameRef,
    measureRef: productBlockRef,
    position: storedProductPosition ?? DEFAULT_PRODUCT_POSITION,
    bounds: PRODUCT_IMAGE_BOUNDS,
    onCommit: (p) => onUpdateSlide({ product_position_x: p.x, product_position_y: p.y }),
  })

  // Default: hidden once an "openai" background already has the product
  // realistically placed in the scene itself; shown otherwise. Overridable
  // per-slide via the "Product" toggle button below, regardless of
  // provider -- e.g. when a generation dropped the product from the
  // scene despite the reference photo.
  const productOverlayOn = story.show_product_overlay ?? (story.background_image_provider !== "openai" && story.background_image_provider !== "brand_photo")

  function copyText() {
    navigator.clipboard.writeText(`${story.text}\n${story.subtext}`)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className="flex flex-col items-center gap-3">
      {/* Type label */}
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          Story {index + 1}: {story.type}
        </span>
      </div>

      {/* Phone frame */}
      <div
        id={elementId}
        ref={frameRef}
        className="relative overflow-hidden rounded-[28px] border-[5px] border-gray-900 shadow-2xl"
        style={{ width: 220, height: 390 }}
      >
        <div
          className={`flex h-full flex-col relative bg-cover bg-center ${hasBg || customBg ? "" : s.bg}`}
          style={hasBg ? { backgroundImage: `url(${story.background_image_url})` } : customBg ? { background: customBg } : brandBg?.style}
        >
          {/* Dark scrim so text stays readable over an AI-generated or
           * custom color/gradient background -- deep-tinted, as the
           * compositor draws it. */}
          {layoutPlan && !layoutPlan.fullScrim ? null : textStyle ? (
            <div className="absolute inset-0 z-0" style={{ background: palette ? styleTintCss(palette, textStyle.text_color, textStyle.scrim_opacity) : scrimRgba(textStyle) }} />
          ) : (hasBg || customBg) && (
            palette
              ? <div className="absolute inset-0 z-0" style={{ background: scrimGradientCss(palette) }} />
              : <div className="absolute inset-0 z-0 bg-gradient-to-t from-black/75 via-black/25 to-black/45" />
          )}
          {layoutPlan && <TextLayoutOverlay prims={layoutPlan.prims} width={1080} height={1920} fonts={layoutFonts} />}
          {backgroundFailed && !hasBg && (
            <div className="absolute inset-x-2 top-2 z-20 flex items-center justify-between gap-2 rounded-md bg-red-600/90 px-2 py-1 text-[10px] font-semibold text-white">
              <span className="flex items-center gap-1"><AlertCircle className="h-3 w-3" /> Background failed</span>
              {onRetryBackground && (
                <button type="button" onClick={onRetryBackground} className="rounded bg-white/20 px-1.5 py-0.5 hover:bg-white/30">Retry</button>
              )}
            </div>
          )}

          {/* buildStoryTypeSequence() only produces a "reveal" slide when
              storyCount >= 3, so gating solely on "reveal" silently drops
              the uploaded product photo for 1- and 2-slide sequences.
              "cta" always exists whenever storyCount >= 2, and for a
              single-slide sequence ("hook" only) that hook slide is the
              fallback, so the image is guaranteed to show up somewhere. */}
          {/* An "openai" background_image_url already has the real product
              realistically placed into the scene itself (see
              lib/ai/story-slide-background.ts's reference-image path), so
              this defaults to hidden there -- "pollinations" (no
              image-to-image capability) and slides with no AI background
              default to shown, same as before. productOverlayOn lets the
              "Product" toggle button below override that default either
              way per slide. Free-drag positioned (see the second
              useDraggableText above) instead of a fixed full-bleed image,
              same left/top+translate(-50%,-50%) anchor convention the text
              block already uses. */}
          {slideShowsProduct(story.type, total) && uploadedImage && productOverlayOn && (
            <div
              ref={productBlockRef}
              className="absolute z-10 flex flex-col items-center"
              style={{
                left: `${productPos.x}%`,
                top: `${productPos.y}%`,
                transform: "translate(-50%, -50%)",
                width: "55%",
                touchAction: "none",
              }}
            >
              <button
                type="button"
                onPointerDown={onProductDragHandleDown}
                title="Drag to reposition"
                className="mb-1.5 flex h-5 w-8 shrink-0 cursor-grab items-center justify-center rounded-full bg-black/40 text-white transition-colors hover:bg-black/60 active:cursor-grabbing"
              >
                <Move className="h-3 w-3" />
              </button>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={uploadedImage} alt="" crossOrigin="anonymous" className="h-auto w-full object-contain drop-shadow-lg" />
            </div>
          )}
          {/* No progress bars or handle row here on purpose — if this
              design gets scheduled and posted as a real Instagram Story,
              Instagram's own interface already renders the account's real
              handle and its own real progress bar natively. Baking fake
              versions into the image would double them up once actually
              live. Not a style preference — avoids a real duplicate-UI bug
              at publish time. */}

          {/* Main content -- free-drag positioned (see useDraggableText),
              replacing the old fixed top/center/bottom flex layout. left/
              top are percentages of the phone frame itself (frameRef),
              anchored at the block's own center via the translate, so the
              same textPos renders correctly at this small preview size and
              at the compositor's real 1080x1920 canvas alike. */}
          {!layoutPlan && <div
            ref={textBlockRef}
            className="absolute z-10 flex flex-col items-center px-2"
            style={{
              left: `${textPos.x}%`,
              top: `${textPos.y}%`,
              transform: "translate(-50%, -50%)",
              // Shrink-to-fit (not a fixed near-full-frame width) -- a
              // fixed wide box centered off to one side clips its own
              // text against the frame edge the moment it's dragged away
              // from x=50 (confirmed live). Capped by maxWidth so long
              // text still wraps instead of overflowing the frame.
              width: "max-content",
              // 6% safe edge on each side.
              maxWidth: "88%",
              touchAction: "none",
              // Soft panel behind the text over a busy photo (text_style.needs_backing).
              ...(textStyle?.needs_backing ? { background: palette ? styleTintCss(palette, textStyle.text_color, BACKING_OPACITY) : backingRgba(textStyle), borderRadius: 12, paddingBottom: 8 } : {}),
            }}
          >
            {/* Drag handle -- deliberately separate from the text itself
                so grabbing it never fights the contentEditable fields'
                own click-to-place-cursor behavior below. Always visible
                (not hover-only) since hover has no touch-device
                equivalent and this handle is the only way to discover
                free positioning exists. */}
            <button
              type="button"
              onPointerDown={onDragHandleDown}
              title="Drag to reposition"
              className="mb-1.5 flex h-5 w-8 shrink-0 cursor-grab items-center justify-center rounded-full bg-black/40 text-white transition-colors hover:bg-black/60 active:cursor-grabbing"
            >
              <Move className="h-3 w-3" />
            </button>
            <p
              contentEditable
              suppressContentEditableWarning
              onBlur={(e) => commitEdit("text", e)}
              onKeyDown={commitOnEnter}
              className={`text-center text-lg font-black leading-tight outline-none rounded px-1 -mx-1 cursor-text hover:bg-white/10 focus:bg-white/10 focus:ring-1 focus:ring-white/40 ${textColor} ${previewFontClass}`}
              style={headlineStyle}
            >
              {story.text}
            </p>
            <p
              contentEditable
              suppressContentEditableWarning
              onBlur={(e) => commitEdit("subtext", e)}
              onKeyDown={commitOnEnter}
              className={`mt-2 text-center text-xs font-medium outline-none rounded px-1 -mx-1 cursor-text hover:bg-white/10 focus:bg-white/10 focus:ring-1 focus:ring-white/40 min-h-[1em] ${subColor} ${bodyFontClass}`}
              style={subtextStyle}
            >
              {story.subtext}
            </p>

            {/* Plain CTA text, not an interactive sticker -- baked into the
                image file, this can't actually collect taps/votes once
                published (Instagram's real Question/Poll stickers are only
                addable natively through Instagram's own app/API afterward),
                so it shouldn't be styled to look like one. */}
            {story.has_poll && story.poll_options && (
              <p className={`mt-4 text-center text-xs font-semibold ${subColor} ${bodyFontClass}`} style={subtextStyle}>
                {story.poll_options.join("  ·  ")}
              </p>
            )}
          </div>}
        </div>
      </div>

      {/* Layout frames are edited here (their text is drawn by the plan, not inline). */}
      {layoutPlan && (
        <div className="w-[220px] space-y-2">
          <TextLayoutPicker
            value={story.text_layout}
            onChange={(layout) => onUpdateSlide({ text_layout: layout, text_layout_source: "user" })}
            onApplyAll={onApplyLayoutToAll && story.text_layout ? () => onApplyLayoutToAll(story.text_layout!) : undefined}
          />
          <input value={story.kicker ?? ""} placeholder="Kicker (optional)" maxLength={40}
            onChange={(e) => onUpdateSlide({ kicker: e.target.value || null })}
            className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring" />
          <textarea value={story.text} rows={2} placeholder="Headline"
            onChange={(e) => onUpdateSlide({ text: e.target.value })}
            className="w-full resize-none rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring" />
          <textarea value={story.subtext} rows={2} placeholder="Subtext"
            onChange={(e) => onUpdateSlide({ subtext: e.target.value })}
            className="w-full resize-none rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring" />
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-2 flex-wrap justify-center">
        <button onClick={copyText}
          className="flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-medium hover:bg-secondary">
          {copied ? <Check className="h-3 w-3 text-green-500" /> : <Copy className="h-3 w-3" />}
          Copy
        </button>
        <button onClick={() => setShowColors((v) => !v)}
          className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-medium hover:bg-secondary ${showColors ? "border-violet-300 bg-violet-50 text-violet-700" : ""}`}>
          <Palette className="h-3 w-3" /> Color
        </button>
        <button onClick={() => setShowFont((v) => !v)}
          className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-medium hover:bg-secondary ${showFont ? "border-violet-300 bg-violet-50 text-violet-700" : ""}`}>
          <Type className="h-3 w-3" /> Font
        </button>
        {/* Only offered where the product overlay could ever actually show
            (see slideShowsProduct) and there's a real photo to show at
            all -- lets a user turn it back on (or off) regardless of
            provider, e.g. when a generation dropped the product from
            the scene despite the reference photo. */}
        {uploadedImage && slideShowsProduct(story.type, total) && (
          <button onClick={() => onUpdateSlide({ show_product_overlay: !productOverlayOn })}
            className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-medium hover:bg-secondary ${productOverlayOn ? "border-violet-300 bg-violet-50 text-violet-700" : ""}`}>
            <Image className="h-3 w-3" /> Product
          </button>
        )}
        <button onClick={async () => {
          setDlErr(false)
          const ok = await downloadStorySlideAsImage(toExportSlide(story, uploadedImage, palette), `story-${index + 1}`)
          if (!ok) setDlErr(true)
        }}
          className="flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-medium hover:bg-secondary">
          <Image className="h-3 w-3" /> PNG
        </button>
        {dlErr && <p className="text-[10px] text-destructive">Download failed</p>}
      </div>

      {/* Preset color/gradient swap plus a real per-slide custom color --
          both a local re-composite only, no new generation call. Picking
          either drops any AI background image so the flat color actually
          becomes visible. Custom color is stored on THIS slide's own
          custom_background_colors via onUpdateSlide (which only ever
          updates stories[index], never siblings — see updateSlide in the
          main component) rather than the whole-sequence customColors
          state the top-level "Custom color" vibe option sets at
          generation time -- that's still what seeds an initial color for
          every slide when picked upfront, but this is what lets one slide
          get its own different color afterward, per-slide, exactly like
          Carousel's SlideEditor. */}
      {showColors && (
        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-col items-center gap-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Background</p>
            <div className="flex items-center gap-1.5">
              {BRAND_PRESET_IDS.map((key) => (
                <button
                  key={key}
                  type="button"
                  title={STORY_BG_PRESET_LABELS[key]}
                  onClick={() => onUpdateSlide({ background: key, background_image_url: undefined, custom_background_colors: undefined })}
                  className={`h-6 w-6 rounded-full border border-gray-300 transition-transform hover:scale-110 ${story.background === key && !hasBg && !customBg ? "ring-2 ring-offset-2 ring-violet-500" : ""}`}
                  style={{ background: cssGradient(brandPreset(key, palette ?? NEUTRAL_PALETTE).stops) }}
                />
              ))}
              <button
                type="button"
                title="Custom color"
                onClick={() => onUpdateSlide({ custom_background_colors: story.custom_background_colors?.length ? story.custom_background_colors : [(palette ?? NEUTRAL_PALETTE).accent, (palette ?? NEUTRAL_PALETTE).pop], background_image_url: undefined })}
                className={`flex h-6 w-6 items-center justify-center rounded-full border border-black/10 transition-transform hover:scale-110 ${customBg ? "ring-2 ring-offset-2 ring-violet-500" : ""}`}
                style={{ background: customBg ?? "linear-gradient(135deg, #6366F1, #EC4899)" }}
              >
                <Palette className="h-3 w-3 text-white drop-shadow" />
              </button>
            </div>

            {customBg && (
              <div className="w-56 rounded-lg border bg-card p-3">
                <ColorWheelPicker
                  colors={story.custom_background_colors ?? ["#6366F1", "#EC4899"]}
                  onChange={(colors) => onUpdateSlide({ custom_background_colors: colors, background_image_url: undefined })}
                />
              </div>
            )}
          </div>

          {/* Text color -- same swatch-circle convention as Background
              above, just writing custom_text_color (a single hex, no
              gradient mode) instead of custom_background_colors. White,
              black, and up to 3 of the brand's own palette colors as
              quick presets; the last swatch opens the same ColorWheelPicker
              in single-color mode for anything else. */}
          <div className="flex flex-col items-center gap-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Text color</p>
            <div className="flex items-center gap-1.5">
              {[
                { hex: "#FFFFFF", label: "White" },
                { hex: "#000000", label: "Black" },
                ...(brandColors ?? []).map((hex) => ({ hex, label: "Brand color" })),
              ].map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  title={preset.label}
                  onClick={() => onUpdateSlide({ custom_text_color: preset.hex })}
                  className={`h-6 w-6 rounded-full border border-black/10 transition-transform hover:scale-110 ${story.custom_text_color === preset.hex ? "ring-2 ring-offset-2 ring-violet-500" : ""}`}
                  style={{ backgroundColor: preset.hex }}
                />
              ))}
              <button
                type="button"
                title="Custom text color"
                onClick={() => {
                  onUpdateSlide({ custom_text_color: story.custom_text_color ?? "#FFFFFF" })
                  setShowTextColorWheel(true)
                }}
                className={`flex h-6 w-6 items-center justify-center rounded-full border border-black/10 transition-transform hover:scale-110 ${showTextColorWheel ? "ring-2 ring-offset-2 ring-violet-500" : ""}`}
                style={{ background: story.custom_text_color ?? "linear-gradient(135deg, #ffffff, #000000)" }}
              >
                <Palette className="h-3 w-3 text-violet-600 drop-shadow" />
              </button>
            </div>

            {showTextColorWheel && (
              <div className="w-56 rounded-lg border bg-card p-3">
                <ColorWheelPicker
                  colors={story.custom_text_color ? [story.custom_text_color] : ["#FFFFFF"]}
                  onChange={(colors) => onUpdateSlide({ custom_text_color: colors[0] })}
                  allowGradient={false}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Font family + text size -- same per-slide onUpdateSlide pattern as
          Color above, just picking font_id/text_size_scale instead of a
          color. Text pill buttons rather than swatches since fonts have no
          color to show, and the curated @fontsource files are only ever
          loaded server-side (lib/image/story-compositor.ts) -- there's no
          live in-browser preview of the actual typeface here, same as
          Post Maker's identical picker. */}
      {showFont && (
        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-col items-center gap-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Font</p>
            <div className="flex flex-wrap justify-center gap-1.5">
              {resolveFonts().map((font) => (
                <button
                  key={font.id}
                  type="button"
                  // A manual pick sets the whole frame's font (wins over the brand pair).
                  onClick={() => onUpdateSlide({ font_id: font.id, body_font_id: null })}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-secondary ${
                    (story.font_id ?? DEFAULT_FONT_ID) === font.id ? "border-violet-300 bg-violet-50 text-violet-700" : ""
                  }`}
                >
                  {font.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Size</p>
            <div className="flex items-center gap-1.5">
              {TEXT_SIZE_OPTIONS.map((size) => (
                <button
                  key={size.scale}
                  type="button"
                  onClick={() => onUpdateSlide({ text_size_scale: size.scale })}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-secondary ${
                    (story.text_size_scale ?? DEFAULT_TEXT_SIZE_SCALE) === size.scale ? "border-violet-300 bg-violet-50 text-violet-700" : ""
                  }`}
                >
                  {size.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

// ─── Story frames (lib/ai/story-frames.ts) ──────────────────────────────────
// A frame-format slide is shown as the frame compositor's own render (lib/
// image/story-frame-compositor.ts, via the render route's preview mode) --
// the exact image that's downloaded and posted, never a CSS look-alike.
// Editing a field re-renders it.

const FRAME_LABELS: Record<StoryFrame, string> = { hook: "Hook", offer: "Offer", product: "Product", proof: "Customer quote", cta: "Call to action" }

const clampWords = (v: string, max: number) => v.split(/\s+/).filter(Boolean).slice(0, max).join(" ")

// Same mirroring finalizeStoryFrames does server-side: text / subtext carry
// the frame's copy for everything that reads only those (Copy all, the text
// file, captions).
function mirrorFrameText(s: StorySlide): Pick<StorySlide, "text" | "subtext"> {
  const primary = s.frame === "proof" ? s.quote ?? "" : s.big_words ?? ""
  const secondary = s.frame === "offer" ? [s.badge, s.script_line].filter(Boolean).join(", ")
    : s.frame === "product" ? (s.callouts ?? []).join(", ")
    : s.frame === "cta" ? [s.cta_label, s.script_line].filter(Boolean).join(", ")
    : s.script_line ?? ""
  return { text: primary || s.text, subtext: secondary }
}

/** One line of frame copy: committed on blur, capped at `max` words. */
function FrameField({ label, value, max, onCommit }: { label: string; value: string; max: number; onCommit: (v: string) => void }) {
  return (
    <label className="block space-y-0.5">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label} <span className="font-normal normal-case">(max {max} words)</span></span>
      <input
        key={value}
        defaultValue={value}
        onBlur={(e) => {
          const next = clampWords(e.currentTarget.value.trim(), max)
          e.currentTarget.value = next
          if (next !== value) onCommit(next)
        }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
        className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
      />
    </label>
  )
}

function StoryFrameCard({
  story,
  index,
  previewUrl,
  palette,
  mark,
  backgroundFailed = false,
  onRetryBackground,
  onUpdateSlide,
}: {
  /** The brand mark the hook / cta frames carry. */
  mark: BrandMark | null
  story: StorySlide & { frame: StoryFrame }
  index: number
  /** The frame compositor's render of this exact slide; null while it renders. */
  previewUrl: string | null
  palette: BrandPalette | null
  backgroundFailed?: boolean
  onRetryBackground?: () => void
  onUpdateSlide: (updates: Partial<StorySlide>) => void
}) {
  const [copied, setCopied] = useState(false)
  const [dlErr, setDlErr] = useState(false)
  const update = (patch: Partial<StorySlide>) => onUpdateSlide({ ...patch, ...mirrorFrameText({ ...story, ...patch }) })
  const callouts = story.callouts ?? []

  return (
    <div className="flex flex-col items-center gap-3">
      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Story {index + 1}: {FRAME_LABELS[story.frame]}
      </span>

      <div className="relative overflow-hidden rounded-[28px] border-[5px] border-gray-900 bg-gray-900 shadow-2xl" style={{ width: 220, height: 390 }}>
        {previewUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={previewUrl} alt={`Story frame ${index + 1}`} className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-white/70" /></div>
        )}
        {backgroundFailed && !story.background_image_url && (
          <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-2 rounded-md bg-red-600/90 px-2 py-1 text-[10px] font-semibold text-white">
            <span className="flex items-center gap-1"><AlertCircle className="h-3 w-3" /> Photo failed</span>
            {onRetryBackground && <button type="button" onClick={onRetryBackground} className="rounded bg-white/20 px-1.5 py-0.5 hover:bg-white/30">Retry</button>}
          </div>
        )}
      </div>

      <div className="w-[220px] space-y-1.5">
        {story.frame === "proof" ? (
          <FrameField label="Quote" value={story.quote ?? ""} max={SENTENCE_MAX} onCommit={(v) => update({ quote: v })} />
        ) : (
          <FrameField label={story.frame === "product" ? "Label" : "Big words"} value={story.big_words ?? ""} max={BIG_WORDS_MAX} onCommit={(v) => update({ big_words: v })} />
        )}
        {story.frame === "offer" && <FrameField label="Badge" value={story.badge ?? ""} max={BADGE_MAX_WORDS} onCommit={(v) => update({ badge: v })} />}
        {story.frame === "product" && [0, 1].map((k) => (
          <FrameField key={k} label={`Callout ${k + 1}`} value={callouts[k] ?? ""} max={CALLOUT_MAX_WORDS}
            onCommit={(v) => update({ callouts: [0, 1].map((j) => (j === k ? v : callouts[j] ?? "")).filter(Boolean) })} />
        ))}
        {story.frame === "cta" && <FrameField label="Button" value={story.cta_label ?? ""} max={CTA_LABEL_MAX} onCommit={(v) => update({ cta_label: v })} />}
        {story.frame !== "proof" && story.frame !== "product" && (
          <FrameField label="Script line" value={story.script_line ?? ""} max={SCRIPT_LINE_MAX} onCommit={(v) => update({ script_line: v })} />
        )}
      </div>

      <div className="flex flex-wrap justify-center gap-1.5">
        <button onClick={() => { navigator.clipboard.writeText(`${story.text}\n${story.subtext}`); setCopied(true); setTimeout(() => setCopied(false), 1600) }}
          className="flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-medium hover:bg-secondary">
          {copied ? <Check className="h-3 w-3 text-green-500" /> : <Copy className="h-3 w-3" />} Copy
        </button>
        <button onClick={async () => {
          setDlErr(false)
          const ok = await downloadStorySlideAsImage(toExportSlide(story, null, palette, mark), `story-${index + 1}`)
          if (!ok) setDlErr(true)
        }}
          className="flex items-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-medium hover:bg-secondary">
          <Download className="h-3 w-3" /> Image
        </button>
        {dlErr && <p className="text-[10px] text-destructive">Download failed</p>}
      </div>
    </div>
  )
}

export function StorySequence({ brandId }: { brandId: string }) {
  const STORAGE_KEY = `stories_${brandId}`

  // Only read for its palette (see resolveBrandTextColorPresets) -- the
  // rest of this component never needed brand data before now.
  const { data: brand } = useBrand(brandId)
  // The brand's 4-role palette: preview and export draw the same colours.
  const palette = useMemo(() => (brand ? resolveBrandPalette(brand) : null), [brand])
  const brandTextColorPresets = resolveBrandTextColorPresets(brand)

  const [topic, setTopic] = useState("")
  const [storyCount, setStoryCount] = useState(3)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [apiError, setApiError] = useState<unknown>(null)
  const [stories, setStories] = useState<StorySlide[]>([])
  // A layout frame's overflow comes from its plan; others from the original layout math.
  const overflowStories = useMemo(() => overflowingSlides(stories, (st) => (st.text_layout && !st.checklist_highlighted_phrase && !(st.checklist_wrong_item && st.checklist_right_item) ? storyFramePlan(st, null, !!st.background_image_url).overflow : storySlideOverflows(st))), [stories])
  const storySteps = storyStepNumbers(stories)
  // Frame previews (StoryFrameCard): keyed by each frame's export data, so an
  // unchanged frame is never re-rendered and an edited one is.
  const brandMark = useMemo<BrandMark | null>(() => (brand ? { name: brand.name, ...frameLogo(brand) } : null), [brand])
  const frameExports = useMemo(() => stories.map((st) => (st.frame ? toExportSlide(st, null, palette, brandMark) : null)), [stories, palette, brandMark])
  const frameKeys = useMemo(() => frameExports.map((e) => (e ? JSON.stringify(e) : null)), [frameExports])
  const [framePreviews, setFramePreviews] = useState<Record<string, string>>({})
  useEffect(() => {
    const missing = frameKeys.flatMap((key, i) => (key && !framePreviews[key] ? [{ key, i }] : []))
    if (missing.length === 0) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const rendered = await renderStorySlides(missing.map((m) => frameExports[m.i]!), { preview: true, signal: controller.signal })
      if (!rendered || controller.signal.aborted) return
      const live = new Set(frameKeys.filter((k): k is string => !!k))
      setFramePreviews((prev) => {
        // Only the frames still on screen are kept -- each preview is a data URL.
        const next: Record<string, string> = Object.fromEntries(Object.entries(prev).filter(([k]) => live.has(k)))
        missing.forEach((m, j) => { if (rendered.imageUrls[j]) next[m.key] = rendered.imageUrls[j]! })
        return next
      })
    }, 500)
    return () => { clearTimeout(timer); controller.abort() }
  }, [frameKeys, frameExports, framePreviews])
  const [storyCaption, setStoryCaption] = useState<StoryCaption | null>(null)
  const [showCaptionEditor, setShowCaptionEditor] = useState(false)
  const [allCopied, setAllCopied] = useState(false)
  const [showSuccess, setShowSuccess] = useState(false)
  const [saveAllErr, setSaveAllErr] = useState(false)
  const [showStaleCue, setShowStaleCue] = useState(false)
  // The topic the shown stories were generated for, and the one that just
  // failed -- a failed generation restores the previous result, so both are
  // named and the old story can't pass for the new topic's result.
  const [shownTopic, setShownTopic] = useState<string | null>(null)
  const [failedTopic, setFailedTopic] = useState<string | null>(null)
  const prevStoriesRef = useRef<StorySlide[]>([])
  const [selectedProduct, setSelectedProduct] = useState<PickedProduct | null>(null)
  const [uploadedImages, setUploadedImages] = useState<{ preview: string; base64: string }[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Bumped on every generate() call — lets an in-flight background-image
  // fetch from a superseded generation detect it's stale and no-op instead
  // of writing its result onto a newer, unrelated set of stories.
  const generationIdRef = useRef(0)

  // Vibe (including "Custom color", the 7th option) -- this component
  // never exposed a Vibe picker at all before now (the AI text-generation
  // route already accepted an optional `vibe` param, just nothing here
  // ever sent one), so this brings it to parity with CarouselBuilder
  // rather than only adding Custom color with nothing for it to sit
  // "alongside" the way the task describes.
  // Vibe is no longer a primary picker -- the generate route's LLM is
  // effectively vibe-blind for actual story content (two vibes produce
  // byte-identical text), so it now picks its own vibe as part of the same
  // JSON response (suggested_vibe). Kept as state + surfaced only inside
  // the "Customize" disclosure below for anyone who wants to force one.
  // "hard_truth_checklist" is an 8th, Story-only option layered on top of
  // the shared Vibe union (not added to VibePicker.tsx's own Vibe type,
  // which is also reused by CarouselBuilder/AdMaker -- see the dedicated
  // button rendered alongside <VibePicker> below rather than inside it).
  const [vibe, setVibe] = useState<Vibe | "hard_truth_checklist" | undefined>()
  const [customColors, setCustomColors] = useState<string[]>([])
  const [showCustomize, setShowCustomize] = useState(false)
  // SocioPosts-authored (and possibly user-edited) visual scene prompt for
  // this sequence's hook/cta/body backgrounds -- shared across every slide
  // the same way vibe already is. Mirrors CarouselBuilder.tsx's identical
  // field exactly.
  const [visualPrompt, setVisualPrompt] = useState("")
  const promptWriter = usePromptWriter(setVisualPrompt)
  // The last background run's concept copy, for retrying failed frames.
  const conceptCopyRef = useRef<{ hook: string; caption?: string; improve?: string } | null>(null)
  // The user's own typed idea, captured ONCE the first time writeVisualPrompt
  // runs for this session -- kept stable and reused as rawInput on every
  // subsequent Rewrite instead of re-reading `visualPrompt` itself (which
  // by then holds the PREVIOUS AI-authored output). Mirrors
  // CarouselBuilder.tsx's identical fix exactly.
  const visualPromptSeedRef = useRef<string | null>(null)
  // Extends the hook/cta AI background to every reveal/buildup slide too.
  // On by default, but each one spends STORY_SLIDE_AI_BACKGROUND credits,
  // so the toggle stays visible and the extra cost is shown next to
  // Generate. Not used with Custom color or Hard Truth Checklist (no AI
  // photo at all). Mirrors CarouselBuilder.tsx's allSlidesAiBg exactly.
  const [allSlidesAiBg, setAllSlidesAiBg] = useState(true)
  const [bgProgress, setBgProgress] = useState<{ settled: number; total: number } | null>(null)
  const [bodyBgWarning, setBodyBgWarning] = useState<string | null>(null)
  // Slides whose background failed twice (first try + automatic retry) --
  // shown as "N of M backgrounds failed -- Retry". bgAttempted is M.
  const [failedBgSlides, setFailedBgSlides] = useState<number[]>([])
  // Why the failed backgrounds failed (the server's message), shown with the Retry.
  const [failedBgReason, setFailedBgReason] = useState<string | null>(null)
  const [bgAttempted, setBgAttempted] = useState(0)
  // Covers the WHOLE background-image step -- the always-on hook/cta
  // Promise.all AND (when allSlidesAiBg is on) the body-slide loop that
  // follows it -- so there's one continuous, hard-to-miss "still working"
  // indicator from the moment text generation finishes through the moment
  // every slide's background is actually ready. bodyBgProgress alone only
  // ever covered the opt-in body-slide loop; this fills the gap during the
  // hook/cta fetch that used to have no visible indicator at all. Never
  // set in Custom color mode (that branch of generate() skips this whole
  // async block entirely) -- explicitly reset at the top of every
  // generate() call so a stale true from an abandoned prior run can never
  // leak into a fresh one.
  const [imagesGenerating, setImagesGenerating] = useState(false)
  // reveal/buildup slides = storyCount minus hook and cta (only exist from
  // 3 slides up); hook + cta are charged too when a product is attached.
  const extraBgCredits =
    ((allSlidesAiBg && storyCount >= 3 ? storyCount - 2 : 0) + (selectedProduct ? Math.min(storyCount, 2) : 0)) * STORY_SLIDE_AI_BACKGROUND

  // The saved stories row id -- needed by the debounced autosave effect
  // below, so lifted into state instead of staying a local `const` inside
  // generate() the way it was before this fix.
  const [storyRowId, setStoryRowId] = useState<string | null>(null)
  // How this sequence compares with the brand's own rated stories (the
  // generate route's pattern_note) -- null when there isn't enough history.
  const [patternNote, setPatternNote] = useState<string | null>(null)
  const lastPersistedStoriesRef = useRef<string | null>(null)
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle")

  // Restore from sessionStorage -- confirmed live (2026-08-29), the exact
  // same bug found in CarouselBuilder.tsx's identical restore effect: this
  // dropped the saved stories row's own `id` entirely (never read from
  // `parsed`, never passed into setStoryRowId), even though the persist
  // effect right below now always writes it. A restored story sequence's
  // `storyRowId` therefore came back null after any reload/tab revisit,
  // and the debounced autosave effect's very first guard
  // (`if (!storyRowId || stories.length === 0) return`) means every edit
  // made afterward -- inline text, a preset color swap, the new per-slide
  // custom color -- looked like it saved (no error, no different UI) but
  // was quietly never persisted.
  useEffect(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY)
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as { id?: string | null; stories?: StorySlide[]; caption?: StoryCaption }
        if (parsed.stories && parsed.stories.length > 0) {
          setStories(parsed.stories)
          setStoryCaption(parsed.caption ?? null)
          setStoryRowId(parsed.id ?? null)
        }
      } catch {}
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId])

  // Persist to sessionStorage -- now includes the row id (see the restore
  // effect's comment above for why this half of the round trip matters
  // just as much as reading it back).
  useEffect(() => {
    if (stories.length > 0) {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ id: storyRowId, stories, caption: storyCaption }))
    }
  }, [stories, storyCaption, storyRowId, STORAGE_KEY])

  // Debounced autosave for slide edits made via updateSlide (inline text
  // edits, the existing preset color swap, and the new Custom color mode
  // alike) -- mirrors CarouselBuilder.tsx's identical fix for the same
  // underlying gap: this component's only PUT used to fire once, right
  // after the initial hook/cta background-image fetch, and any edit made
  // after that point was silently lost the moment the user navigated
  // away. See lastPersistedStoriesRef's declaration above for why this
  // doesn't also double-save right when the background-image PUT below
  // completes. 1.5s after the last edit, not on every keystroke.
  useEffect(() => {
    if (!storyRowId || stories.length === 0) return
    const serialized = JSON.stringify(stories)
    if (serialized === lastPersistedStoriesRef.current) return

    setAutosaveStatus("saving")
    const rowId = storyRowId
    const timer = setTimeout(() => {
      fetch(`/api/v1/brands/${brandId}/stories/${rowId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stories: JSON.parse(serialized) }),
      })
        .then((res) => {
          if (!res.ok) throw new Error("Save failed")
          lastPersistedStoriesRef.current = serialized
          setAutosaveStatus("saved")
          setTimeout(() => setAutosaveStatus((s) => (s === "saved" ? "idle" : s)), 2000)
        })
        .catch(() => setAutosaveStatus("error"))
    }, 1500)
    return () => clearTimeout(timer)
  }, [storyRowId, stories, brandId])

  function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    files.slice(0, 3 - uploadedImages.length).forEach((file) => {
      const reader = new FileReader()
      reader.onload = (ev) => {
        const base64 = ev.target?.result as string
        setUploadedImages((prev) => [...prev, { preview: base64, base64 }].slice(0, 3))
      }
      reader.readAsDataURL(file)
    })
    e.target.value = ""
  }

  function removeImage(idx: number) {
    setUploadedImages((prev) => prev.filter((_, i) => i !== idx))
  }

  function writeVisualPrompt() {
    // First write this session: capture whatever the user has typed right
    // now as the stable seed. Every later call (the Rewrite button, or this
    // same function re-firing from generate()'s gate below) reuses that
    // exact seed instead of the field's current (by-then AI-authored)
    // content -- see visualPromptSeedRef's own comment above.
    const isFirstWrite = promptWriter.stage === "idle"
    if (isFirstWrite) visualPromptSeedRef.current = visualPrompt.trim() || null

    setShowCustomize(true)
    promptWriter.write({
      flow: "story",
      brandId,
      product: selectedProduct ? { name: selectedProduct.name, description: selectedProduct.description } : undefined,
      rawInput: visualPromptSeedRef.current,
      isRewrite: !isFirstWrite,
      constraints: {
        styleLabel: vibe && vibe !== "custom_color" ? vibe : undefined,
        hasProductReference: !!selectedProduct,
      },
    })
  }

  // Runs AI backgrounds for the given slide indices of generation `genId`
  // (3 at a time, one automatic retry each, stops on running out of
  // credits) and writes each success onto its slide. Saved by the
  // debounced autosave effect above, like any other slide change. Returns
  // false if a newer generate() superseded this run.
  async function runStoryBackgrounds(genId: number, slides: StorySlide[], indices: number[], conceptCopy?: { hook: string; caption?: string; improve?: string }): Promise<boolean> {
    // A retry of failed frames reuses the run's copy (and Make it better's fix).
    if (conceptCopy) conceptCopyRef.current = conceptCopy
    const copy = conceptCopy ?? conceptCopyRef.current
    const isCurrent = () => generationIdRef.current === genId
    setImagesGenerating(true)
    setBgProgress({ settled: 0, total: indices.length })
    setBgAttempted(indices.length)
    setFailedBgSlides([])
    // Brand photos already on this sequence's frames -- never repeated.
    const usedPhotoIds = slides.map((s) => s.brand_photo_id).filter((id): id is string => !!id)
    const { succeeded, failed, outOfCredits, errors } = await runSlideBackgroundJobs(
      indices.map((i) => {
        const slide = slides[i]!
        const role = storyBgRole(slide)
        // hook/cta send the product photo whenever one is selected (as
        // before); body slides only on "reveal" -- PhoneStory never shows
        // the product on "buildup" slides.
        const usesProduct = role !== "body" || (slide.type === "reveal" && !!selectedProduct)
        // A catalogue brand photo picked for the frame is its product reference.
        const ref = slide.product_reference_url ?? null
        return {
          key: i,
          run: () => fetchSlideBackgroundResult(
            brandId,
            vibe,
            role,
            ref ?? (usesProduct ? (selectedProduct?.imageUrl ?? null) : undefined),
            // A frame with its own brief keeps its text region calm too --
            // its scene isn't the abstract centre-calm default.
            role !== "body" || usesProduct || slide.visual ? slide.text_position : undefined,
            visualPrompt,
            slide.visual,
            // The user's own typed scene text, never the AI-expanded prompt.
            slide.scene_direction ?? visualPromptSeedRef.current,
            selectedProduct?.id,
            usedPhotoIds,
            !!ref,
            slide.cta_subject ?? null,
            copy ? { ...copy, hook: (slide.big_words || slide.text || copy.hook).slice(0, 500) } : undefined
          ),
        }
      }),
      { onProgress: (settled, total) => { if (isCurrent()) setBgProgress({ settled, total }) }, isCancelled: () => !isCurrent() }
    )
    if (!isCurrent()) return false
    setBgProgress(null)
    setImagesGenerating(false)
    setFailedBgSlides([...failed].sort((x, y) => x - y))
    setFailedBgReason(errors.values().next().value ?? null)
    if (outOfCredits.length > 0) {
      setBodyBgWarning(`Ran out of credits — ${outOfCredits.length} slide background${outOfCredits.length === 1 ? "" : "s"} weren't generated and kept their flat color.`)
    }
    if (succeeded.size > 0) {
      // Then re-pick auto layouts now that each background's text_style is known.
      setStories((prev) => repickSequenceLayouts(prev.map((s, i) => {
        const bg = succeeded.get(i)
        return bg ? { ...s, background_image_url: bg.url, background_image_provider: bg.provider, brand_photo_id: bg.photo_id ?? null, text_style: bg.text_style ?? null } : s
      }), {
        format: "story", brand: { vibe: brand?.vibe }, headingFont: prev[0]?.font_id ?? DEFAULT_FONT_ID,
        toPick: (st) => ({ role: st.type, visualKind: st.visual?.kind ?? null, textStyle: st.background_image_url ? st.text_style ?? null : null }),
      }))
    }
    return true
  }

  // "Retry" on the "N of M backgrounds failed" note -- regenerates only
  // those slides. Each failed attempt was refunded server-side.
  function retryFailedBackgrounds() {
    if (stories.length === 0 || failedBgSlides.length === 0 || imagesGenerating) return
    setBodyBgWarning(null)
    void runStoryBackgrounds(generationIdRef.current, stories, failedBgSlides)
  }

  // `improve`: "Make it better" -- the critic's fix on the last version (a click passes an event, ignored).
  async function generate(improve?: unknown) {
    const improveFix = typeof improve === "string" ? improve : undefined
    if (!topic.trim()) { setError("Please enter a topic for your story sequence."); return }
    // "custom_color" is a client-only rendering mode that skips AI image
    // generation entirely, so there's nothing for SocioPosts to author a
    // visual prompt for in that mode -- the write-then-confirm gate below
    // only applies otherwise. Declared before the write gate (unlike the
    // rest of this function's setup) so a real vibe's first "Generate
    // stories" click authors the prompt and pauses for review/edit before
    // the actual text+image generation call fires below, mirroring
    // CarouselBuilder.tsx's identical gate exactly.
    const isCustomColorMode = vibe === "custom_color"
    // Hard Truth Checklist has no photo on any slide -- there's nothing
    // for SocioPosts to author a visual scene prompt for, same reasoning
    // as Custom color, just for a different reason (no AI image at all
    // for this vibe, vs. Custom color's "instant flat color, no AI ever").
    const isHardTruthChecklistMode = vibe === "hard_truth_checklist"
    if (!isCustomColorMode && !isHardTruthChecklistMode) {
      if (promptWriter.stage === "writing") return
      if (promptWriter.stage === "idle" || !visualPrompt.trim()) {
        writeVisualPrompt()
        return
      }
    }
    const hadPrevStories = stories.length > 0
    prevStoriesRef.current = stories
    const genId = ++generationIdRef.current
    setLoading(true)
    setError("")
    setApiError(null)
    setShowStaleCue(false)
    setStories([])
    setStoryCaption(null)
    setShowCaptionEditor(false)
    setStoryRowId(null)
    setPatternNote(null)
    setImagesGenerating(false)
    setBgProgress(null)
    setBodyBgWarning(null)
    setFailedBgSlides([])
    try {
      const res = await fetch("/api/v1/ai/stories/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandId,
          topic: topic.trim(),
          storyCount,
          hasUserImages: uploadedImages.length > 0,
          imageDescriptions: uploadedImages.map((_, i) => `User provided image ${i + 1}`),
          vibe: isCustomColorMode ? undefined : vibe,
          // Real photos first: the route puts one of the brand's own photos
          // on every frame it can; the rest get AI backgrounds below.
          productId: selectedProduct?.id,
          brandPhotos: !isCustomColorMode,
          ...(improveFix ? { improve: improveFix } : {}),
        }),
      })
      const json = await readJsonResponse(res) as { data?: { id?: string | null; stories: StorySlide[]; caption?: StoryCaption; story_plan?: StoryPlan; pattern_note?: string | null }; error?: { code?: string; message?: string } }
      if (!res.ok || !json.data?.stories) {
        if (isApiError(json)) throw new ApiResponseError(json.error.code, json.error.message)
        throw new Error(json.error?.message ?? "Generation failed")
      }
      const savedStories = json.data.stories
      setShownTopic(topic.trim())
      setFailedTopic(null)
      const rowId = json.data.id ?? null
      setStories(savedStories)
      setStoryRowId(rowId)
      setPatternNote(json.data.pattern_note ?? null)
      // Already persisted -- the generate route's own insert wrote these
      // exact stories -- so the autosave effect above doesn't immediately
      // re-PUT the same data the instant this render commits.
      lastPersistedStoriesRef.current = JSON.stringify(savedStories)
      setStoryCaption(json.data.caption ?? null)

      if (isCustomColorMode) {
        // Custom color has no image step at all -- text+color is the whole
        // generation, so success shows immediately, same as before this
        // fix (only the AI-background branch below needed to wait longer).
        setShowSuccess(true)
        setTimeout(() => setShowSuccess(false), 4000)

        // The whole point of Custom color is an instant, zero-AI-cost
        // background -- applied uniformly to every slide (hook, reveal,
        // buildup, and cta alike), not just hook/cta the way AI
        // backgrounds are scoped. Deliberately does NOT update
        // lastPersistedStoriesRef: these colors were never sent to
        // /api/v1/ai/stories/generate, so the debounced autosave effect
        // above needs to see this as a real, unsaved change and persist
        // it on its own -- no separate PUT needed here.
        const coloredStories = savedStories.map((s) => ({ ...s, custom_background_colors: customColors }))
        if (generationIdRef.current === genId) setStories(coloredStories)
      } else if (isHardTruthChecklistMode) {
        // No photo on any slide for this vibe either -- the flat cream
        // background is already applied server-side (VIBE_TO_STORY_BACKGROUND
        // in the generate route), so -- same as Custom color -- there's no
        // separate image step to wait for and success shows immediately.
        // This is the actual credit savings, not just a UI choice: unlike
        // every other vibe, generate() never calls fetchSlideBackground/
        // fetchSlideBackgroundResult (and therefore never reaches the image
        // provider, or charges STORY_SLIDE_AI_BACKGROUND for body slides) for
        // this vibe at all.
        setShowSuccess(true)
        setTimeout(() => setShowSuccess(false), 4000)
      } else {
        // Best-effort AI backgrounds, fired after text succeeds so a slow or
        // failed image call never blocks story generation itself. Hook and
        // cta go first (always on), then reveal/buildup when "AI background
        // for every slide" is on. "✓ generated and saved" waits for the
        // whole image step.
        // Frames that already carry one of the brand's own photos (assigned
        // by the generate route) need nothing generated.
        const indices = savedStories.map((_, i) => i).filter((i) => !savedStories[i]!.background_image_url)
        const hookAndCta = indices.filter((i) => storyBgRole(savedStories[i]!) !== "body")
        const middle = allSlidesAiBg ? indices.filter((i) => storyBgRole(savedStories[i]!) === "body") : []
        // Frames with a catalogue photo always get their scene made.
        const withRef = indices.filter((i) => savedStories[i]!.product_reference_url && !hookAndCta.includes(i) && !middle.includes(i))
        // Each frame's idea comes from its own copy, with the caption (and "Make it better"'s fix).
        const hookCopy = { hook: (savedStories[0]?.big_words || savedStories[0]?.text || topic).slice(0, 500), caption: (json.data.caption?.caption_text ?? "").slice(0, 5000), improve: improveFix?.slice(0, 500) }
        void runStoryBackgrounds(genId, savedStories, [...hookAndCta, ...middle, ...withRef], hookCopy).then((finished) => {
          if (!finished) return
          setShowSuccess(true)
          setTimeout(() => setShowSuccess(false), 4000)
        })
      }
    } catch (e) {
      setApiError(e)
      setFailedTopic(topic.trim())
      if (hadPrevStories && prevStoriesRef.current.length > 0) {
        setStories(prevStoriesRef.current)
        setShowStaleCue(true)
      }
    } finally {
      setLoading(false)
    }
  }

  // Backs both the inline text edit (contentEditable onBlur) and the color
  // swatch picker in PhoneStory — always a local state update, never a new
  // generation call. Round-trips through the existing sessionStorage
  // persistence effect above for free, same as any other stories change.
  function updateSlide(index: number, updates: Partial<StorySlide>) {
    setStories((prev) => {
      if (!prev[index]) return prev
      const next = [...prev]
      next[index] = { ...next[index]!, ...updates }
      return next
    })
  }

  function copyAllText() {
    const text = stories.map((s, i) => `Story ${i + 1} (${s.type}):\n${s.text}\n${s.subtext}`).join("\n\n---\n\n")
    navigator.clipboard.writeText(text)
    setAllCopied(true)
    setTimeout(() => setAllCopied(false), 1800)
  }

  function downloadAllText() {
    const lines = stories.map((s, i) =>
      `Story ${i + 1}: ${s.type.toUpperCase()}\n${"─".repeat(30)}\nMain text: ${s.text}\nSubtext: ${s.subtext}${s.has_poll && s.poll_options ? `\nPoll: ${s.poll_options.join(" | ")}` : ""}\n`
    )
    const blob = new Blob([lines.join("\n")], { type: "text/plain" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a"); a.href = url; a.download = `story-sequence.txt`; a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-5">
        {/* ─ LEFT PANEL: Settings — full width on mobile, 2/5 on desktop ── */}
        <div className="space-y-5 lg:col-span-2">
          <div className="rounded-xl border bg-card p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold">Create a story sequence</h3>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">What&apos;s the story about?</label>
              {/* Quick chips */}
              <div className="flex flex-wrap gap-1.5 mb-2">
                {QUICK_TOPICS.map((t) => (
                  <button key={t} type="button" onClick={() => { setTopic(t); setError("") }}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${topic === t ? "border-violet-500 bg-violet-50 text-violet-700" : "border-border hover:border-violet-300 text-muted-foreground"}`}>
                    {t}
                  </button>
                ))}
              </div>
              <textarea
                rows={2}
                value={topic}
                onChange={(e) => { setTopic(e.target.value); setError("") }}
                placeholder="Or describe your own story topic…"
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring resize-none"
              />
              {error && (
                <div className="flex items-center gap-1.5 text-xs text-destructive">
                  <AlertCircle className="h-3.5 w-3.5" /> {error}
                </div>
              )}
              <TopicSuggestButton
                brandId={brandId}
                contentType="story"
                currentInput={topic}
                onSelectTopic={(t) => { setTopic(t); setError("") }}
              />
            </div>

            {/* Product image */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Product image (optional)</label>
              <ProductPicker
                brandId={brandId}
                selected={selectedProduct}
                onSelect={setSelectedProduct}
                label="Select product image (shown on reveal/CTA slides)"
              />
            </div>

            {/* Image upload zone */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Add your photos (optional, max 3)</label>
              <div className="flex items-center gap-2 flex-wrap">
                {uploadedImages.map((img, i) => (
                  <div key={i} className="relative h-16 w-16 rounded-lg overflow-hidden border shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.preview} alt="" className="h-full w-full object-cover" />
                    <button
                      type="button"
                      onClick={() => removeImage(i)}
                      className="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-black/60 flex items-center justify-center"
                    >
                      <X className="h-2.5 w-2.5 text-white" />
                    </button>
                  </div>
                ))}
                {uploadedImages.length < 3 && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-16 w-16 rounded-lg border-2 border-dashed flex items-center justify-center hover:border-violet-400 transition-colors shrink-0"
                  >
                    <Upload className="h-5 w-5 text-muted-foreground" />
                  </button>
                )}
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleImageUpload}
              />
              <p className="text-[11px] text-muted-foreground">Images will appear on &quot;reveal&quot; and &quot;cta&quot; slides (or the only slide, if just one)</p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">Number of stories</label>
              <div className="flex items-center gap-3">
                <button type="button" onClick={() => setStoryCount((n) => Math.max(1, n - 1))}
                  disabled={storyCount <= 1}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border-2 border-border transition-all hover:border-violet-300 disabled:opacity-40 disabled:cursor-not-allowed">
                  <Minus className="h-4 w-4" />
                </button>
                <span className="w-8 text-center text-sm font-semibold">{storyCount}</span>
                <button type="button" onClick={() => setStoryCount((n) => Math.min(10, n + 1))}
                  disabled={storyCount >= 10}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border-2 border-border transition-all hover:border-violet-300 disabled:opacity-40 disabled:cursor-not-allowed">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Vibe used to be a primary picker; the generate route's LLM
                ignores it for actual content, so it now picks its own vibe
                (suggested_vibe in the same JSON). This is just a manual
                override for anyone who wants to force one. */}
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setShowCustomize((v) => !v)}
                className="text-xs font-medium text-violet-600 hover:text-violet-700"
              >
                {showCustomize ? "Hide options" : "Customize (optional)"}
              </button>
              {showCustomize && (
                <div className="space-y-3 pt-1">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Vibe</label>
                    <VibePicker
                      selected={vibe === "hard_truth_checklist" ? undefined : vibe}
                      onSelect={setVibe}
                      compact
                      customColors={customColors}
                      onCustomColorsChange={setCustomColors}
                    />
                    {/* 8th option, Story-only -- deliberately NOT added to
                        VibePicker.tsx's own Vibe type/VIBES list, since that
                        shared component is also reused by CarouselBuilder.tsx
                        and AdMaker.tsx, which shouldn't gain this option too.
                        No AI photo on any slide when selected -- see
                        generate()'s own isHardTruthChecklistMode branch and
                        lib/image/story-compositor.ts's checklist-aware
                        rendering. */}
                    <button
                      type="button"
                      onClick={() => setVibe("hard_truth_checklist")}
                      className={`relative w-full rounded-xl border-2 p-3 text-left transition-all duration-150 hover:scale-[1.01] ${
                        vibe === "hard_truth_checklist" ? "border-violet-500 bg-violet-50 dark:bg-violet-950/30" : "border-border bg-card hover:border-violet-300"
                      }`}
                    >
                      {vibe === "hard_truth_checklist" && (
                        <div className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-violet-500">
                          <Check className="h-3 w-3 text-white" />
                        </div>
                      )}
                      <ListChecks className="mb-1.5 h-5 w-5" />
                      <p className="text-sm font-semibold leading-tight">Hard Truth Checklist</p>
                      <p className="mt-0.5 text-xs text-muted-foreground leading-snug">Contrarian hook, a wrong-way vs. right-way list, no photo</p>
                    </button>
                  </div>
                  {vibe && vibe !== "custom_color" && vibe !== "hard_truth_checklist" && (
                    <PromptWriterField
                      label="Visual scene (optional)"
                      prompt={visualPrompt}
                      onChange={setVisualPrompt}
                      stage={promptWriter.stage}
                      error={promptWriter.error}
                      onRewrite={writeVisualPrompt}
                      placeholder="Describe a background scene -- used only for frames that have no visual brief of its own (what you type here still guides every frame's look). Leave blank to let SocioPosts write one"
                    />
                  )}
                </div>
              )}
            </div>

            {/* Optional per-sequence upgrade: AI photo backgrounds for every
                reveal/buildup slide, not just the hook/cta that already get
                one. On by default and shown whenever AI backgrounds run at
                all -- including when no vibe is picked (the model picks one)
                -- so the user can always see and switch off what they're
                paying for. Hidden for Custom color / Hard Truth Checklist
                (no AI photo). Mirrors CarouselBuilder.tsx's toggle. */}
            {vibe !== "custom_color" && vibe !== "hard_truth_checklist" && (
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors hover:bg-secondary/40">
                <input
                  type="checkbox"
                  checked={allSlidesAiBg}
                  onChange={(e) => setAllSlidesAiBg(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-input"
                />
                <div>
                  <p className="font-medium">AI background for every slide</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Generates a real photo background for each reveal/buildup slide too, not just the opening and closing slide —{" "}
                    {STORY_SLIDE_AI_BACKGROUND} credits per slide, charged only for slides that actually generate one.
                  </p>
                </div>
              </label>
            )}

            <GenerationWarning isPending={loading} />
            {/* Total cost before clicking -- same rule as Carousel: one
                background per reveal/buildup slide when the toggle is on,
                plus hook/cta when a product photo is attached. "Up to"
                because failed backgrounds are refunded. */}
            {vibe !== "custom_color" && vibe !== "hard_truth_checklist" && extraBgCredits > 0 && (
              <p className="text-center text-xs text-muted-foreground">
                {STORY_CREDIT_COST} credits + up to {extraBgCredits} for AI slide backgrounds
              </p>
            )}
            <button onClick={generate} disabled={loading || promptWriter.stage === "writing"}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-violet-600 to-indigo-600 py-3 text-sm font-semibold text-white shadow-md transition hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60">
              {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Generating stories…</> : promptWriter.stage === "writing" ? <><Loader2 className="h-4 w-4 animate-spin" /> Writing your visual prompt…</> : "✨ Generate stories"}
            </button>

            {!!apiError && <UsageLimitBanner error={apiError} onRetry={generate} />}
            {showStaleCue && stories.length > 0 && (
              <p className="text-xs text-amber-700">
                {failedTopic ? <>Nothing was generated for &ldquo;{failedTopic}&rdquo;. </> : null}
                The stories below are your previous result{shownTopic ? <>, for &ldquo;{shownTopic}&rdquo;</> : null} — not this topic.
              </p>
            )}
          </div>
        </div>

        {/* ─ RIGHT PANEL: Story preview ─────────────────────────────── */}
        <div className="space-y-4 lg:col-span-3">
          {stories.length === 0 && !loading && (
            <div className="flex h-80 flex-col items-center justify-center rounded-xl border-2 border-dashed text-center p-8 gap-3">
              <span className="text-4xl">📱</span>
              <p className="text-sm font-medium text-muted-foreground">Your story preview will appear here</p>
              <p className="text-xs text-muted-foreground">Enter a topic and click Generate</p>
            </div>
          )}

          {/* Loading */}
          {loading && (
            <div className="flex flex-col items-center justify-center py-12 gap-3 rounded-xl border bg-card">
              <Loader2 className="h-8 w-8 animate-spin text-violet-500" />
              <p className="text-sm font-medium">Writing your {storyCount}-part story sequence…</p>
            </div>
          )}

          {/* Success banner */}
          {showSuccess && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-3 animate-in fade-in duration-300">
              <div className="flex items-center gap-2 text-green-700">
                <Check className="h-4 w-4 shrink-0" />
                <span className="text-sm font-medium">✓ Story sequence generated and saved to My Content · {STORY_CREDIT_COST} credits used</span>
              </div>
              <Link
                href={`/brands/${brandId}/library?tab=stories`}
                className="text-xs font-medium text-green-700 underline underline-offset-2 hover:text-green-900 shrink-0"
              >
                View in My Content →
              </Link>
            </div>
          )}

          {/* Covers the whole background-image step -- the always-on hook/cta
              fetch (no per-item progress to show, just "in progress") and,
              once that hands off to it, the opt-in body-slide loop's own
              X-of-Y progress -- so there's continuous visible feedback with no
              gap between "text is ready" and "every slide's image is ready,"
              which is also exactly when the success banner below now waits to
              appear. */}
          {imagesGenerating && (
            <div className="flex items-center gap-2 rounded-lg border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-700">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              {bgProgress && bgProgress.total > 0
                ? `Generating slide backgrounds… ${bgProgress.settled} of ${bgProgress.total} done`
                : "Generating story backgrounds…"}
            </div>
          )}

          {failedBgSlides.length > 0 && !imagesGenerating && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  {failedBgSlides.length} of {bgAttempted} AI background{bgAttempted === 1 ? "" : "s"} failed (slide{failedBgSlides.length === 1 ? "" : "s"} {failedBgSlides.map((i) => i + 1).join(", ")}){failedBgReason ? `: ${failedBgReason}` : "."} Those slides aren&apos;t finished yet — retry to generate them. No credits were used for them.
                </span>
              </div>
              <button
                type="button"
                onClick={retryFailedBackgrounds}
                className="flex shrink-0 items-center gap-1 rounded-full border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </button>
            </div>
          )}

          {bodyBgWarning && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              {bodyBgWarning}
            </div>
          )}

          {/* Non-blocking: the export keeps every word at a smaller size.
              Same layout math as the compositor (lib/design/slide-text-layout.ts). */}
          {overflowStories.length > 0 && !loading && (
            <p className="text-xs text-amber-700">
              {overflowStories.length === 1 ? `Slide ${overflowStories[0]! + 1} text is long` : `Slides ${overflowStories.map((i) => i + 1).join(", ")} have long text`} — consider shortening.
            </p>
          )}

          {/* Story previews */}
          {stories.length > 0 && !loading && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <p className="text-sm font-semibold">{stories.length} stories ready</p>
                  {/* Subtle, not a toast -- edits (inline text, color swap,
                   * Custom color) autosave 1.5s after the last change. */}
                  {autosaveStatus === "saving" && <span className="text-xs text-muted-foreground">Saving…</span>}
                  {autosaveStatus === "saved" && <span className="text-xs text-green-600">✓ Saved</span>}
                  {autosaveStatus === "error" && <span className="text-xs text-destructive">Couldn&apos;t save — check your connection</span>}
                </div>
                <div className="flex gap-2">
                  <button onClick={copyAllText}
                    className="flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium hover:bg-secondary">
                    {allCopied ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy all
                  </button>
                  <button onClick={async () => {
                    setSaveAllErr(false)
                    const exportSlides = stories.map((s, i) => toExportSlide(s, selectedProduct?.imageUrl ?? uploadedImages[i]?.preview, palette, brandMark))
                    const ok = await downloadStorySlidesAsImages(exportSlides, "story-sequence")
                    if (!ok) setSaveAllErr(true)
                  }}
                    className="flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium hover:bg-secondary">
                    <Image className="h-3.5 w-3.5" /> Save all as PNG
                  </button>
                  {saveAllErr && <p className="text-[10px] text-destructive">Some downloads failed</p>}
                  <button onClick={downloadAllText}
                    className="flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium hover:bg-secondary">
                    <Download className="h-3.5 w-3.5" /> Text file
                  </button>
                  <button onClick={generate} disabled={loading}
                    className="flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-100">
                    <RefreshCw className="h-3.5 w-3.5" /> Regenerate
                  </button>
                </div>
              </div>

              {/* Horizontal scroll of phone frames */}
              <div className="flex gap-6 overflow-x-auto pb-4">
                {stories.map((story, i) => (story.frame ? (
                  <StoryFrameCard
                    key={i}
                    story={story as StorySlide & { frame: StoryFrame }}
                    index={i}
                    previewUrl={frameKeys[i] ? framePreviews[frameKeys[i]!] ?? null : null}
                    palette={palette}
                    mark={brandMark}
                    backgroundFailed={failedBgSlides.includes(i) && !imagesGenerating}
                    onRetryBackground={retryFailedBackgrounds}
                    onUpdateSlide={(updates) => updateSlide(i, updates)}
                  />
                ) : (
                  <PhoneStory
                    key={i}
                    story={story}
                    index={i}
                    total={stories.length}
                    uploadedImage={selectedProduct?.imageUrl ?? uploadedImages[i]?.preview}
                    brandColors={brandTextColorPresets}
                    palette={palette}
                    backgroundFailed={failedBgSlides.includes(i) && !imagesGenerating}
                    onRetryBackground={retryFailedBackgrounds}
                    onUpdateSlide={(updates) => updateSlide(i, updates)}
                    stepNumber={storySteps[i] ?? null}
                    onApplyLayoutToAll={(layout) => setStories((prev) => prev.map((st) => (st.text_layout ? { ...st, text_layout: layout, text_layout_source: "user" as const } : st)))}
                  />
                )))}
              </div>

              {storyCaption && (
                <div className="rounded-lg border bg-card p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Caption</p>
                    <button
                      onClick={() => setShowCaptionEditor((v) => !v)}
                      className="text-xs font-medium text-violet-600 hover:underline"
                    >
                      {showCaptionEditor ? "Hide editor" : "✏️ Edit caption"}
                    </button>
                  </div>
                  {showCaptionEditor ? (
                    <textarea
                      value={storyCaption.caption_text}
                      onChange={(e) => setStoryCaption({ ...storyCaption, caption_text: e.target.value })}
                      rows={5}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm resize-y"
                    />
                  ) : (
                    <p className="text-sm whitespace-pre-wrap text-foreground">{storyCaption.caption_text}</p>
                  )}
                  {storyCaption.hashtags.length > 0 && (
                    <p className="text-xs text-primary">{storyCaption.hashtags.map((h) => `#${h.replace(/^#/, "")}`).join(" ")}</p>
                  )}
                </div>
              )}

              {patternNote && (
                <p className="rounded-md bg-violet-50 px-2.5 py-1.5 text-xs text-violet-700 dark:bg-violet-950/40 dark:text-violet-200">{patternNote}</p>
              )}

              {/* The critic, on the opening frame as rendered plus the caption. */}
              {stories[0]?.frame && (
                <CriticPanel
                  brandId={brandId}
                  resultKey={storyRowId}
                  imageUrl={imagesGenerating || !frameKeys[0] ? null : framePreviews[frameKeys[0]] ?? null}
                  caption={storyCaption?.caption_text ?? ""}
                  hook={stories[0]?.big_words ?? stories[0]?.text ?? ""}
                  format="story"
                  contentType="story"
                  contentId={storyRowId}
                  textLayout={stories[0]?.text_layout ?? null}
                  onImprove={(fix) => void generate(fix)}
                  improving={loading}
                />
              )}

              <ScheduleAction
                brandId={brandId}
                sourceIds={{ storyId: storyRowId }}
                storySlides={stories.map((s, i) => toExportSlide(s, selectedProduct?.imageUrl ?? uploadedImages[i]?.preview, palette, brandMark))}
                contentFormat="story"
                itemLabel="story"
                caption={storyCaption?.caption_text || stories[0]?.text || ""}
                hashtags={storyCaption?.hashtags ?? []}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
