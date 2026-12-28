import { NextResponse } from "next/server"
import sharp from "sharp"
import { createClient, createAdminClient } from "@/lib/supabase/server"
import { buildError, ErrorCodes } from "@/types/api"
import type { BrandRow } from "@/types/database"
import { renderPostDesign } from "@/lib/image/post-design"
import type { PostDesign } from "@/lib/design/post-design-fields"

type Params = { params: Promise<{ brandId: string }> }

// Brand Kit preview (brand page): three sample posts drawn by the real post
// renderer with the brand's own palette, heading font and logo settings, on
// one of the brand's photos -- so a change to the kit shows exactly as posts
// will look. Nothing is generated and nothing is charged: it only draws.
export const maxDuration = 60

const SAMPLES: { label: string; design: PostDesign }[] = [
  { label: "Clean", design: { template: "product_focus", big_words: "Meet the bestseller", script_line: "made in small batches", seed: 3, style: "clean" } },
  { label: "Bold", design: { template: "bold_statement", big_words: "New drop", script_line: "made for you", seed: 7, style: "bold" } },
  { label: "Editorial", design: { template: "quote_card", big_words: "Made to be kept", script_line: "from our studio", seed: 11, style: "editorial" } },
]

/** One of the brand's own photos (collected or product), or null for the plain palette background. */
async function samplePhoto(brandId: string): Promise<string | null> {
  const admin = await createAdminClient()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: images } = await (admin.from("brand_images") as any)
    .select("url")
    .eq("brand_id", brandId)
    .eq("is_active", true)
    .eq("quality_ok", true)
    .neq("source", "ugc")
    .order("created_at", { ascending: false })
    .limit(1) as { data: { url: string }[] | null }
  if (images?.[0]?.url) return images[0].url
  const { data: products } = await admin.from("products").select("image_urls").eq("brand_id", brandId).limit(20) as { data: { image_urls: string[] | null }[] | null }
  return products?.flatMap((p) => p.image_urls ?? []).find((u) => /^https?:\/\//.test(u)) ?? null
}

export async function GET(_request: Request, { params }: Params) {
  const { brandId } = await params
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  const { data: brand } = await supabase.from("brands").select("*").eq("id", brandId).eq("user_id", user.id).maybeSingle<BrandRow>()
  if (!brand) return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })

  const photo = await samplePhoto(brandId).catch(() => null)
  const posts: { label: string; image_url: string }[] = []
  for (const sample of SAMPLES) {
    try {
      const jpg = await renderPostDesign(brand, photo, sample.design, "4:5")
      // Half size: a preview tile, not the post.
      const small = await sharp(jpg).resize(540).jpeg({ quality: 82 }).toBuffer()
      posts.push({ label: sample.label, image_url: `data:image/jpeg;base64,${small.toString("base64")}` })
    } catch (err) {
      console.error(`[brands/${brandId}/kit-preview] ${sample.label} render failed (skipped):`, err instanceof Error ? err.message : err)
    }
  }
  if (posts.length === 0) return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Couldn't draw the preview. Please try again."), { status: 500 })
  return NextResponse.json({ data: { posts, has_photo: !!photo } })
}
