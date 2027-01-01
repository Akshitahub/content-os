import { safeFetch } from "@/lib/web/safe-fetch"
import sharp from "sharp"
import { Resvg } from "@resvg/resvg-js"
import type * as fontkit from "fontkit"
import { getFont, getFontPath, handArrow, measureTextWidth } from "@/lib/image/post-compositor"
import { regionLuminance, type RegionStats } from "@/lib/image/text-contrast"
import { bestContrast, ensureContrast, hexContrast, hexLuminance, mixHex, AA_BODY, AA_GRAPHIC } from "@/lib/design/contrast-math"
import { FONT_FAMILY_NAME, DEFAULT_FONT_ID, isFontId, type FontId } from "@/lib/design/fonts"
import { NEUTRAL_PALETTE, paletteRoles, type BrandPalette } from "@/lib/design/color-themes"
import { sanitizeTextForCompositing } from "@/lib/image/sanitize-text-for-compositing"
import type { StoryFrame, StoryFrameFields } from "@/lib/ai/story-frames"
import { frameDisplayFont } from "@/lib/design/carousel-frames"
import { plainBackgroundColor, resolveSubjectBoxes, type SubjectBox, type SubjectLabel } from "@/lib/image/subject-boxes"
import { LOGO_SIZE_SCALE, type LogoSizeOption } from "@/lib/design/logo-settings"
import type { PostStyle } from "@/lib/design/post-design-fields"

/** Feed post designs (lib/design/post-templates.ts bold_statement / product_focus / quote_card / minimal). */
export type PostFrame = "post_bold" | "post_product" | "post_quote" | "post_minimal" | "post_listicle" | "post_festive" | "post_review" | "post_stat"
/** Carousel middle slides: photo-led and type-led, alternating (lib/ai/carousel-frames.ts). */
export type SlideFrame = "slide_photo" | "slide_type"
export type FrameKind = StoryFrame | PostFrame | SlideFrame

/**
 * Story frames (lib/ai/story-frames.ts), drawn on a 1080x1920 canvas:
 * always a full-bleed photo (or, without one, the brand palette) with type
 * layered straight on it -- never a dark text panel. Text over the photo
 * gets a soft local shadow (light text) or glow (dark text), sized to the
 * letters, nothing more. Instagram's top and bottom ~250px stay clear of
 * text. Small rotations / offsets and the photo grain come from the
 * frame's seed, so a frame renders the same every time -- the editor
 * preview, a download and the published image are this one render.
 * Colours come from the brand's 4-role palette (resolveBrandPalette): the
 * script lines, callouts and arrows in pop or accent (whichever reads over
 * the strip of photo they sit on), the CTA pill on the accent band, and the hook's last display line in accent / pop -- or white
 * with an accent underline when neither reads. The hook and cta frames carry
 * the brand's logo (or its name) small, inside the safe area.
 */

/** The canvas a frame is drawn on, and the margins text stays inside. */
export interface FrameCanvas {
  w: number
  h: number
  /** Kept clear of text at the top / bottom (Instagram's own UI on stories). */
  safeTop: number
  safeBottom: number
  side: number
  /** A text region cut out of a bigger canvas (around the subject): one zone, the whole region. */
  single?: boolean
  /** How text aligns in this region: left in a left region, right in a right one, centred in a full-width band. */
  align?: Align
  /** A carousel's shared headline size cap (one type scale across its slides). */
  maxHeadline?: number
}

export type Align = "start" | "middle" | "end"

/** Stories: 1080x1920; Instagram's profile row and reply bar cover ~250px at the top and bottom. */
export const STORY_CANVAS: FrameCanvas = { w: 1080, h: 1920, safeTop: 250, safeBottom: 250, side: 72 }
/** Feed posts and carousel slides: 1080x1350 (4:5), no UI over the image -- just a comfortable margin. */
export const FEED_CANVAS: FrameCanvas = { w: 1080, h: 1350, safeTop: 96, safeBottom: 96, side: 72 }
const SCRIPT_FONT: FontId = "caveat"
const BOX_FONT: FontId = "inter"

export interface StoryFrameSlide extends Omit<StoryFrameFields, "frame"> {
  frame: FrameKind
  /** Feed posts: the user's drag of the words, as fractions of the canvas. */
  text_offset?: { x: number; y: number } | null
  /** Feed posts: drop the accent underline under the display words. */
  no_underline?: boolean
  /** Carousel slides: up to 12 words of body text under the display words. */
  body?: string | null
  /** The frame's primary copy as mirrored by finalizeStoryFrames -- the fallback when a field is empty. */
  text?: string
  background_image_url?: string | null
  font_id?: FontId | null
  palette?: BrandPalette | null
  /** Brand presence on the hook and cta frames: the logo, or the name in the heading font without one. */
  brand_name?: string | null
  logo_url?: string | null
  /** The logo's contrast variant (light for a dark logo, dark for a light one -- brands.logo_variant_url). */
  logo_variant_url?: string | null
  /** Where the logo goes (brands.logo_position); "auto" = the free corner farthest from the text. */
  logo_position?: LogoPosition | null
  /** false = no logo / name on this frame (brands.logo_on_posts). */
  show_logo?: boolean | null
  /** The logo's size (brands.logo_size); medium when unset. */
  logo_size?: LogoSizeOption | null
  /** Feed posts: the style family (lib/design/post-design-fields.ts). None = the hand-made look. */
  post_style?: PostStyle | null
  /** Where the photo's subject is (lib/image/subject-boxes.ts); absent = stored or detected at render. */
  subject_boxes?: SubjectBox[] | null
  /** "full" keeps a studio / catalogue shot full-bleed; default: cut out onto the brand colour. */
  photo_treatment?: "cutout" | "full" | null
  /** A carousel slide's planned layout (lib/design/carousel-frames.ts): full-bleed, split, or type-led. */
  layout_hint?: "full" | "split" | "type" | null
  /** A small slide counter ("2/5") in a free corner. */
  counter?: string | null
  /** The cover's subtle "Swipe" cue in a free corner. */
  swipe_cue?: boolean | null
  /** The carousel's shared headline size cap, px. */
  type_scale?: number | null
  /** A listicle carousel's item position (1 = the first tip): its numeral on a type-led slide. Never set on other carousels. */
  list_index?: number | null
  /** A type-led slide with no photo of its own: a real product photo the carousel already uses, shown as a close detail. */
  detail_image_url?: string | null
}

/** The big index numeral a type-led slide shows: a listicle item's own position ("02"), else none. */
export function listItemNumeral(slide: Pick<StoryFrameSlide, "list_index">): string | null {
  const n = slide.list_index
  return typeof n === "number" && Number.isInteger(n) && n >= 1 ? String(n).padStart(2, "0") : null
}

/** The type-led slide's colour band: the pop colour when deep ink reads on it, else the accent -- always the brand's own. */
export function typeBandColor(p: BrandPalette): { fill: string; ink: string } {
  const inkOn = (fill: string) => bestContrast(fill, [p.deep, p.base])
  if (hexContrast(p.pop, p.deep) >= AA_BODY) return { fill: p.pop, ink: p.deep }
  return { fill: p.accent, ink: inkOn(p.accent) }
}

// ─── Small utilities ────────────────────────────────────────────────────────

type Rnd = (() => number) & { state: () => number }

/** mulberry32 -- a tiny deterministic PRNG, one stream per frame seed. */
function prng(seed: number): Rnd {
  return prngAt((seed >>> 0) || 1)
}

/** The stream from a saved state: the same numbers again from that point. */
function prngAt(state: number): Rnd {
  let a = state >>> 0
  const next = (() => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }) as Rnd
  next.state = () => a
  return next
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const r1 = (n: number) => Math.round(n * 10) / 10
/**
 * Copy as drawn: sanitized for the fonts' glyphs, with a real em dash for
 * "—" or a typed "--" (every curated font has U+2014 -- checked; the
 * sanitizer flattens dashes for the other compositors).
 */
const EM_DASH_MARK = "@@EMDASH@@"
const clean = (s: string | null | undefined) =>
  sanitizeTextForCompositing((s ?? "").trim().replace(/\s*(?:--|—)\s*/g, EM_DASH_MARK)).split(EM_DASH_MARK).join(" — ").trim()

async function fetchImage(source: string): Promise<Buffer | null> {
  try {
    if (source.startsWith("data:")) {
      const b64 = source.split(",")[1]
      return b64 ? Buffer.from(b64, "base64") : null
    }
    const { res, body } = await safeFetch(source, { maxBytes: 20 * 1024 * 1024, timeoutMs: 20_000, accept: (type) => !type || type.startsWith("image/") })
    return res.ok ? body : null
  } catch {
    return null
  }
}

/** Wraps `text` into lines no wider than maxW at `size`. */
function wrap(font: fontkit.Font, text: string, size: number, maxW: number): string[] {
  const lines: string[] = []
  let cur = ""
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word
    if (cur && measureTextWidth(font, next, size) > maxW) {
      lines.push(cur)
      cur = word
    } else cur = next
  }
  if (cur) lines.push(cur)
  return lines
}

// ─── Background: the photo placed around its subject, plus grain ───────────

/** A rectangle on the canvas, in pixels; a subject box keeps what it is. */
export interface Rect { x0: number; y0: number; x1: number; y1: number; label?: SubjectLabel }
/**
 * How the frame is laid out around the photo's subject:
 * full = no subject found, the whole canvas (as always);
 * free = text in the largest subject-free part of the full-bleed photo;
 * cutout = a studio / catalogue shot's subject cut out onto the brand colour, the text beside it;
 * split = the photo in a column, the text on a brand-colour panel beside it;
 * band = the photo below / above, the text on a brand-colour band.
 */
export type FrameLayout = "full" | "free" | "cutout" | "split" | "band" | "type"

interface Composed {
  base: Buffer
  photo: boolean
  /** The subject boxes on the canvas, margin included. */
  subjects: Rect[]
  /** Where every piece of text goes. */
  region: Rect
  layout: FrameLayout
  /**
   * A shade behind light text, put there once the text is placed (textShade):
   * edge = the set-straight styles' soft edge shade, scrim = stronger, for
   * text set over a busy photo. Never on the face or the product.
   */
  shade?: "edge" | "scrim"
  /** Text that can't avoid the subject: the half where it covers least of the face, then the product. */
  zone?: "top" | "bottom"
}

/** Clear space kept between text and the subject. */
const SUBJECT_MARGIN = 0.04

const rw = (r: Rect) => r.x1 - r.x0
const rh = (r: Rect) => r.y1 - r.y0
export const rectsIntersect = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

