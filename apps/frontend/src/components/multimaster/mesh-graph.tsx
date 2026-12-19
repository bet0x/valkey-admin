import { Plug, Server } from "lucide-react"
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
const linkLabel = (link: MultimasterLink, plainReplica: boolean) =>
  plainReplica
    ? `${link.state} · ${fmtNumber(link.replayLagMs ?? 0)} ms`
    : link.up
      ? `${fmtNumber(link.replayLagMs ?? 0)} ms · ${fmtNumber(link.pendingFrames)}`
      : `${link.state} · ${fmtNumber(link.pendingFrames)} kept`

/** Positions of the members on a circle, in % of the box. */
const layout = (count: number) => Array.from({ length: count }, (_, i) => {
  if (count === 1) return { x: 50, y: 50 }
  const angle = -Math.PI / 2 + (2 * Math.PI * i) / count
  return { x: 50 + 36 * Math.cos(angle), y: 50 + 34 * Math.sin(angle) }
})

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

/** The mesh as a graph: the members on a circle, one line for each pair with links, one half for each direction. */
export function MeshGraph({ view, ownKeys, memberErrors, onConnect }: MeshGraphProps) {
  const members = [...view.mesh.members].sort((x, y) => (x.address ?? x.id).localeCompare(y.address ?? y.id))
  const points = layout(members.length)
  const at = new Map(members.map((m, i) => [m.id, points[i]]))
  const statusOf = new Map(members.map((m) => [m.id, m.status]))
  const pairs = pairsOf(view.mesh.edges)
  return (
    <div className="relative w-full h-[420px]" data-testid="mesh-graph">
      <svg aria-hidden className="absolute inset-0 w-full h-full" preserveAspectRatio="none" viewBox="0 0 100 100">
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
            {linkLabel(edge.link, statusOf.get(from) === "disabled")}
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
            own={member.reportKey !== undefined && ownKeys.has(member.reportKey)}
          />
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
      <span>Each half of a line is the link that the node next to it reports. Label: apply lag · frames without ACK.</span>
    </div>
  )
}
