import sharp from "sharp"
import { Resvg } from "@resvg/resvg-js"
import type * as fontkit from "fontkit"
import { measureTextWidth } from "@/lib/image/post-compositor"
import { FONT_FAMILY_NAME, type FontId } from "@/lib/design/fonts"
import { paletteRoles, type BrandPalette } from "@/lib/design/color-themes"
import { bestContrast, ensureContrast, hexContrast, mixHex, AA_BODY, AA_GRAPHIC } from "@/lib/design/contrast-math"
import { sanitizeTextForCompositing } from "@/lib/image/sanitize-text-for-compositing"
import { fetchFrameImage, frameLogoImage, loadFrameFonts } from "@/lib/image/story-frame-compositor"
import { resolveSubjectBoxes, type SubjectBox } from "@/lib/image/subject-boxes"

/**
 * Post templates that aren't a photo with words on it:
 *
 * - before_after: a headline band, then two panels -- the "before" in muted
 *   words on a grey card, the "after" as the post's photo (cropped around
 *   its subject) over a brand-colour strip carrying the after line -- and an
 *   arrow between them. Nothing is ever drawn over the photo.
 *
 * It carries the brand's logo (or its name) in the footer. Server-only (sharp).
 */

export interface PostCardCanvas { w: number; h: number; safeTop: number; safeBottom: number; side: number }

export interface PostCardInput {
  palette: BrandPalette
  /** The brand's heading font (a display face for before_after's headline). */
  fontId: FontId
  brandName: string
  logoUrl: string | null
  showLogo: boolean
  headline: string
  scriptLine: string
}

const BOX: FontId = "inter"
const SCRIPT: FontId = "caveat"
const family = (id: FontId) => `'${FONT_FAMILY_NAME[id]}', sans-serif`
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const r1 = (n: number) => Math.round(n * 10) / 10
const clean = (s: string | null | undefined) => sanitizeTextForCompositing((s ?? "").replace(/\s+/g, " ").trim())

function wrap(font: fontkit.Font, text: string, size: number, maxW: number): string[] {
  const lines: string[] = []
  let cur = ""
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word
    if (cur && measureTextWidth(font, next, size) > maxW) { lines.push(cur); cur = word } else cur = next
  }
  if (cur) lines.push(cur)
  return lines
}

/** The biggest size (max..min) at which `text` wraps into <= maxLines within maxW x maxH. */
function fit(font: fontkit.Font, text: string, maxW: number, maxH: number, maxLines: number, max: number, min: number, lh: number): { lines: string[]; size: number } {
  for (let size = max; size >= min; size -= 2) {
    const lines = wrap(font, text, size, maxW)
    if (lines.length <= maxLines && lines.length * size * lh <= maxH && lines.every((l) => measureTextWidth(font, l, size) <= maxW)) return { lines, size }
  }
  return { lines: wrap(font, text, min, maxW).slice(0, maxLines), size: min }
}

function textLines(lines: string[], x: number, y: number, size: number, lh: number, font: FontId, weight: number, fill: string, anchor = "start"): string {
  return lines.map((l, i) => `<text x="${r1(x)}" y="${r1(y + size * 0.82 + i * size * lh)}" text-anchor="${anchor}" font-family="${family(font)}" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(l)}</text>`).join("")
}

/** The logo (or the brand's name) at the footer's left; its height. Nothing when the brand turned it off. */
async function footerMark(input: PostCardInput, cv: PostCardCanvas, y: number, ink: string, box: fontkit.Font): Promise<{ svg: string; composite: sharp.OverlayOptions | null; width: number }> {
  if (!input.showLogo) return { svg: "", composite: null, width: 0 }
  const logo = await frameLogoImage(input.logoUrl, { w: cv.w, h: cv.h, safeTop: cv.safeTop, safeBottom: cv.safeBottom, side: cv.side })
  if (logo) return { svg: "", composite: { input: logo.png, left: cv.side, top: Math.round(y - logo.h / 2) }, width: logo.w }
  const name = clean(input.brandName)
  if (!name) return { svg: "", composite: null, width: 0 }
  return { svg: `<text x="${cv.side}" y="${r1(y + 12)}" font-family="${family(BOX)}" font-size="34" font-weight="700" letter-spacing="1" fill="${ink}">${esc(name)}</text>`, composite: null, width: measureTextWidth(box, name, 34) }
}

