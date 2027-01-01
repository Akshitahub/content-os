import type { BrandRow } from "@/types/database"
import type { WebsiteDesignInput } from "@/lib/validations/brand"
import { importBrandLogo, isStoredLogo } from "@/lib/image/logo-store"
import { isMissingBrandBrainColumn } from "@/lib/brand-brain-profile"
import { chooseBrandFonts, type BrandFontChoice } from "@/lib/design/fonts"
import { artDirectionFrom } from "@/lib/ai/brand-brain"
import { writeBrainFields } from "@/lib/ai/brand-brain-derive"

/**
 * The look a brand's website gives it -- the same in every way a brand is
 * added (the website import, the brand form with or without "import from
 * website", the plain create route): the site's real colours become
 * primary_color / color_palette, its logo is copied into our storage, and
 * what was found (fonts included) is kept in brand_brain.site_design for
 * the typography and the "Is this your brand?" card. All of it happens
 * BEFORE the art direction is derived, so the palette is built from it.
 * Nothing here overwrites what the user set: colours only fill a brand
 * with none, the logo never replaces an uploaded one.
 * Server-only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

/** brand_brain.site_design -- what the website gave, for later steps and the confirmation card. */
export interface SiteDesign {
  heading_font: string | null
  body_font: string | null
  colors: string[]
  logo_found: boolean
  /** "pending" until the logo step has run; then "ready". */
  status: "pending" | "ready"
  /** Where the saved automatic fonts came from (set once they're chosen). */
  font_sources?: { heading: BrandFontChoice["heading_source"]; body: BrandFontChoice["body_source"] }
  source_url: string | null
  read_at: string
}

const PALETTE_KEYS = ["primary", "secondary", "tertiary", "quaternary"] as const

/** The brand's color_palette column: the site's colours by rank. Null when there are none. */
export function colorPaletteFrom(colors: string[]): Record<string, string> | null {
  const list = colors.slice(0, PALETTE_KEYS.length)
  return list.length ? Object.fromEntries(list.map((c, i) => [PALETTE_KEYS[i]!, c])) : null
}

/** The colour columns a new brand is inserted with (none when the site had no colour). */
export function colorColumnsFrom(design: WebsiteDesignInput | null | undefined): { primary_color?: string; color_palette?: Record<string, string> } {
  const colors = design?.color_palette?.length ? design.color_palette : design?.primary_color ? [design.primary_color] : []
  if (!colors.length) return {}
  return { primary_color: design?.primary_color ?? colors[0]!, color_palette: colorPaletteFrom(colors)! }
}

export function siteDesignFrom(design: WebsiteDesignInput | null | undefined, sourceUrl: string | null, status: SiteDesign["status"] = "pending", logoFound = false): SiteDesign {
  return {
    heading_font: design?.heading_font || null,
    body_font: design?.body_font || null,
    colors: design?.color_palette?.length ? design.color_palette : design?.primary_color ? [design.primary_color] : [],
    logo_found: logoFound,
    status,
    source_url: sourceUrl,
    read_at: new Date().toISOString(),
  }
}

export function siteDesignOf(brand: Pick<BrandRow, "brand_brain"> | null | undefined): SiteDesign | null {
  const brain = brand?.brand_brain && typeof brand.brand_brain === "object" ? (brand.brand_brain as Record<string, unknown>) : null
  const sd = brain?.site_design
  return sd && typeof sd === "object" ? (sd as SiteDesign) : null
}

/** The site's design signals, read from its homepage (no model call). Null on any failure. */
export async function fetchWebsiteDesign(url: string): Promise<WebsiteDesignInput | null> {
  try {
    const { fetchPage } = await import("@/lib/web/fetch-page")
    const page = await fetchPage(url, { designSignals: true })
    const s = page.designSignals
    if (!s) return null
    return { primary_color: s.primary_color, color_palette: s.color_palette, heading_font: s.heading_font, body_font: s.body_font, logo_candidates: s.logo_candidates }
  } catch (err) {
    console.error("[brand-website-design] couldn't read the website (non-fatal):", err instanceof Error ? err.message : err)
    return null
  }
}