/** The palette gradient (no photo): deep into accent, never a flat preset. */
function paletteGradient(p: BrandPalette, cv: FrameCanvas): Buffer {
  const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0%" stop-color="${p.deep}"/><stop offset="100%" stop-color="${mixHex(p.deep, p.accent, 0.55)}"/></linearGradient></defs><rect width="${cv.w}" height="${cv.h}" fill="url(#g)"/></svg>`
  return Buffer.from(new Resvg(svg).render().asPng())
}

/**
 * The photo covering `area`, cropped so its subject stays in frame (centred
 * on it); without a subject, sharp's attention crop. Returns the image and
 * the subject boxes in canvas pixels, margin added. `whole`: when that crop
 * would cut a subject, a photo close to the canvas shape still fills it,
 * moved so the face and the product stay whole (the feet or an empty edge
 * may go); only when no crop keeps them whole is the photo fitted
 * (contained) instead, the leftover filled with a blurred, darkened
 * extension of the same photo.
 */
async function placePhoto(src: Buffer, srcW: number, srcH: number, allBoxes: SubjectBox[], area: Rect, cv: FrameCanvas, opts: { whole?: boolean } = {}): Promise<{ img: Buffer; subjects: Rect[]; fitted?: boolean }> {
  const aw = rw(area), ah = rh(area)
  // The subject, not a bystander: a person box far smaller than the main
  // one is background (a passer-by); products always count.
  // A small box inside the main subject (its face, its hips) is part of it.
  const main = allBoxes.reduce<SubjectBox | null>((a, b) => (!a || b.w * b.h > a.w * a.h ? b : a), null)
  const overlapsMain = (b: SubjectBox) => !!main && b.x < main.x + main.w && main.x < b.x + b.w && b.y < main.y + main.h && main.y < b.y + b.h
  const boxes = allBoxes.filter((b) => b.label === "product" || overlapsMain(b) || b.w * b.h >= (main ? main.w * main.h : 0) * 0.12)
  if (boxes.length === 0) {
    return { img: await sharp(src).resize(aw, ah, { fit: "cover", position: "attention" }).removeAlpha().png().toBuffer(), subjects: [] }
  }
  const scale = Math.max(aw / srcW, ah / srcH)
  const sw = Math.round(srcW * scale), sh = Math.round(srcH * scale)
  const ux0 = Math.min(...boxes.map((b) => b.x)), ux1 = Math.max(...boxes.map((b) => b.x + b.w))
  const uy0 = Math.min(...boxes.map((b) => b.y)), uy1 = Math.max(...boxes.map((b) => b.y + b.h))
  // The crop centres on the subject -- on the face when there is one, so a
  // narrow column never cuts through it.
  const face = boxes.filter((b) => b.label === "face").sort((a, b) => b.w * b.h - a.w * a.h)[0]
  const cxFrac = face ? face.x + face.w / 2 : (ux0 + ux1) / 2
  let left = Math.max(0, Math.min(sw - aw, Math.round(cxFrac * sw - aw / 2)))
  let top = Math.max(0, Math.min(sh - ah, Math.round(((uy0 + uy1) / 2) * sh - ah / 2)))
  const m = Math.round(SUBJECT_MARGIN * cv.w)
  // Would the crop cut a subject? (a hair of tolerance for box rounding)
  const tol = 0.01
  const cut = boxes.some((b) => b.x * sw < left - tol * sw || (b.x + b.w) * sw > left + aw + tol * sw || b.y * sh < top - tol * sh || (b.y + b.h) * sh > top + ah + tol * sh)
  if (opts.whole && cut) {
    const moved = wholeCrop(boxes, sw, sh, aw, ah, left, top, srcW / srcH / (aw / ah))
    if (!moved) return fitWhole(src, srcW, srcH, boxes, area, m)
    left = moved.left
    top = moved.top
  }
  const img = await sharp(src).resize(sw, sh).extract({ left, top, width: aw, height: ah }).removeAlpha().png().toBuffer()
  const subjects = boxes
    .map((b) => ({
      x0: Math.max(area.x0, area.x0 + b.x * sw - left - m),
      y0: Math.max(area.y0, area.y0 + b.y * sh - top - m),
      x1: Math.min(area.x1, area.x0 + (b.x + b.w) * sw - left + m),
      y1: Math.min(area.y1, area.y0 + (b.y + b.h) * sh - top + m),
      label: b.label,
    }))
    .filter((r) => r.x1 > r.x0 && r.y1 > r.y0)
    .map((r) => ({ x0: Math.round(r.x0), y0: Math.round(r.y0), x1: Math.round(r.x1), y1: Math.round(r.y1), label: r.label }))
  return { img, subjects }
}

/** How far a photo's shape may be from the canvas's and still fill it (a 2:3 photo on a 4:5 post, a 1:1 on a 4:5). */
const FILL_SHAPE_RATIO = 0.7

/**
 * A covering crop that keeps what must never be cut whole -- the face and the
 * product (without a product box, the outfit: torso and hips) -- for a photo
 * close to the canvas shape; the crop centred on those kept parts, as near
 * as it can get. The rest of a person (the feet) and empty edges may be trimmed. Null when the shapes are
 * too far apart or no crop keeps them whole. Exported for the tests.
 */
export function wholeCrop(boxes: SubjectBox[], sw: number, sh: number, aw: number, ah: number, left: number, top: number, shapeRatio: number): { left: number; top: number } | null {
  if (shapeRatio < FILL_SHAPE_RATIO || shapeRatio > 1 / FILL_SHAPE_RATIO) return null
  const hasProduct = boxes.some((b) => b.label === "product")
  const keep = boxes.filter((b) => b.label === "face" || b.label === "product" || b.label === "subject" || (!hasProduct && (b.label === "torso" || b.label === "hips")))
  if (keep.length === 0) return null
  const tol = 0.01
  // The offsets along one axis that keep every kept box inside the window.
  const range = (s: number, a: number, at: (b: SubjectBox) => [number, number]) => {
    const lo = Math.max(0, ...keep.map((b) => at(b)[1] * s - a - tol * s))
    const hi = Math.min(s - a, ...keep.map((b) => at(b)[0] * s + tol * s))
    return lo <= hi ? { lo, hi } : null
  }
  const x = range(sw, aw, (b) => [b.x, b.x + b.w])
  const y = range(sh, ah, (b) => [b.y, b.y + b.h])
  if (!x || !y) return null
  // Centred on what's kept (the face's headroom, not the feet), else the crop it came with.
  const mid = (s: number, a: number, at: (b: SubjectBox) => [number, number], fallback: number) =>
    s > a ? ((Math.min(...keep.map((b) => at(b)[0])) + Math.max(...keep.map((b) => at(b)[1]))) / 2) * s - a / 2 : fallback
  const cx = mid(sw, aw, (b) => [b.x, b.x + b.w], left)
  const cy = mid(sh, ah, (b) => [b.y, b.y + b.h], top)
  return { left: Math.round(Math.max(x.lo, Math.min(x.hi, cx))), top: Math.round(Math.max(y.lo, Math.min(y.hi, cy))) }
}

/** The whole photo fitted into `area` over a blurred, darkened cover of itself -- every subject in view. */
async function fitWhole(src: Buffer, srcW: number, srcH: number, boxes: SubjectBox[], area: Rect, m: number): Promise<{ img: Buffer; subjects: Rect[]; fitted: boolean }> {
  const aw = rw(area), ah = rh(area)
  const scale = Math.min(aw / srcW, ah / srcH)
  const fw = Math.max(1, Math.round(srcW * scale)), fh = Math.max(1, Math.round(srcH * scale))
  const ox = Math.round((aw - fw) / 2), oy = Math.round((ah - fh) / 2)
  const backdrop = await sharp(src).resize(aw, ah, { fit: "cover" }).blur(40).modulate({ brightness: 0.62 }).removeAlpha().png().toBuffer()
  const fg = await sharp(src).resize(fw, fh).removeAlpha().png().toBuffer()
  const img = await sharp(backdrop).composite([{ input: fg, left: ox, top: oy }]).png().toBuffer()
  const subjects = boxes.map((b) => ({
    x0: Math.round(Math.max(area.x0, area.x0 + ox + b.x * fw - m)),
    y0: Math.round(Math.max(area.y0, area.y0 + oy + b.y * fh - m)),
    x1: Math.round(Math.min(area.x1, area.x0 + ox + (b.x + b.w) * fw + m)),
    y1: Math.round(Math.min(area.y1, area.y0 + oy + (b.y + b.h) * fh + m)),
    label: b.label,
  })).filter((r) => r.x1 > r.x0 && r.y1 > r.y0)
  return { img, subjects, fitted: true }
}

/**
 * The subjects text and shade must never cover: the face and the product
 * (and anything unlabelled). Without a product box, the outfit itself -- the
 * torso and hips -- stands in for it. The rest of a person (legs, feet) and
 * the floor or wall around them may carry text when there's no other room.
 */
export function protectedSubjects(subjects: Rect[]): Rect[] {
  const hasProduct = subjects.some((r) => r.label === "product")
  return subjects.filter((r) => r.label !== "person" && (hasProduct ? r.label !== "torso" && r.label !== "hips" : true))
}

/**
 * The text half (zones()) that covers least of what matters when text can't
 * avoid the subject: the face counts most, then the product. Exported for the tests.
 */
export function leastCoveredZone(keep: Rect[], cv: FrameCanvas): "top" | "bottom" {
  const z = zones(cv)
  const cost = (y0: number, y1: number) => keep.reduce((sum, r) => {
    const overlap = Math.max(0, Math.min(r.x1, cv.w - cv.side) - Math.max(r.x0, cv.side)) * Math.max(0, Math.min(r.y1, y1) - Math.max(r.y0, y0))
    return sum + overlap * (r.label === "face" ? 4 : 1)
  }, 0)
  return cost(z.top.y0, z.top.y1) <= cost(z.bottom.y0, z.bottom.y1) ? "top" : "bottom"
}

/** Mean colour of `base` inside `r` (canvas pixels), 0-255 per channel. */
async function meanColor(base: Buffer, r: Rect, cv: FrameCanvas): Promise<[number, number, number] | null> {
  const left = Math.max(0, Math.min(cv.w - 1, Math.round(r.x0))), top = Math.max(0, Math.min(cv.h - 1, Math.round(r.y0)))
  const width = Math.max(1, Math.min(cv.w - left, Math.round(rw(r)))), height = Math.max(1, Math.min(cv.h - top, Math.round(rh(r))))
  try {
    const { channels } = await sharp(base).extract({ left, top, width, height }).removeAlpha().stats()
    return [channels[0]!.mean, channels[1]!.mean, channels[2]!.mean]
  } catch {
    return null
  }
}

/**
 * The dark neutral a shade is drawn in: the photo's own colour under the
 * text, mostly desaturated and taken down to near-black -- a warm photo gets
 * a warm dark, never the brand's deep colour tinting it.
 */
export function darkNeutralFrom(rgb: [number, number, number]): string {
  const gray = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")
  return `#${rgb.map((c) => hex((gray + (c - gray) * 0.4) * 0.2)).join("")}`
}

/** Where the drawn text is (its pixels' bounds), and whether it's light text. */
async function textBounds(layer: Buffer): Promise<{ r: Rect; light: boolean } | null> {
  const { data, info } = await sharp(layer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1, lum = 0, n = 0
  for (let y = 0; y < info.height; y += 2) {
    for (let x = 0; x < info.width; x += 2) {
      const i = (y * info.width + x) * 4
      const a = data[i + 3]!
      if (a <= 40) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      // The glyphs themselves, not their soft shadow / glow.
      if (a > 200) { lum += (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!) / 255; n++ }
    }
  }
  if (x1 < x0 || n === 0) return null
  return { r: { x0, y0, x1: x1 + 2, y1: y1 + 2 }, light: lum / n > 0.55 }
}

/**
 * A shade behind light text, only where the text is: edge = a soft band from
 * the nearest edge of the frame through the text (the set-straight styles);
 * scrim = stronger and local to the text block. Drawn in a dark neutral from
 * the photo under the text, and masked (feathered) off every protected subject
 * -- the product and the face stay exactly as photographed. Dark text on a
 * bright photo needs no shade and gets none.
 */
async function textShade(base: Buffer, textLayer: Buffer, protect: Rect[], cv: FrameCanvas, kind: "edge" | "scrim"): Promise<Buffer> {
  const text = await textBounds(textLayer)
  if (!text || !text.light) return base
  const t = text.r
  const pad = Math.max(48, Math.round(rh(t) * 0.5))
  const nearTop = t.y0 < cv.h * (kind === "edge" ? 0.3 : 0.2)
  const nearBottom = cv.h - t.y1 < cv.h * (kind === "edge" ? 0.3 : 0.2)
  const r: Rect = {
    x0: kind === "edge" ? -pad : t.x0 - pad,
    x1: kind === "edge" ? cv.w + pad : t.x1 + pad,
    y0: nearTop ? -pad : t.y0 - pad,
    y1: nearBottom ? cv.h + pad : t.y1 + pad,
  }
  const rgb = await meanColor(base, { x0: Math.max(0, t.x0 - pad), y0: Math.max(0, t.y0 - pad), x1: Math.min(cv.w, t.x1 + pad), y1: Math.min(cv.h, t.y1 + pad) }, cv)
  const color = darkNeutralFrom(rgb ?? [60, 60, 60])
  const opacity = kind === "edge" ? 0.5 : 0.66
  // Drawn at a quarter size and scaled up: it's all soft edges, and a full-size
  // blur this wide is slow.
  const k = 0.25
  const q = (v: number) => r1(v * k)
  const sw = Math.max(1, Math.round(cv.w * k)), sh = Math.max(1, Math.round(cv.h * k))
  const holes = protect.map((p) => `<rect x="${q(p.x0)}" y="${q(p.y0)}" width="${q(rw(p))}" height="${q(rh(p))}" fill="#000"/>`).join("")
  const svg = `<svg width="${sw}" height="${sh}" xmlns="http://www.w3.org/2000/svg"><defs>`
    + `<filter id="f" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${q(pad * 0.6)}"/></filter>`
    + `<filter id="h" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${q(34)}"/></filter>`
    + `<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="${sw}" height="${sh}"><rect width="${sw}" height="${sh}" fill="#fff"/><g filter="url(#h)">${holes}</g></mask>`
    + `</defs><g mask="url(#m)"><rect x="${q(r.x0)}" y="${q(r.y0)}" width="${q(rw(r))}" height="${q(rh(r))}" rx="${q(pad)}" fill="${color}" fill-opacity="${opacity}" filter="url(#f)"/></g></svg>`
  const layer = await sharp(Buffer.from(new Resvg(svg).render().asPng())).resize(cv.w, cv.h).png().toBuffer()
  return sharp(base).composite([{ input: layer }]).png().toBuffer()
}

/** The part of a region text may use: inside the safe area. */
function usable(r: Rect, cv: FrameCanvas): Rect {
  return { x0: r.x0, y0: Math.max(r.y0, cv.safeTop), x1: r.x1, y1: Math.min(r.y1, cv.h - cv.safeBottom) }
}

/** The smallest headline size that still reads: feed posts / slides, story frames. */
export const READABLE_HEADLINE_PX = { feed: 64, story: 84 } as const
const readablePx = (cv: FrameCanvas) => (cv.h >= 1900 ? READABLE_HEADLINE_PX.story : READABLE_HEADLINE_PX.feed)

/** The headline size a region allows (lib/image/story-frame-compositor.ts displayBlock's own fit). */
export type HeadlineMeasure = (w: number, h: number) => number

/**
 * A region holds the text readably: room for the script / body beside the
 * headline, and -- measured with the real words -- the headline at a
 * readable size. Without a measure, the old size rule.
 */
function textSize(r: Rect, cv: FrameCanvas, measure?: HeadlineMeasure, minShare = 0.24): number {
  const u = usable(r, cv)
  if (rw(u) < cv.w * 0.36 || rh(u) < cv.h * (measure ? minShare : 0.24)) return 0
  if (!measure) {
    const band = rw(u) >= cv.w * 0.9 && rh(u) >= cv.h * 0.3
    const column = rw(u) >= cv.w * 0.4 && rh(u) >= cv.h * 0.55
    return band || column ? readablePx(cv) : 0
  }
  return measure(rw(u) - 72, rh(u) * 0.42)
}

/**
 * The subject-free region where the headline reads biggest (inside the safe
 * area), or null when none holds it at a readable size. `minShare`: the
 * shortest region (share of the frame) worth measuring the real words in.
 */
export function freeRegion(subjects: Rect[], cv: FrameCanvas, measure?: HeadlineMeasure, minShare?: number): Rect | null {
  if (subjects.length === 0) return { x0: 0, y0: 0, x1: cv.w, y1: cv.h }
  const u = { x0: Math.min(...subjects.map((r) => r.x0)), y0: Math.min(...subjects.map((r) => r.y0)), x1: Math.max(...subjects.map((r) => r.x1)), y1: Math.max(...subjects.map((r) => r.y1)) }
  const candidates: Rect[] = [
    { x0: 0, y0: 0, x1: cv.w, y1: u.y0 },
    { x0: 0, y0: u.y1, x1: cv.w, y1: cv.h },
    { x0: 0, y0: 0, x1: u.x0, y1: cv.h },
    { x0: u.x1, y0: 0, x1: cv.w, y1: cv.h },
  ]
  const sized = candidates
    .filter((r) => !subjects.some((sub) => rectsIntersect(r, sub)))
    .map((r) => ({ r, size: textSize(r, cv, measure, minShare) }))
    .filter((c) => c.size >= readablePx(cv))
  if (sized.length === 0) return null
  return sized.reduce((a, b) => (b.size > a.size * 1.04 || (b.size >= a.size * 0.96 && rw(usable(b.r, cv)) * rh(usable(b.r, cv)) > rw(usable(a.r, cv)) * rh(usable(a.r, cv))) ? b : a)).r
}

/**
 * A studio / catalogue shot's subject without its plain background: the
 * background is everything connected to the photo's edge in (nearly) the
 * border colour -- so a white shirt inside the subject stays. Returns the
 * subject as an RGBA PNG trimmed to it, or null if nothing is left.
 */
export async function cutOut(src: Buffer, bg: [number, number, number]): Promise<{ png: Buffer; w: number; h: number } | null> {
  const SAMPLE = 360
  const { data, info } = await sharp(src).resize({ width: SAMPLE }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const w = info.width, h = info.height
  const isBg = new Uint8Array(w * h)
  // Studio backdrops fall off gently (vignette, floor): the fill follows
  // small steps from pixel to pixel, within a looser bound of the border colour.
  const toBg = (i: number) => Math.max(Math.abs(data[i * 3]! - bg[0]), Math.abs(data[i * 3 + 1]! - bg[1]), Math.abs(data[i * 3 + 2]! - bg[2]))
  const step = (i: number, j: number) => Math.max(Math.abs(data[i * 3]! - data[j * 3]!), Math.abs(data[i * 3 + 1]! - data[j * 3 + 1]!), Math.abs(data[i * 3 + 2]! - data[j * 3 + 2]!))
  const stack: number[] = []
  const seed = (i: number) => { if (!isBg[i] && toBg(i) <= 8) { isBg[i] = 1; stack.push(i) } }
  const grow = (from: number, j: number) => { if (!isBg[j] && step(from, j) <= 3 && toBg(j) <= 40) { isBg[j] = 1; stack.push(j) } }
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1) }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % w, y = (i / w) | 0
    if (x > 0) grow(i, i - 1)
    if (x < w - 1) grow(i, i + 1)
    if (y > 0) grow(i, i - w)
    if (y < h - 1) grow(i, i + w)
  }
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  const alpha = Buffer.alloc(w * h)
  for (let i = 0; i < w * h; i++) {
    // Faint floor shadow / halo next to the backdrop goes too; the box is
    // what clearly differs from it.
    if (isBg[i] || toBg(i) <= 12) continue
    alpha[i] = 255
    if (toBg(i) <= 30) continue
    const x = i % w, y = (i / w) | 0
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  if (x1 < x0 || (x1 - x0) * (y1 - y0) < w * h * 0.02) return null
  const meta = await sharp(src).metadata()
  const W = meta.width!, H = meta.height!
  // A soft edge, at full size.
  const mask = await sharp(alpha, { raw: { width: w, height: h, channels: 1 } }).blur(0.8).resize(W, H).extractChannel(0).raw().toBuffer()
  const rgb = await sharp(src).removeAlpha().raw().toBuffer()
  const px = Buffer.alloc(W * H * 4)
  for (let i = 0; i < W * H; i++) {
    px[i * 4] = rgb[i * 3]!
    px[i * 4 + 1] = rgb[i * 3 + 1]!
    px[i * 4 + 2] = rgb[i * 3 + 2]!
    px[i * 4 + 3] = mask[i]!
  }
  const rgba = await sharp(px, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()
  const left = Math.floor((x0 / w) * W), top = Math.floor((y0 / h) * H)
  const width = Math.min(W - left, Math.ceil(((x1 - x0 + 1) / w) * W)), height = Math.min(H - top, Math.ceil(((y1 - y0 + 1) / h) * H))
  return { png: await sharp(rgba).extract({ left, top, width, height }).png().toBuffer(), w: width, h: height }
}

/**
 * The clean style's catalog look (a studio shot): the product cut out and
 * standing centred in the lower part of a soft near-white tint of the brand's
 * base colour, a faint floor shadow, the top left free for the words.
 */
async function catalogCanvas(cut: { png: Buffer; w: number; h: number }, p: BrandPalette, cv: FrameCanvas): Promise<{ base: Buffer; subject: Rect }> {
  const maxW = Math.round(cv.w * 0.7)
  const bottom = cv.h - cv.safeBottom - Math.round(cv.h * 0.03)
  const maxH = Math.round(cv.h * 0.58)
  const scale = Math.min(maxW / cut.w, maxH / cut.h)
  const sw = Math.max(1, Math.round(cut.w * scale)), sh = Math.max(1, Math.round(cut.h * scale))
  const left = Math.round((cv.w - sw) / 2)
  const top = bottom - sh
  const img = await sharp(cut.png).resize(sw, sh).png().toBuffer()
  const bg = mixHex(p.base, "#ffffff", 0.6)
  const floor = mixHex(bg, p.deep, 0.3)
  const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg"><defs><filter id="b"><feGaussianBlur stdDeviation="18"/></filter></defs><rect width="${cv.w}" height="${cv.h}" fill="${bg}"/><ellipse cx="${left + sw / 2}" cy="${top + sh - 4}" rx="${sw * 0.38}" ry="${Math.max(14, sh * 0.02)}" fill="${floor}" fill-opacity="0.5" filter="url(#b)"/></svg>`
  const base = await sharp(Buffer.from(new Resvg(svg).render().asPng())).composite([{ input: img, left, top }]).png().toBuffer()
  return { base, subject: { x0: left, y0: top, x1: left + sw, y1: top + sh } }
}

/**
 * The cutout layout: the brand colour, the cut-out subject standing on one
 * side (the seed picks which) with a soft floor shadow, the other side free
 * for the text -- the annotated_product look for catalogue photography.
 */
async function cutoutCanvas(cut: { png: Buffer; w: number; h: number }, p: BrandPalette, rnd: () => number, cv: FrameCanvas): Promise<{ base: Buffer; subject: Rect }> {
  const right = rnd() < 0.6
  // Room for a 40% text column beside it, margin included.
  const areaW = Math.round(cv.w * 0.52)
  const maxH = cv.h - cv.safeTop - Math.round(cv.safeBottom * 0.4)
  const scale = Math.min(areaW / cut.w, maxH / cut.h)
  const sw = Math.max(1, Math.round(cut.w * scale)), sh = Math.max(1, Math.round(cut.h * scale))
  const left = right ? cv.w - sw - Math.round(cv.w * 0.02) : Math.round(cv.w * 0.02)
  const top = cv.h - Math.round(cv.safeBottom * 0.4) - sh
  const img = await sharp(cut.png).resize(sw, sh).png().toBuffer()
  const floor = mixHex(p.base, p.deep, 0.35)
  const shadow = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg"><defs><filter id="b"><feGaussianBlur stdDeviation="22"/></filter></defs><ellipse cx="${left + sw / 2}" cy="${top + sh - 6}" rx="${sw * 0.42}" ry="${Math.max(18, sh * 0.025)}" fill="${floor}" fill-opacity="0.55" filter="url(#b)"/></svg>`
  const wash = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="g" cx="${right ? 0.7 : 0.3}" cy="0.45" r="0.8"><stop offset="0%" stop-color="${mixHex(p.base, "#ffffff", 0.35)}"/><stop offset="100%" stop-color="${p.base}"/></radialGradient></defs><rect width="${cv.w}" height="${cv.h}" fill="url(#g)"/></svg>`
  const base = await sharp(Buffer.from(new Resvg(wash).render().asPng()))
    .composite([{ input: Buffer.from(new Resvg(shadow).render().asPng()) }, { input: img, left, top }]).png().toBuffer()
  return { base, subject: { x0: left, y0: top, x1: left + sw, y1: top + sh } }
}

/** Light film grain (seeded), overlay-blended around mid grey. */
async function withGrain(base: Buffer, amount: number, rnd: () => number, cv: FrameCanvas): Promise<Buffer> {
  const grain = Buffer.alloc(cv.w * cv.h * 3)
  for (let i = 0; i < cv.w * cv.h; i++) {
    const v = 128 + Math.round((rnd() - 0.5) * 2 * amount)
    grain[i * 3] = v
    grain[i * 3 + 1] = v
    grain[i * 3 + 2] = v
  }
  return sharp(base).composite([{ input: grain, raw: { width: cv.w, height: cv.h, channels: 3 }, blend: "overlay" }]).png().toBuffer()
}

/**
 * The frame's background and where its text goes. The photo is placed
 * around its subject (faces, torsos, hips, the product -- lib/image/
 * subject-boxes.ts); text goes only in the largest subject-free region.
 * When none holds the text at a readable size, the layout changes instead
 * of covering the subject: a tall subject gets the photo in a column with
 * the text on a brand-colour panel beside it (split), a wide one the text
 * on a band above or below it (band).
 */
async function compose(slide: StoryFrameSlide, p: BrandPalette, rnd: Rnd, cv: FrameCanvas, measure?: HeadlineMeasure): Promise<Composed> {
  // The set-straight post styles are clean photos: no grain.
  const straight = !!slide.post_style && slide.post_style !== "playful"
  const grainScale = straight ? 0 : 1
  const grained = (b: Buffer, amount: number, r: () => number, c: FrameCanvas) => (grainScale ? withGrain(b, amount, r, c) : Promise.resolve(b))
  const full: Rect = { x0: 0, y0: 0, x1: cv.w, y1: cv.h }
  const raw = slide.background_image_url ? await fetchImage(slide.background_image_url) : null
  let oriented: { data: Buffer; info: sharp.OutputInfo } | null = null
  if (raw) {
    try {
      oriented = await sharp(raw).rotate().png().toBuffer({ resolveWithObject: true })
    } catch {
      oriented = null
    }
  }
  if (!oriented) return { base: await grained(paletteGradient(p, cv), 16, rnd, cv), photo: false, subjects: [], region: full, layout: "full" }

  const src = oriented.data
  const { width: W, height: H } = oriented.info

  // A studio / catalogue shot is never used full-bleed: its subject is cut
  // out onto the brand colour, the text beside it.
  const plain = slide.photo_treatment === "full" ? null : await plainBackgroundColor(src).catch(() => null)
  const cut = plain ? await cutOut(src, plain).catch((err) => { console.error("[story-frame-compositor] cutout failed (full-bleed instead):", err instanceof Error ? err.message : err); return null }) : null
  if (cut) {
    const { base, subject } = slide.post_style === "clean" ? await catalogCanvas(cut, p, cv) : await cutoutCanvas(cut, p, rnd, cv)
    const m = Math.round(SUBJECT_MARGIN * cv.w)
    const subjects = [{ x0: Math.max(0, subject.x0 - m), y0: Math.max(0, subject.y0 - m), x1: Math.min(cv.w, subject.x1 + m), y1: Math.min(cv.h, subject.y1 + m) }]
    const sub = subjects[0]!
    const onRight = (sub.x0 + sub.x1) / 2 > cv.w / 2
    // Catalog (clean): the words always sit across the open top, above the product.
    const region = slide.post_style === "clean"
      ? { x0: 0, y0: 0, x1: cv.w, y1: sub.y0 }
      : freeRegion(subjects, cv, measure) ?? (onRight ? { x0: 0, y0: 0, x1: sub.x0, y1: cv.h } : { x0: sub.x1, y0: 0, x1: cv.w, y1: cv.h })
    return { base: await grained(base, 14, rnd, cv), photo: true, subjects, region, layout: "cutout" }
  }

  const boxes = await resolveSubjectBoxes(slide.background_image_url, src, slide.subject_boxes)
  const placed = await placePhoto(src, W, H, boxes, full, cv)
  // A slide planned as a split is one (the carousel's layout rhythm).
  const free = slide.layout_hint === "split" ? null : freeRegion(placed.subjects, cv, measure)
  if (free) {
    const base = await grained(placed.img, 22, rnd, cv)
    // The set-straight styles: a soft shade at the edge the text actually uses.
    return { base, photo: true, subjects: placed.subjects, region: free, layout: placed.subjects.length ? "free" : "full", ...(straight ? { shade: "edge" as const } : {}) }
  }

  // No room beside the whole subject, and not a planned split: the photo
  // stays full-bleed with the face and product whole. The words go where
  // they cover neither -- over the legs, the floor or the wall -- when that
  // part holds them readably, else in the photo's calmer half. Either way a
  // shade local to the text, never on the face or the product.
  if (slide.layout_hint !== "split") {
    const whole = await placePhoto(src, W, H, boxes, full, cv, { whole: true })
    const base = await grained(whole.img, 22, rnd, cv)
    const keep = protectedSubjects(whole.subjects)
    // A filled photo leaves a shorter band under the product: still taken
    // when the real words read there at a readable size.
    const around = keep.length < whole.subjects.length ? freeRegion(keep, cv, measure, 0.16) : null
    if (around) return { base, photo: true, subjects: keep, region: around, layout: "free", shade: "scrim" }
    return { base, photo: true, subjects: whole.subjects, region: full, layout: "full", shade: "scrim", zone: leastCoveredZone(keep, cv) }
  }

  // A planned split (a contrast slide): the photo on one side, the type on
  // the other -- the photo's subjects all whole in their side.
  const subs = placed.subjects.length ? placed.subjects : [{ x0: cv.w * 0.3, y0: 0, x1: cv.w * 0.7, y1: cv.h }]
  const ux0 = Math.min(...subs.map((r) => r.x0)), ux1 = Math.max(...subs.map((r) => r.x1))
  const uy0 = Math.min(...subs.map((r) => r.y0)), uy1 = Math.max(...subs.map((r) => r.y1))
  const tall = slide.layout_hint === "split" || uy1 - uy0 > (ux1 - ux0) * 1.1
  let panel: Rect, area: Rect
  if (tall) {
    const pw = Math.round(cv.w * 0.46)
    const panelLeft = (ux0 + ux1) / 2 > cv.w / 2
    panel = panelLeft ? { x0: 0, y0: 0, x1: pw, y1: cv.h } : { x0: cv.w - pw, y0: 0, x1: cv.w, y1: cv.h }
    area = panelLeft ? { x0: pw, y0: 0, x1: cv.w, y1: cv.h } : { x0: 0, y0: 0, x1: cv.w - pw, y1: cv.h }
  } else {
    const bh = Math.round(cv.h * 0.4)
    const bandTop = (uy0 + uy1) / 2 > cv.h / 2
    panel = bandTop ? { x0: 0, y0: 0, x1: cv.w, y1: bh } : { x0: 0, y0: cv.h - bh, x1: cv.w, y1: cv.h }
    area = bandTop ? { x0: 0, y0: bh, x1: cv.w, y1: cv.h } : { x0: 0, y0: 0, x1: cv.w, y1: cv.h - bh }
  }
  const inArea = await placePhoto(src, W, H, boxes, area, cv, { whole: true })
  const canvas = await sharp({ create: { width: cv.w, height: cv.h, channels: 3, background: p.base } })
    .composite([{ input: inArea.img, left: area.x0, top: area.y0 }]).png().toBuffer()
  return { base: await grained(canvas, 18, rnd, cv), photo: true, subjects: inArea.subjects, region: panel, layout: tall ? "split" : "band" }
}

/**
 * Type-led: the brand colour, the type in the top part, and below it a
 * supporting crop of the slide's photo (centred on its subject / face) or,
 * without one, a block in the brand's accent -- never an empty flat page.
 */
/** A close detail of a product photo (its fabric, its cut): a window around the product, never the whole shot again. */
async function detailCrop(url: string, bw: number, bh: number): Promise<Buffer | null> {
  const raw = await fetchImage(url)
  if (!raw) return null
  const { data, info } = await sharp(raw).rotate().png().toBuffer({ resolveWithObject: true })
  const W = info.width, H = info.height
  const boxes = await resolveSubjectBoxes(url, data, null)
  const box = boxes.find((b) => b.label === "product") ?? boxes.find((b) => b.label === "hips") ?? boxes.reduce<SubjectBox | null>((a, b) => (!a || b.w * b.h > a.w * a.h ? b : a), null)
  const cx = box ? (box.x + box.w / 2) * W : W / 2
  const cy = box ? (box.y + box.h / 2) * H : H / 2
  const aspect = bw / bh
  let cw = Math.max(240, Math.min(W, (box ? box.w * W : W * 0.6) * 1.1))
  let ch = cw / aspect
  if (ch > H) { ch = H; cw = ch * aspect }
  const left = Math.round(Math.max(0, Math.min(W - cw, cx - cw / 2)))
  const top = Math.round(Math.max(0, Math.min(H - ch, cy - ch / 2)))
  return sharp(data).extract({ left, top, width: Math.round(cw), height: Math.round(ch) }).resize(bw, bh, { fit: "cover" }).png().toBuffer()
}

/**
 * The type-led slide, always designed in the brand's own colours:
 * - its own photo (generated for this slide's point), as a rounded crop;
 * - else a close detail of a real product photo the carousel already uses;
 * - else a full-width band in the brand colour carrying the slide's line
 *   (and a listicle item's numeral) -- never an empty or neutral box.
 */
async function composeType(slide: StoryFrameSlide, p: BrandPalette, rnd: Rnd, cv: FrameCanvas): Promise<Composed & { bodyDrawn?: boolean }> {
  const block: Rect = { x0: cv.side, y0: Math.round(cv.h * 0.56), x1: cv.w - cv.side, y1: cv.h - Math.round(cv.safeBottom * 0.8) }
  const bw = rw(block), bh = rh(block), radius = 28
  const m = Math.round(SUBJECT_MARGIN * cv.w)
  let crop: Buffer | null = null
  try {
    const raw = slide.background_image_url ? await fetchImage(slide.background_image_url) : null
    if (raw) {
      const oriented = await sharp(raw).rotate().png().toBuffer({ resolveWithObject: true })
      const boxes = await resolveSubjectBoxes(slide.background_image_url, oriented.data, slide.subject_boxes)
      crop = (await placePhoto(oriented.data, oriented.info.width, oriented.info.height, boxes, { x0: 0, y0: 0, x1: bw, y1: bh }, cv)).img
    } else if (slide.detail_image_url) {
      crop = await detailCrop(slide.detail_image_url, bw, bh)
    }
  } catch {
    crop = null
  }
  if (crop) {
    const mask = Buffer.from(`<svg width="${bw}" height="${bh}" xmlns="http://www.w3.org/2000/svg"><rect width="${bw}" height="${bh}" rx="${radius}" fill="#fff"/></svg>`)
    const rounded = await sharp(crop).ensureAlpha().composite([{ input: mask, blend: "dest-in" }]).png().toBuffer()
    const canvas = await sharp({ create: { width: cv.w, height: cv.h, channels: 3, background: p.base } }).composite([{ input: rounded, left: block.x0, top: block.y0 }]).png().toBuffer()
    return {
      base: await withGrain(canvas, 12, rnd, cv),
      photo: true,
      subjects: [{ x0: block.x0, y0: block.y0 - m, x1: block.x1, y1: block.y1 }],
      region: { x0: 0, y0: 0, x1: cv.w, y1: block.y0 - m },
      layout: "type",
    }
  }

  // No photo at all: the brand-colour band, edge to edge, with the slide's
  // own line set large inside it (drawn here -- the frame then skips it).
  const band: Rect = { x0: 0, y0: Math.round(cv.h * 0.6), x1: cv.w, y1: cv.h }
  const { fill, ink } = typeBandColor(p)
  const displayId: FontId = frameDisplayFont(isFontId(slide.font_id) ? slide.font_id : DEFAULT_FONT_ID)
  const { box, fontFiles } = await loadFonts(displayId)
  const pad = cv.side + 16
  const numeral = listItemNumeral(slide)
  const numSize = Math.round(rh(band) * 0.5)
  const textW = cv.w - pad * 2 - (numeral ? Math.round(numSize * 1.1) : 0)
  const line = clean(slide.body)
  let size = 58
  let lines = line ? wrap(box, line, size, textW) : []
  while (size > 40 && lines.length > 3) { size -= 4; lines = wrap(box, line, size, textW) }
  lines = lines.slice(0, 3)
  // The rule and the line, centred in the band above the safe bottom.
  const blockH = 10 + 44 + lines.length * size * 1.22
  const ruleY = Math.round(band.y0 + Math.max(56, (rh(band) - cv.safeBottom * 0.5 - blockH) / 2))
  const textTop = ruleY + 10 + 44 - size * 0.2
  const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg">`
    + `<rect x="${band.x0}" y="${band.y0}" width="${rw(band)}" height="${rh(band)}" fill="${fill}"/>`
    + `<rect x="${pad}" y="${ruleY}" width="${Math.round(cv.w * 0.12)}" height="10" rx="5" fill="${ink}"/>`
    + lines.map((l, i) => `<text x="${pad}" y="${r1(textTop + size + i * size * 1.22)}" font-family="${family(BOX_FONT)}" font-size="${size}" font-weight="700" fill="${ink}">${esc(l)}</text>`).join("")
    + (numeral ? `<text x="${cv.w - pad}" y="${r1(band.y0 + 64 + numSize * 0.86)}" text-anchor="end" font-family="${family(displayId)}" font-size="${numSize}" font-weight="700" fill="${ink}">${numeral}</text>` : "")
    + `</svg>`
  const layer = Buffer.from(new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY_NAME[BOX_FONT] } }).render().asPng())
  const canvas = await sharp({ create: { width: cv.w, height: cv.h, channels: 3, background: p.base } }).composite([{ input: layer }]).png().toBuffer()
  return {
    base: await withGrain(canvas, 12, rnd, cv),
    photo: true,
    subjects: [{ x0: 0, y0: band.y0 - m, x1: cv.w, y1: cv.h }],
    region: { x0: 0, y0: 0, x1: cv.w, y1: band.y0 - m },
    layout: "type",
    bodyDrawn: true,
  }
}


// ─── Text treatment over the photo ──────────────────────────────────────────

type Zone = "top" | "bottom"
function zones(cv: FrameCanvas): Record<Zone, { y0: number; y1: number }> {
  // A region beside the subject is already the calm part: all of it, either way.
  if (cv.single) {
    const all = { y0: cv.safeTop + 10, y1: cv.h - cv.safeBottom - 10 }
    return { top: all, bottom: all }
  }
  return {
    top: { y0: cv.safeTop + 30, y1: Math.round(cv.h * 0.5) },
    bottom: { y0: Math.round(cv.h * 0.5), y1: cv.h - cv.safeBottom - 30 },
  }
}

interface Ink {
  /** Text colour and the filter id that sets it off the photo. */
  color: string
  filter: "sh" | "glow"
  light: boolean
}

/** Light text on a dark region (soft shadow), dark text on a bright one (soft glow). */
function inkFor(stats: RegionStats | null, p: BrandPalette): Ink {
  const light = !stats || stats.high < 0.62 || stats.mean < 0.42
  return light ? { color: "#ffffff", filter: "sh", light } : { color: ensureContrast(p.deep, "#f2f2f2", AA_BODY), filter: "glow", light }
}

const BANDS = 8

/** The photo's luminance per horizontal band of `area` (fractions of the canvas). */
async function bandStats(base: Buffer, area = { x: 0, y: 0, w: 1, h: 1 }): Promise<(RegionStats | null)[]> {
  const out: (RegionStats | null)[] = []
  for (let i = 0; i < BANDS; i++) out.push(await regionLuminance(base, { x: area.x + area.w * 0.04, y: area.y + (area.h * i) / BANDS, w: area.w * 0.92, h: area.h / BANDS }).catch(() => null))
  return out
}

/** Combined stats for the bands a span [y0, y1] covers: brightest high, darkest low, average mean, widest spread. */
function spanStats(bands: (RegionStats | null)[], y0: number, y1: number, cv: FrameCanvas): RegionStats | null {
  const from = Math.max(0, Math.floor((Math.min(y0, y1) / cv.h) * BANDS))
  const to = Math.min(BANDS - 1, Math.floor((Math.max(y0, y1) / cv.h) * BANDS))
  const hit = bands.slice(from, to + 1).filter((b): b is RegionStats => !!b)
  if (hit.length === 0) return null
  return {
    mean: hit.reduce((a, b) => a + b.mean, 0) / hit.length,
    std: Math.max(...hit.map((b) => b.std)),
    low: Math.min(...hit.map((b) => b.low)),
    high: Math.max(...hit.map((b) => b.high)),
  }
}

const FILTERS = `<defs>
<filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur in="SourceAlpha" stdDeviation="16"/><feOffset dy="5" result="b"/><feFlood flood-color="#000000" flood-opacity="0.5"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur in="SourceAlpha" stdDeviation="14" result="b"/><feFlood flood-color="#ffffff" flood-opacity="0.75"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<filter id="shs" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur in="SourceAlpha" stdDeviation="10"/><feOffset dy="3" result="b"/><feFlood flood-color="#000000" flood-opacity="0.32"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<filter id="glows" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur in="SourceAlpha" stdDeviation="9" result="b"/><feFlood flood-color="#ffffff" flood-opacity="0.5"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="9"/><feOffset dy="7" result="b"/><feFlood flood-color="#000000" flood-opacity="0.32"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs>`

// ─── Fonts ──────────────────────────────────────────────────────────────────

interface Fonts {
  displayId: FontId
  display: fontkit.Font
  script: fontkit.Font
  box: fontkit.Font
  /** A feed post's style family; null = the hand-made look (rotation, script line, underline). */
  style?: PostStyle | null
}

/** Set straight: no rotation, no jitter, no underline, a small caps line in place of the script. */
const isSetStraight = (f: Fonts) => !!f.style && f.style !== "playful"

/** The display face for a post style: bold = condensed caps, editorial = serif, clean = the brand's sans (Inter by default). */
export function styleDisplayFont(style: PostStyle | null | undefined, brandFont: FontId): FontId {
  if (style === "bold") return "anton"
  if (style === "editorial") return "playfair"
  if (style === "clean") return brandFont === "quicksand" ? "quicksand" : "inter"
  return frameDisplayFont(brandFont)
}

/** How tall the headline may grow (share of the frame) in each style; the hand-made look keeps the frame's own. */
const STYLE_HEIGHT_SHARE: Partial<Record<PostStyle, number>> = { clean: 0.11, editorial: 0.17 }

const family = (id: FontId) => `'${FONT_FAMILY_NAME[id]}', sans-serif`
/** Condensed display faces read as posters in caps; the others keep their case. */
const displayCase = (id: FontId, s: string) => (id === "anton" ? s.toUpperCase() : s)
const displayLineHeight = (id: FontId) => (id === "anton" ? 0.94 : 1.04)

// ─── Display words: 1-3 huge words, 25-35% of the frame height ─────────────

interface Block {
  svg: string
  top: number
  bottom: number
  left: number
  right: number
  align: Align
}

/**
 * The headline's line breaks and size: at most `maxLines` lines with
 * balanced lengths (the split that keeps the longest line shortest), at
 * the size that fills `maxW` x `maxH` -- fewer lines unless more are
 * clearly bigger. Exported for the tests and the region choice.
 */
export function fitHeadline(font: fontkit.Font, displayId: FontId, text: string, maxW: number, maxH: number, maxLines = 3): { lines: string[]; size: number } {
  const words = displayCase(displayId, text).split(/\s+/).filter(Boolean)
  if (words.length === 0 || maxW <= 0 || maxH <= 0) return { lines: [], size: 0 }
  const lh = displayLineHeight(displayId)
  const width = (line: string) => Math.max(1, measureTextWidth(font, line, 1))
  let best = { lines: [words.join(" ")], size: 0 }
  for (let n = 1; n <= Math.min(maxLines, words.length); n++) {
    const lines = balancedLines(words, n, width)
    const size = Math.min(maxW / Math.max(...lines.map(width)), maxH / (n * lh))
    if (size > best.size * 1.06) best = { lines, size }
  }
  return { lines: best.lines, size: Math.floor(best.size) }
}

/** `words` in exactly `n` lines, the longest as short as possible (small DP -- headlines are short). */
function balancedLines(words: string[], n: number, width: (line: string) => number): string[] {
  const m = words.length
  const seg = (i: number, j: number) => width(words.slice(i, j).join(" "))
  // cost[k][j]: best max width putting words[0..j) on k lines.
  const cost: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(Infinity))
  const cut: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0))
  cost[0]![0] = 0
  for (let k = 1; k <= n; k++) {
    for (let j = k; j <= m; j++) {
      for (let i = k - 1; i < j; i++) {
        const c = Math.max(cost[k - 1]![i]!, seg(i, j))
        if (c < cost[k]![j]!) { cost[k]![j] = c; cut[k]![j] = i }
      }
    }
  }
  const lines: string[] = []
  let j = m
  for (let k = n; k >= 1; k--) {
    const i = cut[k]![j]!
    lines.unshift(words.slice(i, j).join(" "))
    j = i
  }
  return lines
}

