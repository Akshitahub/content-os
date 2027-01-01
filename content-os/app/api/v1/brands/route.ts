import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createBrandSchema } from "@/lib/validations/brand"
import { buildError, ErrorCodes } from "@/types/api"
import type { BrandRow } from "@/types/database"
import { PLAN_LIMITS } from "@/types/app"
import type { UserPlan } from "@/types/app"
import { isInternalUnlimited } from "@/lib/usage/is-internal-unlimited"
import { applyWebsiteDesign, colorColumnsFrom, saveBrandFonts, siteDesignFrom } from "@/lib/brand-website-design"
import { scheduleArtDirection } from "@/lib/ai/art-direction"
import { scheduleBrandPhotoSync } from "@/lib/brand-photos"
import { scheduleBrandBrainDerivation } from "@/lib/ai/brand-brain-derive"

export async function GET() {
  console.log("[brands] GET called")
  let supabase
  try {
    supabase = await createClient()
  } catch (err) {
    console.error("[brands] createClient failed:", err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error initializing request."), { status: 500 })
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  }

  try {
    const { data: brands, error } = await supabase
      .from("brands")
      .select("*")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .returns<BrandRow[]>()

    if (error) {
      console.error("[brands] GET fetch error:", error)
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to fetch brands.", error.message), { status: 500 })
    }

    return NextResponse.json({ data: brands })
  } catch (err) {
    console.error("[brands] GET unexpected error:", err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to fetch brands."), { status: 500 })
  }
}

export async function POST(request: Request) {
  console.log("[brands] POST called")
  let supabase
  try {
    supabase = await createClient()
  } catch (err) {
    console.error("[brands] createClient failed:", err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error initializing request."), { status: 500 })
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Invalid JSON body."), { status: 400 })
  }

  const parsed = createBrandSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Validation failed.", parsed.error.message), { status: 400 })
  }

  if (!isInternalUnlimited(user.id)) {
    try {
      const { data: userRow, error: userError } = await supabase
        .from("users")
        .select("plan")
        .eq("id", user.id)
        .single<{ plan: UserPlan }>()

      if (userError || !userRow) {
        console.error("[brands] POST plan lookup error:", userError)
        return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to verify plan."), { status: 500 })
      }

      const { count: brandCount, error: countError } = await supabase
        .from("brands")
        .select("*", { count: "exact", head: true })
        .eq("user_id", user.id)
        .eq("is_active", true)

      if (countError) {
        console.error("[brands] POST brand count error:", countError)
        return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to verify brand count."), { status: 500 })
      }

      const brandLimit = PLAN_LIMITS[userRow.plan].brands
      if ((brandCount ?? 0) >= brandLimit) {
        return NextResponse.json(
          buildError(ErrorCodes.USAGE_LIMIT_EXCEEDED, `You've reached the maximum of ${brandLimit} brands on your plan. Upgrade to add more.`),
          { status: 403 }
        )
      }
    } catch (err) {
      console.error("[brands] POST plan/limit check unexpected error:", err)
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to verify plan limits."), { status: 500 })
    }
  }

  try {
    // A brand added with a website gets the same look as an imported one
    // (lib/brand-website-design.ts): the colours the form read from the site
    // are saved with the row; the logo (and, when the form sent nothing, the
    // whole look) is read and stored before the art direction is derived.
    const { website_design: websiteDesign, ...fields } = parsed.data
    const websiteUrl = typeof fields.website_url === "string" && fields.website_url.trim() ? fields.website_url.trim() : null
    const row: Record<string, unknown> = { ...fields, user_id: user.id }
    if (websiteUrl) {
      Object.assign(row, colorColumnsFrom(websiteDesign))
      row.brand_brain = { ...((fields.brand_brain as Record<string, unknown> | undefined) ?? {}), site_design: siteDesignFrom(websiteDesign, websiteUrl) }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: brand, error } = await (supabase.from("brands") as any)
      .insert(row)
      .select()
      .single() as { data: BrandRow | null; error: { message: string } | null }

    if (error) {
      console.error("[brands] POST insert error:", error)
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to create brand.", error.message), { status: 500 })
    }

    // Its art direction (lib/ai/art-direction.ts), derived after the response.
    if (brand?.id) scheduleArtDirection(brand.id, websiteUrl ? { before: (admin) => applyWebsiteDesign(admin, brand.id, websiteDesign ?? null), then: (admin) => saveBrandFonts(admin, brand.id) } : {})
    // Its real photos (website + Instagram, lib/brand-photos.ts), collected after the response.
    if (brand?.id) scheduleBrandPhotoSync(brand.id)
    // Its Brand Brain fills itself from the website / Instagram (lib/ai/brand-brain-derive.ts).
    if (brand?.id) scheduleBrandBrainDerivation(brand.id)
    return NextResponse.json({ data: brand }, { status: 201 })
  } catch (err) {
    console.error("[brands] POST unexpected error:", err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to create brand."), { status: 500 })
  }
}
