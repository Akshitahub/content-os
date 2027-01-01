import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { buildError, ErrorCodes } from "@/types/api"
import type { BrandRow } from "@/types/database"
import { isMissingBrandBrainColumn } from "@/lib/brand-brain-profile"

// "Is this your brand?" (components/brands/BrandLookCheck.tsx): the answer is
// kept in brand_brain.look_check so the card never comes back. Nothing else
// changes -- "edit" just opens the existing editors on the page.

type Params = { params: Promise<{ brandId: string }> }

const bodySchema = z.object({ answer: z.enum(["confirmed", "edit"]) })

export async function POST(request: Request, { params }: Params) {
  const { brandId } = await params
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json(buildError(ErrorCodes.UNAUTHENTICATED, "You must be logged in."), { status: 401 })

  let body: unknown
  try { body = await request.json() } catch {
    return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Invalid JSON."), { status: 400 })
  }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) return NextResponse.json(buildError(ErrorCodes.VALIDATION_ERROR, "Answer must be confirmed or edit."), { status: 400 })

  // A fresh read, so nothing else in brand_brain (art direction, fonts, ...) is lost.
  const { data: brand, error: readError } = await supabase.from("brands").select("id, brand_brain").eq("id", brandId).eq("user_id", user.id).maybeSingle<Pick<BrandRow, "id" | "brand_brain">>()
  if (readError && isMissingBrandBrainColumn(readError)) return NextResponse.json({ data: { saved: false } })
  if (!brand) return NextResponse.json(buildError(ErrorCodes.BRAND_NOT_FOUND, "Brand not found."), { status: 404 })

  const raw = brand.brand_brain && typeof brand.brand_brain === "object" ? (brand.brand_brain as Record<string, unknown>) : {}
  const look_check = { answer: parsed.data.answer, answered_at: new Date().toISOString() }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("brands") as any).update({ brand_brain: { ...raw, look_check } }).eq("id", brandId).eq("user_id", user.id)
  if (error) {
    console.error(`[brands/${brandId}/look-check] save failed:`, error.message)
    return NextResponse.json(buildError(ErrorCodes.INTERNAL_ERROR, "Couldn't save that. Please try again."), { status: 500 })
  }
  return NextResponse.json({ data: { saved: true, look_check } })
}
