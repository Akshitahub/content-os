"use client"

import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Check, Loader2, Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { brandKeys, useBrand } from "@/hooks/useBrand"
import { useKitPreview } from "@/components/brands/useKitPreview"
import { openBrandEditors } from "@/components/brands/brand-editors"
import { resolveBrandPalette } from "@/lib/design/color-themes"
import { CURATED_FONTS, resolveTypography } from "@/lib/design/fonts"
import { PREVIEW_FONT_CLASS } from "@/lib/design/preview-fonts"
import { readJsonResponse } from "@/lib/utils/read-json-response"
import { isApiError } from "@/types/api"

/**
 * "Is this your brand?" -- once, for a brand added with a website, after its
 * look (colours, logo, fonts: lib/brand-website-design.ts) is ready. Shows
 * what we found plus a sample post (the Brand Kit preview), says plainly what
 * we couldn't find, and asks for a yes or an edit. The answer is kept in
 * brand_brain.look_check, so the card never comes back. It never blocks
 * generating. Brands without brand_brain.site_design (every brand from
 * before this) never see it.
 */

// brand_brain.site_design, as lib/brand-website-design.ts writes it.
type SiteDesign = {
  colors?: string[]
  logo_found?: boolean
  status?: "pending" | "ready"
  font_sources?: { heading?: string; body?: string }
}

const POLL_MS = 5_000
const POLL_FOR_MS = 3 * 60_000

const fontLabel = (id: string) => CURATED_FONTS.find((f) => f.id === id)?.label ?? id

function jump(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })
}

export function BrandLookCheck({ brandId }: { brandId: string }) {
  const { data: brand } = useBrand(brandId)
  const queryClient = useQueryClient()
  const [answered, setAnswered] = useState(false)
  const [saving, setSaving] = useState<"confirmed" | "edit" | null>(null)
  const [error, setError] = useState<string | null>(null)

  const brain = brand?.brand_brain && typeof brand.brand_brain === "object" ? (brand.brand_brain as Record<string, unknown>) : null
  const site = (brain?.site_design && typeof brain.site_design === "object" ? brain.site_design : null) as SiteDesign | null
  const alreadyAnswered = !!brain?.look_check
  // Ready = the logo step ran and the fonts were chosen (after the art direction).
  const ready = site?.status === "ready" && !!site.font_sources
  const waiting = !!site && !ready && !alreadyAnswered
  const show = !!brand && !!site && ready && !alreadyAnswered && !answered

  // The look is saved in the background after the brand is created: check
  // back for a few minutes so the card appears without a reload.
  useEffect(() => {
    if (!waiting) return
    const started = Date.now()
    const timer = window.setInterval(() => {
      if (Date.now() - started > POLL_FOR_MS) window.clearInterval(timer)
      else void queryClient.invalidateQueries({ queryKey: brandKeys.detail(brandId) })
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [waiting, brandId, queryClient])

  const preview = useKitPreview(brandId, show ? brand : null)
  if (!show || !brand) return null

  const palette = resolveBrandPalette(brand)
  const fonts = resolveTypography(brand)
  const colorsFound = (site.colors?.length ?? 0) > 0
  const fontsFound = site.font_sources?.heading === "logo" || site.font_sources?.heading === "site"
  const sample = preview.data?.posts[0]

  async function answer(value: "confirmed" | "edit") {
    setSaving(value)
    setError(null)
    try {
      const res = await fetch(`/api/v1/brands/${brandId}/look-check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: value }),
      })
      const json: unknown = await readJsonResponse(res)
      if (!res.ok || isApiError(json)) throw new Error(isApiError(json) ? json.error.message : "Couldn't save that. Please try again.")
      setAnswered(true)
      void queryClient.invalidateQueries({ queryKey: brandKeys.detail(brandId) })
      if (value === "edit") {
        openBrandEditors(brandId)
        // After the card is gone, so the page doesn't jump under the scroll.
        window.setTimeout(() => jump("brand-look"), 50)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that. Please try again.")
    } finally {
      setSaving(null)
    }
  }

  const missing: { text: string; action: string; target: string }[] = []
  if (!site.logo_found) missing.push({ text: "We couldn't find your logo.", action: "Upload it", target: "brand-logo" })
  if (!colorsFound) missing.push({ text: "We couldn't find your brand colours on your website, so we picked some.", action: "Change them", target: "brand-look" })
  if (!fontsFound) missing.push({ text: "We couldn't find your fonts, so we picked ones that suit your brand.", action: "Change them", target: "brand-brain" })

  return (
    <Card className="border-primary/40 lg:col-span-2">
      <CardHeader>
        <CardTitle className="text-sm">Is this your brand?</CardTitle>
        <CardDescription>We read this from your website. Every post will use it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-lg border p-3">
              <p className="text-xs font-medium text-muted-foreground">Logo</p>
              {site.logo_found && brand.logo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={brand.logo_url} alt={`${brand.name} logo`} className="mt-2 max-h-12 max-w-full object-contain" />
              ) : (
                <p className="mt-1 text-muted-foreground">Not found</p>
              )}
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs font-medium text-muted-foreground">Colours</p>
              <div className="mt-2 flex gap-1">
                {[palette.deep, palette.base, palette.accent, palette.pop].map((c, i) => (
                  <span key={i} className="h-6 w-6 rounded-md border" style={{ background: c }} title={c} />
                ))}
              </div>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs font-medium text-muted-foreground">Fonts</p>
              <p className={`mt-1 text-base ${PREVIEW_FONT_CLASS[fonts.heading]}`}>{fontLabel(fonts.heading)}</p>
              <p className={`text-xs ${PREVIEW_FONT_CLASS[fonts.body]}`}>{fontLabel(fonts.body)} for body text</p>
            </div>
          </div>
          <div className="flex items-center justify-center rounded-lg border bg-muted" style={{ aspectRatio: "4 / 5" }}>
            {sample ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={sample.image_url} alt="A sample post in your brand's look" className="h-full w-full rounded-lg object-cover" />
            ) : preview.isError ? (
              <p className="px-2 text-center text-xs text-muted-foreground">Couldn&apos;t draw a sample post.</p>
            ) : (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            )}
          </div>
        </div>

        {missing.length > 0 && (
          <ul className="space-y-1 text-sm">
            {missing.map((m) => (
              <li key={m.target}>
                {m.text}{" "}
                <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => jump(m.target)}>
                  {m.action}.
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={() => void answer("confirmed")} disabled={!!saving}>
            {saving === "confirmed" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Yes, looks right
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void answer("edit")} disabled={!!saving}>
            {saving === "edit" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pencil className="h-3.5 w-3.5" />} Edit
          </Button>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      </CardContent>
    </Card>
  )
}
