import { formatBytes } from "@common/src/bytes-conversion"
import { buildConnectionId, normalizeEndpoint } from "@common/src/connection-id.ts"
import {
  duplicateOrigins, type DigestAgreement, type MultimasterConfigSpec, type Mesh, type MeshEdge, type MeshMember,
  type MultimasterAlertCode, type MultimasterLink,
  type MultimasterReplica
} from "@common/src/multimaster.ts"
import type { ConnectionReport, MeshView } from "@/state/valkey-features/multimaster/multimasterSelectors"

const numberFormat = new Intl.NumberFormat("en")

export const fmtNumber = (n: number | undefined) => (n === undefined ? "—" : numberFormat.format(n))

const compactFormat = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })

/** A rate in short form: `5.1k f/s`, `1.2M B/s`, `40k ops/s`. */
export const fmtRate = (n: number | undefined, unit: "f/s" | "B/s" | "ops/s") =>
  n === undefined ? "—" : `${compactFormat.format(n < 10 ? Math.round(n * 10) / 10 : Math.round(n))} ${unit}`

/** What a rate means in words, for screen readers and titles. */
export const rateWords = (n: number | undefined, unit: "frames" | "bytes" | "operations") =>
  n === undefined ? `no ${unit} per second yet` : `${numberFormat.format(Math.round(n))} ${unit} per second`

