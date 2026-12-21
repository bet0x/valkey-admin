/**
 * Multi-master (active-active) state of a Valkey node, from its INFO.
 *
 * A multi-master build of Valkey adds the `# Multimaster` INFO section (a
 * default section) with a health summary, one `master_<n>` line for each peer
 * link and one `mm_origin_<n>` line for each origin that the node knows. A
 * plain Valkey has no such section: `parseMultimasterInfo` then returns
 * `undefined`, and no multi-master view or alert applies.
 *
 * A node with the section is a member of a mesh (an active replica), or a
 * plain read replica of a member (`mm_status:disabled`, a replica that
 * follows the multi-master rules of its primary: `mm_rules:1`). A node with
 * `mm_status:disabled` that is not such a replica (a former replica, or a
 * node that loaded the RDB of a member) is treated as a plain Valkey.
 *
 * A server that knows `MULTIMASTER PEERS` gives the links and the origins as
 * a typed reply: `multimasterFromFields` then takes them from that reply (see
 * `peersReplyFields`) and not from the `master_<n>` and `mm_origin_<n>` text
 * lines. An older server answers "unknown subcommand": the text lines stay
 * the source.
 *
 * The server, the collector, the MCP server and the frontend read the state
 * only through this file, so they show the same fields and the same alerts.
 * This file has no Node import, so the frontend can use it.
 */

/** The values of `mm_status`, from the server's health summary, best first. */
export const MULTIMASTER_STATUSES = [
  "ok", "disabled", "no_peers", "syncing", "degraded", "loading", "merging", "diverged", "queue_full", "clock_skew",
] as const

export type MultimasterStatus = (typeof MULTIMASTER_STATUSES)[number]

export type MultimasterSeverity = "ok" | "info" | "warning" | "critical"

const SEVERITY_RANK: Record<MultimasterSeverity, number> = { ok: 0, info: 1, warning: 2, critical: 3 }

const STATUS_SEVERITY: Record<MultimasterStatus, MultimasterSeverity> = {
  ok: "ok",
  disabled: "info",
  no_peers: "warning",
  syncing: "warning",
  degraded: "warning",
  loading: "warning",
  merging: "warning",
  diverged: "critical",
  queue_full: "critical",
  clock_skew: "critical",
}

const isKnownStatus = (status: string): status is MultimasterStatus => Object.hasOwn(STATUS_SEVERITY, status)

/** The severity of an `mm_status` value. A value that this version does not know is a warning. */
export const statusSeverity = (status: string): MultimasterSeverity => (isKnownStatus(status) ? STATUS_SEVERITY[status] : "warning")

/** The more severe of two severities. */
export const worseSeverity = (a: MultimasterSeverity, b: MultimasterSeverity): MultimasterSeverity =>
  (SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a)

/** The most severe of a list of severities, `ok` for an empty list. */
export const worstSeverity = (severities: MultimasterSeverity[]): MultimasterSeverity => severities.reduce(worseSeverity, "ok")

/** One peer link of a node: a `master_<n>` line of INFO multimaster. */
export interface MultimasterLink {
  index: number
  host: string
  port: number
  /** `host:port` of the peer. */
  address: string
  /** `up`, `down` or `disconnected`. */
  state: string
  up: boolean
  /**
   * `active=1` of the line. A server that reports `offset_unit` sets it only
   * on the line of the primary stream (also while that link is down). An
   * older server sets it on every connected link.
   */
  active: boolean
  /**
   * The link to the primary of the replication stream of this node: `active=1`
   * on a server that reports `offset_unit`, else `master_host` and
   * `master_port` of INFO replication. The other links are forward links.
   */
  primaryStream: boolean
  /** `offset` of the line, in `offsetUnit`. Do not compare offsets of two units. */
  offset?: number
  /**
   * `offset_unit`: `bytes` on the line of the primary stream (a replication
   * offset), `clock` on the other lines (a replay id). Undefined on an older
   * server: then the unit of `offset` is not known.
   */
  offsetUnit?: "bytes" | "clock"
  /** Seconds since the last I/O on the link (since the last input while it is not up). -1: no input yet. */
  lastIoSeconds?: number
  /** `down_seconds`: 0 while the link is up, seconds since it stopped, -1 if it was never up. Undefined on an older server. */
  downSeconds?: number
  /**
   * `sync_in_progress` of `MULTIMASTER PEERS`: the stream link loads a full
   * sync now (always false on a forward link). Undefined when the links come
   * from the INFO text, which does not have it.
   */
  syncInProgress?: boolean
  /**
   * The server counts each frame that the link gets in `replay_rx_frames`
   * (a server that reports `offset_unit`). An older server counts only some
   * frames there.
   */
  rxCountsAll: boolean
  /** Apply lag of the peer on this link, in ms (`replay_lag_ms`). */
  replayLagMs?: number
  /** Frames sent to the peer that wait for its ACK. */
  pendingFrames: number
  /** Replay ids sent and not acknowledged (`replay_backlog`). */
  backlog?: number
  txFrames?: number
  rxFrames?: number
  ackFrames?: number
  /** Frames that the queue limit dropped (a repair follows). */
  pendingDropped?: number
  fullsyncRequests?: number
  fullsyncRequired: boolean
  repairPending: boolean
  replicatesFromUs?: boolean
  linksToUs?: boolean
  /** Origin id of the peer, when the link learned it. */
  origin?: string
  /** Wall clock of the peer minus the clock of this node, in µs, when a sample exists. */
  clockOffsetUs?: number
  /** Round trip of the clock sample, in µs, when a sample exists. */
  clockRttUs?: number
  /** The multi-master features that the peer does not support (an older version). */
  unsupported: string[]
}

/** A member of a mesh, or a plain read replica of a member. */
export type MultimasterNodeKind = "member" | "replica"

/** The primary of a node that replicates: INFO replication of a replica. */
export interface MultimasterPrimary {
  host: string
  port: number
  /** `host:port` of the primary, as the replica names it (`master_host`, `master_port`). */
  address: string
  /** `master_link_status`: `up` or `down`. */
  linkStatus?: string
  up: boolean
  /** `master_last_io_seconds_ago`. */
  lastIoSeconds?: number
  syncInProgress: boolean
  /** `slave_repl_offset`: the replication offset that the replica processed. */
  replicaOffset?: number
}

/** One replica of the node: a `slave<n>` line of INFO replication. */
export interface MultimasterReplica {
  index: number
  ip: string
  port: number
  address: string
  state: string
  offset?: number
  lagSeconds?: number
  /** The origin id of the replica (multi-master only). */
  uuid?: string
}

/** The digest state of an origin: equal, different now, or diverged (different for `mm-divergence-confirm-time`). */
export type OriginDigestState = "match" | "differ" | "diverged" | "unknown"

/** One origin that the node knows: an `mm_origin_<n>` line. */
export interface MultimasterOrigin {
  index: number
  id: string
  /** The node gets the frames of this origin on a direct link. */
  direct: boolean
  heartbeat: boolean
  gap: boolean
  /** Seconds since the progress of this origin last changed. */
  ageSeconds?: number
  digest: OriginDigestState
  /** Frames of this origin that wait (cluster mode: for a slot map). */
  waiting?: number
  clock?: number
  cover?: number
  gcBusy: boolean
  /** `epoch=`: the result of the epoch check with this origin (`match`, `differ`, ...). Undefined on an older server. */
  epoch?: string
  /** `epoch_last=`: the last epoch compared with this origin. */
  epochLast?: number
  /** `busy=`: the origin merges or has a repair sync in its queue (no divergence is confirmed with it). */
  busy?: boolean
  /**
   * `gc_settled=`: the GC of this node and of the origin have no work and
   * removed the same tombstones. Undefined on an older server.
   */
  gcSettled?: boolean
  /** `retiring=1`: a retired origin id whose progress waits until this node has all its frames. */
  retiring: boolean
}

/** One member of the automatic mesh table: an `mm_auto_mesh_<n>` line. */
export interface MultimasterMeshEntry {
  origin: string
  address: string
  state: string
  self: boolean
}

/** One peer cluster in cluster mode: an `mm_cluster_peer<n>` line. */
export interface MultimasterPeerCluster {
  index: number
  seed: string
  state: string
  primaries?: number
  slots?: number
  links?: number
  waitingFrames?: number
  mapAgeSeconds?: number
}

