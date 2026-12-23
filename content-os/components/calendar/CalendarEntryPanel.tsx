"use client"

import { useState, useEffect, useCallback } from "react"
import { X, Copy, Check, Download, ExternalLink, RefreshCw, Type } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PlatformPreviewFrame } from "@/components/shared/PlatformPreviewFrame"
import type { CalendarEntryRow } from "@/types/database"
import { isApiError } from "@/types/api"
import { flattenOverlayImage } from "@/lib/utils/post-overlay-export"
import { isFontId } from "@/lib/design/fonts"
import { readJsonResponse } from "@/lib/utils/read-json-response"
import { savedOverlayLayoutSchema } from "@/lib/design/text-layouts"
import { postDesignSchema, clampPostDesign } from "@/lib/design/post-design-fields"
import { useAutopostPause } from "@/hooks/useAutopostPause"
import { isHeldByAutopilotPause } from "@/lib/calendar/autopilot-hold"
import { addDays, format } from "date-fns"

// Matches what app/api/v1/brands/[brandId]/calendar/[entryId]/regenerate/route.ts
// actually supports — routing "reel" (or any other content_type) there
// always 400s, so the button is only offered for the two it can regenerate.
const REGENERATABLE_CONTENT_TYPES = new Set(["post", "carousel"])

// Platforms with a real, working auto-publish pipeline today (cron job +
// per-platform publish function). TikTok has no publish pipeline at all
// yet, regardless of any future "connection" concept.
const AUTO_PUBLISH_PLATFORMS = new Set(["instagram", "facebook", "threads", "pinterest", "linkedin", "youtube", "twitter"])

// calendar_entries has no dedicated published_at column — the cron job only
// sets one on the linked content_project, if any. The reliable signal that
// an entry was genuinely published via the real API pipeline (rather than
// self-reported through "Mark as Published", which never touches
// platform_specific_data) is the presence of the platform-specific external
// id the cron job writes back after a successful publish.
const AUTO_PUBLISH_ID_KEYS = [
  "instagram_media_id",
  "instagram_story_media_ids",
  "threads_post_id",
  "pinterest_pin_id",
  "linkedin_post_id",
  "youtube_video_id",
  "facebook_post_id",
  "twitter_post_id",
]

function wasAutoPublished(entry: CalendarEntryRow): boolean {
  const data = entry.platform_specific_data as Record<string, unknown> | null
  if (!data) return false
  return AUTO_PUBLISH_ID_KEYS.some((key) => data[key] != null)
}

interface ConnectionStatus {
  instagram_connected?: boolean
  facebook_connected?: boolean
  threads_connected?: boolean
  pinterest_connected?: boolean
  linkedin_connected?: boolean
  youtube_connected?: boolean
  twitter_connected?: boolean
}

function isPlatformConnected(platform: string | null, status: ConnectionStatus | null): boolean {
  if (!platform || !status) return false
  switch (platform) {
    case "instagram": return !!status.instagram_connected
    case "facebook": return !!status.facebook_connected
    case "threads": return !!status.threads_connected
    case "pinterest": return !!status.pinterest_connected
    case "linkedin": return !!status.linkedin_connected
    case "youtube": return !!status.youtube_connected
    case "twitter": return !!status.twitter_connected
    default: return false
  }
}

const PLATFORM_COLORS: Record<string, string> = {
  instagram: "bg-pink-100 text-pink-700",
  tiktok: "bg-slate-900 text-white",
  facebook: "bg-blue-100 text-blue-700",
  youtube: "bg-red-100 text-red-700",
  linkedin: "bg-blue-700 text-white",
  twitter: "bg-sky-100 text-sky-700",
}

const STATUS_STYLES: Record<string, string> = {
  planned: "bg-slate-100 text-slate-700",
  content_ready: "bg-blue-100 text-blue-700",
  scheduled: "bg-purple-100 text-purple-700",
  published: "bg-green-100 text-green-700",
  missed: "bg-red-100 text-red-700",
}

interface CalendarEntryPanelProps {
  entry: CalendarEntryRow | null
  onClose: () => void
  onUpdate: (updated: CalendarEntryRow) => void
  brandId: string
}

function CopyButton({ getText, label }: { getText: () => string; label?: string }) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(getText())
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // clipboard not available
    }
  }

  return (
    <button
      onClick={handleCopy}
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
    >
      {copied ? <Check className="h-3 w-3 text-green-500" /> : <Copy className="h-3 w-3" />}
      {label ?? "Copy"}
    </button>
  )
}

