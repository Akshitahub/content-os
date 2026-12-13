import { NextResponse } from "next/server"
import { copyQualityPass } from "@/lib/ai/copy-quality"
import { sumCostUsd as addCostUsd } from "@/lib/ai/pricing"
import { createClient } from "@/lib/supabase/server"
import { generateContentSchema } from "@/lib/validations/ai"
import { generateContent } from "@/lib/ai/content-generator"
import { buildError, ErrorCodes } from "@/types/api"
import { checkAndIncrementUsage, refundGenerationUsage, logGenerationOutcome } from "@/lib/usage/check-and-increment-usage"
import { CONTENT_FORMAT_CREDIT_COSTS } from "@/lib/usage/credit-costs"
import { captureServerEvent } from "@/lib/analytics/posthog"
import { buildPatternNote } from "@/lib/ai/pattern-match"
import { resolveCaptionEngagementRatings } from "@/lib/ai/engagement-ratings"
import { adCopyPatternText, buildContentPatternNote } from "@/lib/ai/content-pattern-note"
import { fetchPastExamples } from "@/lib/ai/past-examples"
import type { BrandRow, ProductRow } from "@/types/database"
import type { GeneratedCaption, ReelScript, CarouselContent, AdCopy, ContentFormat } from "@/types/app"
import { getActiveLessons, LESSON_SCOPE_FOR_FORMAT } from "@/lib/ai/brand-brain"
import { recordContentEvent, type ContentEventType } from "@/lib/usage/content-events"
import { enforceRateLimits } from "@/lib/security/rate-limit"

/**
 * "How this compares to what's worked before" — a rough, honest keyword
 * pattern-match against the brand's own rating history, not a scored
 * prediction. Non-fatal on failure; captions only, to start.
 */
async function fetchCaptionPatternNote(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  brandId: string,
  captionText: string
): Promise<string | null> {
  try {
    const { data } = await supabase.from("captions")
      .select("id, caption_text, user_rating")
      .eq("brand_id", brandId)
      .not("user_rating", "is", null)
      .order("created_at", { ascending: false })
      .limit(20) as { data: { id: string; caption_text: string; user_rating: number }[] | null }
    const ratedItems = await resolveCaptionEngagementRatings(supabase, data ?? [])
    return buildPatternNote(captionText, ratedItems)
  } catch (err) {
    console.error("[ai/content/generate] fetchCaptionPatternNote failed (non-fatal):", err)
    return null
  }
}

