import { createHash } from "crypto"
import { after } from "next/server"
import type { ChatCompletionContentPart } from "openai/resources/chat/completions"
import type { BrandRow, ProductRow } from "@/types/database"
import { MODELS, getTextClientFor, visionReasoning } from "./models"
import { VISION_MAX_IMAGES } from "./vision-image"
import { createTextCompletion } from "@/lib/ai/provider-fallback"
import { artDirectionFrom, artDirectionSchema, type ArtDirection } from "./brand-brain"
import { buildBrandBrainLines, isMissingBrandBrainColumn, parseBrandBrain } from "@/lib/brand-brain-profile"
import { CANDID_PHOTO_AVOID, CANDID_PHOTO_STYLE } from "./visual-brief"
import { isLetteringStyle } from "@/lib/design/fonts"

/**
 * Brand art direction: derived ONCE per brand with one model call from what's
 * already known (name, industry, description, Brand Brain profile, colours,
 * logo, product photos via vision when there are any; MODELS.creative
 * otherwise) and cached in
 * brands.brand_brain.art_direction. Re-derived only when the brand's colours /
 * description / logo / product photos change (source_hash) or on an explicit
 * refresh -- except one the owner edited (edited_by_user), which only the
 * explicit refresh replaces. Fail-soft everywhere: no art direction = today's behaviour.
 *
 * User-facing routes never wait on a derivation: artDirectionForRequest uses
 * whatever is cached (stale or none) and derives in the background (after()).
 * Only Autopilot and the explicit refresh endpoint await ensureArtDirection.
 */

// Always on the avoid list -- the default "AI lifestyle" scene.
const GENERIC_SCENE_AVOID = "the generic warm-beige desk / table-lamp / chai-mug lifestyle scene"
const DERIVE_TIMEOUT_MS = 30_000

type Brandish = Pick<BrandRow, "id" | "name" | "niche" | "description" | "primary_color" | "color_palette" | "logo_url" | "brand_brain"> & Partial<BrandRow>
type ProductLite = Pick<ProductRow, "name" | "description" | "image_urls">
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

/** The brand's own colours, as #rrggbb, primary first. */
export function brandColors(brand: Pick<BrandRow, "primary_color" | "color_palette">): string[] {
  const hexes: string[] = []
  const add = (v: unknown) => {
    if (typeof v !== "string") return
    const m = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(v.trim())
    if (!m) return
    const h = m[1]!.length === 3 ? m[1]!.split("").map((c) => c + c).join("") : m[1]!
    const hex = `#${h.toLowerCase()}`
    if (!hexes.includes(hex)) hexes.push(hex)
  }
  add(brand.primary_color)
  if (brand.color_palette && typeof brand.color_palette === "object") Object.values(brand.color_palette as Record<string, unknown>).forEach(add)
  return hexes
}

/** What the art direction depends on -- a change in any of these means re-derive. */
export function artDirectionSourceHash(brand: Brandish, products: ProductLite[] = []): string {
  const photos = [...new Set(products.flatMap((p) => p.image_urls ?? []).filter((u) => typeof u === "string" && !!u))].sort()
  return createHash("sha1")
    .update(JSON.stringify([brand.name, brand.niche, brand.description, brandColors(brand), brand.logo_url ?? null, photos]))
    .digest("hex")
    .slice(0, 16)
}

/** The brand's products, ones with a photo first (the derivation looks at the first few). */
async function loadProducts(db: Db, brandId: string): Promise<ProductLite[]> {
  const { data } = await db
    .from("products")
    .select("name, description, image_urls")
    .eq("brand_id", brandId)
    .order("created_at", { ascending: true })
    .limit(50) as { data: ProductLite[] | null }
  return [...(data ?? [])].sort((a, b) => Number(!!b.image_urls?.[0]) - Number(!!a.image_urls?.[0]))
}

/** The function from migration 063 isn't there yet. */
function isMissingSetFunction(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  return error.code === "PGRST202" || error.code === "42883" || /set_brand_art_direction/.test(error.message ?? "")
}

/**
 * Saves only brand_brain.art_direction, atomically (migration 063), so a
 * Brand Brain save made while the derivation ran isn't overwritten. Until 063
 * is run: the old whole-column update, merged onto a fresh read of brand_brain.
 * Resolves to whether it was saved (failures are logged, never thrown).
 */