/** The photo cropped to w x h around its subject (all of it in frame when it fits), else sharp's attention crop. */
async function cropAround(photo: Buffer, w: number, h: number, boxes: SubjectBox[] | null): Promise<Buffer> {
  const meta = await sharp(photo).rotate().metadata()
  const W = meta.width ?? 0, H = meta.height ?? 0
  const subject = (boxes ?? []).filter((b) => b.label !== "face" || boxes!.length === 1)
  if (!W || !H || !subject.length) return sharp(photo).rotate().resize(w, h, { fit: "cover", position: sharp.strategy.attention }).png().toBuffer()
  const x0 = Math.min(...subject.map((b) => b.x)) * W, x1 = Math.max(...subject.map((b) => b.x + b.w)) * W
  const y0 = Math.min(...subject.map((b) => b.y)) * H, y1 = Math.max(...subject.map((b) => b.y + b.h)) * H
  const aspect = w / h
  // The largest crop of the photo's aspect that keeps the subject, centred on it, with some air.
  let cw = Math.min(W, Math.max((x1 - x0) * 1.35, (y1 - y0) * 1.25 * aspect))
  let ch = cw / aspect
  if (ch > H) { ch = H; cw = ch * aspect }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
  const left = Math.round(Math.max(0, Math.min(W - cw, cx - cw / 2)))
  const top = Math.round(Math.max(0, Math.min(H - ch, cy - ch / 2)))
  return sharp(photo).rotate().extract({ left, top, width: Math.max(1, Math.min(W - left, Math.round(cw))), height: Math.max(1, Math.min(H - top, Math.round(ch))) }).resize(w, h, { fit: "cover" }).png().toBuffer()
}

/**
 * before_after: the post's hook as a headline band, the "before" line on a
 * muted card, the "after" as the photo over a strip with the after line, an
 * arrow between them, the logo and script line in the footer.
 */
