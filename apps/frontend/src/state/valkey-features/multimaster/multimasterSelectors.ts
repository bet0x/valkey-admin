import { createSelector } from "@reduxjs/toolkit"
import { CONNECTED, VALKEY } from "@common/src/constants.ts"
import {
  buildMeshes, digestAgreement, meshAlerts, multimasterAlerts, statusSeverity, worstSeverity,
  type DigestAgreement, type Mesh, type MeshMember, type MeshReport, type MultimasterAlert, type MultimasterNodeKind,
  type MultimasterNodeReport, type MultimasterSeverity
} from "@common/src/multimaster.ts"
import type { MultimasterConnectionEntry, MultimasterHistoryEntry, MultimasterState, NodeTraffic } from "./multimasterSlice"
import type { ValkeyConnectionsState } from "@/state/valkey-features/connection/connectionSlice"

type StateWithMultimaster = {
  [VALKEY.MULTIMASTER.name]: MultimasterState
  [VALKEY.CONNECTION.name]: { connections: ValkeyConnectionsState }
}

/** One node that a connection reads, as a mesh report, with the connection that reads it. */
export interface ConnectionReport extends MeshReport {
  connectionId: string
  nodeId: string
  /** The live traffic of the node over the last reads of the connection. */
  traffic?: NodeTraffic
}

/**
 * The mesh of a connection: every multi-master node that the open connections
 * read and that is linked to it, with the read replicas of its members. For a
 * connection to a read replica, the mesh of its primary.
 */
export interface MeshView {
  /** `replica`: the connection reads a plain read replica of a member. */
  self: MultimasterNodeKind
  mesh: Mesh
  /** The members of the mesh (no read replicas). */
  members: MeshMember[]
  /** The read replicas of the members. */
  replicas: MeshMember[]
  /** For a read replica: the replica itself and its primary (a member, with or without a report). */
  replica?: { member: MeshMember; primary?: MeshMember }
  /** The reports of the mesh: the nodes of this connection first, one report for each node. Members and read replicas. */
  reports: ConnectionReport[]
  /** The reports of the members only. */
  memberReports: ConnectionReport[]
  alerts: MultimasterAlert[]
  severity: MultimasterSeverity
  /** The `mm_status` of the worst member (of the read replica itself when no member reports). */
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
      ...(report.aliases && { aliases: report.aliases }),
      node: report.multimaster,
      configs: report.configs ?? null,
      ...(entry?.trends?.[report.nodeId] && { trend: entry.trends[report.nodeId] }),
      ...(entry?.traffic?.[report.nodeId] && { traffic: entry.traffic[report.nodeId] }),
    }]
    : []))

/** A connection whose last read found a member of a mesh or a read replica of a member. */
export const isMultimasterEntry = (entry: MultimasterConnectionEntry | undefined): boolean =>
  (entry?.payload?.nodes ?? []).some((report) => Boolean(report.multimaster))

/** Whether the connection is open and reads a multi-master node. */
export const selectIsMultimaster = (connectionId: string | undefined) => (state: StateWithMultimaster): boolean =>
  connectionId !== undefined
  && connectionsState(state)[connectionId]?.status === CONNECTED
  && isMultimasterEntry(connectionEntries(state)[connectionId])

/** The node of a report: its origin id, else its address. */
const nodeKeyOf = (report: MeshReport) => report.node.originId ?? `addr:${report.address}`

/**
 * The reports of every open connection, the reports of `connectionId` first.
 * Two connections to one node (two databases, or two host names of the node)
 * give one report: the node is its origin id.
 */
const openReports = (entries: Record<string, MultimasterConnectionEntry>, connections: ValkeyConnectionsState, connectionId: string) => {
  const ids = [connectionId, ...Object.keys(entries).filter((id) => id !== connectionId)]
  const seen = new Set<string>()
  return ids
    .filter((id) => connections[id]?.status === CONNECTED)
    .flatMap((id) => reportsOf(id, entries[id]))
    .filter((report) => (seen.has(nodeKeyOf(report)) ? false : (seen.add(nodeKeyOf(report)), true)))
}

/** The kind of the nodes of a connection: `replica` when each node it reads is a read replica. */
export const kindOfEntry = (connectionId: string, entry: MultimasterConnectionEntry | undefined): MultimasterNodeKind | undefined => {
  const reports = reportsOf(connectionId, entry)
  if (reports.length === 0) return undefined
  return reports.every((r) => r.node.kind === "replica") ? "replica" : "member"
}

/** The kind of the nodes of an open connection, undefined when it is not multi-master. */
export const selectMultimasterKind = (connectionId: string | undefined) => (state: StateWithMultimaster): MultimasterNodeKind | undefined =>
  (selectIsMultimaster(connectionId)(state) ? kindOfEntry(connectionId!, connectionEntries(state)[connectionId!]) : undefined)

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
  const ownNodes = new Set(own.map(nodeKeyOf))
  const ownKeys = new Set(all.filter((r) => ownNodes.has(nodeKeyOf(r))).map((r) => r.key))
  const mesh = mergeMeshes(buildMeshes(all).filter((m) => m.reportKeys.some((key) => ownKeys.has(key))))
  const inMesh = new Set(mesh.reportKeys)
  const reports = all.filter((r) => inMesh.has(r.key))
  const memberReports = reports.filter((r) => r.node.kind === "member")
  const self: MultimasterNodeKind = own.every((r) => r.node.kind === "replica") ? "replica" : "member"
  const ownReplica = self === "replica" ? mesh.members.find((m) => m.reportKey !== undefined && ownKeys.has(m.reportKey)) : undefined
  const alerts = [
    ...reports.flatMap((r) => multimasterAlerts(r.node, r.configs, r.address, r.trend)),
    ...meshAlerts(reports),
  ].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
  const ranked = memberReports.length > 0 ? memberReports : reports
  const worst = ranked.reduce((w, r) => (SEVERITY_RANK[statusSeverity(r.node.status)] > SEVERITY_RANK[statusSeverity(w.node.status)] ? r : w))
  const reportConnections = new Set(reports.map((r) => r.connectionId))
  const fetched = [...reportConnections].map((id) => entries[id]?.payload?.fetchedAt).filter((t): t is number => t !== undefined)
  return {
    self,
    mesh,
    members: mesh.members.filter((m) => m.kind === "member"),
    replicas: mesh.members.filter((m) => m.kind === "replica"),
    ...(ownReplica && {
      replica: { member: ownReplica, primary: mesh.members.find((m) => m.id === ownReplica.primaryId) },
    }),
    reports,
    memberReports,
    alerts,
    severity: worstSeverity([...alerts.map((a) => a.severity), ...memberReports.map((r) => statusSeverity(r.node.status))]),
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