export async function persistArtDirection(db: Db, brandId: string, artDirection: ArtDirection): Promise<boolean> {
  const { error } = await db.rpc("set_brand_art_direction", { p_brand_id: brandId, p_art_direction: artDirection })
  if (!error) return true
  if (!isMissingSetFunction(error)) {
    console.error("[art-direction] couldn't save (non-fatal):", error.message)
    return false
  }
  const { data: fresh, error: readError } = await db.from("brands").select("brand_brain").eq("id", brandId).single() as { data: { brand_brain: unknown } | null; error: { message: string } | null }
  if (readError) {
    if (!isMissingBrandBrainColumn(readError)) console.error("[art-direction] couldn't save (non-fatal):", readError.message)
    return false
  }
  const raw = fresh?.brand_brain && typeof fresh.brand_brain === "object" ? (fresh.brand_brain as Record<string, unknown>) : {}
  const { error: updateError } = await db.from("brands").update({ brand_brain: { ...raw, art_direction: artDirection } }).eq("id", brandId)
  if (updateError && !isMissingBrandBrainColumn(updateError)) console.error("[art-direction] couldn't save (non-fatal):", updateError.message)
  return !updateError
}

function buildPrompt(brand: Brandish, colors: string[], products: Pick<ProductRow, "name" | "description">[], hasLogo = false): string {
  const profile = buildBrandBrainLines(parseBrandBrain(brand.brand_brain))
  return `You are the art director for an Indian D2C brand. Write the brand's art direction for its social media imagery, from what is known about it.

BRAND
Name: ${brand.name}
Industry: ${brand.niche ?? "unknown"}
Description: ${brand.description ?? "none given"}
${brand.target_audience ? `Audience: ${brand.target_audience}\n` : ""}${brand.vibe ? `Vibe: ${brand.vibe}\n` : ""}${profile.length ? `${profile.join("\n")}\n` : ""}${products.length ? `Products: ${products.map((p) => `${p.name}${p.description ? ` (${p.description.slice(0, 120)})` : ""}`).join("; ")}\n` : ""}Brand colours: ${colors.length ? colors.join(", ") : "none"}
${colors.length ? "" : "(No colours given.)"}

Respond with JSON only, exactly this shape:
{"palette":{"deep":"#rrggbb","base":"#rrggbb","accent":"#rrggbb","pop":"#rrggbb"},"mood":"3-5 words","motifs":["3-6 items"],"cultural_context":"one line","photo_style":"one line","avoid":["3-6 items"]${hasLogo ? ',"logo_lettering":"serif | sans | condensed | rounded | script | none"' : ""}}

RULES
- palette: deep = the darkest colour (for text and strips); base = the background / light colour; accent = the brand's signature colour; pop = a contrasting highlight.
${colors.length
    ? `- Build the palette FROM the brand colours: accent is exactly ${colors[0]}; ${colors[1] ? `pop is exactly ${colors[1]}; ` : ""}derive deep (a dark shade tinted toward them) and base (a light tint or neutral that suits them)${colors[1] ? "" : " and pop (a contrasting highlight)"}. Never change the brand's own colours.`
    : "- The brand has no colours: invent a palette that fits this industry and mood. Make it distinctive -- not a generic preset (no stock violet or sunset gradients) and not beige-everything."}