/** Where a line placed beside a block starts and how it anchors, following the block's alignment. */
function besideBlock(block: Block, offset: number): { x: number; anchor: Align } {
  if (block.align === "end") return { x: block.right - offset, anchor: "end" }
  if (block.align === "middle") return { x: (block.left + block.right) / 2, anchor: "middle" }
  return { x: block.left + offset, anchor: "start" }
}

/**
 * The display words: at most 3 lines with balanced lengths, sized to fill
 * the zone (up to `heightShare` of the frame -- more in a region cut out
 * beside the subject, which is all the headline's), aligned to the region
 * (cv.align: left, right or centred), anchored to the zone's top or bottom
 * and rotated a couple of degrees.
 */
function displayBlock(cv: FrameCanvas, f: Fonts, words: string, zone: { y0: number; y1: number }, anchor: Zone, ink: Ink, rnd: () => number, heightShare = 0.3, accent?: { color: string | null; underline: string }): Block {
  const straight = isSetStraight(f)
  const styleShare = f.style ? STYLE_HEIGHT_SHARE[f.style] : undefined
  const share = styleShare !== undefined ? Math.min(heightShare, styleShare) * (cv.single ? 1.6 : 1) : cv.single ? Math.max(heightShare, 0.42) : heightShare
  // Clean and editorial words stay narrower than the frame, so the photo breathes.
  const maxW = (cv.w - cv.side * 2 - 12) * (f.style === "clean" ? 0.72 : f.style === "editorial" ? 0.86 : 1)
  const fitted = fitHeadline(f.display, f.displayId, words, maxW, Math.min(cv.h * share, zone.y1 - zone.y0))
  const lines = fitted.lines
  // One type scale across a carousel: never bigger than its shared cap.
  const size = Math.min(fitted.size, cv.maxHeadline ?? Infinity)
  const lh = displayLineHeight(f.displayId)
  const blockH = lines.length * size * lh
  const widths = lines.map((l) => measureTextWidth(f.display, l, size))
  const blockW = widths.length ? Math.max(...widths) : 0
  // Editorial centres over a full-frame photo, like a magazine cover.
  const align: Align = f.style === "editorial" && !cv.align ? "middle" : cv.align ?? "start"
  const jitter = straight ? 0 : Math.max(0, Math.round(rnd() * 24))
  const left = align === "middle" ? (cv.w - blockW) / 2 : align === "end" ? cv.w - cv.side - blockW - jitter : cv.side + jitter
  const top = anchor === "top" ? zone.y0 + (straight ? 0 : Math.round(rnd() * 30)) : zone.y1 - blockH - (straight ? 0 : Math.round(rnd() * 30))
  const angle = straight ? 0 : (rnd() < 0.5 ? -1 : 1) * (0.6 + rnd() * 1.2)
  const cx = left + blockW / 2
  const cy = top + blockH / 2
  // The brand-colour word: the last line in accent / pop when it reads, else
  // white with an accent underline beneath it.
  const last = lines.length - 1
  let underline = ""
  const text = lines.map((l, i) => {
    const x = align === "middle" ? left + (blockW - widths[i]!) / 2 : align === "end" ? left + blockW - widths[i]! : left
    const y = top + size * (i * lh + 0.86)
    const fill = accent && i === last && accent.color && (!straight || f.style === "bold") ? accent.color : ink.color
    if (accent && i === last && !accent.color && !straight) underline = `<rect data-underline="1" x="${r1(x)}" y="${r1(y + size * 0.08)}" width="${r1(widths[i]!)}" height="${r1(Math.max(10, size * 0.09))}" rx="${r1(size * 0.04)}" fill="${accent.underline}"/>`
    return `<text x="${r1(x)}" y="${r1(y)}" font-family="${family(f.displayId)}" font-size="${size}" font-weight="700" fill="${fill}">${esc(l)}</text>`
  }).join("")
  return { svg: `<g transform="rotate(${r1(angle)} ${r1(cx)} ${r1(cy)})" filter="url(#${ink.filter})">${underline}${text}</g>`, top, bottom: top + blockH, left, right: left + blockW, align }
}

