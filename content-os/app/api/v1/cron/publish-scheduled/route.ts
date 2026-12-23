import { NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/server"
import { publishViaZernio } from "@/lib/social/zernio-client"
import { publishCarousel, publishImage, publishReel, publishStory, type PublishResult } from "@/lib/social/meta-instagram-client"
import { decryptToken } from "@/lib/social/token-crypto"
import { ensureJpegUrl } from "@/lib/social/publish-jpeg"
import { scheduledEntryDueAt } from "@/lib/utils/ist"
import { uploadMediaToStorage } from "@/lib/storage/upload-media"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database, CalendarEntryRow, SocialConnectionRow } from "@/types/database"
import { isHeldByAutopilotPause } from "@/lib/calendar/autopilot-hold"

const MAX_PUBLISH_ATTEMPTS = 3
const DELAY_BETWEEN_POSTS_MS = 2000

// Every schedulable platform now publishes through Zernio's single POST
// /posts call — no more per-platform Graph API dances with their own wait
// quirks (e.g. Threads' old hardcoded 30s container wait), so there's no
// longer a reason to cap how many of one platform run per invocation.
// Matches the precedent already set in app/api/v1/brands/fastlane/route.ts
// (the plan already supports this) — needed once entries run concurrently
// below rather than one at a time.
export const maxDuration = 300

type AdminClient = SupabaseClient<Database>

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function calendarEntriesTable(supabase: AdminClient): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (supabase as any).from("calendar_entries")
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function contentProjectsTable(supabase: AdminClient): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (supabase as any).from("content_projects")
}

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false

  const authHeader = request.headers.get("authorization")
  if (authHeader === `Bearer ${secret}`) return true

  const { searchParams } = new URL(request.url)
  return searchParams.get("secret") === secret
}

/** How long a claim holds a post: longer than this route's 300s limit. */
const CLAIM_LEASE_MS = 10 * 60 * 1000

/**
 * Takes a due post for this run only (calendar_entries.publish_claimed_at,
 * 076_publish_claim_and_cron.sql): the Supabase timer and the GitHub backup
 * can overlap, and without this the same post could go out twice. A claim
 * older than the lease (a crashed run) can be taken again. Before the
 * column exists, every post counts as claimed (the old behaviour).
 */
async function claimEntry(admin: AdminClient, entryId: string): Promise<boolean> {
  const now = new Date()
  const cutoff = new Date(now.getTime() - CLAIM_LEASE_MS).toISOString()
  const { data, error } = await calendarEntriesTable(admin)
    .update({ publish_claimed_at: now.toISOString() })
    .eq("id", entryId)
    .eq("status", "scheduled")
    .or(`publish_claimed_at.is.null,publish_claimed_at.lt.${cutoff}`)
    .select("id") as { data: { id: string }[] | null; error: { message: string; code?: string } | null }
  if (error) {
    if (error.code === "42703" || /publish_claimed_at/.test(error.message)) {
      console.error("[cron/publish-scheduled] publish_claimed_at is missing -- run 076_publish_claim_and_cron.sql; publishing without a claim")
      return true
    }
    console.error(`[cron/publish-scheduled] entry ${entryId}: claim failed, leaving it for the next run:`, error.message)
    return false
  }
  return (data?.length ?? 0) > 0
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// Runs `worker` over `items` with at most `concurrency` in flight at once --
// each entry publishes to a different brand's own Zernio-connected account,
// so there's no shared per-account rate limit being violated by running
// several at once, unlike the old fully-sequential loop this replaces.
async function runWithConcurrency<T>(items: T[], worker: (item: T) => Promise<void>, concurrency: number): Promise<void> {
  let index = 0
  async function next(): Promise<void> {
    const i = index++
    if (i >= items.length) return
    await worker(items[i]!)
    return next()
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()))
}

