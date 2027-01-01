/**
 * A brand's real design signals, read from its website's HTML and CSS --
 * its colours, fonts and logo -- instead of asking a text model to guess
 * them from the page's words (lib/ai/url-extractor.ts).
 *
 *   colours: CSS variables (Shopify's bare "r,g,b" values included) and the
 *     styles of buttons, the header, links and badges, plus theme-color --
 *     ranked by role and use, buttons and brand variables first. Plain
 *     black / white / grey, sale / error reds and third-party widgets
 *     (WhatsApp, payments, reviews, cookie banners, chat) never count.
 *   fonts: the heading and body font-family names.
 *   logo: the JSON-LD Organization logo, then header images with "logo" in
 *     their src / alt / class (SVG and lazy-loaded ones included), then
 *     large touch icons.
 *
 * Nothing found = nothing returned: never an invented colour. The page's
 * own stylesheets (up to 4, same site only) are fetched through safeFetch
 * with size and time limits; any failure just means fewer signals.
 * Server-only (safeFetch). analyzeBrandDesign is pure, for the tests.
 */

import { safeFetch } from "@/lib/web/safe-fetch"

export interface DesignColor {
  hex: string
  score: number
  /** Where it was seen, e.g. "button", "var:--color-button", "theme-color". */
  roles: string[]
}

export interface BrandDesignSignals {
  /** Ranked, best first. */
  colors: DesignColor[]
  /** The top colour, or null when the site has none worth using. */
  primary_color: string | null
  /** Up to 4 brand colours, primary first. */
  color_palette: string[]
  heading_font: string | null
  body_font: string | null
  /** Absolute URLs (or an inline SVG as a data: URL), best first. */
  logo_candidates: string[]
}

export const MAX_STYLESHEETS = 4
const STYLESHEET_MAX_BYTES = 800_000
const STYLESHEET_TIMEOUT_MS = 5_000

// ─── Colours ────────────────────────────────────────────────────────────────

/** Third-party widgets, by selector / variable / class name. */
const WIDGET = /whats-?app|\bwa[-_]|razorpay|paytm|phonepe|stripe|paypal|gpay|google-?pay|apple-?pay|shop-?pay|shopify-payment|payment-button|klarna|afterpay|simpl\b|judge-?me|jdgm|yotpo|loox|stamped|okendo|reviews?-widget|trustpilot|cookie|consent|gdpr|onetrust|\bcc-|cky-|klaviyo|privy|intercom|tawk|zendesk|crisp|tidio|gorgias|freshchat|livechat|hubspot|recaptcha|grecaptcha/i
/** Sale / error states: a red here isn't the brand's. */
const SALE_OR_ERROR = /sale|discount|error|danger|alert|invalid|required|warning|destructive|out-?of-?stock|sold-?out|price--on-sale|compare-?at/i
/** The widgets' own colours, whatever they're called. */
const WIDGET_COLORS = new Set(["#25d366", "#128c7e", "#075e54", "#34b7f1", "#5a31f4", "#ffc439", "#0070ba", "#003087", "#3395ff", "#072654", "#00baf2", "#5f259f", "#ffb3c7", "#b2fce4", "#339999", "#00b67a"])