- mood: 3-5 words.
- motifs: 3-6 CONCRETE, photographable props, materials or textures from this brand's actual world (e.g. marigolds, saffron threads, brass, block-print fabric) -- never abstract ideas.
- cultural_context: one specific line about the Indian setting and audience it lives in (kinds of homes, workplaces, cities, occasions) -- not clichés.
- photo_style: one line on lighting, saturation and framing, ALWAYS in the fresh, styled brand-photo direction ("${CANDID_PHOTO_STYLE}") adapted to this brand -- never grainy or phone-snap looks, never studio, seamless-backdrop, floating-product or CGI looks.
- avoid: visual clichés never to use for this brand. Always include ${GENERIC_SCENE_AVOID}, plus anything else that reads as stock photography or an AI-default look for this industry.
${products.length ? "- The attached photos are the brand's real products: match the palette and world to them." : ""}
${hasLogo ? "- logo_lettering: the LAST attached image is the brand's logo. The style of its lettering: serif (high-contrast serif), sans (plain sans-serif), condensed (heavy, tall and narrow), rounded (soft rounded letters), script (handwritten or cursive), or none (the logo has no letters, only a symbol)." : ""}`
}

/** Validated, with the code-side guarantees applied; null if unusable. */
function finalize(raw: unknown, colors: string[], sourceHash: string): ArtDirection | null {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const palette = (obj.palette && typeof obj.palette === "object" ? obj.palette : {}) as Record<string, unknown>
  const hex = (v: unknown) => (typeof v === "string" && /^#?[0-9a-fA-F]{6}$/.test(v.trim()) ? `#${v.trim().replace(/^#/, "").toLowerCase()}` : undefined)
  const list = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()).slice(0, max) : [])
  const avoid = list(obj.avoid, 9)
  // Always avoid the generic AI lifestyle scene and the AI-default product
  // look -- kept first so the 10-item cap never drops them.
  const required = [
    ...(avoid.some((a) => /beige|chai|mug|desk/i.test(a)) ? [] : [GENERIC_SCENE_AVOID]),
    ...CANDID_PHOTO_AVOID.filter((item) => !avoid.some((a) => a.toLowerCase() === item.toLowerCase())),
  ]
  avoid.unshift(...required)
  const candidate = {
    palette: {
      deep: hex(palette.deep),
      base: hex(palette.base),
      // The brand's real colours are kept exactly: the first as the accent,
      // the second as the pop. Only deep and base are derived.
      accent: colors[0] ?? hex(palette.accent),
      pop: colors[1] ?? hex(palette.pop),
    },
    mood: typeof obj.mood === "string" ? obj.mood.trim().split(/\s+/).slice(0, 5).join(" ") : undefined,
    motifs: list(obj.motifs, 6),
    cultural_context: typeof obj.cultural_context === "string" ? obj.cultural_context.trim() : undefined,
    // Candid phone photos are the default look.
    photo_style: typeof obj.photo_style === "string" && obj.photo_style.trim() ? obj.photo_style.trim() : CANDID_PHOTO_STYLE,
    avoid: avoid.slice(0, 10),
    source_hash: sourceHash,
    palette_source: colors.length ? "brand_colors" : "invented",
    ...(isLetteringStyle(obj.logo_lettering) ? { logo_lettering: obj.logo_lettering } : {}),
    derived_at: new Date().toISOString(),
  }
  const parsed = artDirectionSchema.safeParse(candidate)
  if (!parsed.success) {
    console.error("[art-direction] derived art direction failed validation:", parsed.error.issues[0]?.message)
    return null
  }
  return parsed.data
}

/** One model call -> art direction (vision when there are photos or a logo). Null on any failure. */
export async function deriveArtDirection(brand: Brandish, products: ProductLite[] = []): Promise<{ artDirection: ArtDirection | null; model: string }> {
  const colors = brandColors(brand)
  // Groq vision takes at most 3 images: 2 product photos + the logo (last).
  const images = [...products.map((p) => p.image_urls?.[0]).filter((u): u is string => !!u).slice(0, 2), ...(brand.logo_url ? [brand.logo_url] : [])].slice(0, VISION_MAX_IMAGES)
  const hasLogo = !!brand.logo_url && images[images.length - 1] === brand.logo_url
  const prompt = buildPrompt(brand, colors, products.slice(0, 3), hasLogo)
  const sourceHash = artDirectionSourceHash(brand, products)
  try {
    let content: string
    let model: string
    if (images.length) {
      model = MODELS.vision
      const parts: ChatCompletionContentPart[] = [{ type: "text", text: prompt }, ...images.map((url) => ({ type: "image_url" as const, image_url: { url } }))]
      const res = await getTextClientFor(model).chat.completions.create(
        { model, max_completion_tokens: 2000, ...visionReasoning("low"), response_format: { type: "json_object" }, messages: [{ role: "user", content: parts }] },
        { timeout: DERIVE_TIMEOUT_MS, maxRetries: 1 },
      )
      content = res.choices[0]?.message?.content ?? "{}"
    } else {
      // The larger creative model: the small scoring model fell back to stock
      // "Flat UI" palettes when it had to invent one.
      model = MODELS.creative
      const { response: res, model: answered } = await createTextCompletion(
        { model, reasoning_effort: "low", max_tokens: 1500, response_format: { type: "json_object" }, messages: [{ role: "user", content: prompt }] },
        { stage: "art_direction", timeout: DERIVE_TIMEOUT_MS },
      )
      model = answered
      content = res.choices[0]?.message?.content ?? "{}"
    }
    return { artDirection: finalize(JSON.parse(content), colors, sourceHash), model }
  } catch (err) {
    console.error("[art-direction] derivation failed (non-fatal):", err instanceof Error ? err.message : err)
    return { artDirection: null, model: images.length ? MODELS.vision : MODELS.creative }
  }
}