/** A rate as a short number: `2.0K`, `16.4K`, `950`, `0.5`. */
export const fmtCompact = (n: number | undefined) => {
  if (n === undefined) return "—"
  if (n < 10) return String(Math.round(n * 10) / 10)
  if (n < 1000) return String(Math.round(n))
  return new Intl.NumberFormat("en", { notation: "compact", minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n)
}

/**
 * How the graph shows one lane: `particles` dots (or dashes) along it, and the
 * stroke `weight` of its line in px. `speed` (px per second) is the same for
 * each lane, slower while the sender holds its writes: the rate shows as the
 * density and the weight, not as the speed.
 */
export interface Flow {
  particles: number
  weight: number
  speed: number
}

/** At most this many particles on one lane. */
export const MAX_PARTICLES = 6
/** The speed of the particles, px per second. */
export const FLOW_SPEED = 40
/** The speed while flow control holds the writes of the sender. */
export const HELD_SPEED = 14
/** The stroke of a line with no rate, px. */
export const BASE_WEIGHT = 2

/** The tenfolds of a rate (bytes count as frames of 64 bytes), 0 below 1. */
const levelOf = (perSec: number, unit: "frames" | "bytes") => Math.max(0, Math.log10(unit === "bytes" ? perSec / 64 : perSec))

/** The stroke of a line for its rate: 2 px, up to 3.5 px at 10,000 frames per second. */
export const weightOf = (perSec: number | undefined, unit: "frames" | "bytes" = "frames") =>
  perSec === undefined || !(perSec > 0) ? BASE_WEIGHT : BASE_WEIGHT + Math.min(1.5, levelOf(perSec, unit) * 0.375)

/**
 * The flow of a lane for a rate: none when idle or not known; else 1
 * particle, and 1.5 more for each tenfold of the rate, up to
 * `MAX_PARTICLES`. Bytes count as frames of 64 bytes.
 */
export const flowOf = (perSec: number | undefined, unit: "frames" | "bytes", held = false): Flow | undefined => {
  if (perSec === undefined || !(perSec > 0)) return undefined
  const particles = Math.min(MAX_PARTICLES, 1 + Math.floor(levelOf(perSec, unit) * 1.5))
  return { particles, weight: weightOf(perSec, unit), speed: held ? HELD_SPEED : FLOW_SPEED }
}

/**
 * The frames per second from the member of `edge.from` to the member of
 * `edge.to`: `replay_rx_frames` of the receiver when its server counts each
 * frame there (`rxCountsAll`), else `replay_tx_frames` of the sender, else
 * `replay_rx_frames` of the receiver when an older server counts some frames.
 */
export const laneRate = (sender: ConnectionReport | undefined, edge: MeshEdge | undefined,
  receiver: ConnectionReport | undefined, back: MeshEdge | undefined): number | undefined => {
  const rx = receiver && back ? receiver.traffic?.rates?.links[back.link.address]?.rxPerSec : undefined
  if (back?.link.rxCountsAll && rx !== undefined) return rx
  if (sender && edge) return sender.traffic?.rates?.links[edge.link.address]?.txPerSec
  if (back && (back.link.rxFrames ?? 0) > 0) return rx
  return undefined
}

/**
 * The bytes per second from a primary to its read replica: the `slave<n>`
 * offset on the primary, else `slave_repl_offset` on the replica.
 */
export const replicaRate = (primary: ConnectionReport | undefined, replica: MeshMember, own: ConnectionReport | undefined) => {
  const lines = primary?.traffic?.rates?.replicas ?? {}
  const address = [replica.address, ...replica.addresses].find((a) => a !== undefined && a in lines)
  return address !== undefined ? lines[address] : own?.traffic?.rates?.fromPrimary
}
export const fmtMs = (n: number | undefined) => (n === undefined ? "—" : `${numberFormat.format(n)} ms`)
/** µs as ms with 2 decimals. */
export const fmtUsAsMs = (n: number | undefined) => (n === undefined ? "—" : `${(n / 1000).toFixed(2)} ms`)
/** Bytes as `1.5 KB`, a dash when the server does not report the value. */
export const fmtBytes = (n: number | undefined) => (n === undefined ? "—" : formatBytes(n))
export const fmtSeconds = (n: number | undefined) => (n === undefined ? "—" : `${numberFormat.format(n)} s`)
/** `last_io_seconds_ago` of a link: -1 means no input yet. */
export const fmtIoSeconds = (n: number | undefined) => (n !== undefined && n < 0 ? "never" : fmtSeconds(n))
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

/**
 * The address to show for a `host:port` that a node reports: the address of
 * the member that has this address form (the host of its connection), or of
 * the connection of the user to the member when no report names it
 * (`connectionOf`), else the address itself.
 */
export const displayAddresses = (mesh: Mesh, connectionOf: Record<string, { address: string }> = {}): Map<string, string> => {
  const out = new Map<string, string>()
  for (const member of mesh.members) {
    const name = connectionOf[member.id]?.address ?? member.address
    if (!name) continue
    for (const form of member.addresses) if (!out.has(form)) out.set(form, name)
  }
  return out
}

export interface LinkRow {
  from: string
  /** The member at the other end of the link, by the address of its connection when it has one. */
  to: string
  link: MultimasterLink
  /** `rreplay-pending-max-entries` of the node, when CONFIG GET answered and it is not 0. */
  pendingCap?: number
  /** Frames per second that the node sends on the link (`replay_tx_frames`), from its last two reads. */
  outPerSec?: number
  /** Frames per second that the node gets on the link (`replay_rx_frames`), from its last two reads. */
  inPerSec?: number
}

const TONE_RANK = { down: 0, syncing: 1, none: 2, up: 3 } as const

/** The links of all reports, down links first. `names` gives the member address of each address form (`displayAddresses`). */
export const linkRows = (reports: ConnectionReport[], names: Map<string, string> = new Map()): LinkRow[] =>
  reports
    .flatMap((r) => {
      const cap = Number(r.configs?.["rreplay-pending-max-entries"])
      return r.node.links.map((link) => ({
        from: r.address,
        to: names.get(link.address) ?? link.address,
        link,
        ...(cap > 0 && { pendingCap: cap }),
        outPerSec: r.traffic?.rates?.links[link.address]?.txPerSec,
        inPerSec: r.traffic?.rates?.links[link.address]?.rxPerSec,
      }))
    })
    .sort((x, y) => TONE_RANK[linkTone(x.link)] - TONE_RANK[linkTone(y.link)]
      || x.from.localeCompare(y.from) || x.to.localeCompare(y.to))

export interface ReadReplicaRow {
  /** The primary member, by the address of its connection. */
  primary: string
  member: MeshMember
  /** The `slave<n>` line of the primary for this replica, when the primary reports. */
  line?: MultimasterReplica
  /** Bytes that the replica has not processed: `master_repl_offset` of the primary minus the offset of its `slave<n>` line. */
  offsetLag?: number
}

/** The read replicas of the mesh, under their primary, with the replication line of the primary when it reports. */
export const readReplicaRows = (view: MeshView): ReadReplicaRow[] => {
  const byId = new Map(view.mesh.members.map((m) => [m.id, m]))
  const reportOf = new Map(view.reports.map((r) => [r.key, r]))
  return view.replicas.map((member) => {
    const primary = member.primaryId ? byId.get(member.primaryId) : undefined
    const primaryReport = primary?.reportKey ? reportOf.get(primary.reportKey) : undefined
    const line = primaryReport?.node.replicas
      .find((r) => (member.originId && r.uuid === member.originId) || member.addresses.includes(r.address))
    const offsetLag = line?.offset !== undefined && primaryReport?.node.replOffset !== undefined
      ? Math.max(0, primaryReport.node.replOffset - line.offset)
      : undefined
    return { primary: primary?.address ?? "—", member, ...(line && { line }), ...(offsetLag !== undefined && { offsetLag }) }
  }).sort((x, y) => x.primary.localeCompare(y.primary) || (x.member.address ?? "").localeCompare(y.member.address ?? ""))
}

/** The summary numbers of the Topology tab. */
export const topologySummary = (view: MeshView) => {
  const links = view.memberReports.flatMap((r) => r.node.links)
  const lags = links.map((l) => l.replayLagMs).filter((n): n is number => n !== undefined)
  return {
    reporting: view.memberReports.length,
    members: view.members.length,
    replicas: view.replicas.length,
    linksUp: links.filter((l) => l.up).length,
    links: links.length,
    pendingFrames: view.memberReports.reduce((sum, r) => sum + r.node.pendingFrames, 0),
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

/**
 * The verdict of a config over the nodes: `equal`, `differs` (a free config),
 * `mismatch` (a config that must be the same on all nodes), `per-node` (each
 * node has its own value: no comparison), `duplicate` (two nodes with one
 * effective origin id), `unknown` (fewer than two nodes read it).
 */
export type ConfigVerdict = "equal" | "differs" | "mismatch" | "per-node" | "duplicate" | "unknown"

/** One value of the Configuration tab. */
export interface ConfigCell {
  /** The value that `CONFIG GET` gave, undefined when not read. */
  value?: string
  text: string
  /** The feature is off or the config has no effect on this node now: the text is grey. */
  inactive?: boolean
  /** False when the config has no effect on this node (cluster mode only, or needs another config): not compared. */
  applies?: false
  /** Why it has no effect, or what the empty value means. */
  note?: string
}

/** The value of a config on one node, with what it means when it is empty or does not apply. */
export const configCell = (spec: MultimasterConfigSpec, report: ConnectionReport): ConfigCell => {
  const value = report.configs?.[spec.name]
  if (value === undefined) return { text: "—" }
  if (spec.clusterOnly && !report.node.cluster) {
    const note = "Only for cluster mode: no effect on a standalone node."
    return { value, text: value === "" ? "only for cluster mode" : value, inactive: true, applies: false, note }
  }
  if (spec.needs && report.configs?.[spec.needs] === "") {
    return { value, text: value === "" ? "\"\"" : value, inactive: true, applies: false, note: `Applies only when ${spec.needs} is set.` }
  }
  if (value === "" && spec.emptyMeans) return { value, text: spec.emptyMeans, inactive: true, note: `Empty: ${spec.emptyMeans}.` }
  return { value, text: value === "" ? "\"\"" : value }
}

/** The verdict of a config over the nodes that answered `CONFIG GET` (values that do not apply are left out). */
export const configVerdict = (spec: MultimasterConfigSpec, reports: ConnectionReport[]): ConfigVerdict => {
  if (spec.name === "multi-master-origin-id" && duplicateOrigins(reports).size > 0) return "duplicate"
  if (spec.scope === "per-node") return "per-node"
  const known = reports.map((r) => configCell(spec, r)).filter((c) => c.value !== undefined && c.applies !== false).map((c) => c.value!)
  if (known.length < 2) return "unknown"
  if (new Set(known).size === 1) return "equal"
  return spec.scope === "same" ? "mismatch" : "differs"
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
  primary_link_down: { title: "Replica link to its primary down", field: "master_link_status of the read replica" },
  node_unreachable: { title: "Node does not answer", field: "the connection of Valkey Admin to the node" },
  duplicate_origin: { title: "Two nodes with one origin id", field: "mm_origin_id and run_id of the nodes, multi-master-origin-id" },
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