async function recordFailure(admin: AdminClient, entry: CalendarEntryRow, reason: string): Promise<"failed"> {
  const attempts = entry.publish_attempts + 1
  const nextStatus = attempts >= MAX_PUBLISH_ATTEMPTS ? "missed" : "scheduled"

  const { error } = await calendarEntriesTable(admin)
    .update({ publish_attempts: attempts, status: nextStatus, error_message: reason, updated_at: new Date().toISOString() })
    .eq("id", entry.id)

  if (error) {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to record failure state:`, error.message)
  }

  console.error(
    `[cron/publish-scheduled] entry ${entry.id}: attempt ${attempts}/${MAX_PUBLISH_ATTEMPTS} failed (${reason}) — now ${nextStatus}`
  )
  return "failed"
}

// 062_brand_autopost_pause.sql not run yet: no brand can be paused, so the
// cron publishes exactly as before. Any other read error fails closed.
function isMissingPauseColumn(error: { code?: string; message?: string }): boolean {
  return error.code === "42703" || /autopost_paused_at/.test(error.message ?? "")
}

/**
 * The brand-level kill switch, re-read right before publishing -- closes the
 * race where the user pauses after this run already picked the entry up.
 * True = don't publish (paused, or the state couldn't be read).
 */
async function isBrandPaused(admin: AdminClient, brandId: string): Promise<boolean> {
  const { data, error } = await admin.from("brands").select("autopost_paused_at").eq("id", brandId).maybeSingle<{ autopost_paused_at: string | null }>()
  if (error) {
    if (isMissingPauseColumn(error)) return false
    console.error(`[cron/publish-scheduled] brand ${brandId}: couldn't read autopost pause state, holding its entries this run:`, error.message)
    return true
  }
  return !!data?.autopost_paused_at
}

/** Unified Login tokens don't expire, so a refused token means the client took SocioPosts' access away. */
const TOKEN_REVOKED_REASON = "Instagram access was removed -- reconnect"

/**
 * A direct Instagram connection (provider 'meta') whose token can't be used:
 * the entry is marked missed straight away (retrying won't help) and the
 * connection deactivated, so the owner sees it needs reconnecting.
 */
async function failForReconnect(admin: AdminClient, entry: CalendarEntryRow, connectionId: string, reason: string): Promise<"failed"> {
  const { error } = await calendarEntriesTable(admin)
    .update({ publish_attempts: entry.publish_attempts + 1, status: "missed", error_message: reason, updated_at: new Date().toISOString() })
    .eq("id", entry.id)
  if (error) console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to record failure state:`, error.message)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: connError } = await (admin as any).from("social_connections").update({ is_active: false }).eq("id", connectionId)
  if (connError) console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to deactivate instagram connection:`, connError.message)

  console.error(`[cron/publish-scheduled] entry ${entry.id}: ${reason} -- now missed, connection deactivated`)
  return "failed"
}

async function markPublished(admin: AdminClient, entry: CalendarEntryRow, platformSpecificData: Record<string, unknown>): Promise<void> {
  const publishedAt = new Date().toISOString()
  const { error: updateError } = await calendarEntriesTable(admin)
    .update({ status: "published", platform_specific_data: platformSpecificData, error_message: null, updated_at: publishedAt })
    .eq("id", entry.id)
  if (updateError) {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: published on instagram but failed to update calendar entry:`, updateError.message)
  }
  if (entry.content_project_id) {
    const { error: projectError } = await contentProjectsTable(admin)
      .update({ status: "published", published_at: publishedAt, updated_at: publishedAt })
      .eq("id", entry.content_project_id)
    if (projectError) {
      console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to update linked content_project:`, projectError.message)
    }
  }
}

/**
 * Instagram through Meta directly (provider 'meta'): images made JPEG
 * first, then the same shapes as the Zernio path -- one post, a carousel,
 * a reel, or a story sequence published one frame at a time. The real
 * Instagram media id and permalink go on the entry (ig_media_id /
 * ig_permalink) so engagement can be matched exactly.
 */