export interface MultimasterNode {
  /** A member of a mesh, or a plain read replica of a member (`mm_status:disabled`). */
  kind: MultimasterNodeKind
  /** `role` of INFO replication: `master` or `slave`. */
  role?: string
  /** The primary of the node, when it replicates (`master_host`). A member names its primary stream here. */
  primary?: MultimasterPrimary
  /** `master_repl_offset`: the replication offset of the node. */
  replOffset?: number
  /** `instantaneous_ops_per_sec` of INFO stats, when the read has that section. */
  opsPerSec?: number
  status: string
  severity: MultimasterSeverity
  ready: boolean
  synced: boolean
  peersConfigured: number
  peersConnected: number
  pendingFrames: number
  originId?: string
  activeReplica: boolean
  multiMaster: boolean
  rules: boolean
  noForward: boolean
  /** `none`, `up` or `down`. */
  globalLinkStatus?: string
  autoMesh: boolean
  /** Each node gets the frames of each other node on a direct link: GC by progress runs. */
  meshClosed?: boolean
  /** `mm_aof_reply_blocking`: `on` while replies wait for their AOF records on disk. */
  aofReplyBlocking?: string
  /** `mm_aof_offloaded_flushes`: AOF writes of the BIO thread (reply blocking). */
  aofOffloadedFlushes?: number
  ownerRole?: string
  /**
   * Where the links and the origins come from: `peers` (the typed reply of
   * `MULTIMASTER PEERS`) or `info` (the `master_<n>` and `mm_origin_<n>` text
   * lines, an older server or a read replica).
   */
  linkSource: "peers" | "info"
  links: MultimasterLink[]
  replicas: MultimasterReplica[]
  origins: MultimasterOrigin[]
  autoMeshEntries: MultimasterMeshEntry[]
  convergence: {
    digest?: string
    appliedDigest?: string
    contentDigest?: string
    divergenceDetected?: number
    divergenceRepairs?: number
    divergedOrigins: number
    mergeInProgress: boolean
    repairQueue?: number
    restartRepair: boolean
    /** `mm_epoch_flushes`: FLUSHDB/FLUSHALL that the open epochs took in without a new computation of the terms. */
    epochFlushes?: number
  }
  /** How a node joins and repairs links. Counters since start. */
  joins: {
    /** `mm_first_contact_requests`: requests of this node to a new upstream for a full sync with merge (first contact). */
    firstContactRequests?: number
    /** `mm_first_contact_merges`: merges of the data of a peer that asked this node (first contact or lost frames of a one-way link). */
    firstContactMerges?: number
    /** `mm_kept_replica_psyncs`: PSYNCs of a primary that is also a replica of this node, accepted after a full sync with merge. */
    keptReplicaPsyncs?: number
  }
  /** Bytes of the replication stream that the node did not send. Counters since start. */
  streamSaved: {
    /** `mm_echo_skip_frames` and `_bytes`: own frames of a replica left out of its stream. */
    echoFrames?: number
    echoBytes?: number
    /** `mm_loop_skip_frames` and `_bytes`: frames that came from the stream of the replica (a cycle of primaries), left out. */
    loopFrames?: number
    loopBytes?: number
  }
  flow: {
    control: boolean
    holding: boolean
    lagging: boolean
    /** `upstream host:port` or `replica ip:port`, the last link that lagged. */
    lagLink?: string
    /** `time` or `size`, while a link lags. */
    lagReason?: string
    linkLagMs?: number
    maxLagMs?: number
    holds?: number
    holdMs?: number
    postponed?: number
    requests?: number
    stalls?: number
    holdOrigins?: number
    loadingPeers?: number
    /** `mm_flow_stalled_peers`: peers that are stalled now (no sign on any link of this node for 2 s). */
    stalledPeers?: number
    /** `mm_flow_stalled_ids`: the origin ids of those peers. */
    stalledIds?: string
  }
  clock: {
    skewUs?: number
    skewPeers?: number
    refusing: boolean
    refusedWrites?: number
    mvccClockAheadUs?: number
  }
  stateSize: {
    keyClocks?: number
    elementClocks?: number
    gcBusy: boolean
    opsKeys?: number
    opsEntries?: number
    opsFolds?: number
    opsFolded?: number
    opsLost?: number
    /** `mm_ops_held_keys`: pending keys on hold now (late frames of a key with a long log, in a catch-up). */
    opsHeldKeys?: number
    /** `mm_ops_holds`: holds since start. */
    opsHolds?: number
    listKeys?: number
    streamLastIds?: number
    dedupeEntries?: number
  }
  frames: {
    staleRelayed?: number
    progressDropped?: number
    rangeDropped?: number
    rangesOverflow?: number
    pendingDropped?: number
    streamTagConflicts?: number
    typeConflicts?: number
  }
  /** The frames that the node gets, by path, and the frames sent as a reference (`MMREF`). Counters since start. */
  received: {
    streamFrames?: number
    peerFrames?: number
    refFrames?: number
    refSent?: number
    refWaits?: number
    refFallbacks?: number
    refViaSent?: number
    refViaDrops?: number
    /** Frames of this node that came back on the stream of its primary (dropped as copies). */
    echoFrames?: number
  }
  /** Cluster mode only. */
  cluster?: {
    peerClusters: MultimasterPeerCluster[]
    /** `none`, or `peer=...,state=...,bytes=...` of a merge that runs. */
    merge?: string
    movedLost?: number
    mergeFailures?: number
  }
  /** Every numeric `mm_*`, `mvcc_*`, `rreplay_*` and `upstream_runtime_*` field, for exports. */
  metrics: Record<string, number>
}

/**
 * The state of a link with the time since it stopped, from `down_seconds`:
 * `down for 12 s`, `down (never up)`, or the state alone (a link that is up,
 * or an older server without the field).
 */
export const linkStateText = (link: Pick<MultimasterLink, "state" | "up" | "downSeconds" | "syncInProgress">): string => {
  const sync = link.syncInProgress ? " (loads a full sync)" : ""
  if (link.up || link.downSeconds === undefined || link.downSeconds === 0) return `${link.state}${sync}`
  return link.downSeconds < 0 ? `${link.state} (never up)${sync}` : `${link.state} for ${link.downSeconds} s${sync}`
}

/** Fields of an INFO text, all sections in one map, as `parseInfo` does. */
export const infoFields = (text: string): Record<string, string> => {
  const fields: Record<string, string> = Object.create(null)
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue
    const idx = line.indexOf(":")
    if (idx === -1) continue
    fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return fields
}

/** The `a=1,b=2` value of a list line, as a map. A value can hold `=` or `:` but not `,`. */
export const parseInfoList = (value: string): Record<string, string> => {
  const out: Record<string, string> = Object.create(null)
  for (const part of value.split(",")) {
    const idx = part.indexOf("=")
    if (idx > 0) out[part.slice(0, idx)] = part.slice(idx + 1)
  }
  return out
}

