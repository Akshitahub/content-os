"use client"

import { useState, useRef, useCallback, useEffect } from "react"
import {
  Upload, Check, Loader2, Download, RefreshCw, ChevronRight, AlertCircle, X, CalendarClock,
  Sun, Moon, Gem, Table, Leaf, Palmtree, Building2, Coffee, Flame, TreePine, PartyPopper, Wand2, Copy,
} from "lucide-react"
import { useBrand } from "@/hooks/useBrand"
import { resolveBrandPalette, styleTintCss, type BrandPalette } from "@/lib/design/color-themes"
import { GenerationWarning } from "@/components/shared/GenerationWarning"
import { UsageLimitBanner } from "@/components/generate/UsageLimitBanner"
import { isApiError } from "@/types/api"
import { ApiResponseError } from "@/hooks/useGeneration"
import { ScheduleAction } from "@/components/shared/ScheduleAction"
import { AD_MAKER as AD_MAKER_CREDIT_COST } from "@/lib/usage/credit-costs"
import { usePromptWriter } from "@/hooks/usePromptWriter"
import { PromptWriterField } from "@/components/generate/PromptWriterField"
import type { ProductRow } from "@/types/database"
import type { AdVariant } from "@/types/app"
import { readJsonResponse } from "@/lib/utils/read-json-response"
import { PREVIEW_FONT_CLASS, PREVIEW_FONT_FAMILY } from "@/lib/design/preview-fonts"
import { FONT_FAMILY_NAME, resolveFonts, type FontId } from "@/lib/design/fonts"
import { TEXT_STYLE_PALETTE, backingRgba, scrimRgba, type TextStyle } from "@/lib/design/text-style"
import { singleImagePlan, type TextLayoutFields, type TextLayoutId } from "@/lib/design/text-layouts"
import { drawLayoutPrims } from "@/lib/design/text-layout-render"
import { loadLayoutFonts, previewFamilies } from "@/lib/design/preview-fonts"
import { TextLayoutPicker } from "@/components/shared/TextLayoutPicker"

// ─── Scene definitions ─────────────────────────────────────────────────────

const SCENES = [
  { id: "white_studio",   Icon: Sun,         name: "White Studio",    desc: "Clean, professional, premium" },
  { id: "dark_studio",    Icon: Moon,        name: "Dark Studio",     desc: "Moody, luxury, dramatic" },
  { id: "marble_surface", Icon: Gem,         name: "Marble Surface",  desc: "Elegant, minimal, classy" },
  { id: "wooden_table",   Icon: Table,       name: "Wooden Table",    desc: "Warm, natural, cozy" },
  { id: "nature_green",   Icon: Leaf,        name: "Nature & Green",  desc: "Fresh, organic, outdoor" },
  { id: "beach_summer",   Icon: Palmtree,    name: "Beach & Summer",  desc: "Fun, bright, seasonal" },
  { id: "urban_street",   Icon: Building2,   name: "Urban Street",    desc: "Trendy, bold, editorial" },
  { id: "cozy_cafe",      Icon: Coffee,      name: "Cozy Cafe",       desc: "Warm, aesthetic, relatable" },
  { id: "diwali_glow",    Icon: Flame,       name: "Diwali Glow",     desc: "Festive, golden, celebration" },
  { id: "christmas",      Icon: TreePine,    name: "Christmas",       desc: "Warm, gifting, holiday" },
  { id: "party_fun",      Icon: PartyPopper, name: "Party & Fun",     desc: "Energetic, colorful, exciting" },
  { id: "custom",         Icon: Wand2,       name: "Custom Scene",    desc: "Describe your own" },
]

const LOADING_MSGS = [
  "Generating your scene… 🎨",
  "Placing your product… 📸",
  "Adding finishing touches… ✨",
  "Almost ready… 🚀",
]

// ─── Canvas compositing ────────────────────────────────────────────────────

type ImageFormat = "square" | "portrait" | "story"
// "auto" = the variation's text_style (computed server-side from its image);
// an explicit White/Dark/Violet pick wins over it.
type TextColor = "auto" | "white" | "dark" | "violet"
type TextPosition = "top" | "center" | "bottom"

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`Failed to load: ${src.slice(0, 60)}`))
    img.src = src
  })
}

interface AdVariation extends TextLayoutFields {
  url: string
  provider: string
  /** text_style per text position (lib/design/text-style.ts); absent on an older response. */
  text_styles?: Partial<Record<TextPosition, TextStyle | null>> | null
  text_style?: TextStyle | null
}

// texts[i] is variation i's on-image text (the user's typed headline, or
// that variation's own strategy headline).
// The text scrim: deep-tinted (base-tinted under dark text) with a palette, else black / white.
function adScrim(style: TextStyle | null, palette: BrandPalette | null): string {
  if (palette) return styleTintCss(palette, style?.text_color ?? "light", style ? style.scrim_opacity : 0.2)
  return style ? scrimRgba(style) : "rgba(0,0,0,0.2)"
}

