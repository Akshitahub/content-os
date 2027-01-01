"use client"

import { useEffect, useRef } from "react"

/**
 * "Edit" on the "Is this your brand?" card opens the brand page's existing
 * colour (Brand look), font (Brand Brain) and logo editors -- through one
 * window event, so those cards keep their own state.
 */
const OPEN_BRAND_EDITORS = "brand-editors:open"

export function openBrandEditors(brandId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_BRAND_EDITORS, { detail: { brandId } }))
}

/** Runs `onOpen` when openBrandEditors is called for this brand (latest `onOpen` always). */
export function useOnOpenBrandEditors(brandId: string, onOpen: () => void): void {
  const handler = useRef(onOpen)
  useEffect(() => {
    handler.current = onOpen
  })
  useEffect(() => {
    const listen = (e: Event) => {
      if ((e as CustomEvent<{ brandId?: string }>).detail?.brandId === brandId) handler.current()
    }
    window.addEventListener(OPEN_BRAND_EDITORS, listen)
    return () => window.removeEventListener(OPEN_BRAND_EDITORS, listen)
  }, [brandId])
}
