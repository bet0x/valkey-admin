import { useEffect, useMemo, useState } from "react"
import { useSelector } from "react-redux"
import { useParams } from "react-router"
import { RefreshCw, Waypoints } from "lucide-react"
import { ERROR } from "@common/src/constants.ts"
import { AppHeader } from "../ui/app-header"
import RouteContainer from "../ui/route-container"
import { TabGroup } from "../ui/tab-group"
import { Button } from "../ui/button"
import { EmptyState } from "../ui/empty-state"
import { LoadingState } from "../ui/loading-state"
import { Alert, AlertDescription, AlertTitle } from "../ui/alert"
import { TopologyTab } from "./topology-tab"
import { HealthTab } from "./health-tab"
import { ConfigTab } from "./config-tab"
import { ReplicaHealth, ReplicaTopology } from "./replica-view"
import { useConnectPeer } from "./use-connect-peer"
import { LinkStateText } from "./link-state"
import type { RootState } from "@/store"
import { useAppDispatch } from "@/hooks/hooks"
import { selectConnectionDetails, selectConnections } from "@/state/valkey-features/connection/connectionSelectors"
import {
  multimasterPageClosed, multimasterPageOpened, multimasterRequested
} from "@/state/valkey-features/multimaster/multimasterSlice"
import { selectMeshView, selectMultimasterEntry } from "@/state/valkey-features/multimaster/multimasterSelectors"

type Tab = "topology" | "health" | "configuration"

const TABS: { id: Tab; label: string }[] = [
  { id: "topology", label: "Topology" },
  { id: "health", label: "Health" },
  { id: "configuration", label: "Configuration" },
]

const timeText = (ms: number | undefined) => (ms === undefined ? "—" : new Date(ms).toLocaleTimeString())

/**
 * The Multi-Master page: the mesh of the current connection, its health and
 * its configs. For a read replica of a member: its primary, the mesh of the
 * primary with the replica under it, and the health of the replica.
 */
export function Multimaster() {
  const { id, clusterId } = useParams()
  const connectionId = id!
  const dispatch = useAppDispatch()
  const [tab, setTab] = useState<Tab>("topology")
  const details = useSelector(selectConnectionDetails(connectionId))
  const entry = useSelector((state: RootState) => selectMultimasterEntry(connectionId)(state))
  const view = useSelector(selectMeshView(connectionId))
  const connections = useSelector(selectConnections)
  const { connect, modal } = useConnectPeer(connectionId)
  const request = () => dispatch(multimasterRequested({ connectionId, ...(clusterId && { clusterId }) }))

  useEffect(() => {
    dispatch(multimasterPageOpened({ connectionId, ...(clusterId && { clusterId }) }))
    dispatch(multimasterRequested({ connectionId, ...(clusterId && { clusterId }) }))
    return () => {
      dispatch(multimasterPageClosed())
    }
  }, [connectionId, clusterId, dispatch])

  const ownKeys = useMemo(
    () => new Set((view?.reports ?? []).filter((r) => r.connectionId === connectionId).map((r) => r.key)),
    [view, connectionId],
  )
  const memberErrors = useMemo(() => Object.fromEntries(Object.values(connections)
    .filter((c) => c.status === ERROR && c.errorMessage)
    .map((c) => [`${c.connectionDetails.host}:${c.connectionDetails.port}`, c.errorMessage ?? undefined])), [connections])
  const configErrors = useMemo(() => Object.fromEntries((view?.reports ?? []).map((r) => {
    const node = entry?.payload?.nodes.find((n) => `${connectionId}|${n.nodeId}` === r.key)
    return [r.key, node?.configError]
  })), [view, entry, connectionId])

  const name = details?.alias || `${details?.host}:${details?.port}`
  const ownReplica = view?.self === "replica" ? view.reports.find((r) => ownKeys.has(r.key)) : undefined
  const primaryName = view?.replica?.primary?.address ?? ownReplica?.node.primary?.address
  const header = (
    <AppHeader
      description={
        <>
          {ownReplica ? (
            <>
              <span className="font-semibold text-primary">{name}</span> is a read replica of{" "}
              <span className="font-mono">{primaryName ?? "an unknown primary"}</span>
            </>
          ) : (
            <>Mesh of <span className="font-semibold text-primary">{name}</span></>
          )}{" "}
          · read through the open connections · updated{" "}
          {timeText(view?.fetchedAt ?? entry?.payload?.fetchedAt)}
        </>
      }
      icon={<Waypoints size={20} />}
      title="Multi-Master"
    />
  )

  const refresh = (
    <Button className="shrink-0 mb-1" disabled={entry?.loading} onClick={request} size="sm" variant="outline">
      <RefreshCw className={entry?.loading ? "animate-spin" : undefined} size={14} /> Refresh
    </Button>
  )

  let body
  if (!entry?.payload && !entry?.error) {
    body = <LoadingState message="Reading INFO multimaster..." />
  } else if (!view) {
    body = entry?.error ? (
      <Alert variant="destructive">
        <AlertTitle>Couldn't read the multi-master state</AlertTitle>
        <AlertDescription>{entry.error}</AlertDescription>
      </Alert>
    ) : (
      <EmptyState
        description="Its INFO has no Multimaster section. Multi-master needs a Valkey build with active-replica and multi-master."
        icon={<Waypoints size={48} />}
        title="This is not a multi-master node"
      />
    )
  } else {
    body = (
      <>
        {view.linkState !== "connected" && (
          <Alert data-testid="link-state-alert" variant="warning">
            <AlertTitle>{name} does not answer</AlertTitle>
            <AlertDescription>
              <span>
                The mesh shows the last read of {name} and the state of its links as its peers see them.
                {view.linkState === "reconnecting" ? " Valkey Admin connects to it again by itself: " : " "}
              </span>
              <LinkStateText connectionId={connectionId} state={view.linkState} />
            </AlertDescription>
          </Alert>
        )}
        {view.linkState === "connected" && view.errors.length > 0 && (
          <Alert variant="warning">
            <AlertTitle>Some nodes did not answer</AlertTitle>
            <AlertDescription>{view.errors.map((n) => `${n.address}: ${n.error}`).join("; ")}</AlertDescription>
          </Alert>
        )}
        <div className="flex items-end justify-between gap-4">
          <TabGroup activeTab={tab} className="flex-1" onChange={setTab} tabs={TABS} />
          {refresh}
        </div>
        {tab === "topology" && (ownReplica
          ? <ReplicaTopology memberErrors={memberErrors} onConnect={connect} own={ownReplica} ownKeys={ownKeys} view={view} />
          : <TopologyTab memberErrors={memberErrors} onConnect={connect} ownKeys={ownKeys} view={view} />)}
        {tab === "health" && (ownReplica ? <ReplicaHealth own={ownReplica} view={view} /> : <HealthTab view={view} />)}
        {tab === "configuration" && (
          <ConfigTab configErrors={configErrors} reports={ownReplica ? [ownReplica] : view.memberReports} />
        )}
      </>
    )
  }

  return (
    <RouteContainer className="overflow-y-auto [contain:inline-size]" title="Multi-Master">
      {header}
      {!view && entry?.payload && <div className="flex justify-end">{refresh}</div>}
      {body}
      {modal}
    </RouteContainer>
  )
}