const toNumber = (value: string | undefined): number | undefined => {
  if (value === undefined || value === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

const flag = (value: string | undefined): boolean => value === "1"

const indexedLines = (fields: Record<string, string>, pattern: RegExp): [number, string][] =>
  Object.keys(fields)
    .map((key) => [key, pattern.exec(key)] as const)
    .filter((entry): entry is readonly [string, RegExpExecArray] => entry[1] !== null)
    .map(([key, match]) => [Number(match[1]), fields[key]] as [number, string])
    .sort((a, b) => a[0] - b[0])

const UNSUPPORTED = /^mm_(.+)_unsupported$/

const linkOf = (index: number, f: Record<string, string>): MultimasterLink => {
  const port = toNumber(f.port) ?? 0
  const rtt = toNumber(f.clock_rtt_us)
  const hasSample = rtt !== undefined && rtt >= 0
  const offsetUnit = f.offset_unit === "bytes" || f.offset_unit === "clock" ? f.offset_unit : undefined
  return {
    index,
    host: f.host ?? "?",
    port,
    address: `${f.host ?? "?"}:${port}`,
    state: f.state ?? "unknown",
    up: f.state === "up",
    active: flag(f.active),
    primaryStream: false,
    offset: toNumber(f.offset),
    ...(offsetUnit && { offsetUnit }),
    lastIoSeconds: toNumber(f.last_io_seconds_ago),
    downSeconds: toNumber(f.down_seconds),
    ...(f.sync_in_progress !== undefined && { syncInProgress: flag(f.sync_in_progress) }),
    rxCountsAll: f.offset_unit !== undefined,
    replayLagMs: toNumber(f.replay_lag_ms),
    pendingFrames: toNumber(f.replay_pending_frames) ?? 0,
    backlog: toNumber(f.replay_backlog),
    txFrames: toNumber(f.replay_tx_frames),
    rxFrames: toNumber(f.replay_rx_frames),
    ackFrames: toNumber(f.replay_ack_frames),
    pendingDropped: toNumber(f.replay_pending_dropped),
    fullsyncRequests: toNumber(f.replay_fullsync_requests),
    fullsyncRequired: flag(f.replay_fullsync_required),
    repairPending: flag(f.repair_pending),
    replicatesFromUs: f.replicates_from_us === undefined ? undefined : flag(f.replicates_from_us),
    linksToUs: f.links_to_us === undefined ? undefined : flag(f.links_to_us),
    origin: f.origin && f.origin !== "-" ? f.origin : undefined,
    clockOffsetUs: hasSample ? toNumber(f.clock_offset_us) : undefined,
    clockRttUs: hasSample ? rtt : undefined,
    unsupported: Object.keys(f).flatMap((key) => {
      const match = UNSUPPORTED.exec(key)
      return match && flag(f[key]) ? [match[1]] : []
    }),
  }
}

const toLink = ([index, value]: [number, string]): MultimasterLink => linkOf(index, parseInfoList(value))

const toReplica = ([index, value]: [number, string]): MultimasterReplica => {
  const f = parseInfoList(value)
  const port = toNumber(f.port) ?? 0
  return {
    index,
    ip: f.ip ?? "?",
    port,
    address: `${f.ip ?? "?"}:${port}`,
    state: f.state ?? "unknown",
    offset: toNumber(f.offset),
    lagSeconds: toNumber(f.lag),
    uuid: f.uuid && f.uuid !== "-" ? f.uuid : undefined,
  }
}

const DIGEST_STATES: ReadonlySet<string> = new Set(["match", "differ", "diverged"])

const originOf = (index: number, f: Record<string, string>): MultimasterOrigin => ({
  index,
  id: f.id ?? "?",
  direct: flag(f.direct),
  heartbeat: flag(f.heartbeat),
  gap: flag(f.gap),
  ageSeconds: toNumber(f.age),
  digest: (f.digest && DIGEST_STATES.has(f.digest) ? f.digest : "unknown") as OriginDigestState,
  waiting: toNumber(f.waiting),
  clock: toNumber(f.clock),
  cover: toNumber(f.cover),
  gcBusy: flag(f.gc_busy),
  epoch: text(f.epoch),
  epochLast: toNumber(f.epoch_last),
  busy: f.busy === undefined ? undefined : flag(f.busy),
  gcSettled: f.gc_settled === undefined ? undefined : flag(f.gc_settled),
  retiring: flag(f.retiring),
})

const toOrigin = ([index, value]: [number, string]): MultimasterOrigin => originOf(index, parseInfoList(value))

/** The links and the origins of `MULTIMASTER PEERS`, each map as the `a=1,b=2` fields of its INFO line. */
export interface MultimasterPeersFields {
  links: Record<string, string>[]
  origins: Record<string, string>[]
}

const scalarText = (value: unknown): string | undefined => {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value)
  if (value instanceof Uint8Array) return new TextDecoder().decode(value)
  return undefined
}

const isEntry = (e: unknown): e is { key: unknown; value: unknown } =>
  e !== null && typeof e === "object" && !Array.isArray(e) && "key" in e && "value" in e

/**
 * A map of a reply as key/value pairs: a RESP3 map (a record, a `Map`, or
 * `{ key, value }` rows as the GLIDE client gives it) or a RESP2 flat list of
 * field/value pairs. `undefined` for any other value.
 */
const replyEntries = (reply: unknown): [string, unknown][] | undefined => {
  if (reply instanceof Map) return [...reply].map(([k, v]) => [String(k), v])
  if (Array.isArray(reply)) {
    if (reply.length > 0 && reply.every(isEntry)) return reply.map(({ key, value }) => [scalarText(key) ?? String(key), value])
    if (reply.length % 2 !== 0) return undefined
    const out: [string, unknown][] = []
    for (let i = 0; i < reply.length; i += 2) {
      const key = scalarText(reply[i])
      if (key === undefined) return undefined
      out.push([key, reply[i + 1]])
    }
    return out
  }
  if (reply !== null && typeof reply === "object" && !(reply instanceof Uint8Array)) return Object.entries(reply)
  return undefined
}

const replyFieldMap = (reply: unknown): Record<string, string> | undefined => {
  const entries = replyEntries(reply)
  if (!entries) return undefined
  const out: Record<string, string> = Object.create(null)
  for (const [key, value] of entries) {
    const v = scalarText(value)
    if (v !== undefined) out[key] = v
  }
  return out
}

const replyMapList = (reply: unknown): Record<string, string>[] | undefined => {
  if (!Array.isArray(reply)) return undefined
  const maps = reply.map(replyFieldMap)
  return maps.every((m): m is Record<string, string> => m !== undefined) ? maps : undefined
}

/**
 * The reply of `MULTIMASTER PEERS` (RESP3 or RESP2) as field maps.
 * `undefined` when the reply does not have the `links` and `origins` lists.
 */
export const peersReplyFields = (reply: unknown): MultimasterPeersFields | undefined => {
  const top = replyEntries(reply)
  if (!top) return undefined
  const value = (name: string) => top.find(([key]) => key === name)?.[1]
  const links = replyMapList(value("links"))
  const origins = replyMapList(value("origins"))
  return links && origins ? { links, origins } : undefined
}

/**
 * The error of `MULTIMASTER PEERS` on a server that does not have the
 * command or the subcommand (an older server or a plain Valkey). Such a
 * server keeps that answer until it restarts.
 */
export const isPeersUnsupportedError = (message: string): boolean => /unknown (sub)?command/i.test(message)

const toMeshEntry = ([, value]: [number, string]): MultimasterMeshEntry => {
  const f = parseInfoList(value)
  return { origin: f.origin ?? "?", address: f.addr ?? "?", state: f.state ?? "unknown", self: flag(f.self) }
}

const toPeerCluster = ([index, value]: [number, string]): MultimasterPeerCluster => {
  const f = parseInfoList(value)
  return {
    index,
    seed: f.seed ?? "?",
    state: f.state ?? "unknown",
    primaries: toNumber(f.primaries),
    slots: toNumber(f.slots),
    links: toNumber(f.links),
    waitingFrames: toNumber(f.waiting_frames),
    mapAgeSeconds: toNumber(f.map_age),
  }
}

const METRIC_FIELD = /^(mm_|mvcc_|rreplay_|upstream_runtime_|active_replica$|multi_master|connected_masters$|configured_upstreams$)/
const LINE_FIELD = /^(mm_origin_\d+|mm_auto_mesh_\d+|mm_cluster_peer\d+|mm_cluster_merge)$/
const HEX_FIELD = /(_digest|_members|_id|_ids|_token)$/

const numericMetrics = (fields: Record<string, string>): Record<string, number> => {
  const out: Record<string, number> = Object.create(null)
  for (const [key, value] of Object.entries(fields)) {
    if (!METRIC_FIELD.test(key) || LINE_FIELD.test(key) || HEX_FIELD.test(key)) continue
    const n = toNumber(value)
    if (n !== undefined) out[key] = n
  }
  return out
}

const text = (value: string | undefined): string | undefined => (value === undefined || value === "" ? undefined : value)

/**
 * The kind of a node with a multi-master section: a member (`mm_status` is
 * not `disabled`), a plain replica of a member (`disabled`, `role:slave` and
 * `mm_rules:1`: it applies the frames of its primary with the multi-master
 * rules), or none (`disabled` without a multi-master primary).
 */
export const multimasterKindOf = (fields: Record<string, string>): MultimasterNodeKind | undefined => {
  if (fields.mm_status === undefined) return undefined
  if (fields.mm_status !== "disabled") return "member"
  return fields.role === "slave" && fields.master_host !== undefined && flag(fields.mm_rules) ? "replica" : undefined
}

/**
 * The multi-master state of a node from its INFO fields (all sections in one
 * map, as the dashboard and `infoFields` have them). The fields need the
 * replication and multimaster sections. `undefined` for a plain Valkey, and
 * for a node with `mm_status:disabled` that is not a replica of a member
 * (see `multimasterKindOf`).
 */
export const multimasterFromFields = (
  fields: Record<string, string>,
  peers?: MultimasterPeersFields,
): MultimasterNode | undefined => {
  const status = fields.mm_status
  const kind = multimasterKindOf(fields)
  if (status === undefined || kind === undefined) return undefined
  const num = (key: string) => toNumber(fields[key])
  const isCluster = fields.mm_cluster_peer_clusters !== undefined
  const primaryHost = fields.master_host
  const primaryPort = toNumber(fields.master_port)
  const withStream = (link: MultimasterLink): MultimasterLink => ({
    ...link,
    primaryStream: link.offsetUnit !== undefined ? link.active : link.host === primaryHost && link.port === primaryPort,
  })
  const primary: MultimasterPrimary | undefined = primaryHost !== undefined && primaryPort !== undefined
    ? {
      host: primaryHost,
      port: primaryPort,
      address: `${primaryHost}:${primaryPort}`,
      linkStatus: text(fields.master_link_status),
      up: fields.master_link_status === "up",
      lastIoSeconds: num("master_last_io_seconds_ago"),
      syncInProgress: flag(fields.master_sync_in_progress),
      replicaOffset: num("slave_repl_offset"),
    }
    : undefined
  return {
    kind,
    role: text(fields.role),
    ...(primary && { primary }),
    replOffset: num("master_repl_offset"),
    opsPerSec: num("instantaneous_ops_per_sec"),
    status,
    severity: statusSeverity(status),
    ready: flag(fields.mm_ready),
    synced: flag(fields.mm_synced),
    peersConfigured: num("mm_peers_configured") ?? 0,
    peersConnected: num("mm_peers_connected") ?? 0,
    pendingFrames: num("mm_pending_frames") ?? 0,
    originId: text(fields.mm_origin_id),
    activeReplica: flag(fields.active_replica),
    multiMaster: flag(fields.multi_master),
    rules: flag(fields.mm_rules),
    noForward: flag(fields.multi_master_no_forward),
    globalLinkStatus: text(fields.master_global_link_status),
    autoMesh: flag(fields.mm_auto_mesh),
    meshClosed: fields.mm_mesh_closed === undefined ? undefined : flag(fields.mm_mesh_closed),
    aofReplyBlocking: text(fields.mm_aof_reply_blocking),
    aofOffloadedFlushes: num("mm_aof_offloaded_flushes"),
    ownerRole: text(fields.mm_owner_role),
    linkSource: peers ? "peers" : "info",
    links: (peers ? peers.links.map((f, i) => linkOf(i, f)) : indexedLines(fields, /^master_(\d+)$/).map(toLink)).map(withStream),
    replicas: indexedLines(fields, /^slave(\d+)$/).map(toReplica),
    origins: peers ? originsWithPeers(fields, peers) : indexedLines(fields, /^mm_origin_(\d+)$/).map(toOrigin),
    autoMeshEntries: indexedLines(fields, /^mm_auto_mesh_(\d+)$/).map(toMeshEntry),
    convergence: {
      digest: text(fields.mm_digest),
      appliedDigest: text(fields.mm_applied_digest),
      contentDigest: text(fields.mm_content_digest),
      divergenceDetected: num("mm_divergence_detected"),
      divergenceRepairs: num("mm_divergence_repairs"),
      divergedOrigins: num("mm_diverged_origins") ?? 0,
      mergeInProgress: flag(fields.mm_merge_in_progress),
      repairQueue: num("mm_repair_queue"),
      restartRepair: flag(fields.mm_restart_repair),
      epochFlushes: num("mm_epoch_flushes"),
    },
    joins: {
      firstContactRequests: num("mm_first_contact_requests"),
      firstContactMerges: num("mm_first_contact_merges"),
      keptReplicaPsyncs: num("mm_kept_replica_psyncs"),
    },
    streamSaved: {
      echoFrames: num("mm_echo_skip_frames"),
      echoBytes: num("mm_echo_skip_bytes"),
      loopFrames: num("mm_loop_skip_frames"),
      loopBytes: num("mm_loop_skip_bytes"),
    },
    flow: {
      control: flag(fields.mm_flow_control),
      holding: flag(fields.mm_flow_holding),
      lagging: flag(fields.mm_flow_lag),
      lagLink: text(fields.mm_flow_lag_link),
      lagReason: text(fields.mm_flow_lag_reason),
      linkLagMs: num("mm_flow_link_lag_ms"),
      maxLagMs: num("mm_flow_max_lag"),
      holds: num("mm_flow_holds"),
      holdMs: num("mm_flow_hold_ms"),
      postponed: num("mm_flow_postponed"),
      requests: num("mm_flow_requests"),
      stalls: num("mm_flow_stalls"),
      holdOrigins: num("mm_flow_hold_origins"),
      loadingPeers: num("mm_flow_loading_peers"),
      stalledPeers: num("mm_flow_stalled_peers"),
      stalledIds: text(fields.mm_flow_stalled_ids),
    },
    clock: {
      skewUs: num("mm_clock_skew_us"),
      skewPeers: num("mm_clock_skew_peers"),
      refusing: flag(fields.mm_clock_skew_refusing),
      refusedWrites: num("mm_clock_skew_refused_writes"),
      mvccClockAheadUs: num("mvcc_clock_ahead_us"),
    },
    stateSize: {
      keyClocks: num("mvcc_key_clock_entries"),
      elementClocks: num("mvcc_key_elems_entries"),
      gcBusy: flag(fields.mvcc_gc_busy),
      opsKeys: num("mm_ops_keys"),
      opsEntries: num("mm_ops_entries"),
      opsFolds: num("mm_ops_folds"),
      opsFolded: num("mm_ops_folded"),
      opsLost: num("mm_ops_lost"),
      opsHeldKeys: num("mm_ops_held_keys"),
      opsHolds: num("mm_ops_holds"),
      listKeys: num("mm_list_keys"),
      streamLastIds: num("mm_stream_last_ids"),
      dedupeEntries: num("rreplay_dedupe_entries"),
    },
    frames: {
      staleRelayed: num("rreplay_stale_relayed"),
      progressDropped: num("rreplay_progress_dropped"),
      rangeDropped: num("rreplay_range_dropped"),
      rangesOverflow: num("rreplay_ranges_overflow"),
      pendingDropped: num("upstream_runtime_replay_pending_dropped"),
      streamTagConflicts: num("mm_stream_tag_conflicts"),
      typeConflicts: num("mvcc_type_conflicts"),
    },
    received: {
      streamFrames: num("mm_rx_stream_frames"),
      peerFrames: num("mm_rx_peer_frames"),
      refFrames: num("mm_rx_ref_frames"),
      refSent: num("mm_ref_sent"),
      refWaits: num("mm_ref_waits"),
      refFallbacks: num("mm_ref_fallbacks"),
      refViaSent: num("mm_ref_via_sent"),
      refViaDrops: num("mm_ref_via_drops"),
      echoFrames: num("mm_rx_echo_frames"),
    },
    ...(isCluster && {
      cluster: {
        peerClusters: indexedLines(fields, /^mm_cluster_peer(\d+)$/).map(toPeerCluster),
        merge: text(fields.mm_cluster_merge),
        movedLost: num("mm_cluster_moved_lost"),
        mergeFailures: num("mm_cluster_merge_failures"),
      },
    }),
    metrics: numericMetrics(fields),
  }
}

/**
 * The origins of `MULTIMASTER PEERS`, with the fields that only the INFO line
 * of the same origin id has (`epoch`, `gc_settled`, `gap`, `heartbeat`,
 * `waiting`, `gc_busy`, `busy`). The values of the reply win.
 */
const originsWithPeers = (fields: Record<string, string>, peers: MultimasterPeersFields): MultimasterOrigin[] => {
  const lines = new Map(indexedLines(fields, /^mm_origin_(\d+)$/).map(([, value]) => {
    const f = parseInfoList(value)
    return [f.id, f] as const
  }))
  return peers.origins.map((f, i) => originOf(i, { ...lines.get(f.id), ...f }))
}

/**
 * The multi-master state of a node from an INFO reply text, and the reply of
 * `MULTIMASTER PEERS` when the server gave one. `undefined` for a plain Valkey.
 */
export const parseMultimasterInfo = (info: string, peers?: MultimasterPeersFields): MultimasterNode | undefined =>
  multimasterFromFields(infoFields(info), peers)

/** Whether INFO fields come from a member of a mesh or a plain replica of a member (see `multimasterKindOf`). */
export const isMultimasterInfo = (fields: Record<string, string>): boolean => multimasterKindOf(fields) !== undefined

/**
 * The INFO sections that the multi-master views read (server: `run_id`, to
 * tell two connections to one node; stats: `instantaneous_ops_per_sec`).
 */
export const MULTIMASTER_INFO_SECTIONS = ["server", "replication", "multimaster", "stats"] as const

/** `run_id` of an INFO server reply. */
export const runIdOf = (info: string): string | undefined => /^run_id:([0-9a-f]+)\r?$/m.exec(info)?.[1]

/** Frames per second on one peer link, from two reads of its `master_<n>` line. */
export interface LinkRate {
  /** Frames that the node sends to the peer (`replay_tx_frames`). */
  txPerSec?: number
  /** Frames that the node gets from the peer (`replay_rx_frames`). */
  rxPerSec?: number
}

/** The traffic of a node between two reads. Undefined values: no rate (first read, a counter reset). */
export interface NodeRates {
  /** Seconds between the two reads. */
  seconds: number
  /** The rate of each peer link, by the address of the link. A link that is not up has 0. */
  links: Record<string, LinkRate>
  /** Bytes per second of the stream to each replica (the `offset` of its `slave<n>` line), by replica address. */
  replicas: Record<string, number | undefined>
  /** On a read replica: bytes per second that it gets from its primary (`slave_repl_offset`). */
  fromPrimary?: number
}

/** A counter delta per second. Undefined on the first read, when a value is missing, or after a reset (the counter went down). */
export const ratePerSecond = (before: number | undefined, after: number | undefined, seconds: number): number | undefined =>
  before === undefined || after === undefined || !(seconds > 0) || after < before ? undefined : (after - before) / seconds

/**
 * The traffic of a node from two reads `elapsedMs` apart: frames per second
 * on each peer link (`replay_tx_frames`, `replay_rx_frames`) and bytes per
 * second to each replica (`slave<n>` offset). Undefined on the first read. A
 * link that is not up has a rate of 0: no frames move on it.
 */
export const nodeRates = (previous: MultimasterNode | undefined, next: MultimasterNode, elapsedMs: number): NodeRates | undefined => {
  const seconds = elapsedMs / 1000
  if (!previous || !(seconds > 0)) return undefined
  const links: Record<string, LinkRate> = {}
  for (const link of next.links) {
    const before = previous.links.find((l) => l.address === link.address)
    links[link.address] = link.up
      ? { txPerSec: ratePerSecond(before?.txFrames, link.txFrames, seconds), rxPerSec: ratePerSecond(before?.rxFrames, link.rxFrames, seconds) }
      : { txPerSec: 0, rxPerSec: 0 }
  }
  const replicas: Record<string, number | undefined> = {}
  for (const replica of next.replicas) {
    const before = previous.replicas.find((r) => r.address === replica.address)
    replicas[replica.address] = replica.state === "online" ? ratePerSecond(before?.offset, replica.offset, seconds) : 0
  }
  const fromPrimary = next.kind === "replica" && next.primary
    ? next.primary.up ? ratePerSecond(previous.primary?.replicaOffset, next.primary.replicaOffset, seconds) : 0
    : undefined
  return { seconds, links, replicas, ...(fromPrimary !== undefined && { fromPrimary }) }
}

/**
 * How the values of a config on the nodes of a mesh relate, from the help text of `valkey.conf`:
 * - `same`: set the same value on all nodes (a difference is a warning).
 * - `per-node`: each node has its own value (no equal/differs verdict).
 * - `free`: each node can have its own value; a difference is only information.
 */
export type MultimasterConfigScope = "same" | "per-node" | "free"

/** One multi-master config, with the text of `valkey.conf`. */
export interface MultimasterConfigSpec {
  name: string
  description: string
  scope: MultimasterConfigScope
  /** What an empty value means, when the feature is off then (`off (not used)`). */
  emptyMeans?: string
  /** The config applies only while this other config is not empty. */
  needs?: string
  /** The config applies only in cluster mode. */
  clusterOnly?: boolean
}

/** The configs that the Configuration tab and the alerts read with `CONFIG GET`. */
export const MULTIMASTER_CONFIGS: readonly MultimasterConfigSpec[] = [
  {
    name: "active-replica",
    description: "The node accepts writes while it replicates.",
    scope: "free",
  },
  {
    name: "multi-master",
    description: "The node replicates from several upstreams with the multi-master rules.",
    scope: "free",
  },
  {
    name: "multi-master-no-forward",
    description: "Do not relay the frames of one upstream to the other upstreams.",
    scope: "free",
  },
  {
    name: "multi-master-auto-mesh",
    description: "The nodes make a full mesh by themselves. Set the same value on all masters. No effect in cluster mode.",
    scope: "same",
  },
  {
    name: "multi-master-flow-control",
    description: "Hold the client writes while a link to a peer lags. With no, the node also ignores the hold requests of its peers.",
    scope: "same",
  },
  {
    name: "multi-master-flow-max-lag",
    description: "Apply lag (ms) of a link above which flow control holds the writes. 0: size limits only.",
    scope: "free",
  },
  {
    name: "rreplay-pending-max-entries",
    description: "Frames without ACK kept for each upstream. A full queue of the primary gives MMQUEUEFULL.",
    scope: "free",
  },
  {
    name: "multi-master-ops-max-entries",
    description: "Entries of the logs of partial writes. Above it, the largest logs fold into full writes.",
    scope: "free",
  },
  {
    name: "mvcc-rdb-clock-max-entries",
    description: "LWW key clocks that an RDB file keeps (the newest). 0: all.",
    scope: "free",
  },
  {
    name: "mvcc-tombstone-max-age",
    description: "Age (s) after which the clock of a deleted key is removed. Set it higher than the longest outage.",
    scope: "same",
  },
  {
    name: "mm-divergence-confirm-time",
    description: "Seconds that two digests must differ before the node reports a divergence.",
    scope: "free",
  },
  {
    name: "mm-divergence-repair",
    description: "A divergence also starts a full sync with merge between the two nodes.",
    scope: "free",
  },
  {
    name: "mm-max-clock-skew",
    description: "A node with a larger clock skew (ms) refuses its own writes. 0: never.",
    scope: "free",
  },
  {
    name: "multi-master-origin-id",
    description: "Origin id of this node in the replay frames. Each node must have a different id. "
      + "Not set: the id of the RDB file or of the AOF base, else a new random id, kept in the next RDB or AOF base.",
    scope: "per-node",
  },
  {
    name: "multi-master-owned-keys",
    description: "Glob patterns of keys whose writes go to one owner node. Set the same patterns on all nodes. Empty: no owned keys.",
    scope: "same",
    emptyMeans: "off (not used)",
  },
  {
    name: "multi-master-key-owner",
    description: "\"self\" on the owner, \"host:port\" of the owner on the other nodes. Empty: no owned keys.",
    scope: "per-node",
    emptyMeans: "off (not used)",
  },
  {
    name: "multi-master-owner-timeout",
    description: "Time (ms) that a write of an owned key waits for the owner. 0: no limit. Only with multi-master-owned-keys.",
    scope: "free",
    needs: "multi-master-owned-keys",
  },
  {
    name: "multi-master-peers",
    description: "Cluster mode: one node of each other multi-master cluster.",
    scope: "per-node",
    clusterOnly: true,
  },
  {
    name: "multi-master-peers-map-interval",
    description: "Cluster mode: seconds between two reads of the slot map of a peer cluster.",
    scope: "free",
    clusterOnly: true,
  },
  {
    name: "hll-sparse-max-bytes",
    description: "HyperLogLog sparse limit. Set the same value on all nodes, so all nodes have the same bytes.",
    scope: "same",
  },
]

export const MULTIMASTER_CONFIG_NAMES: readonly string[] = MULTIMASTER_CONFIGS.map(({ name }) => name)

/**
 * The persistence configs that tell whether a node keeps an RDB base, read
 * with the multi-master configs: without one, a restart can give the node a
 * new origin id unless `multi-master-origin-id` is set.
 */
export const MULTIMASTER_PERSISTENCE_CONFIGS: readonly string[] = ["save", "appendonly", "aof-use-rdb-preamble"]

/** The configs that `CONFIG GET` reads for the Multi-Master page. */
export const MULTIMASTER_CONFIG_READ: readonly string[] = [...MULTIMASTER_CONFIG_NAMES, ...MULTIMASTER_PERSISTENCE_CONFIGS]

/**
 * Whether the node keeps no RDB base that holds its origin id: no RDB
 * snapshots (`save ""`), and no AOF or an AOF without an RDB preamble.
 * Undefined when a config is unknown.
 */
export const hasNoRdbBase = (configs: Record<string, string> | null | undefined): boolean | undefined => {
  const save = configs?.save
  const appendonly = configs?.appendonly
  const preamble = configs?.["aof-use-rdb-preamble"]
  if (save === undefined || appendonly === undefined) return undefined
  if (save.trim() !== "") return false
  if (appendonly !== "yes") return true
  return preamble === undefined ? undefined : preamble !== "yes"
}

export type MultimasterAlertCode =
  | "diverged" | "queue_full" | "clock_skew_refusing" | "link_down" | "no_peers" | "syncing" | "flow_hold" | "clock_skew"
  | "ops_log_high" | "origin_silent" | "origin_stale" | "frames_dropped" | "stream_tag_conflict" | "config_mismatch"
  | "mixed_versions" | "gc_by_age_only" | "primary_link_down" | "node_unreachable" | "duplicate_origin"

export interface MultimasterAlert {
  code: MultimasterAlertCode
  severity: Exclude<MultimasterSeverity, "ok">
  message: string
  /** `host:port` of the node that reports it, when known. */
  node?: string
  /** `host:port` of the peer, or the origin id, that the alert is about. */
  peer?: string
}

/** Clock skew above which the server logs a warning (1 s). */
export const CLOCK_SKEW_WARN_US = 1_000_000
/** An origin with no progress for this long is silent: GC by progress waits for it. */
export const ORIGIN_SILENT_SECONDS = 60
/** A counter alert (dropped frames, stream tag conflicts) stays this long after the counter grew. */
export const COUNTER_ALERT_WINDOW_MS = 60_000
/**
 * `mm_mesh_closed:0` must hold for this many reads, and for `MESH_OPEN_MS`,
 * before the `gc_by_age_only` alert: it is 0 for a moment after a load. The
 * reads are 1 s apart while the Multi-Master page is open, 30 s apart else.
 */
export const MESH_OPEN_READS = 3
export const MESH_OPEN_MS = 10_000

/**
 * What changed between the reads of one node: the counters that alerts use
 * when they grow (a counter since start that is above 0 says nothing about
 * now), and how many reads in a row had `mm_mesh_closed:0`.
 */
export interface MultimasterTrend {
  /** Epoch ms of the last read. */
  at: number
  /** `upstream_runtime_replay_pending_dropped` + `rreplay_ranges_overflow`. */
  framesDropped: number
  streamTagConflicts: number
  /** The last growth of `framesDropped`: when, and by how much. */
  framesDroppedGrowth?: { at: number; by: number }
  streamTagConflictsGrowth?: { at: number; by: number }
  /** Reads in a row with `mm_mesh_closed:0`. */
  meshOpenReads: number
  /** Epoch ms of the first of these reads. */
  meshOpenSince?: number
}

const growth = (before: number | undefined, now: number, at: number, last?: { at: number; by: number }) =>
  (before !== undefined && now > before ? { at, by: now - before } : last)

/** The trend of a node after one more read at `at` (epoch ms). The first read is the baseline: nothing grew. */
export const nextTrend = (previous: MultimasterTrend | undefined, node: MultimasterNode, at: number): MultimasterTrend => {
  const framesDropped = (node.frames.pendingDropped ?? 0) + (node.frames.rangesOverflow ?? 0)
  const streamTagConflicts = node.frames.streamTagConflicts ?? 0
  const dropped = growth(previous?.framesDropped, framesDropped, at, previous?.framesDroppedGrowth)
  const tags = growth(previous?.streamTagConflicts, streamTagConflicts, at, previous?.streamTagConflictsGrowth)
  return {
    at,
    framesDropped,
    streamTagConflicts,
    ...(dropped && { framesDroppedGrowth: dropped }),
    ...(tags && { streamTagConflictsGrowth: tags }),
    meshOpenReads: node.meshClosed === false ? (previous?.meshOpenReads ?? 0) + 1 : 0,
    ...(node.meshClosed === false && { meshOpenSince: previous?.meshOpenReads ? previous.meshOpenSince ?? at : at }),
  }
}

const recent = (trend: MultimasterTrend, g: { at: number; by: number } | undefined) =>
  g !== undefined && trend.at - g.at <= COUNTER_ALERT_WINDOW_MS
/** Share of `multi-master-ops-max-entries` above which the op log is high. */
export const OPS_HIGH_SHARE = 0.8

const shortId = (id: string) => id.slice(0, 8)

const formatMs = (us: number) => `${(us / 1000).toFixed(us % 1000 === 0 ? 0 : 1)} ms`

/** The address of an origin, from the links and the auto-mesh table of a node. */
export const originAddress = (node: MultimasterNode, origin: string): string | undefined =>
  node.links.find((link) => link.origin === origin)?.address ?? node.autoMeshEntries.find((e) => e.origin === origin)?.address

const SEVERITY_ORDER = (a: MultimasterAlert, b: MultimasterAlert) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]

