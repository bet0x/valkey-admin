import { useEffect, useState } from "react"
import { useSelector } from "react-redux"
import { ArrowDownToLine, Clock, Database, Gauge, GitMerge, HardDrive, RefreshCw, Scissors } from "lucide-react"
import { statusSeverity } from "@common/src/multimaster.ts"
import { SectionHeader } from "../ui/section-header"
import { TabGroup } from "../ui/tab-group"
import { Alert, AlertDescription } from "../ui/alert"
import { CollectorAccessNotice } from "../ui/collector-access-notice"
import { LoadingState } from "../ui/loading-state"
import AreaChartComponent from "../ui/area-chart"
import { AlertList } from "./alert-list"
import { DataTable, Field, Meter, MmPanel, SeverityBadge, StatusBadge, Td, Th, Tr, YesNo } from "./mm-ui"
import { digestGroupsText, fmtBytes, fmtMs, fmtNumber, fmtSeconds, fmtUsAsMs, isStaleOrigin, shortOrigin } from "./mm-model"
import type { RootState } from "@/store"
import { useAppDispatch } from "@/hooks/hooks"
import { useCollectorAccess } from "@/hooks/useCollectorAccess"
import { selectFeatureAccess, type AccessState } from "@/state/valkey-features/collectorAccess/collectorAccessSlice"
import { nodeDataKey } from "@/state/valkey-features/node-data-key"
import { multimasterHistoryRequested } from "@/state/valkey-features/multimaster/multimasterSlice"
import {
  selectMultimasterHistory, type ConnectionReport, type MeshView
} from "@/state/valkey-features/multimaster/multimasterSelectors"
import { selectConnectionDetails } from "@/state/valkey-features/connection/connectionSelectors"

const HISTORY_REFRESH_MS = 30_000
const ORIGIN_SILENT_SECONDS = 60
const GROUP_NAMES = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"