export async function renderBeforeAfterCard(input: PostCardInput & { before: string; after: string; photoUrl: string | null; subjectBoxes: SubjectBox[] | null }, cv: PostCardCanvas): Promise<Buffer> {
  const p = input.palette
  const roles = paletteRoles(p)
  const { display, displayId, box, script, fontFiles } = await loadFrameFonts(input.fontId)
  const bg = p.base
  const ink = roles.ink
  const inner = cv.w - cv.side * 2

  // Headline band.
  const headTop = cv.safeTop - 20
  const headMaxH = Math.round(cv.h * (cv.h > cv.w * 1.5 ? 0.16 : cv.h > cv.w ? 0.17 : 0.15))
  const displayLh = displayId === "anton" ? 0.96 : 1.06
  const headText = displayId === "anton" ? clean(input.headline).toUpperCase() : clean(input.headline)
  const head = fit(display, headText, inner, headMaxH, 2, 112, 48, displayLh)
  const headSvg = textLines(head.lines, cv.side, headTop, head.size, displayLh, displayId, 700, ink)
  const headBottom = headTop + head.lines.length * head.size * displayLh

  // Panels.
  const footerH = 120
  const gap = 28
  const py0 = Math.round(headBottom + 36)
  const py1 = Math.round(cv.h - cv.safeBottom - footerH)
  const pw = Math.round((inner - gap) / 2)
  const ph = py1 - py0
  const bx = cv.side, ax = cv.side + pw + gap
  const radius = 30
  const pad = 30
  // The after line starts clear of the arrow disc on the gap.
  const afterX = ax + 62

  // The after strip: brand colour, the after line in the band's text colour.
  const afterText = clean(input.after)
  const afterFit = fit(box, afterText, ax + pw - pad - afterX, ph * 0.34, 4, 50, 30, 1.22)
  const labelSize = 26
  const stripH = Math.round(pad + labelSize + 16 + afterFit.lines.length * afterFit.size * 1.22 + pad)
  const photoH = ph - stripH

  // The before card: muted -- the "before" state reads as the grey side.
  const beforeFill = mixHex(bg, "#8a8a8a", 0.22)
  const beforeInk = ensureContrast(mixHex(ink, "#777777", 0.45), beforeFill, AA_BODY)
  const beforeText = clean(input.before)
  const beforeFit = fit(display, displayId === "anton" ? beforeText.toUpperCase() : beforeText, pw - pad * 2, ph - pad * 3 - labelSize, 5, 88, 34, displayLh)
  const beforeBlockH = beforeFit.lines.length * beforeFit.size * displayLh
  const beforeY = py0 + pad + labelSize + Math.max(24, (ph - pad * 2 - labelSize - beforeBlockH) / 2)

  const label = (x: number, y: number, text: string, fill: string) => `<text x="${r1(x)}" y="${r1(y + labelSize * 0.82)}" font-family="${family(BOX)}" font-size="${labelSize}" font-weight="700" letter-spacing="5" fill="${fill}">${text}</text>`
  const stripText = roles.bandText
  const svgParts = [
    headSvg,
    `<rect x="${bx}" y="${py0}" width="${pw}" height="${ph}" rx="${radius}" fill="${beforeFill}"/>`,
    label(bx + pad, py0 + pad, "BEFORE", beforeInk),
    textLines(beforeFit.lines, bx + pad, beforeY, beforeFit.size, displayLh, displayId, 700, beforeInk),
    // The after panel's strip (the photo is composited above it).
    `<path d="M${ax} ${py0 + photoH} H${ax + pw} V${py1 - radius} Q${ax + pw} ${py1} ${ax + pw - radius} ${py1} H${ax + radius} Q${ax} ${py1} ${ax} ${py1 - radius} Z" fill="${roles.band}"/>`,
    label(afterX, py0 + photoH + pad, "AFTER", stripText),
    textLines(afterFit.lines, afterX, py0 + photoH + pad + labelSize + 16, afterFit.size, 1.22, BOX, 700, stripText),
  ]

  // The arrow: a disc on the gap at the strip's level, pointing from before to after.
  const ar = 46
  const acx = cv.side + pw + gap / 2
  const acy = py0 + photoH + stripH / 2
  const discFill = hexContrast(p.pop, bg) >= AA_GRAPHIC ? p.pop : ink
  const arrowInk = bestContrast(discFill, ["#ffffff", ink, bg])
  svgParts.push(`<circle cx="${r1(acx)}" cy="${r1(acy)}" r="${ar}" fill="${discFill}" stroke="${bg}" stroke-width="8"/>`,
    `<path d="M${r1(acx - 18)} ${r1(acy)} H${r1(acx + 16)} M${r1(acx + 2)} ${r1(acy - 15)} L${r1(acx + 18)} ${r1(acy)} L${r1(acx + 2)} ${r1(acy + 15)}" fill="none" stroke="${arrowInk}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`)

  // Footer: the mark left, the script line right.
  const footY = cv.h - cv.safeBottom - footerH / 2 + 8
  const mark = await footerMark(input, cv, footY, ink, box)
  svgParts.push(mark.svg)
  const scriptText = clean(input.scriptLine)
  if (scriptText) {
    const color = hexContrast(p.accent, bg) >= AA_GRAPHIC ? p.accent : ink
    let size = 62
    const room = inner - mark.width - 40
    while (size > 36 && measureTextWidth(script, scriptText, size) > room) size -= 4
    if (measureTextWidth(script, scriptText, size) <= room) svgParts.push(`<text x="${cv.w - cv.side}" y="${r1(footY + size * 0.3)}" text-anchor="end" font-family="${family(SCRIPT)}" font-size="${size}" font-weight="700" fill="${color}" transform="rotate(-3 ${cv.w - cv.side} ${r1(footY)})">${esc(scriptText)}</text>`)
  }

  // The photo (or, with none, the palette's deep-to-accent gradient), rounded at the top.
  const photoBytes = input.photoUrl ? await fetchFrameImage(input.photoUrl) : null
  const photo = photoBytes
    ? await resolveSubjectBoxes(input.photoUrl, photoBytes, input.subjectBoxes).catch(() => null).then((boxes) => cropAround(photoBytes, pw, photoH, boxes)).catch(() => null)
    : null
  const photoLayer = await sharp(photo ?? Buffer.from(`<svg width="${pw}" height="${photoH}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${p.deep}"/><stop offset="1" stop-color="${mixHex(p.deep, p.accent, 0.6)}"/></linearGradient></defs><rect width="${pw}" height="${photoH}" fill="url(#g)"/></svg>`))
    .resize(pw, photoH, { fit: "cover" })
    .composite([{ input: Buffer.from(`<svg width="${pw}" height="${photoH}" xmlns="http://www.w3.org/2000/svg"><rect width="${pw}" height="${photoH + radius}" rx="${radius}" fill="#fff"/></svg>`), blend: "dest-in" }])
    .png().toBuffer()

  const svg = `<svg width="${cv.w}" height="${cv.h}" xmlns="http://www.w3.org/2000/svg">${svgParts.join("")}</svg>`
  const text = Buffer.from(new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY_NAME[BOX] } }).render().asPng())
  const layers: sharp.OverlayOptions[] = [{ input: photoLayer, left: ax, top: py0 }, { input: text, left: 0, top: 0 }]
  if (mark.composite) layers.push(mark.composite)
  return sharp({ create: { width: cv.w, height: cv.h, channels: 3, background: bg } }).composite(layers).jpeg({ quality: 92, mozjpeg: true }).toBuffer()
}