/** One handwritten line in the script face, rotated a few degrees. */
function scriptLine(cv: FrameCanvas, f: Fonts, text: string, x: number, y: number, color: string, filter: string, rnd: () => number, size = 88, anchor: Align = "start"): { svg: string; width: number } {
  const t = clean(text)
  if (!t) return { svg: "", width: 0 }
  if (isSetStraight(f)) return kickerLine(cv, f, t, x, y, color, filter, anchor)
  // From where it starts to the frame's edge; too long for one line at a
  // readable size (a narrow region beside the subject) -> two lines.
  const room = Math.max(120, anchor === "middle" ? cv.w - cv.side * 2 : (anchor === "end" ? x : cv.w - x) - cv.side)
  let s = size
  while (s > 56 && measureTextWidth(f.script, t, s) > room) s -= 4
  let lines = [t]
  if (measureTextWidth(f.script, t, s) > room) {
    s = Math.max(48, s)
    // Smaller until it's two lines -- a third line's words are never dropped.
    lines = wrap(f.script, t, s, room)
    while (s > 40 && (lines.length > 2 || lines.some((l) => measureTextWidth(f.script, l, s) > room))) { s -= 4; lines = wrap(f.script, t, s, room) }
    if (lines.length > 2) lines = [lines[0]!, lines.slice(1).join(" ")]
  }
  const width = Math.max(...lines.map((l) => measureTextWidth(f.script, l, s)))
  const angle = (rnd() < 0.5 ? -1 : 1) * (2 + rnd() * 3)
  const ax = anchor === "end" ? x - width : anchor === "middle" ? x - width / 2 : x
  // A wrapped line in the lower half grows upward, away from what sits under it.
  // Then the whole thing inside the safe area -- glyphs rise ~0.8 of the size above the baseline.
  const grown = y > cv.h / 2 ? y - (lines.length - 1) * s * 0.98 : y
  const firstY = Math.min(Math.max(grown, cv.safeTop + s * 0.85), cv.h - cv.safeBottom - s * 0.3 - (lines.length - 1) * s * 0.98)
  const svgLines = lines.map((l, i) => `<text x="${r1(anchor === "end" ? ax + width - measureTextWidth(f.script, l, s) : anchor === "middle" ? ax + (width - measureTextWidth(f.script, l, s)) / 2 : ax)}" y="${r1(firstY + i * s * 0.98)}" font-family="${family(SCRIPT_FONT)}" font-size="${s}" font-weight="700" fill="${color}">${esc(l)}</text>`).join("")
  return {
    svg: `<g transform="rotate(${r1(angle)} ${r1(ax + width / 2)} ${r1(y)})" filter="url(#${filter})">${svgLines}</g>`,
    width,
  }
}

