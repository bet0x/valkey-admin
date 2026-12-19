import { createSelector } from "@reduxjs/toolkit"
import { CONNECTED, VALKEY } from "@common/src/constants.ts"
import {
  buildMeshes, digestAgreement, meshAlerts, multimasterAlerts, statusSeverity, worstSeverity,
  type DigestAgreement, type Mesh, type MeshReport, type MultimasterAlert, type MultimasterNodeReport, type MultimasterSeverity
} from "@common/src/multimaster.ts"
import type { MultimasterConnectionEntry, MultimasterHistoryEntry, MultimasterState } from "./multimasterSlice"
import type { ValkeyConnectionsState } from "@/state/valkey-features/connection/connectionSlice"

type StateWithMultimaster = {
  [VALKEY.MULTIMASTER.name]: MultimasterState
  [VALKEY.CONNECTION.name]: { connections: ValkeyConnectionsState }
}

/** One node that a connection reads, as a mesh report, with the connection that reads it. */
export interface ConnectionReport extends MeshReport {
  connectionId: string
  nodeId: string
}

/** The mesh of a connection: every multi-master node that the open connections read and that is linked to it. */
export interface MeshView {
  mesh: Mesh
  /** The reports of the mesh: the nodes of this connection first, one report for each address. */
  reports: ConnectionReport[]
  alerts: MultimasterAlert[]
  severity: MultimasterSeverity
  /** The `mm_status` of the worst node. */
  status: string
  digest: DigestAgreement
  /** The oldest read of the reports, epoch ms. */
  fetchedAt?: number
  /** The nodes of this connection that failed to answer. */
  errors: MultimasterNodeReport[]
}

const SEVERITY_RANK: Record<MultimasterSeverity, number> = { ok: 0, info: 1, warning: 2, critical: 3 }

const NO_ENTRIES: Record<string, MultimasterConnectionEntry> = {}

const multimasterState = (state: StateWithMultimaster) => state[VALKEY.MULTIMASTER.name]
const connectionEntries = (state: StateWithMultimaster) => multimasterState(state)?.connections ?? NO_ENTRIES
const connectionsState = (state: StateWithMultimaster) => state[VALKEY.CONNECTION.name].connections

export const selectMultimasterEntry = (connectionId: string) => (state: StateWithMultimaster): MultimasterConnectionEntry | undefined =>
  connectionEntries(state)[connectionId]

export const selectMultimasterPagesOpen = (state: StateWithMultimaster): boolean => (multimasterState(state)?.openPages ?? 0) > 0

export const selectMultimasterHistory = (key: string) => (state: StateWithMultimaster): MultimasterHistoryEntry | undefined =>
  multimasterState(state)?.history[key]

/** The multi-master nodes of one connection read, as mesh reports. A plain Valkey gives none. */
export const reportsOf = (connectionId: string, entry: MultimasterConnectionEntry | undefined): ConnectionReport[] =>
  (entry?.payload?.nodes ?? []).flatMap((report) => (report.multimaster
    ? [{
      key: `${connectionId}|${report.nodeId}`,
      connectionId,
      nodeId: report.nodeId,
      address: report.address,
      node: report.multimaster,
      configs: report.configs ?? null,
      ...(entry?.trends?.[report.nodeId] && { trend: entry.trends[report.nodeId] }),
    }]
    : []))

/** A connection whose last read found a multi-master node (also a plain replica of one, `mm_status:disabled`). */
export const isMultimasterEntry = (entry: MultimasterConnectionEntry | undefined): boolean =>
  (entry?.payload?.nodes ?? []).some((report) => Boolean(report.multimaster))

/** Whether the connection is open and reads a multi-master node. */
export const selectIsMultimaster = (connectionId: string | undefined) => (state: StateWithMultimaster): boolean =>
  connectionId !== undefined
  && connectionsState(state)[connectionId]?.status === CONNECTED
  && isMultimasterEntry(connectionEntries(state)[connectionId])

/**
 * The reports of every open connection, the reports of `connectionId` first.
 * Two connections to one node (for example two databases) give one report.
 */
const openReports = (entries: Record<string, MultimasterConnectionEntry>, connections: ValkeyConnectionsState, connectionId: string) => {
  const ids = [connectionId, ...Object.keys(entries).filter((id) => id !== connectionId)]
  const seen = new Set<string>()
  return ids
    .filter((id) => connections[id]?.status === CONNECTED)
    .flatMap((id) => reportsOf(id, entries[id]))
    .filter((report) => (seen.has(report.address) ? false : (seen.add(report.address), true)))
}

const mergeMeshes = (meshes: Mesh[]): Mesh => ({
  members: meshes.flatMap((m) => m.members),
  edges: meshes.flatMap((m) => m.edges),
  reportKeys: meshes.flatMap((m) => m.reportKeys),
})

/** The mesh view of a connection, from its reports and the reports of the other open connections. */
export const meshViewOf = (
  entries: Record<string, MultimasterConnectionEntry>,
  connections: ValkeyConnectionsState,
  connectionId: string,
): MeshView | undefined => {
  if (connections[connectionId]?.status !== CONNECTED) return undefined
  const own = reportsOf(connectionId, entries[connectionId])
  if (own.length === 0) return undefined
  const all = openReports(entries, connections, connectionId)
  const ownAddresses = new Set(own.map((r) => r.address))
  const ownKeys = new Set(all.filter((r) => ownAddresses.has(r.address)).map((r) => r.key))
  const mesh = mergeMeshes(buildMeshes(all).filter((m) => m.reportKeys.some((key) => ownKeys.has(key))))
  const inMesh = new Set(mesh.reportKeys)
  const reports = all.filter((r) => inMesh.has(r.key))
  const alerts = [
    ...reports.flatMap((r) => multimasterAlerts(r.node, r.configs, r.address, r.trend)),
    ...meshAlerts(reports),
  ].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
  const worst = reports.reduce((w, r) => (SEVERITY_RANK[statusSeverity(r.node.status)] > SEVERITY_RANK[statusSeverity(w.node.status)] ? r : w))
  const reportConnections = new Set(reports.map((r) => r.connectionId))
  const fetched = [...reportConnections].map((id) => entries[id]?.payload?.fetchedAt).filter((t): t is number => t !== undefined)
  return {
    mesh,
    reports,
    alerts,
    severity: worstSeverity([...alerts.map((a) => a.severity), ...reports.map((r) => statusSeverity(r.node.status))]),
    status: worst.node.status,
    digest: digestAgreement(reports),
    ...(fetched.length > 0 && { fetchedAt: Math.min(...fetched) }),
    errors: (entries[connectionId]?.payload?.nodes ?? []).filter((n) => n.error),
  }
}

const meshViewCache = new Map<string, (state: StateWithMultimaster) => MeshView | undefined>()

/** The memoized mesh view of a connection (see `meshViewOf`). */
export const selectMeshView = (connectionId: string) => {
  if (!meshViewCache.has(connectionId)) {
    meshViewCache.set(connectionId, createSelector(
      [connectionEntries, connectionsState],
      (entries, connections) => meshViewOf(entries, connections, connectionId),
    ))
  }
  return meshViewCache.get(connectionId)!
}

/** The severity of the mesh of a connection, for the sidebar dot. Undefined when the connection is not multi-master. */
export const selectMeshSeverity = (connectionId: string | undefined) => (state: StateWithMultimaster): MultimasterSeverity | undefined =>
  (connectionId === undefined ? undefined : selectMeshView(connectionId)(state)?.severity)