const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
const toHex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => clamp255(v).toString(16).padStart(2, "0")).join("")}`

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [f(0) * 255, f(8) * 255, f(4) * 255]
}

function rgbToHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}

/** Plain black, white or grey (or near enough to read as one). */
export function isNeutral(hex: string): boolean {
  const [, s, l] = rgbToHsl(hex)
  return s < 0.12 || l < 0.08 || l > 0.965
}

const isRed = (hex: string) => {
  const [h, s, l] = rgbToHsl(hex)
  return (h >= 345 || h <= 12) && s > 0.55 && l > 0.25 && l < 0.7
}

const NUM = String.raw`(-?\d*\.?\d+)(%?)`

/**
 * A CSS colour value as #rrggbb, or null: hex, rgb(a), hsl(a), Shopify's bare
 * "r,g,b", and var(--x) through `vars`. Mostly-transparent colours don't count.
 */
export function parseColor(value: string, vars: Map<string, string> = new Map(), depth = 0): string | null {
  const v = value.trim().replace(/\s*!important\s*$/i, "")
  if (!v || depth > 5) return null
  const varRef = v.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)$/i)
  if (varRef) {
    const inner = vars.get(varRef[1]!.toLowerCase())
    return (inner != null ? parseColor(inner, vars, depth + 1) : null) ?? (varRef[2] ? parseColor(varRef[2], vars, depth + 1) : null)
  }
  const hex = v.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)
  if (hex) {
    let h = hex[1]!.toLowerCase()
    if (h.length <= 4) h = h.split("").map((c) => c + c).join("")
    if (h.length === 8 && parseInt(h.slice(6, 8), 16) < 128) return null
    return `#${h.slice(0, 6)}`
  }
  // Shopify themes store colours as bare channels: "211,174,210" or "211 174 210".
  const bare = v.match(/^(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})$/)
  if (bare) {
    const [r, g, b] = [bare[1], bare[2], bare[3]].map(Number) as [number, number, number]
    return r <= 255 && g <= 255 && b <= 255 ? toHex(r, g, b) : null
  }
  const fn = v.match(/^(rgba?|hsla?)\((.*)\)$/i)
  if (fn) {
    // Channels may themselves be a var (rgba(var(--color-button), 1)).
    const args = fn[2]!.replace(/var\(\s*(--[\w-]+)\s*\)/gi, (_m, name: string) => vars.get(name.toLowerCase()) ?? "").split(/[\s,/]+/).filter(Boolean)
    const parts = args.map((a) => a.match(new RegExp(`^${NUM}$`))).filter((m): m is RegExpMatchArray => !!m)
    if (parts.length < 3) return null
    const alpha = parts[3] ? Number(parts[3][1]) / (parts[3][2] ? 100 : 1) : 1
    if (alpha < 0.5) return null
    if (fn[1]!.toLowerCase().startsWith("rgb")) {
      const ch = parts.slice(0, 3).map((p) => (p[2] ? (Number(p[1]) / 100) * 255 : Number(p[1])))
      return toHex(ch[0]!, ch[1]!, ch[2]!)
    }
    const h = Number(parts[0]![1])
    const s = Number(parts[1]![1]) / 100
    const l = Number(parts[2]![1]) / 100
    const [r, g, b] = hslToRgb(((h % 360) + 360) % 360, s, l)
    return toHex(r, g, b)
  }
  return null
}

/** The first colour token in a declaration value (e.g. a `background` shorthand). */
function firstColor(value: string, vars: Map<string, string>): string | null {
  const direct = parseColor(value, vars)
  if (direct) return direct
  const tokens = value.match(/var\([^()]*(?:\([^()]*\))?[^()]*\)|#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^)]*\)/gi) ?? []
  for (const t of tokens) {
    const c = parseColor(t, vars)
    if (c) return c
  }
  return null
}

interface Rule { selector: string; decls: [string, string][] }

/** Flat rules (at-rule wrappers peeled off -- good enough for colours and fonts). */
function parseRules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, " ")
  const out: Rule[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const selector = m[1]!.replace(/^[\s\S]*?@[^{]*$/, "").trim()
    if (!selector || selector.startsWith("@")) continue
    const decls: [string, string][] = []
    for (const part of m[2]!.split(";")) {
      const i = part.indexOf(":")
      if (i <= 0) continue
      decls.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim()])
    }
    out.push({ selector, decls })
  }
  return out
}

/** How much a variable's name says it's the brand's colour. */
function varWeight(name: string): number {
  if (/border|shadow|outline/.test(name)) return 0.5
  if (/button|btn/.test(name)) return /label|text|foreground|border|shadow/.test(name) ? 0.5 : 10
  if (/(^|-)(brand|primary)(-|$)/.test(name)) return /text|foreground/.test(name) ? 1 : 9
  if (/accent|theme|highlight|secondary/.test(name)) return 6
  if (/header|nav|announcement/.test(name)) return 5
  if (/link/.test(name)) return 4
  if (/badge/.test(name)) return 4
  if (/background|\bbg\b|surface/.test(name)) return 1.5
  if (/text|foreground|\bfg\b|body|border|shadow|overlay|outline|input|placeholder/.test(name)) return 0.5
  return 2
}