/** KICKER_PX: the small caps line that replaces the script line in the set-straight styles. */
const KICKER_PX = 30
const KICKER_TRACKING = 0.16

/** The script line set straight: small spaced capitals in the sans, one line (smaller until it fits). */
function kickerLine(cv: FrameCanvas, f: Fonts, text: string, x: number, y: number, color: string, filter: string, anchor: Align): { svg: string; width: number } {
  const t = text.toUpperCase()
  const room = Math.max(160, anchor === "middle" ? cv.w - cv.side * 2 : (anchor === "end" ? x : cv.w - x) - cv.side)
  const widthAt = (s: number) => measureTextWidth(f.box, t, s) + t.length * s * KICKER_TRACKING
  let s = KICKER_PX
  while (s > 20 && widthAt(s) > room) s -= 2
  const width = widthAt(s)
  const ax = anchor === "end" ? x - width : anchor === "middle" ? x - width / 2 : x
  const yy = Math.min(Math.max(y, cv.safeTop + s), cv.h - cv.safeBottom - s * 0.3)
  return {
    svg: `<text x="${r1(ax)}" y="${r1(yy)}" font-family="${family(BOX_FONT)}" font-size="${s}" font-weight="700" letter-spacing="${r1(s * KICKER_TRACKING)}" fill="${color}" filter="url(#${filter})">${esc(t)}</text>`,
    width,
  }
}

/** Whether `color` clears 3:1 against the photo strip it crosses (light text vs its brightest parts, dark vs its darkest). */
function readsOver(color: string, ink: Ink, stats: RegionStats | null, fallbackBg: string): boolean {
  if (!stats) return hexContrast(color, fallbackBg) >= AA_GRAPHIC
  const L = hexLuminance(color)
  const against = ink.light ? stats.high : stats.low
  const ratio = (Math.max(L, against) + 0.05) / (Math.min(L, against) + 0.05)
  return (ink.light ? L > against : L < against) && ratio >= AA_GRAPHIC
}

/**
 * A brand colour for script lines / arrows / an accent word: pop when it
 * reads, else pop deepened (on light) or lifted (on dark) until it does,
 * else accent -- the brand colour is always there, not plain ink.
 */
function brandColorOver(p: BrandPalette, ink: Ink, stats: RegionStats | null): string | null {
  // Without a photo the frame is the palette gradient (deep into accent).
  const bg = mixHex(p.deep, p.accent, 0.3)
  if (readsOver(p.pop, ink, stats, bg)) return p.pop
  // Pop first even when it needs deepening / lifting to read; then accent.
  const behind = ink.light ? (stats ? mixHex("#000000", "#ffffff", Math.min(stats.high, 0.35)) : bg) : (stats ? mixHex("#000000", "#ffffff", Math.max(stats.low, 0.85)) : "#f2f2f2")
  const adjusted = ensureContrast(p.pop, behind, AA_GRAPHIC + 0.5)
  if (readsOver(adjusted, ink, stats, bg)) return adjusted
  return readsOver(p.accent, ink, stats, bg) ? p.accent : null
}

/** The script line's colour: the brand's pop or accent when one reads over the photo it crosses, else the ink. */
function scriptColor(p: BrandPalette, ink: Ink, stats: RegionStats | null): string {
  return brandColorOver(p, ink, stats) ?? ink.color
}

/** Clamp a text block's vertical span into the safe area. */
const clampY = (cv: FrameCanvas, y: number) => Math.max(cv.safeTop + 20, Math.min(cv.h - cv.safeBottom - 20, y))

// ─── Decorations ────────────────────────────────────────────────────────────

/** A hand-drawn arrow from (x1,y1) toward (x2,y2) -- annotated_product's own drawing, thicker. */
const arrow = (x1: number, y1: number, x2: number, y2: number, bow: number, color: string, filter: string) =>
  `<g filter="url(#${filter})">${handArrow(x1, y1, x2, y2, bow, color, 7)}</g>`

// ─── Frames ─────────────────────────────────────────────────────────────────

interface Ctx {
  /** The canvas this frame is drawn on (story or feed). */
  cv: FrameCanvas
  f: Fonts
  p: BrandPalette
  rnd: () => number
  stats: Record<Zone, RegionStats | null>
  bands: (RegionStats | null)[]
  /** The zones calmZone picked, in order -- and, on the shaded pass, the ones to pick again. */
  zoneLog: Zone[]
  zoneReplay?: Zone[]
  /** Text over the subject: the half that covers least of the face and product, whatever is calmer. */
  zoneForce?: Zone
}


export const LOGO_POSITIONS = ["auto", "top-left", "top-right", "bottom-left", "bottom-right"] as const
/** The corners "auto" tries, in order, so a brand's posts put the logo in the same spot (headlines sit at the top, so bottom-right first). */
export const AUTO_LOGO_ORDER: readonly Exclude<LogoPosition, "auto">[] = ["bottom-right", "top-right", "bottom-left", "top-left"]
export type LogoPosition = (typeof LOGO_POSITIONS)[number]

/** The logo's box: about 8% of the canvas width at medium (brands.logo_size); a wide wordmark gets up to twice that, kept as short. */
function logoBox(cv: FrameCanvas, aspect: number, size: LogoSizeOption = "medium"): { w: number; h: number } {
  const unit = Math.round(cv.w * (LOGO_SIZE_SCALE[size] ?? LOGO_SIZE_SCALE.medium))
  const w = aspect > 2 ? Math.min(unit * 2, Math.round(unit * 0.55 * aspect)) : unit
  return { w, h: Math.max(1, Math.round(w / aspect)) }
}

/** A logo file at its mark size, and its mean luminance (0 dark .. 1 light). Null if unreadable. */
async function logoImage(url: string | null | undefined, cv: FrameCanvas, size: LogoSizeOption = "medium"): Promise<{ png: Buffer; w: number; h: number; lum: number } | null> {
  if (!url) return null
  const bytes = await fetchImage(url)
  if (!bytes) return null
  try {
    const meta = await sharp(bytes).metadata()
    const { w, h } = logoBox(cv, (meta.width ?? 1) / Math.max(1, meta.height ?? 1), size)
    const png = await sharp(bytes).resize(w, h, { fit: "inside" }).ensureAlpha().png().toBuffer()
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
    let sum = 0, n = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 128) continue
      sum += (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!) / 255
      n++
    }
    return { png, w: info.width, h: info.height, lum: n ? sum / n : 0.5 }
  } catch {
    return null
  }
}

/**
 * The brand mark, placed after the text: the logo (or the brand's name
 * without one) in a corner inside the safe area that has no text and no
 * subject in it -- the chosen position when it's free, else ("auto") the
 * free corner farthest from the text. No free corner = no mark (it never
 * covers the text, a face or the product). The logo or its contrast
 * variant, whichever reads on the photo there.
 */
async function placeMark(slide: StoryFrameSlide, overlay: Buffer, base: Buffer, subjects: Rect[], cv: FrameCanvas, displayId: FontId, display: fontkit.Font, fontFiles: string[]): Promise<Buffer> {
  const size = slide.logo_size ?? "medium"
  const logo = await logoImage(slide.logo_url, cv, size)
  const variant = logo ? await logoImage(slide.logo_variant_url, cv, size) : null
  const name = logo ? "" : clean(slide.brand_name)
  if (!logo && !name) return overlay
  const nameSize = Math.round(cv.w * 0.034)
  const mw = logo ? logo.w : Math.min(Math.round(measureTextWidth(display, displayCase(displayId, name), nameSize)), Math.round(cv.w * 0.3))
  const mh = logo ? logo.h : Math.round(nameSize * 1.1)
  const m = Math.round(cv.w * 0.06)
  const xs = { left: Math.max(m, 40), right: cv.w - Math.max(m, 40) - mw }
  const ys = { top: cv.safeTop + 20, bottom: cv.h - cv.safeBottom - 20 - mh }
  const corners: { pos: LogoPosition; r: Rect }[] = [
    { pos: "top-left", r: { x0: xs.left, y0: ys.top, x1: xs.left + mw, y1: ys.top + mh } },
    { pos: "top-right", r: { x0: xs.right, y0: ys.top, x1: xs.right + mw, y1: ys.top + mh } },
    { pos: "bottom-left", r: { x0: xs.left, y0: ys.bottom, x1: xs.left + mw, y1: ys.bottom + mh } },
    { pos: "bottom-right", r: { x0: xs.right, y0: ys.bottom, x1: xs.right + mw, y1: ys.bottom + mh } },
  ]
  // Where the text is: its pixels (a little margin around each corner box).
  const { data, info } = await sharp(overlay).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const pad = 24
  const busy = (r: Rect) => {
    for (let y = Math.max(0, r.y0 - pad); y < Math.min(info.height, r.y1 + pad); y += 2) {
      for (let x = Math.max(0, r.x0 - pad); x < Math.min(info.width, r.x1 + pad); x += 2) if (data[(y * info.width + x) * 4 + 3]! > 40) return true
    }
    return false
  }
  let sx = 0, sy = 0, n = 0
  for (let y = 0; y < info.height; y += 6) for (let x = 0; x < info.width; x += 6) if (data[(y * info.width + x) * 4 + 3]! > 40) { sx += x; sy += y; n++ }
  const text = n ? { x: sx / n, y: sy / n } : { x: cv.w / 2, y: cv.h / 2 }
  const free = corners.filter((c) => !busy(c.r) && !subjects.some((sub) => rectsIntersect(c.r, sub)))
  if (free.length === 0) return overlay
  const wanted = slide.logo_position && slide.logo_position !== "auto" ? free.find((c) => c.pos === slide.logo_position) : undefined
  // "auto": the first free corner in one fixed order, so the logo sits in
  // the same spot across a brand's grid; a chosen corner that's taken falls
  // back to the free corner farthest from the text.
  const dist = (c: { r: Rect }) => Math.hypot((c.r.x0 + c.r.x1) / 2 - text.x, (c.r.y0 + c.r.y1) / 2 - text.y)
  const auto = slide.logo_position && slide.logo_position !== "auto" ? undefined : AUTO_LOGO_ORDER.map((pos) => free.find((c) => c.pos === pos)).find(Boolean)
  const at = wanted ?? auto ?? free.reduce((a, b) => (dist(b) > dist(a) ? b : a))
  // The photo under the corner decides light or dark.
  const under = await regionLuminance(base, { x: at.r.x0 / cv.w, y: at.r.y0 / cv.h, w: mw / cv.w, h: mh / cv.h }).catch(() => null)
  const bgLum = under?.mean ?? 0.5
  if (logo) {
    const pick = variant && Math.abs(variant.lum - bgLum) > Math.abs(logo.lum - bgLum) ? variant : logo
    return sharp(overlay).composite([{ input: pick.png, left: Math.round(at.r.x0 + (mw - pick.w) / 2), top: Math.round(at.r.y0 + (mh - pick.h) / 2) }]).png().toBuffer()
  }
  const color = bgLum < 0.5 ? "#ffffff" : "#111111"
  const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg"><text x="${at.r.x0}" y="${r1(at.r.y0 + nameSize * 0.9)}" font-family="${family(displayId)}" font-size="${nameSize}" font-weight="700" fill="${color}">${esc(displayCase(displayId, name))}</text></svg>`
  const layer = Buffer.from(new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY_NAME[displayId] } }).render().asPng())
  return sharp(overlay).composite([{ input: layer }]).png().toBuffer()
}