/**
 * The alerts of one node, most severe first. `configs` is the `CONFIG GET`
 * reply of the node, when it is known: the queue and op log alerts need it.
 * `address` names the node in each alert.
 */
export const multimasterAlerts = (
  node: MultimasterNode,
  configs?: Record<string, string> | null,
  address?: string,
  trend?: MultimasterTrend,
): MultimasterAlert[] => {
  const alerts: MultimasterAlert[] = []
  const add = (alert: Omit<MultimasterAlert, "node">) => alerts.push({ ...alert, ...(address && { node: address }) })
  const configNumber = (name: string) => toNumber(configs?.[name])

  if (node.kind === "replica" && node.primary && !node.primary.up) {
    const since = node.primary.lastIoSeconds === undefined ? "" : ` (last I/O ${node.primary.lastIoSeconds} s ago)`
    add({
      code: "primary_link_down",
      severity: "warning",
      message: `The link of this read replica to its primary ${node.primary.address} is ${node.primary.linkStatus ?? "down"}${since}. `
        + "Reads on the replica get older data until the link is up.",
      peer: node.primary.address,
    })
  }

  const diverged = node.origins.filter((o) => o.digest === "diverged")
  if (node.status === "diverged" || node.convergence.divergedOrigins > 0 || diverged.length > 0) {
    const names = diverged.map((o) => originAddress(node, o.id) ?? shortId(o.id))
    add({
      code: "diverged",
      severity: "critical",
      message: names.length > 0
        ? `The digest of this node differs from ${names.join(", ")} after they processed the same frames.`
        : "An upstream reports that the digest of this node diverged.",
      ...(names.length === 1 && { peer: names[0] }),
    })
  }
  if (node.status === "queue_full") {
    add({ code: "queue_full", severity: "critical", message: "Client writes get MMQUEUEFULL: the replay queue of the primary is full." })
  }
  if (node.clock.refusing) {
    const skew = node.clock.skewUs === undefined ? "" : ` (${formatMs(Math.abs(node.clock.skewUs))})`
    add({ code: "clock_skew_refusing", severity: "critical", message: `Client writes get MMCLOCKSKEW: the clock skew of this node${skew} is above mm-max-clock-skew.` })
  } else if (node.clock.skewUs !== undefined && Math.abs(node.clock.skewUs) > CLOCK_SKEW_WARN_US) {
    add({ code: "clock_skew", severity: "warning", message: `The clock of this node is ${formatMs(Math.abs(node.clock.skewUs))} ${node.clock.skewUs > 0 ? "ahead of" : "behind"} the median of its peers. Last-writer-wins needs synchronized clocks (NTP).` })
  }

  const down = node.links.filter((link) => !link.up)
  for (const link of down) {
    add({
      code: "link_down",
      severity: node.peersConnected === 0 && node.peersConfigured > 0 ? "critical" : "warning",
      message: node.kind === "replica"
        ? `The link to the primary ${link.address} is ${linkStateText(link)}.`
        : `The link to ${link.address} is ${linkStateText(link)}. The node keeps its writes for the peer (${link.pendingFrames} frames wait).`,
      peer: link.address,
    })
  }
  if (node.status === "no_peers") {
    add({ code: "no_peers", severity: "warning", message: "No peer is configured (REPLICAOF ADD or MULTIMASTER ADD)." })
  }

  const syncing = node.links.filter((link) => link.up && (link.fullsyncRequired || link.repairPending))
  for (const link of syncing) {
    add({
      code: "syncing",
      severity: "warning",
      message: `${link.fullsyncRequired ? "A full sync" : "A repair of lost frames"} with ${link.address} waits or runs.`,
      peer: link.address,
    })
  }
  if (syncing.length === 0 && ["syncing", "merging", "loading"].includes(node.status)) {
    const what = node.status === "merging" ? "A full sync with merge runs (clients get LOADING)."
      : node.status === "loading" ? "The node loads its data."
        : "A peer link needs a full sync or a repair of lost frames."
    add({ code: "syncing", severity: "warning", message: what })
  }

  if (node.flow.holding) {
    const lag = node.flow.linkLagMs === undefined ? "" : ` (apply lag ${node.flow.linkLagMs} ms`
      + `${node.flow.maxLagMs ? ` of ${node.flow.maxLagMs} ms` : ""}${node.flow.lagReason ? `, ${node.flow.lagReason} mark` : ""})`
    add({
      code: "flow_hold",
      severity: "warning",
      message: `Client writes wait: ${node.flow.lagLink ? `the link ${node.flow.lagLink} lags${lag}` : "a peer asked this node to hold its writes"}.`,
      ...(node.flow.lagLink && { peer: node.flow.lagLink.replace(/^(upstream|replica) /, "") }),
    })
  }

  const opsMax = configNumber("multi-master-ops-max-entries")
  const opsEntries = node.stateSize.opsEntries
  if (opsMax !== undefined && opsMax > 0 && opsEntries !== undefined && opsEntries > opsMax * OPS_HIGH_SHARE) {
    add({ code: "ops_log_high", severity: "warning", message: `The logs of partial writes hold ${opsEntries} entries of ${opsMax}: the largest logs fold soon.` })
  }

  for (const origin of node.origins.filter((o) => (o.ageSeconds ?? 0) >= ORIGIN_SILENT_SECONDS)) {
    const known = originAddress(node, origin.id)
    if (known === undefined) {
      add({
        code: "origin_stale",
        severity: "info",
        message: `Stale origin ${shortId(origin.id)} (an old id after a restart?): no link names it and it has made no progress for ${origin.ageSeconds} s. GC by progress waits for it. `
          + `If the old node will not come back, remove the origin with MULTIMASTER FORGET ${origin.id}.`,
        peer: shortId(origin.id),
      })
      continue
    }
    add({
      code: "origin_silent",
      severity: "warning",
      message: `No progress from origin ${known} for ${origin.ageSeconds} s. GC by progress waits for it; remove a node that is gone (REPLICAOF REMOVE).`,
      peer: known,
    })
  }

  if (trend && recent(trend, trend.framesDroppedGrowth)) {
    add({
      code: "frames_dropped",
      severity: "warning",
      message: `${trend.framesDroppedGrowth!.by} frames were dropped from a link queue or a range table in the last minute (${trend.framesDropped} since start). The node repairs them with a sync.`,
    })
  }
  if (trend && recent(trend, trend.streamTagConflictsGrowth)) {
    add({
      code: "stream_tag_conflict",
      severity: "warning",
      message: "Another node has the same stream tag: automatic stream IDs can collide. Set another multi-master-origin-id on one node.",
    })
  }

  const older = node.links.filter((link) => link.unsupported.length > 0)
  for (const link of older) {
    add({ code: "mixed_versions", severity: "info", message: `Peer ${link.address} does not support: ${link.unsupported.join(", ")} (an older version).`, peer: link.address })
  }
  const meshOpenLong = (trend?.meshOpenReads ?? 0) >= MESH_OPEN_READS && trend!.at - (trend!.meshOpenSince ?? trend!.at) >= MESH_OPEN_MS
  if (node.meshClosed === false && meshOpenLong && node.peersConfigured > 0 && node.kind === "member") {
    add({
      code: "gc_by_age_only",
      severity: "info",
      message: "The mesh is not closed (not each node links to each other node): tombstones go only by mvcc-tombstone-max-age.",
    })
  }
  return alerts.sort(SEVERITY_ORDER)
}

