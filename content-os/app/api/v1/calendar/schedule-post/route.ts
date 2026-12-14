import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { buildError, ErrorCodes } from "@/types/api"
import { uploadMediaToStorage } from "@/lib/storage/upload-media"
import { checkAndIncrementScheduleUsage } from "@/lib/usage/check-and-increment-abuse-limits"
import type { CalendarEntryInsert, CalendarEntryRow, Json } from "@/types/database"
import { z } from "zod"
import { savedOverlayLayoutSchema } from "@/lib/design/text-layouts"
import { postDesignSchema } from "@/lib/design/post-design-fields"

// Re-hosting a carousel/story's images (now usually just a fast
// server-to-server copy of an already-hosted URL — see ScheduleAction.tsx —
// but still a per-slide fallback for base64 data: URLs) can run past the
// platform default for a longer sequence.
export const maxDuration = 60

const MIN_CAROUSEL_IMAGES = 2
const MAX_CAROUSEL_IMAGES = 10
const MIN_STORY_SLIDES = 1
const MAX_STORY_SLIDES = 10

const schedulePostSchema = z.object({
  brandId: z.string().uuid(),
  platform: z.enum(["instagram", "facebook", "threads", "pinterest", "linkedin", "youtube", "twitter"]),
  imageUrl: z.string().min(1).optional(),
  // Post tool only (single format): the clean, text-free background the
  // image was flattened from + the overlay text drawn on it -- stored so
  // the entry's on-image text can be re-edited later (see
  // app/api/v1/brands/[brandId]/calendar/[entryId]/image-text/route.ts).
  baseImageUrl: z.string().url().max(2000).regex(/^https?:\/\//).optional(),
  overlayText: z.string().max(300).optional(),
  overlayFontId: z.enum(["anton", "inter", "playfair", "quicksand", "caveat"]).optional(),
  // The overlay's content-matched layout (lib/design/text-layouts.ts), kept so
  // the calendar's "Edit text on image" redraws the same layout.
  overlayLayout: savedOverlayLayoutSchema.optional(),
  // A designed post (lib/image/post-design.ts): its words and seed, so the
  // calendar re-renders it on the server instead of drawing an overlay.
  postDesign: postDesignSchema.optional(),
  imageUrls: z.array(z.string().min(1)).optional(),
  videoUrl: z.string().min(1).optional(),
  contentFormat: z.enum(["single", "carousel", "story", "video"]).default("single"),
  caption: z.string().min(1).max(5000),
  hashtags: z.array(z.string().max(200)).optional(),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  scheduledTime: z.string().regex(/^\d{2}:\d{2}$/),
  // The saved content row this post came from, so its real engagement can
  // be traced back to it (calendar_entries.caption_id/hook_id/carousel_id/
  // story_id/ad_copy_id -- see lib/social/engagement-sync.ts). Each is
  // checked server-side against the brand (verifySourceIds) before it is
  // written.
  captionId: z.string().uuid().optional(),
  hookId: z.string().uuid().optional(),
  carouselId: z.string().uuid().optional(),
  storyId: z.string().uuid().optional(),
  adCopyId: z.string().uuid().optional(),
}).refine(
  (data) => data.contentFormat === "single" ? !!data.imageUrl : true,
  { message: "imageUrl is required for a single-image post.", path: ["imageUrl"] }
).refine(
  (data) => data.contentFormat === "carousel"
    ? !!data.imageUrls && data.imageUrls.length >= MIN_CAROUSEL_IMAGES && data.imageUrls.length <= MAX_CAROUSEL_IMAGES
    : true,
  { message: `imageUrls must have between ${MIN_CAROUSEL_IMAGES} and ${MAX_CAROUSEL_IMAGES} images for a carousel.`, path: ["imageUrls"] }
).refine(
  (data) => data.contentFormat === "story"
    ? !!data.imageUrls && data.imageUrls.length >= MIN_STORY_SLIDES && data.imageUrls.length <= MAX_STORY_SLIDES
    : true,
  { message: `imageUrls must have between ${MIN_STORY_SLIDES} and ${MAX_STORY_SLIDES} slides for a story sequence.`, path: ["imageUrls"] }
).refine(
  (data) => (data.contentFormat === "carousel" || data.contentFormat === "story") ? data.platform === "instagram" : true,
  { message: "Carousels and story sequences can only be scheduled to Instagram.", path: ["platform"] }
).refine(
  (data) => data.contentFormat === "video" ? !!data.videoUrl : true,
  { message: "videoUrl is required for a video post.", path: ["videoUrl"] }
).refine(
  // The publisher posts video as an Instagram Reel or a YouTube upload (cron/publish-scheduled).
  (data) => data.contentFormat === "video" ? data.platform === "youtube" || data.platform === "instagram" : true,
  { message: "Videos can only be scheduled to Instagram or YouTube.", path: ["platform"] }
)

// Source-row id field -> the table it must exist in -> the calendar_entries
// column it is written to.
const SOURCE_LINKS = [
  { field: "captionId", table: "captions", column: "caption_id" },
  { field: "hookId", table: "hooks", column: "hook_id" },
  { field: "carouselId", table: "carousels", column: "carousel_id" },
  { field: "storyId", table: "stories", column: "story_id" },
  { field: "adCopyId", table: "ad_copies", column: "ad_copy_id" },
] as const

type SourceIds = Partial<Record<(typeof SOURCE_LINKS)[number]["field"], string>>
type SourceColumns = Partial<Record<(typeof SOURCE_LINKS)[number]["column"], string>>

/**
 * Checks that every source id the client sent is a row of `brandId`, whose
 * owner the caller has already verified is the current user (content rows
 * have no user_id of their own; ownership runs through brands.user_id).
 * Returns the calendar_entries columns to set, or the first field that
 * failed. An id from another brand, or one that doesn't exist, rejects the
 * whole request rather than being silently dropped.
 */
async function verifySourceIds(
  supabase: Awaited<ReturnType<typeof createClient>>,
  brandId: string,
  ids: SourceIds,
): Promise<{ ok: true; columns: SourceColumns } | { ok: false; field: string }> {
  const present = SOURCE_LINKS.filter((l) => ids[l.field])
  const checks = await Promise.all(present.map(async (l) => {
    const { data } = await supabase.from(l.table).select("brand_id").eq("id", ids[l.field]!).maybeSingle<{ brand_id: string }>()
    return { link: l, ok: data?.brand_id === brandId }
  }))
  const failed = checks.find((c) => !c.ok)
  if (failed) return { ok: false, field: failed.link.field }
  const columns: SourceColumns = {}
  for (const l of present) columns[l.column] = ids[l.field]!
  return { ok: true, columns }
}

export async function POST(request: Request) {
  console.log("[calendar/schedule-post] POST called")
  let supabase
  try {
    supabase = await createClient()
  } catch (err) {
    console.error("[calendar/schedule-post] createClient failed:", err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error initializing request."), { status: 500 })
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })

  let body: unknown
  try { body = await request.json() } catch {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Invalid JSON."), { status: 400 })
  }

  const parsed = schedulePostSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Validation failed.", parsed.error.message), { status: 400 })

  const { brandId, platform, imageUrl, imageUrls, videoUrl, contentFormat, caption, hashtags, scheduledDate, scheduledTime, baseImageUrl, overlayText, overlayFontId, overlayLayout, postDesign, captionId, hookId, carouselId, storyId, adCopyId } = parsed.data

  const { data: brand } = await supabase.from("brands").select("user_id").eq("id", brandId).single<{ user_id: string }>()
  if (!brand) return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })
  if (brand.user_id !== user.id) return NextResponse.json(buildError(ErrorCodes.UNAUTHORIZED, "Access denied."), { status: 403 })

  // Before the usage counter and any media upload, so a bad id costs nothing.
  const sourceCheck = await verifySourceIds(supabase, brandId, { captionId, hookId, carouselId, storyId, adCopyId })
  if (!sourceCheck.ok) {
    return NextResponse.json(
      buildError(ErrorCodes.UNAUTHORIZED, "That content doesn't belong to this brand.", `${sourceCheck.field} is not a row of this brand.`),
      { status: 403 }
    )
  }

  // Scheduling doesn't consume a generation credit (the content itself
  // already did, at generation time) — but every call still re-hosts media
  // to Supabase Storage, which has a real cost and was otherwise completely
  // uncapped in how often it could be called.
  const scheduleUsageCheck = await checkAndIncrementScheduleUsage(user.id)
  if (!scheduleUsageCheck.ok) {
    return NextResponse.json(buildError(ErrorCodes.USAGE_LIMIT_EXCEEDED, scheduleUsageCheck.message), { status: scheduleUsageCheck.status })
  }

  let platformSpecificData: Json

  if (contentFormat === "carousel" || contentFormat === "story") {
    // Host EVERY image up front — if any single one fails, the whole
    // request fails before any calendar entry is created (same
    // immediate-failure rule as the single-image path below, just applied
    // per-image since neither a carousel nor a story sequence can publish
    // with a missing slide).
    const sourceUrls = imageUrls!

    // Since ScheduleAction now passes already-hosted https URLs in the
    // normal case, this mostly just re-hosts a same-project storage URL --
    // fast, server-to-server -- rather than decoding multi-MB base64
    // client payloads. Stays as a safety net for Library's
    // pre-hosted-URL path and the base64 fallback case (an individual
    // render-time upload failed) alike.
    const uploadResults = await Promise.all(
      sourceUrls.map((sourceUrl, i) =>
        uploadMediaToStorage(
          sourceUrl.startsWith("data:") ? { kind: "dataUrl", dataUrl: sourceUrl } : { kind: "remoteUrl", url: sourceUrl },
          `${brandId}/scheduled-${Date.now()}-${i}`,
          { generatedImage: true }
        )
      )
    )
    const failedIndex = uploadResults.findIndex(r => "error" in r)
    if (failedIndex !== -1) {
      const noun = contentFormat === "carousel" ? "carousel image" : "story slide"
      console.error(`[calendar/schedule-post] failed to host ${noun} ${failedIndex + 1}/${sourceUrls.length}:`, (uploadResults[failedIndex] as { error: string }).error)
      return NextResponse.json(
        buildError(ErrorCodes.INTERNAL_ERROR, `Couldn't prepare ${noun} ${failedIndex + 1} of ${sourceUrls.length} for scheduling. Please try again.`, (uploadResults[failedIndex] as { error: string }).error),
        { status: 500 }
      )
    }
    const hostedUrls = uploadResults.map(r => (r as { publicUrl: string }).publicUrl)

    platformSpecificData = { image_urls: sourceUrls, hosted_image_urls: hostedUrls, content_format: contentFormat }
  } else if (contentFormat === "video") {
    // The Reel-to-video pipeline already hosts the rendered video in
    // storage before this route is ever called, so there's no upload step
    // here — unlike the image paths above.
    platformSpecificData = { video_url: videoUrl, content_format: "video" }
  } else {
    // Host the image up front — if this fails, the user needs to know right
    // now, not days later when the cron tries and gives up after 3 attempts.
    const uploadResult = await uploadMediaToStorage(
      imageUrl!.startsWith("data:") ? { kind: "dataUrl", dataUrl: imageUrl! } : { kind: "remoteUrl", url: imageUrl! },
      `${brandId}/scheduled-${Date.now()}`,
      { generatedImage: true }
    )

    if ("error" in uploadResult) {
      console.error("[calendar/schedule-post] failed to host image:", uploadResult.error)
      return NextResponse.json(
        buildError(ErrorCodes.INTERNAL_ERROR, "Couldn't prepare the image for scheduling. Please try again.", uploadResult.error),
        { status: 500 }
      )
    }

    platformSpecificData = {
      image_url: imageUrl,
      hosted_image_url: uploadResult.publicUrl,
      ...(baseImageUrl ? { base_image_url: baseImageUrl, overlay_text: overlayText ?? "", ...(overlayFontId ? { overlay_font_id: overlayFontId } : {}), ...(overlayLayout ? { overlay_layout: overlayLayout } : {}), ...(postDesign ? { post_design: postDesign } : {}) } : {}),
    }
  }

  const title = caption.split("\n")[0].slice(0, 80) || "Scheduled post"

  const entryInsert: CalendarEntryInsert = {
    brand_id: brandId,
    title,
    scheduled_date: scheduledDate,
    scheduled_time: scheduledTime,
    platform,
    content_type: contentFormat === "video" ? "reel" : "post",
    status: "scheduled",
    caption_text: caption,
    hashtags: hashtags ?? [],
    publish_attempts: 0,
    platform_specific_data: platformSpecificData,
    ...sourceCheck.columns,
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: entry, error } = await (supabase.from("calendar_entries") as any)
      .insert(entryInsert)
      .select()
      .single() as { data: CalendarEntryRow | null; error: { message: string } | null }

    if (error) {
      console.error("[calendar/schedule-post] insert error:", error)
      return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to schedule post.", error.message), { status: 500 })
    }

    return NextResponse.json({ data: entry }, { status: 201 })
  } catch (err) {
    console.error("[calendar/schedule-post] unexpected error:", err)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to schedule post."), { status: 500 })
  }
}