/** The role a selector plays, and how much it says about the brand's colour. */
function selectorRole(selector: string): { role: string; weight: number } | null {
  const s = selector.toLowerCase()
  if (/\b(button|btn)\b|\[type=["']?submit|\.button|\.btn|add-to-cart|cart-button|\bcta\b/.test(s)) return { role: "button", weight: 10 }
  if (/(^|[\s,>])header\b|\.header|\.site-header|\bnav\b|\.nav|announcement/.test(s)) return { role: "header", weight: 5 }
  if (/\bbadge\b|\.badge|\.tag\b|\.label\b/.test(s)) return { role: "badge", weight: 4 }
  if (/(^|[\s,>])a(\b|:)|\.link\b/.test(s)) return { role: "link", weight: 4 }
  if (/(^|[\s,>])h[1-3]\b|\.h[1-3]\b|heading|title/.test(s)) return { role: "heading", weight: 2 }
  return null
}

const PROP_WEIGHT: Record<string, number> = { "background-color": 1, background: 1, "background-image": 0.4, color: 0.4, fill: 0.6, "border-color": 0.5, "border": 0.4, "outline-color": 0.3 }

class ColorTally {
  private map = new Map<string, DesignColor>()
  add(hex: string | null, weight: number, role: string) {
    if (!hex || weight <= 0 || isNeutral(hex) || WIDGET_COLORS.has(hex)) return
    const c = this.map.get(hex) ?? { hex, score: 0, roles: [] }
    c.score += weight
    if (!c.roles.includes(role)) c.roles.push(role)
    this.map.set(hex, c)
  }
  ranked(): DesignColor[] {
    // A red seen only in generic places (not a button, a brand variable or
    // theme-color) is a sale / error state, not the brand.
    const strong = (c: DesignColor) => c.roles.some((r) => r === "button" || r === "theme-color" || /^var:.*(button|btn|brand|primary)/.test(r))
    const list = [...this.map.values()].filter((c) => !isRed(c.hex) || strong(c)).sort((a, b) => b.score - a.score)
    // Near-duplicates (a hover shade) merge into the stronger one.
    const out: DesignColor[] = []
    for (const c of list) {
      const twin = out.find((o) => colorDistance(o.hex, c.hex) < 14)
      if (twin) { twin.score += c.score; twin.roles.push(...c.roles.filter((r) => !twin.roles.includes(r))) } else out.push({ ...c, roles: [...c.roles] })
    }
    return out.sort((a, b) => b.score - a.score)
  }
}

function colorDistance(a: string, b: string): number {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16))
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16))
  return Math.hypot(pa[0]! - pb[0]!, pa[1]! - pb[1]!, pa[2]! - pb[2]!)
}

// ─── Fonts ──────────────────────────────────────────────────────────────────

const GENERIC_FAMILY = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[\w-]+|-apple-system|blinkmacsystemfont|inherit|initial|unset|revert|segoe ui|emoji|math|fangsong|apple color emoji|segoe ui emoji|noto color emoji)$/i

/** The first real family name in a font-family value (var() resolved). */
export function firstFamily(value: string, vars: Map<string, string>, depth = 0): string | null {
  if (depth > 5) return null
  for (const raw of value.split(",")) {
    const part = raw.trim().replace(/\s*!important$/i, "")
    const ref = part.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*(.*))?\)$/i)
    if (ref) {
      const inner = vars.get(ref[1]!.toLowerCase())
      const got = (inner ? firstFamily(inner, vars, depth + 1) : null) ?? (ref[2] ? firstFamily(ref[2], vars, depth + 1) : null)
      if (got) return got
      continue
    }
    const name = part.replace(/^["']|["']$/g, "").trim()
    if (name && !GENERIC_FAMILY.test(name) && !/^var\(/i.test(name) && name.length <= 60) return name
  }
  return null
}

/** Families a Google Fonts stylesheet link asks for, in order. */
function googleFamilies(href: string): string[] {
  try {
    const u = new URL(href, "https://x.invalid")
    if (!/fonts\.googleapis\.com$/i.test(u.hostname)) return []
    return u.searchParams.getAll("family").flatMap((f) => f.split("|")).map((f) => f.split(":")[0]!.replace(/\+/g, " ").trim()).filter(Boolean)
  } catch {
    return []
  }
}

// ─── HTML helpers ───────────────────────────────────────────────────────────

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))
  return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() : null
}

