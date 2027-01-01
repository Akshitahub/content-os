import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { buildError, ErrorCodes } from "@/types/api"
import { ENABLED_SOCIAL_PLATFORMS } from "@/lib/constants"

// "Notify me" on coming-soon platforms (components/brands/SocialConnections.tsx).
// Table: supabase/migrations/079_platform_interest.sql.
const COMING_SOON_PLATFORMS = ["facebook", "threads", "pinterest", "linkedin", "youtube", "twitter"] as const

const interestSchema = z.object({
  platform: z.enum(COMING_SOON_PLATFORMS),
})

export async function GET() {
  let supabase
  try {
    supabase = await createClient()
  } catch {
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Server error."), { status: 500 })
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from("platform_interest") as any)
    .select("platform")
    .eq("user_id", user.id) as { data: { platform: string }[] | null; error: { message: string } | null }

  if (error) {
    console.error("[social/platform-interest] GET error:", error)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Failed to load notifications."), { status: 500 })
  }

  return NextResponse.json({ data: { platforms: (data ?? []).map((row) => row.platform) } })
}

export async function POST(request: Request) {
  let supabase
  try {
    supabase = await createClient()
  } catch (err) {
    console.error("[social/platform-interest] createClient failed:", err)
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

  const parsed = interestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Validation failed.", parsed.error.message), { status: 400 })
  }

  const { platform } = parsed.data
  if (ENABLED_SOCIAL_PLATFORMS.includes(platform)) {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "This platform is already available."), { status: 400 })
  }

  // ON CONFLICT DO NOTHING on (user_id, platform): a second click succeeds
  // without a duplicate row, and needs only the insert policy.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("platform_interest") as any)
    .upsert({ user_id: user.id, platform }, { onConflict: "user_id,platform", ignoreDuplicates: true }) as { error: { message: string } | null }

  if (error) {
    console.error("[social/platform-interest] POST error:", error)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Couldn't save that. Please try again."), { status: 500 })
  }

  return NextResponse.json({ data: { platform } })
}
