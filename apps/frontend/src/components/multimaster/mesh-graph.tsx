import { BookCopy, Plug, Server } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { linkStateText, statusSeverity, type MeshEdge, type MeshMember, type MultimasterLink } from "@common/src/multimaster.ts"
import { Button } from "../ui/button"
import { ButtonGroup } from "../ui/button-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip"
import { MeshFlow, type FlowLane } from "./mesh-flow"
import { MOTION_STYLES, useMotionStyle, type MotionStyle } from "./use-motion-style"
import { StatusBadge } from "./mm-ui"
import { LinkStateText } from "./link-state"
import {
  flowOf, fmtCompact, fmtNumber, fmtRate, fmtUsAsMs, laneRate, linkTone, pairsOf, rateWords, replicaRate, shortOrigin, weightOf,
  type LinkTone
} from "./mm-model"
import type { ConnectionReport, LinkState, MeshView } from "@/state/valkey-features/multimaster/multimasterSelectors"
import type { NodeTraffic } from "@/state/valkey-features/multimaster/multimasterSlice"
import { cn } from "@/lib/utils"

const STROKE: Record<LinkTone, string> = {
  up: "stroke-primary",
  syncing: "stroke-yellow-500",
  down: "stroke-destructive",
  none: "stroke-muted-foreground",
}

const LABEL_BASE = "absolute -translate-x-1/2 -translate-y-1/2 px-2 py-px rounded-full border text-[11px] font-mono whitespace-nowrap shadow-xs"

const LABEL: Record<LinkTone | "hold", string> = {
  up: "border-input bg-white dark:bg-tw-dark-primary text-muted-foreground",
  syncing: "border-yellow-500 bg-yellow-50 dark:bg-tw-dark-primary text-yellow-700 dark:text-yellow-400",
  down: "border-destructive bg-white dark:bg-tw-dark-primary text-destructive",
  none: "border-dashed border-muted-foreground bg-white dark:bg-tw-dark-primary text-muted-foreground",
  hold: "border-orange-500 bg-orange-50 dark:bg-tw-dark-primary text-orange-700 dark:text-orange-400",
}

const WARN_TEXT = "text-yellow-700 dark:text-yellow-400"

/** Below this width of the graph, the boxes are smaller. */
const COMPACT_WIDTH = 640
/** Below this width, the boxes show only the address and the status, and the rates are in the links table. */
const NARROW_WIDTH = 520

type Point = { x: number; y: number }
type Size = { w: number; h: number }

/** The circle of the members, in % of the box: smaller with read replicas, which sit outside it. */
const circleOf = (withReplicas: boolean) => (withReplicas ? { cy: 57, rx: 30, ry: 23 } : { cy: 50, rx: 34, ry: 32 })

/** Pixels from a primary to its read replicas. */
const REPLICA_DISTANCE = 185

/** Positions of the members on a circle, in % of the box. */
const layout = (count: number, withReplicas: boolean): Point[] => {
  const { cy, rx, ry } = circleOf(withReplicas)
  return Array.from({ length: count }, (_, i) => {
    if (count === 1) return { x: 50, y: withReplicas ? 35 : 50 }
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / count
    return { x: 50 + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) }
  })
}

/**
 * The position of the `index`-th of `count` read replicas of a primary:
 * `REPLICA_DISTANCE` px out from the center, beyond the primary.
 */
const replicaPoint = (primary: Point, index: number, count: number, size: Size): Point => {
  const dx = ((primary.x - 50) / 100) * size.w
  const dy = ((primary.y - circleOf(true).cy) / 100) * size.h
  const base = Math.abs(dx) < 1 && Math.abs(dy) < 1 ? Math.PI / 2 : Math.atan2(dy, dx)
  const angle = base + (index - (count - 1) / 2) * 0.6
  const x = primary.x + ((REPLICA_DISTANCE * Math.cos(angle)) / size.w) * 100
  const y = primary.y + ((REPLICA_DISTANCE * Math.sin(angle)) / size.h) * 100
  return { x: Math.min(90, Math.max(10, x)), y: Math.min(94, Math.max(7, y)) }
}

/** A box in px: its center and half sizes. */
type Rect = { x: number; y: number; hw: number; hh: number }

const overlap = (r: Rect, q: Rect, gap: number) => Math.abs(r.x - q.x) < r.hw + q.hw + gap && Math.abs(r.y - q.y) < r.hh + q.hh + gap