function absolute(src: string, base: string): string | null {
  const s = src.trim().replace(/&amp;/g, "&")
  if (!s || s.startsWith("data:") || s.startsWith("javascript:")) return null
  try {
    const u = new URL(s.startsWith("//") ? `https:${s}` : s, base)
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null
  } catch {
    return null
  }
}

/** The biggest candidate in a srcset ("a.png 90w, b.png 180w" -> b.png). */
function largestFromSrcset(srcset: string): string | null {
  let best: { url: string; size: number } | null = null
  for (const part of srcset.split(",")) {
    const [url, d] = part.trim().split(/\s+/)
    if (!url) continue
    const size = d ? parseFloat(d) * (d.endsWith("x") ? 1000 : 1) : 1
    if (!best || size > best.size) best = { url, size }
  }
  return best?.url ?? null
}

function walkJsonLd(node: unknown, visit: (o: Record<string, unknown>) => void, depth = 0) {
  if (depth > 6 || !node) return
  if (Array.isArray(node)) { node.forEach((n) => walkJsonLd(n, visit, depth + 1)); return }
  if (typeof node !== "object") return
  const o = node as Record<string, unknown>
  visit(o)
  for (const v of Object.values(o)) if (v && typeof v === "object") walkJsonLd(v, visit, depth + 1)
}

function jsonLdLogos(html: string, base: string): string[] {
  const out: string[] = []
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    let data: unknown
    try { data = JSON.parse(m[1]!.trim()) } catch { continue }
    walkJsonLd(data, (o) => {
      const type = ([] as unknown[]).concat(o["@type"] ?? []).map(String).join(" ")
      if (!/Organization|Brand|Corporation|LocalBusiness|Store/i.test(type)) return
      for (const logo of ([] as unknown[]).concat(o.logo ?? [])) {
        const url = typeof logo === "string" ? logo : logo && typeof logo === "object" ? ((logo as Record<string, unknown>).url ?? (logo as Record<string, unknown>).contentUrl) : null
        const abs = typeof url === "string" ? absolute(url, base) : null
        if (abs) out.push(abs)
      }
    })
  }
  return out
}

/** A logo image's best source: its largest srcset entry, a lazy-load attribute, or src. */
function imageSource(tag: string): string | null {
  const srcset = attr(tag, "data-srcset") ?? attr(tag, "srcset")
  const fromSet = srcset ? largestFromSrcset(srcset) : null
  const lazy = attr(tag, "data-src") ?? attr(tag, "data-lazy-src") ?? attr(tag, "data-original")
  const src = attr(tag, "src")
  const real = (s: string | null) => (s && !/^data:image\/(gif|png);base64,.{0,200}$/i.test(s) ? s : null)
  return real(fromSet) ?? real(lazy) ?? real(src)
}

const isLogoish = (tag: string) => /logo/i.test([attr(tag, "src"), attr(tag, "data-src"), attr(tag, "srcset"), attr(tag, "data-srcset"), attr(tag, "alt"), attr(tag, "class"), attr(tag, "id")].filter(Boolean).join(" "))

