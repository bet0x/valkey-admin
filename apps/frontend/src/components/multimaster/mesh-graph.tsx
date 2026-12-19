import { BookCopy, Plug, Server } from "lucide-react"
import { statusSeverity, type MeshEdge, type MeshMember, type MultimasterLink } from "@common/src/multimaster.ts"
import { Button } from "../ui/button"
import { StatusBadge } from "./mm-ui"
import { fmtNumber, linkTone, pairsOf, shortOrigin, type LinkTone } from "./mm-model"
import type { MeshView } from "@/state/valkey-features/multimaster/multimasterSelectors"
import { cn } from "@/lib/utils"

const STROKE: Record<LinkTone, string> = {
  up: "stroke-primary",
  syncing: "stroke-yellow-500",
  down: "stroke-destructive",
  none: "stroke-muted-foreground",
}

const LABEL: Record<LinkTone, string> = {
  up: "border-input bg-white dark:bg-tw-dark-primary text-muted-foreground",
  syncing: "border-yellow-500 bg-yellow-50 dark:bg-yellow-500/10 text-yellow-700 dark:text-yellow-400",
  down: "border-destructive bg-white dark:bg-tw-dark-primary text-destructive",
  none: "",
}

/** The text of one half of a line: apply lag and frames without ACK, or the state of a link that is down. */
const linkLabel = (link: MultimasterLink) =>
  link.up
    ? `${fmtNumber(link.replayLagMs ?? 0)} ms · ${fmtNumber(link.pendingFrames)}`
    : `${link.state} · ${fmtNumber(link.pendingFrames)} kept`

type Point = { x: number; y: number }

/** The circle of the members, in % of the box: smaller with read replicas, which sit outside it. */
const circleOf = (withReplicas: boolean) => (withReplicas ? { cy: 52, rx: 28, ry: 22 } : { cy: 50, rx: 36, ry: 34 })

/** Positions of the members on a circle, in % of the box. */
const layout = (count: number, withReplicas: boolean): Point[] => {
  const { cy, rx, ry } = circleOf(withReplicas)
  return Array.from({ length: count }, (_, i) => {
    if (count === 1) return { x: 50, y: withReplicas ? 35 : 50 }
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / count
    return { x: 50 + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) }
  })
}

/** The position of the `index`-th of `count` read replicas of a primary: out from the center, beyond the primary. */
const replicaPoint = (primary: Point, index: number, count: number): Point => {
  const dx = primary.x - 50
  const dy = primary.y - circleOf(true).cy
  const base = Math.abs(dx) < 1 && Math.abs(dy) < 1 ? Math.PI / 2 : Math.atan2(dy, dx)
  const angle = base + (index - (count - 1) / 2) * 0.5
  const x = primary.x + 16 * Math.cos(angle)
  const y = primary.y + 22 * Math.sin(angle)
  return { x: Math.min(90, Math.max(10, x)), y: Math.min(94, Math.max(6, y)) }
}

interface MeshGraphProps {
  view: MeshView
  /** The report keys of the current connection, drawn with a ring. */
  ownKeys: Set<string>
  /** The error of a connection to a member that does not report, by address. */
  memberErrors: Record<string, string | undefined>
  onConnect?: (address: string) => void
}

