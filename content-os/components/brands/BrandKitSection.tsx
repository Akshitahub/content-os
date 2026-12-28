"use client"

import { useQuery } from "@tanstack/react-query"
import { Loader2, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useBrand, useUpdateBrand } from "@/hooks/useBrand"
import { POST_STYLES, POST_STYLE_LABEL, type PostStyle } from "@/lib/design/post-design-fields"
import { DEFAULT_PILLAR_STYLE, PILLAR_LABEL, POST_PILLARS, parsePillarStyles, type PostPillar } from "@/lib/design/pillar-styles"
import { isApiError } from "@/types/api"
import { readJsonResponse } from "@/lib/utils/read-json-response"
import { resolveBrandPalette } from "@/lib/design/color-themes"
import { CURATED_FONTS, resolveTypography } from "@/lib/design/fonts"
import { frameLogo } from "@/lib/design/logo-settings"

/**
 * Brand page -> "Brand Kit": what every post is built from (colours, heading
 * and body fonts, logo corner and size) in one place, with three sample
 * posts drawn by the real post renderer (api/v1/brands/[brandId]/kit-preview).
 * The settings themselves are edited in Brand look / Brand Brain / Brand logo
 * below; the preview redraws whenever any of them changes.
 */

type KitPreview = { posts: { label: string; image_url: string }[]; has_photo: boolean }

const fontLabel = (id: string) => CURATED_FONTS.find((f) => f.id === id)?.label ?? id

function jump(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })
}

export function BrandKitSection({ brandId }: { brandId: string }) {
  const { data: brand } = useBrand(brandId)
  const update = useUpdateBrand(brandId)
  // Everything the posts are drawn from: a change in any of it redraws the preview.
  const kitKey = brand
    ? JSON.stringify([brand.logo_url, brand.logo_variant_url, brand.logo_position, brand.logo_size, brand.logo_on_posts, brand.primary_color, brand.color_palette, brand.vibe, brand.brand_brain])
    : null
  const preview = useQuery({
    queryKey: ["brand-kit-preview", brandId, kitKey],
    queryFn: async (): Promise<KitPreview> => {
      const res = await fetch(`/api/v1/brands/${brandId}/kit-preview`)
      const json: unknown = await readJsonResponse(res)
      if (!res.ok || isApiError(json)) throw new Error(isApiError(json) ? json.error.message : "Couldn't draw the preview.")
      return (json as { data: KitPreview }).data
    },
    enabled: !!kitKey,
    staleTime: Infinity,
    retry: 1,
  })
  if (!brand) return null
  const pillarStyles = parsePillarStyles(brand.pillar_styles)
  const setPillarStyle = (pillar: PostPillar, style: PostStyle) => {
    // Only choices that differ from the default are stored.
    const next = { ...pillarStyles, [pillar]: style }
    if (style === DEFAULT_PILLAR_STYLE[pillar]) delete next[pillar]
    update.mutate({ pillar_styles: next })
  }

  const palette = resolveBrandPalette(brand)
  const fonts = resolveTypography(brand)
  const logo = frameLogo(brand)
  const swatches = [palette.deep, palette.base, palette.accent, palette.pop]
  const corner = logo.logo_position === "auto" ? "bottom right" : logo.logo_position.replace("-", " ")

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Brand Kit</CardTitle>
            <CardDescription>Every post uses the same colours, fonts and logo spot, so your grid looks like one brand.</CardDescription>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => void preview.refetch()} disabled={preview.isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 ${preview.isFetching ? "animate-spin" : ""}`} /> Redraw
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          {preview.isLoading
            ? [0, 1, 2].map((i) => (
                <div key={i} className="flex items-center justify-center rounded-lg border bg-muted" style={{ aspectRatio: "4 / 5" }}>
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                </div>
              ))
            : preview.data?.posts.map((p) => (
                <figure key={p.label} className="space-y-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.image_url} alt={`Sample ${p.label.toLowerCase()} post in your Brand Kit`} className="w-full rounded-lg border shadow-sm" style={{ aspectRatio: "4 / 5", objectFit: "cover" }} />
                  <figcaption className="text-center text-[11px] text-muted-foreground">{p.label}</figcaption>
                </figure>
              ))}
        </div>
        {preview.error && <p className="text-xs text-destructive">{preview.error.message}</p>}
        {preview.data && !preview.data.has_photo && (
          <p className="text-xs text-muted-foreground">Add a product photo to see your kit on a real photo.</p>
        )}

        <div className="grid gap-3 text-sm sm:grid-cols-3">
          <button type="button" onClick={() => jump("brand-look")} className="rounded-lg border p-3 text-left hover:bg-muted">
            <p className="text-xs font-medium text-muted-foreground">Colours</p>
            <div className="mt-1.5 flex gap-1">
              {swatches.map((c, i) => <span key={i} className="h-6 w-6 rounded-md border" style={{ background: c }} />)}
            </div>
          </button>
          <button type="button" onClick={() => jump("brand-brain")} className="rounded-lg border p-3 text-left hover:bg-muted">
            <p className="text-xs font-medium text-muted-foreground">Fonts</p>
            <p className="mt-1">{fontLabel(fonts.heading)} <span className="text-muted-foreground">headings</span></p>
            <p>{fontLabel(fonts.body)} <span className="text-muted-foreground">body</span></p>
          </button>
          <button type="button" onClick={() => jump("brand-logo")} className="rounded-lg border p-3 text-left hover:bg-muted">
            <p className="text-xs font-medium text-muted-foreground">Logo</p>
            <p className="mt-1">{logo.show_logo ? (brand.logo_url ? `${logo.logo_size[0]!.toUpperCase()}${logo.logo_size.slice(1)}, ${corner}` : "Brand name, " + corner) : "Hidden"}</p>
          </button>
        </div>

        <div className="space-y-2">
          <div>
            <p className="text-xs font-medium">Style for each kind of post</p>
            <p className="text-xs text-muted-foreground">Autopilot and new posts use these, so each kind of post looks the same every time. You can still switch any single post.</p>
          </div>
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {POST_PILLARS.map((pillar) => (
              <label key={pillar} className="flex items-center justify-between gap-2 text-sm">
                <span>{PILLAR_LABEL[pillar]}</span>
                <select
                  aria-label={`Style for ${PILLAR_LABEL[pillar]} posts`}
                  value={pillarStyles[pillar] ?? DEFAULT_PILLAR_STYLE[pillar]}
                  disabled={update.isPending}
                  onChange={(e) => setPillarStyle(pillar, e.target.value as PostStyle)}
                  className="rounded-md border border-input bg-background px-2 py-1 text-sm"
                >
                  {POST_STYLES.map((st) => <option key={st} value={st}>{POST_STYLE_LABEL[st]}</option>)}
                </select>
              </label>
            ))}
          </div>
          {update.error && <p className="text-xs text-destructive">{update.error instanceof Error ? update.error.message : "Couldn't save."}</p>}
        </div>
      </CardContent>
    </Card>
  )
}