function logoCandidates(html: string, base: string): string[] {
  const out: string[] = []
  const push = (u: string | null) => { if (u && !out.includes(u)) out.push(u) }
  jsonLdLogos(html, base).forEach(push)

  const header = html.match(/<header[\s\S]*?<\/header>/i)?.[0] ?? ""
  const imgs = (block: string) => block.match(/<img\b[^>]*>/gi) ?? []
  // Header images first: "logo" in their src / alt / class, or the image inside a link to the home page.
  for (const tag of imgs(header)) if (isLogoish(tag)) push(absolute(imageSource(tag) ?? "", base))
  const homeLink = header.match(/<a\b[^>]*href=["'](?:\/|https?:\/\/[^"'/]+\/?)["'][^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? ""
  for (const tag of imgs(homeLink)) push(absolute(imageSource(tag) ?? "", base))
  // An inline SVG logo in the header.
  const svg = header.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi)?.find((s) => /logo/i.test(s.slice(0, 300))) ?? (/logo/i.test(homeLink) ? homeLink.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i)?.[0] : undefined)
  if (svg && svg.length < 200_000) {
    const doc = /xmlns=/.test(svg) ? svg : svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
    push(`data:image/svg+xml;base64,${Buffer.from(doc).toString("base64")}`)
  }
  // Elsewhere on the page.
  for (const tag of imgs(html)) if (isLogoish(tag)) push(absolute(imageSource(tag) ?? "", base))

  // Large touch icons last, biggest first.
  const icons = (html.match(/<link\b[^>]*>/gi) ?? [])
    .filter((t) => /apple-touch-icon|(^|\s)icon(\s|$)/i.test(attr(t, "rel") ?? ""))
    .map((t) => {
      const sizes = attr(t, "sizes")?.match(/(\d+)x(\d+)/)
      const size = sizes ? Number(sizes[1]) : /apple-touch-icon/i.test(attr(t, "rel") ?? "") ? 180 : 0
      return { url: absolute(attr(t, "href") ?? "", base), size }
    })
    .filter((i) => i.url && i.size >= 120)
    .sort((a, b) => b.size - a.size)
  icons.forEach((i) => push(i.url))
  return out.slice(0, 6)
}

/** The page's own stylesheet links (same site or the Shopify theme CDN), in document order. */
export function stylesheetLinks(html: string, pageUrl: string): string[] {
  const page = new URL(pageUrl)
  const site = page.hostname.replace(/^www\./, "")
  const out: string[] = []
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = (attr(tag, "rel") ?? "").toLowerCase()
    const isSheet = rel.split(/\s+/).includes("stylesheet") || (rel.includes("preload") && (attr(tag, "as") ?? "") === "style")
    if (!isSheet) continue
    const href = absolute(attr(tag, "href") ?? "", pageUrl)
    if (!href || WIDGET.test(href)) continue
    const host = new URL(href).hostname
    const ours = host === page.hostname || host === site || host.endsWith(`.${site}`) || (host === "cdn.shopify.com" && /\/s\/files\//.test(href))
    if (ours && !out.includes(href)) out.push(href)
  }
  return out
}

// ─── The analysis ───────────────────────────────────────────────────────────

