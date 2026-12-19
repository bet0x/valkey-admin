import { createSelector } from "@reduxjs/toolkit"
import { CONNECTED, DISCONNECTING, NOT_CONNECTED, VALKEY } from "@common/src/constants.ts"
import {
  buildMeshes, digestAgreement, meshAlerts, multimasterAlerts, statusSeverity, worstSeverity,
  type DigestAgreement, type Mesh, type MeshMember, type MeshReport, type MultimasterAlert, type MultimasterNodeKind,
  type MultimasterNodeReport, type MultimasterSeverity
} from "@common/src/multimaster.ts"
import type { MultimasterConnectionEntry, MultimasterHistoryEntry, MultimasterState, NodeIdentity, NodeTraffic } from "./multimasterSlice"
import type { ConnectionState, ValkeyConnectionsState } from "@/state/valkey-features/connection/connectionSlice"

type StateWithMultimaster = {
  [VALKEY.MULTIMASTER.name]: MultimasterState
  [VALKEY.CONNECTION.name]: { connections: ValkeyConnectionsState }
}

/**
 * The state of the link of Valkey Admin to the node of a connection:
 * `reconnecting` while the automatic reconnect runs, `down` when the
 * connection broke and no retry runs (yet), `closed` when the user closed it
 * or never opened it.
 */
export type LinkState = "connected" | "reconnecting" | "down" | "closed"

export const linkStateOf = (connection: ConnectionState | undefined): LinkState => {
  if (!connection) return "closed"
  if (connection.status === CONNECTED) return "connected"
  if (connection.reconnect?.isRetrying) return "reconnecting"
  if (connection.userDisconnected || connection.status === NOT_CONNECTED || connection.status === DISCONNECTING) return "closed"
  return "down"
}

/** One node that a connection reads, as a mesh report, with the connection that reads it. */
export interface ConnectionReport extends MeshReport {
  connectionId: string
  nodeId: string
  /** The live traffic of the node over the last reads of the connection. */
  traffic?: NodeTraffic
  /**
   * The node does not answer: the connection is down or reconnecting, or the
   * last read failed. The report is its last good read, with no links and no
   * rates (the peers tell the state of the links); it names the node, and
   * gives no alert, status or digest.
   */
  stale?: boolean
  /** The link of Valkey Admin to the node (`connected` when absent). */
  linkState?: LinkState
  /** Epoch ms of the last good read of a stale report. */
  staleSince?: number
}

/** The connection of a member that no open connection reads, found by the node identity of the connection. */
export interface MemberConnection {
  connectionId: string
  /** `host:port` of the connection, as the user gave it. */
  address: string
  linkState: LinkState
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
  /** The link of Valkey Admin to the node of this connection. */
  linkState: LinkState
  /** The connections of the members that no report names, by member id (see `memberConnections`). */
  connectionOf: Record<string, MemberConnection>
}

const SEVERITY_RANK: Record<MultimasterSeverity, number> = { ok: 0, info: 1, warning: 2, critical: 3 }

const NO_ENTRIES: Record<string, MultimasterConnectionEntry> = {}

const multimasterState = (state: StateWithMultimaster) => state[VALKEY.MULTIMASTER.name]
const connectionEntries = (state: StateWithMultimaster) => multimasterState(state)?.connections ?? NO_ENTRIES
const connectionsState = (state: StateWithMultimaster) => state[VALKEY.CONNECTION.name].connections
const NO_IDENTITIES: Record<string, NodeIdentity> = {}
const identitiesState = (state: StateWithMultimaster) => multimasterState(state)?.identities ?? NO_IDENTITIES

/** The node identity of each standalone connection (see `NodeIdentity`). */
export const selectIdentities = identitiesState

export const selectMultimasterEntry = (connectionId: string) => (state: StateWithMultimaster): MultimasterConnectionEntry | undefined =>
  connectionEntries(state)[connectionId]

export const selectMultimasterPagesOpen = (state: StateWithMultimaster): boolean => (multimasterState(state)?.openPages ?? 0) > 0

export const selectMultimasterHistory = (key: string) => (state: StateWithMultimaster): MultimasterHistoryEntry | undefined =>
  multimasterState(state)?.history[key]

