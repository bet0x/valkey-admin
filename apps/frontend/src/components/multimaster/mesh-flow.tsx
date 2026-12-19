import { useEffect, useRef } from "react"
import type { Flow } from "./mm-model"
import type { MotionStyle } from "./use-motion-style"

export type FlowTone = "up" | "syncing" | "hold"

type Point = { x: number; y: number }

/**
 * One lane of traffic, from `from` to `to` in % of the graph box. The lane
 * sits `LANE_OFFSET` px to the left of its direction, so the two directions
 * of a line do not meet.
 */
export interface FlowLane {
  key: string
  from: Point
  to: Point
  flow?: Flow
  tone: FlowTone
}

const TONES: FlowTone[] = ["up", "syncing", "hold"]

const TONE_CLASS: Record<FlowTone, string> = {
  up: "text-primary",
  syncing: "text-yellow-500",
  hold: "text-orange-500",
}

/** Pixels between the line and a lane. */
const LANE_OFFSET = 3.5
/** The least time between two frames: about 30 frames per second. */
const FRAME_MS = 33

/** A stable start of the particles of a lane, from its key, so two lanes do not move in step. */
const seedOf = (key: string) => {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 997
  return h / 997
}

/** The ends of a lane in canvas pixels, moved `LANE_OFFSET` to the left of its direction. */
const lanePixels = (lane: FlowLane, width: number, height: number, ratio: number) => {
  const x1 = (lane.from.x / 100) * width
  const y1 = (lane.from.y / 100) * height
  const x2 = (lane.to.x / 100) * width
  const y2 = (lane.to.y / 100) * height
  const length = Math.hypot(x2 - x1, y2 - y1) || 1
  const nx = (-(y2 - y1) / length) * LANE_OFFSET * ratio
  const ny = ((x2 - x1) / length) * LANE_OFFSET * ratio
  return { x1: x1 + nx, y1: y1 + ny, x2: x2 + nx, y2: y2 + ny, length }
}

/** A still arrowhead at 40% of a lane, for the Off style and reduced motion. */
const drawArrow = (ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, size: number) => {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const x = x1 + (x2 - x1) * 0.4
  const y = y1 + (y2 - y1) * 0.4
  ctx.beginPath()
  ctx.moveTo(x + size * Math.cos(angle), y + size * Math.sin(angle))
  ctx.lineTo(x + size * Math.cos(angle + 2.5), y + size * Math.sin(angle + 2.5))
  ctx.lineTo(x + size * Math.cos(angle - 2.5), y + size * Math.sin(angle - 2.5))
  ctx.closePath()
  ctx.fill()
}

/**
 * The live traffic of the mesh graph on one canvas. Each lane moves from the
 * sender to the receiver at one slow speed; the rate shows as the number of
 * particles (or dashes) and in the labels. The positions come from the clock,
 * not from the reads, so a new read does not move them. Particles: dots.
 * Flow: dashes that move along the lane. Off, and reduced motion: a still
 * arrow on each lane that moves frames. The loop runs at most about 30 frames
 * per second, and stops with no moving lane, with a still style and while the
 * tab is hidden. The colours come from the theme classes.
 */
export function MeshFlow({ lanes, style }: { lanes: FlowLane[]; style: MotionStyle }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const probesRef = useRef<HTMLDivElement>(null)
  const lanesRef = useRef(lanes)
  const styleRef = useRef(style)
  const kickRef = useRef<() => void>(() => {})

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx) return
    const colors = {} as Record<FlowTone, string>
    let frameId: number | undefined
    let last = 0
    let drawn = 0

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
    const draw = (seconds: number) => {
      const ratio = window.devicePixelRatio || 1
      const mode = styleRef.current
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      for (const lane of lanesRef.current) {
        const flow = lane.flow
        if (!flow) continue
        const { x1, y1, x2, y2, length } = lanePixels(lane, canvas.width, canvas.height, ratio)
        ctx.fillStyle = colors[lane.tone]
        ctx.strokeStyle = colors[lane.tone]
        if (mode === "off") {
          drawArrow(ctx, x1, y1, x2, y2, 6 * ratio)
          continue
        }
        const travelled = (seconds * flow.speed * ratio) / length + seedOf(lane.key)
        if (mode === "flow") {
          const period = length / flow.particles
          ctx.globalAlpha = 0.8
          ctx.lineWidth = 2 * ratio
          ctx.setLineDash([Math.min(18 * ratio, period / 2), period - Math.min(18 * ratio, period / 2)])
          ctx.lineDashOffset = -(travelled % 1) * length
          ctx.beginPath()
          ctx.moveTo(x1, y1)
          ctx.lineTo(x2, y2)
          ctx.stroke()
          ctx.setLineDash([])
          continue
        }
        for (let i = 0; i < flow.particles; i++) {
          const at = (travelled + i / flow.particles) % 1
          ctx.globalAlpha = Math.min(1, at * 10, (1 - at) * 10)
          ctx.beginPath()
          ctx.arc(x1 + (x2 - x1) * at, y1 + (y2 - y1) * at, 2.5 * ratio, 0, 2 * Math.PI)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    }
    const frame = (time: number) => {
      frameId = undefined
      if (styleRef.current === "off" || document.visibilityState === "hidden" || !lanesRef.current.some((l) => l.flow)) {
        draw(time / 1000)
        return
      }
      frameId = requestAnimationFrame(frame)
      if (time - last < FRAME_MS) return
      last = time
      if (++drawn % 60 === 0) readColors()
      draw(time / 1000)
    }
    const kick = () => {
      readColors()
      if (styleRef.current === "off") {
        draw(performance.now() / 1000)
        return
      }
      if (frameId === undefined) frameId = requestAnimationFrame(frame)
    }
    const stop = () => {
      if (frameId !== undefined) cancelAnimationFrame(frameId)
      frameId = undefined
    }

    kickRef.current = kick
    resize()
    kick()
    const observer = new ResizeObserver(() => {
      resize()
      kick()
    })
    observer.observe(canvas)
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : kick())
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      stop()
      kickRef.current = () => {}
      observer.disconnect()
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [])

  useEffect(() => {
    lanesRef.current = lanes
    styleRef.current = style
    kickRef.current()
  }, [lanes, style])

  return (
    <>
      <canvas
        aria-hidden
        className="absolute inset-0 w-full h-full pointer-events-none"
        data-style={style}
        data-testid="mesh-flow"
        ref={canvasRef}
      />
      <div aria-hidden className="hidden" ref={probesRef}>
        {TONES.map((tone) => <span className={TONE_CLASS[tone]} key={tone} />)}
      </div>
    </>
  )
}