/** One node of a mesh as one connection sees it. */
export interface MeshReport {
  /** A stable key: the connection id or the node id. */
  key: string
  /** `host:port` that Valkey Admin uses for the node. */
  address: string
  /**
   * Other `host:port` forms of the node: the resolved IPs of its host and its
   * announced address. INFO of the peers names a node by the address that
   * they connect to, which can differ from the host of the connection.
   */
  aliases?: string[]
  node: MultimasterNode
  configs?: Record<string, string> | null
  /** The trend of the node over the reads of this connection, for the counter alerts. */
  trend?: MultimasterTrend
  /** `run_id` of the node: two reports with one origin id and two run ids are two nodes. */
  runId?: string
  /**
   * The node does not answer and this is its last good read. It names the
   * node and gives no link: when the peers name another origin id at one of
   * its addresses (the node restarted with a new origin id), the report goes
   * to that member.
   */
  stale?: boolean
}

/** Alerts that need more than one node: two nodes with one origin id, and configs that must be equal and differ. */
export const meshAlerts = (reports: MeshReport[]): MultimasterAlert[] => [
  ...duplicateOriginAlerts(reports),
  ...configMismatchAlerts(reports),
]

/** The member reports that share one origin id with another node (another run id), by origin id. */
export const duplicateOrigins = (reports: MeshReport[]): Map<string, MeshReport[]> => {
  const byOrigin = new Map<string, MeshReport[]>()
  for (const report of reports) {
    const origin = report.node.originId
    if (report.node.kind !== "member" || !origin || !report.runId) continue
    byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), report])
  }
  return new Map([...byOrigin].filter(([, group]) => new Set(group.map((r) => r.runId)).size > 1))
}