async function publishViaMeta(
  admin: AdminClient,
  entry: CalendarEntryRow,
  account: { igUserId: string; token: string; connectionId: string },
  media: { platformData: Record<string, unknown>; caption: string; isStory: boolean; isCarousel: boolean; isVideo: boolean; imageUrl: string | null; imageUrls: string[] | null; videoUrl: string | null }
): Promise<"published" | "failed"> {
  const { platformData, caption, isStory, isCarousel, isVideo } = media

  const jpegUrls: string[] = []
  if (!isVideo) {
    const sources = isStory || isCarousel ? media.imageUrls! : [media.imageUrl!]
    for (let i = 0; i < sources.length; i++) {
      const jpeg = await ensureJpegUrl(sources[i]!, entry.brand_id)
      if (!jpeg.ok) {
        console.error(`[cron/publish-scheduled] entry ${entry.id}: JPEG conversion failed for image ${i + 1}/${sources.length}:`, jpeg.error)
        return await recordFailure(admin, entry, `Failed to prepare image ${i + 1} of ${sources.length} for Instagram: ${jpeg.error}`)
      }
      jpegUrls.push(jpeg.url)
    }
  }

  if (isStory) {
    const mediaIds: string[] = []
    let firstPermalink: string | null = null
    for (let i = 0; i < jpegUrls.length; i++) {
      const frame = await publishStory(account.igUserId, account.token, { imageUrl: jpegUrls[i]! })
      if (!frame.ok) {
        if (frame.tokenInvalid) return await failForReconnect(admin, entry, account.connectionId, TOKEN_REVOKED_REASON)
        console.error(
          `[cron/publish-scheduled] entry ${entry.id}: story sequence publish failed at slide ${i + 1}/${jpegUrls.length} (${mediaIds.length} published, via meta) — ${frame.error}`
        )
        return await recordFailure(admin, entry, `Story ${i + 1} of ${jpegUrls.length} failed to publish (${mediaIds.length} published successfully): ${frame.error}`)
      }
      mediaIds.push(frame.mediaId)
      firstPermalink ??= frame.permalink
      if (i < jpegUrls.length - 1) await sleep(DELAY_BETWEEN_POSTS_MS)
    }

    console.log(`[cron/publish-scheduled] entry ${entry.id}: published — instagram story sequence via meta, ${mediaIds.length} slides`)
    await markPublished(admin, entry, {
      ...platformData,
      hosted_image_urls: media.imageUrls,
      instagram_story_media_ids: mediaIds,
      ig_media_id: mediaIds[0],
      ig_media_ids: mediaIds,
      ig_permalink: firstPermalink,
    })
    return "published"
  }

  const result: PublishResult = isCarousel
    ? await publishCarousel(account.igUserId, account.token, { imageUrls: jpegUrls, caption })
    : isVideo
      ? await publishReel(account.igUserId, account.token, { videoUrl: media.videoUrl!, caption })
      : await publishImage(account.igUserId, account.token, { imageUrl: jpegUrls[0]!, caption })

  if (!result.ok) {
    if (result.tokenInvalid) return await failForReconnect(admin, entry, account.connectionId, TOKEN_REVOKED_REASON)
    console.error(`[cron/publish-scheduled] entry ${entry.id}: publish failed (via meta) — ${result.error}`)
    return await recordFailure(admin, entry, result.error)
  }

  console.log(`[cron/publish-scheduled] entry ${entry.id}: published — instagram via meta, media id ${result.mediaId}`)
  await markPublished(admin, entry, {
    ...platformData,
    ...(isCarousel ? { hosted_image_urls: media.imageUrls } : isVideo ? { video_url: media.videoUrl } : { hosted_image_url: media.imageUrl }),
    instagram_media_id: result.mediaId,
    ig_media_id: result.mediaId,
    ig_permalink: result.permalink,
  })
  return "published"
}

