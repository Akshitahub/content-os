// Mirrors lib/design/color-themes.ts's exact shape (CURATED_PALETTES +
// resolveColorThemes()/findColorTheme()) so font selection feels like the
// same system to anyone reading the code — a curated FontOption[] list
// plus resolveFonts()/findFont() helpers with the same signatures.

// Mirrors lib/validations/ai.ts's postFontEnum exactly — kept as its own
// literal union here (not imported from validations) the same way
// PostTemplateId (lib/design/post-templates.ts) and postTemplateEnum stay
// independently declared today.
export type FontId = "anton" | "inter" | "playfair" | "quicksand" | "caveat"

export interface FontOption {
  id: FontId
  label: string
  /** @fontsource package directory under node_modules/@fontsource/ — see
   * lib/image/post-compositor.ts's getFontPath(), which loads
   * node_modules/@fontsource/{packageName}/files/{fileName}, the exact
   * same packaging approach already used for the pre-existing Anton font. */
  packageName: string
  fileName: string
}

// Five curated faces covering distinct styles, per the task's own spec:
// one bold display face (the pre-existing Anton — kept as the default so
// existing behavior doesn't silently change for anyone not using the
// picker yet), one clean modern sans, one elegant serif, one rounded/
// friendly sans, one script/handwritten style.
export const CURATED_FONTS: FontOption[] = [
  { id: "anton", label: "Bold Display (Anton)", packageName: "anton", fileName: "anton-latin-400-normal.woff2" },
  { id: "inter", label: "Clean Modern (Inter)", packageName: "inter", fileName: "inter-latin-700-normal.woff2" },
  { id: "playfair", label: "Elegant Serif (Playfair Display)", packageName: "playfair-display", fileName: "playfair-display-latin-700-normal.woff2" },
  { id: "quicksand", label: "Rounded Friendly (Quicksand)", packageName: "quicksand", fileName: "quicksand-latin-700-normal.woff2" },
  { id: "caveat", label: "Script Handwritten (Caveat)", packageName: "caveat", fileName: "caveat-latin-700-normal.woff2" },
]

// The pre-existing font, before this picker existed — post-image/generate's
// request schema defaults to this id when none is specified, so a caller
// that predates the font picker gets byte-identical output to before.
export const DEFAULT_FONT_ID: FontId = "anton"

export function isFontId(value: unknown): value is FontId {
  return typeof value === "string" && CURATED_FONTS.some((f) => f.id === value)
}

// Deterministic fallback for when the copy model's suggested_font_id is
// missing or not one of the five ids. Brand vibe is free text (onboarding
// lets users type their own), so this matches keywords in order -- the
// first rule that hits wins. Caveat is only for an explicitly personal /
// handmade brand; it's hard to read in long body text.
const VIBE_FONT_RULES: { pattern: RegExp; font: FontId }[] = [
  { pattern: /hand ?made|handcraft|artisan|personal|diary|journal|scrapbook/i, font: "caveat" },
  { pattern: /luxur|elegan|premium|festive|editorial|classic|sophisticat|romantic|wedding|jewel|warm|cozy|cosy|soft/i, font: "playfair" },
  { pattern: /bold|dramatic|hype|sale|energetic|edgy|loud|street|sport|trendy|gen ?z/i, font: "anton" },
  { pattern: /play|fun|friendly|cute|whimsical|kid|cheer/i, font: "quicksand" },
  { pattern: /clean|minimal|professional|corporate|saas|tech|modern|simple|b2b|finance/i, font: "inter" },
]

/** Fallback font for a brand vibe and/or a content vibe (e.g. the carousel's
 * own "warm_cozy" -- underscores are treated as spaces). Checks each vibe
 * in the order given; DEFAULT_FONT_ID if none matches. */
export function fallbackFontForVibe(...vibes: (string | null | undefined)[]): FontId {
  for (const vibe of vibes) {
    if (!vibe) continue
    const text = vibe.replace(/_/g, " ")
    const rule = VIBE_FONT_RULES.find((r) => r.pattern.test(text))
    if (rule) return rule.font
  }
  return DEFAULT_FONT_ID
}

/** The model's suggested_font_id when it's a real id, otherwise the
 * vibe-based fallback above. */
/** The vibe rule's font, or null when no rule matches (unlike fallbackFontForVibe, no default). */
export function vibeRuleFont(vibe: string | null | undefined): FontId | null {
  if (!vibe) return null
  const text = vibe.replace(/_/g, " ")
  return VIBE_FONT_RULES.find((r) => r.pattern.test(text))?.font ?? null
}

// ─── Fonts from the brand itself ─────────────────────────────────────────────
// The website's fonts (lib/web/brand-design-signals.ts) and the logo's
// lettering (read by the art-direction vision call) mapped to the closest
// of our five: high-contrast serif -> playfair, neutral sans -> inter,
// heavy condensed -> anton, rounded -> quicksand, script -> caveat.

