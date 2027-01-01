"use client"

import { useQuery } from "@tanstack/react-query"
import { isApiError } from "@/types/api"
import { readJsonResponse } from "@/lib/utils/read-json-response"
import type { BrandRow } from "@/types/database"

/**
 * The Brand Kit sample posts (api/v1/brands/[brandId]/kit-preview): drawn by
 * the real post renderer, nothing generated or charged. Shared by the Brand
 * Kit card and the "Is this your brand?" card -- one key, so one render.
 */
export type KitPreview = { posts: { label: string; image_url: string }[]; has_photo: boolean }

export function useKitPreview(brandId: string, brand: BrandRow | null | undefined) {
  // Everything the posts are drawn from: a change in any of it redraws the preview.
  const kitKey = brand
    ? JSON.stringify([brand.logo_url, brand.logo_variant_url, brand.logo_position, brand.logo_size, brand.logo_on_posts, brand.primary_color, brand.color_palette, brand.vibe, brand.brand_brain])
    : null
  return useQuery({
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
}
