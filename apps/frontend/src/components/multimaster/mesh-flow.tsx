import { useEffect, useRef } from "react"
import type { Flow } from "./mm-model"

export type FlowTone = "up" | "syncing" | "hold" | "replica"

type Point = { x: number; y: number }

/**
 * One lane of moving particles, from `from` to `to` in % of the graph box.
 * `side` moves the lane off the line, to keep both directions apart.
 */
export interface FlowLane {
  key: string
  from: Point
  to: Point
  flow?: Flow
  tone: FlowTone
  side: -1 | 0 | 1
}

const TONES: FlowTone[] = ["up", "syncing", "hold", "replica"]

const TONE_CLASS: Record<FlowTone, string> = {
  up: "text-primary",
  syncing: "text-yellow-500",
  hold: "text-orange-500",
  replica: "text-muted-foreground",
}

/** Pixels between the line and a lane. */
const LANE_OFFSET = 5
/** The least time between two frames: about 30 frames per second. */
const FRAME_MS = 33

const prefersReducedMotion = () =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches

/** The ends of a lane in pixels, moved `side * LANE_OFFSET` to the left of its direction. */
const lanePixels = (lane: FlowLane, width: number, height: number, ratio: number) => {
  const x1 = (lane.from.x / 100) * width
  const y1 = (lane.from.y / 100) * height
  const x2 = (lane.to.x / 100) * width
  const y2 = (lane.to.y / 100) * height
  const length = Math.hypot(x2 - x1, y2 - y1) || 1
  const nx = (-(y2 - y1) / length) * lane.side * LANE_OFFSET * ratio
  const ny = ((x2 - x1) / length) * lane.side * LANE_OFFSET * ratio
  return { x1: x1 + nx, y1: y1 + ny, x2: x2 + nx, y2: y2 + ny }
}

/** A static arrowhead at 55% of a lane, for reduced motion. */
const drawArrow = (ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, size: number) => {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const x = x1 + (x2 - x1) * 0.55
  const y = y1 + (y2 - y1) * 0.55
  ctx.beginPath()
  ctx.moveTo(x + size * Math.cos(angle), y + size * Math.sin(angle))
  ctx.lineTo(x + size * Math.cos(angle + 2.5), y + size * Math.sin(angle + 2.5))
  ctx.lineTo(x + size * Math.cos(angle - 2.5), y + size * Math.sin(angle - 2.5))
  ctx.closePath()
  ctx.fill()
}

/**
 * The live traffic of the mesh graph: particles that move along each lane
 * from the sender to the receiver, more and faster with the rate. One canvas
 * and one animation frame loop for the whole graph, at most about 30 frames
 * per second; the loop stops while no lane moves and while the tab is hidden.
 * The speed of a lane eases to its new rate after each read, so the particles
 * do not jump. With prefers-reduced-motion, a static arrow on each lane that
 * moves frames, and no animation. The colours come from the theme classes.
 */
export function MeshFlow({ lanes }: { lanes: FlowLane[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const probesRef = useRef<HTMLDivElement>(null)
  const lanesRef = useRef(lanes)
  const kickRef = useRef<() => void>(() => {})

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx) return
    const phases = new Map<string, { phase: number; speed: number }>()
    const colors = {} as Record<FlowTone, string>
    let frameId: number | undefined
    let last = 0
    let drawn = 0
    let reduced = prefersReducedMotion()

    const readColors = () => {
      const probes = probesRef.current?.children
      TONES.forEach((tone, i) => {
        colors[tone] = probes?.[i] ? getComputedStyle(probes[i]).color : "gray"
      })
    }
    const resize = () => {
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(canvas.clientWidth * ratio)
      canvas.height = Math.round(canvas.clientHeight * ratio)
    }
    const drawStatic = () => {
      const ratio = window.devicePixelRatio || 1
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      for (const lane of lanesRef.current) {
        if (!lane.flow) continue
        const { x1, y1, x2, y2 } = lanePixels(lane, canvas.width, canvas.height, ratio)
        ctx.fillStyle = colors[lane.tone]
        drawArrow(ctx, x1, y1, x2, y2, 6 * ratio)
      }
    }
    const frame = (time: number) => {
      frameId = undefined
      const moving = lanesRef.current.filter((lane) => lane.flow)
      if (moving.length === 0 || document.visibilityState === "hidden") {
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        last = 0
        return
      }
      frameId = requestAnimationFrame(frame)
      if (time - last < FRAME_MS) return
      const dt = last === 0 ? 0 : Math.min(0.1, (time - last) / 1000)
      last = time
      if (++drawn % 60 === 0) readColors()
      const ratio = window.devicePixelRatio || 1
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      for (const key of phases.keys()) if (!moving.some((lane) => lane.key === key)) phases.delete(key)
      for (const lane of moving) {
        const flow = lane.flow!
        const state = phases.get(lane.key) ?? { phase: Math.random(), speed: flow.speed }
        state.speed += (flow.speed - state.speed) * Math.min(1, dt * 2)
        state.phase = (state.phase + state.speed * dt) % 1
        phases.set(lane.key, state)
        const { x1, y1, x2, y2 } = lanePixels(lane, canvas.width, canvas.height, ratio)
        ctx.fillStyle = colors[lane.tone]
        for (let i = 0; i < flow.particles; i++) {
          const at = (state.phase + i / flow.particles) % 1
          ctx.globalAlpha = Math.min(1, at * 8, (1 - at) * 8)
          ctx.beginPath()
          ctx.arc(x1 + (x2 - x1) * at, y1 + (y2 - y1) * at, 3 * ratio, 0, 2 * Math.PI)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    }
    const kick = () => {
      readColors()
      if (reduced) {
        drawStatic()
        return
      }
      if (frameId === undefined) frameId = requestAnimationFrame(frame)
    }
    const stop = () => {
      if (frameId !== undefined) cancelAnimationFrame(frameId)
      frameId = undefined
      last = 0
    }

    kickRef.current = kick
    resize()
    kick()
    const observer = new ResizeObserver(() => {
      resize()
      kick()
    })
    observer.observe(canvas)
    const motion = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : undefined
    const onMotion = () => {
      reduced = prefersReducedMotion()
      stop()
      kick()
    }
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : kick())
    motion?.addEventListener?.("change", onMotion)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      stop()
      kickRef.current = () => {}
      observer.disconnect()
      motion?.removeEventListener?.("change", onMotion)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [])

  useEffect(() => {
    lanesRef.current = lanes
    kickRef.current()
  }, [lanes])

  return (
    <>
      <canvas aria-hidden className="absolute inset-0 w-full h-full pointer-events-none" data-testid="mesh-flow" ref={canvasRef} />
      <div aria-hidden className="hidden" ref={probesRef}>
        {TONES.map((tone) => <span className={TONE_CLASS[tone]} key={tone} />)}
      </div>
    </>
  )
}
