"use client"

import { useState } from "react"
import { Move } from "lucide-react"
import { clampTextOffset, type PostDesign } from "@/lib/design/post-design-fields"

/** Designs whose words can be dragged: the two cards draw their own fixed layout. */
export function canDragPostText(design: PostDesign | null | undefined): boolean {
  return !!design && design.template !== "notes_app" && !(design.template === "before_after" && design.panels)
}

/**
 * The rendered post with drag-to-move text. The post is drawn on the server,
 * so a drag shows a guide while you move and, on release, adds the move to
 * design.text_offset (fractions of the canvas); the preview re-renders with
 * the words there. The server keeps them on the post however far you drag.
 */
export function DraggablePostImage({ src, alt, dimmed, design, onChange }: {
  src: string
  alt: string
  dimmed: boolean
  design: PostDesign
  onChange: (design: PostDesign) => void
}) {
  // The press point relative to the image (bx, by) and its size, taken at press time.
  const [drag, setDrag] = useState<{ x0: number; y0: number; dx: number; dy: number; bx: number; by: number; w: number; h: number } | null>(null)

  const finish = () => {
    if (drag && drag.w > 0 && drag.h > 0 && Math.abs(drag.dx) + Math.abs(drag.dy) > 4) {
      const cur = design.text_offset ?? { x: 0, y: 0 }
      onChange({ ...design, text_offset: clampTextOffset({ x: cur.x + drag.dx / drag.w, y: cur.y + drag.dy / drag.h }) })
    }
    setDrag(null)
  }

  return (
    <div
      className="relative w-full touch-none select-none"
      style={{ cursor: drag ? "grabbing" : "grab" }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        const box = e.currentTarget.getBoundingClientRect()
        setDrag({ x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, bx: e.clientX - box.left, by: e.clientY - box.top, w: box.width, h: box.height })
      }}
      onPointerMove={(e) => { if (drag) setDrag({ ...drag, dx: e.clientX - drag.x0, dy: e.clientY - drag.y0 }) }}
      onPointerUp={finish}
      onPointerCancel={() => setDrag(null)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} draggable={false} className={`w-full object-contain ${dimmed ? "opacity-80" : ""}`} />
      {drag && (Math.abs(drag.dx) + Math.abs(drag.dy) > 4) ? (
        <>
          <div className="pointer-events-none absolute inset-0 bg-black/10" />
          {/* Where the move ends: an arrow from the press point to the pointer. */}
          <svg className="pointer-events-none absolute inset-0 h-full w-full">
            <line x1={drag.bx} y1={drag.by} x2={drag.bx + drag.dx} y2={drag.by + drag.dy} stroke="white" strokeWidth={3} strokeDasharray="8 6" />
            <circle cx={drag.bx + drag.dx} cy={drag.by + drag.dy} r={9} fill="#7c3aed" stroke="white" strokeWidth={3} />
          </svg>
          <span className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-gray-900/85 px-3 py-1 text-xs font-medium text-white">
            Release to move the text here
          </span>
        </>
      ) : (
        <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-gray-900/70 px-2.5 py-1 text-[11px] font-medium text-white">
          <Move className="h-3 w-3" /> Drag to move the text
        </span>
      )}
    </div>
  )
}
