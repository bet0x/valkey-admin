import { buildConnectionId, normalizeEndpoint } from "@common/src/connection-id.ts"
import {
  pendingFramesOf, type DigestAgreement, type MeshEdge, type MultimasterAlertCode, type MultimasterLink
} from "@common/src/multimaster.ts"
import type { ConnectionReport, MeshView } from "@/state/valkey-features/multimaster/multimasterSelectors"

const numberFormat = new Intl.NumberFormat("en")

export const fmtNumber = (n: number | undefined) => (n === undefined ? "—" : numberFormat.format(n))
export const fmtMs = (n: number | undefined) => (n === undefined ? "—" : `${numberFormat.format(n)} ms`)
/** µs as ms with 2 decimals. */
export const fmtUsAsMs = (n: number | undefined) => (n === undefined ? "—" : `${(n / 1000).toFixed(2)} ms`)
export const fmtSeconds = (n: number | undefined) => (n === undefined ? "—" : `${numberFormat.format(n)} s`)
/** The first 8 hex digits of an origin id. */
export const shortOrigin = (id: string | undefined) => (id ? `${id.slice(0, 8)}…` : "—")

export type LinkTone = "up" | "syncing" | "down" | "none"

/** The colour class of a link: up, full sync or repair, down, or no report (the node of that side is not connected). */
export const linkTone = (link: MultimasterLink | undefined): LinkTone =>
  !link ? "none" : !link.up ? "down" : link.fullsyncRequired || link.repairPending ? "syncing" : "up"

export interface Pair { a: string; b: string; ab?: MeshEdge; ba?: MeshEdge }

/** The links of a mesh by pair of members: one line for both directions. */
export const pairsOf = (edges: MeshEdge[]): Pair[] => {
  const pairs = new Map<string, Pair>()
  for (const edge of edges) {
    const [a, b] = [edge.from, edge.to].sort()
    const key = `${a}\u0000${b}`
    const pair = pairs.get(key) ?? { a, b }
    if (edge.from === a) pair.ab = edge
    else pair.ba = edge
    pairs.set(key, pair)
  }
  return [...pairs.values()]
}

export interface LinkRow {
  from: string
  link: MultimasterLink
  /** `rreplay-pending-max-entries` of the node, when CONFIG GET answered and it is not 0. */
  pendingCap?: number
  /** The node is a plain replica (`mm_status:disabled`): its pending frames mean nothing. */
  plainReplica: boolean
}

const TONE_RANK = { down: 0, syncing: 1, none: 2, up: 3 } as const

/** The links of all reports, down links first. */
export const linkRows = (reports: ConnectionReport[]): LinkRow[] =>
  reports
    .flatMap((r) => {
      const cap = Number(r.configs?.["rreplay-pending-max-entries"])
      return r.node.links.map((link) => ({
        from: r.address,
        link,
        ...(cap > 0 && { pendingCap: cap }),
        plainReplica: r.node.status === "disabled",
      }))
    })
    .sort((x, y) => TONE_RANK[linkTone(x.link)] - TONE_RANK[linkTone(y.link)]
      || x.from.localeCompare(y.from) || x.link.address.localeCompare(y.link.address))

/** The summary numbers of the Topology tab. */
export const topologySummary = (view: MeshView) => {
  const links = view.reports.flatMap((r) => r.node.links)
  const lags = links.map((l) => l.replayLagMs).filter((n): n is number => n !== undefined)
  return {
    reporting: view.reports.length,
    members: view.mesh.members.length,
    linksUp: links.filter((l) => l.up).length,
    links: links.length,
    pendingFrames: view.reports.reduce((sum, r) => sum + (pendingFramesOf(r.node) ?? 0), 0),
    maxLagMs: lags.length > 0 ? Math.max(...lags) : undefined,
  }
}

/**
 * A short text on the digest groups. It is a detail, not a verdict: the
 * digests differ for a moment while frames are in flight, and the server
 * confirms a divergence on its own (`mm_status:diverged`).
 */