/**
 * A small text label (a carousel's "2/5" counter, the cover's swipe cue) in
 * a free corner -- the preferred one when it's free, never over text, the
 * mark or the subject; no free corner = no label.
 */
async function placeLabel(text: string, prefer: LogoPosition, overlay: Buffer, base: Buffer, subjects: Rect[], cv: FrameCanvas, box: fontkit.Font, fontFiles: string[], arrow = false, region?: Rect): Promise<{ overlay: Buffer; placed: boolean }> {
  const size = Math.round(cv.w * 0.026)
  const arrowW = arrow ? Math.round(size * 1.3) : 0
  const w = Math.round(measureTextWidth(box, text, size)) + arrowW
  const h = Math.round(size * 1.2)
  const m = Math.max(Math.round(cv.w * 0.06), 40)
  const cx = Math.round((cv.w - w) / 2)
  // The text region's own corners too (a split's text panel, a band).
  const rx1 = region ? Math.min(region.x1, cv.w) - m : cv.w - m
  const rx0 = region ? Math.max(region.x0, 0) + m : m
  const ry0 = region ? Math.max(region.y0, cv.safeTop) + 20 : cv.safeTop + 20
  const ry1 = region ? Math.min(region.y1, cv.h - cv.safeBottom) - 20 : cv.h - cv.safeBottom - 20
  const spots: Record<Exclude<LogoPosition, "auto"> | "top-center" | "bottom-center" | "region-top" | "region-bottom" | "region-top-start" | "region-bottom-start", Rect> = {
    "region-top": { x0: rx1 - w, y0: ry0, x1: rx1, y1: ry0 + h },
    "region-bottom": { x0: rx1 - w, y0: ry1 - h, x1: rx1, y1: ry1 },
    "region-top-start": { x0: rx0, y0: ry0, x1: rx0 + w, y1: ry0 + h },
    "region-bottom-start": { x0: rx0, y0: ry1 - h, x1: rx0 + w, y1: ry1 },
    "top-center": { x0: cx, y0: cv.safeTop + 20, x1: cx + w, y1: cv.safeTop + 20 + h },
    "bottom-center": { x0: cx, y0: cv.h - cv.safeBottom - 20 - h, x1: cx + w, y1: cv.h - cv.safeBottom - 20 },
    "top-left": { x0: m, y0: cv.safeTop + 20, x1: m + w, y1: cv.safeTop + 20 + h },
    "top-right": { x0: cv.w - m - w, y0: cv.safeTop + 20, x1: cv.w - m, y1: cv.safeTop + 20 + h },
    "bottom-left": { x0: m, y0: cv.h - cv.safeBottom - 20 - h, x1: m + w, y1: cv.h - cv.safeBottom - 20 },
    "bottom-right": { x0: cv.w - m - w, y0: cv.h - cv.safeBottom - 20 - h, x1: cv.w - m, y1: cv.h - cv.safeBottom - 20 },
  }
  const { data, info } = await sharp(overlay).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const busy = (r: Rect) => {
    for (let y = Math.max(0, r.y0 - 16); y < Math.min(info.height, r.y1 + 16); y += 2) {
      for (let x = Math.max(0, r.x0 - 16); x < Math.min(info.width, r.x1 + 16); x += 2) if (data[(y * info.width + x) * 4 + 3]! > 40) return true
    }
    return false
  }
  // The corners first, then the middle of the top / bottom edge.
  const order = [prefer, "top-right", "bottom-right", "top-left", "bottom-left", "region-top", "region-bottom", "region-bottom-start", "region-top-start", "bottom-center", "top-center"] as (keyof typeof spots)[]
  const pos = order.find((o) => o !== ("auto" as string) && !busy(spots[o]) && !subjects.some((sub) => rectsIntersect(spots[o], sub)))
  if (!pos) return { overlay, placed: false }
  const r = spots[pos]
  const under = await regionLuminance(base, { x: r.x0 / cv.w, y: r.y0 / cv.h, w: w / cv.w, h: h / cv.h }).catch(() => null)
  const color = (under?.mean ?? 0.5) < 0.5 ? "#ffffff" : "#1a1a1a"
  const tw = w - arrowW
  const arrowSvg = arrow ? `<path d="M${r.x0 + tw + 8} ${r.y0 + h * 0.55} h${arrowW - 14} m-${size * 0.35} -${size * 0.3} l${size * 0.35} ${size * 0.3} l-${size * 0.35} ${size * 0.3}" stroke="${color}" stroke-width="${Math.max(2, size * 0.09)}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` : ""
  const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg"><text x="${r.x0}" y="${r1(r.y0 + size * 0.95)}" font-family="${family(BOX_FONT)}" font-size="${size}" font-weight="700" fill="${color}" fill-opacity="0.85">${esc(text)}</text>${arrowSvg}</svg>`
  const layer = Buffer.from(new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY_NAME[BOX_FONT] } }).render().asPng())
  return { overlay: await sharp(overlay).composite([{ input: layer }]).png().toBuffer(), placed: true }
}

/** Ink + stats for the text span [y0, y1]. */
function inkAt(ctx: Ctx, y0: number, y1: number): { ink: Ink; stats: RegionStats | null } {
  const stats = spanStats(ctx.bands, y0, y1, ctx.cv)
  return { ink: inkFor(stats, ctx.p), stats }
}

/** A script line at (x, y), inked for the strip it sits on. */
function scriptAt(ctx: Ctx, text: string, x: number, y: number, size = 88, anchor: Align = "start"): { svg: string; width: number; color: string; filter: string } {
  const { cv } = ctx
  const { ink, stats } = inkAt(ctx, y - size, y + size * 0.3)
  const color = scriptColor(ctx.p, ink, stats)
  return { ...scriptLine(cv, ctx.f, text, x, y, color, ink.filter, ctx.rnd, size, anchor), color, filter: ink.filter }
}

/** A script line beside a display block, aligned with it. */
function scriptBeside(ctx: Ctx, block: Block, text: string, offset: number, y: number, size = 88): { svg: string; width: number; color: string; filter: string } {
  if (isSetStraight(ctx.f)) {
    // The small caps line sits right against the words: above them when the
    // frame put its line above, below them otherwise; no offset.
    const { x, anchor } = besideBlock(block, 0)
    const ky = y < block.top ? block.top - KICKER_PX * 0.9 : block.bottom + KICKER_PX * 1.9
    return scriptAt(ctx, text, x, ky, KICKER_PX, anchor)
  }
  const { x, anchor } = besideBlock(block, offset)
  return scriptAt(ctx, text, x, y, size, anchor)
}

/** The calmer of the two zones for the main text (lower luminance spread). */
function calmZone(ctx: Ctx, prefer?: Zone): Zone {
  const zone = pickCalmZone(ctx, prefer)
  // The shaded pass keeps the text where the first pass put it (the shade is there).
  const replayed = ctx.zoneReplay?.[ctx.zoneLog.length] ?? zone
  ctx.zoneLog.push(replayed)
  return replayed
}

function pickCalmZone(ctx: Ctx, prefer?: Zone): Zone {
  if (ctx.zoneForce) return ctx.zoneForce
  const { top, bottom } = ctx.stats
  if (!top || !bottom) return prefer ?? (ctx.rnd() < 0.5 ? "top" : "bottom")
  if (Math.abs(top.std - bottom.std) < 0.03 && prefer) return prefer
  return top.std <= bottom.std ? "top" : "bottom"
}

function hookFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx)
  const ink = inkFor(ctx.stats[zone], ctx.p)
  // Every sequence has a hook, so its last display line carries the brand colour.
  const accent = { color: brandColorOver(ctx.p, ink, ctx.stats[zone]), underline: ctx.p.accent }
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), zones(cv)[zone], zone, ink, ctx.rnd, 0.3, accent)
  const scriptY = zone === "top" ? clampY(cv, block.bottom + 130) : clampY(cv, block.top - 50)
  const script = scriptBeside(ctx, block, s.script_line ?? "", 18 + Math.round(ctx.rnd() * 40), scriptY, 96)
  // The mark sits in the corner away from the words.
  return block.svg + script.svg
}

function offerFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  // Display line in the calmer zone; the badge in the other half, overlapping the photo like a sticker.
  const zone = calmZone(ctx, "bottom")
  const ink = inkFor(ctx.stats[zone], ctx.p)
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), zones(cv)[zone], zone, ink, ctx.rnd, 0.22)
  // Sized to the frame (a narrow region beside the subject included), and
  // kept inside it with room for its tilt and shadow.
  const r = Math.max(110, Math.min(205, (cv.w - cv.side * 2) / 2 - 24))
  const inset = cv.side + r + 14
  const bx = Math.min(cv.w - inset, Math.max(inset, ctx.rnd() < 0.5 ? cv.w - inset - Math.round(ctx.rnd() * 30) : inset + Math.round(ctx.rnd() * 30)))
  const by = zone === "bottom" ? cv.safeTop + r + 60 + Math.round(ctx.rnd() * 60) : cv.h - cv.safeBottom - r - 60 - Math.round(ctx.rnd() * 60)
  const fill = ctx.p.pop
  const ink2 = bestContrast(fill, ["#ffffff", ctx.p.deep, "#111111"])
  const words = displayCase(ctx.f.displayId, clean(s.badge)).split(/\s+/).filter(Boolean)
  // No real offer, no badge (story-frames.ts only keeps a number the topic / product gives).
  if (words.length === 0) return block.svg + scriptBeside(ctx, block, s.script_line ?? "", 24, zone === "top" ? clampY(cv, block.bottom + 120) : clampY(cv, block.top - 46), 88).svg
  // Number on top, the rest below -- each line fitted inside the circle.
  const lines = words.length > 1 ? [words[0]!, words.slice(1).join(" ")] : words
  const sizes = lines.map((l, i) => Math.floor(Math.min((i === 0 ? 1.55 : 1.25) * r / Math.max(1, measureTextWidth(ctx.f.display, l, 1)), i === 0 ? r * 0.82 : r * 0.42)))
  const lh = displayLineHeight(ctx.f.displayId)
  const totalH = sizes.reduce((a, b) => a + b * lh, 0)
  let y = by - totalH / 2
  const text = lines.map((l, i) => {
    const size = sizes[i]!
    y += size * lh
    return `<text x="${bx}" y="${r1(y - size * 0.14)}" text-anchor="middle" font-family="${family(ctx.f.displayId)}" font-size="${size}" font-weight="700" fill="${ink2}">${esc(l)}</text>`
  }).join("")
  const angle = (ctx.rnd() < 0.5 ? -1 : 1) * (7 + ctx.rnd() * 7)
  const badge = `<g transform="rotate(${r1(angle)} ${bx} ${by})" filter="url(#drop)"><circle cx="${bx}" cy="${by}" r="${r}" fill="${fill}"/><circle cx="${bx}" cy="${by}" r="${r - 18}" fill="none" stroke="${ink2}" stroke-opacity="0.55" stroke-width="4" stroke-dasharray="10 12"/>${text}</g>`
  const scriptY = zone === "top" ? clampY(cv, block.bottom + 120) : clampY(cv, block.top - 46)
  const script = scriptBeside(ctx, block, s.script_line ?? "", 24, scriptY, 88)
  return badge + block.svg + script.svg
}

function productFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const out: string[] = []
  // Two handwritten callouts, upper-left and lower-right, arrows curving in
  // toward the middle of the photo where the product is.
  const callouts = (s.callouts ?? []).map(clean).filter(Boolean).slice(0, 2)
  // Within the frame's width (a narrow region beside the subject included).
  const maxW = Math.min(700, cv.w - cv.side * 2 - 20)
  const size = maxW < 520 ? 64 : 86
  const targets = [{ x: cv.w * 0.47, y: cv.h * 0.43 }, { x: cv.w * 0.55, y: cv.h * 0.58 }]
  callouts.forEach((c, i) => {
    // Two lines only when one won't fit -- then split near the middle, never one word alone.
    const full = measureTextWidth(ctx.f.script, c, size)
    const lines = full <= maxW ? [c] : wrap(ctx.f.script, c, size, Math.min(maxW, Math.max(full / 2 + 40, 260))).slice(0, 2)
    const lw = Math.max(...lines.map((l) => measureTextWidth(ctx.f.script, l, size)))
    const right = i === 1
    // In from the margin: the script face overhangs its advance width.
    const x = right ? cv.w - cv.side - 14 - Math.round(ctx.rnd() * 30) : cv.side + Math.round(ctx.rnd() * 30)
    const y0 = right ? Math.round(cv.h * 0.66) + Math.round(ctx.rnd() * 60) : cv.safeTop + 120 + Math.round(ctx.rnd() * 60)
    const { ink, stats } = inkAt(ctx, y0 - size, y0 + lines.length * size)
    const color = scriptColor(ctx.p, ink, stats)
    const angle = (right ? 1 : -1) * (2 + ctx.rnd() * 3)
    const text = lines.map((l, k) => `<text x="${x}" y="${y0 + k * size * 1.02}" text-anchor="${right ? "end" : "start"}" font-family="${family(SCRIPT_FONT)}" font-size="${size}" font-weight="700" fill="${color}">${esc(l)}</text>`).join("")
    const tx = right ? x - lw : x
    out.push(`<g transform="rotate(${r1(angle)} ${r1(tx + lw / 2)} ${y0})" filter="url(#${ink.filter})">${text}</g>`)
    // Arrow from just past the text toward the product, stopping short of it.
    const sx = right ? x - lw * 0.55 : x + lw * 0.55
    const sy = right ? y0 - size * 0.95 : y0 + (lines.length - 1) * size + size * 0.45
    const t = targets[i]!
    const ex = sx + (t.x - sx) * 0.62
    const ey = sy + (t.y - sy) * 0.62
    out.push(arrow(sx, sy, ex, ey, right ? -55 : 55, color, ink.filter))
  })
  // The display words, low on the frame -- plain type, no label behind them.
  const label = displayCase(ctx.f.displayId, clean(s.big_words) || clean(s.text))
  if (label) {
    // Fits the frame (a narrow region beside the subject included), aligned to it.
    let fs = 104
    while (fs > 36 && measureTextWidth(ctx.f.display, label, fs) > cv.w - cv.side * 2 - 16) fs -= 4
    const tw = measureTextWidth(ctx.f.display, label, fs)
    const h = fs * 1.42
    const align = cv.align ?? "start"
    const cx = align === "middle" ? cv.w / 2 : align === "end" ? cv.w - cv.side - tw / 2 : cv.side + tw / 2
    const cy = cv.h - cv.safeBottom - h / 2 - 150 - Math.round(ctx.rnd() * 50)
    const angle = (ctx.rnd() < 0.5 ? -1 : 1) * (1 + ctx.rnd() * 1.5)
    const { ink } = inkAt(ctx, cy - h / 2, cy + h / 2)
    out.push(`<g transform="rotate(${r1(angle)} ${r1(cx)} ${r1(cy)})"><text x="${r1(cx)}" y="${r1(cy + fs * 0.34)}" text-anchor="middle" font-family="${family(ctx.f.displayId)}" font-size="${fs}" font-weight="700" fill="${ink.color}" filter="url(#${ink.filter})">${esc(label)}</text></g>`)
  }
  return out.join("")
}

