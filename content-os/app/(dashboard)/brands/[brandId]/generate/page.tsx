"use client"

import { Suspense, useEffect, useRef } from "react"
import { useParams, useSearchParams } from "next/navigation"
import { Sparkles } from "lucide-react"
import { GenerationPanel } from "@/components/generate/GenerationPanel"
import { useProducts } from "@/hooks/useProducts"
import { useBrand } from "@/hooks/useBrand"
import { useBrandStore } from "@/stores/brandStore"
import { useGenerationStore } from "@/stores/generationStore"
import { FESTIVAL_CATALOG, getOccasionTopic } from "@/lib/occasions/festival-catalog"

function GenerateContent() {
  const params = useParams()
  const brandId = params.brandId as string
  const searchParams = useSearchParams()

  const { data: brand, isLoading: brandLoading } = useBrand(brandId)
  const { data: products = [], isLoading: productsLoading } = useProducts(brandId)
  const { setActiveBrand } = useBrandStore()
  const { setOccasionContext, setContentAdditionalContext, setPendingTopic } = useGenerationStore()

  useEffect(() => {
    if (brand) setActiveBrand(brand)
  }, [brand, setActiveBrand])

  const occasionId = searchParams.get("occasion")
  const brandNiche = brand?.niche ?? null
  // "occasionId:brandId" the topic was last set for, so a brand refetch
  // never overwrites what the user has typed since.
  const appliedOccasionRef = useRef<string | null>(null)

  useEffect(() => {
    if (!occasionId) {
      appliedOccasionRef.current = null
      setOccasionContext(null)
      return
    }
    const occasion = FESTIVAL_CATALOG.find((o) => o.id === occasionId)
    if (!occasion?.topic) {
      setOccasionContext(null)
      return
    }
    // The brand's niche picks the topic, so wait for it (a failed load
    // falls back to the general topic).
    if (brandLoading) return
    const key = `${occasion.id}:${brandId}`
    if (appliedOccasionRef.current === key) return
    appliedOccasionRef.current = key

    // The customer-facing topic, never suggestedAngle (advice to the owner).
    const topic = getOccasionTopic(occasion, brandNiche) ?? occasion.topic
    setOccasionContext({ id: occasion.id, name: occasion.name, angle: topic })
    setContentAdditionalContext(topic)
    setPendingTopic(topic)
  }, [occasionId, brandId, brandNiche, brandLoading, setOccasionContext, setContentAdditionalContext, setPendingTopic])

  // Generators read pendingTopic when they mount: hold them back until the
  // occasion topic is set.
  const waitingForOccasion = !!occasionId && brandLoading

  return (
    <>
      {productsLoading || waitingForOccasion ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="h-64 animate-pulse rounded-lg bg-secondary" />
          <div className="h-64 animate-pulse rounded-lg bg-secondary" />
        </div>
      ) : (
        <GenerationPanel brandId={brandId} products={products} />
      )}
    </>
  )
}

export default function GeneratePage() {
  return (
    <div className="px-4 py-6 md:p-8">
      <div className="mb-8">
        <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight">
          <Sparkles className="h-7 w-7 text-primary" />
          Create content
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Generate scroll-stopping content in your brand voice.
        </p>
      </div>

      <Suspense
        fallback={
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="h-64 animate-pulse rounded-lg bg-secondary" />
            <div className="h-64 animate-pulse rounded-lg bg-secondary" />
          </div>
        }
      >
        <GenerateContent />
      </Suspense>
    </div>
  )
}