async function compositeAd(
  variations: AdVariation[],
  texts: string[],
  showText: boolean,
  textPosition: TextPosition,
  textColor: TextColor,
  format: ImageFormat,
  brandName: string,
  instagramHandle: string,
  /** The brand's typography (route's typography) -- system sans when absent. */
  fonts?: { heading: FontId; body: FontId },
  /** Layout extras: the brief's real offer (offer_badge), the brand colour and
   * the brand's 4-role palette (deep-tinted scrims, pop accents). */
  layoutExtras: { offer?: string | null; brandColor?: string | null; palette?: BrandPalette | null } = {}
): Promise<string[]> {
  const fontFamily = fonts ? PREVIEW_FONT_FAMILY[fonts.heading]?.family : undefined
  const sizes: Record<ImageFormat, { w: number; h: number }> = {
    square: { w: 1080, h: 1080 },
    portrait: { w: 1080, h: 1350 },
    story: { w: 1080, h: 1920 },
  }
  const { w, h } = sizes[format]
  const results: string[] = []
  const family = fontFamily ?? "-apple-system, BlinkMacSystemFont, sans-serif"
  // next/font registers the face but only downloads it once something uses
  // it -- load it before drawing so the canvas doesn't fall back.
  if (fontFamily) await document.fonts.load(`800 48px ${fontFamily}`).catch(() => undefined)

  // Each entry is now a distinct server-generated (Storage-hosted)
  // background -- one real image-provider call per variation, run concurrently
  // server-side (see .../ad-maker/generate/route.ts), instead of the old
  // per-variation client-side Pollinations fetch with its own bespoke
  // retry loop.
  for (const [vi, variation] of variations.entries()) {
    const hookText = texts[vi] ?? ""
    const canvas = document.createElement("canvas")
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")!

    const bg = await loadImage(variation.url)
    ctx.drawImage(bg, 0, 0, w, h)

    // Auto: this variation's measured text_style at the chosen position.
    // Without one (older response, or an explicit color) the old light scrim.
    const style = textColor === "auto" ? (variation.text_styles?.[textPosition] ?? variation.text_style ?? null) : null
    const handle = instagramHandle ? `@${instagramHandle.replace("@", "")}` : brandName

    // Content-matched layout (lib/design/text-layouts.ts): the shared plan
    // replaces the fixed text block below; the handle line stays.
    if (showText && hookText && variation.text_layout) {
      const layoutFonts = fonts ?? { heading: "inter" as FontId, body: "inter" as FontId }
      await loadLayoutFonts(layoutFonts)
      const explicit: Record<Exclude<TextColor, "auto">, string> = { white: "#ffffff", dark: "#111111", violet: "#818cf8" }
      const plan = singleImagePlan({
        text_layout: variation.text_layout, kicker: variation.kicker, highlight: variation.highlight, offer: layoutExtras.offer,
        headline: hookText, fonts: layoutFonts, textStyle: style, brandColor: layoutExtras.brandColor ?? null, palette: layoutExtras.palette ?? null, position: textPosition,
        textColorOverride: textColor === "auto" ? null : explicit[textColor],
        // Clear of the handle line on the bottom safe edge.
        reserveBottom: h * 0.04,
      }, w, h)
      if (plan.fullScrim) {
        ctx.fillStyle = adScrim(style, layoutExtras.palette ?? null)
        ctx.fillRect(0, 0, w, h)
      }
      drawLayoutPrims(ctx, plan.prims, previewFamilies(layoutFonts))
      drawHandle(ctx, handle, w, h)
      results.push(canvas.toDataURL("image/png", 0.95))
      continue
    }

    if (showText && hookText) {
      ctx.fillStyle = adScrim(style, layoutExtras.palette ?? null)
      ctx.fillRect(0, 0, w, h)
    }

    // The provider already has the product realistically placed in the photo
    // itself (see ad-maker-background.ts's reference-image path -- AdMaker
    // always has a real product photo by this step), so there's no
    // client-side cutout to paste back on top here.
    const py = h - (h * 0.1)

    if (showText && hookText) {
      const colors: Record<Exclude<TextColor, "auto">, string> = { white: "#ffffff", dark: "#111111", violet: "#818cf8" }
      const fill = style ? TEXT_STYLE_PALETTE[style.text_color].text : colors[textColor === "auto" ? "white" : textColor]
      const lightText = style ? style.text_color === "light" : textColor !== "dark"

      const fontSize = w * 0.052
      ctx.font = `800 ${fontSize}px ${family}`
      ctx.textAlign = "center"

      const maxTextWidth = w * 0.82
      const words = hookText.split(" ")
      const lines: string[] = []
      let line = ""
      for (const word of words) {
        const test = line + (line ? " " : "") + word
        if (ctx.measureText(test).width > maxTextWidth && line) {
          lines.push(line)
          line = word
        } else {
          line = test
        }
      }
      lines.push(line)

      const lineH = fontSize * 1.25
      const totalH = lines.length * lineH
      // "top" and "bottom" are edge-anchored (their Y shouldn't shift with
      // line count, only "center" needs totalH) -- but the anchor itself
      // must scale with canvas HEIGHT, not just fontSize (which only
      // tracks width). Previously fontSize*2.5 depended only on w, so on
      // the "story" format (1080x1920, the tallest option) top text landed
      // proportionally far closer to the edge than on square/portrait --
      // and inside the real safe-zone Instagram's own Stories UI reserves
      // for the profile/username overlay when this is actually posted as a
      // Story (same ~250/1920 margin StorySequence.tsx's own safe-zone
      // constant is based on). Square/portrait feed posts have no such
      // overlay, so they only need a modest aesthetic top margin.
      const topSafeZone = format === "story" ? h * (250 / 1920) : h * 0.08
      // Was a fixed 48px -- scales with h like every other measurement in
      // this function (h * 0.1 for the product's own bottom margin above).
      const bottomGap = h * 0.045
      const startY = textPosition === "top"
        ? topSafeZone + fontSize * 0.8
        : textPosition === "center"
        ? (h / 2) - (totalH / 2)
        : py - totalH - bottomGap

      // Soft panel behind the lines when the region is busy (text_style.needs_backing).
      if (style?.needs_backing) {
        const widest = Math.max(...lines.map((l) => ctx.measureText(l).width))
        const pad = fontSize * 0.6
        ctx.fillStyle = backingRgba(style)
        ctx.beginPath()
        ctx.roundRect(w / 2 - widest / 2 - pad, startY - fontSize * 0.85 - pad, widest + pad * 2, totalH + pad * 2, fontSize * 0.5)
        ctx.fill()
      }

      ctx.fillStyle = fill
      ctx.shadowColor = lightText ? "rgba(0,0,0,0.5)" : "rgba(255,255,255,0.3)"
      ctx.shadowBlur = 15
      lines.forEach((l, i) => ctx.fillText(l, w / 2, startY + i * lineH))
      ctx.shadowBlur = 0
    }

    drawHandle(ctx, handle, w, h)

    results.push(canvas.toDataURL("image/png", 0.95))
  }

  return results
}