/** Instagram's own text tool: each line on a rounded, solid highlight, the lines merged into one shape. */
function proofFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const quote = clean(s.quote) || clean(s.text)
  const padX = 32
  // Wrapped to the frame (a narrow region beside the subject included),
  // smaller rather than clipped.
  // Room for the box padding and its small sideways nudge.
  const maxW = Math.min(840, cv.w - cv.side * 2 - padX * 2 - 70)
  let size = 74
  let lines = wrap(ctx.f.box, quote, size, maxW)
  while (size > 40 && (lines.length > 6 || lines.some((l) => measureTextWidth(ctx.f.box, l, size) > maxW))) { size -= 4; lines = wrap(ctx.f.box, quote, size, maxW) }
  const lineH = size * 1.4
  const fill = "#ffffff"
  const ink = ensureContrast(ctx.p.deep, fill, AA_BODY)
  const zone = calmZone(ctx, "top")
  const totalH = lines.length * lineH
  const top = clampY(cv, zone === "top" ? Math.round(cv.h * 0.3) : Math.round(cv.h * 0.56)) + Math.round(ctx.rnd() * 40)
  const cx = cv.w / 2 + Math.round((ctx.rnd() - 0.5) * 40)
  const rects: string[] = []
  const texts: string[] = []
  lines.forEach((l, i) => {
    const lw = measureTextWidth(ctx.f.box, l, size)
    const y = top + i * lineH
    rects.push(`<rect x="${r1(cx - lw / 2 - padX)}" y="${r1(y - 4)}" width="${r1(lw + padX * 2)}" height="${r1(lineH + 8)}" rx="22" fill="${fill}"/>`)
    texts.push(`<text x="${r1(cx)}" y="${r1(y + lineH * 0.7)}" text-anchor="middle" font-family="${family(BOX_FONT)}" font-size="${size}" font-weight="700" fill="${ink}">${esc(l)}</text>`)
  })
  const angle = (ctx.rnd() < 0.5 ? -1 : 1) * (1 + ctx.rnd() * 1.5)
  const widest = Math.max(...lines.map((l) => measureTextWidth(ctx.f.box, l, size)))
  const markColor = ensureContrast(ctx.p.pop, "#202020", AA_GRAPHIC)
  // The big quote glyph rises ~0.8 of its size above its baseline: kept inside the safe area.
  const mark = `<text x="${r1(Math.max(cv.side, cx - widest / 2 - padX - 10))}" y="${r1(Math.max(top + 40, cv.safeTop + 200))}" font-family="${family(SCRIPT_FONT)}" font-size="240" font-weight="700" fill="${markColor}" filter="url(#drop)">&#8220;</text>`
  return `<g transform="rotate(${r1(angle)} ${r1(cx)} ${r1(top + totalH / 2)})"><g filter="url(#drop)">${rects.join("")}</g>${texts.join("")}</g>${mark}`
}

/** An Instagram-style pill button with a hand-drawn arrow pointing at it. */
function ctaFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const inkTop = inkFor(ctx.stats.top, ctx.p)
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), zones(cv).top, "top", inkTop, ctx.rnd, 0.24)
  const label = clean(s.cta_label) || "Shop now"
  // ~1.5x the first version (54px / 124px): the button is the frame's point.
  // The padding shrinks with the type, so the pill always fits its frame.
  let fs = 80
  while (fs > 36 && measureTextWidth(ctx.f.box, label, fs) + fs * 2.4 > cv.w - cv.side * 2) fs -= 2
  const tw = measureTextWidth(ctx.f.box, label, fs)
  const pw = Math.min(tw + fs * 2.4, cv.w - cv.side * 2)
  const ph = Math.round(fs * 2.3)
  const px = (cv.w - pw) / 2
  // Room under the pill for the brand mark, still inside the safe area.
  const py = cv.h - cv.safeBottom - ph - 140 - Math.round(ctx.rnd() * 30)
  const { band: pillFill, bandText: pillInk } = paletteRoles(ctx.p)
  const pill = `<g filter="url(#drop)"><rect x="${r1(px)}" y="${r1(py)}" width="${r1(pw)}" height="${ph}" rx="${ph / 2}" fill="${pillFill}"/></g><text x="${cv.w / 2}" y="${r1(py + ph / 2 + fs * 0.36)}" text-anchor="middle" font-family="${family(BOX_FONT)}" font-size="${fs}" font-weight="700" fill="${pillInk}">${esc(label)}</text>`
  // The script line above-left, its arrow curving down to the pill.
  const sy = clampY(cv, py - 250 - Math.round(ctx.rnd() * 40))
  const sx = cv.side + 10 + Math.round(ctx.rnd() * 40)
  const script = scriptAt(ctx, s.script_line ?? "", sx, sy, 92)
  return block.svg + script.svg + pill
}

// ─── Feed posts (1080x1350) ─────────────────────────────────────────────────
// The story frame language on a feed post: full-bleed photo, 1-4 huge
// display words + one script line, slight rotation, the brand mark and
// colours -- nothing purely decorative. post_bold is the hook frame itself.

/** product_focus: the photo carries the product; the display words low on the frame, a script line above them. */
function postProductFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx, "bottom")
  const ink = inkFor(ctx.stats[zone], ctx.p)
  const accent = { color: brandColorOver(ctx.p, ink, ctx.stats[zone]), underline: ctx.p.accent }
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), zones(cv)[zone], zone, ink, ctx.rnd, 0.2, accent)
  const scriptY = zone === "top" ? clampY(cv, block.bottom + 100) : clampY(cv, block.top - 40)
  const script = scriptBeside(ctx, block, s.script_line ?? "", 10, scriptY, 84)
  return block.svg + script.svg
}

/** quote_card: a big brand-coloured quote mark, the display words, a script line. */
function postQuoteFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx, "top")
  const ink = inkFor(ctx.stats[zone], ctx.p)
  const accent = { color: brandColorOver(ctx.p, ink, ctx.stats[zone]), underline: ctx.p.accent }
  const z = zones(cv)[zone]
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), { y0: z.y0 + 120, y1: z.y1 }, zone, ink, ctx.rnd, 0.26, accent)
  const markColor = brandColorOver(ctx.p, ink, ctx.stats[zone]) ?? ink.color
  const scriptY = zone === "top" ? clampY(cv, block.bottom + 110) : clampY(cv, block.top - 40)
  // Set straight: the mark in the headline's own face, above the words (and
  // above the small caps line when that sits on top), aligned with them.
  const straight = isSetStraight(ctx.f)
  const kickerAbove = straight && !!clean(s.script_line ?? "") && scriptY < block.top
  const markX = straight ? besideBlock(block, 0) : null
  const quote = straight
    ? `<text x="${r1(markX!.x)}" y="${r1(block.top - (kickerAbove ? KICKER_PX * 2.2 : 12))}" text-anchor="${markX!.anchor}" font-family="${family(ctx.f.displayId)}" font-size="140" font-weight="700" fill="${markColor}" filter="url(#${ink.filter})">&#8220;</text>`
    : `<text x="${r1(block.left - 10)}" y="${r1(block.top + 40)}" font-family="${family(SCRIPT_FONT)}" font-size="260" font-weight="700" fill="${markColor}" filter="url(#${ink.filter})">&#8220;</text>`
  const script = scriptBeside(ctx, block, s.script_line ?? "", 30, scriptY, 84)
  return quote + block.svg + script.svg
}

/** minimal: the quiet option -- small display words in the brand colour, a small script line, the mark. */
function postMinimalFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx, "bottom")
  const ink = inkFor(ctx.stats[zone], ctx.p)
  const color = brandColorOver(ctx.p, ink, ctx.stats[zone])
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), zones(cv)[zone], zone, color ? { ...ink, color } : ink, ctx.rnd, 0.13, color ? undefined : { color: null, underline: ctx.p.accent })
  const scriptY = zone === "top" ? clampY(cv, block.bottom + 80) : clampY(cv, block.top - 30)
  const script = scriptBeside(ctx, block, s.script_line ?? "", 6, scriptY, 64)
  return block.svg + script.svg
}

/**
 * listicle_cover: the real item count as a big numeral in the brand colour,
 * the title, and the items themselves, numbered -- the number only means
 * something because the list is right there. Without items it isn't chosen
 * (lib/design/post-design-fields.ts).
 */
function postListicleFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx, "top")
  const ink = inkFor(ctx.stats[zone], ctx.p)
  const color = brandColorOver(ctx.p, ink, ctx.stats[zone]) ?? ink.color
  const items = (s.callouts ?? []).map(clean).filter(Boolean)
  const z = zones(cv)[zone]
  const numSize = Math.round(Math.min(cv.h * 0.2, (cv.w - cv.side * 2) * 0.5))
  const top = z.y0 + 10
  // Aligned with the region like the headline; in from the margin for the numeral's overhang.
  const numW = measureTextWidth(ctx.f.display, clean(s.badge) || String(items.length), numSize)
  const align = cv.align ?? "start"
  const numX = align === "end" ? cv.w - cv.side - 10 - numW : align === "middle" ? (cv.w - numW) / 2 : cv.side + 10
  const num = `<text x="${r1(numX)}" y="${r1(top + numSize * 0.86)}" font-family="${family(ctx.f.displayId)}" font-size="${numSize}" font-weight="700" fill="${color}" filter="url(#${ink.filter})">${esc(clean(s.badge) || String(items.length))}</text>`
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), { y0: top + numSize + 10, y1: z.y1 }, "top", ink, ctx.rnd, 0.16)
  let y = block.bottom + 26
  const list = items.slice(0, 7).map((item, i) => {
    const at = besideBlock(block, 4)
    const line = bodyLines(ctx, `${i + 1}. ${item}`, at.x, y, ink.color, ink.filter, at.anchor)
    y += line.height + 6
    return line.svg
  }).join("")
  return num + block.svg + list
}

/**
 * festive_poster: the occasion's name as a small kicker in the brand
 * colour, the greeting as display words, a script line, the mark -- only
 * drawn for a real occasion (the server checks the topic / date).
 */
function postFestiveFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx, "top")
  const ink = inkFor(ctx.stats[zone], ctx.p)
  const accent = { color: brandColorOver(ctx.p, ink, ctx.stats[zone]), underline: ctx.p.accent }
  const z = zones(cv)[zone]
  // No small occasion label above the words (2026-12-23): "CHRISTMAS" over
  // "MERRY CHRISTMAS" read as a repeat and looked odd. The occasion stays in
  // the data (s.badge) -- it's what marks the design as festive -- just not drawn.
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), { y0: z.y0, y1: z.y1 }, "top", ink, ctx.rnd, 0.24, accent)
  const script = scriptBeside(ctx, block, s.script_line ?? "", 24, clampY(cv, block.bottom + 100), 84)
  return block.svg + script.svg
}

/**
 * review_card: a real customer's words in white boxed lines (the proof
 * frame), the reviewer's name as a script line when the review gives one,
 * the mark. Only drawn for review text that exists (the server checks).
 */
function postReviewFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx, "top")
  const author = clean(s.script_line)
  const by = zone === "top" ? Math.round(cv.h * 0.3) + 360 : Math.round(cv.h * 0.56) - 90
  const script = author ? scriptAt(ctx, `— ${author}`, cv.w / 2 - 120, clampY(cv, by), 72).svg : ""
  return proofFrame(ctx, { ...s, quote: clean(s.quote) || clean(s.big_words) }) + script
}

/**
 * stat_callout: one real number, as big as the width allows, in the brand
 * colour; what it means as display words under it; the script line as the
 * takeaway. The number is checked against the topic / product / brand
 * profile before this is chosen (lib/ai/post-template-rules.ts).
 */
function postStatFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx, "top")
  const ink = inkFor(ctx.stats[zone], ctx.p)
  // The number is the hero: the brand's main colour when it reads, else its pop.
  const color = readsOver(ctx.p.accent, ink, ctx.stats[zone], mixHex(ctx.p.deep, ctx.p.accent, 0.3)) ? ctx.p.accent : brandColorOver(ctx.p, ink, ctx.stats[zone]) ?? ink.color
  const z = zones(cv)[zone]
  const stat = clean(s.badge)
  const script = clean(s.script_line)
  // The region's height shared: two thirds for the number, the rest for its meaning (and the script line).
  const scriptRoom = script ? 100 : 0
  const room = cv.w - cv.side * 2 - 20
  let numSize = Math.round(Math.min(cv.h * (cv.single ? 0.5 : 0.28), (z.y1 - z.y0 - scriptRoom) * 0.74))
  while (numSize > 100 && measureTextWidth(ctx.f.display, stat, numSize) > room) numSize -= 6
  const numW = measureTextWidth(ctx.f.display, stat, numSize)
  const top = z.y0 + 4 - Math.round(numSize * 0.12)
  const align = cv.align ?? "start"
  const numX = align === "end" ? cv.w - cv.side - 10 - numW : align === "middle" ? (cv.w - numW) / 2 : cv.side + 10
  const num = stat ? `<text x="${r1(numX)}" y="${r1(top + numSize * 0.86)}" font-family="${family(ctx.f.displayId)}" font-size="${numSize}" font-weight="700" fill="${color}" filter="url(#${ink.filter})">${esc(stat)}</text>` : ""
  // The line always smaller than the number, so the number reads first.
  const lineCv: FrameCanvas = { ...cv, maxHeadline: Math.min(cv.maxHeadline ?? Infinity, Math.round(numSize * 0.32)) }
  const block = displayBlock(lineCv, ctx.f, clean(s.big_words) || clean(s.text), { y0: top + (stat ? numSize * 0.98 : 0), y1: z.y1 - scriptRoom }, "top", ink, ctx.rnd, 0.2)
  // The takeaway only where it fits under the line -- never squeezed over it.
  const scriptY = block.bottom + 92
  const scriptSvg = script && scriptY <= cv.h - cv.safeBottom - 10 ? scriptBeside(ctx, block, script, 8, scriptY, 72).svg : ""
  return num + block.svg + scriptSvg
}

// ─── Carousel middle slides (1080x1350) ─────────────────────────────────────

