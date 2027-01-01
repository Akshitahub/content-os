import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { updateBrandSchema } from "@/lib/validations/brand"
import { buildError, ErrorCodes } from "@/types/api"
import type { BrandRow } from "@/types/database"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/types/database"
import { isMissingBrandBrainColumn } from "@/lib/brand-brain-profile"
import { scheduleArtDirection } from "@/lib/ai/art-direction"
import { scheduleBrandPhotoSync } from "@/lib/brand-photos"
import { logAudit, requestIp } from "@/lib/security/audit"

type RouteParams = { params: Promise<{ brandId: string }> }

async function getAuthorizedBrand(brandId: string) {
  let supabase
  try {
    supabase = await createClient()
  } catch (err) {
    console.error("[brands/[brandId]] createClient failed:", err)
    return { error: "server_error" as const, supabase: null, user: null, brand: null }
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return { error: "unauthenticated" as const, supabase, user: null, brand: null }
  }

  const { data: brand, error } = await supabase
    .from("brands")
    .select("*")
    .eq("id", brandId)
    .single<BrandRow>()

  if (error || !brand) {
    return { error: "not_found" as const, supabase, user, brand: null }
  }

  if (brand.user_id !== user.id) {
    return { error: "unauthorized" as const, supabase, user, brand: null }
  }

  return { error: null, supabase, user, brand }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function brandsTable(supabase: SupabaseClient<Database>): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (supabase as any).from("brands")
}

export async function GET(_request: Request, { params }: RouteParams) {
  const { brandId } = await params
  console.log(`[brands/${brandId}] GET called`)
  const result = await getAuthorizedBrand(brandId)

  if (result.error === "server_error") return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error."), { status: 500 })
  if (result.error === "unauthenticated") return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  if (result.error === "not_found") return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })
  if (result.error === "unauthorized") return NextResponse.json(buildError(ErrorCodes.UNAUTHORIZED, "You do not have access to this brand."), { status: 403 })

  return NextResponse.json({ data: result.brand })
}

export async function PUT(request: Request, { params }: RouteParams) {
  const { brandId } = await params
  console.log(`[brands/${brandId}] PUT called`)
  const result = await getAuthorizedBrand(brandId)

  if (result.error === "server_error") return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error."), { status: 500 })
  if (result.error === "unauthenticated") return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  if (result.error === "not_found") return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })
  if (result.error === "unauthorized") return NextResponse.json(buildError(ErrorCodes.UNAUTHORIZED, "You do not have access to this brand."), { status: 403 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Invalid JSON body."), { status: 400 })
  }

  const parsed = updateBrandSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Validation failed.", parsed.error.message), { status: 400 })
  }

  try {
    const runUpdate = (fields: Record<string, unknown>) => brandsTable(result.supabase!)
      .update(fields)
      .eq("id", brandId)
      .select()
      .single() as Promise<{ data: BrandRow | null; error: { code?: string; message: string } | null }>
    // The Brand Brain editor sends only the profile -- keep the derived art
    // direction (lib/ai/art-direction.ts) it doesn't know about, from a fresh
    // read: a background derivation may have saved a newer one since this
    // request started.
    const fields: Record<string, unknown> = { ...parsed.data }
    if (fields.brand_brain && typeof fields.brand_brain === "object") {
      const { data: fresh } = await brandsTable(result.supabase!).select("brand_brain").eq("id", brandId).single() as { data: { brand_brain: unknown } | null }
      const freshBrain = fresh?.brand_brain && typeof fresh.brand_brain === "object" ? (fresh.brand_brain as Record<string, unknown>) : null
      // Also the auto / edited markers and derivation status of the self-filling
      // Brand Brain, what the website gave (site_design) and the "Is this your
      // brand?" answer (look_check).
      const kept = Object.fromEntries(["art_direction", "field_meta", "derivation", "site_design", "look_check"].filter((k) => freshBrain?.[k] !== undefined).map((k) => [k, freshBrain![k]]))
      if (Object.keys(kept).length) fields.brand_brain = { ...(fields.brand_brain as Record<string, unknown>), ...kept }
    }
    let { data: updated, error } = await runUpdate(fields)

    // Migration 060 not run yet: save everything else, but say so plainly if
    // the Brand Brain was all that was being saved.
    if (isMissingBrandBrainColumn(error)) {
      const { brand_brain: _brandBrain, ...rest } = parsed.data
      if (Object.keys(rest).length === 0) {
        return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Brand Brain isn't available yet -- database migration 060 hasn't been run."), { status: 503 })
      }
      ;({ data: updated, error } = await runUpdate(rest))
    }

    // Migration 078 not run yet: the pillar styles can't be saved.
    if (error && /pillar_styles/.test(error.message) && /column|schema cache/i.test(error.message)) {
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Post styles per pillar aren't available yet -- database migration 078 hasn't been run."), { status: 503 })
    }
    // Migration 077 not run yet: the logo size can't be saved.
    if (error && /logo_size/.test(error.message) && /column|schema cache/i.test(error.message)) {
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Logo size isn't available yet -- database migration 077 hasn't been run."), { status: 503 })
    }
    // Migration 068 not run yet: the logo options can't be saved.
    if (error && /logo_on_posts|logo_position/.test(error.message) && /column|schema cache/i.test(error.message)) {
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Logo options aren't available yet -- database migration 068 hasn't been run."), { status: 503 })
    }

    if (error) {
      console.error(`[brands/${brandId}] PUT update error:`, error)
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to update brand.", error.message), { status: 500 })
    }

    // What the art direction is derived from changed: re-derive after the
    // response (a no-op if its source hash still matches).
    const before = result.brand as Record<string, unknown> | undefined
    const artInputs = ["name", "niche", "description", "primary_color", "color_palette", "logo_url"] as const
    if (artInputs.some((k) => k in parsed.data && JSON.stringify((parsed.data as Record<string, unknown>)[k] ?? null) !== JSON.stringify(before?.[k] ?? null))) {
      scheduleArtDirection(brandId)
    }
    // A new website: collect its photos after the response (lib/brand-photos.ts).
    if ("website_url" in parsed.data && parsed.data.website_url && parsed.data.website_url !== before?.website_url) {
      scheduleBrandPhotoSync(brandId, { website: true, instagram: false })
    }

    return NextResponse.json({ data: updated })
  } catch (err) {
    console.error(`[brands/${brandId}] PUT unexpected error:`, err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to update brand."), { status: 500 })
  }
}

export async function DELETE(request: Request, { params }: RouteParams) {
  const { brandId } = await params
  console.log(`[brands/${brandId}] DELETE called`)
  const result = await getAuthorizedBrand(brandId)

  if (result.error === "server_error") return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error."), { status: 500 })
  if (result.error === "unauthenticated") return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  if (result.error === "not_found") return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })
  if (result.error === "unauthorized") return NextResponse.json(buildError(ErrorCodes.UNAUTHORIZED, "You do not have access to this brand."), { status: 403 })

  try {
    const { error } = await brandsTable(result.supabase!)
      .update({ is_active: false })
      .eq("id", brandId) as { error: { message: string } | null }

    if (error) {
      console.error(`[brands/${brandId}] DELETE error:`, error)
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to delete brand.", error.message), { status: 500 })
    }

    await logAudit({ actorType: "user", actorId: result.user!.id, action: "brand.delete", targetType: "brand", targetId: brandId, ip: requestIp(request) })
    return NextResponse.json({ data: { deleted: true } })
  } catch (err) {
    console.error(`[brands/${brandId}] DELETE unexpected error:`, err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to delete brand."), { status: 500 })
  }
}