export function CalendarEntryPanel({ entry, onClose, onUpdate, brandId }: CalendarEntryPanelProps) {
  const [isMarkingPublished, setIsMarkingPublished] = useState(false)
  const [showPublishedBanner, setShowPublishedBanner] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editCaption, setEditCaption] = useState("")
  const [editHashtags, setEditHashtags] = useState("")
  const [isSaving, setIsSaving] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus | null>(null)
  const [isRegenerating, setIsRegenerating] = useState(false)
  const [regenerateError, setRegenerateError] = useState<string | null>(null)
  const [showCancelConfirm, setShowCancelConfirm] = useState(false)
  const [isCancellingSchedule, setIsCancellingSchedule] = useState(false)
  // Reschedule (missed entries): inline date + time, confirmed with a PATCH.
  const [isRescheduling, setIsRescheduling] = useState(false)
  const [rescheduleDate, setRescheduleDate] = useState("")
  const [rescheduleTime, setRescheduleTime] = useState("")
  const [isSavingReschedule, setIsSavingReschedule] = useState(false)
  const [rescheduleError, setRescheduleError] = useState<string | null>(null)
  // Rescheduling still works while Autopilot posting is paused -- an Autopilot
  // post just won't publish until resumed; a manual one publishes as usual.
  const { data: autopostPause } = useAutopostPause(brandId)
  const [cancelScheduleError, setCancelScheduleError] = useState<string | null>(null)
  // "Edit text on image" -- only for Posts scheduled from the Post tool
  // with a saved text-free base image (platform_specific_data.base_image_url).
  const [isEditingImageText, setIsEditingImageText] = useState(false)
  const [imageTextDraft, setImageTextDraft] = useState("")
  // A designed post's handwritten line (its big words are imageTextDraft).
  const [scriptLineDraft, setScriptLineDraft] = useState("")
  const [isSavingImageText, setIsSavingImageText] = useState(false)
  const [imageTextError, setImageTextError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/v1/brands/${brandId}/social-connections`)
      .then((res) => res.json())
      .then((json: { data?: ConnectionStatus }) => {
        if (!cancelled && json.data) setConnectionStatus(json.data)
      })
      .catch(() => {
        // Leave as null — treated as "not connected", the more conservative default.
      })
    return () => { cancelled = true }
  }, [brandId])

  const isConnected = isPlatformConnected(entry?.platform ?? null, connectionStatus)
  const hasPublishPipeline = entry?.platform ? AUTO_PUBLISH_PLATFORMS.has(entry.platform) : false
  const autoPublished = entry ? wasAutoPublished(entry) : false

  useEffect(() => {
    if (entry) {
      setEditCaption(entry.caption_text ?? "")
      setEditHashtags((entry.hashtags ?? []).join(" "))
      setIsEditing(false)
      setRegenerateError(null)
      setShowCancelConfirm(false)
      setCancelScheduleError(null)
      const data = entry.platform_specific_data as Record<string, unknown> | null
      const design = postDesignSchema.safeParse(data?.post_design)
      setImageTextDraft(design.success ? design.data.big_words : typeof data?.overlay_text === "string" ? data.overlay_text : "")
      setScriptLineDraft(design.success ? design.data.script_line : "")
      setIsEditingImageText(false)
      setImageTextError(null)
    }
  }, [entry])

  const handleClose = useCallback(() => {
    setIsEditing(false)
    onClose()
  }, [onClose])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") handleClose()
    }
    if (entry) document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [entry, handleClose])

  async function markPublished() {
    if (!entry) return
    setIsMarkingPublished(true)
    try {
      const res = await fetch("/api/v1/calendar", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entry.id, status: "published" }),
      })
      if (res.ok) {
        onUpdate({ ...entry, status: "published" })
        setShowPublishedBanner(true)
        setTimeout(() => setShowPublishedBanner(false), 4000)
      }
    } finally {
      setIsMarkingPublished(false)
    }
  }

  async function saveEdit() {
    if (!entry) return
    setIsSaving(true)
    const newHashtags = editHashtags
      .split(/[\s,]+/)
      .map(h => h.replace(/^#/, "").trim())
      .filter(Boolean)
    try {
      const res = await fetch("/api/v1/calendar", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entry.id, caption_text: editCaption, hashtags: newHashtags }),
      })
      if (res.ok) {
        onUpdate({ ...entry, caption_text: editCaption, hashtags: newHashtags })
        setIsEditing(false)
      }
    } finally {
      setIsSaving(false)
    }
  }

  // Re-draws the new text onto the saved text-free base image in the
  // browser (the same flattening Create -> Full Post uses), then saves the
  // result. No image generation, no credits.
  async function saveImageText() {
    if (!entry) return
    const data = entry.platform_specific_data as Record<string, unknown> | null
    const baseImageUrl = typeof data?.base_image_url === "string" ? data.base_image_url : null
    if (!baseImageUrl) return
    setIsSavingImageText(true)
    setImageTextError(null)
    try {
      // A designed post is re-rendered on the server from its words (the
      // same frame, seed and brand look); an overlay post is redrawn here.
      const savedDesign = postDesignSchema.safeParse(data?.post_design)
      let imageDataUrl: string
      let postDesign: typeof savedDesign.data | undefined
      if (savedDesign.success) {
        if (!imageTextDraft.trim()) { setImageTextError("Add the words for the image."); return }
        postDesign = clampPostDesign({ ...savedDesign.data, big_words: imageTextDraft, script_line: scriptLineDraft })
        const renderRes = await fetch("/api/v1/ai/post-image/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brandId, baseImageUrl, design: postDesign }),
        })
        const renderJson: unknown = await readJsonResponse(renderRes)
        if (!renderRes.ok || isApiError(renderJson)) {
          setImageTextError(isApiError(renderJson) ? renderJson.error.message : "Couldn't update the image text. Please try again.")
          return
        }
        imageDataUrl = (renderJson as { data: { image_url: string } }).data.image_url
      } else {
        // Same typeface the post was scheduled with; entries from before fonts
        // were saved have none and keep the original system font.
        const fontId = isFontId(data?.overlay_font_id) ? data.overlay_font_id : undefined
        // And the same layout (with its text_style) when one was saved.
        const saved = savedOverlayLayoutSchema.safeParse(data?.overlay_layout)
        const layout = saved.success ? saved.data : null
        imageDataUrl = await flattenOverlayImage(baseImageUrl, imageTextDraft, { type: "image/jpeg", quality: 0.92 }, fontId, layout?.text_style ?? null, layout)
      }
      const res = await fetch(`/api/v1/brands/${brandId}/calendar/${entry.id}/image-text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ overlayText: postDesign ? postDesign.big_words : imageTextDraft, imageDataUrl, ...(postDesign ? { postDesign } : {}) }),
      })
      const json: unknown = await readJsonResponse(res)
      if (!res.ok || isApiError(json)) {
        setImageTextError(isApiError(json) ? json.error.message : "Couldn't update the image text. Please try again.")
        return
      }
      onUpdate((json as { data: CalendarEntryRow }).data)
      setIsEditingImageText(false)
    } catch {
      // flattenOverlayImage failing (base image no longer loadable) or a
      // network error -- the entry is left exactly as it was.
      setImageTextError("Couldn't update the image text. Please try again.")
    } finally {
      setIsSavingImageText(false)
    }
  }

  async function handleRegenerate() {
    if (!entry) return
    setIsRegenerating(true)
    setRegenerateError(null)
    try {
      const res = await fetch(`/api/v1/brands/${brandId}/calendar/${entry.id}/regenerate`, { method: "POST" })
      const json: unknown = await readJsonResponse(res)
      if (!res.ok || isApiError(json)) {
        setRegenerateError(isApiError(json) ? json.error.message : "Regeneration failed. Please try again.")
        return
      }
      onUpdate((json as { data: CalendarEntryRow }).data)
    } catch {
      setRegenerateError("Network error. Please try again.")
    } finally {
      setIsRegenerating(false)
    }
  }

  // Confirmed live: the cron job's own candidate query
  // (app/api/v1/cron/publish-scheduled/route.ts) filters strictly on
  // .eq("status", "scheduled"), so flipping status away from "scheduled"
  // here is sufficient on its own to keep this entry from being picked up
  // by the very next run -- no separate "cancelled" flag needed. Target
  // status matches exactly what a freshly-generated, not-yet-scheduled
  // entry already sits in (see app/api/v1/brands/[brandId]/calendar/
  // bulk-schedule/route.ts's own `status === "content_ready"` eligibility
  // filter), so this is a real, correct rollback rather than an invented
  // in-between state. scheduled_time is cleared too -- it's a separate
  // column (not derived from status), so leaving it set would let a stale
  // specific time resurface if this entry is ever rescheduled without the
  // user picking a fresh one.
  // Defaults: tomorrow, at the entry's original time (or 10:00).
  function openReschedule() {
    if (!entry) return
    setRescheduleDate(format(addDays(new Date(), 1), "yyyy-MM-dd"))
    setRescheduleTime(entry.scheduled_time?.slice(0, 5) || "10:00")
    setRescheduleError(null)
    setIsRescheduling(true)
  }

  async function handleReschedule() {
    if (!entry) return
    setIsSavingReschedule(true)
    setRescheduleError(null)
    try {
      const res = await fetch("/api/v1/calendar", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entry.id, status: "scheduled", scheduled_date: rescheduleDate, scheduled_time: rescheduleTime, error_message: null }),
      })
      const json: unknown = await readJsonResponse(res)
      if (!res.ok || isApiError(json)) {
        setRescheduleError(isApiError(json) ? json.error.message : "Couldn't reschedule. Please try again.")
        return
      }
      onUpdate((json as { data: CalendarEntryRow }).data)
      setIsRescheduling(false)
    } catch {
      setRescheduleError("Network error. Please try again.")
    } finally {
      setIsSavingReschedule(false)
    }
  }

  async function handleCancelSchedule() {
    if (!entry) return
    setIsCancellingSchedule(true)
    setCancelScheduleError(null)
    try {
      const res = await fetch("/api/v1/calendar", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entry.id, status: "content_ready", scheduled_time: null }),
      })
      const json: unknown = await res.json()
      if (!res.ok || isApiError(json)) {
        setCancelScheduleError(isApiError(json) ? json.error.message : "Failed to cancel schedule. Please try again.")
        return
      }
      onUpdate({ ...entry, status: "content_ready", scheduled_time: null })
      setShowCancelConfirm(false)
    } catch {
      setCancelScheduleError("Network error. Please try again.")
    } finally {
      setIsCancellingSchedule(false)
    }
  }

  function buildInstagramCopy(): string {
    if (!entry) return ""
    const tags = (entry.hashtags ?? []).map(h => `#${h.replace(/^#+/, "")}`).join(" ")
    return [entry.caption_text, tags].filter(Boolean).join("\n\n")
  }

  function buildLinkedInCopy(): string {
    return entry?.caption_text ?? ""
  }

  function buildTwitterCopy(): string {
    return (entry?.caption_text ?? "").slice(0, 280)
  }

  return (
    <>
      {/* Backdrop — mobile only */}
      {entry && (
        <div
          className="fixed inset-0 z-40 bg-background/60 backdrop-blur-sm lg:hidden"
          onClick={handleClose}
        />
      )}

      {/* Slide-out panel */}
      <div
        className={`fixed right-0 top-0 z-50 h-full w-full max-w-[420px] overflow-hidden border-l bg-card shadow-2xl transition-transform duration-300 ease-in-out ${
          entry ? "translate-x-0" : "translate-x-full"
        }`}
      >
        {entry && (
          <div className="flex h-full flex-col">
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b p-5 shrink-0">
              <div className="min-w-0 flex-1">
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  {entry.platform && (
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${PLATFORM_COLORS[entry.platform] ?? "bg-slate-100 text-slate-700"}`}>
                      {entry.platform}
                    </span>
                  )}
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[entry.status] ?? STATUS_STYLES.planned}`}>
                    {entry.status === "missed" ? "Missed" : entry.status.replace("_", " ")}
                  </span>
                  {entry.is_ready && (
                    <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">
                      Ready
                    </span>
                  )}
                </div>
                <h3 className="font-semibold leading-snug">{entry.title}</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">{entry.scheduled_date}</p>
              </div>
              <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={handleClose}>
                <X className="h-4 w-4" />
              </Button>
            </div>

            {/* Scrollable content */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Missed — surfaces why, if the cron job recorded a reason */}
              {entry.status === "missed" && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3">
                  <p className="text-sm font-semibold text-red-800">This post wasn&apos;t published</p>
                  <p className="mt-1 text-xs text-red-700">
                    {entry.error_message
                      ? entry.error_message
                      : "Auto-publishing failed after multiple attempts. Copy the content below and post it manually."}
                  </p>
                  {isConnected && hasPublishPipeline && (
                    isRescheduling ? (
                      <div className="mt-3 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="date"
                            value={rescheduleDate}
                            onChange={(e) => setRescheduleDate(e.target.value)}
                            aria-label="New date"
                            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                          />
                          <input
                            type="time"
                            value={rescheduleTime}
                            onChange={(e) => setRescheduleTime(e.target.value)}
                            aria-label="New time"
                            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                          />
                          <Button size="sm" onClick={handleReschedule} disabled={isSavingReschedule || !rescheduleDate || !rescheduleTime}>
                            {isSavingReschedule ? "Rescheduling…" : "Confirm"}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setIsRescheduling(false)} disabled={isSavingReschedule}>
                            Cancel
                          </Button>
                        </div>
                        {autopostPause?.paused && entry && isHeldByAutopilotPause(entry) && (
                          <p className="text-xs text-amber-800">Autopilot posting is paused — this Autopilot post won&apos;t publish until you resume it.</p>
                        )}
                        {rescheduleError && <p className="text-xs text-destructive">{rescheduleError}</p>}
                      </div>
                    ) : (
                      <Button size="sm" variant="outline" className="mt-3" onClick={openReschedule}>
                        Reschedule
                      </Button>
                    )
                  )}
                </div>
              )}

              {/* Regenerate — re-runs generation for this one entry in
                  place, only offered for content types the route actually
                  supports (see REGENERATABLE_CONTENT_TYPES above). */}
              {entry.content_type && REGENERATABLE_CONTENT_TYPES.has(entry.content_type) && (
                <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Not happy with this?</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">Regenerate the content and image for this post.</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={handleRegenerate} disabled={isRegenerating} className="shrink-0 gap-1.5">
                    <RefreshCw className={`h-3.5 w-3.5 ${isRegenerating ? "animate-spin" : ""}`} />
                    {isRegenerating ? "Regenerating…" : "Regenerate"}
                  </Button>
                </div>
              )}
              {regenerateError && <p className="text-xs text-destructive">{regenerateError}</p>}

              {/* Cancel schedule — the only way today to un-schedule an
                  entry short of letting it publish or waiting for a
                  failed attempt to land on "missed". Same conditional-
                  rendering pattern as Regenerate above (a bordered card,
                  gated on the one status this only ever makes sense for). */}
              {entry.status === "scheduled" && (
                <div className="rounded-lg border p-3 space-y-2">
                  {!showCancelConfirm ? (
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Changed your mind?</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">Cancel this scheduled post — it goes back to an editable draft.</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => setShowCancelConfirm(true)} className="shrink-0">
                        Cancel schedule
                      </Button>
                    </div>
                  ) : (
                    // Same inline "Are you sure?" confirm pattern already
                    // used for brand deletion and Library content deletion
                    // (components/shared/DeleteConfirmButton.tsx) — not a
                    // native confirm().
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted-foreground">Are you sure?</span>
                      <Button variant="destructive" size="sm" disabled={isCancellingSchedule} onClick={handleCancelSchedule}>
                        {isCancellingSchedule ? "Cancelling…" : "Yes, cancel schedule"}
                      </Button>
                      <Button variant="ghost" size="sm" disabled={isCancellingSchedule} onClick={() => { setShowCancelConfirm(false); setCancelScheduleError(null) }}>
                        Cancel
                      </Button>
                    </div>
                  )}
                  {cancelScheduleError && <p className="text-xs text-destructive">{cancelScheduleError}</p>}
                </div>
              )}

              {/* AI image or carousel preview */}
              {(() => {
                const platformData = entry.platform_specific_data as Record<string, unknown> | null
                const imageUrl = typeof platformData?.image_url === "string" ? platformData.image_url : null
                // Older entries (and Autopilot/regenerated ones) have no
                // saved base image -- the action is simply hidden for them.
                const canEditImageText =
                  typeof platformData?.base_image_url === "string" && entry.content_type === "post" && entry.status !== "published"
                const carouselHtml = typeof platformData?.carousel_html === "string" ? platformData.carousel_html : null

                if (imageUrl) {
                  // No image_prompt/scene description is saved on
                  // calendar_entries — compose from what's actually there
                  // (title is always populated) rather than adding a new
                  // AI call just for alt text.
                  const imageAlt = `AI-generated ${entry.content_type ?? "post"} image${entry.platform ? ` for ${entry.platform}` : ""}: ${entry.title}`
                  return (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">AI Image</p>
                        <a
                          href={imageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                        >
                          <ExternalLink className="h-3 w-3" /> View full size
                        </a>
                        {canEditImageText && !isEditingImageText && (
                          <button
                            type="button"
                            onClick={() => { setIsEditingImageText(true); setImageTextError(null) }}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          >
                            <Type className="h-3 w-3" /> Edit text on image
                          </button>
                        )}
                      </div>
                      {canEditImageText && isEditingImageText && (
                        <div className="mb-2 space-y-2 rounded-md border p-2">
                          <textarea
                            value={imageTextDraft}
                            onChange={(e) => setImageTextDraft(e.target.value)}
                            maxLength={300}
                            rows={2}
                            placeholder={platformData?.post_design ? "Big words on the image (1-4 words)" : "Text on the image (leave empty for no text)"}
                            className="w-full resize-none rounded-md border bg-background px-2 py-1.5 text-sm"
                          />
                          {!!platformData?.post_design && (
                            <input
                              value={scriptLineDraft}
                              onChange={(e) => setScriptLineDraft(e.target.value)}
                              maxLength={120}
                              placeholder="Handwritten line under them (optional)"
                              className="w-full rounded-md border bg-background px-2 py-1.5 text-sm"
                            />
                          )}
                          <p className="text-xs text-muted-foreground">Uses the same image. No new generation, no credits.</p>
                          <div className="flex gap-2">
                            <Button size="sm" disabled={isSavingImageText} onClick={saveImageText}>
                              {isSavingImageText ? "Saving…" : "Save text"}
                            </Button>
                            <Button variant="ghost" size="sm" disabled={isSavingImageText} onClick={() => setIsEditingImageText(false)}>
                              Cancel
                            </Button>
                          </div>
                          {imageTextError && <p className="text-xs text-destructive">{imageTextError}</p>}
                        </div>
                      )}
                      <PlatformPreviewFrame brandId={brandId} platform={entry.platform} caption={entry.caption_text}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={imageUrl}
                          alt={imageAlt}
                          width={300}
                          height={300}
                          className="object-cover"
                          style={{ width: 300, height: 300 }}
                        />
                      </PlatformPreviewFrame>
                    </div>
                  )
                }

                if (carouselHtml) {
                  return (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Carousel Preview</p>
                        <button
                          type="button"
                          onClick={() => {
                            const blob = new Blob([carouselHtml], { type: "text/html" })
                            const url = URL.createObjectURL(blob)
                            const a = document.createElement("a")
                            a.href = url
                            a.download = "carousel.html"
                            a.click()
                            URL.revokeObjectURL(url)
                          }}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                        >
                          <Download className="h-3 w-3" /> Download graphic
                        </button>
                      </div>
                      <PlatformPreviewFrame brandId={brandId} platform={entry.platform} caption={entry.caption_text}>
                        <div style={{ width: 300, height: 300, overflow: "hidden", flexShrink: 0 }}>
                          <iframe
                            srcDoc={carouselHtml}
                            sandbox="allow-same-origin"
                            title="Carousel preview"
                            style={{
                              width: 1080,
                              height: 1080,
                              border: "none",
                              transform: "scale(0.278)",
                              transformOrigin: "top left",
                            }}
                          />
                        </div>
                      </PlatformPreviewFrame>
                    </div>
                  )
                }

                return null
              })()}

              {/* Hook */}
              {entry.hook_text && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Hook</p>
                    <CopyButton getText={() => entry.hook_text ?? ""} />
                  </div>
                  <p className="text-sm font-semibold leading-relaxed">{entry.hook_text}</p>
                </div>
              )}

              {/* Caption */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Caption</p>
                  <div className="flex items-center gap-1">
                    {!isEditing && entry.caption_text && (
                      <CopyButton getText={() => entry.caption_text ?? ""} />
                    )}
                    <button
                      onClick={() => setIsEditing(v => !v)}
                      className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    >
                      {isEditing ? "Cancel" : "Edit"}
                    </button>
                  </div>
                </div>
                {isEditing ? (
                  <div className="space-y-2">
                    <textarea
                      rows={5}
                      value={editCaption}
                      onChange={e => setEditCaption(e.target.value)}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-none"
                    />
                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">Hashtags (space or comma separated)</p>
                      <input
                        value={editHashtags}
                        onChange={e => setEditHashtags(e.target.value)}
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                        placeholder="#skincare #beauty"
                      />
                    </div>
                    <Button size="sm" onClick={saveEdit} disabled={isSaving}>
                      {isSaving ? "Saving…" : "Save"}
                    </Button>
                  </div>
                ) : (
                  <p className="text-sm leading-relaxed text-foreground/90">
                    {entry.caption_text ?? (
                      <span className="italic text-muted-foreground">No caption generated</span>
                    )}
                  </p>
                )}
              </div>

              {/* Hashtags */}
              {!isEditing && entry.hashtags.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Hashtags</p>
                    <CopyButton
                      getText={() => entry.hashtags.map(h => `#${h.replace(/^#+/, "")}`).join(" ")}
                      label="Copy all"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {entry.hashtags.map(tag => (
                      <button
                        key={tag}
                        className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-foreground/80 hover:bg-muted/60 transition-colors"
                        onClick={() => navigator.clipboard.writeText(`#${tag.replace(/^#+/, "")}`).catch(() => {})}
                        title={`Copy #${tag.replace(/^#+/, "")}`}
                      >
                        #{tag.replace(/^#+/, "")}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Visual direction */}
              {entry.visual_direction && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Visual direction</p>
                  <p className="text-sm leading-relaxed text-foreground/80">{entry.visual_direction}</p>
                </div>
              )}

              {/* Audio suggestion */}
              {entry.audio_suggestion && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Audio / Music</p>
                  <p className="text-sm text-foreground/80">{entry.audio_suggestion}</p>
                </div>
              )}

              {/* Call to action */}
              {entry.notes && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Call to action</p>
                  <p className="text-sm text-foreground/80">{entry.notes}</p>
                </div>
              )}

              {/* Platform-specific copy */}
              <div className="rounded-lg border p-3 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Copy for platform</p>
                <div className="flex flex-wrap gap-2">
                  <CopyButton getText={buildInstagramCopy} label="Instagram" />
                  <CopyButton getText={buildLinkedInCopy} label="LinkedIn" />
                  <CopyButton getText={buildTwitterCopy} label="Twitter / X" />
                </div>
                {entry.status !== "published" && (
                  <p className="text-xs text-muted-foreground pt-1">
                    {!hasPublishPipeline
                      ? "Copy content and post manually. Auto-publishing isn't available for this platform yet."
                      : !isConnected
                        ? `Copy content and post manually, or connect ${entry.platform} in brand settings to have this publish automatically.`
                        : entry.status === "scheduled"
                          ? `Scheduled to publish automatically on ${entry.scheduled_date}. The copy buttons above are just for your own reference.`
                          : "This post will publish automatically once scheduled. The copy buttons above are just for your own reference."}
                  </p>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="shrink-0 border-t p-5 space-y-3">
              {showPublishedBanner && (
                <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2">
                  <Check className="h-4 w-4 text-green-500 shrink-0" />
                  <span className="text-sm font-medium text-green-700">✓ Marked as published</span>
                </div>
              )}
              {entry.status === "published" ? (
                autoPublished ? (
                  <div className="text-center">
                    <p className="flex items-center justify-center gap-2 text-sm font-medium text-green-600">
                      <Check className="h-4 w-4" /> Published automatically
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      on {new Date(entry.updated_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
                      {" at "}
                      {new Date(entry.updated_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
                    </p>
                  </div>
                ) : (
                  <div className="flex items-center justify-center gap-2 text-sm font-medium text-green-600">
                    <Check className="h-4 w-4" /> Marked as published
                  </div>
                )
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground text-center">
                    {isConnected && hasPublishPipeline && entry.status === "scheduled"
                      ? `This will publish automatically on ${entry.scheduled_date}. No action needed. You can still copy the content below for your own reference.`
                      : "Copy your content, post it manually, then click Published to mark it done."}
                  </p>
                  <div className="flex gap-2">
                    <CopyButton
                      getText={buildInstagramCopy}
                      label="Copy content"
                    />
                    <Button className="flex-1" size="sm" onClick={markPublished} disabled={isMarkingPublished}>
                      {isMarkingPublished ? "Updating…" : "Mark as Published"}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  )
}
