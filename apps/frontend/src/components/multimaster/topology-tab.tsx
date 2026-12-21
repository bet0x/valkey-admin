import { useState } from "react"
import { linkStateText } from "@common/src/multimaster.ts"
import { StatCard } from "../ui/stat-card"
import { SectionHeader } from "../ui/section-header"
import { TooltipIcon } from "../ui/tooltip-icon"
import { Button } from "../ui/button"
import { MeshGraph, MeshLegend } from "./mesh-graph"
import { DataTable, SeverityBadge, StatusBadge, Td, Th, Tr } from "./mm-ui"
import {
  GRAPH_MAX_MEMBERS, displayAddresses, fmtIoSeconds, fmtMs, fmtNumber, fmtSeconds, fmtUsAsMs, linkRows, linkTone, readReplicaRows, shortOrigin,
  topologySummary
} from "./mm-model"
import type { MeshView } from "@/state/valkey-features/multimaster/multimasterSelectors"

const FRAMES_TOOLTIP = "Frames per second on the link of the From node, between two reads: in, the frames that it gets "
  + "(replay_rx_frames; — on an older server that counts only some of them); out, the frames that it sends (replay_tx_frames)."
const LAST_IO_TOOLTIP = "last_io_seconds_ago: seconds since the last I/O on the link; on a link that is not up, since the last input. "
  + "never: no input yet."
const PENDING_TOOLTIP = "replay_pending_frames: frames sent that wait for an ACK, of rreplay-pending-max-entries. "
  + "At the cap the node drops frames and repairs them with a sync."

/** Frames without ACK of a link, with a bar against `rreplay-pending-max-entries`. */
function PendingCell({ value, cap }: { value: number; cap?: number }) {
  const share = cap ? Math.min(1, value / cap) : 0
  return (
    <div className="inline-flex flex-col items-end gap-0.5 min-w-24">
      <span className="tabular-nums font-semibold">
        {fmtNumber(value)}
        {cap ? <span className="font-normal text-muted-foreground"> / {fmtNumber(cap)}</span> : null}
      </span>
      {cap ? (
        <div aria-label={`${Math.round(share * 100)}% of the queue cap`} className="h-1 w-24 rounded bg-muted" role="meter">
          <div
            className={share >= 1 ? "h-1 rounded bg-destructive" : share > 0.5 ? "h-1 rounded bg-yellow-500" : "h-1 rounded bg-primary"}
            style={{ width: `${Math.round(share * 100)}%` }}
          />
        </div>
      ) : null}
    </div>
  )
}

const fmtPerSec = (n: number | undefined) => (n === undefined ? "—" : fmtNumber(Math.round(n)))

const Of = ({ value, total }: { value: number; total: number }) => (
  <span>{fmtNumber(value)}<span className="text-base font-normal text-muted-foreground"> / {fmtNumber(total)}</span></span>
)

interface TopologyTabProps {
  view: MeshView
  ownKeys: Set<string>
  memberErrors: Record<string, string | undefined>
  onConnect?: (address: string, connectionId?: string) => void
}