/** Two nodes with one origin id: their frames look like the frames of one node to the peers. */
const duplicateOriginAlerts = (reports: MeshReport[]): MultimasterAlert[] =>
  [...duplicateOrigins(reports)].map(([origin, group]) => ({
    code: "duplicate_origin" as const,
    severity: "critical" as const,
    peer: origin,
    message: `${group.map((r) => r.address).join(", ")} have the same origin id ${origin.slice(0, 8)}… `
      + "Each node must have a different id: set multi-master-origin-id on all but one of them, then restart them.",
  }))

/** Configs that must be equal and differ between the members (read replicas are left out). */
const configMismatchAlerts = (reports: MeshReport[]): MultimasterAlert[] => {
  const withConfigs = reports.filter((r) => r.configs && r.node.kind === "member")
  if (withConfigs.length < 2) return []
  return MULTIMASTER_CONFIGS.filter(({ scope }) => scope === "same").flatMap(({ name }) => {
    const values = new Set(withConfigs.map((r) => r.configs![name]).filter((v) => v !== undefined))
    return values.size > 1
      ? [{
        code: "config_mismatch" as const,
        severity: "warning" as const,
        message: `${name} differs between the nodes: ${withConfigs.map((r) => `${r.address}=${JSON.stringify(r.configs![name] ?? "")}`).join(", ")}.`,
      }]
      : []
  })
}