function Convergence({ view }: { view: MeshView }) {
  const groupOf = new Map(view.digest.groups.map((g, i) => [g.digest, GROUP_NAMES[i] ?? String(i)]))
  return (
    <div>
      <SectionHeader>Convergence</SectionHeader>
      <DataTable
        head={<>
          <Th>Node</Th>
          <Th tooltip="The verdict of the server (mm_status). Only the server confirms a divergence.">Status</Th>
          <Th>Ready</Th><Th>Synced</Th><Th>Peers</Th><Th className="text-right">Pending</Th>
          <Th className="text-right">Diverged origins</Th><Th className="text-right">Detected / repaired</Th>
        </>}
        label="Convergence"
      >
        {view.memberReports.map(({ key, address, node }) => (
          <Tr key={key} severity={statusSeverity(node.status) === "critical" ? "critical" : undefined}>
            <Td className="font-mono">{address}</Td>
            <Td><StatusBadge status={node.status} /></Td>
            <Td><YesNo good value={node.ready} /></Td>
            <Td><YesNo good value={node.synced} /></Td>
            <Td className="tabular-nums">{node.peersConnected}/{node.peersConfigured}</Td>
            <Td className="text-right tabular-nums">{fmtNumber(node.pendingFrames)}</Td>
            <Td className={`text-right tabular-nums ${node.convergence.divergedOrigins > 0 ? "text-destructive font-semibold" : ""}`}>
              {node.convergence.divergedOrigins}
            </Td>
            <Td className="text-right tabular-nums">
              {fmtNumber(node.convergence.divergenceDetected)} / {fmtNumber(node.convergence.divergenceRepairs)}
            </Td>
          </Tr>
        ))}
      </DataTable>
      <details className="mt-2 text-sm" data-testid="digest-groups">
        <summary className="cursor-pointer text-muted-foreground">
          Digest groups ({view.digest.groups.length})
        </summary>
        <p className="my-2 text-muted-foreground">
          {digestGroupsText(view.digest)} The nodes are grouped by mm_digest, the digest of the frames that each node applied.
          The groups are a detail for diagnosis, not a verdict. Read replicas are not in the groups: the mm_digest of a plain
          replica is not comparable to its primary.
        </p>
        <ul className="flex flex-col gap-1">
          {view.memberReports.map(({ key, address, node }) => (
            <li className="font-mono text-xs" key={key}>
              {address}: {node.convergence.digest ?? "—"}
              {node.convergence.digest && <span className="ml-1 text-muted-foreground">group {groupOf.get(node.convergence.digest)}</span>}
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}

const epochSeverity = (epoch: string) =>
  (epoch === "match" ? "ok" as const : epoch === "diverged" ? "critical" as const : epoch === "differ" ? "warning" as const : "info" as const)

const gcText = (origin: ConnectionReport["node"]["origins"][number]) =>
  (origin.gcBusy ? "busy" : origin.gcSettled === undefined ? "idle" : origin.gcSettled ? "settled" : "not settled")

function Origins({ report }: { report: ConnectionReport }) {
  const { node } = report
  const addressOf = (id: string) =>
    node.links.find((l) => l.origin === id)?.address ?? node.autoMeshEntries.find((e) => e.origin === id)?.address
  return (
    <div>
      <SectionHeader>Origins</SectionHeader>
      <DataTable
        head={<>
          <Th>Origin</Th><Th>Address</Th>
          <Th tooltip="The node gets the frames of this origin on a direct link.">Direct</Th>
          <Th>Digest</Th>
          <Th tooltip="epoch=: the result of the epoch check with this origin (the digests of a closed epoch).">Epoch</Th>
          <Th className="text-right">Gap</Th>
          <Th className="text-right" tooltip="Seconds since the progress of this origin last changed. 60 s or more: silent.">Age</Th>
          <Th className="text-right">Waiting</Th>
          <Th tooltip={"busy: the GC of this node has tombstones to remove (gc_busy). settled: both GCs have no work and removed "
            + "the same tombstones (gc_settled). not settled: the GCs removed different tombstones up to now."}
          >GC</Th>
        </>}
        label="Origins"
      >
        {node.origins.length === 0 ? (
          <Tr><Td className="text-center text-muted-foreground" colSpan={9}>No origin</Td></Tr>
        ) : node.origins.map((origin) => {
          const address = addressOf(origin.id)
          const stale = isStaleOrigin(address, origin.ageSeconds)
          const silent = !stale && (origin.ageSeconds ?? 0) >= ORIGIN_SILENT_SECONDS
          const digestSeverity = origin.digest === "diverged" ? "critical" : origin.digest === "match" ? "ok"
            : origin.digest === "differ" ? "warning" : "info"
          return (
            <Tr key={origin.id} severity={origin.digest === "diverged" ? "critical" : silent ? "warning" : undefined}>
              <Td className="font-mono" >
                <span title={origin.id}>{shortOrigin(origin.id)}</span>
                {origin.retiring && (
                  <span className="ml-1" title="retiring=1: a retired origin id. Its progress waits until this node has all its frames.">
                    <SeverityBadge severity="info">retiring</SeverityBadge>
                  </span>
                )}
              </Td>
              <Td className="font-mono">
                {address ?? (
                  <span
                    className="text-muted-foreground"
                    title={stale ? `If the old node will not come back, remove the origin with MULTIMASTER FORGET ${origin.id}` : undefined}
                  >
                    {stale ? "stale origin (old id after a restart?)" : "unknown"}
                  </span>
                )}
              </Td>
              <Td><YesNo value={origin.direct} /></Td>
              <Td><SeverityBadge severity={digestSeverity}>{origin.digest}</SeverityBadge></Td>
              <Td>{origin.epoch === undefined ? "—" : <SeverityBadge severity={epochSeverity(origin.epoch)}>{origin.epoch}</SeverityBadge>}</Td>
              <Td className="text-right">{origin.gap ? "yes" : "no"}</Td>
              <Td className="text-right tabular-nums">{fmtSeconds(origin.ageSeconds)}{silent && " (silent)"}</Td>
              <Td className="text-right tabular-nums">{fmtNumber(origin.waiting)}</Td>
              <Td>{gcText(origin)}</Td>
            </Tr>
          )
        })}
      </DataTable>
    </div>
  )
}

function NodePanels({ report }: { report: ConnectionReport }) {
  const { node, configs } = report
  const { flow, clock, stateSize, frames, received, joins, streamSaved } = node
  const savedBytes = streamSaved.echoBytes === undefined && streamSaved.loopBytes === undefined
    ? undefined : (streamSaved.echoBytes ?? 0) + (streamSaved.loopBytes ?? 0)
  const opsMax = Number(configs?.["multi-master-ops-max-entries"]) || undefined
  const warnIf = (n: number | undefined) => ((n ?? 0) > 0 ? "warning" as const : undefined)
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <MmPanel
        aside={<SeverityBadge severity={flow.holding ? "warning" : "info"}>{flow.holding ? "holding" : "not holding"}</SeverityBadge>}
        icon={<Gauge className="text-primary" size={16} />}
        title="Flow control"
      >
        <Meter
          format={(n) => `${fmtNumber(n)} ms`}
          label="Link lag"
          max={flow.maxLagMs}
          tooltip="mm_flow_link_lag_ms of multi-master-flow-max-lag: the apply lag that holds client writes."
          value={flow.linkLagMs}
        />
        <Field label="Flow control" value={flow.control ? "on" : "off"} />
        <Field label="Lagging link" value={flow.lagLink ?? "—"} />
        <Field label="Reason" tooltip="time: the apply lag mark; size: the queue mark." value={flow.lagReason ?? "—"} />
        <Field label="Holds" value={fmtNumber(flow.holds)} />
        <Field label="Hold time" value={fmtMs(flow.holdMs)} />
        <Field label="Postponed commands" value={fmtNumber(flow.postponed)} />
        <Field label="Stalls" value={fmtNumber(flow.stalls)} />
        <Field label="Hold requests from peers" value={fmtNumber(flow.requests)} />
        <Field label="Peers that ask to hold now" value={fmtNumber(flow.holdOrigins)} />
        <Field label="Peers that load" value={fmtNumber(flow.loadingPeers)} />
        <Field
          label="Stalled peers"
          tone={warnIf(flow.stalledPeers)}
          tooltip={"mm_flow_stalled_peers: peers that are stalled now (no sign on any link of this node for 2 s)."
            + (flow.stalledIds ? ` Origin ids: ${flow.stalledIds}.` : "")}
          value={fmtNumber(flow.stalledPeers)}
        />
      </MmPanel>
      <MmPanel icon={<Clock className="text-primary" size={16} />} title="Clock">
        <Field
          label="Skew"
          tone={clock.skewUs !== undefined && Math.abs(clock.skewUs) > 1_000_000 ? "warning" : undefined}
          tooltip="mm_clock_skew_us: the clock of this node minus the median of its peers. Last-writer-wins needs synchronized clocks."
          value={fmtUsAsMs(clock.skewUs)}
        />
        <Field label="Peers sampled" value={fmtNumber(clock.skewPeers)} />
        <Field label="Refusing writes" value={<YesNo good={false} value={clock.refusing} />} />
        <Field label="Refused writes" tone={warnIf(clock.refusedWrites)} value={fmtNumber(clock.refusedWrites)} />
        <Field label="MVCC clock ahead" value={fmtUsAsMs(clock.mvccClockAheadUs)} />
      </MmPanel>
      <MmPanel icon={<Database className="text-primary" size={16} />} title="State size and GC">
        <Meter label="Op log" max={opsMax} tooltip="mm_ops_entries of multi-master-ops-max-entries." value={stateSize.opsEntries} />
        <Field label="Op log keys" value={fmtNumber(stateSize.opsKeys)} />
        <Field label="Folds / folded" value={`${fmtNumber(stateSize.opsFolds)} / ${fmtNumber(stateSize.opsFolded)}`} />
        <Field label="Lost" tone={warnIf(stateSize.opsLost)} value={fmtNumber(stateSize.opsLost)} />
        {stateSize.opsHolds !== undefined && (
          <Field
            label="Held keys now / holds"
            tooltip={"mm_ops_held_keys / mm_ops_holds: in a catch-up, late frames of a key with a long log wait on hold "
              + "until they pay for one rewind."}
            value={`${fmtNumber(stateSize.opsHeldKeys)} / ${fmtNumber(stateSize.opsHolds)}`}
          />
        )}
        <Field label="GC removed (op log)" value={fmtNumber(node.metrics.mm_ops_gc_removed)} />
        <Field label="Key clocks" value={fmtNumber(stateSize.keyClocks)} />
        <Field label="Element clocks" value={fmtNumber(stateSize.elementClocks)} />
        <Field label="GC busy" value={<YesNo good={false} value={stateSize.gcBusy} />} />
        <Field
          label="Mesh closed (GC by progress)"
          tooltip="Each node links to each other node: tombstones go by progress. Else only by mvcc-tombstone-max-age."
          value={node.meshClosed === undefined ? "—" : <YesNo good value={node.meshClosed} />}
        />
        <Field label="Dedupe entries" value={fmtNumber(stateSize.dedupeEntries)} />
        <Field label="List keys" value={fmtNumber(stateSize.listKeys)} />
        <Field label="Stream last ids" value={fmtNumber(stateSize.streamLastIds)} />
      </MmPanel>
      <MmPanel
        aside={<span className="text-xs text-muted-foreground">counters since start</span>}
        icon={<RefreshCw className="text-primary" size={16} />}
        title="Stale and dropped frames"
      >
        <Field label="Stale relayed" value={fmtNumber(frames.staleRelayed)} />
        <Field label="Progress dropped" value={fmtNumber(frames.progressDropped)} />
        <Field label="Range dropped" value={fmtNumber(frames.rangeDropped)} />
        <Field label="Ranges overflow" tone={warnIf(frames.rangesOverflow)} value={fmtNumber(frames.rangesOverflow)} />
        <Field label="Pending dropped" tone={warnIf(frames.pendingDropped)} value={fmtNumber(frames.pendingDropped)} />
        <Field label="Stream tag conflicts" tone={warnIf(frames.streamTagConflicts)} value={fmtNumber(frames.streamTagConflicts)} />
        <Field label="Type conflicts" value={fmtNumber(frames.typeConflicts)} />
      </MmPanel>
      {joins.firstContactRequests !== undefined && (
        <MmPanel
          aside={<span className="text-xs text-muted-foreground">counters since start</span>}
          icon={<GitMerge className="text-primary" size={16} />}
          title="Joins and epochs"
        >
          <Field
            label="First-contact requests"
            tooltip={"mm_first_contact_requests: this node asked a new upstream for a full sync with merge, "
              + "so the upstream gets the writes of this node from before the link."}
            value={fmtNumber(joins.firstContactRequests)}
          />
          <Field
            label="First-contact merges"
            tooltip={"mm_first_contact_merges: this node merged the data of a peer that asked for it "
              + "(the first contact of a one-way link, or the lost frames of a one-way link)."}
            value={fmtNumber(joins.firstContactMerges)}
          />
          <Field
            label="Kept replica PSYNCs"
            tooltip={"mm_kept_replica_psyncs: PSYNCs accepted from a primary that is also a replica of this node, "
              + "after a full sync with merge (no new full sync)."}
            value={fmtNumber(joins.keptReplicaPsyncs)}
          />
          <Field
            label="Flushes in open epochs"
            tooltip="mm_epoch_flushes: FLUSHDB or FLUSHALL that the open epochs took in. The epoch check stays valid."
            value={fmtNumber(node.convergence.epochFlushes)}
          />
        </MmPanel>
      )}
      {savedBytes !== undefined && (
        <MmPanel
          aside={<span className="text-xs text-muted-foreground">counters since start</span>}
          icon={<Scissors className="text-primary" size={16} />}
          title="Stream bytes saved"
        >
          <Field
            label="Total"
            tooltip="mm_echo_skip_bytes + mm_loop_skip_bytes: bytes that the stream to the replicas left out."
            value={fmtBytes(savedBytes)}
          />
          <Field
            label="Own frames of a replica"
            tooltip="mm_echo_skip_frames, mm_echo_skip_bytes: own frames of a replica that its stream left out (the replica has them)."
            value={`${fmtNumber(streamSaved.echoFrames)} frames, ${fmtBytes(streamSaved.echoBytes)}`}
          />
          <Field
            label="Frames from the stream of the replica"
            tooltip={"mm_loop_skip_frames, mm_loop_skip_bytes: in a cycle of primaries, frames that came from the stream "
              + "of the replica, left out (the replica processed them first)."}
            value={`${fmtNumber(streamSaved.loopFrames)} frames, ${fmtBytes(streamSaved.loopBytes)}`}
          />
        </MmPanel>
      )}
      {node.aofOffloadedFlushes !== undefined && (
        <MmPanel icon={<HardDrive className="text-primary" size={16} />} title="AOF">
          <Field
            label="Reply blocking"
            tooltip="mm_aof_reply_blocking: on while replies wait until their AOF records are on disk (bio-aof-offload-enabled)."
            value={node.aofReplyBlocking ?? "—"}
          />
          <Field
            label="Offloaded flushes"
            tooltip="mm_aof_offloaded_flushes: AOF writes of the BIO thread. Counter since start."
            value={fmtNumber(node.aofOffloadedFlushes)}
          />
        </MmPanel>
      )}
      {received.streamFrames !== undefined && (
        <MmPanel
          aside={<span className="text-xs text-muted-foreground">counters since start</span>}
          icon={<ArrowDownToLine className="text-primary" size={16} />}
          title="Received frames and references"
        >
          <Field
            label="On the primary link"
            tooltip="mm_rx_stream_frames: frames received on the primary link."
            value={fmtNumber(received.streamFrames)}
          />
          <Field
            label="On forward links"
            tooltip="mm_rx_peer_frames: frames with a payload received on forward links of peers."
            value={fmtNumber(received.peerFrames)}
          />
          <Field label="Reference frames" tooltip="mm_rx_ref_frames: reference frames received." value={fmtNumber(received.refFrames)} />
          <Field
            label="Own frames back (dropped)"
            tooltip="mm_rx_echo_frames: own frames that came back on the stream of the primary."
            value={fmtNumber(received.echoFrames)}
          />
          <Field label="References sent" tooltip="mm_ref_sent: own writes sent as a reference frame." value={fmtNumber(received.refSent)} />
          <Field
            label="Reference waits"
            tooltip="mm_ref_waits: reference frames that waited for the stream."
            value={fmtNumber(received.refWaits)}
          />
          <Field
            label="Reference fallbacks"
            tooltip="mm_ref_fallbacks: links closed because the stream did not bring a frame."
            value={fmtNumber(received.refFallbacks)}
          />
          <Field
            label="Via references sent / links closed"
            tooltip={"mm_ref_via_sent: own writes sent as a reference frame through a via node. "
              + "mm_ref_via_drops: links closed because their via node stopped or is stalled."}
            value={`${fmtNumber(received.refViaSent)} / ${fmtNumber(received.refViaDrops)}`}
          />
        </MmPanel>
      )}
    </div>
  )
}

const HISTORY_CHARTS = [
  { metric: "pending_frames", title: "Pending frames", unit: "", color: "var(--chart-1)" },
  { metric: "flow_link_lag_ms", title: "Flow link lag", unit: "ms", color: "var(--chart-2)" },
  { metric: "max_link_lag_ms", title: "Max link apply lag", unit: "ms", color: "var(--chart-7)" },
  { metric: "peers_connected", title: "Peers connected", unit: "", color: "var(--chart-4)" },
] as const

/** The collector history of one node, after the access check of the `multimaster` feature. */
function History({ report }: { report: ConnectionReport }) {
  const dispatch = useAppDispatch()
  const clusterId = useSelector(selectConnectionDetails(report.connectionId))?.clusterId
  const nodeId = clusterId ? report.nodeId : undefined
  useCollectorAccess({ connectionId: report.connectionId, clusterId, page: "nodeDashboard", nodeId })
  const access = useSelector(selectFeatureAccess({ connectionId: report.connectionId, page: "nodeDashboard", nodeId, feature: "multimaster" }))
  const key = nodeDataKey({ connectionId: report.connectionId, clusterId, nodeId })
  const history = useSelector((state: RootState) => selectMultimasterHistory(key)(state))
  const allowed = access?.state === "allowed"
  useEffect(() => {
    if (!allowed) return
    const request = () => dispatch(multimasterHistoryRequested({ connectionId: report.connectionId, ...(nodeId && { clusterId, nodeId }) }))
    request()
    const timer = setInterval(request, HISTORY_REFRESH_MS)
    return () => clearInterval(timer)
  }, [allowed, report.connectionId, clusterId, nodeId, dispatch])

  if (access && !allowed && access.state !== "not-ready") return <CollectorAccessNotice access={access} />
  if (history?.errorKind === "collector-access" && history.accessState) {
    return <CollectorAccessNotice access={{ state: history.accessState as AccessState, recheckMs: 0 }} />
  }
  if (history?.error) {
    return (
      <Alert variant="warning">
        <AlertDescription>
          {history.errorKind === "unavailable"
            ? `No multi-master history for this node: ${history.error}. The collector needs the multimaster epic.`
            : `Couldn't load the multi-master history: ${history.error}`}
        </AlertDescription>
      </Alert>
    )
  }
  if (!history?.data) return <LoadingState className="h-40" message="Loading the history of the last hour..." />
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {HISTORY_CHARTS.map(({ metric, title, unit, color }) => (
        <div className="p-4 border border-input rounded-md shadow-xs" key={metric}>
          <AreaChartComponent
            color={color}
            data={history.data?.[metric]?.series ?? []}
            label={title}
            loading={history.loading}
            title={unit ? `${title} [${unit}]` : title}
            unit={unit ? ` (${unit})` : ""}
            valueFormatter={(n) => fmtNumber(n)}
          />
        </div>
      ))}
    </div>
  )
}

export function HealthTab({ view }: { view: MeshView }) {
  const [selected, setSelected] = useState(view.memberReports[0]?.key)
  const report = view.memberReports.find((r) => r.key === selected) ?? view.memberReports[0]
  const nodeTabs = view.memberReports.map((r) => ({ id: r.key, label: <span className="font-mono">{r.address}</span> }))
  return (
    <div className="flex flex-col gap-4">
      <div>
        <SectionHeader>Alerts</SectionHeader>
        <AlertList alerts={view.alerts} />
      </div>
      <Convergence view={view} />
      {report && (
        <>
          <div>
            <SectionHeader>Node</SectionHeader>
            <TabGroup activeTab={report.key} onChange={setSelected} tabs={nodeTabs} />
          </div>
          <Origins report={report} />
          <NodePanels report={report} />
          <div>
            <SectionHeader>History</SectionHeader>
            <History key={report.key} report={report} />
          </div>
        </>
      )}
    </div>
  )
}
