import { POST_PILLARS, type PillarStyles } from "@/lib/design/pillar-styles"
import { POST_STYLES } from "@/lib/design/post-design-fields"
import { z } from "zod"
import { brandBrainSchema } from "@/lib/brand-brain-profile"

const brandBaseSchema = z.object({
  name: z.string().min(1, "Brand name is required").max(100).trim(),
  description: z.string().max(500).nullish(),
  niche: z.string().max(100).nullish(),
  target_audience: z.string().max(300).nullish(),
  tone_of_voice: z.string().max(200).nullish(),
  positioning: z.string().max(500).nullish(),
  brand_values: z.array(z.string().max(50)).max(10).optional().transform((v) => v ?? []),
  website_url: z.union([z.string().url("Please enter a valid URL"), z.literal(""), z.null()]).optional(),
  instagram_handle: z.string().max(50).nullish(),
  ai_persona: z.string().max(1000).nullish(),
  vibe: z.string().max(50).nullish(),
  posting_frequency: z.string().max(20).nullish(),
  target_platforms: z.array(z.string().max(30)).optional(),
  onboarding_type: z.string().max(50).nullish(),
  // Structured Brand Brain profile (060) -- normalized by parseBrandBrain.
  brand_brain: brandBrainSchema.optional(),
  // Brand logo options (068): shown on posts, and its corner.
  logo_on_posts: z.boolean().optional(),
  logo_position: z.enum(["auto", "top-left", "top-right", "bottom-left", "bottom-right"]).optional(),
  // Brand Kit (077): the logo's size.
  logo_size: z.enum(["small", "medium", "large"]).optional(),
  // Brand Kit (078): the post style for each content pillar.
  pillar_styles: z.record(z.enum(POST_PILLARS), z.enum(POST_STYLES)).optional(),
})

// The only things a new brand needs: its name, plus a website or an
// Instagram handle -- SocioPosts reads everything else from those.
export const createBrandSchema = brandBaseSchema.refine(
  (b) => !!(typeof b.website_url === "string" && b.website_url.trim()) || !!b.instagram_handle?.trim(),
  { message: "Add your website or Instagram handle -- we'll set up everything else from it.", path: ["website_url"] },
)
export const updateBrandSchema = brandBaseSchema.partial()

export type CreateBrandInput = {
  name: string
  description?: string | null
  niche?: string | null
  target_audience?: string | null
  tone_of_voice?: string | null
  positioning?: string | null
  brand_values: string[]
  website_url?: string | null
  instagram_handle?: string | null
  ai_persona?: string | null
}

export type UpdateBrandInput = Partial<CreateBrandInput> & {
  logo_on_posts?: boolean
  logo_position?: "auto" | "top-left" | "top-right" | "bottom-left" | "bottom-right"
  logo_size?: "small" | "medium" | "large"
  pillar_styles?: PillarStyles
}