/** brand_brain.site_design, merged onto a fresh read so nothing else in brand_brain is lost. */
async function saveSiteDesign(db: Db, brandId: string, siteDesign: SiteDesign): Promise<void> {
  const { data, error } = await db.from("brands").select("brand_brain").eq("id", brandId).single() as { data: { brand_brain: unknown } | null; error: { message: string } | null }
  if (error) {
    if (!isMissingBrandBrainColumn(error)) console.error("[brand-website-design] couldn't save site_design (non-fatal):", error.message)
    return
  }
  const raw = data?.brand_brain && typeof data.brand_brain === "object" ? (data.brand_brain as Record<string, unknown>) : {}
  const { error: updateError } = await db.from("brands").update({ brand_brain: { ...raw, site_design: siteDesign } }).eq("id", brandId)
  if (updateError && !isMissingBrandBrainColumn(updateError)) console.error("[brand-website-design] couldn't save site_design (non-fatal):", updateError.message)
}

/**
 * Apply the website's look to a saved brand: colours (only when it has
 * none), the logo copied into our storage (never over an uploaded one),
 * and brand_brain.site_design marked ready. `design` null = read the
 * website now. Never throws.
 */
export async function applyWebsiteDesign(db: Db, brandId: string, design: WebsiteDesignInput | null): Promise<void> {
  try {
    const { data: brand } = await db.from("brands").select("id, user_id, website_url, primary_color, color_palette, logo_url").eq("id", brandId).single() as { data: Pick<BrandRow, "id" | "user_id" | "website_url" | "primary_color" | "color_palette" | "logo_url"> | null }
    if (!brand) return
    const found = design ?? (brand.website_url ? await fetchWebsiteDesign(brand.website_url) : null)
    if (!found) return

    const hasColors = !!brand.primary_color || (!!brand.color_palette && typeof brand.color_palette === "object" && Object.keys(brand.color_palette as object).length > 0)
    const colorColumns = colorColumnsFrom(found)
    if (!hasColors && colorColumns.primary_color) {
      const { error } = await db.from("brands").update(colorColumns).eq("id", brandId)
      if (error) console.error("[brand-website-design] couldn't save colours (non-fatal):", error.message)
    }

    const stored = found.logo_candidates?.length ? await importBrandLogo(db, brand.user_id, brandId, found.logo_candidates) : null
    const logoFound = !!stored || isStoredLogo(brand.logo_url)
    await saveSiteDesign(db, brandId, siteDesignFrom(found, brand.website_url, "ready", logoFound))
  } catch (err) {
    console.error(`[brand-website-design] ${brandId} failed (non-fatal):`, err instanceof Error ? err.message : err)
  }
}

/**
 * The brand's fonts from the brand itself (lib/design/fonts.ts
 * chooseBrandFonts): the logo's lettering (read by the art-direction vision
 * call), then the site's heading font, then the vibe rule; body from the
 * site if readable, else Inter. Saved as AUTOMATIC values in
 * brand_brain.visual (field_meta auto: true) -- never over the user's own
 * choice (set_brand_brain_fields skips fields they own). Run after the art
 * direction is derived. Never throws.
 */
export async function saveBrandFonts(db: Db, brandId: string): Promise<void> {
  try {
    const { data: brand } = await db.from("brands").select("id, vibe, brand_brain").eq("id", brandId).single() as { data: Pick<BrandRow, "id" | "vibe" | "brand_brain"> | null }
    if (!brand) return
    const site = siteDesignOf(brand)
    const choice = chooseBrandFonts({
      logoLettering: artDirectionFrom(brand)?.logo_lettering,
      siteHeadingFont: site?.heading_font,
      siteBodyFont: site?.body_font,
      vibe: brand.vibe,
    })
    await writeBrainFields(db, brandId, { visual: { heading_font: choice.heading, body_font: choice.body } }, true)
    if (site) await saveSiteDesign(db, brandId, { ...site, font_sources: { heading: choice.heading_source, body: choice.body_source } })
    console.log(`[brand-website-design] ${brandId}: fonts ${choice.heading} (${choice.heading_source}) / ${choice.body} (${choice.body_source})`)
  } catch (err) {
    console.error(`[brand-website-design] ${brandId} fonts failed (non-fatal):`, err instanceof Error ? err.message : err)
  }
}
