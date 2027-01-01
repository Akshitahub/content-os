import { processLogo, LOGO_MAX_BYTES, type ProcessedLogo } from "@/lib/image/logo-upload"
import { safeFetch } from "@/lib/web/safe-fetch"

/**
 * A brand logo into our storage: processed (lib/image/logo-upload.ts --
 * background removed, margins trimmed, SVG rasterised, a contrast variant
 * made), uploaded to the brand-images bucket and set as the brand's
 * logo_url / logo_variant_url. Shared by the upload route
 * (api/v1/brands/[brandId]/logo) and the website import, which copies the
 * logo it found instead of keeping a link to someone else's site.
 * Server-only (sharp).
 */

export const LOGO_BUCKET = "brand-images"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export class LogoStoreError extends Error {
  constructor(public code: "unreadable" | "upload" | "update", message: string) {
    super(message)
  }
}

export interface StoredLogo {
  logo_url: string
  logo_variant_url: string | null
  processed: ProcessedLogo
}

const isMissingVariantColumn = (error: { message?: string } | null) => !!error?.message && /logo_variant_url/.test(error.message) && /column|schema cache/i.test(error.message)

/** True for a logo already in our own storage (uploaded by the user, or copied before). */
export function isStoredLogo(url: string | null | undefined): boolean {
  return !!url && url.includes(`/storage/v1/object/public/${LOGO_BUCKET}/`)
}

/**
 * Process, upload and save. `db` must be able to write storage and the
 * brand row (the admin client; ownership is the caller's check). The path
 * starts with the owner's id. Throws LogoStoreError.
 */
export async function storeBrandLogo(db: Db, userId: string, brandId: string, bytes: Buffer, mimeType: string): Promise<StoredLogo> {
  let processed: ProcessedLogo
  try {
    processed = await processLogo(bytes, mimeType)
  } catch (err) {
    throw new LogoStoreError("unreadable", err instanceof Error ? err.message : "unreadable")
  }
  return storeProcessedLogo(db, userId, brandId, processed)
}

/** Upload and save an already processed logo. Throws LogoStoreError. */
async function storeProcessedLogo(db: Db, userId: string, brandId: string, processed: ProcessedLogo): Promise<StoredLogo> {
  const stamp = Date.now()
  const upload = async (buf: Buffer, name: string): Promise<string | null> => {
    const path = `${userId}/${brandId}/logo-${stamp}-${name}.png`
    const { error } = await db.storage.from(LOGO_BUCKET).upload(path, buf, { contentType: "image/png", upsert: true })
    if (error) {
      console.error(`[logo-store] ${brandId} upload failed (${name}):`, error.message)
      return null
    }
    return db.storage.from(LOGO_BUCKET).getPublicUrl(path).data.publicUrl as string
  }
  const [mainUrl, variantUrl] = await Promise.all([upload(processed.main, "main"), upload(processed.variant, "variant")])
  if (!mainUrl) throw new LogoStoreError("upload", "upload failed")

  const brands = () => db.from("brands")
  let { error } = await brands().update({ logo_url: mainUrl, logo_variant_url: variantUrl }).eq("id", brandId) as { error: { message: string } | null }
  // Before migration 068: the logo itself is still saved.
  if (isMissingVariantColumn(error)) ({ error } = await brands().update({ logo_url: mainUrl }).eq("id", brandId) as { error: { message: string } | null })
  if (error) throw new LogoStoreError("update", error.message)
  return { logo_url: mainUrl, logo_variant_url: variantUrl, processed }
}

const RASTER_TYPES = /^image\/(png|jpe?g|webp|gif|avif)$/i

/** A logo candidate's bytes and type: an http(s) image through safeFetch, or an inline SVG data: URL. Null when unusable. */
async function loadCandidate(url: string): Promise<{ bytes: Buffer; mimeType: string } | null> {
  const svgData = url.match(/^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/)
  if (svgData) {
    const bytes = Buffer.from(svgData[1]!, "base64")
    return bytes.length > 0 && bytes.length <= LOGO_MAX_BYTES ? { bytes, mimeType: "image/svg+xml" } : null
  }
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const { res, body } = await safeFetch(url, {
      maxBytes: LOGO_MAX_BYTES,
      timeoutMs: 8_000,
      accept: (type) => !type || type.startsWith("image/") || type.includes("octet-stream"),
    })
    if (!res.ok || body.length < 64) return null
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase()
    const looksSvg = type === "image/svg+xml" || /\.svg(\?|$)/i.test(url) || /^\s*(<\?xml[^>]*>\s*)?<svg\b/i.test(body.subarray(0, 512).toString("utf8"))
    if (looksSvg) return { bytes: body, mimeType: "image/svg+xml" }
    // processLogo only branches on SVG; sharp reads the rest from the bytes.
    return RASTER_TYPES.test(type) || !type || type.includes("octet-stream") ? { bytes: body, mimeType: "image/png" } : null
  } catch {
    return null
  }
}

/**
 * Copy the first usable logo candidate found on the brand's website into our
 * storage. Never replaces a logo the user uploaded: when the brand's
 * logo_url is already in our storage it does nothing. Never throws;
 * resolves to the stored logo, or null.
 */
export async function importBrandLogo(db: Db, userId: string, brandId: string, candidates: string[]): Promise<StoredLogo | null> {
  try {
    const { data: current } = await db.from("brands").select("logo_url").eq("id", brandId).single() as { data: { logo_url: string | null } | null }
    if (isStoredLogo(current?.logo_url)) return null
    for (const url of candidates.slice(0, 3)) {
      const loaded = await loadCandidate(url)
      if (!loaded) continue
      try {
        // Re-checked right before the save: the user may have uploaded one meanwhile.
        const { data: again } = await db.from("brands").select("logo_url").eq("id", brandId).single() as { data: { logo_url: string | null } | null }
        if (isStoredLogo(again?.logo_url)) return null
        const processed = await processLogo(loaded.bytes, loaded.mimeType)
        // A speck (a 1px tracker, a tiny icon) isn't a logo.
        const meta = await (await import("sharp")).default(processed.main).metadata()
        if ((meta.width ?? 0) < 32 && (meta.height ?? 0) < 32) continue
        return await storeProcessedLogo(db, userId, brandId, processed)
      } catch (err) {
        console.error(`[logo-store] ${brandId} candidate failed (trying the next):`, err instanceof Error ? err.message : err)
      }
    }
    return null
  } catch (err) {
    console.error(`[logo-store] ${brandId} import failed (non-fatal):`, err instanceof Error ? err.message : err)
    return null
  }
}