async function processEntry(admin: AdminClient, entry: CalendarEntryRow): Promise<"published" | "failed" | "skipped"> {
  // Facebook has no Zernio connection of its own — it used to piggyback on
  // Instagram's direct-OAuth Facebook Page token, but Instagram now connects
  // via Zernio's simplified Instagram-only OAuth (chosen specifically to
  // avoid Meta's Page/App Review requirements), which doesn't grant Facebook
  // Page access. There's nothing to publish through until Facebook gets its
  // own Zernio connect flow.
  if (entry.platform === "facebook") {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: Facebook publishing is unavailable (no Zernio connection for Facebook)`)
    return await recordFailure(admin, entry, "Facebook isn't connected. Reconnect via Settings once Facebook publishing is available again.")
  }

  const { data: connection } = await admin
    .from("social_connections")
    .select("*")
    .eq("brand_id", entry.brand_id)
    .eq("platform", entry.platform ?? "")
    .eq("is_active", true)
    .maybeSingle<SocialConnectionRow>()

  if (!connection) {
    console.log(
      `[cron/publish-scheduled] entry ${entry.id}: no active social connection for brand ${entry.brand_id} — leaving scheduled, will retry next run`
    )
    return "skipped"
  }

  // Instagram connected directly (provider 'meta', lib/social/meta-instagram-client.ts):
  // we hold its token, so it needs the account id and a usable, unexpired token.
  const isMeta = entry.platform === "instagram" && connection.provider === "meta"
  let metaAccount: { igUserId: string; token: string; connectionId: string } | null = null
  if (isMeta) {
    if (!connection.ig_business_account_id || !connection.access_token) {
      console.error(`[cron/publish-scheduled] entry ${entry.id}: brand ${entry.brand_id}'s direct instagram connection is missing its account id or token`)
      return await recordFailure(admin, entry, "instagram not connected for this brand.")
    }
    if (connection.token_expires_at && new Date(connection.token_expires_at).getTime() <= Date.now()) {
      return await failForReconnect(admin, entry, connection.id, "Instagram connection expired -- reconnect")
    }
    const token = decryptToken(connection.access_token)
    if (!token.ok) {
      console.error(`[cron/publish-scheduled] entry ${entry.id}: couldn't decrypt the instagram token: ${token.error}`)
      return await failForReconnect(admin, entry, connection.id, "Instagram connection can't be used -- reconnect")
    }
    metaAccount = { igUserId: connection.ig_business_account_id, token: token.value, connectionId: connection.id }
  }

  // Every remaining platform (instagram/threads/pinterest/linkedin/youtube/
  // twitter) is connected via Zernio, which holds and refreshes the
  // underlying platform token on its side — so the only thing to check
  // locally is that a Zernio account was actually linked.
  if (!isMeta && !connection.zernio_account_id) {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: brand ${entry.brand_id}'s ${entry.platform} connection is missing a zernio_account_id`)
    return await recordFailure(admin, entry, `${entry.platform} not connected for this brand.`)
  }

  if (entry.platform === "pinterest" && !connection.pinterest_board_id) {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: brand ${entry.brand_id}'s Pinterest connection is missing a pinterest_board_id`)
    return await recordFailure(admin, entry, "Pinterest not connected for this brand.")
  }

  const platformData = (entry.platform_specific_data ?? {}) as Record<string, unknown>
  const isCarousel = platformData.content_format === "carousel"
  const isStory = platformData.content_format === "story"
  const isVideo = platformData.content_format === "video"
  const isMultiImage = isCarousel || isStory

  if (isMultiImage && entry.platform !== "instagram") {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: ${isStory ? "story sequence" : "carousel"} scheduled for ${entry.platform}, which isn't supported`)
    return await recordFailure(admin, entry, `${isStory ? "Story sequence" : "Carousel"} scheduling is Instagram-only.`)
  }

  if (isVideo && entry.platform !== "youtube" && entry.platform !== "instagram") {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: video content scheduled for ${entry.platform}, which isn't supported`)
    return await recordFailure(admin, entry, "Video scheduling is only supported on YouTube and Instagram.")
  }

  let imageUrl: string | null = null
  let imageUrls: string[] | null = null
  let videoUrl: string | null = null

  if (isVideo) {
    videoUrl = typeof platformData.video_url === "string" ? platformData.video_url : null
    if (!videoUrl) {
      console.error(`[cron/publish-scheduled] entry ${entry.id}: no publishable video (content_type=${entry.content_type})`)
      return await recordFailure(admin, entry, "No publishable video available for this content type.")
    }
  } else if (isMultiImage) {
    const cachedUrls = Array.isArray(platformData.hosted_image_urls)
      ? platformData.hosted_image_urls.filter((u): u is string => typeof u === "string")
      : null

    if (cachedUrls && cachedUrls.length > 0) {
      imageUrls = cachedUrls
    } else {
      const sourceUrls = Array.isArray(platformData.image_urls)
        ? platformData.image_urls.filter((u): u is string => typeof u === "string")
        : []
      if (sourceUrls.length === 0) {
        console.error(`[cron/publish-scheduled] entry ${entry.id}: no publishable images (content_type=${entry.content_type})`)
        return await recordFailure(admin, entry, "No publishable images available for this content type.")
      }

      const noun = isStory ? "story slide" : "carousel image"
      const hostedUrls: string[] = []
      for (let i = 0; i < sourceUrls.length; i++) {
        const sourceUrl = sourceUrls[i]!
        const uploadResult = await uploadMediaToStorage(
          sourceUrl.startsWith("data:") ? { kind: "dataUrl", dataUrl: sourceUrl } : { kind: "remoteUrl", url: sourceUrl },
          `${entry.brand_id}/${entry.id}-${i}`,
          { generatedImage: true }
        )
        if ("error" in uploadResult) {
          console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to host ${noun} ${i + 1}/${sourceUrls.length}:`, uploadResult.error)
          return await recordFailure(admin, entry, `Failed to prepare ${noun} ${i + 1} of ${sourceUrls.length} for publishing: ${uploadResult.error}`)
        }
        hostedUrls.push(uploadResult.publicUrl)
      }

      imageUrls = hostedUrls

      // Persist the re-hosted URLs so a retry doesn't re-fetch/re-upload them.
      const { error: persistError } = await calendarEntriesTable(admin)
        .update({ platform_specific_data: { ...platformData, hosted_image_urls: imageUrls } })
        .eq("id", entry.id)
      if (persistError) {
        console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to persist hosted image urls:`, persistError.message)
      }
    }
  } else {
    imageUrl = typeof platformData.hosted_image_url === "string"
      ? platformData.hosted_image_url
      : null

    if (!imageUrl) {
      const sourceUrl = typeof platformData.image_url === "string" ? platformData.image_url : null
      if (!sourceUrl) {
        console.error(`[cron/publish-scheduled] entry ${entry.id}: no publishable image (content_type=${entry.content_type})`)
        return await recordFailure(admin, entry, "No publishable image available for this content type.")
      }

      const uploadResult = await uploadMediaToStorage(
        sourceUrl.startsWith("data:") ? { kind: "dataUrl", dataUrl: sourceUrl } : { kind: "remoteUrl", url: sourceUrl },
        `${entry.brand_id}/${entry.id}`,
        { generatedImage: true }
      )
      if ("error" in uploadResult) {
        console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to host image:`, uploadResult.error)
        return await recordFailure(admin, entry, `Failed to prepare image for publishing: ${uploadResult.error}`)
      }

      imageUrl = uploadResult.publicUrl

      // Persist the re-hosted URL so a retry doesn't re-fetch/re-upload it.
      const { error: persistError } = await calendarEntriesTable(admin)
        .update({ platform_specific_data: { ...platformData, hosted_image_url: imageUrl } })
        .eq("id", entry.id)
      if (persistError) {
        console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to persist hosted image url:`, persistError.message)
      }
    }
  }

  const caption = [entry.caption_text, (entry.hashtags ?? []).map(h => `#${h.replace(/^#+/, "")}`).join(" ")]
    .filter(Boolean)
    .join("\n\n")

  if (!caption.trim()) {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: no caption text available`)
    return await recordFailure(admin, entry, "No caption text available.")
  }

  // Last check before the first publishViaZernio call (both branches below):
  // the user may have paused Autopilot since this run started. Only
  // Autopilot's posts are held -- a manually scheduled one always publishes.
  if (isHeldByAutopilotPause(entry) && await isBrandPaused(admin, entry.brand_id)) {
    console.log(`[cron/publish-scheduled] entry ${entry.id}: brand ${entry.brand_id} paused Autopilot posting mid-run -- skipped, left scheduled`)
    return "skipped"
  }

  if (metaAccount) {
    return await publishViaMeta(admin, entry, metaAccount, { platformData, caption, isStory, isCarousel, isVideo, imageUrl, imageUrls, videoUrl })
  }

  if (isStory) {
    // Stories have no parent/carousel container in Zernio either — each
    // slide is its own independent story post (platformSpecificData:
    // { contentType: "story" }, per docs.zernio.com/platforms/instagram),
    // published sequentially just like the old direct Graph API loop was.
    let publishedCount = 0
    const mediaIds: string[] = []
    let failure: { failedAtSlide: number; error: string; retryable: boolean } | null = null

    for (let i = 0; i < imageUrls!.length; i++) {
      const slideResult = await publishViaZernio("instagram", connection.zernio_account_id!, {
        text: caption,
        mediaItems: [{ type: "image", url: imageUrls![i]! }],
        platformSpecificData: { contentType: "story" },
      })

      if (!slideResult.success) {
        failure = { failedAtSlide: i + 1, error: slideResult.error, retryable: slideResult.retryable }
        break
      }

      mediaIds.push(slideResult.postId)
      publishedCount++
      if (i < imageUrls!.length - 1) await sleep(DELAY_BETWEEN_POSTS_MS)
    }

    if (failure) {
      console.error(
        `[cron/publish-scheduled] entry ${entry.id}: story sequence publish failed at slide ${failure.failedAtSlide}/${imageUrls!.length} ` +
        `(${publishedCount} published, retryable=${failure.retryable}) — ${failure.error}`
      )
      return await recordFailure(
        admin,
        entry,
        `Story ${failure.failedAtSlide} of ${imageUrls!.length} failed to publish (${publishedCount} published successfully): ${failure.error}`
      )
    }

    console.log(`[cron/publish-scheduled] entry ${entry.id}: published — instagram story sequence, ${mediaIds.length} slides`)

    const publishedAt = new Date().toISOString()
    const { error: updateError } = await calendarEntriesTable(admin)
      .update({
        status: "published",
        platform_specific_data: {
          ...platformData,
          hosted_image_urls: imageUrls,
          instagram_story_media_ids: mediaIds,
        },
        error_message: null,
        updated_at: publishedAt,
      })
      .eq("id", entry.id)

    if (updateError) {
      console.error(`[cron/publish-scheduled] entry ${entry.id}: published on instagram but failed to update calendar entry:`, updateError.message)
    }

    if (entry.content_project_id) {
      const { error: projectError } = await contentProjectsTable(admin)
        .update({ status: "published", published_at: publishedAt, updated_at: publishedAt })
        .eq("id", entry.content_project_id)
      if (projectError) {
        console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to update linked content_project:`, projectError.message)
      }
    }

    return "published"
  }

  // Pinterest requires a separate short title (there's no dedicated title
  // field elsewhere in the scheduling flow) — derived from the caption's
  // first line, capped at ~90 characters, whichever is shorter.
  const pinterestTitleLine = caption.split("\n")[0] ?? caption
  const pinterestTitle = pinterestTitleLine.length > 90 ? pinterestTitleLine.slice(0, 90) : pinterestTitleLine

  const publishResult = isCarousel
    // zernio_account_id is guaranteed non-null here — checked above.
    ? await publishViaZernio("instagram", connection.zernio_account_id!, {
        text: caption,
        mediaItems: imageUrls!.map(url => ({ type: "image" as const, url })),
      })
    : entry.platform === "instagram" && isVideo
      ? await publishViaZernio("instagram", connection.zernio_account_id!, {
          text: caption,
          mediaItems: [{ type: "video", url: videoUrl! }],
        })
      : entry.platform === "instagram"
        ? await publishViaZernio("instagram", connection.zernio_account_id!, {
            text: caption,
            mediaItems: [{ type: "image", url: imageUrl! }],
          })
        : entry.platform === "threads"
          ? await publishViaZernio("threads", connection.zernio_account_id!, { text: caption, mediaUrls: [imageUrl!] })
          : entry.platform === "pinterest"
            // pinterest_board_id is guaranteed non-null here — checked above.
            ? await publishViaZernio("pinterest", connection.zernio_account_id!, {
                text: caption,
                mediaUrls: [imageUrl!],
                platformSpecificData: { title: pinterestTitle, boardId: connection.pinterest_board_id! },
              })
            : entry.platform === "linkedin"
              ? await publishViaZernio("linkedin", connection.zernio_account_id!, { text: caption, mediaUrls: [imageUrl!] })
              : entry.platform === "youtube"
                ? await publishViaZernio("youtube", connection.zernio_account_id!, { text: caption, mediaUrls: [videoUrl!] })
                : await publishViaZernio("twitter", connection.zernio_account_id!, { text: caption, mediaUrls: [imageUrl!] })

  if (!publishResult.success) {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: publish failed (retryable=${publishResult.retryable}) — ${publishResult.error}`)
    return await recordFailure(admin, entry, publishResult.error)
  }

  console.log(`[cron/publish-scheduled] entry ${entry.id}: published — ${entry.platform} id ${publishResult.postId}`)

  const publishedAt = new Date().toISOString()
  const mediaIdKey = entry.platform === "instagram"
    ? "instagram_media_id"
    : entry.platform === "threads"
      ? "threads_post_id"
      : entry.platform === "pinterest"
        ? "pinterest_pin_id"
        : entry.platform === "linkedin"
          ? "linkedin_post_id"
          : entry.platform === "youtube"
            ? "youtube_video_id"
            : "twitter_post_id"

  const { error: updateError } = await calendarEntriesTable(admin)
    .update({
      status: "published",
      platform_specific_data: {
        ...platformData,
        ...(isCarousel ? { hosted_image_urls: imageUrls } : isVideo ? { video_url: videoUrl } : { hosted_image_url: imageUrl }),
        [mediaIdKey]: publishResult.postId,
      },
      error_message: null,
      updated_at: publishedAt,
    })
    .eq("id", entry.id)

  if (updateError) {
    console.error(`[cron/publish-scheduled] entry ${entry.id}: published on ${entry.platform} but failed to update calendar entry:`, updateError.message)
  }

  if (entry.content_project_id) {
    const { error: projectError } = await contentProjectsTable(admin)
      .update({ status: "published", published_at: publishedAt, updated_at: publishedAt })
      .eq("id", entry.content_project_id)
    if (projectError) {
      console.error(`[cron/publish-scheduled] entry ${entry.id}: failed to update linked content_project:`, projectError.message)
    }
  }

  return "published"
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    console.error("[cron/publish-scheduled] unauthorized request")
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  console.log("[cron/publish-scheduled] GET called")

  const admin = await createAdminClient()
  const now = new Date()

  // scheduled_date/scheduled_time are written straight from <input type="date">
  // /<input type="time"> in the scheduling UI — plain IST wall-clock values,
  // no timezone attached (this app is IST-only; see the same "Asia/Kolkata"
  // assumption in zernio-client.ts's publishViaZernio). Vercel's serverless
  // functions run in UTC, so bucketing "today" by UTC's own current date can
  // undercount: IST's calendar date is up to 5.5h ahead of UTC's (e.g. 01:00
  // IST on the 28th is still 19:30 UTC on the 27th), so an entry dated
  // "tomorrow" in UTC terms can already be due in IST. Widen the coarse
  // pre-filter to include UTC-tomorrow too — the precise per-entry due-time
  // check below (which does account for the IST offset) is what actually
  // decides what's due, this just has to not exclude real candidates first.
  const tomorrowStr = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().split("T")[0]

  const { data: candidates, error: fetchError } = await admin
    .from("calendar_entries")
    .select("*")
    .eq("status", "scheduled")
    .in("platform", ["instagram", "facebook", "threads", "pinterest", "linkedin", "youtube", "twitter"])
    .lte("scheduled_date", tomorrowStr)
    .order("scheduled_date", { ascending: true })
    .limit(300)
    .returns<CalendarEntryRow[]>()

  if (fetchError) {
    console.error("[cron/publish-scheduled] failed to fetch candidates:", fetchError.message)
    return NextResponse.json({ error: "Failed to fetch scheduled entries." }, { status: 500 })
  }

  // IST wall-clock -> instant; see scheduledEntryDueAt.
  const dueEntries = (candidates ?? []).filter(entry => scheduledEntryDueAt(entry.scheduled_date, entry.scheduled_time).getTime() <= now.getTime())

  console.log(`[cron/publish-scheduled] ${dueEntries.length} entr${dueEntries.length === 1 ? "y" : "ies"} due`)

  const summary = { processed: 0, published: 0, failed: 0, skipped: 0 }

  // Brand-level "pause Autopilot posting": one query for every brand with an
  // Autopilot post due. A paused brand's Autopilot posts are counted as
  // skipped and left scheduled (resuming marks the overdue ones missed -- see
  // autopost-pause/route.ts). Posts the user scheduled themselves are never held.
  const dueBrandIds = [...new Set(dueEntries.filter(isHeldByAutopilotPause).map((e) => e.brand_id))]
  let pausedBrandIds = new Set<string>()
  if (dueBrandIds.length > 0) {
    const { data: brandRows, error: pauseError } = await admin
      .from("brands")
      .select("id, autopost_paused_at")
      .in("id", dueBrandIds)
      .returns<{ id: string; autopost_paused_at: string | null }[]>()
    if (pauseError && !isMissingPauseColumn(pauseError)) {
      console.error("[cron/publish-scheduled] couldn't read autopost pause state, holding every due entry this run:", pauseError.message)
      pausedBrandIds = new Set(dueBrandIds)
    } else {
      pausedBrandIds = new Set((brandRows ?? []).filter((b) => b.autopost_paused_at).map((b) => b.id))
    }
  }
  const publishable = dueEntries.filter((e) => !(pausedBrandIds.has(e.brand_id) && isHeldByAutopilotPause(e)))
  const held = dueEntries.length - publishable.length
  if (held > 0) {
    summary.skipped += held
    console.log(`[cron/publish-scheduled] skipped ${held} entr${held === 1 ? "y" : "ies"} for ${pausedBrandIds.size} brand(s) with Autopilot posting paused: ${[...pausedBrandIds].join(", ")}`)
  }

  await runWithConcurrency(publishable, async (entry) => {
    // Another run already has it (or it changed since this run read it).
    if (!(await claimEntry(admin, entry.id))) {
      summary.skipped++
      console.log(`[cron/publish-scheduled] entry ${entry.id}: claimed by another run -- skipped`)
      return
    }
    summary.processed++
    try {
      const result = await processEntry(admin, entry)
      if (result === "published") summary.published++
      else if (result === "skipped") summary.skipped++
      else summary.failed++
    } catch (err) {
      console.error(`[cron/publish-scheduled] entry ${entry.id} unexpected error:`, err instanceof Error ? err.message : err)
      summary.failed++
    }
  }, 8)

  console.log("[cron/publish-scheduled] done:", summary)
  return NextResponse.json({ data: summary })
}