export type LetteringStyle = "serif" | "sans" | "condensed" | "rounded" | "script" | "none"
export const LETTERING_STYLES: LetteringStyle[] = ["serif", "sans", "condensed", "rounded", "script", "none"]

const LETTERING_FONT: Record<Exclude<LetteringStyle, "none">, FontId> = {
  serif: "playfair",
  sans: "inter",
  condensed: "anton",
  rounded: "quicksand",
  script: "caveat",
}

export function isLetteringStyle(v: unknown): v is LetteringStyle {
  return typeof v === "string" && (LETTERING_STYLES as string[]).includes(v)
}

/** The font for a logo's lettering style; null for "none" / unknown. */
export function fontForLettering(style: unknown): FontId | null {
  return isLetteringStyle(style) && style !== "none" ? LETTERING_FONT[style] : null
}

// Checked in order: the first family-name pattern that matches wins.
const SITE_FONT_RULES: { pattern: RegExp; style: Exclude<LetteringStyle, "none"> }[] = [
  { pattern: /script|hand ?writ|brush|signature|caveat|dancing|pacifico|great vibes|satisfy|sacramento|allura|parisienne|kaushan|amatic|homemade apple|tangerine|alex brush|yellowtail|cookie|marck|shadows into light|indie flower|pinyon|italianno|herr von|mr dafoe|la belle aurore|nothing you could do|reenie|rock salt|permanent marker|courgette|damion|great ?vibes|lobster/i, style: "script" },
  { pattern: /condensed|compressed|narrow|extra ?bold cond|anton|bebas|oswald|league gothic|fjalla|teko|big shoulders|six caps|antonio|archivo black|alfa slab|passion one|francois one|pathway gothic|saira (extra )?condensed|roboto condensed|barlow (semi )?condensed|squada|staatliches|bungee/i, style: "condensed" },
  { pattern: /rounded|round\b|quicksand|nunito|varela round|comfortaa|fredoka|baloo|m plus rounded|dosis|sniglet|chewy|grandstander|mali\b|itim|balsamiq/i, style: "rounded" },
  { pattern: /playfair|didot|bodoni|cormorant|dm serif|baskerville|prata|abril|gilda|cinzel|marcellus|italiana|garamond|times|georgia|merriweather|crimson|lora|fraunces|recoleta|canela|ogg|tiempos|freight|caslon|libre caslon|noto serif|pt serif|source serif|spectral|vollkorn|cardo|rozha|yeseva|bellefair|tenor serif|gloock|instrument serif|young serif|ibarra|old standard|serif(?![- ]?sans)/i, style: "serif" },
  { pattern: /sans|grotesk|grotesque|inter\b|helvetica|arial|roboto|open sans|lato|montserrat|poppins|assistant|work sans|karla|figtree|manrope|jost|futura|proxima|avenir|gill|raleway|mulish|rubik|outfit|urbanist|lexend|plus jakarta|sora|ubuntu|hind|mukta|archivo|barlow|heebo|questrial|josefin|libre franklin|public sans|red hat|ibm plex sans|epilogue|space grotesk|syne|albert|kumbh|cabin|overpass|pt sans|noto sans|segoe|system|apercu|circular|graphik|gotham|brandon|neue|haas/i, style: "sans" },
]