// The handle / brand line on the bottom-left safe edge.
function drawHandle(ctx: CanvasRenderingContext2D, handle: string, w: number, h: number) {
  ctx.fillStyle = "rgba(255,255,255,0.85)"
  ctx.font = `500 ${w * 0.022}px -apple-system, sans-serif`
  ctx.textAlign = "left"
  ctx.shadowBlur = 0
  ctx.fillText(handle, w * 0.06, h - (h * 0.06))
}

// ─── Font picker ───────────────────────────────────────────────────────────

/**
 * Heading + body typeface for the ad's text, from the curated FontId list.
 * `value` starts as the model's typography choice; undefined (no
 * typography came back) highlights nothing, and the other role then
 * defaults to Inter -- what compositeAd's layout path already draws.
 * Each name is set in its own face so the choice is visible before picking.
 */
function AdFontPicker({ value, busy, onChange }: {
  value: { heading: FontId; body: FontId } | undefined
  busy: boolean
  onChange: (fonts: { heading: FontId; body: FontId }) => void
}) {
  const rows: { role: "heading" | "body"; label: string }[] = [
    { role: "heading", label: "Heading font" },
    { role: "body", label: "Body font" },
  ]
  return (
    <div className="space-y-2" aria-busy={busy}>
      {rows.map(({ role, label }) => (
        <div key={role} className="space-y-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
            {busy && role === "heading" && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" aria-label="Redrawing" />}
          </div>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
            {resolveFonts().map((font) => {
              const selected = value?.[role] === font.id
              return (
                <button
                  key={font.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  title={font.label}
                  disabled={busy}
                  onClick={() => onChange({
                    heading: role === "heading" ? font.id : value?.heading ?? "inter",
                    body: role === "body" ? font.id : value?.body ?? "inter",
                  })}
                  className={`rounded-full border px-2.5 py-1 text-xs transition-colors disabled:opacity-60 ${PREVIEW_FONT_CLASS[font.id]} ${
                    selected ? "border-violet-500 bg-violet-50 text-violet-700" : "border-border text-muted-foreground hover:border-violet-300"
                  }`}
                >
                  {FONT_FAMILY_NAME[font.id]}
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

// ─── Step indicator ────────────────────────────────────────────────────────

function StepDot({ n, current }: { n: number; current: number }) {
  const done = n < current
  const active = n === current
  return (
    <div className="flex items-center gap-2">
      {n > 1 && <div className={`h-px w-8 ${current > n ? "bg-violet-500" : "bg-border"}`} />}
      <div className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold transition-all ${done ? "bg-emerald-500 text-white" : active ? "bg-violet-600 text-white" : "bg-muted text-muted-foreground"}`}>
        {done ? <Check className="h-3.5 w-3.5" /> : n}
      </div>
      <span className={`text-xs ${active ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
        {n === 1 ? "Upload" : n === 2 ? "Scene" : "Generate"}
      </span>
    </div>
  )
}

// ─── Main component ────────────────────────────────────────────────────────

interface AdMakerProps {
  brandId: string
  products: ProductRow[]
}

// The generate flow's productDataUrl must be an actual base64 data URL --
// app/api/v1/brands/[brandId]/ai/ad-maker/generate/route.ts strips the
// `data:...;base64,` prefix via regex before decoding it, and a saved
// product's image_urls[0] is a plain https:// storage URL, not a data URL.
// Fetching + re-encoding it here client-side is what makes "select a saved
// product" produce the exact same shape processImageFile already does for
// a fresh upload.
async function fetchRemoteImageAsDataUrl(url: string): Promise<string> {
  const res = await fetch(url)
  const blob = await res.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

export function AdMaker({ brandId, products }: AdMakerProps) {
  const { data: brand } = useBrand(brandId)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Every Create tab now stays mounted for the life of the panel, hidden
  // via CSS when a different tab is active (see GenerationPanel.tsx) — a
  // document-level paste listener would otherwise fire even while this
  // tab is the hidden one, silently feeding a pasted image into a step-1
  // upload the user can't see. Checked at paste time via offsetParent
  // (null when this subtree — or an ancestor — is display:none).
  const rootRef = useRef<HTMLDivElement>(null)
  const STORAGE_KEY = `admaker_${brandId}`

  // Step 1
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [originalPreview, setOriginalPreview] = useState<string | null>(null)
  // The actual File object behind whichever upload path was used (browse,
  // drag-drop, or paste) — the "Remove Background" button used to read
  // fileInputRef.current.files directly, which is only ever populated by
  // the browse path, so pasting or dropping an image left it a silent
  // no-op (the preview still showed, but clicking the button did nothing).
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [productDataUrl, setProductDataUrl] = useState<string | null>(null)
  const [removingBg, setRemovingBg] = useState(false)
  const [bgError, setBgError] = useState("")
  const [pasteUrl, setPasteUrl] = useState("")
  const [fetchingUrl, setFetchingUrl] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  // Which saved-product thumbnail (if any) is mid-fetch -- scopes the
  // loading spinner to just that thumbnail rather than the whole panel.
  const [loadingProductId, setLoadingProductId] = useState<string | null>(null)

  // Step 2
  const [scene, setScene] = useState("white_studio")
  const [customScene, setCustomScene] = useState("")
  const [format, setFormat] = useState<ImageFormat>("square")

  // Step 3 -- AI scene prompt, authored by SocioPosts before the image
  // provider ever runs (see usePromptWriter). Shared across all 3 variations, same as
  // scene/customScene already were.
  const [adPrompt, setAdPrompt] = useState("")
  const promptWriter = usePromptWriter(setAdPrompt)
  // Whatever the user had typed into the scene field before the writer
  // first ran -- their own direction, sent separately from the AI-expanded
  // adPrompt (which is only used for a variation with no brief of its own).
  const adPromptSeedRef = useRef<string | null>(null)

  // Step 3
  const [hookText, setHookText] = useState("")
  const [showText, setShowText] = useState(true)
  const [textColor, setTextColor] = useState<TextColor>("auto")
  const [textPosition, setTextPosition] = useState<TextPosition>("top")

  // Results
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<unknown>(null)
  const [results, setResults] = useState<string[]>([])
  // What the current results were composited from (this session only) --
  // lets the per-variation layout picker re-draw one variation.
  const [adSources, setAdSources] = useState<{
    variations: AdVariation[]; texts: string[]; showText: boolean; textPosition: TextPosition; textColor: TextColor; format: ImageFormat
    brandName: string; handle: string; fonts?: { heading: FontId; body: FontId }; extras: { offer?: string | null; brandColor?: string | null; palette?: BrandPalette | null }
  } | null>(null)

  // The user's layout pick for one variation always wins over the auto-pick.
  async function changeVariationLayout(index: number, layout: TextLayoutId) {
    if (!adSources) return
    const variations = adSources.variations.map((v, i) => (i === index ? { ...v, text_layout: layout, text_layout_source: "user" as const } : v))
    const src = { ...adSources, variations }
    setAdSources(src)
    const [image] = await compositeAd([variations[index]!], [src.texts[index] ?? ""], src.showText, src.textPosition, src.textColor, src.format, src.brandName, src.handle, src.fonts, src.extras)
    if (image) setResults((prev) => prev.map((r, i) => (i === index ? image : r)))
  }

  // The user's heading/body font pick (defaults to the model's typography):
  // re-draws every variation through compositeAd, so the PNG that's
  // downloaded or uploaded for scheduling is drawn in these fonts too, not
  // just the preview. No new generation or credit.
  const [recompositingFonts, setRecompositingFonts] = useState(false)
  const fontRunRef = useRef(0)
  async function changeFonts(fonts: { heading: FontId; body: FontId }) {
    if (!adSources) return
    const src = { ...adSources, fonts }
    setAdSources(src)
    const run = ++fontRunRef.current
    setRecompositingFonts(true)
    try {
      const images = await compositeAd(src.variations, src.texts, src.showText, src.textPosition, src.textColor, src.format, src.brandName, src.handle, fonts, src.extras)
      // A later pick may have started while this one drew -- keep only the latest.
      if (run === fontRunRef.current) setResults(images)
    } catch (err) {
      console.error("[AdMaker] re-drawing with the new fonts failed:", err)
    } finally {
      if (run === fontRunRef.current) setRecompositingFonts(false)
    }
  }
  // Per-result copy from the strategy step (lib/ai/ad-strategy.ts), same
  // index as results -- null where the strategy step didn't run/failed.
  const [resultVariants, setResultVariants] = useState<(AdVariant | null)[]>([])
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  // The saved product the photo came from, if any -- sent so the strategy
  // step can use its real facts. Null for an uploaded/pasted photo.
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null)
  const [expandedIdx, setExpandedIdx] = useState<number | null>(0)
  const [showSuccess, setShowSuccess] = useState(false)
  const [msgIdx, setMsgIdx] = useState(0)

  // Scheduling — the selected variation only exists as a data URL until
  // uploaded to real storage, which Instagram/Facebook's publish API needs.
  const [uploadingForSchedule, setUploadingForSchedule] = useState(false)
  const [scheduleImageUrl, setScheduleImageUrl] = useState<string | null>(null)
  const [scheduleError, setScheduleError] = useState("")

  useEffect(() => {
    if (!generating) return
    setMsgIdx(0)
    const t = setInterval(() => setMsgIdx(i => (i + 1) % LOADING_MSGS.length), 3000)
    return () => clearInterval(t)
  }, [generating])

  // Reset schedule state whenever the selected variation changes -- or the
  // images themselves are re-drawn (a layout or font change) -- so a stale
  // hosted URL that no longer matches what's on screen can never be scheduled.
  useEffect(() => {
    setScheduleImageUrl(null)
    setScheduleError("")
  }, [expandedIdx, results])

  // Restore from sessionStorage
  useEffect(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY)
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as { resultImages?: string[]; resultVariants?: (AdVariant | null)[]; selectedScene?: string; productDataUrl?: string }
        if (parsed.resultImages && parsed.resultImages.length > 0) {
          setResults(parsed.resultImages)
          setResultVariants(parsed.resultVariants ?? [])
          setExpandedIdx(0)
          setStep(3)
        } else if (parsed.productDataUrl) {
          setProductDataUrl(parsed.productDataUrl)
          setStep(2)
        }
        if (parsed.selectedScene) setScene(parsed.selectedScene)
      } catch {}
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId])

  // Persist results to sessionStorage
  useEffect(() => {
    if (results.length > 0) {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ resultImages: results, resultVariants, selectedScene: scene }))
      } catch {}
    }
  }, [results, resultVariants, scene, STORAGE_KEY])

  // Persist productDataUrl (for step 2 restore) — only when no results yet
  useEffect(() => {
    if (productDataUrl && results.length === 0) {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ productDataUrl, selectedScene: scene }))
      } catch {}
    }
  }, [productDataUrl, scene, results.length, STORAGE_KEY])

  function writeAdPrompt() {
    // rawInput here already always reads from customScene/scene -- stable
    // fields the writer never touches -- so this doesn't have
    // CarouselBuilder.tsx/StorySequence.tsx's "same input every time" bug.
    // isRewrite is still worth telling Groq explicitly: without it, a
    // rewrite would send this exact same rawInput/context again with
    // nothing signaling that a different creative treatment is wanted, so
    // it's the write-then-confirm gate re-firing (see the useEffect below
    // and handleGenerate's own fallback) vs. an explicit Rewrite click.
    const isFirstWrite = promptWriter.stage === "idle"
    if (isFirstWrite) adPromptSeedRef.current = adPrompt.trim() || null
    promptWriter.write({
      flow: "ad_maker",
      brandId,
      rawInput: scene === "custom" ? (customScene.trim() || null) : null,
      isRewrite: !isFirstWrite,
      constraints: {
        styleLabel: scene === "custom" ? undefined : SCENES.find((s) => s.id === scene)?.name,
        aspectRatioLabel: format,
        hasProductReference: !!productDataUrl,
      },
    })
  }

  // Authors the shared AI scene prompt as soon as step 3 is reached, so the
  // user watches SocioPosts write it (see PromptWriterField below) instead
  // of it going straight to the image provider -- re-fires every time step 3 is
  // (re-)entered, reflecting whatever scene/format was picked most
  // recently. Resets back to idle when leaving step 3 so returning later
  // always starts from a fresh write rather than a stale one.
  useEffect(() => {
    if (step === 3) {
      writeAdPrompt()
    } else {
      promptWriter.reset()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  // Shared by all three upload paths — file browse, drag-drop, and
  // clipboard paste — so validation/preview-setting logic lives in exactly
  // one place instead of being duplicated per input method.
  function processImageFile(file: File | undefined | null) {
    if (!file) return
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setBgError("Please use a JPG, PNG, or WEBP image.")
      return
    }
    setBgError("")
    setProductDataUrl(null)
    setSelectedFile(file)
    setSelectedProductId(null)
    const reader = new FileReader()
    reader.onload = () => setOriginalPreview(reader.result as string)
    reader.readAsDataURL(file)
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    processImageFile(e.target.files?.[0])
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setIsDragging(false)
    processImageFile(e.dataTransfer.files?.[0])
  }

  // Native ClipboardEvent, not React.ClipboardEvent — listened for at the
  // document level (see the useEffect below), not as an element's onPaste,
  // since the only interactive element in this step is the upload button
  // itself and clicking it to focus it before pasting would launch the
  // native file-browse dialog instead of just focusing.
  function handlePaste(e: ClipboardEvent) {
    if (rootRef.current && rootRef.current.offsetParent === null) return
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile()
        if (file) {
          processImageFile(file)
          break
        }
      }
    }
  }

  // Active only while the upload dropzone is actually showing — works
  // anywhere on the page during that window, not just when the dropzone
  // itself happens to have focus (which clicking it can never achieve,
  // since clicking it opens the native file picker instead).
  useEffect(() => {
    if (step !== 1 || originalPreview) return
    document.addEventListener("paste", handlePaste)
    return () => document.removeEventListener("paste", handlePaste)
  // handlePaste is a plain (unmemoized) function recreated every render,
  // like processImageFile/handleDrop elsewhere in this file — its behavior
  // only meaningfully depends on step/originalPreview, both already listed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, originalPreview])

  const handleRemoveBg = useCallback(async (file: File | null, dataUrl: string | null) => {
    if (!file && !dataUrl) return
    setRemovingBg(true)
    setBgError("")
    try {
      const formData = new FormData()
      if (file) {
        formData.append("image", file)
      } else {
        const res = await fetch(dataUrl!)
        const blob = await res.blob()
        formData.append("image", blob, "product.jpg")
      }
      const res = await fetch("/api/v1/ai/remove-background", { method: "POST", body: formData })
      const json = await readJsonResponse(res) as { data?: { base64: string }; error?: { message?: string } }
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? "Background removal failed")
      setProductDataUrl(`data:image/png;base64,${json.data.base64}`)
      setTimeout(() => setStep(2), 600)
    } catch (err) {
      setBgError(err instanceof Error ? err.message : "Something went wrong")
      if (originalPreview) {
        setProductDataUrl(originalPreview)
        setTimeout(() => setStep(2), 600)
      }
    } finally {
      setRemovingBg(false)
    }
  }, [originalPreview])

  async function handleUrlFetch() {
    if (!pasteUrl.trim()) return
    setFetchingUrl(true)
    setBgError("")
    try {
      const res = await fetch(pasteUrl.trim())
      if (!res.ok) throw new Error(`Could not fetch image (${res.status})`)
      const blob = await res.blob()
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = reject
        reader.readAsDataURL(blob)
      })
      setOriginalPreview(dataUrl)
      setSelectedProductId(null)
      await handleRemoveBg(null, dataUrl)
    } catch {
      setBgError("Couldn't fetch that image. Try downloading and uploading it instead.")
    } finally {
      setFetchingUrl(false)
    }
  }

  async function handleSelectProduct(product: ProductRow) {
    const imageUrl = product.image_urls?.[0]
    if (!imageUrl) return
    setBgError("")
    setLoadingProductId(product.id)
    try {
      const dataUrl = await fetchRemoteImageAsDataUrl(imageUrl)
      // Same post-upload state shape processImageFile produces for a fresh
      // upload, so the existing "Remove Background" step works identically
      // regardless of whether the photo came from a file or a saved product.
      setOriginalPreview(dataUrl)
      setSelectedFile(null)
      setProductDataUrl(null)
      setSelectedProductId(product.id)
    } catch {
      setBgError("Couldn't load that product's photo. Try uploading it directly instead.")
    } finally {
      setLoadingProductId(null)
    }
  }

  async function handleGenerate() {
    if (!productDataUrl) return
    if (promptWriter.stage === "writing") return
    // Defensive fallback -- the useEffect above already fires this the
    // moment step 3 is reached, so this only actually runs if that hasn't
    // resolved yet for some reason (e.g. the field was cleared by hand).
    if (promptWriter.stage === "idle" || !adPrompt.trim()) {
      writeAdPrompt()
      return
    }
    setGenerating(true)
    setGenError(null)
    setResults([])
    setResultVariants([])
    setExpandedIdx(null)

    // The canvas compositing below (drawing the fetched background +
    // headline text onto each variation) is entirely client-side, with no
    // server round-trip to hang a credit charge on — so this is a
    // dedicated check-and-charge call before doing any local work,
    // mirroring every other feature's "check credits before generating"
    // order.
    let charged = false
    try {
      const chargeRes = await fetch(`/api/v1/brands/${brandId}/ai/ad-maker/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scene, customScene, format, productImageBase64: productDataUrl, customPrompt: adPrompt.trim() || undefined,
          productId: selectedProductId ?? undefined, hookText: hookText.trim() || undefined,
          userDirection: (scene === "custom" ? customScene.trim() : "") || adPromptSeedRef.current || undefined,
          textPosition,
        }),
      })
      const chargeJson: unknown = await readJsonResponse(chargeRes)
      if (!chargeRes.ok || isApiError(chargeJson)) {
        // Preserves the real error code (e.g. USAGE_LIMIT_EXCEEDED) instead
        // of collapsing straight to a message string -- needed so
        // UsageLimitBanner below can actually tell a credit shortage apart
        // from any other generation failure.
        setGenError(
          isApiError(chargeJson)
            ? new ApiResponseError(chargeJson.error.code, chargeJson.error.message)
            : new Error("Couldn't start generation. Please try again.")
        )
        setGenerating(false)
        return
      }
      charged = true

      const brandName = brand?.name ?? "Brand"
      const handle = brand?.instagram_handle ?? ""
      const chargeData = (chargeJson as { data: { variations: (AdVariation & { variant?: AdVariant | null })[]; typography?: { heading?: FontId; body?: FontId }; layout?: { offer?: string | null; accent_color?: string | null } } }).data
      const variations = chargeData.variations
      const fonts = chargeData.typography?.heading ? { heading: chargeData.typography.heading, body: chargeData.typography.body ?? chargeData.typography.heading } : undefined
      const variants = variations.map((v) => v.variant ?? null)
      // The user's typed headline wins; otherwise each variation carries its
      // own strategy headline. showText still turns text off entirely. A
      // highlight only applies to the strategy headline it was written for.
      const texts = variations.map((v) => hookText.trim() || v.variant?.headline || "")
      const laidOut = variations.map((v) => (hookText.trim() ? { ...v, highlight: null } : v))
      const extras = { offer: chargeData.layout?.offer ?? null, brandColor: chargeData.layout?.accent_color ?? null, palette: brand ? resolveBrandPalette(brand) : null }
      const composited = await compositeAd(laidOut, texts, showText, textPosition, textColor, format, brandName, handle, fonts, extras)
      // Kept so a layout change can recomposite one variation without a new generation.
      setAdSources({ variations: laidOut, texts, showText, textPosition, textColor, format, brandName, handle, fonts, extras })
      setResults(composited)
      setResultVariants(variants)
      setExpandedIdx(0)
      setShowSuccess(true)
      setTimeout(() => setShowSuccess(false), 4000)
    } catch (err) {
      setGenError(err)
      // Credits were already charged above but no usable output came out
      // of it — undo the charge rather than let a failed local generation
      // silently cost the user credits. Best-effort: a failed refund here
      // shouldn't turn into a second error on top of the generation
      // failure already being shown.
      if (charged) {
        fetch(`/api/v1/brands/${brandId}/ai/ad-maker/refund`, { method: "POST" }).catch(() => {})
      }
    } finally {
      setGenerating(false)
    }
  }

  function downloadVariation(idx: number) {
    const url = results[idx]
    if (!url) return
    const a = document.createElement("a")
    a.href = url
    a.download = `ad-variation-${idx + 1}.png`
    a.click()
  }

  async function handleScheduleClick() {
    if (expandedIdx === null || !results[expandedIdx]) return
    setUploadingForSchedule(true)
    setScheduleError("")
    setScheduleImageUrl(null)
    try {
      const res = await fetch(`/api/v1/brands/${brandId}/ai/ad-maker/upload-variation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataUrl: results[expandedIdx] }),
      })
      const json = await readJsonResponse(res) as { data?: { publicUrl: string }; error?: { message?: string } }
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? "Failed to prepare image for scheduling.")
      setScheduleImageUrl(json.data.publicUrl)
    } catch (err) {
      setScheduleError(err instanceof Error ? err.message : "Failed to prepare image for scheduling.")
    } finally {
      setUploadingForSchedule(false)
    }
  }

  function reset() {
    setStep(1)
    setOriginalPreview(null)
    setSelectedFile(null)
    setProductDataUrl(null)
    setBgError("")
    setResults([])
    setResultVariants([])
    setSelectedProductId(null)
    setExpandedIdx(null)
    setGenError(null)
    setPasteUrl("")
    sessionStorage.removeItem(STORAGE_KEY)
    if (fileInputRef.current) fileInputRef.current.value = ""
  }

  return (
    <div ref={rootRef} className="space-y-6">
      {/* Step indicator */}
      <div className="flex items-center gap-0">
        {[1, 2, 3].map(n => <StepDot key={n} n={n} current={step} />)}
        {results.length > 0 && (
          <button onClick={reset} className="ml-auto flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <X className="h-3.5 w-3.5" /> Start over
          </button>
        )}
      </div>

      {/* ─── STEP 1: Upload ──────────────────────────────── */}
      {step === 1 && (
        <div className="rounded-lg border bg-card p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold">Upload your product photo</h3>
            <p className="text-xs text-muted-foreground mt-0.5">We&apos;ll remove the background and place it in an AI-generated scene.</p>
          </div>

          {!originalPreview ? (
            <button type="button" onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed py-10 text-center transition-colors ${
                isDragging ? "border-violet-500 bg-violet-50" : "border-muted-foreground/30 hover:border-violet-400 hover:bg-violet-50/30"
              }`}>
              <Upload className="h-8 w-8 text-muted-foreground/40" />
              <div>
                <p className="text-sm font-medium">Drop your product photo here</p>
                <p className="text-xs text-muted-foreground mt-0.5">or click to browse</p>
                <p className="text-xs text-muted-foreground mt-0.5">or paste from clipboard (Ctrl+V)</p>
              </div>
              <p className="text-xs text-muted-foreground/60">JPG, PNG or WEBP · Max 10MB</p>
            </button>
          ) : null}

          {!originalPreview && products.filter(p => p.image_urls?.[0]).length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">or choose a saved product</p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {products.filter(p => p.image_urls?.[0]).map(p => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectProduct(p)}
                    disabled={loadingProductId !== null}
                    className="relative flex flex-col items-center gap-1 rounded-lg border p-2 text-center transition-colors hover:border-violet-400 hover:bg-violet-50/50 disabled:opacity-60"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.image_urls![0]} alt={p.name} className="h-14 w-14 rounded-md border object-contain bg-white" />
                    <p className="text-[10px] font-medium leading-tight line-clamp-2">{p.name}</p>
                    {loadingProductId === p.id && (
                      <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-background/70">
                        <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          {originalPreview && (
            <div className="space-y-3">
              <div className="flex gap-4">
                <div className="space-y-1 flex-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Original</p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={originalPreview} alt="Original" className="w-full max-w-[140px] rounded-lg border object-contain aspect-square" />
                </div>
                {productDataUrl && (
                  <div className="space-y-1 flex-1">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">No background</p>
                    <div className="w-full max-w-[140px] rounded-lg border overflow-hidden aspect-square"
                      style={{ backgroundImage: "repeating-conic-gradient(#eee 0% 25%, white 0% 50%) 0 0 / 16px 16px" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={productDataUrl} alt="No background" className="w-full h-full object-contain" />
                    </div>
                  </div>
                )}
              </div>

              {!productDataUrl && (
                <button onClick={() => {
                  // fileInputRef.current.files is only ever populated by the
                  // browse-to-upload path -- paste and drag-drop set
                  // selectedFile (via processImageFile) instead, and the
                  // paste-a-URL path only ever has originalPreview (a data
                  // URL, no File object at all). Try all three rather than
                  // assuming the file came from the file input.
                  if (selectedFile) {
                    handleRemoveBg(selectedFile, null)
                  } else if (originalPreview) {
                    handleRemoveBg(null, originalPreview)
                  }
                }}
                  disabled={removingBg}
                  className="flex w-full items-center justify-center gap-2 rounded-full bg-violet-600 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-700 disabled:opacity-60">
                  {removingBg ? <><Loader2 className="h-4 w-4 animate-spin" /> Removing background… ✨ (5–10 seconds)</> : "Remove Background"}
                </button>
              )}

              {productDataUrl && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                  <Check className="h-4 w-4 text-emerald-500 shrink-0" />
                  <span className="text-sm text-emerald-700 font-medium">Background removed! ✓</span>
                  <button onClick={() => setStep(2)} className="ml-auto text-xs font-semibold text-violet-600 hover:underline">
                    Choose scene →
                  </button>
                </div>
              )}
            </div>
          )}

          <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
            onChange={(e) => {
              handleFileChange(e)
            }} />

          {bgError && (
            <div className="flex items-start gap-2 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              {bgError}
            </div>
          )}

          <div className="border-t pt-3 space-y-2">
            <p className="text-xs text-muted-foreground">Have a product image URL instead?</p>
            <div className="flex gap-2">
              <input type="text" value={pasteUrl} onChange={e => setPasteUrl(e.target.value)}
                placeholder="Paste product image URL"
                className="flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring" />
              <button onClick={handleUrlFetch} disabled={!pasteUrl.trim() || fetchingUrl}
                className="rounded-md bg-secondary px-3 py-1.5 text-xs font-medium hover:bg-secondary/80 disabled:opacity-50">
                {fetchingUrl ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Use →"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── STEP 2: Scene ───────────────────────────────── */}
      {step === 2 && (
        <div className="rounded-lg border bg-card p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold">Choose your scene</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Where should your product live?</p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {SCENES.map(s => (
              <button key={s.id} type="button" onClick={() => setScene(s.id)}
                className={`rounded-xl border-2 p-3 text-left transition-all hover:scale-[1.02] ${scene === s.id ? "border-violet-500 bg-violet-50 dark:bg-violet-950/30" : "border-border hover:border-violet-300"}`}>
                <s.Icon className="h-5 w-5 mb-1" />
                <p className="text-xs font-semibold leading-tight">{s.name}</p>
                <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug hidden sm:block">{s.desc}</p>
              </button>
            ))}
          </div>

          {scene === "custom" && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Describe the scene</label>
              <input type="text" value={customScene} onChange={e => setCustomScene(e.target.value)}
                placeholder="e.g. Rooftop at sunset with city lights"
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium">Format</label>
            <div className="flex gap-2">
              {([["square", "Square 1:1"], ["portrait", "Portrait 4:5"], ["story", "Story 9:16"]] as [ImageFormat, string][]).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setFormat(id)}
                  className={`flex-1 rounded-lg border-2 py-2 text-xs font-medium transition-all ${format === id ? "border-violet-500 bg-violet-50 text-violet-700" : "border-border hover:border-violet-300"}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          <button onClick={() => setStep(3)}
            disabled={scene === "custom" && !customScene.trim()}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-violet-600 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-700 disabled:opacity-50">
            Next: Customize & Generate <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ─── STEP 3: Customize ───────────────────────────── */}
      {step === 3 && !generating && results.length === 0 && (
        <div className="rounded-lg border bg-card p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold">Almost there! Add your message</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Optional hook text overlay on your ad.</p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">Text overlay (optional)</label>
            <input type="text" value={hookText} onChange={e => setHookText(e.target.value)}
              placeholder="e.g. Your closet called. It's bored."
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs font-medium">Show on image</span>
            <button type="button" onClick={() => setShowText(v => !v)}
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${showText ? "bg-violet-600" : "bg-muted"}`}>
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${showText ? "translate-x-4" : "translate-x-0.5"}`} />
            </button>
          </div>

          {showText && (
            <>
              <div className="space-y-1.5">
                <label className="text-xs font-medium">Text color</label>
                <div className="flex gap-2">
                  {([["auto", "Auto", "bg-gradient-to-r from-white to-gray-900 border border-gray-200"], ["white", "White text", "bg-white border border-gray-200"], ["dark", "Dark text", "bg-gray-900"], ["violet", "Neon violet", "bg-violet-500"]] as [TextColor, string, string][]).map(([id, label, cls]) => (
                    <button key={id} type="button" onClick={() => setTextColor(id)}
                      title={id === "auto" ? "Picks light or dark text and a scrim from each image" : undefined}
                      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all ${textColor === id ? "ring-2 ring-violet-500 ring-offset-1" : ""} ${cls} ${id === "white" || id === "auto" ? "text-gray-800" : "text-white"}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium">Text position</label>
                <div className="flex gap-2">
                  {([["top", "Top"], ["center", "Center"], ["bottom", "Bottom"]] as [TextPosition, string][]).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => setTextPosition(id)}
                      className={`flex-1 rounded-lg border-2 py-1.5 text-xs font-medium transition-all ${textPosition === id ? "border-violet-500 bg-violet-50 text-violet-700" : "border-border hover:border-violet-300"}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <PromptWriterField
            label="AI scene prompt"
            placeholder="Used only for a variation that has no visual brief of its own -- each variation normally follows its own brief, set in the scene you picked"
            prompt={adPrompt}
            onChange={setAdPrompt}
            stage={promptWriter.stage}
            error={promptWriter.error}
            onRewrite={writeAdPrompt}
          />

          {!!genError && <UsageLimitBanner error={genError} onRetry={handleGenerate} />}

          <GenerationWarning isPending={generating} />
          <button onClick={handleGenerate}
            disabled={promptWriter.stage === "writing"}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-violet-600 to-indigo-600 py-3 text-sm font-semibold text-white shadow-md transition hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60">
            {promptWriter.stage === "writing" ? <><Loader2 className="h-4 w-4 animate-spin" /> Writing your prompt…</> : <>✨ Create my ad</>}
          </button>
        </div>
      )}

      {/* ─── Loading ─────────────────────────────────────── */}
      {generating && (
        <div className="rounded-lg border bg-card p-8 text-center space-y-4">
          <div className="mx-auto h-16 w-full max-w-xs overflow-hidden rounded-full bg-muted">
            <div className="h-full animate-pulse rounded-full bg-gradient-to-r from-violet-500 via-indigo-400 to-violet-600" />
          </div>
          <p className="text-base font-semibold">{LOADING_MSGS[msgIdx]}</p>
          <p className="text-xs text-muted-foreground">Usually takes 15–20 seconds</p>
        </div>
      )}

      {showSuccess && (
        <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-3 animate-in fade-in duration-300">
          <Check className="h-4 w-4 text-green-500 shrink-0" />
          <span className="text-sm font-medium text-green-700">✓ Generated successfully · {AD_MAKER_CREDIT_COST} credits used. Scroll down to see your content</span>
        </div>
      )}

      {/* ─── Results ─────────────────────────────────────── */}
      {results.length > 0 && !generating && (
        <div className="space-y-4">
          <p className="text-sm font-medium text-center text-muted-foreground">Pick the one you love ↑</p>
          <div className="grid grid-cols-3 gap-3">
            {results.map((url, i) => (
              <div key={i} className="space-y-1">
                <button type="button" onClick={() => setExpandedIdx(expandedIdx === i ? null : i)}
                  className={`w-full overflow-hidden rounded-xl border-2 transition-all ${expandedIdx === i ? "border-violet-500 shadow-md" : "border-border hover:border-violet-300"}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt={`Variation ${i + 1}`} className="w-full object-cover aspect-square" />
                </button>
                {resultVariants[i] && (
                  <p className="text-center text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                    {resultVariants[i]!.angle.replace("_", " ")}
                  </p>
                )}
              </div>
            ))}
          </div>

          {expandedIdx !== null && results[expandedIdx] && (
            <div className="rounded-xl border bg-card p-4 space-y-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={results[expandedIdx]} alt="Selected variation" className="w-full max-w-xs mx-auto rounded-xl shadow-md" />
              {adSources?.showText && adSources.variations[expandedIdx] && (
                <TextLayoutPicker
                  value={adSources.variations[expandedIdx]!.text_layout}
                  hasOffer={!!adSources.extras.offer}
                  onChange={(layout) => void changeVariationLayout(expandedIdx, layout)}
                />
              )}
              {adSources?.showText && adSources.texts.some(Boolean) && (
                <AdFontPicker
                  value={adSources.fonts}
                  busy={recompositingFonts}
                  onChange={(fonts) => void changeFonts(fonts)}
                />
              )}
              {resultVariants[expandedIdx] && (() => {
                const v = resultVariants[expandedIdx]!
                return (
                  <div className="space-y-1 rounded-lg border bg-secondary/30 p-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold">{v.headline}</p>
                      <button type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(`${v.headline}\n\n${v.primary_text}\n\nCTA: ${v.cta_button}`)
                          setCopiedIdx(expandedIdx)
                          setTimeout(() => setCopiedIdx(null), 2000)
                        }}
                        className="flex shrink-0 items-center gap-1 rounded-full border border-input px-2 py-0.5 hover:bg-secondary">
                        {copiedIdx === expandedIdx ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copiedIdx === expandedIdx ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <p className="text-muted-foreground">{v.primary_text}</p>
                    <p><span className="text-muted-foreground">CTA:</span> {v.cta_button}</p>
                  </div>
                )
              })()}
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => downloadVariation(expandedIdx!)} disabled={recompositingFonts}
                  className="flex items-center justify-center gap-1.5 rounded-full border border-input py-2 text-xs font-medium hover:bg-secondary disabled:opacity-60">
                  <Download className="h-3.5 w-3.5" /> Download PNG
                </button>
                <button onClick={handleScheduleClick} disabled={uploadingForSchedule || recompositingFonts}
                  className="flex items-center justify-center gap-1.5 rounded-full border border-input py-2 text-xs font-medium hover:bg-secondary disabled:opacity-60">
                  {uploadingForSchedule ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarClock className="h-3.5 w-3.5" />}
                  Schedule
                </button>
                <button onClick={() => { setResults([]); setGenError(null); setStep(2) }}
                  className="flex items-center justify-center gap-1.5 rounded-full border border-input py-2 text-xs font-medium hover:bg-secondary">
                  <RefreshCw className="h-3.5 w-3.5" /> Try different scene
                </button>
                <button onClick={handleGenerate}
                  className="flex items-center justify-center gap-1.5 rounded-full border border-input py-2 text-xs font-medium hover:bg-secondary col-span-1">
                  ✨ Generate again
                </button>
                <button onClick={() => {
                  downloadVariation(expandedIdx!)
                  window.location.href = `/brands/${brandId}/generate`
                }} disabled={recompositingFonts}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-violet-600 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-60 col-span-2">
                  📋 Use for my post
                </button>
              </div>

              {scheduleError && (
                <p className="text-xs text-destructive">{scheduleError}</p>
              )}

              {scheduleImageUrl && (
                <ScheduleAction
                  brandId={brandId}
                  imageUrl={scheduleImageUrl}
                  caption={hookText.trim() || resultVariants[expandedIdx]?.primary_text || ""}
                  hashtags={[]}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