/** The multi-master nodes of one connection read, as mesh reports. A plain Valkey gives none. */
export const reportsOf = (
  connectionId: string, entry: MultimasterConnectionEntry | undefined, linkState: LinkState = "connected",
): ConnectionReport[] =>
  (entry?.payload?.nodes ?? []).flatMap((report) => {
    if (!report.multimaster) return []
    const stale = linkState !== "connected" || report.staleSince !== undefined
    return [{
      key: `${connectionId}|${report.nodeId}`,
      connectionId,
      nodeId: report.nodeId,
      address: report.address,
      ...(report.aliases && { aliases: report.aliases }),
      ...(report.runId && { runId: report.runId }),
      node: stale ? { ...report.multimaster, links: [], autoMeshEntries: [] } : report.multimaster,
      configs: report.configs ?? null,
      ...(entry?.trends?.[report.nodeId] && { trend: entry.trends[report.nodeId] }),
      ...(entry?.traffic?.[report.nodeId] && { traffic: stale ? { ops: entry.traffic[report.nodeId].ops } : entry.traffic[report.nodeId] }),
      ...(stale && { stale: true, staleSince: report.staleSince ?? entry?.payload?.fetchedAt }),
      ...(linkState !== "connected" && { linkState }),
    }]
  })

/** A connection whose last read found a member of a mesh or a read replica of a member. */
export const isMultimasterEntry = (entry: MultimasterConnectionEntry | undefined): boolean =>
  (entry?.payload?.nodes ?? []).some((report) => Boolean(report.multimaster))

/** Whether the connection reads a multi-master node, and is open or comes back by itself (reconnecting or down, not closed). */
export const selectIsMultimaster = (connectionId: string | undefined) => (state: StateWithMultimaster): boolean =>
  connectionId !== undefined
  && linkStateOf(connectionsState(state)[connectionId]) !== "closed"
  && isMultimasterEntry(connectionEntries(state)[connectionId])

/** The node of a report: its origin id, else its address. */
const nodeKeyOf = (report: MeshReport) => report.node.originId ?? `addr:${report.address}`

/**
 * The reports of every connection that is open or comes back by itself, the
 * reports of `connectionId` first, then the connected ones. A connection that
 * is down or reconnecting gives stale reports (see `ConnectionReport.stale`).
 * Two connections to one node (two databases, or two host names of the node)
 * give one report: the node is its origin id, and a good read wins over a
 * stale one. Two reports with one origin id and two run ids are two nodes
 * with the same origin id (a fault): both stay, for the duplicate alert.
 */
const openReports = (entries: Record<string, MultimasterConnectionEntry>, connections: ValkeyConnectionsState, connectionId: string) => {
  const others = Object.keys(entries).filter((id) => id !== connectionId)
  const connectedFirst = [
    ...others.filter((id) => linkStateOf(connections[id]) === "connected"),
    ...others.filter((id) => linkStateOf(connections[id]) !== "connected"),
  ]
  const kept: ConnectionReport[] = []
  const reports = [connectionId, ...connectedFirst]
    .filter((id) => linkStateOf(connections[id]) !== "closed")
    .flatMap((id) => reportsOf(id, entries[id], linkStateOf(connections[id])))
  for (const report of reports) {
    const same = kept.findIndex((k) => nodeKeyOf(k) === nodeKeyOf(report))
    if (same < 0) kept.push(report)
    else if (kept[same].stale && !report.stale) kept[same] = report
    else if (!kept[same].stale && !report.stale && report.runId && kept[same].runId && report.runId !== kept[same].runId) {
      if (!kept.some((k) => nodeKeyOf(k) === nodeKeyOf(report) && k.runId === report.runId)) kept.push(report)
    }
  }
  return kept
}

/** The address of a connection as the user gave it. */
const connectionAddress = (connection: ConnectionState) => `${connection.connectionDetails.host}:${connection.connectionDetails.port}`

/**
 * The connections of the members that no report names: a connection whose
 * node identity has the origin id of the member, or one of its address forms.
 * The mesh then names the member as the user does, and Connect opens that
 * connection again instead of a new one.
 */
