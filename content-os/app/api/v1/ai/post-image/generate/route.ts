import { isLifestyleTemplate, postImageFromBrandPhoto, prefersCustomerPhoto } from "@/lib/ai/catalogue-photos"
import { photoCredit } from "@/lib/photo-credit"
import { recordGeneratedSubjects } from "@/lib/image/subject-boxes"
import { NextResponse } from "next/server"
import { noteGenerationBrand } from "@/lib/ai/provider-fallback"
import { createClient, createAdminClient } from "@/lib/supabase/server"
import { PHOTO_KINDS_FOR } from "@/lib/brand-photos"
import { chooseFittingPhotos, photoFitItem } from "@/lib/ai/photo-fit"
import { generatePostImageSchema } from "@/lib/validations/ai"
import { attemptsCostUsd, generatePostImage, type ImageGenerationAttempt } from "@/lib/ai/post-image-pipeline"
import { resolveColorThemes, findColorTheme } from "@/lib/design/color-themes"
import { buildError, ErrorCodes } from "@/types/api"
import { checkAndIncrementUsage, refundGenerationUsage, logGenerationOutcome } from "@/lib/usage/check-and-increment-usage"
import { POST as POST_CREDIT_COST } from "@/lib/usage/credit-costs"
import { checkAndIncrementPostImageSession } from "@/lib/usage/post-image-regenerate-session"
import { isInternalUnlimited } from "@/lib/usage/is-internal-unlimited"
import { withDeadline, DeadlineExceededError, GENERATION_TIMED_OUT_MESSAGE } from "@/lib/utils/with-deadline"
import type { BrandRow, ProductRow } from "@/types/database"
import type { UserPlan } from "@/types/app"
import { timedGenerationRoute, type GenerationTimer } from "@/lib/utils/generation-timing"
import { prepareGeneratedImage } from "@/lib/storage/generated-image"
import { sanitizeVisualBrief } from "@/lib/ai/visual-brief"
import { recordContentEvent } from "@/lib/usage/content-events"
import { sampleImageAlignment } from "@/lib/ai/image-alignment"
import { artDirectionForRequest } from "@/lib/ai/art-direction"
import { enforceRateLimits } from "@/lib/security/rate-limit"

const BUCKET = "brand-images"
const FEATURE = "post_image"

/**
 * Persists every attempt fetchBackgroundImage made (not just the final
 * outcome) — see docs/research/post-imagery-diagnosis.md issue 3. Never
 * blocks or fails the response over this: it's pure observability, and a
 * logging failure here must never look like an image-generation failure
 * to the user.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function persistAttempts(supabase: any, brandId: string, attempts: ImageGenerationAttempt[]): Promise<void> {
  if (attempts.length === 0) return
  try {
    // The insert result was never checked, so a rejected row (e.g. a CHECK
    // constraint) vanished without a trace -- now logged.
    const { error } = await supabase.from("image_generation_attempts").insert(
      attempts.map((a) => ({
        brand_id: brandId,
        feature: FEATURE,
        attempt_number: a.attemptNumber,
        provider: a.provider,
        prompt_variant: a.promptVariant,
        success: a.success,
        failure_reason: a.failureReason,
      }))
    )
    if (error) console.error("[ai/post-image/generate] failed to persist generation attempts (non-fatal):", error.message)
  } catch (err) {
    console.error("[ai/post-image/generate] failed to persist generation attempts (non-fatal):", err)
  }
}

// Chains up to 2 sequential image-provider calls (first attempt + fallback)
// inside generatePostImage, each with its own SDK retry -- worst case
// ~4 x 25s plus a reference-photo fetch and compositing, which the old 60s
// limit couldn't hold: Vercel killed the function, the charged credits
// were never refunded, and the client got a non-JSON error page. 300s is
// the Hobby maximum with fluid compute (vercel.com/docs/functions/
// configuring-functions/duration, checked 2026-10-26); IMAGE_DEADLINE_MS
// keeps this route's own hard stop 30s below it so the refund path below
// always runs.
export const maxDuration = 300
const IMAGE_DEADLINE_MS = 270_000

/**
 * Generates the final Create → Full Post AI image: OpenAI's gpt-image-2 (via
 * lib/ai/post-image-pipeline.ts) grounded in the caption's own message,
 * composited with the chosen template's logo/headline/accent/CTA overlay.
 * Serves both the initial image generation and the "Regenerate image"
 * button — see lib/usage/post-image-regenerate-session.ts for how charging
 * is decided (1st call charges, 2nd is free, 3rd+ charges again).
 */