/** One member of a mesh, or one read replica of a member. */
export interface MeshMember {
  /** The origin id, or `addr:<host:port>` while the origin is not known. */
  id: string
  /** A member of the mesh, or a plain read replica of a member. */
  kind: MultimasterNodeKind
  originId?: string
  /** `host:port`: the address of the connection that reads the node, else the address that the peers report. */
  address?: string
  /** Every `host:port` form of the node that a report or a peer gives. */
  addresses: string[]
  /** The report of this member, when a connection of Valkey Admin reads it. */
  reportKey?: string
  status?: string
  severity?: MultimasterSeverity
  /** A read replica: the id of its primary member. */
  primaryId?: string
}

/** One link `from -> to`: `from` has a `master_<n>` line for `to`. */
export interface MeshEdge {
  from: string
  to: string
  link: MultimasterLink
}

export interface Mesh {
  /** The members and the read replicas of the mesh. */
  members: MeshMember[]
  edges: MeshEdge[]
  /** The keys of the reports in this mesh (members and read replicas). */
  reportKeys: string[]
}

const addressKey = (address: string) => `addr:${address}`

/**
 * The meshes of a set of reports. A member is an origin: the origin of a
 * report, of a link or of an auto-mesh entry. Two members are one node when
 * they have the same origin id, else when one address form matches: the
 * address of the connection, its aliases (resolved IPs, announced address)
 * or the address that a peer link reports. Two reports are in one mesh when
 * they are connected through the links that they report.
 *
 * A read replica of a member joins the mesh of its primary: from the
 * `slave<n>` lines of the member that are not peers, and from the report of
 * a replica connection (its origin id is the `uuid` of the `slave<n>` line,
 * its primary is `master_host:master_port`). A replica whose primary no
 * report or link names gets its primary as a member without a report.
 */