/** Pure: the signals in `html` plus the given stylesheet texts. */
export function analyzeBrandDesign(html: string, pageUrl: string, stylesheets: string[] = []): BrandDesignSignals {
  // Inline <style> blocks, minus any a widget injected.
  const inline: string[] = []
  const styleRe = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi
  let m: RegExpExecArray | null
  while ((m = styleRe.exec(html)) !== null) if (!WIDGET.test(m[1]!)) inline.push(m[2]!)
  const rules = [...inline, ...stylesheets].flatMap(parseRules).filter((r) => !WIDGET.test(r.selector))

  // Variables: a global scope's value (:root, html, body, a theme colour
  // scheme -- the first one, the default) wins over a modifier's local
  // override (.button--secondary { --color-button: ... }), which would
  // otherwise repaint every button white.
  const vars = new Map<string, string>()
  const globalScope = (sel: string) => /^(?::root|html|body|\.color-scheme-?1|\.color-background-1|\.gradient|\[data-theme[^\]]*\])(\s*,\s*(?::root|html|body|\.[\w-]*scheme[\w-]*))*$/i.test(sel.trim()) || /^\.?[\w-]*scheme[\w-]*(\s*,.*)?$/i.test(sel.trim())
  for (const r of rules) if (globalScope(r.selector)) for (const [p, v] of r.decls) if (p.startsWith("--") && !vars.has(p)) vars.set(p, v)
  for (const r of rules) for (const [p, v] of r.decls) if (p.startsWith("--") && !vars.has(p)) vars.set(p, v)

  const tally = new ColorTally()
  const seenVar = new Set<string>()
  for (const r of rules) {
    const saleRule = SALE_OR_ERROR.test(r.selector)
    const role = selectorRole(r.selector)
    for (const [p, v] of r.decls) {
      if (p.startsWith("--")) {
        if (seenVar.has(`${p}|${v}`) || WIDGET.test(p) || SALE_OR_ERROR.test(p) || saleRule || /font|shadow-|spacing|radius|width|height|size|duration|opacity/.test(p)) continue
        seenVar.add(`${p}|${v}`)
        tally.add(parseColor(v, vars), varWeight(p), `var:${p}`)
        continue
      }
      const pw = PROP_WEIGHT[p]
      if (!pw || !role || saleRule) continue
      // A var()'s own name carries the weight too (background: rgb(var(--color-button))).
      const refName = v.match(/var\(\s*(--[\w-]+)/i)?.[1]?.toLowerCase()
      if (refName && (WIDGET.test(refName) || SALE_OR_ERROR.test(refName))) continue
      tally.add(firstColor(v, vars), role.weight * pw, role.role)
    }
  }
  const themeColor = html.match(/<meta[^>]*name=["']theme-color["'][^>]*content=["']([^"']+)["']/i)?.[1] ?? html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']theme-color["']/i)?.[1]
  if (themeColor) tally.add(parseColor(themeColor), 7, "theme-color")

  const colors = tally.ranked()

  // Fonts: theme variables, then heading / body rules, then Google Fonts links.
  let heading: string | null = null
  let body: string | null = null
  for (const [name, value] of vars) {
    if (!/font/.test(name) || /size|weight|style|scale|spacing|height/.test(name)) continue
    const fam = firstFamily(value, vars)
    if (!fam) continue
    if (/heading|title|display|headline/.test(name)) heading ??= fam
    else if (/body|base|text|primary|main|paragraph/.test(name)) body ??= fam
  }
  for (const r of rules) {
    const fam = r.decls.find(([p]) => p === "font-family")?.[1]
    if (!fam) continue
    const s = r.selector.toLowerCase()
    if (!heading && /(^|[\s,>])h[1-2]\b|\.h[1-2]\b|heading|\.title\b/.test(s)) heading = firstFamily(fam, vars)
    if (!body && /(^|[\s,])(body|html)\b|:root/.test(s)) body = firstFamily(fam, vars)
  }
  const google = (html.match(/<link\b[^>]*>/gi) ?? []).flatMap((t) => googleFamilies(attr(t, "href") ?? ""))
  if (!heading && google[0]) heading = google[0]
  if (!body && google.length) body = google[1] ?? google[0]!

  return {
    colors,
    primary_color: colors[0]?.hex ?? null,
    color_palette: colors.slice(0, 4).map((c) => c.hex),
    heading_font: heading,
    body_font: body,
    logo_candidates: logoCandidates(html, pageUrl),
  }
}

/** A stylesheet's text through safeFetch, or null. Never throws. */
async function fetchStylesheet(url: string): Promise<string | null> {
  try {
    const { res, body } = await safeFetch(url, {
      maxBytes: STYLESHEET_MAX_BYTES,
      timeoutMs: STYLESHEET_TIMEOUT_MS,
      accept: (type) => !type || type.includes("css") || type.includes("text/plain"),
    })
    return res.ok ? body.toString("utf8") : null
  } catch {
    return null
  }
}

/**
 * The page's design signals: its HTML (the whole of it -- call this before
 * any truncation) plus up to MAX_STYLESHEETS of its own stylesheets.
 * Never throws: on any failure, whatever was found so far.
 */
export async function collectBrandDesignSignals(
  html: string,
  pageUrl: string,
  opts: { fetchText?: (url: string) => Promise<string | null> } = {},
): Promise<BrandDesignSignals> {
  const fetchText = opts.fetchText ?? fetchStylesheet
  let sheets: string[] = []
  try {
    const links = stylesheetLinks(html, pageUrl).slice(0, MAX_STYLESHEETS)
    sheets = (await Promise.all(links.map((u) => fetchText(u).catch(() => null)))).filter((s): s is string => !!s)
  } catch {
    sheets = []
  }
  try {
    return analyzeBrandDesign(html, pageUrl, sheets)
  } catch (err) {
    console.error("[brand-design-signals] analysis failed (non-fatal):", err instanceof Error ? err.message : err)
    return { colors: [], primary_color: null, color_palette: [], heading_font: null, body_font: null, logo_candidates: [] }
  }
}
