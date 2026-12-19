import { useEffect, useState } from "react"

/** How the graph shows the traffic: dots, moving dashes, or still arrows. */
export type MotionStyle = "particles" | "flow" | "off"

export const MOTION_STYLES: { value: MotionStyle; label: string }[] = [
  { value: "particles", label: "Particles" },
  { value: "flow", label: "Flow" },
  { value: "off", label: "Off" },
]

const MOTION_KEY = "valkey-admin.multimaster.graph-motion"

const reducedMotionQuery = () =>
  typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : undefined

/**
 * The motion style of the graph, kept in local storage, and whether the
 * system asks for reduced motion (then the graph is still, whatever the style).
 */
export function useMotionStyle(): [MotionStyle, (style: MotionStyle) => void, boolean] {
  const [style, setStyle] = useState<MotionStyle>(() => {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(MOTION_KEY) : null
    return MOTION_STYLES.some((s) => s.value === saved) ? (saved as MotionStyle) : "particles"
  })
  const [reduced, setReduced] = useState(() => Boolean(reducedMotionQuery()?.matches))
  useEffect(() => {
    const query = reducedMotionQuery()
    const onChange = () => setReduced(Boolean(query?.matches))
    query?.addEventListener?.("change", onChange)
    return () => query?.removeEventListener?.("change", onChange)
  }, [])
  const choose = (next: MotionStyle) => {
    setStyle(next)
    localStorage.setItem(MOTION_KEY, next)
  }
  return [style, choose, reduced]
}