const memberConnections = (
  members: MeshMember[], connections: ValkeyConnectionsState, identities: Record<string, NodeIdentity>,
): Record<string, MemberConnection> => {
  const found: Record<string, MemberConnection> = {}
  for (const member of members) {
    if (member.reportKey !== undefined) continue
    const forms = new Set([member.address, ...member.addresses].filter((a): a is string => Boolean(a)))
    const match = Object.entries(connections).find(([id, connection]) => {
      const identity = identities[id]
      if (identity?.originId && member.originId && identity.originId === member.originId) return true
      return forms.has(connectionAddress(connection)) || (identity?.addresses ?? []).some((a) => forms.has(a))
    })
    if (match) found[member.id] = { connectionId: match[0], address: connectionAddress(match[1]), linkState: linkStateOf(match[1]) }
  }
  return found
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
  identities: Record<string, NodeIdentity> = {},
): MeshView | undefined => {
  const linkState = linkStateOf(connections[connectionId])
  if (linkState === "closed") return undefined
  const own = reportsOf(connectionId, entries[connectionId], linkState)
  if (own.length === 0) return undefined
  const all = openReports(entries, connections, connectionId)
  const ownNodes = new Set(own.map(nodeKeyOf))
  const ownKeys = new Set(all.filter((r) => ownNodes.has(nodeKeyOf(r))).map((r) => r.key))
  const mesh = mergeMeshes(buildMeshes(all).filter((m) => m.reportKeys.some((key) => ownKeys.has(key))))
  const inMesh = new Set(mesh.reportKeys)
  const meshOrigins = new Set(mesh.members.map((m) => m.originId).filter(Boolean))
  const reports = all.filter((r) => inMesh.has(r.key) || (!r.stale && r.node.originId !== undefined && meshOrigins.has(r.node.originId)))
  const fresh = reports.filter((r) => !r.stale)
  const memberReports = fresh.filter((r) => r.node.kind === "member")
  const self: MultimasterNodeKind = own.every((r) => r.node.kind === "replica") ? "replica" : "member"
  const ownReplica = self === "replica" ? mesh.members.find((m) => m.reportKey !== undefined && ownKeys.has(m.reportKey)) : undefined
  const unreachable: MultimasterAlert[] = reports.filter((r) => r.stale).map((r) => ({
    code: "node_unreachable",
    severity: "warning",
    node: r.address,
    message: `${r.address} does not answer: ${r.linkState === "reconnecting" ? "Valkey Admin reconnects to it" : "its connection is down"}. `
      + "Its box shows its last read; the peers show the state of its links.",
  }))
  const alerts = [
    ...unreachable,
    ...fresh.flatMap((r) => multimasterAlerts(r.node, r.configs, r.address, r.trend)),
    ...meshAlerts(fresh),
  ].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
  const ranked = memberReports.length > 0 ? memberReports : fresh.length > 0 ? fresh : reports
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
    digest: digestAgreement(fresh),
    ...(fetched.length > 0 && { fetchedAt: Math.min(...fetched) }),
    errors: (entries[connectionId]?.payload?.nodes ?? []).filter((n) => n.error),
    linkState,
    connectionOf: memberConnections(mesh.members, connections, identities),
  }
}

const meshViewCache = new Map<string, (state: StateWithMultimaster) => MeshView | undefined>()

/** The memoized mesh view of a connection (see `meshViewOf`). */
export const selectMeshView = (connectionId: string) => {
  if (!meshViewCache.has(connectionId)) {
    meshViewCache.set(connectionId, createSelector(
      [connectionEntries, connectionsState, identitiesState],
      (entries, connections, identities) => meshViewOf(entries, connections, connectionId, identities),
    ))
  }
  return meshViewCache.get(connectionId)!
}

/** The severity of the mesh of a connection, for the sidebar dot. Undefined when the connection is not multi-master. */
export const selectMeshSeverity = (connectionId: string | undefined) => (state: StateWithMultimaster): MultimasterSeverity | undefined =>
  (connectionId === undefined ? undefined : selectMeshView(connectionId)(state)?.severity)

/** The address forms of a connection: its identity, else its own `host:port`. */
const formsOf = (connection: ConnectionState, identity: NodeIdentity | undefined) =>
  new Set([connectionAddress(connection), ...(identity?.addresses ?? [])])

/**
 * The other connections to the node of a connection: the same origin id, the
 * same run id, or a common address form (as the node identities give them).
 * Two connections to two databases of one node count too.
 */
export const sameNodeConnections = (
  connectionId: string, connections: ValkeyConnectionsState, identities: Record<string, NodeIdentity>,
): string[] => {
  const connection = connections[connectionId]
  if (!connection) return []
  const identity = identities[connectionId]
  const forms = formsOf(connection, identity)
  return Object.entries(connections).filter(([id, other]) => {
    if (id === connectionId) return false
    const theirs = identities[id]
    if (identity?.originId && theirs?.originId === identity.originId) return true
    if (identity?.runId && theirs?.runId === identity.runId) return true
    return [...formsOf(other, theirs)].some((form) => forms.has(form))
  }).map(([id]) => id)
}

const sameNodeCache = new Map<string, (state: StateWithMultimaster) => string[]>()

/** The memoized `sameNodeConnections` of a connection. */
export const selectSameNodeConnections = (connectionId: string) => {
  if (!sameNodeCache.has(connectionId)) {
    sameNodeCache.set(connectionId, createSelector(
      [connectionsState, identitiesState],
      (connections, identities) => sameNodeConnections(connectionId, connections, identities),
    ))
  }
  return sameNodeCache.get(connectionId)!
}

/**
 * The connection that reads the node at `address` (a peer address from INFO,
 * or a `host:port`), by connection address or node identity, if one exists.
 */
export const connectionForAddress = (
  address: string, connections: ValkeyConnectionsState, identities: Record<string, NodeIdentity>,
): string | undefined =>
  Object.entries(connections).find(([id, connection]) =>
    connectionAddress(connection) === address || (identities[id]?.addresses ?? []).includes(address))?.[0]