export async function POST(request: Request) {
  return timedGenerationRoute("post-image", (timer) => handlePost(request, timer))
}

async function handlePost(request: Request, timer: GenerationTimer) {
  const deadlineAt = Date.now() + IMAGE_DEADLINE_MS
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  const rateLimited = await enforceRateLimits(user.id, "image")
  if (rateLimited) return rateLimited

  let body: unknown
  try { body = await request.json() } catch {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Invalid JSON."), { status: 400 })
  }

  const parsed = generatePostImageSchema.safeParse(body)
  // issues[0]?.message, not parsed.error.message -- see fullpost/generate's
  // identical fix for why (a friendly per-field message, e.g. imagePrompt's
  // own .max() text, instead of a raw JSON issues dump).
  if (!parsed.success) return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Validation failed.", parsed.error.issues[0]?.message), { status: 400 })

  const {
    brandId, productId, imagePrompt, template, colorThemeId, captionText, fontId, textSizeScale,
    postSessionId, contentProjectId, aspectRatio, visualStyle, userBrief,
    checklistHeadline, checklistHighlightedPhrase, checklistWrongItems, checklistRightItems, checklistClosingLine,
    annotatedHeadline, annotatedKeyword, annotatedCallouts, inSceneText: requestedInSceneText,
  } = parsed.data
  // Re-sanitized server-side. Only affects whether the product reference is
  // sent (see generatePostImage); billing is unchanged -- the POST charge is
  // decided by the regenerate session above, not by the product photo.
  const visualBrief = sanitizeVisualBrief(parsed.data.visualBrief)

  // Looked up before the session check and the charge: a missing brand used
  // to return 404 after the credits were already taken, with no refund.
  const { data: brand } = await supabase.from("brands").select("*").eq("id", brandId).eq("user_id", user.id).single<BrandRow>()
  if (!brand) return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })
  noteGenerationBrand(brand.id, user.id)

  const sessionCheck = await checkAndIncrementPostImageSession(user.id, postSessionId)
  const shouldCharge = sessionCheck.ok ? sessionCheck.shouldCharge : true
  console.log(
    `[ai/post-image/generate] session check for ${postSessionId}: sessionFound=${sessionCheck.ok} shouldCharge=${shouldCharge}`
  )

  let logId: string | null = null
  if (shouldCharge) {
    const usageCheck = await checkAndIncrementUsage(user.id, POST_CREDIT_COST, FEATURE)
    if (!usageCheck.ok) {
      const code = usageCheck.status === 429 ? ErrorCodes.USAGE_LIMIT_EXCEEDED : ErrorCodes.INTERNAL_ERROR
      return NextResponse.json(buildError(code, usageCheck.message), { status: usageCheck.status })
    }
    logId = usageCheck.logId
  }

  // productId was previously only ever written onto the output record
  // (product_id below) and never actually reached generation -- the
  // AI-generated image had no idea what the real product looked like,
  // even when the user had picked one and uploaded a photo. Scoped to
  // brandId the same way the brand fetch above is, so a productId from
  // another brand can't leak someone else's product photo in.
  let product: Pick<ProductRow, "image_urls" | "name"> | null = null
  if (productId) {
    const { data: prod } = await supabase.from("products").select("image_urls, name").eq("id", productId).eq("brand_id", brandId).single<Pick<ProductRow, "image_urls" | "name">>()
    product = prod
  }
  const productImageUrl = product?.image_urls?.[0] ?? null

  // Every plan resolves to the same image provider now (lib/ai/post-image-pipeline.ts's
  // fetchBackgroundImage) -- still looked up since that function's
  // signature expects it.
  const { data: userData } = await supabase.from("users").select("plan").eq("id", user.id).single<{ plan: UserPlan }>()
  const plan: UserPlan = userData?.plan ?? "starter"

  const colorTheme = findColorTheme(resolveColorThemes(brand), colorThemeId)

  console.log(
    `[ai/post-image/generate] starting generation for brand ${brandId}: template=${template} colorTheme=${colorTheme.id} promptLen=${imagePrompt.length} promptPreview=${JSON.stringify(imagePrompt.slice(0, 120))} product=${product ? `"${product.name}" (${productImageUrl ? "has photo" : "no photo uploaded"})` : "none"}`
  )

  const startTime = Date.now()
  // No auto-fill: captionText comes through exactly as the user typed it
  // (or didn't) -- no headline picked from the AI-generated hook, no CTA
  // defaulted from brand.cta_phrase/"Shop now". Empty/omitted means a
  // clean, text-free image.
  // Brand art direction (lib/ai/art-direction.ts): the cached one, never
  // awaited -- a missing / stale one is re-derived in the background.
  const artDirection = await artDirectionForRequest(supabase, brand)
  // Real photos first, when one FITS (lib/ai/photo-fit.ts): the brand's own
  // photo whose description matches this post's brief and copy (fit 4+) --
  // never another product's photo; least used first among equals, so a
  // regenerate gets a different one. Not for the checklist card (no photo) or
  // annotated_product (draws the product photo itself). No fit = generated.
  // ...nor for the editorial graphic look (a flat layout, never a photo).
  // Words in the picture only on a generated, untexted photo-led post.
  const inSceneText = requestedInSceneText && !captionText?.trim() && template !== "hard_truth_checklist" && template !== "annotated_product" && template !== "notes_app" ? requestedInSceneText : null
  const brandPhoto = inSceneText || template === "hard_truth_checklist" || template === "annotated_product" || template === "notes_app" || visualStyle === "editorial_graphic"
    ? null
    : (await chooseFittingPhotos(await createAdminClient(), brand, {
        productId: productId ?? null, productName: product?.name ?? null, kinds: PHOTO_KINDS_FOR.post,
        items: [photoFitItem(visualBrief, imagePrompt, [captionText])], label: "post", format: "post",
        preferUgc: prefersCustomerPhoto(template),
      }))[0] ?? null
  if (brandPhoto) console.log(`[ai/post-image/generate] using brand photo ${brandPhoto.id} fit=${brandPhoto.fit} (no image generated)`)
  let timedOut = false
  // A catalogue shot on a lifestyle post -> a candid scene with it as the
  // product reference (lib/ai/catalogue-photos.ts); else the photo as is.
  const makeImage = () => postImageFromBrandPhoto({
    artDirection,
    imagePrompt,
    brandNiche: brand.niche,
    targetAudience: brand.target_audience,
    template,
    colorTheme,
    captionText,
    fontId,
    textSizeScale,
    logoUrl: brand.logo_url,
    plan,
    isInternalUnlimitedUser: isInternalUnlimited(user.id),
    productImageUrl,
    aspectRatio,
    visualStyle,
    userBrief,
    productName: product?.name ?? null,
    checklistHeadline,
    checklistHighlightedPhrase,
    checklistWrongItems,
    checklistRightItems,
    checklistClosingLine,
    annotatedHeadline,
    annotatedKeyword,
    annotatedCallouts,
    brandName: brand.name,
    ctaText: (brand as BrandRow & { cta_phrase?: string | null }).cta_phrase ?? null,
    visualBrief,
    inSceneText,
  }, brandPhoto?.url ?? null, { lifestyle: brandPhoto?.source !== "ugc" && isLifestyleTemplate(template), label: "post" })
  // One image. The concept's words are read back by the critic (Full Post's
  // CriticPanel); a mismatch becomes its top fix, never a regenerate.
  const result = await timer.step("image", withDeadline(makeImage(), deadlineAt - Date.now(), "post image")).catch((err): Awaited<ReturnType<typeof generatePostImage>> => {
    // Deadline hit (or an unexpected throw): treated exactly like a failed
    // generation below -- logged and refunded.
    timedOut = err instanceof DeadlineExceededError
    return { success: false, error: err instanceof Error ? err.message : "Image generation failed", attempts: [] }
  })

  if (!result.success) {
    // The full underlying error -- every attempt's own provider/quality
    // message -- in one line, so a failure is never hidden behind the
    // generic message the user sees. Also stored in
    // ai_generation_logs.error_message below.
    console.error(
      `[ai/post-image/generate] generation failed after ${Date.now() - startTime}ms: ${result.error}`,
      JSON.stringify(result.attempts.map((a) => ({ attempt: a.attemptNumber, variant: a.promptVariant, reason: a.failureReason, message: a.errorMessage ?? null })))
    )
    await persistAttempts(supabase, brandId, result.attempts)
    // Best-effort provider label from whatever was actually attempted —
    // previously this was hardcoded to a fixed label regardless
    // of whether a generation attempt had even started.
    const lastProvider = result.attempts[result.attempts.length - 1]?.provider ?? "unknown"
    await logGenerationOutcome(supabase, logId, {
      user_id: user.id, brand_id: brandId, feature: FEATURE, model: lastProvider,
      cost_usd: attemptsCostUsd(result.attempts),
      latency_ms: Date.now() - startTime, success: false, error_message: result.error,
      ...(contentProjectId ? { content_project_id: contentProjectId } : {}),
    })
    // Only refund if this call actually charged a credit — the free
    // regenerate (2nd call in a session) never did.
    if (shouldCharge) await refundGenerationUsage(supabase, user.id, POST_CREDIT_COST, logId)
    // result.error is a real, useful diagnostic (already logged above and
    // in ai_generation_logs) but can name the underlying image provider
    // (e.g. "Image generation failed: ...") -- never forwarded to the user
    // as-is. A generic, SocioPosts-branded message goes to the client
    // instead; anyone debugging a real report can find the raw detail via
    // this response's correlationId in the server logs.
    return NextResponse.json(
      buildError(ErrorCodes.AI_GENERATION_FAILED, timedOut ? GENERATION_TIMED_OUT_MESSAGE : "Couldn't generate your image. Please try again."),
      { status: timedOut ? 504 : 500 }
    )
  }

  await persistAttempts(supabase, brandId, result.attempts)

  // Upload via the admin client — storage RLS expects the path to start
  // with the user's auth uid, admin bypasses RLS safely here since brand
  // ownership is already verified above (same pattern as images/generate).
  const admin = await createAdminClient()
  const image = await prepareGeneratedImage(result.buffer, result.mimeType, "ai/post-image/generate")
  const storagePath = `${user.id}/${brandId}/${Date.now()}-${crypto.randomUUID()}.${image.ext}`

  const { error: uploadError } = await admin.storage
    .from(BUCKET)
    .upload(storagePath, image.buffer, { contentType: image.mimeType, upsert: false })

  if (uploadError) {
    // Image was generated but never actually delivered to the user — no
    // usable output, same as a generation failure.
    if (shouldCharge) await refundGenerationUsage(supabase, user.id, POST_CREDIT_COST, logId)
    return NextResponse.json(
      buildError(ErrorCodes.INTERNAL_ERROR, "Image generated but upload to storage failed.", uploadError.message),
      { status: 500 }
    )
  }

  const { data: publicUrlData } = admin.storage.from(BUCKET).getPublicUrl(storagePath)
  // Where its subject is, found once now, so text is never set on it (lib/image/subject-boxes.ts).
  await recordGeneratedSubjects(publicUrlData.publicUrl, image.buffer)
  const latencyMs = Date.now() - startTime

  // model_used and provider both now record the real provider that
  // actually produced the base image — previously model_used was
  // hardcoded to a fixed label regardless of what actually ran.
  // provider is the new structured column; model_used keeps its existing
  // "<what produced this>+resvg-composite"
  // shape for anything still reading it as a single label -- only appends
  // "+resvg-composite" when compositing actually ran, since text overlay
  // is now opt-in (a plain, uncomposited background is the common case).
  const modelLabel = result.textComposited ? `${result.provider}+resvg-composite` : result.provider
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: savedImage, error: saveImageError } = await (supabase.from("generated_images") as any).insert({
    brand_id: brandId,
    product_id: productId ?? null,
    content_project_id: contentProjectId ?? null,
    prompt: result.fullPrompt,
    style: null,
    // Previously hardcoded to "1:1" regardless of what was actually
    // generated (this app has never had a working aspect-ratio picker
    // before this commit) -- now reflects what was actually requested.
    // Note this is the requested ratio, not necessarily the effective one:
    // a composited (captioned) image still renders at 4:5 regardless (see
    // generatePostImage's own comment on why templates are locked to 4:5
    // for now), so a captioned "1:1" row here describes intent, not pixels.
    aspect_ratio: aspectRatio ?? "4:5",
    storage_path: storagePath,
    public_url: publicUrlData.publicUrl,
    model_used: modelLabel,
    provider: result.provider,
    text_composited: result.textComposited,
    is_saved: true,
  }).select().single()

  // Explicitly checked -- this used to only destructure `data`, so a real
  // Postgres/PostgREST rejection here (RLS denial, missing column,
  // constraint violation, etc.) resolved as {data:null} and was silently
  // treated as success: the image was already uploaded to storage above,
  // so the route still returned 200 with a working public_url, but the
  // row the Library reads from never existed. Same class of gap already
  // confirmed live for app/api/v1/ai/fullpost/generate/route.ts's captions
  // insert, and same fix -- mirrors the uploadError handling immediately
  // above this block rather than silently continuing.
  if (saveImageError) {
    console.error("[ai/post-image/generate] generated_images insert failed:", saveImageError.message)
    if (shouldCharge) await refundGenerationUsage(supabase, user.id, POST_CREDIT_COST, logId)
    return NextResponse.json(
      buildError(ErrorCodes.INTERNAL_ERROR, "Image generated but couldn't be saved to your library.", saveImageError.message),
      { status: 500 }
    )
  }

  // Defensive: this insert is already is_saved:true, but a "Regenerate
  // image" call within the same session can leave an EARLIER
  // generated_images row for this same content_project_id around too (a
  // new row per regenerate, not an update-in-place) — make sure every
  // image ever generated for this caption stays saved, not just the
  // latest one, so none of them get treated as an abandoned draft.
  if (contentProjectId) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from("generated_images") as any)
      .update({ is_saved: true })
      .eq("content_project_id", contentProjectId)
  }

  await logGenerationOutcome(supabase, logId, {
    user_id: user.id, brand_id: brandId, feature: FEATURE, model: modelLabel,
    cost_usd: attemptsCostUsd(result.attempts),
    latency_ms: latencyMs, success: true,
    ...(contentProjectId ? { content_project_id: contentProjectId } : {}),
  })

  // A later image in the same regenerate session is a regenerate of this post.
  const attempt = sessionCheck.ok ? sessionCheck.attempt : 1
  recordContentEvent(supabase, {
    userId: user.id, brandId, contentType: "post_image", contentId: contentProjectId ?? savedImage?.id ?? null,
    event: attempt > 1 ? "regenerated" : "generated",
    meta: { model: modelLabel, cost_usd: attemptsCostUsd(result.attempts), part: "post image", ...(result.warnings?.length ? { text_overflow: true } : {}) },
  })
  // Sampled image-alignment check against the caption's visual brief.
  sampleImageAlignment({ supabase, userId: user.id, brandId, contentType: "post_image", contentId: contentProjectId ?? savedImage?.id ?? null, format: "post", imageUrl: publicUrlData.publicUrl, brief: visualBrief })

  return NextResponse.json({
    data: {
      id: savedImage?.id ?? null,
      public_url: publicUrlData.publicUrl,
      storage_path: storagePath,
      image_prompt: result.fullPrompt,
      // How to draw text over this image (FullPost overlay preview + export).
      text_style: result.textStyle ?? null,
      warnings: result.warnings ?? [],
      // A customer's photo: the caption credits them ("📸 @handle").
      photo_credit: photoCredit(brandPhoto),
      // The image carries its own words: no overlay is drawn on it.
      in_scene_text: inSceneText,
    },
  }, { status: 200 })
}