/** Whether the segment `p`-`q` (px) crosses the box `r` grown by `gap`, tested at 32 points. */
const crosses = (r: Rect, p: Point, q: Point, gap: number) => {
  for (let i = 0; i <= 32; i++) {
    const x = p.x + ((q.x - p.x) * i) / 32
    const y = p.y + ((q.y - p.y) * i) / 32
    if (Math.abs(x - r.x) < r.hw + gap && Math.abs(y - r.y) < r.hh + gap) return true
  }
  return false
}

/** The width in px of a label of `chars` characters. */
const labelWidth = (chars: number) => chars * 6.7 + 18

/**
 * Where a label of `chars` characters goes for the line `a`-`b` (in % of the
 * box of `size`): next to the line, at its middle first, then nearer one end,
 * on the side away from the center first. It must stay in the box, clear the
 * boxes and labels in `taken`, and clear the other lines in `lines`; it
 * always clears its own line, its lanes and its dots. The first place that
 * fits wins, else the first place.
 */
const placeLabel = (a: Point, b: Point, chars: number, size: Size, taken: Rect[], lines: [Point, Point][]): Rect => {
  const pa = { x: (a.x / 100) * size.w, y: (a.y / 100) * size.h }
  const pb = { x: (b.x / 100) * size.w, y: (b.y / 100) * size.h }
  const dx = pb.x - pa.x
  const dy = pb.y - pa.y
  const length = Math.hypot(dx, dy) || 1
  let nx = -dy / length
  let ny = dx / length
  const mx = (pa.x + pb.x) / 2 - size.w / 2
  const my = (pa.y + pb.y) / 2 - size.h / 2
  if (nx * mx + ny * my < 0 || (Math.abs(nx * mx + ny * my) < 1e-6 && ny > 0)) {
    nx = -nx
    ny = -ny
  }
  const hw = labelWidth(chars) / 2
  const hh = 10
  const away = Math.abs(nx) * hw + Math.abs(ny) * hh + 8
  const others = lines.map(([p, q]) => [
    { x: (p.x / 100) * size.w, y: (p.y / 100) * size.h }, { x: (q.x / 100) * size.w, y: (q.y / 100) * size.h },
  ] as const).filter(([p, q]) => !((p.x === pa.x && p.y === pa.y && q.x === pb.x && q.y === pb.y)
    || (p.x === pb.x && p.y === pb.y && q.x === pa.x && q.y === pa.y)))
  const candidates = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8].flatMap((t) => [1, -1].map((side): Rect => ({
    x: pa.x + dx * t + side * nx * away, y: pa.y + dy * t + side * ny * away, hw, hh,
  })))
  const fits = (c: Rect) => c.x - c.hw >= 0 && c.x + c.hw <= size.w && c.y - c.hh >= 0 && c.y + c.hh <= size.h
    && !taken.some((r) => overlap(c, r, 4)) && !others.some(([p, q]) => crosses(c, p, q, 3))
  return candidates.find(fits) ?? candidates[0]
}