/** The lettering style a website font-family name most likely is; null when unknown. */
export function siteFontStyle(family: string | null | undefined): Exclude<LetteringStyle, "none"> | null {
  const name = (family ?? "").replace(/["']/g, "").trim()
  if (!name) return null
  return SITE_FONT_RULES.find((r) => r.pattern.test(name))?.style ?? null
}

/** The closest of our five fonts to a website font-family name; null when unknown. */
export function mapSiteFont(family: string | null | undefined): FontId | null {
  const style = siteFontStyle(family)
  return style ? LETTERING_FONT[style] : null
}

// Faces that read fine as running text.
const READABLE_BODY = new Set<FontId>(["inter", "quicksand"])

export interface BrandFontChoice {
  heading: FontId
  body: FontId
  heading_source: "logo" | "site" | "vibe" | "default"
  body_source: "site" | "default"
}

/**
 * A brand's own fonts, from the brand rather than mood words. Heading: the
 * logo's lettering, then the site's heading font, then the vibe rule, then
 * DEFAULT_FONT_ID. Body: the site's body font when it maps to a readable
 * face, else Inter. (The user's own choice outranks all of this -- the
 * caller never overwrites it.)
 */
export function chooseBrandFonts(input: { logoLettering?: unknown; siteHeadingFont?: string | null; siteBodyFont?: string | null; vibe?: string | null }): BrandFontChoice {
  const fromLogo = fontForLettering(input.logoLettering)
  const fromSite = mapSiteFont(input.siteHeadingFont)
  const fromVibe = vibeRuleFont(input.vibe)
  const [heading, heading_source]: [FontId, BrandFontChoice["heading_source"]] = fromLogo ? [fromLogo, "logo"] : fromSite ? [fromSite, "site"] : fromVibe ? [fromVibe, "vibe"] : [DEFAULT_FONT_ID, "default"]
  const siteBody = mapSiteFont(input.siteBodyFont)
  const readable = siteBody && READABLE_BODY.has(siteBody) ? siteBody : null
  return { heading, body: readable ?? "inter", heading_source, body_source: readable ? "site" : "default" }
}

/** The family name inside each @fontsource file -- lets a renderer load a
 * heading AND a body font and address each one by name. */
export const FONT_FAMILY_NAME: Record<FontId, string> = {
  anton: "Anton",
  inter: "Inter",
  playfair: "Playfair Display",
  quicksand: "Quicksand",
  caveat: "Caveat",
}

export type TypographyDensity = "normal" | "dense"

export interface BrandTypography {
  heading: FontId
  body: FontId
  /** Where the heading came from: the brand's saved fonts, its vibe rule, the model's pick, or the default. */
  source: "brand" | "vibe" | "model" | "default"
}

// Fonts that read fine as a headline but not as running text.
const HEADLINE_ONLY_FONTS = new Set<FontId>(["anton", "caveat", "playfair"])
const NEVER_DENSE_BODY = new Set<FontId>(["anton", "caveat"])

/**
 * The ONLY place a generation's fonts are decided (spec §7: brand-level
 * typography, not a per-generation pick):
 *   heading = brand_brain.visual.heading_font, else the brand vibe's rule
 *   font, else -- only when neither exists -- the model's suggested_font_id,
 *   else DEFAULT_FONT_ID;
 *   body = brand_brain.visual.body_font, else Inter under a headline-only
 *   face, else the heading font; "dense" text (lists, long body copy,
 *   checklist cards) never gets Caveat/Anton as body.
 * The user's manual per-slide pick in the editors still wins over all of this.
 */
export function resolveTypography(
  brand: { vibe?: string | null; brand_brain?: unknown },
  options: { density?: TypographyDensity; suggested?: unknown } = {},
): BrandTypography {
  const visual = (brand.brand_brain && typeof brand.brand_brain === "object" ? (brand.brand_brain as { visual?: unknown }).visual : null) as { heading_font?: unknown; body_font?: unknown } | null
  const savedHeading = isFontId(visual?.heading_font) ? visual!.heading_font as FontId : null
  const savedBody = isFontId(visual?.body_font) ? visual!.body_font as FontId : null
  const vibeFont = vibeRuleFont(brand.vibe)

  let heading: FontId
  let source: BrandTypography["source"]
  if (savedHeading) { heading = savedHeading; source = "brand" }
  else if (vibeFont) { heading = vibeFont; source = "vibe" }
  else if (isFontId(options.suggested)) { heading = options.suggested; source = "model" }
  else { heading = DEFAULT_FONT_ID; source = "default" }

  let body: FontId = savedBody ?? defaultBodyFont(heading)
  if (options.density === "dense" && NEVER_DENSE_BODY.has(body)) body = "inter"
  return { heading, body, source }
}

export function resolveSuggestedFont(suggested: unknown, ...vibes: (string | null | undefined)[]): FontId {
  return isFontId(suggested) ? suggested : fallbackFontForVibe(...vibes)
}

/** The curated list; the starting font for a new Post / Carousel / Story
 * comes from resolveSuggestedFont above, and the user can change it after. */
export function resolveFonts(): FontOption[] {
  return CURATED_FONTS
}

export function findFont(fonts: FontOption[], id: string | undefined): FontOption {
  return fonts.find((f) => f.id === id) ?? fonts.find((f) => f.id === DEFAULT_FONT_ID) ?? fonts[0]!
}

// Shared text-size scale options for every text_size_scale-aware picker
// (Post Maker, Story, Carousel) — a single multiplier applied to whatever
// base font sizes that surface's own compositor already computes, not an
// absolute pixel size (each surface's templates have very different base
// sizes). Server-side validation (lib/validations/ai.ts) allows a wider
// 0.7-1.5 range than these four presets for headroom, but the picker itself
// only ever offers these curated stops.
export const DEFAULT_TEXT_SIZE_SCALE = 1.0

export interface TextSizeOption {
  scale: number
  label: string
}

export const TEXT_SIZE_OPTIONS: TextSizeOption[] = [
  { scale: 0.85, label: "Small" },
  { scale: 1.0, label: "Default" },
  { scale: 1.15, label: "Large" },
  { scale: 1.3, label: "XL" },
]

/** The body face that goes with a heading when nothing else is saved: Inter under a headline-only face. */
export function defaultBodyFont(heading: FontId): FontId {
  return HEADLINE_ONLY_FONTS.has(heading) ? "inter" : heading
}
