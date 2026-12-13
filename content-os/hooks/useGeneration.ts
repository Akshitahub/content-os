import { useMutation } from "@tanstack/react-query"
import { isApiError } from "@/types/api"
import { readJsonResponse } from "@/lib/utils/read-json-response"

export class ApiResponseError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = "ApiResponseError"
  }
}
import type {
  GeneratedHook,
  GeneratedCaption,
  GeneratedImage,
  ReelScript,
  StoryContent,
  CarouselContent,
  BlogPost,
  AdCopy,
  ContentFormat,
  Platform,
} from "@/types/app"
import type { GenerateHooksInput, GenerateCaptionsInput, GenerateImageInput, GenerateContentInput, GenerateFullPostInput, GeneratePostImageInput, GenerateFullPostFromPhotoInput } from "@/lib/validations/ai"
import type { TextStyle } from "@/lib/design/text-style"

// Discriminated union so components can narrow on result.format
export type ContentResult =
  | { format: "social_post"; content: GeneratedCaption }
  | { format: "reel_script"; content: ReelScript; id: string | null }
  | { format: "story"; content: StoryContent }
  | { format: "carousel"; content: CarouselContent }
  | { format: "blog_post"; content: BlogPost }
  | { format: "ad_copy"; content: AdCopy }

export type FullPostResult = {
  hook: GeneratedHook
  content: ContentResult
  postCardHtml: string | null
  platform: Platform
  format: ContentFormat
  /** Only present for format "social_post" — ties subsequent post-image
   * generate/regenerate calls to this post so charging can be decided
   * server-side. See lib/usage/post-image-regenerate-session.ts. */
  postSessionId: string | null
  /** Only present for format "social_post" — links this caption to its
   * generated_images row (passed through to post-image/generate, which
   * sets the same id on its own insert) so the Library can find the image
   * that belongs to this caption. See content_projects in the schema. */
  contentProjectId: string | null
  /** The saved hooks row. Optional: results restored from an older
   * sessionStorage entry won't have it. */
  hookId?: string | null
  /** The saved row for `format` (captions for social_post, carousels,
   * ad_copies, reel_scripts). Optional for the same reason as hookId. */
  contentRowId?: string | null
}

type GeneratedHookWithId = GeneratedHook & { id: string | null }
type GeneratedCaptionWithId = GeneratedCaption & { id: string | null }
type GeneratedImageWithId = GeneratedImage & { id: string | null }

export type GeneratedPostImage = {
  id: string | null
  public_url: string
  storage_path: string
  image_prompt: string
  /** How to draw the overlay headline over this image (lib/design/text-style.ts). */
  text_style?: TextStyle | null
  /** "📸 @handle" when the image is a customer's (granted) photo -- the caption credits them. */
  photo_credit?: string | null
  /** The image carries the creative concept's own words -- no overlay is drawn on it. */
  in_scene_text?: string | null
}

function throwApiError(json: unknown, fallback: string): never {
  if (isApiError(json)) throw new ApiResponseError(json.error.code, json.error.details ?? json.error.message)
  throw new Error(fallback)
}

async function fetchHooks(input: GenerateHooksInput): Promise<GeneratedHookWithId[]> {
  const res = await fetch("/api/v1/ai/hooks/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  const json = await readJsonResponse(res)
  if (!res.ok || isApiError(json)) throwApiError(json, "Hook generation failed")
  return json.data
}

async function fetchCaption(input: GenerateCaptionsInput): Promise<GeneratedCaptionWithId> {
  const res = await fetch("/api/v1/ai/captions/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  const json = await readJsonResponse(res)
  if (!res.ok || isApiError(json)) throwApiError(json, "Caption generation failed")
  return json.data
}

// The images/generate route can respond 200 with { warning: true, message }
// when the prompt asks for rendered text (AI can't do that legibly) --
// surfaced as its own outcome kind so the component can show the choice
// instead of it looking like a broken success.
export type GenerateImageOutcome =
  | { kind: "success"; data: GeneratedImageWithId }
  | { kind: "warning"; message: string }

async function fetchImage(input: GenerateImageInput): Promise<GenerateImageOutcome> {
  const res = await fetch("/api/v1/ai/images/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  const json = await readJsonResponse(res)
  if (json?.warning) return { kind: "warning", message: json.message }
  if (!res.ok || isApiError(json)) throwApiError(json, "Image generation failed")
  return { kind: "success", data: json.data }
}

export function useGenerateHooks() {
  return useMutation({
    mutationFn: fetchHooks,
  })
}

export function useGenerateCaption() {
  return useMutation({
    mutationFn: fetchCaption,
  })
}

export function useGenerateImage() {
  return useMutation({
    mutationFn: fetchImage,
  })
}

async function fetchPostImage(input: GeneratePostImageInput): Promise<GeneratedPostImage> {
  const res = await fetch("/api/v1/ai/post-image/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  const json = await readJsonResponse(res)
  if (!res.ok || isApiError(json)) throwApiError(json, "Image generation failed")
  return json.data
}

/** Powers both the initial Create → Full Post AI image and the
 * "Regenerate image" button — see app/api/v1/ai/post-image/generate/route.ts. */
export function useGeneratePostImage() {
  return useMutation({
    mutationFn: fetchPostImage,
  })
}

async function fetchContent(input: GenerateContentInput): Promise<ContentResult> {
  const res = await fetch("/api/v1/ai/content/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  const json = await readJsonResponse(res)
  if (!res.ok || isApiError(json)) throwApiError(json, "Content generation failed")
  return json.data as ContentResult
}

export function useGenerateContent() {
  return useMutation({
    mutationFn: fetchContent,
  })
}

async function fetchFullPost(input: GenerateFullPostInput): Promise<FullPostResult> {
  const res = await fetch("/api/v1/ai/fullpost/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  const json = await readJsonResponse(res)
  if (!res.ok || isApiError(json)) throwApiError(json, "Full post generation failed")
  return json.data as FullPostResult
}

export function useGenerateFullPost() {
  return useMutation({
    mutationFn: fetchFullPost,
  })
}

// "Upload your own photo" path — a distinct capability from FullPostResult
// above: no postSessionId (there's no AI image to regenerate — the
// uploaded photo IS the image, unmodified), and imageUrl
// is populated directly rather than requiring a follow-up post-image/
// generate call.
export type FullPostFromPhotoResult = {
  hook: GeneratedHook
  content: ContentResult
  imageUrl: string
  imageId: string | null
  contentProjectId: string | null
  platform: Platform
  format: ContentFormat
}

async function fetchFullPostFromPhoto(input: GenerateFullPostFromPhotoInput): Promise<FullPostFromPhotoResult> {
  const res = await fetch("/api/v1/ai/fullpost/generate-from-photo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  const json = await readJsonResponse(res)
  if (!res.ok || isApiError(json)) throwApiError(json, "Couldn't generate a caption for your photo")
  return json.data as FullPostFromPhotoResult
}

export function useGenerateFullPostFromPhoto() {
  return useMutation({
    mutationFn: fetchFullPostFromPhoto,
  })
}