export function TopologyTab({ view, ownKeys, memberErrors, onConnect }: TopologyTabProps) {
  const summary = topologySummary(view)
  const replicas = readReplicaRows(view)
  const peerClusters = view.memberReports.flatMap((r) => (r.node.cluster?.peerClusters ?? [])
    .map((peer) => ({ node: r.address, merge: r.node.cluster?.merge, peer })))
  const names = displayAddresses(view.mesh, view.connectionOf)
  const rows = linkRows(view.memberReports, names)
  const large = view.members.length > GRAPH_MAX_MEMBERS
  const [showGraph, setShowGraph] = useState(!large)
  const infoSources = view.memberReports.filter((r) => r.node.linkSource === "info").map((r) => r.address)

  const linksTable = (
    <div>
      <SectionHeader>Links</SectionHeader>
      <DataTable
        head={<>
          <Th>From</Th><Th>To</Th><Th>State</Th>
          <Th tooltip="primary stream: the link of the replication stream of the node; forward: another peer link.">Stream</Th>
          <Th className="text-right" tooltip={FRAMES_TOOLTIP}>Frames/s in / out</Th>
          <Th className="text-right" tooltip="replay_lag_ms: how far the peer is behind in applying frames.">Apply lag</Th>
          <Th className="text-right" tooltip={PENDING_TOOLTIP}>Pending frames</Th>
          <Th className="text-right" tooltip="replay_backlog: replay ids sent and not acknowledged.">Backlog</Th>
          <Th className="text-right" tooltip="clock_offset_us: clock of the peer minus the clock of this node.">Clock offset</Th>
          <Th className="text-right" tooltip="clock_rtt_us of the clock sample.">RTT</Th>
          <Th className="text-right" tooltip={LAST_IO_TOOLTIP}>Last I/O</Th>
          <Th>Sync</Th>
          <Th tooltip="Multi-master features that the peer does not support (an older version).">Versions</Th>
        </>}
        label="Multi-master links"
      >
        {rows.length === 0 ? (
          <Tr><Td className="text-center text-muted-foreground" colSpan={13}>No peer link</Td></Tr>
        ) : rows.map(({ from, to, link, pendingCap, inPerSec, outPerSec }) => {
          const tone = linkTone(link)
          return (
            <Tr key={`${from}-${link.index}`} severity={tone === "down" ? "critical" : undefined}>
              <Td className="font-mono">{from}</Td>
              <Td className="font-mono">
                <span title={to === link.address ? undefined : `${link.address} in INFO of ${from}`}>{to}</span>
              </Td>
              <Td><SeverityBadge severity={link.up ? "ok" : "critical"}>{linkStateText(link)}</SeverityBadge></Td>
              <Td>{link.primaryStream ? "primary stream" : "forward"}</Td>
              <Td className="text-right tabular-nums">
                {link.rxCountsAll ? fmtPerSec(inPerSec) : "—"} / {fmtPerSec(outPerSec)}
              </Td>
              <Td className="text-right tabular-nums">{fmtMs(link.replayLagMs)}</Td>
              <Td className="text-right"><PendingCell cap={pendingCap} value={link.pendingFrames} /></Td>
              <Td className="text-right tabular-nums">{fmtNumber(link.backlog)}</Td>
              <Td className="text-right tabular-nums">{fmtUsAsMs(link.clockOffsetUs)}</Td>
              <Td className="text-right tabular-nums">{fmtUsAsMs(link.clockRttUs)}</Td>
              <Td className="text-right tabular-nums">{fmtIoSeconds(link.lastIoSeconds)}</Td>
              <Td>
                {link.syncInProgress ? <SeverityBadge severity="warning">full sync loads</SeverityBadge>
                  : link.fullsyncRequired || link.repairPending ? (
                    <SeverityBadge severity="warning">{link.fullsyncRequired ? "fullsync required" : "repair pending"}</SeverityBadge>
                  ) : "—"}
              </Td>
              <Td>
                {link.unsupported.length > 0 ? (
                  <span className="flex gap-1">{link.unsupported.map((f) => <SeverityBadge key={f} severity="info">{f}</SeverityBadge>)}</span>
                ) : "—"}
              </Td>
            </Tr>
          )
        })}
      </DataTable>
      {rows.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="link-source">
          {infoSources.length === 0
            ? "Source: MULTIMASTER PEERS of each node."
            : `Source: MULTIMASTER PEERS, and the INFO multimaster lines of ${infoSources.join(", ")} (an older server, or the ACL denies the command).`}
        </p>
      )}
    </div>
  )

  const graph = (
    <section className="p-4 border border-input rounded-md shadow-xs">
      <header className="flex items-center justify-between mb-2">
        <h3 className="font-semibold">Mesh</h3>
        <span className="flex items-center gap-3 text-xs text-muted-foreground">
          {summary.members} {summary.members === 1 ? "node" : "nodes"}, {summary.links} {summary.links === 1 ? "link" : "links"}
          {summary.replicas > 0 && `, ${summary.replicas} read ${summary.replicas === 1 ? "replica" : "replicas"}`}
          {large && (
            <Button onClick={() => setShowGraph(!showGraph)} size="sm" variant="outline">
              {showGraph ? "Hide graph" : "Show graph"}
            </Button>
          )}
        </span>
      </header>
      {showGraph ? (
        <>
          <MeshGraph memberErrors={memberErrors} onConnect={onConnect} ownKeys={ownKeys} view={view} />
          <MeshLegend />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          The mesh has more than {GRAPH_MAX_MEMBERS} nodes: the links table above lists each link.
        </p>
      )}
    </section>
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <StatCard
          label="Mesh status"
          tooltip={<TooltipIcon description="The mm_status of the worst node that the open connections read." size={14} />}
          value={<StatusBadge className="text-sm" status={view.status} />}
        />
        <StatCard
          label="Nodes"
          tooltip={<TooltipIcon description="Nodes that an open connection reads, of all members that the links name." size={14} />}
          value={<Of total={summary.members} value={summary.reporting} />}
        />
        <StatCard
          label="Links up"
          tooltip={<TooltipIcon description="Peer links (master_<n>) in state up, of all links of the nodes that report." size={14} />}
          value={<Of total={summary.links} value={summary.linksUp} />}
        />
        <StatCard
          label="Pending frames"
          tooltip={<TooltipIcon description="Sum of mm_pending_frames: frames sent to peers that wait for an ACK." size={14} />}
          value={fmtNumber(summary.pendingFrames)}
        />
        <StatCard
          label="Max apply lag"
          tooltip={<TooltipIcon description="The largest replay_lag_ms of all links: how far a peer is behind in applying frames." size={14} />}
          value={fmtMs(summary.maxLagMs)}
        />
      </div>

      {large && linksTable}
      {graph}
      {!large && linksTable}

      {replicas.length > 0 && (
        <div>
          <SectionHeader>Read replicas</SectionHeader>
          <DataTable
            head={<>
              <Th>Primary</Th><Th>Replica</Th><Th>Connection</Th>
              <Th tooltip="The slave<n> line of the primary: online when the replica follows the stream.">State</Th>
              <Th className="text-right" tooltip="lag of the slave<n> line: seconds since the last ACK of the replica.">Lag</Th>
              <Th className="text-right" tooltip="master_repl_offset of the primary minus the offset of its slave<n> line.">Offset lag</Th>
              <Th>Replica origin</Th>
            </>}
            label="Read replicas"
          >
            {replicas.map(({ primary, member, line, offsetLag }) => (
              <Tr key={member.id}>
                <Td className="font-mono">{primary}</Td>
                <Td className="font-mono">{view.connectionOf[member.id]?.address ?? member.address ?? "—"}</Td>
                <Td>
                  {member.reportKey
                    ? (ownKeys.has(member.reportKey) ? "this connection" : "connected")
                    : <span className="text-muted-foreground">not connected</span>}
                </Td>
                <Td>
                  {line ? <SeverityBadge severity={line.state === "online" ? "ok" : "warning"}>{line.state}</SeverityBadge> : "—"}
                </Td>
                <Td className="text-right tabular-nums">{fmtSeconds(line?.lagSeconds)}</Td>
                <Td className="text-right tabular-nums">{offsetLag === undefined ? "—" : `${fmtNumber(offsetLag)} B`}</Td>
                <Td className="font-mono">{shortOrigin(member.originId)}</Td>
              </Tr>
            ))}
          </DataTable>
        </div>
      )}

      {peerClusters.length > 0 && (
        <div>
          <SectionHeader>Peer clusters</SectionHeader>
          <DataTable
            head={<>
              <Th>Node</Th><Th>Seed</Th><Th>State</Th><Th className="text-right">Primaries</Th><Th className="text-right">Slots</Th>
              <Th className="text-right">Links</Th><Th className="text-right">Waiting frames</Th>
              <Th className="text-right">Map age</Th><Th>Merge</Th>
            </>}
            label="Peer clusters"
          >
            {peerClusters.map(({ node, merge, peer }) => (
              <Tr key={`${node}-${peer.index}`}>
                <Td className="font-mono">{node}</Td>
                <Td className="font-mono">{peer.seed}</Td>
                <Td><SeverityBadge severity={peer.state === "ok" ? "ok" : "warning"}>{peer.state}</SeverityBadge></Td>
                <Td className="text-right tabular-nums">{fmtNumber(peer.primaries)}</Td>
                <Td className="text-right tabular-nums">{fmtNumber(peer.slots)}</Td>
                <Td className="text-right tabular-nums">{fmtNumber(peer.links)}</Td>
                <Td className="text-right tabular-nums">{fmtNumber(peer.waitingFrames)}</Td>
                <Td className="text-right tabular-nums">
                  {fmtSeconds(peer.mapAgeSeconds !== undefined && peer.mapAgeSeconds >= 0 ? peer.mapAgeSeconds : undefined)}
                </Td>
                <Td className="font-mono">{merge ?? "—"}</Td>
              </Tr>
            ))}
          </DataTable>
        </div>
      )}
    </div>
  )
}