/** The ops per second of a node over the last minute, as an area scaled to the window, with a floor of 20% of the top. */
function Sparkline({ ops }: { ops: NodeTraffic["ops"] }) {
  if (ops.length < 2) return <div className="h-[18px]" />
  const values = ops.map((o) => o.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = Math.max(max - min, max * 0.2, 1)
  const low = Math.max(0, (max + min) / 2 - span / 2)
  const first = ops[0].at
  const width = Math.max(1, ops[ops.length - 1].at - first)
  const line = ops.map((o) => `${(((o.at - first) / width) * 100).toFixed(2)},${(17 - ((o.value - low) / span) * 15).toFixed(2)}`).join(" ")
  return (
    <svg aria-hidden className="block w-full h-[18px]" data-testid="ops-sparkline" preserveAspectRatio="none" viewBox="0 0 100 18">
      <polygon className="fill-primary/15" points={`0,18 ${line} 100,18`} />
      <polyline className="stroke-primary" fill="none" points={line} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** Two rows of a box: the ops per second of the node, readable for screen readers, then its sparkline. */
function NodeOps({ traffic }: { traffic?: NodeTraffic }) {
  const now = traffic?.ops.at(-1)?.value
  if (now === undefined) return null
  return (
    <>
      <div className="font-mono text-[11px] text-muted-foreground leading-4" title={rateWords(now, "operations")}>
        {fmtRate(now, "ops/s")}
      </div>
      <div className="px-1"><Sparkline ops={traffic!.ops} /></div>
    </>
  )
}

interface MeshGraphProps {
  view: MeshView
  /** The report keys of the current connection, drawn with a ring. */
  ownKeys: Set<string>
  /** The error of a connection to a member that does not report, by address. */
  memberErrors: Record<string, string | undefined>
  /** Connect to the member at `address`, or open again its connection `connectionId`. */
  onConnect?: (address: string, connectionId?: string) => void
}

/** The link of Valkey Admin to a member that does not answer: its connection, its state, and the time of its last good read. */
interface CardLink {
  connectionId: string
  state: LinkState | "unreachable"
  since?: number
}

/**
 * The box of a node, in rows: name, origin id (members), ops per second,
 * sparkline, then the status, the reconnect state, or the Connect button.
 * The name is the address of the connection of the user to the node, else
 * the address that the peers give.
 */
function MemberCard({ member, name, link, own, error, onConnect, traffic, compact, narrow }: {
  member: MeshMember; name?: string; link?: CardLink; own: boolean; error?: string
  onConnect?: (address: string, connectionId?: string) => void; traffic?: NodeTraffic; compact: boolean; narrow: boolean
}) {
  const reporting = member.reportKey !== undefined && link === undefined
  const address = name ?? member.address ?? "unknown address"
  const canConnect = Boolean(member.address && onConnect) && (link === undefined || link.state === "closed" || link.state === "down")
  const connect = () => onConnect?.(member.address!, link?.connectionId)
  if (narrow) {
    return (
      <div
        className={cn(
          "flex flex-col items-center gap-0.5 w-24 px-1 py-1 rounded-md border bg-white dark:bg-tw-dark-primary shadow-xs",
          reporting ? (member.kind === "replica" ? "border-input" : "border-primary") : "border-dashed border-muted-foreground",
          link && link.state !== "closed" && "border-yellow-500",
          own && "ring-2 ring-primary/50",
        )}
        data-kind={member.kind === "replica" ? "replica" : undefined}
        data-member={name ?? member.address ?? member.id}
      >
        <span className="w-full truncate text-center font-mono text-[11px] font-semibold" title={address}>{address}</span>
        {link && !canConnect ? (
          <LinkStateText className="text-center text-[10px]" connectionId={link.connectionId} state={link.state} />
        ) : member.kind === "replica" ? (
          <span className="text-[10px] text-muted-foreground">read replica</span>
        ) : reporting && member.status ? (
          <StatusBadge status={member.status} />
        ) : canConnect ? (
          <Button className="h-6 px-2 text-[11px]" onClick={connect} size="sm" variant="outline">
            <Plug size={10} /> Connect
          </Button>
        ) : (
          <span className="text-[10px] text-muted-foreground">not connected</span>
        )}
      </div>
    )
  }
  if (member.kind === "replica") {
    return (
      <div
        className={cn(
          "flex flex-col gap-0.5 px-2 py-1 rounded-md border bg-white dark:bg-tw-dark-primary text-center shadow-xs",
          compact ? "w-32" : "w-40",
          reporting ? "border-input" : "border-dashed border-muted-foreground",
          link && link.state !== "closed" && "border-yellow-500",
          own && "ring-2 ring-primary/60 border-primary",
        )}
        data-kind="replica"
        data-member={name ?? member.address ?? member.id}
      >
        <div className="flex items-center justify-center gap-1 font-mono text-xs font-semibold min-w-0" title={address}>
          <BookCopy className="shrink-0" size={12} />
          <span className="truncate">{address}</span>
        </div>
        <div className="text-[11px] text-muted-foreground leading-4">
          read replica{own ? " · this connection" : reporting || link ? "" : " · not connected"}
        </div>
        {link && <LinkStateText connectionId={link.connectionId} since={link.since} state={link.state} />}
        <NodeOps traffic={traffic} />
      </div>
    )
  }
  const severity = member.status ? statusSeverity(member.status) : undefined
  return (
    <div
      className={cn(
        "flex flex-col gap-0.5 px-3 py-2 rounded-md border-2 bg-white dark:bg-tw-dark-primary text-center shadow-xs",
        compact ? "w-36 px-2" : "w-48",
        !reporting && "border-dashed border-muted-foreground",
        link && link.state !== "closed" && "border-yellow-500",
        reporting && severity === "ok" && "border-primary",
        reporting && severity === "info" && "border-input",
        reporting && severity === "warning" && "border-yellow-500",
        reporting && severity === "critical" && "border-destructive",
        own && "ring-2 ring-primary/40",
      )}
      data-member={name ?? member.address ?? member.id}
    >
      <div
        className={cn("flex items-center justify-center gap-1 font-mono font-semibold min-w-0", compact ? "text-xs" : "text-sm")}
        title={address}
      >
        <Server className="shrink-0" size={14} />
        <span className="truncate">{address}</span>
      </div>
      <div className="font-mono text-xs text-muted-foreground leading-4">{shortOrigin(member.originId)}</div>
      <NodeOps traffic={traffic} />
      <div className="mt-1 flex justify-center">
        {reporting && member.status ? (
          <StatusBadge status={member.status} />
        ) : link ? (
          <div className="flex flex-col items-center gap-1">
            <LinkStateText connectionId={link.connectionId} since={link.since} state={link.state} />
            {canConnect && (
              <Button className="h-7" onClick={connect} size="sm" variant="outline">
                <Plug size={12} /> Connect
              </Button>
            )}
          </div>
        ) : error ? (
          <span className="text-xs text-destructive">{error}</span>
        ) : (
          <div className="flex flex-col items-center gap-1">
            <span className="text-xs text-muted-foreground">not connected</span>
            {canConnect && (
              <Button className="h-7" onClick={connect} size="sm" variant="outline">
                <Plug size={12} /> Connect
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** One direction of a pair, for the label and its tooltip. */
interface Direction {
  from: string
  to: string
  link?: MultimasterLink
  perSec?: number
  held: boolean
}

/** The details of one direction, for the tooltip and screen readers. */
const directionWords = (d: Direction) => {
  if (!d.link) return `${d.from} → ${d.to}: no report (${d.from} is not connected)`
  const parts = [
    rateWords(d.perSec, "frames"),
    `link ${linkStateText(d.link)}`,
    `apply lag ${fmtNumber(d.link.replayLagMs ?? 0)} ms`,
    `${fmtNumber(d.link.pendingFrames)} frames without ACK`,
    `backlog ${fmtNumber(d.link.backlog)}`,
    `RTT ${fmtUsAsMs(d.link.clockRttUs)}`,
  ]
  if (d.held) parts.push("flow control holds its client writes")
  return `${d.from} → ${d.to}: ${parts.join(", ")}`
}

/**
 * The parts of the label of a pair: frames per second each way, the left
 * member first; the largest apply lag and the frames without ACK when they
 * are not 0; and `down`, `sync` or `hold` when a half is so. `chars` is the
 * length of the visible text.
 */
const pairParts = (forward: Direction, back: Direction) => {
  const tones = [forward.link, back.link].map((l) => linkTone(l))
  const tone: LinkTone | "hold" = tones.includes("down") ? "down" : tones.includes("syncing") ? "syncing"
    : forward.held || back.held ? "hold" : tones.includes("none") ? "none" : "up"
  const lag = Math.max(forward.link?.replayLagMs ?? 0, back.link?.replayLagMs ?? 0)
  const pending = (forward.link?.pendingFrames ?? 0) + (back.link?.pendingFrames ?? 0)
  const flag = tone === "down" ? "down" : tone === "syncing" ? "sync" : tone === "hold" ? "hold" : undefined
  const rates = `${fmtCompact(forward.perSec)} ⇄ ${fmtCompact(back.perSec)} f/s`
  const text = [flag, rates, lag > 0 ? `${fmtNumber(lag)} ms` : undefined, pending > 0 ? `${fmtNumber(pending)} pending` : undefined]
    .filter(Boolean).join(" · ")
  return { tone, flag, rates, lag, pending, chars: text.length }
}

/**
 * The one label of a pair (see `pairParts`), the lag and the frames without
 * ACK in the warning colour. The details of each direction show on hover and
 * focus, and screen readers read them.
 */
function PairLabel({ forward, back, place }: { forward: Direction; back: Direction; place: Rect }) {
  const { tone, flag, rates, lag, pending } = pairParts(forward, back)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(LABEL_BASE, LABEL[tone], "cursor-default")}
          data-testid="link-label"
          style={{ left: place.x, top: place.y }}
          tabIndex={0}
        >
          {flag && <span className="font-semibold">{flag} · </span>}
          {rates}
          {lag > 0 && <span className={WARN_TEXT}> · {fmtNumber(lag)} ms</span>}
          {pending > 0 && <span className={WARN_TEXT}> · {fmtNumber(pending)} pending</span>}
          <span className="sr-only">. {directionWords(forward)}. {directionWords(back)}.</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="font-mono text-left">
        <div>{directionWords(forward)}</div>
        <div>{directionWords(back)}</div>
      </TooltipContent>
    </Tooltip>
  )
}

/** The traffic style switch of the graph; still, with a note, when the system asks for reduced motion. */
function MotionSwitch({ style, onChange, reduced }: { style: MotionStyle; onChange: (s: MotionStyle) => void; reduced: boolean }) {
  return (
    <div className="flex items-center justify-end gap-2 mb-2 text-xs text-muted-foreground" data-testid="motion-switch">
      <span>{reduced ? "Traffic: still (the system asks for reduced motion)" : "Traffic"}</span>
      {!reduced && <ButtonGroup onChange={(v) => onChange(v as MotionStyle)} options={MOTION_STYLES} value={style} />}
    </div>
  )
}

/**
 * The mesh as a graph: the members on a circle, one line for each pair with
 * links, one half for each direction. The read replicas sit beyond their
 * primary, joined by a thin dotted line. The traffic moves along each line
 * from the sender to the receiver (`MeshFlow`), one lane for each direction;
 * a higher rate gives more dots and a thicker half. One label for each line
 * gives the rates in text.
 */
export function MeshGraph({ view, ownKeys, memberErrors, onConnect }: MeshGraphProps) {
  const [style, setStyle, reduced] = useMotionStyle()
  const boxRef = useRef<HTMLDivElement>(null)
  const members = [...view.members].sort((x, y) => (x.address ?? x.id).localeCompare(y.address ?? y.id))
  const withReplicas = view.replicas.some((r) => r.primaryId !== undefined && members.some((m) => m.id === r.primaryId))
  const height = withReplicas ? 720 : 460
  const [size, setSize] = useState<Size>({ w: 1000, h: height })
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const observer = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  const compact = size.w < COMPACT_WIDTH
  const narrow = size.w < NARROW_WIDTH
  const points = layout(members.length, withReplicas)
  const at = new Map<string, Point>(members.map((m, i) => [m.id, points[i]]))
  const replicasOf = new Map<string, MeshMember[]>()
  for (const replica of view.replicas) {
    if (!replica.primaryId || !at.has(replica.primaryId)) continue
    replicasOf.set(replica.primaryId, [...(replicasOf.get(replica.primaryId) ?? []), replica])
  }
  const placedReplicas = [...replicasOf.entries()].flatMap(([primaryId, list]) =>
    list.map((replica, i) => ({ replica, primaryId, point: replicaPoint(at.get(primaryId)!, i, list.length, size) })))
  const pairs = pairsOf(view.mesh.edges)
    .filter(({ a, b }) => at.has(a) && at.has(b))
    .map((pair) => (at.get(pair.a)!.x <= at.get(pair.b)!.x ? pair : { a: pair.b, b: pair.a, ab: pair.ba, ba: pair.ab }))
  const isOwn = (m: MeshMember) => m.reportKey !== undefined && ownKeys.has(m.reportKey)
  const reportByKey = new Map(view.reports.map((r) => [r.key, r]))
  const reportOf = (id: string): ConnectionReport | undefined => {
    const member = view.mesh.members.find((m) => m.id === id)
    return member?.reportKey !== undefined ? reportByKey.get(member.reportKey) : undefined
  }
  const displayOf = (member: MeshMember | undefined) => {
    if (!member) return undefined
    const report = member.reportKey !== undefined ? reportByKey.get(member.reportKey) : undefined
    return report?.address ?? view.connectionOf[member.id]?.address ?? member.address
  }
  const linkOf = (member: MeshMember): CardLink | undefined => {
    const report = member.reportKey !== undefined ? reportByKey.get(member.reportKey) : undefined
    if (report?.stale) return { connectionId: report.connectionId, state: report.linkState ?? "unreachable", since: report.staleSince }
    if (report) return undefined
    const connection = view.connectionOf[member.id]
    if (!connection || connection.linkState === "connected") return undefined
    return { connectionId: connection.connectionId, state: connection.linkState }
  }
  const nameOf = (id: string) => displayOf(view.mesh.members.find((m) => m.id === id)) ?? id
  const direction = (from: string, to: string, edge: MeshEdge | undefined, back: MeshEdge | undefined): Direction => {
    const sender = reportOf(from)
    return {
      from: nameOf(from),
      to: nameOf(to),
      link: edge?.link,
      perSec: laneRate(sender, edge, reportOf(to), back),
      held: Boolean(sender?.node.flow.holding),
    }
  }
  const laneOf = (key: string, from: Point, to: Point, d: Direction): FlowLane => {
    const tone = linkTone(d.link)
    const moving = tone === "up" || tone === "syncing" || (tone === "none" && d.perSec !== undefined)
    const flow = moving ? flowOf(d.perSec, "frames", d.held) : undefined
    return { key, from, to, flow, tone: d.held ? "hold" : tone === "syncing" ? "syncing" : "up" }
  }
  const pairViews = pairs.map(({ a, b, ab, ba }) => ({ a, b, ab, ba, forward: direction(a, b, ab, ba), back: direction(b, a, ba, ab) }))
  const replicaViews = placedReplicas.map(({ replica, primaryId, point }) => {
    const perSec = replicaRate(reportOf(primaryId), replica, replica.reportKey ? reportByKey.get(replica.reportKey) : undefined)
    return { replica, primaryId, point, perSec }
  })
  const lanes: FlowLane[] = [
    ...pairViews.flatMap(({ a, b, forward, back }) => [
      laneOf(`${a}>${b}`, at.get(a)!, at.get(b)!, forward),
      laneOf(`${b}>${a}`, at.get(b)!, at.get(a)!, back),
    ]),
    ...replicaViews.map(({ replica, primaryId, point, perSec }): FlowLane =>
      ({ key: `${primaryId}>${replica.id}`, from: at.get(primaryId)!, to: point, flow: flowOf(perSec, "bytes"), tone: "up" })),
  ]
  const pxOf = (p: Point) => ({ x: (p.x / 100) * size.w, y: (p.y / 100) * size.h })
  const taken: Rect[] = [
    ...members.map((m, i) => ({ ...pxOf(points[i]), hw: compact ? 72 : 96, hh: m.reportKey === undefined ? 70 : 64 })),
    ...replicaViews.map(({ point }) => ({ ...pxOf(point), hw: compact ? 64 : 80, hh: 42 })),
  ]
  const lines: [Point, Point][] = [
    ...pairViews.map(({ a, b }): [Point, Point] => [at.get(a)!, at.get(b)!]),
    ...replicaViews.map(({ primaryId, point }): [Point, Point] => [at.get(primaryId)!, point]),
  ]
  const pairPlaces = pairViews.map(({ forward, back }, i) => {
    const place = placeLabel(lines[i][0], lines[i][1], pairParts(forward, back).chars, size, taken, lines)
    taken.push(place)
    return place
  })
  const replicaPlaces = replicaViews.map(({ perSec }, i) => {
    if (perSec === undefined) return undefined
    const line = lines[pairViews.length + i]
    const place = placeLabel(line[0], line[1], fmtRate(perSec, "B/s").length, size, taken, lines)
    taken.push(place)
    return place
  })
  return (
    <div>
      <MotionSwitch onChange={setStyle} reduced={reduced} style={style} />
      {narrow && (
        <p className="mb-2 text-xs text-muted-foreground" data-testid="narrow-note">
          The screen is narrow: the rates of each link are in the links table (Frames/s).
        </p>
      )}
      <div className="relative w-full" data-testid="mesh-graph" ref={boxRef} style={{ height }}>
        <svg aria-hidden className="absolute inset-0 w-full h-full" preserveAspectRatio="none" viewBox="0 0 100 100">
          {replicaViews.map(({ replica, primaryId, point, perSec }) => {
            const from = at.get(primaryId)!
            return (
              <line
                className="stroke-muted-foreground"
                data-tone="replica"
                key={`replica-${replica.id}`}
                strokeDasharray="1 3"
                strokeWidth={weightOf(perSec, "bytes") - 0.5}
                vectorEffect="non-scaling-stroke"
                x1={from.x} x2={point.x} y1={from.y} y2={point.y}
              />
            )
          })}
          {pairViews.map(({ a, b, ab, ba, forward, back }) => {
            const pa = at.get(a)!
            const pb = at.get(b)!
            const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }
            const half = (from: Point, edge: MeshEdge | undefined, d: Direction, key: string) => {
              const tone = linkTone(edge?.link)
              return (
                <line
                  className={STROKE[tone]}
                  data-tone={tone}
                  key={key}
                  strokeDasharray={tone === "down" || tone === "none" ? "4 3" : undefined}
                  strokeWidth={tone === "up" || tone === "syncing" ? weightOf(d.perSec) : 2}
                  vectorEffect="non-scaling-stroke"
                  x1={from.x} x2={mid.x} y1={from.y} y2={mid.y}
                />
              )
            }
            return (
              <g key={`${a}-${b}`}>
                {half(pa, ab, forward, "ab")}
                {half(pb, ba, back, "ba")}
              </g>
            )
          })}
        </svg>
        <MeshFlow lanes={lanes} style={reduced ? "off" : style} />
        {!narrow && pairViews.map(({ a, b, forward, back }, i) => (
          <PairLabel back={back} forward={forward} key={`${a}-${b}`} place={pairPlaces[i]} />
        ))}
        {replicaViews.map(({ replica, primaryId, perSec }, i) => {
          const place = replicaPlaces[i]
          if (narrow || perSec === undefined || !place) return null
          const text = fmtRate(perSec, "B/s")
          return (
            <span
              className={cn(LABEL_BASE, LABEL.up)}
              data-testid="replica-rate"
              key={`rate-${replica.id}`}
              style={{ left: place.x, top: place.y }}
              title={`${nameOf(primaryId)} sends ${rateWords(perSec, "bytes")} to its read replica ${replica.address ?? replica.id}`}
            >
              {text}
              <span className="sr-only">: {nameOf(primaryId)} sends {rateWords(perSec, "bytes")} to its read replica</span>
            </span>
          )
        })}
        {members.map((member, i) => (
          <div
            className="absolute -translate-x-1/2 -translate-y-1/2"
            key={member.id}
            style={{ left: `${points[i].x}%`, top: `${points[i].y}%` }}
          >
            <MemberCard
              compact={compact}
              error={member.address ? memberErrors[member.address] : undefined}
              link={linkOf(member)}
              member={member}
              name={displayOf(member)}
              narrow={narrow}
              onConnect={onConnect}
              own={isOwn(member)}
              traffic={reportOf(member.id)?.traffic}
            />
          </div>
        ))}
        {replicaViews.map(({ replica, point }) => (
          <div
            className="absolute -translate-x-1/2 -translate-y-1/2"
            key={replica.id}
            style={{ left: `${point.x}%`, top: `${point.y}%` }}
          >
            <MemberCard
              compact={compact}
              link={linkOf(replica)}
              member={replica}
              name={displayOf(replica)}
              narrow={narrow}
              own={isOwn(replica)}
              traffic={reportOf(replica.id)?.traffic}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

/** The legend of the graph. */
export function MeshLegend() {
  const item = (tone: LinkTone, text: string) => (
    <span className="inline-flex items-center gap-1">
      <svg aria-hidden height="4" width="22">
        <line
          className={STROKE[tone]}
          strokeDasharray={tone === "down" || tone === "none" ? "4 3" : undefined}
          strokeWidth={3}
          x1="0" x2="22" y1="2" y2="2"
        />
      </svg>
      {text}
    </span>
  )
  return (
    <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
      {item("up", "link up")}
      {item("syncing", "full sync / repair")}
      {item("down", "link down")}
      {item("none", "no report (node not connected)")}
      <span className="inline-flex items-center gap-1">
        <svg aria-hidden height="6" width="22">
          <line className="stroke-orange-500" strokeWidth={3} x1="0" x2="22" y1="3" y2="3" />
        </svg>
        flow hold (writes wait)
      </span>
      <span className="inline-flex items-center gap-1">
        <svg aria-hidden height="4" width="22">
          <line className="stroke-muted-foreground" strokeDasharray="1 3" strokeWidth={2} x1="0" x2="22" y1="2" y2="2" />
        </svg>
        read replica
      </span>
      <span>
        Each half of a line is the link that the node next to it reports. The traffic moves from the sender to the
        receiver: more dots and a thicker line, more frames per second. Label: frames per second each way (the left
        node first), then the apply lag and the frames without ACK when they are not 0. Hover or focus a label for details.
      </span>
    </div>
  )
}