/** Body text (<= 12 words) as up to 3 short lines in the clean face. */
function bodyLines(ctx: Ctx, text: string, x: number, y: number, color: string, filter: string | null, align: Align = "start"): { svg: string; height: number } {
  const t = clean(text)
  if (!t) return { svg: "", height: 0 }
  // Smaller in a narrow region rather than cut: every word stays.
  const maxW = Math.max(160, align === "middle" ? ctx.cv.w - ctx.cv.side * 2 : align === "end" ? x - ctx.cv.side - 20 : ctx.cv.w - ctx.cv.side - x - 20)
  let size = 46
  let lines = wrap(ctx.f.box, t, size, maxW)
  while (size > 32 && lines.length > 3) { size -= 2; lines = wrap(ctx.f.box, t, size, maxW) }
  lines = lines.slice(0, 4)
  const lh = size * 1.3
  const svg = lines.map((l, i) => `<text x="${r1(x)}" y="${r1(y + size + i * lh)}" text-anchor="${align}" font-family="${family(BOX_FONT)}" font-size="${size}" font-weight="700" fill="${color}"${filter ? ` filter="url(#${filter})"` : ""}>${esc(l)}</text>`).join("")
  return { svg, height: lines.length * lh + size * 0.3 }
}

/** Photo-led: the photo, display words in its calmer half, the body under them. */
function slidePhotoFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const zone = calmZone(ctx)
  const ink = inkFor(ctx.stats[zone], ctx.p)
  const z = zones(cv)[zone]
  // Leave room for the body under the words.
  // The last display line in the brand colour, as on the hook.
  const accent = { color: brandColorOver(ctx.p, ink, ctx.stats[zone]), underline: ctx.p.accent }
  // Room for the body under the words, wherever they sit (a short band beside the subject included).
  const bodyRoom = s.body ? 190 : 0
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), zone === "top" && !cv.single ? z : { y0: z.y0, y1: Math.max(z.y0 + 80, z.y1 - bodyRoom) }, cv.single ? "top" : zone, ink, ctx.rnd, 0.2, accent)
  const at = besideBlock(block, 4)
  const body = bodyLines(ctx, s.body ?? "", at.x, block.bottom + 18, ink.color, ink.filter, at.anchor)
  return block.svg + body.svg
}

/** Type-led: the brand's base colour, big deep-ink words with the pop highlight, the supporting line (the crop / colour block sits below). */
function slideTypeFrame(ctx: Ctx, s: StoryFrameSlide): string {
  const { cv } = ctx
  const roles = paletteRoles(ctx.p)
  const bg = ctx.p.base
  const ink: Ink = { color: roles.ink, filter: "glow", light: false }
  // Pop first (deepened / lifted to read on the base), then accent.
  const accentColor = [ctx.p.pop, ensureContrast(ctx.p.pop, bg, AA_GRAPHIC + 0.5), ctx.p.accent].find((c) => hexContrast(c, bg) >= AA_GRAPHIC + 0.5) ?? null
  const z = zones(cv).top
  const bodyRoom = s.body ? 170 : 0
  const block = displayBlock(cv, ctx.f, clean(s.big_words) || clean(s.text), { y0: z.y0, y1: Math.max(z.y0 + 80, z.y1 - bodyRoom) }, "top", ink, ctx.rnd, 0.28, { color: accentColor, underline: ctx.p.accent })
  const at = besideBlock(block, 4)
  const body = bodyLines(ctx, s.body ?? "", at.x, block.bottom + 26, roles.inkMuted, null, at.anchor)
  return block.svg + body.svg
}

const DRAW: Record<FrameKind, (ctx: Ctx, s: StoryFrameSlide) => string> = {
  hook: hookFrame,
  offer: offerFrame,
  product: productFrame,
  proof: proofFrame,
  cta: ctaFrame,
  post_bold: hookFrame,
  post_product: postProductFrame,
  post_quote: postQuoteFrame,
  post_minimal: postMinimalFrame,
  post_listicle: postListicleFrame,
  post_festive: postFestiveFrame,
  post_review: postReviewFrame,
  post_stat: postStatFrame,
  slide_photo: slidePhotoFrame,
  slide_type: slideTypeFrame,
}

/** Renders one story frame to a 1080x1920 JPEG. Throws only if the canvas itself can't be drawn. */
export function renderStoryFrame(slide: StoryFrameSlide): Promise<Buffer> {
  return renderFrame(slide, STORY_CANVAS)
}

/** What renderFrame draws, in layers -- scripts/test-text-placement.ts checks the text layer against the subject. */
export interface FrameLayers {
  base: Buffer
  /** The text, stickers, tape and mark only (transparent PNG, canvas size). */
  overlay: Buffer
  subjects: Rect[]
  region: Rect
  layout: FrameLayout
  /** The small labels that found a free spot ("counter", "swipe"). */
  labels: string[]
}

/** The frame as layers: its background, its text layer, and where the subject and text region are. */
export async function renderFrameLayers(slide: StoryFrameSlide, canvas: FrameCanvas, opts: { plain?: boolean } = {}): Promise<FrameLayers> {
  const cv: FrameCanvas = slide.type_scale ? { ...canvas, maxHeadline: slide.type_scale } : canvas
  const p = slide.palette ?? NEUTRAL_PALETTE
  const rnd = prng(typeof slide.seed === "number" ? slide.seed : 1)
  const postStyle = slide.frame.startsWith("post_") ? slide.post_style ?? null : null
  const displayId: FontId = styleDisplayFont(postStyle, isFontId(slide.font_id) ? slide.font_id : DEFAULT_FONT_ID)
  const { display, script, box, fontFiles } = await loadFonts(displayId)
  const composed: Composed = slide.frame === "slide_type"
    ? await composeType(slide, p, rnd, cv)
    : await compose(slide, p, rnd, cv, (w, h) => fitHeadline(display, displayId, clean(slide.big_words) || clean(slide.text) || clean(slide.quote), w, h).size)
  const { photo, region, layout } = composed
  // The type-led band already carries the slide's line.
  const drawSlide = "bodyDrawn" in composed && composed.bodyDrawn ? { ...slide, body: null } : slide
  // The frame draws on its region as if it were the canvas: full = the
  // canvas itself; otherwise a sub-canvas keeping what's left of the safe area.
  const sub: FrameCanvas = layout === "full" ? cv : {
    w: rw(region),
    h: rh(region),
    safeTop: Math.max(0, cv.safeTop - region.y0) + 24,
    safeBottom: Math.max(0, region.y1 - (cv.h - cv.safeBottom)) + 24,
    // Room for the headline's small rotation inside the safe edge.
    side: 44,
    single: true,
    maxHeadline: cv.maxHeadline,
    // Left in a left region, right in a right one, centred in a full-width band.
    align: region.x0 <= 1 && region.x1 < cv.w - 1 ? "start" : region.x0 > 1 && region.x1 >= cv.w - 1 ? "end" : "middle",
  }
  const frac = { x: region.x0 / cv.w, y: region.y0 / cv.h, w: rw(region) / cv.w, h: rh(region) / cv.h }
  // The mark: every post; a carousel / story's opening hook and its cta
  // (brand_mark, stamped per sequence; a slide from before the flag: any
  // hook / cta) -- unless the brand turned the logo off.
  const isPost = slide.frame.startsWith("post_")
  const wantsMark = slide.show_logo !== false && (isPost || (slide.brand_mark ?? (slide.frame === "hook" || slide.frame === "cta"))) && !!(slide.logo_url || slide.brand_name)

  /** One drawing of the text over `bg`: where it sits and how it's inked depends on the photo under it. */
  const drawText = async (bg: Buffer, r: Rnd, zoneReplay?: Zone[]): Promise<{ layer: Buffer; zoneLog: Zone[] }> => {
    const stats = photo
      ? layout === "full"
        ? {
            top: await regionLuminance(bg, { x: 0.05, y: cv.safeTop / cv.h, w: 0.9, h: 0.36 }).catch(() => null),
            bottom: await regionLuminance(bg, { x: 0.05, y: 0.5, w: 0.9, h: 0.36 }).catch(() => null),
          }
        : await (async () => { const all = await regionLuminance(bg, { x: frac.x + frac.w * 0.04, y: frac.y + frac.h * 0.04, w: frac.w * 0.92, h: frac.h * 0.92 }).catch(() => null); return { top: all, bottom: all } })()
      : { top: null, bottom: null }
    const bands = photo ? await bandStats(bg, frac) : Array<RegionStats | null>(BANDS).fill(null)
    const ctx: Ctx = { cv: sub, f: { displayId, display, script, box, style: postStyle }, p, rnd: r, stats, bands, zoneLog: [], zoneReplay, zoneForce: composed.zone }
    const drawnFull = (DRAW[slide.frame] ?? hookFrame)(ctx, drawSlide)
    // Set straight: softer shadows / glows (the edge shade does the rest).
    const drawnRaw = postStyle && postStyle !== "playful" ? drawnFull.replace(/url\(#sh\)/g, "url(#shs)").replace(/url\(#glow\)/g, "url(#glows)") : drawnFull
    const noUnderline = slide.no_underline ? drawnRaw.replace(/<rect data-underline="1"[^>]*\/>/g, "") : drawnRaw
    // The user's drag (feed posts): the words move together; the mark and
    // labels below are placed after, around wherever the words now sit.
    const off = slide.text_offset
    const shift = off && (off.x || off.y) && layout === "full"
      ? await clampTextShift(noUnderline, cv, fontFiles, displayId, off.x * cv.w, off.y * cv.h)
      : null
    const raw = shift ? `<g transform="translate(${r1(shift.dx)} ${r1(shift.dy)})">${noUnderline}</g>` : noUnderline
    // The tests measure the glyphs themselves, without their soft shadow / glow.
    const drawn = opts.plain ? raw.replace(/ filter="url\(#[a-z]+\)"/g, "") : raw
    // Anything drawn past the region's edge is clipped -- text never reaches the subject.
    const body = layout === "full" ? drawn : `<clipPath id="region"><rect x="0" y="0" width="${rw(region)}" height="${rh(region)}"/></clipPath><g transform="translate(${region.x0} ${region.y0})" clip-path="url(#region)">${drawn}</g>`
    const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg">${FILTERS}${body}</svg>`
    return { layer: Buffer.from(new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY_NAME[displayId] } }).render().asPng()), zoneLog: ctx.zoneLog }
  }

  // Draw once on the photo as placed; then, where the text landed, the shade
  // (only that edge / block, never the face or product), and the text drawn
  // again over the shaded photo -- the same stream and zones, so it sits in
  // exactly the same place, inked for what's now under it.
  const drawState = rnd.state()
  const first = await drawText(composed.base, rnd)
  let base = composed.base
  let textLayer = first.layer
  if (composed.shade) {
    const shaded = await textShade(composed.base, first.layer, protectedSubjects(composed.subjects), cv, composed.shade)
    if (shaded !== composed.base) {
      base = shaded
      textLayer = (await drawText(shaded, prngAt(drawState), first.zoneLog)).layer
    }
  }
  let overlay = wantsMark ? await placeMark(slide, textLayer, base, composed.subjects, cv, displayId, display, fontFiles) : textLayer
  // A carousel's slide counter and the cover's swipe cue, in free corners.
  // The cover's swipe cue first -- it's what gets the carousel swiped; the
  // counter then takes what's left (on a crowded cover it may not fit).
  const labels: string[] = []
  const place = async (key: string, text: string, prefer: LogoPosition, arrow: boolean) => {
    const r = await placeLabel(text, prefer, overlay, base, composed.subjects, cv, box, fontFiles, arrow, region)
    overlay = r.overlay
    if (r.placed) labels.push(key)
  }
  if (slide.swipe_cue) await place("swipe", "Swipe", "bottom-right", true)
  if (slide.counter) await place("counter", slide.counter, "top-right", false)
  return { base, overlay, subjects: composed.subjects, region, layout, labels }
}

/** Renders one frame on `cv` to a JPEG. Throws only if the canvas itself can't be drawn. */
/**
 * The user's drag, kept on the canvas: the words' drawn bounds (rendered once
 * unshifted) may move only as far as the safe area allows, so a drag can
 * never push them off the post. Null when nothing is drawn.
 */
async function clampTextShift(content: string, cv: FrameCanvas, fontFiles: string[], displayId: FontId, dx: number, dy: number): Promise<{ dx: number; dy: number } | null> {
  const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg">${content.replace(/ filter="url\(#[a-z]+\)"/g, "")}</svg>`
  const png = Buffer.from(new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY_NAME[displayId] } }).render().asPng())
  const { info } = await sharp(png).trim({ threshold: 1 }).toBuffer({ resolveWithObject: true }).catch(() => ({ info: null }))
  if (!info || info.trimOffsetLeft === undefined || info.trimOffsetTop === undefined) return null
  const left = -info.trimOffsetLeft, top = -info.trimOffsetTop
  const right = left + info.width, bottom = top + info.height
  const margin = 24
  const minX = margin - left, maxX = cv.w - margin - right
  const minY = cv.safeTop - top, maxY = cv.h - cv.safeBottom - bottom
  const clamp = (v: number, lo: number, hi: number) => (lo > hi ? 0 : Math.max(lo, Math.min(hi, v)))
  return { dx: clamp(dx, minX, maxX), dy: clamp(dy, minY, maxY) }
}

export async function renderFrame(slide: StoryFrameSlide, cv: FrameCanvas): Promise<Buffer> {
  const { base, overlay } = await renderFrameLayers(slide, cv)
  // JPEG: a grainy full-bleed photo is ~5MB as PNG and well under 1MB as
  // JPEG -- the preview, downloads and publishing all carry this one image.
  return sharp(base).composite([{ input: overlay, top: 0, left: 0 }]).jpeg({ quality: 90, mozjpeg: true }).toBuffer()
}

// The woff2 decoder behind getFont / getFontPath isn't safe to run
// concurrently (a sequence renders its frames in parallel), so font loading
// goes through one queue.
let fontQueue: Promise<unknown> = Promise.resolve()
function loadFonts(displayId: FontId): Promise<{ display: fontkit.Font; script: fontkit.Font; box: fontkit.Font; fontFiles: string[] }> {
  const run = fontQueue.then(async () => {
    const display = await getFont(displayId)
    const script = await getFont(SCRIPT_FONT)
    const box = await getFont(BOX_FONT)
    const fontFiles = [...new Set([await getFontPath(displayId), await getFontPath(SCRIPT_FONT), await getFontPath(BOX_FONT)])]
    return { display, script, box, fontFiles }
  })
  fontQueue = run.catch(() => undefined)
  return run
}

// For the cards that aren't a photo with words on it (lib/image/post-card-compositor.ts).
export const fetchFrameImage = fetchImage
export const frameLogoImage = logoImage
/** The frame fonts for a brand's heading font (display face resolved as the frames do). */
export async function loadFrameFonts(fontId: FontId | string | null | undefined): Promise<{ displayId: FontId; display: fontkit.Font; script: fontkit.Font; box: fontkit.Font; fontFiles: string[] }> {
  const displayId = frameDisplayFont(isFontId(fontId) ? fontId : DEFAULT_FONT_ID)
  return { displayId, ...(await loadFonts(displayId)) }
}