export async function POST(request: Request) {
  console.log("[ai/content/generate] POST called")

  let supabase
  try {
    supabase = await createClient()
  } catch (err) {
    console.error("[ai/content/generate] createClient failed:", err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error."), { status: 500 })
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  const rateLimited = await enforceRateLimits(user.id, "generate")
  if (rateLimited) return rateLimited

  let body: unknown
  try { body = await request.json() } catch {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Invalid JSON."), { status: 400 })
  }

  const parsed = generateContentSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Validation failed.", parsed.error.message), { status: 400 })

  const { brandId, productId, format, platform, hookText, additionalContext } = parsed.data

  // Cost depends on `format` (a Hook/Caption-weight text-only generation
  // and a full Carousel are wildly different real costs) — moved after
  // body parsing (was previously checked before the request body was even
  // read) so the format is actually known before charging for it.
  const cost = CONTENT_FORMAT_CREDIT_COSTS[format]
  const feature = `content_${format}`
  const usageCheck = await checkAndIncrementUsage(user.id, cost, feature)
  if (!usageCheck.ok) {
    const code = usageCheck.status === 429 ? ErrorCodes.USAGE_LIMIT_EXCEEDED : ErrorCodes.INTERNAL_ERROR
    return NextResponse.json(buildError(code, usageCheck.message), { status: usageCheck.status })
  }
  const logId = usageCheck.logId

  const { data: brand } = await supabase.from("brands").select("*").eq("id", brandId).eq("user_id", user.id).single<BrandRow>()
  if (!brand) return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })

  let product: ProductRow | null = null
  if (productId) {
    const { data: prod } = await supabase.from("products").select("*").eq("id", productId).eq("brand_id", brandId).single<ProductRow>()
    product = prod
  }

  // Feed the brand's own past highly-rated content of this same format back
  // into the prompt as few-shot examples — ratings were being captured and
  // never used. Only ever real, brand-specific examples; skip entirely if
  // none exist yet rather than fabricating a style pattern for a new brand.
  const pastExamples = await fetchPastExamples(supabase, brandId, format)

  const startTime = Date.now()
  let result: Awaited<ReturnType<typeof generateContent>>

  try {
    const lessonScope = LESSON_SCOPE_FOR_FORMAT[format]
    const lessons = lessonScope ? await getActiveLessons(supabase, brandId, lessonScope) : []
    result = await generateContent(brand, format, { product, platform, hookText, additionalContext, pastExamples, lessons })
  } catch (err) {
    console.error("[ai/content/generate] generation failed:", err)
    await logGenerationOutcome(supabase, logId, {
      user_id: user.id, brand_id: brandId, feature, model: "meta/llama-3.1-70b-instruct",
      latency_ms: Date.now() - startTime, success: false,
      error_message: err instanceof Error ? err.message : "Unknown error",
    })
    await refundGenerationUsage(supabase, user.id, cost, logId)
    return NextResponse.json(buildError(ErrorCodes.AI_GENERATION_FAILED, "AI generation failed. Please try again."), { status: 500 })
  }

  // The quality pass (lib/ai/copy-quality.ts) on the text-only formats:
  // scored, one rewrite below 8, the better kept. No credit change.
  if (format === "social_post") {
    const pass = await copyQualityPass({
      brand, kind: "caption", item: result.data as GeneratedCaption,
      fields: { caption_text: (result.data as GeneratedCaption).caption_text },
      apply: (c, f) => ({ ...c, caption_text: f.caption_text ?? c.caption_text, character_count: (f.caption_text ?? c.caption_text).length }),
      label: "content caption",
    })
    result = { ...result, data: pass.item, costUsd: addCostUsd(result.costUsd, pass.costUsd) }
  } else if (format === "ad_copy") {
    const ad = result.data as AdCopy
    const pass = await copyQualityPass({
      brand, kind: "ad_copy", item: ad,
      fields: { headline: ad.headline, primary_text: ad.primary_text, ...(ad.description ? { description: ad.description } : {}) },
      apply: (a, f) => ({ ...a, headline: f.headline ?? a.headline, primary_text: f.primary_text ?? a.primary_text, description: f.description ?? a.description }),
      label: "ad copy",
    })
    result = { ...result, data: pass.item, costUsd: addCostUsd(result.costUsd, pass.costUsd) }
  } else if (format === "reel_script") {
    const script = result.data as ReelScript
    const pass = await copyQualityPass({
      brand, kind: "reel_script", item: script,
      fields: { hook: script.hook, ...Object.fromEntries(script.scenes.map((s, i) => [`scene_${i + 1}_voiceover`, s.voiceover_or_text_overlay])), ...(script.caption ? { caption: script.caption } : {}) },
      apply: (r, f) => ({ ...r, hook: f.hook ?? r.hook, caption: f.caption ?? r.caption, scenes: r.scenes.map((s, i) => ({ ...s, voiceover_or_text_overlay: f[`scene_${i + 1}_voiceover`] ?? s.voiceover_or_text_overlay })) }),
      label: "reel script",
    })
    result = { ...result, data: pass.item, costUsd: addCostUsd(result.costUsd, pass.costUsd) }
  }

  const latencyMs = Date.now() - startTime

  // How a new ad compares with the brand's own rated ads (fail-soft, never
  // throws) -- started now, on the final copy, so it runs alongside the
  // save and logging below.
  const adPatternNotePromise = format === "ad_copy"
    ? buildContentPatternNote(supabase, brandId, "ad_copy", adCopyPatternText(result.data as AdCopy))
    : null

  // Persist each format to its own table
  let reelScriptId: string | null = null
  // The row this generation saved, for its "generated" content event.
  let eventContent: { type: ContentEventType; id: string | null } | null = null
  try {
    if (format === "social_post") {
      const caption = result.data as GeneratedCaption
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: row } = await (supabase.from("captions") as any).insert({
        brand_id: brandId, product_id: productId ?? null,
        caption_text: caption.caption_text, hashtags: caption.hashtags,
        cta: caption.cta, character_count: caption.character_count,
        platform: platform ?? "instagram", model_used: result.model,
        is_saved: true,
      }).select("id").single() as { data: { id: string } | null }
      eventContent = { type: "caption", id: row?.id ?? null }
    } else if (format === "reel_script") {
      const script = result.data as ReelScript
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: savedScript } = await (supabase.from("reel_scripts") as any).insert({
        brand_id: brandId, product_id: productId ?? null,
        platform: platform ?? null, hook: script.hook,
        scenes: script.scenes, caption: script.caption ?? null,
        hashtags: script.hashtags ?? [], is_saved: true,
      }).select("id").single()
      reelScriptId = savedScript?.id ?? null
    } else if (format === "carousel") {
      const carousel = result.data as CarouselContent
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: row } = await (supabase.from("carousels") as any).insert({
        brand_id: brandId, product_id: productId ?? null,
        platform: platform ?? null,
        slides: carousel.slides, hashtags: carousel.hashtags ?? [],
        is_saved: true,
      }).select("id").single() as { data: { id: string } | null }
      eventContent = { type: "carousel", id: row?.id ?? null }
    } else if (format === "ad_copy") {
      const ad = result.data as AdCopy
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: row } = await (supabase.from("ad_copies") as any).insert({
        brand_id: brandId, product_id: productId ?? null,
        platform: platform ?? null, headline: ad.headline,
        primary_text: ad.primary_text, description: ad.description ?? null,
        cta_button: ad.cta_button ?? null, is_saved: true,
      }).select("id").single() as { data: { id: string } | null }
      eventContent = { type: "ad_copy", id: row?.id ?? null }
    }
  } catch (persistErr) {
    console.error("[ai/content/generate] persist failed (non-fatal):", persistErr)
  }
  if (eventContent) {
    recordContentEvent(supabase, { userId: user.id, brandId, contentType: eventContent.type, contentId: eventContent.id, event: "generated", meta: { model: result.model, cost_usd: result.costUsd } })
  }

  await logGenerationOutcome(supabase, logId, {
    user_id: user.id, brand_id: brandId, feature, model: result.model,
    prompt_tokens: result.usage?.prompt_tokens ?? null,
    completion_tokens: result.usage?.completion_tokens ?? null,
    total_tokens: result.usage?.total_tokens ?? null,
    cost_usd: result.costUsd,
    latency_ms: latencyMs, success: true,
  })

  await captureServerEvent(user.id, "content_generated", { content_type: format, brand_id: brandId, platform: platform ?? null })

  let content = result.data
  if (format === "social_post") {
    const caption = result.data as GeneratedCaption
    const patternNote = await fetchCaptionPatternNote(supabase, brandId, caption.caption_text)
    content = { ...caption, pattern_note: patternNote }
  } else if (adPatternNotePromise) {
    content = { ...(result.data as AdCopy), pattern_note: await adPatternNotePromise }
  }

  return NextResponse.json(
    {
      data: {
        format,
        content,
        ...(format === "reel_script" ? { id: reelScriptId } : {}),
      },
    },
    { status: 200 }
  )
}
