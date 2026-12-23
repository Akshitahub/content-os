import { createClient } from "@/lib/supabase/server"
import { buildError, ErrorCodes } from "@/types/api"
import { classifyOpenAIError } from "@/lib/ai/models"
import { requestImagePromptStream, type ImagePromptFlow, type ImagePromptConstraints } from "@/lib/ai/image-prompt-writer"
import { z } from "zod"
import { sanitizeVisualBrief } from "@/lib/ai/visual-brief"
import { visualBriefInputSchema } from "@/lib/validations/ai"
import type { BrandRow, ProductRow } from "@/types/database"
import { getActiveLessons, imageLessonRules } from "@/lib/ai/brand-brain"
import { brandBrainImageConstraints, parseBrandBrain } from "@/lib/brand-brain-profile"
import { artDirectionFrom } from "@/lib/ai/brand-brain"
import { chooseCreativeConcept, writeReviewedPrompt } from "@/lib/ai/creative-concept"
import { recordContentEvent } from "@/lib/usage/content-events"
import { enforceRateLimits } from "@/lib/security/rate-limit"

const flowEnum = z.enum(["post", "story", "carousel", "ad_maker", "image_tool"])

const constraintsSchema = z.object({
  aspectRatioLabel: z.string().max(50).optional(),
  styleLabel: z.string().max(100).optional(),
  hasProductReference: z.boolean().optional(),
  role: z.enum(["hook", "cta", "body"]).optional(),
  allowTextInImage: z.boolean().optional(),
  visualBrief: visualBriefInputSchema.optional(),
})

const schema = z.object({
  flow: flowEnum,
  brandId: z.string().uuid(),
  // Looked up server-side (authoritative) when the caller has a real saved
  // product id -- Full Post and the standalone Image Generator both do.
  productId: z.string().uuid().optional(),
  // Carousel and Story's product picker (components/shared/ProductPicker's
  // PickedProduct) only ever carries a name/description/imageUrl
  // client-side, never a database id, so there's nothing for those two
  // flows to look up server-side by id -- this lets them pass the same
  // name/description straight through instead. Ignored when productId is
  // also present (the authoritative DB lookup wins).
  product: z.object({
    name: z.string().max(200),
    description: z.string().max(1000).nullable().optional(),
  }).optional(),
  // The user's own typed brief, shared by every flow that reaches this
  // route (Post's "What do you want to post", Story/Carousel/Ad Maker's
  // "Visual scene") -- was capped at 500, matching (and inherited from) the
  // old UI cap on Post's own textarea. Raised to 5000 so a genuinely long
  // brief reaches the model in full instead of being rejected outright; the
  // model itself (Groq's openai/gpt-oss-120b, 131K token context) has
  // plenty of headroom for 5000 chars (~1250 tokens) of input alongside the
  // system prompt and this call's own max_completion_tokens budget.
  rawInput: z.string().max(5000, "Your brief is too long -- please keep it under 5000 characters.").nullable().optional().transform((v) => v?.replace(/<[^>]*>/g, "").trim() || null),
  // True for an explicit "Rewrite"/"Regenerate" request -- see
  // lib/ai/image-prompt-writer.ts's WriteImagePromptInput.isRewrite for why
  // this exists (told to Groq explicitly, since it has no memory of a
  // previous attempt to differ from on its own).
  isRewrite: z.boolean().optional(),
  constraints: constraintsSchema.default({}),
  // The post's copy, once it exists: runs the creative concept stage
  // (lib/ai/creative-concept.ts) first, and its winning concept becomes the
  // prompt's creative core. `fix` is "Make it better"'s critic fix.
  concept: z.object({
    hook: z.string().max(500),
    caption: z.string().max(5000).optional(),
    angle: z.string().max(40).optional(),
    fix: z.string().max(500).optional(),
  }).optional(),
})