export const buildMeshes = (reports: MeshReport[]): Mesh[] => {
  const members = new Map<string, MeshMember>()
  const addressToId = new Map<string, string>()
  const parent = new Map<string, string>()

  const find = (id: string): string => {
    let root = id
    while (parent.get(root) !== root) root = parent.get(root)!
    parent.set(id, root)
    return root
  }
  const union = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }
  const nameAddress = (address: string, id: string) => {
    if (!addressToId.has(address)) addressToId.set(address, id)
    const member = members.get(id)!
    if (!member.addresses.includes(address)) member.addresses.push(address)
  }
  const touch = (id: string, patch: Omit<Partial<MeshMember>, "addresses">, addresses: string[] = []) => {
    const before = members.get(id)
    const address = patch.reportKey !== undefined && patch.address ? patch.address : before?.address ?? patch.address
    members.set(id, {
      ...before, ...patch, id, kind: before?.kind === "member" ? "member" : patch.kind ?? before?.kind ?? "member",
      address, addresses: before?.addresses ?? [],
    })
    if (!parent.has(id)) parent.set(id, id)
    for (const a of [address, ...addresses]) if (a) nameAddress(a, id)
  }
  const memberAt = (addresses: string[], kind: MultimasterNodeKind) =>
    addresses.map((a) => addressToId.get(a)).find((id) => id !== undefined && members.get(id)?.kind === kind)
  const formsOf = (report: MeshReport) => [report.address, ...(report.aliases ?? [])]

  const memberReports = reports.filter((r) => r.node.kind === "member")
  const replicaReports = reports.filter((r) => r.node.kind === "replica")
  const reportId = new Map<MeshReport, string>()

  for (const report of memberReports.filter((r) => !r.stale)) {
    const id = report.node.originId ?? memberAt(formsOf(report), "member") ?? addressKey(report.address)
    reportId.set(report, id)
    touch(id, {
      kind: "member",
      originId: report.node.originId,
      address: report.address,
      reportKey: report.key,
      status: report.node.status,
      severity: report.node.severity,
    }, formsOf(report))
  }
  for (const report of memberReports.filter((r) => !r.stale)) {
    for (const link of report.node.links) {
      if (link.origin) touch(link.origin, { kind: "member", originId: link.origin, address: link.address }, [link.address])
    }
    for (const entry of report.node.autoMeshEntries) {
      if (entry.state !== "member" || entry.self) continue
      touch(entry.origin, { kind: "member", originId: entry.origin, address: entry.address }, [entry.address])
    }
  }
  for (const report of memberReports.filter((r) => r.stale)) {
    const origin = report.node.originId
    const id = (origin && members.has(origin) ? origin : undefined) ?? memberAt(formsOf(report), "member") ?? origin
      ?? addressKey(report.address)
    reportId.set(report, id)
    touch(id, {
      kind: "member",
      originId: members.get(id)?.originId ?? origin,
      address: report.address,
      reportKey: report.key,
      status: report.node.status,
      severity: report.node.severity,
    }, formsOf(report))
  }

  const edges: MeshEdge[] = []
  for (const report of memberReports) {
    const from = reportId.get(report)!
    for (const link of report.node.links) {
      const to = link.origin ?? memberAt([link.address], "member") ?? addressKey(link.address)
      if (!members.has(to)) touch(to, { kind: "member", address: link.address })
      union(from, to)
      edges.push({ from, to, link })
    }
  }

  const isMember = (id: string | undefined) => id !== undefined && members.get(id)?.kind === "member"
  for (const report of memberReports) {
    const primaryId = reportId.get(report)!
    for (const replica of report.node.replicas) {
      if (isMember(replica.uuid) || memberAt([replica.address], "member")) continue
      const id = replica.uuid ?? memberAt([replica.address], "replica") ?? addressKey(replica.address)
      touch(id, { kind: "replica", originId: replica.uuid, address: replica.address, primaryId }, [replica.address])
      union(primaryId, id)
    }
  }

  for (const report of replicaReports) {
    const forms = formsOf(report)
    const known = (report.node.originId && members.has(report.node.originId) ? report.node.originId : undefined)
      ?? memberAt(forms, "replica")
    const id = known ?? report.node.originId ?? addressKey(report.address)
    const primaryAddress = report.node.primary?.address
    let primaryId = members.get(id)?.primaryId
      ?? (primaryAddress ? memberAt([primaryAddress], "member") : undefined)
    if (!primaryId && primaryAddress) {
      primaryId = addressKey(primaryAddress)
      touch(primaryId, { kind: "member", address: primaryAddress }, [primaryAddress])
    }
    touch(id, {
      kind: "replica",
      originId: report.node.originId,
      address: report.address,
      reportKey: report.key,
      status: report.node.status,
      severity: report.node.severity,
      ...(primaryId && { primaryId }),
    }, forms)
    if (primaryId) union(primaryId, id)
  }

  const groups = new Map<string, Mesh>()
  for (const member of members.values()) {
    const root = find(member.id)
    if (!groups.has(root)) groups.set(root, { members: [], edges: [], reportKeys: [] })
    const mesh = groups.get(root)!
    mesh.members.push(member)
    if (member.reportKey) mesh.reportKeys.push(member.reportKey)
  }
  for (const edge of edges) groups.get(find(edge.from))!.edges.push(edge)
  return [...groups.values()]
}

/** Digest agreement of the reports of one mesh. */
export interface DigestAgreement {
  /** One group for each `mm_digest` value, with the addresses of its nodes. */
  groups: { digest: string; addresses: string[] }[]
  /** All nodes are synced and have no frame in flight, so their digests must be equal. */
  comparable: boolean
  /** One digest value for all reports that have one. */
  agree: boolean
}

/**
 * Group the member reports by `mm_digest`. Read replicas are left out: the
 * `mm_digest` of a plain replica is not comparable to its primary today
 * (val-specs T-226).
 */
export const digestAgreement = (allReports: MeshReport[]): DigestAgreement => {
  const reports = allReports.filter((r) => r.node.kind === "member")
  const groups = new Map<string, string[]>()
  for (const { address, node } of reports) {
    const digest = node.convergence.digest
    if (digest === undefined) continue
    groups.set(digest, [...(groups.get(digest) ?? []), address])
  }
  return {
    groups: [...groups.entries()].map(([digest, addresses]) => ({ digest, addresses })),
    comparable: reports.length > 1 && reports.every(({ node }) => node.synced && node.pendingFrames === 0),
    agree: groups.size <= 1,
  }
}

/** The multi-master state of one node of a connection, as the server sends it. */
export interface MultimasterNodeReport {
  /** The node id of the node (`host-port`), the same as the dashboard and the cluster topology use. */
  nodeId: string
  /** `host:port` of the node. */
  address: string
  /** Other `host:port` forms of the node: the resolved IPs of its host, and its announced address. */
  aliases?: string[]
  /**
   * `null`: the node has no multi-master section (a plain Valkey), or it has
   * `mm_status:disabled` and is not a replica of a member. Absent when the read failed.
   */
  multimaster?: MultimasterNode | null
  /** The `CONFIG GET` reply for `MULTIMASTER_CONFIG_NAMES`. `null` when it failed (`configError`). */
  configs?: Record<string, string> | null
  configError?: string
  /** The INFO read of this node failed. */
  error?: string
  /** The read failed because the connection to the node is lost (a connection error or a timeout): the node is down or does not answer. */
  connectionLost?: boolean
  /** `run_id` of INFO server: one value for each run of the node, multi-master or not. */
  runId?: string
  /**
   * Set by the Valkey Admin web app, not by the server: the last read failed,
   * and this report is the last good read, kept since this epoch ms.
   */
  staleSince?: number
}

/** The reply to `multimasterRequested`. */
export interface MultimasterPayload {
  connectionId: string
  clusterId?: string
  nodes: MultimasterNodeReport[]
  /** Epoch ms of the read. */
  fetchedAt: number
}

/** The reply to `multimasterRequested` when the request failed for every node. */
export interface MultimasterErrorPayload {
  connectionId: string
  clusterId?: string
  error: string
}

/** The metrics of the `multimaster` collector epic, one row each in the history. */
export const MULTIMASTER_HISTORY_METRICS = [
  "pending_frames", "peers_connected", "peers_configured", "links_down", "flow_holding", "flow_link_lag_ms",
  "max_link_lag_ms", "diverged_origins", "clock_skew_us", "ops_entries", "key_clock_entries", "stale_relayed",
] as const

export type MultimasterHistoryMetric = (typeof MULTIMASTER_HISTORY_METRICS)[number]

/** The history values of one node at one time, from its INFO. */
export const multimasterHistoryValues = (node: MultimasterNode): Record<MultimasterHistoryMetric, number | undefined> => ({
  pending_frames: node.pendingFrames,
  peers_connected: node.peersConnected,
  peers_configured: node.peersConfigured,
  links_down: node.links.filter((link) => !link.up).length,
  flow_holding: node.flow.holding ? 1 : 0,
  flow_link_lag_ms: node.flow.linkLagMs,
  max_link_lag_ms: node.links.reduce<number | undefined>(
    (max, link) => (link.replayLagMs === undefined ? max : Math.max(max ?? 0, link.replayLagMs)), undefined),
  diverged_origins: node.convergence.divergedOrigins,
  clock_skew_us: node.clock.skewUs,
  ops_entries: node.stateSize.opsEntries,
  key_clock_entries: node.stateSize.keyClocks,
  stale_relayed: node.frames.staleRelayed,
})