export const digestGroupsText = (agreement: DigestAgreement) =>
  agreement.groups.length <= 1
    ? "All nodes that report have the same digest."
    : agreement.comparable
      ? `${agreement.groups.length} digest groups, with no frame in flight. The server raises diverged only after mm-divergence-confirm-time.`
      : `${agreement.groups.length} digest groups while frames are in flight: this is normal until the nodes catch up.`

/** A node with no link that names an origin and an age of 60 s or more: an old origin id after a restart (val-specs T-242). */
export const isStaleOrigin = (address: string | undefined, ageSeconds: number | undefined) =>
  address === undefined && (ageSeconds ?? 0) >= 60

export type ConfigAgreement = "equal" | "differs" | "mismatch" | "unknown"

/** Whether the nodes that answered `CONFIG GET` have one value of a config. `mismatch`: a config that must be equal differs. */
export const configAgreement = (values: (string | undefined)[], mustMatch: boolean): ConfigAgreement => {
  const known = values.filter((v): v is string => v !== undefined)
  if (known.length < 2) return "unknown"
  if (new Set(known).size === 1) return "equal"
  return mustMatch ? "mismatch" : "differs"
}

/** The title of each alert and the INFO field or config that raises it. */
export const ALERT_INFO: Record<MultimasterAlertCode, { title: string; field: string }> = {
  diverged: { title: "Digest diverged", field: "mm_status, mm_origin_<n> digest=diverged" },
  queue_full: { title: "Writes refused: queue full", field: "mm_status=queue_full" },
  clock_skew_refusing: { title: "Writes refused: clock skew", field: "mm_clock_skew_refusing" },
  link_down: { title: "Link down", field: "master_<n> state" },
  no_peers: { title: "No peers", field: "mm_status=no_peers" },
  syncing: { title: "Full sync or repair", field: "replay_fullsync_required, repair_pending, mm_status" },
  flow_hold: { title: "Client writes held", field: "mm_flow_holding" },
  clock_skew: { title: "Clock skew", field: "mm_clock_skew_us" },
  ops_log_high: { title: "Op log near its limit", field: "mm_ops_entries, multi-master-ops-max-entries" },
  origin_silent: { title: "Origin silent", field: "mm_origin_<n> age" },
  origin_stale: { title: "Stale origin", field: "mm_origin_<n> age, no link names the origin" },
  frames_dropped: { title: "Frames dropped from queues", field: "growth of upstream_runtime_replay_pending_dropped, rreplay_ranges_overflow" },
  stream_tag_conflict: { title: "Stream tag conflict", field: "growth of mm_stream_tag_conflicts" },
  config_mismatch: { title: "Config differs", field: "CONFIG GET" },
  mixed_versions: { title: "Mixed versions", field: "master_<n> mm_<feature>_unsupported" },
  gc_by_age_only: { title: "Mesh not closed", field: "mm_mesh_closed=0" },
  replica_of_mm: { title: "Plain replica", field: "mm_status=disabled" },
}

/** `host:port` (also `[v6]:port`) as a host and a port. */
export const splitAddress = (address: string): { host: string; port: string } | undefined => {
  const at = address.lastIndexOf(":")
  if (at <= 0) return undefined
  return { host: address.slice(0, at).replace(/^\[(.*)\]$/, "$1"), port: address.slice(at + 1) }
}

/** The connection id of the connection that a peer address gets, with the database of the current connection. */
export const peerConnectionId = (address: string, db: number): string | undefined => {
  const parts = splitAddress(address)
  if (!parts) return undefined
  try {
    const { host, port } = normalizeEndpoint(parts.host, parts.port)
    return buildConnectionId(host, port, db)
  } catch {
    return undefined
  }
}

/** Above this many members the links table comes first and the graph is folded. */
export const GRAPH_MAX_MEMBERS = 4