// This route deliberately never calls checkAndIncrementUsage/charges a
// credit -- it's a soft creative-writing pass in front of the real,
// billed image-generation routes (post-image/generate, images/generate,
// carousel & stories slide-image/generate, ad-maker/generate), which are
// what actually call the image provider and are what already charge. Whatever
// this route produces is only ever a draft the user can still edit before
// they hit the real Generate action downstream.
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return Response.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  const rateLimited = await enforceRateLimits(user.id, "generate")
  if (rateLimited) return rateLimited

  let body: unknown
  try { body = await request.json() } catch {
    return Response.json(buildError(ErrorCodes.VALIDATION_ERROR, "Invalid JSON."), { status: 400 })
  }

  const parsed = schema.safeParse(body)
  // issues[0]?.message (a specific, human-written string like the one on
  // rawInput's own .max() above), not parsed.error.message -- the latter is
  // a raw JSON dump of every issue, which would otherwise surface verbatim
  // in the UI's error banner instead of a clear, friendly message. Matches
  // the convention already used elsewhere (e.g. carousel/generate/route.ts).
  if (!parsed.success) return Response.json(buildError(ErrorCodes.VALIDATION_ERROR, "Validation failed.", parsed.error.issues[0]?.message), { status: 400 })

  const { flow, brandId, productId, product: inlineProduct, rawInput, isRewrite, constraints, concept: conceptInput } = parsed.data

  const { data: brand } = await supabase
    .from("brands")
    .select("*")
    .eq("id", brandId)
    .eq("user_id", user.id)
    .single<BrandRow>()
  if (!brand) return Response.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })

  let product: Pick<ProductRow, "name" | "description" | "key_benefits"> | null = null
  if (productId) {
    const { data: prod } = await supabase
      .from("products")
      .select("name, description, key_benefits")
      .eq("id", productId)
      .eq("brand_id", brandId)
      .single<Pick<ProductRow, "name" | "description" | "key_benefits">>()
    product = prod
  } else if (inlineProduct) {
    product = { name: inlineProduct.name, description: inlineProduct.description ?? null, key_benefits: [] }
  }

  // This brand's "image" lessons -- fetched here, never trusted from the client.
  const imageLessons = imageLessonRules(await getActiveLessons(supabase, brandId, "image"))
  // Brand Brain visual direction (060). Its own fail-soft query, so a
  // missing brand_brain column can't break the brand lookup above.
  const { data: brainRow } = await supabase.from("brands").select("brand_brain").eq("id", brandId).maybeSingle() as { data: { brand_brain?: unknown } | null }
  const brandVisual = brandBrainImageConstraints(parseBrandBrain(brainRow?.brand_brain))

  // The idea before the prompt. Fail-soft: no concept = the prompt as before.
  const concept = conceptInput ? await chooseCreativeConcept(brand, {
    product, angle: conceptInput.angle, hook: conceptInput.hook, caption: conceptInput.caption,
    // The user's own typed brief: the concept is about this (occasion included).
    brief: rawInput,
    look: constraints.styleLabel === "editorial_graphic" ? "editorial_graphic" : "photo",
    format: flow === "ad_maker" ? "ad" : flow === "story" ? "story_frame" : flow === "carousel" ? "carousel_cover" : flow === "image_tool" ? "image" : "post",
    lessons: imageLessons, fix: conceptInput.fix,
  }, `${flow} write`) : null
  if (concept) {
    // Only the device and score -- content_events meta never holds generated copy.
    recordContentEvent(supabase, { userId: user.id, brandId, contentType: "post_image", contentId: null, event: "concept_chosen", meta: { device: concept.device, predicted_score: concept.score, flow } })
  }
  // A flat editorial graphic gets no photography style: "candid photo" wording made it a photograph.
  const editorialLook = constraints.styleLabel === "editorial_graphic"
  const writerConstraints = { ...constraints, visualBrief: sanitizeVisualBrief(constraints.visualBrief), lessons: imageLessons, ...brandVisual, ...(editorialLook ? { photographyStyle: undefined } : {}), artDirection: artDirectionFrom(brainRow), concept } as ImagePromptConstraints
  const headers = {
    "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
    // The concept's words in the picture, for post-image/generate (lib/ai/in-scene-text.ts).
    ...(concept?.in_scene_text ? { "X-In-Scene-Text": encodeURIComponent(concept.in_scene_text) } : {}),
  }

  // With a concept the prompt is written AND reviewed (one rewrite when the
  // review fails) before it's sent, so it arrives whole rather than streamed.
  if (concept) {
    const reviewed = await writeReviewedPrompt({ flow: flow as ImagePromptFlow, brand, product, concept, rawInput, constraints: writerConstraints, label: `${flow} write` })
    if (reviewed) return new Response(reviewed, { status: 200, headers })
  }

  let modelStream: Awaited<ReturnType<typeof requestImagePromptStream>>
  try {
    modelStream = await requestImagePromptStream({
      flow: flow as ImagePromptFlow,
      rawInput,
      isRewrite,
      brand,
      product,
      // The client's brief is re-sanitized, never trusted as sent.
      constraints: writerConstraints,
    })
  } catch (err) {
    // Logged as explicit fields (not just a bare `console.error(err)`) so
    // the actual cause -- missing key, a real 401 from OpenAI, rate limit,
    // model not found, etc. -- is readable directly in Vercel logs instead
    // of however the platform happens to serialize an Error/APIError
    // object. classifyOpenAIError below only ever returns a short,
    // provider-name-free message to the client; this is the one place the
    // real detail survives at all.
    const errObj = err as Record<string, unknown>
    console.error("[ai/image-prompt/write] stream failed to start:", {
      message: err instanceof Error ? err.message : String(err),
      name: err instanceof Error ? err.name : undefined,
      status: errObj?.status,
      code: errObj?.code,
      type: errObj?.type,
      error: errObj?.error,
    })
    return Response.json(buildError(ErrorCodes.AI_GENERATION_FAILED, classifyOpenAIError(err)), { status: 500 })
  }

  const encoder = new TextEncoder()
  const body_ = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const chunk of modelStream) {
          const delta = chunk.choices[0]?.delta?.content
          if (delta) controller.enqueue(encoder.encode(delta))
        }
      } catch (err) {
        // Mid-stream failure -- whatever text already reached the client
        // stays as a usable draft; nothing here was ever charged, so
        // there's nothing to refund. Just stop, don't error the response
        // (the client would otherwise see a broken read on an already-200
        // response either way).
        console.error("[ai/image-prompt/write] stream failed mid-generation:", err)
      } finally {
        controller.close()
      }
    },
  })

  return new Response(body_, {
    status: 200,
    headers,
  })
}
