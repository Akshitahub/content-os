import { NextResponse } from "next/server"
import { createClient, createAdminClient } from "@/lib/supabase/server"
import { buildError, ErrorCodes } from "@/types/api"
import type { BrandRow } from "@/types/database"
import { LOGO_MAX_BYTES, LOGO_TYPES } from "@/lib/image/logo-upload"
import { storeBrandLogo, LogoStoreError, type StoredLogo } from "@/lib/image/logo-store"
import { logAudit, requestIp } from "@/lib/security/audit"

// Brand settings -> "Brand logo": the uploaded file (PNG / JPG / SVG) is
// processed (lib/image/logo-upload.ts: background removed from a JPG,
// margins trimmed, SVG rasterised, a light / dark contrast variant made),
// stored in our storage (lib/image/logo-store.ts), and replaces the brand's logo_url (the scraped
// one included). No credits -- it's the brand's own file.
export const maxDuration = 60

type RouteParams = { params: Promise<{ brandId: string }> }

export async function POST(request: Request, { params }: RouteParams) {
  const { brandId } = await params
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })

  const { data: brand } = await supabase.from("brands").select("id").eq("id", brandId).eq("user_id", user.id).single<Pick<BrandRow, "id">>()
  if (!brand) return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })

  let file: FormDataEntryValue | null
  try {
    file = (await request.formData()).get("logo")
  } catch {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Send the logo as form data."), { status: 400 })
  }
  if (!(file instanceof File)) return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Choose a logo file."), { status: 400 })
  if (!LOGO_TYPES.has(file.type)) return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Upload a PNG, JPG or SVG logo."), { status: 400 })
  if (file.size > LOGO_MAX_BYTES) return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "That logo is over 5 MB."), { status: 400 })

  // Our storage (admin: the path starts with the user's id, ownership checked above).
  const admin = await createAdminClient()
  let stored: StoredLogo
  try {
    stored = await storeBrandLogo(admin, user.id, brandId, Buffer.from(await file.arrayBuffer()), file.type)
  } catch (err) {
    if (err instanceof LogoStoreError && err.code === "unreadable") {
      console.error(`[brands/${brandId}/logo] couldn't read the logo:`, err.message)
      return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Couldn't read that image -- try a PNG."), { status: 400 })
    }
    console.error(`[brands/${brandId}/logo] save failed:`, err instanceof Error ? err.message : err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Couldn't save the logo. Please try again."), { status: 500 })
  }
  const logo = stored.processed
  const mainUrl = stored.logo_url
  const variantUrl = stored.logo_variant_url
  await logAudit({ actorType: "user", actorId: user.id, action: "brand.logo_upload", targetType: "brand", targetId: brandId, meta: { background_removed: logo.backgroundRemoved }, ip: requestIp(request) })
  return NextResponse.json({
    data: {
      logo_url: mainUrl,
      logo_variant_url: variantUrl,
      background_removed: logo.backgroundRemoved,
      reads_on_light: logo.readsOnLight,
      reads_on_dark: logo.readsOnDark,
    },
  })
}