function MemberCard({ member, own, error, onConnect }: {
  member: MeshMember; own: boolean; error?: string; onConnect?: (address: string) => void
}) {
  const reporting = member.reportKey !== undefined
  if (member.kind === "replica") {
    return (
      <div
        className={cn(
          "min-w-32 px-2 py-1 rounded-md border bg-white dark:bg-tw-dark-primary text-center shadow-xs",
          reporting ? "border-input" : "border-dashed border-muted-foreground",
          own && "ring-2 ring-primary/60 border-primary",
        )}
        data-kind="replica"
        data-member={member.address ?? member.id}
      >
        <div className="flex items-center justify-center gap-1 font-mono text-xs font-semibold">
          <BookCopy size={12} />
          {member.address ?? "unknown address"}
        </div>
        <div className="text-[11px] text-muted-foreground">
          read replica{own ? " · this connection" : reporting ? "" : " · not connected"}
        </div>
      </div>
    )
  }
  const severity = member.status ? statusSeverity(member.status) : undefined
  return (
    <div
      className={cn(
        "min-w-40 px-3 py-2 rounded-md border-2 bg-white dark:bg-tw-dark-primary text-center shadow-xs",
        !reporting && "border-dashed border-muted-foreground",
        reporting && severity === "ok" && "border-primary",
        reporting && severity === "info" && "border-input",
        reporting && severity === "warning" && "border-yellow-500",
        reporting && severity === "critical" && "border-destructive",
        own && "ring-2 ring-primary/40",
      )}
      data-member={member.address ?? member.id}
    >
      <div className="flex items-center justify-center gap-1 font-mono text-sm font-semibold">
        <Server size={14} />
        {member.address ?? "unknown address"}
      </div>
      <div className="font-mono text-xs text-muted-foreground">{shortOrigin(member.originId)}</div>
      <div className="mt-1 flex justify-center">
        {reporting && member.status ? (
          <StatusBadge status={member.status} />
        ) : error ? (
          <span className="text-xs text-destructive">{error}</span>
        ) : (
          <div className="flex flex-col items-center gap-1">
            <span className="text-xs text-muted-foreground">not connected</span>
            {member.address && onConnect && (
              <Button className="h-7" onClick={() => onConnect(member.address!)} size="sm" variant="outline">
                <Plug size={12} /> Connect
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * The mesh as a graph: the members on a circle, one line for each pair with
 * links, one half for each direction. The read replicas sit beyond their
 * primary, joined by a thin dotted line.
 */
export function MeshGraph({ view, ownKeys, memberErrors, onConnect }: MeshGraphProps) {
  const members = [...view.members].sort((x, y) => (x.address ?? x.id).localeCompare(y.address ?? y.id))
  const withReplicas = view.replicas.some((r) => r.primaryId !== undefined && members.some((m) => m.id === r.primaryId))
  const points = layout(members.length, withReplicas)
  const at = new Map<string, Point>(members.map((m, i) => [m.id, points[i]]))
  const replicasOf = new Map<string, MeshMember[]>()
  for (const replica of view.replicas) {
    if (!replica.primaryId || !at.has(replica.primaryId)) continue
    replicasOf.set(replica.primaryId, [...(replicasOf.get(replica.primaryId) ?? []), replica])
  }
  const placedReplicas = [...replicasOf.entries()].flatMap(([primaryId, list]) =>
    list.map((replica, i) => ({ replica, primaryId, point: replicaPoint(at.get(primaryId)!, i, list.length) })))
  const pairs = pairsOf(view.mesh.edges).filter(({ a, b }) => at.has(a) && at.has(b))
  const isOwn = (m: MeshMember) => m.reportKey !== undefined && ownKeys.has(m.reportKey)
  return (
    <div className={cn("relative w-full", withReplicas ? "h-[600px]" : "h-[420px]")} data-testid="mesh-graph">
      <svg aria-hidden className="absolute inset-0 w-full h-full" preserveAspectRatio="none" viewBox="0 0 100 100">
        {placedReplicas.map(({ replica, primaryId, point }) => {
          const from = at.get(primaryId)!
          return (
            <line
              className="stroke-muted-foreground"
              data-tone="replica"
              key={`replica-${replica.id}`}
              strokeDasharray="1 3"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
              x1={from.x} x2={point.x} y1={from.y} y2={point.y}
            />
          )
        })}
        {pairs.map(({ a, b, ab, ba }) => {
          const pa = at.get(a)!
          const pb = at.get(b)!
          const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }
          const half = (from: typeof pa, edge: MeshEdge | undefined, key: string) => {
            const tone = linkTone(edge?.link)
            return (
              <line
                className={STROKE[tone]}
                data-tone={tone}
                key={key}
                strokeDasharray={tone === "down" || tone === "none" ? "4 3" : undefined}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                x1={from.x} x2={mid.x} y1={from.y} y2={mid.y}
              />
            )
          }
          return (
            <g key={`${a}-${b}`}>
              {half(pa, ab, "ab")}
              {half(pb, ba, "ba")}
            </g>
          )
        })}
      </svg>
      {pairs.flatMap(({ a, b, ab, ba }) => [[a, b, ab], [b, a, ba]] as const).map(([from, to, edge]) => {
        if (!edge) return null
        const pf = at.get(from)!
        const pt = at.get(to)!
        const tone = linkTone(edge.link)
        return (
          <span
            className={cn(
              "absolute -translate-x-1/2 -translate-y-1/2 px-2 rounded-full border text-[11px] font-mono whitespace-nowrap",
              LABEL[tone],
            )}
            key={`${from}-${to}`}
            style={{ left: `${pf.x + (pt.x - pf.x) * 0.3}%`, top: `${pf.y + (pt.y - pf.y) * 0.3}%` }}
          >
            {linkLabel(edge.link)}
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
            error={member.address ? memberErrors[member.address] : undefined}
            member={member}
            onConnect={onConnect}
            own={isOwn(member)}
          />
        </div>
      ))}
      {placedReplicas.map(({ replica, point }) => (
        <div
          className="absolute -translate-x-1/2 -translate-y-1/2"
          key={replica.id}
          style={{ left: `${point.x}%`, top: `${point.y}%` }}
        >
          <MemberCard member={replica} own={isOwn(replica)} />
        </div>
      ))}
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
        <svg aria-hidden height="4" width="22">
          <line className="stroke-muted-foreground" strokeDasharray="1 3" strokeWidth={2} x1="0" x2="22" y1="2" y2="2" />
        </svg>
        read replica
      </span>
      <span>Each half of a line is the link that the node next to it reports. Label: apply lag · frames without ACK.</span>
    </div>
  )
}