/**
 * The brand's art direction, deriving and caching it when it's missing,
 * stale (its source_hash no longer matches the brand) or `refresh` is set.
 * Updates `brand.brand_brain` in memory so every prompt builder in this
 * request sees it. `persist: false` derives without saving (the harnesses).
 * Never throws; falls back to whatever was cached, else null.
 */
export async function ensureArtDirection(
  db: Db,
  brand: Brandish,
  opts: { refresh?: boolean; persist?: boolean } = {},
): Promise<ArtDirection | null> {
  const cached = artDirectionFrom(brand)
  try {
    // The owner's edits stand until they explicitly refresh.
    if (cached?.edited_by_user && !opts.refresh) return cached
    const products = await loadProducts(db, brand.id)
    if (cached && !opts.refresh && cached.source_hash === artDirectionSourceHash(brand, products)) return cached

    const { artDirection, model } = await deriveArtDirection(brand, products)
    if (!artDirection) return cached

    const rawBrain = brand.brand_brain && typeof brand.brand_brain === "object" ? (brand.brand_brain as Record<string, unknown>) : {}
    const nextBrain = { ...rawBrain, art_direction: artDirection }
    ;(brand as { brand_brain: unknown }).brand_brain = nextBrain
    console.log(`[art-direction] ${cached ? "re-derived" : "derived"} for brand ${brand.id} with ${model} (palette ${artDirection.palette_source})`)

    if (opts.persist !== false) await persistArtDirection(db, brand.id, artDirection)
    return artDirection
  } catch (err) {
    console.error("[art-direction] ensure failed (non-fatal):", err instanceof Error ? err.message : err)
    return cached
  }
}

// Brands with a background derivation already queued in this instance.
const inFlight = new Set<string>()

/**
 * Derive (or re-derive) the brand's art direction after the response is
 * sent, re-reading the brand then so it sees the latest colours / profile.
 * Call from a route handler (after() needs the request scope). Never throws.
 */
export function scheduleArtDirection(brandId: string, opts: { before?: (admin: Db) => Promise<void>; then?: (admin: Db) => Promise<void> } = {}): void {
  if (inFlight.has(brandId)) return
  inFlight.add(brandId)
  try {
    after(async () => {
      try {
        // The admin client: the request's cookies are gone by now.
        const { createAdminClient } = await import("@/lib/supabase/server")
        const admin = await createAdminClient()
        // E.g. the website's colours and logo saved first, so the palette is built from them.
        if (opts.before) await opts.before(admin).catch((err) => console.error("[art-direction] before-step failed (non-fatal):", err instanceof Error ? err.message : err))
        const { data: brand } = await admin.from("brands").select("*").eq("id", brandId).single<BrandRow>()
        if (brand) await ensureArtDirection(admin, brand)
        // E.g. the brand's fonts, chosen from the logo lettering the derivation just read.
        if (opts.then) await opts.then(admin).catch((err) => console.error("[art-direction] then-step failed (non-fatal):", err instanceof Error ? err.message : err))
      } catch (err) {
        console.error("[art-direction] background derivation failed (non-fatal):", err instanceof Error ? err.message : err)
      } finally {
        inFlight.delete(brandId)
      }
    })
  } catch (err) {
    inFlight.delete(brandId)
    console.error("[art-direction] couldn't schedule a derivation (non-fatal):", err instanceof Error ? err.message : err)
  }
}

/**
 * For user-facing routes: the cached art direction as it is (stale or null)
 * for THIS request -- never waits on a model call. When it's missing or stale
 * a derivation runs in the background so the next generation gets it.
 */
export async function artDirectionForRequest(db: Db, brand: Brandish): Promise<ArtDirection | null> {
  const cached = artDirectionFrom(brand)
  // The owner's edits are never re-derived in the background.
  if (cached?.edited_by_user) return cached
  try {
    const products = await loadProducts(db, brand.id)
    if (!cached || cached.source_hash !== artDirectionSourceHash(brand, products)) scheduleArtDirection(brand.id)
  } catch (err) {
    console.error("[art-direction] freshness check failed (non-fatal):", err instanceof Error ? err.message : err)
  }
  return cached
}
