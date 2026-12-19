/**
 * Multi-master (active-active) state of a Valkey node, from its INFO.
 *
 * A multi-master build of Valkey adds the `# Multimaster` INFO section (a
 * default section) with a health summary, one `master_<n>` line for each peer
 * link and one `mm_origin_<n>` line for each origin that the node knows. A
 * plain Valkey has no such section: `parseMultimasterInfo` then returns
 * `undefined`, and no multi-master view or alert applies.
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
  /** `active=1` of the line. The server sets it on every connected link, so it does not name the primary stream. */
  active: boolean
  /**
   * The link to the primary of the replication stream of this node:
   * `master_host` and `master_port` of INFO replication. The other links are
   * forward links.
   */
  primaryStream: boolean
  offset?: number
  /** Seconds since the last I/O on the link. */
  lastIoSeconds?: number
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
  aofReplyBlocking?: string
  ownerRole?: string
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
 * `mm_pending_frames` of a node, or undefined on a plain replica of a
 * multi-master node (`mm_status:disabled`): there the counter grows with the
 * load and has no ACK to clear it, so it does not mean frames that wait (val-specs T-243).
 */
export const pendingFramesOf = (node: MultimasterNode): number | undefined =>
  (node.status === "disabled" ? undefined : node.pendingFrames)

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

const toLink = ([index, value]: [number, string]): MultimasterLink => {
  const f = parseInfoList(value)
  const port = toNumber(f.port) ?? 0
  const rtt = toNumber(f.clock_rtt_us)
  const hasSample = rtt !== undefined && rtt >= 0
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
    lastIoSeconds: toNumber(f.last_io_seconds_ago),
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

const toOrigin = ([index, value]: [number, string]): MultimasterOrigin => {
  const f = parseInfoList(value)
  return {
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
  }
}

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
const HEX_FIELD = /(_digest|_members|_id|_token)$/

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
 * The multi-master state of a node from its INFO fields (all sections in one
 * map, as the dashboard and `infoFields` have them). `undefined` when the node
 * has no multi-master section: a plain Valkey.
 */
export const multimasterFromFields = (fields: Record<string, string>): MultimasterNode | undefined => {
  const status = fields.mm_status
  if (status === undefined) return undefined
  const num = (key: string) => toNumber(fields[key])
  const isCluster = fields.mm_cluster_peer_clusters !== undefined
  const primaryHost = fields.master_host
  const primaryPort = toNumber(fields.master_port)
  const withStream = (link: MultimasterLink): MultimasterLink =>
    ({ ...link, primaryStream: link.host === primaryHost && link.port === primaryPort })
  return {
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
    ownerRole: text(fields.mm_owner_role),
    links: indexedLines(fields, /^master_(\d+)$/).map(toLink).map(withStream),
    replicas: indexedLines(fields, /^slave(\d+)$/).map(toReplica),
    origins: indexedLines(fields, /^mm_origin_(\d+)$/).map(toOrigin),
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

/** The multi-master state of a node from an INFO reply text. `undefined` for a plain Valkey. */
export const parseMultimasterInfo = (info: string): MultimasterNode | undefined => multimasterFromFields(infoFields(info))

/** Whether INFO fields come from a multi-master node (also a plain replica of one: `mm_status:disabled`). */
export const isMultimasterInfo = (fields: Record<string, string>): boolean => fields.mm_status !== undefined

/** The INFO sections that the multi-master views read. */
export const MULTIMASTER_INFO_SECTIONS = ["replication", "multimaster"] as const

/** One multi-master config, with the text of `valkey.conf`. */
export interface MultimasterConfigSpec {
  name: string
  description: string
  /** The nodes of a mesh must have the same value. */
  mustMatch: boolean
}

/** The configs that the Configuration tab and the alerts read with `CONFIG GET`. */
export const MULTIMASTER_CONFIGS: readonly MultimasterConfigSpec[] = [
  {
    name: "active-replica",
    description: "The node accepts writes while it replicates.",
    mustMatch: false,
  },
  {
    name: "multi-master",
    description: "The node replicates from several upstreams with the multi-master rules.",
    mustMatch: false,
  },
  {
    name: "multi-master-no-forward",
    description: "Do not relay the frames of one upstream to the other upstreams.",
    mustMatch: false,
  },
  {
    name: "multi-master-auto-mesh",
    description: "The nodes make a full mesh by themselves. Set the same value on all masters.",
    mustMatch: true,
  },
  {
    name: "multi-master-flow-control",
    description: "Hold the client writes while a link to a peer lags.",
    mustMatch: true,
  },
  {
    name: "multi-master-flow-max-lag",
    description: "Apply lag (ms) of a link above which flow control holds the writes. 0: size limits only.",
    mustMatch: false,
  },
  {
    name: "rreplay-pending-max-entries",
    description: "Frames without ACK kept for each upstream. A full queue of the primary gives MMQUEUEFULL.",
    mustMatch: false,
  },
  {
    name: "multi-master-ops-max-entries",
    description: "Entries of the logs of partial writes. Above it, the largest logs fold into full writes.",
    mustMatch: false,
  },
  {
    name: "mvcc-rdb-clock-max-entries",
    description: "LWW key clocks that an RDB file keeps (the newest). 0: all.",
    mustMatch: false,
  },
  {
    name: "mvcc-tombstone-max-age",
    description: "Age (s) after which the clock of a deleted key is removed. Set it higher than the longest outage.",
    mustMatch: true,
  },
  {
    name: "mm-divergence-confirm-time",
    description: "Seconds that two digests must differ before the node reports a divergence.",
    mustMatch: false,
  },
  {
    name: "mm-divergence-repair",
    description: "A divergence also starts a full sync with merge between the two nodes.",
    mustMatch: false,
  },
  {
    name: "mm-max-clock-skew",
    description: "A node with a larger clock skew (ms) refuses its own writes. 0: never.",
    mustMatch: false,
  },
  {
    name: "multi-master-origin-id",
    description: "Origin id of this node in the replay frames. Each node has its own.",
    mustMatch: false,
  },
  {
    name: "multi-master-owned-keys",
    description: "Glob patterns of keys whose writes go to one owner node. Set the same patterns on all nodes.",
    mustMatch: true,
  },
  {
    name: "multi-master-key-owner",
    description: "\"self\" on the owner, \"host:port\" of the owner on the other nodes.",
    mustMatch: false,
  },
  {
    name: "multi-master-owner-timeout",
    description: "Time (ms) that a write of an owned key waits for the owner. 0: no limit.",
    mustMatch: false,
  },
  {
    name: "multi-master-peers",
    description: "Cluster mode: one node of each other multi-master cluster.",
    mustMatch: false,
  },
  {
    name: "multi-master-peers-map-interval",
    description: "Cluster mode: seconds between two reads of the slot map of a peer cluster.",
    mustMatch: false,
  },
  {
    name: "hll-sparse-max-bytes",
    description: "HyperLogLog sparse limit. Set the same value on all nodes, so all nodes have the same bytes.",
    mustMatch: true,
  },
]

export const MULTIMASTER_CONFIG_NAMES: readonly string[] = MULTIMASTER_CONFIGS.map(({ name }) => name)

export type MultimasterAlertCode =
  | "diverged" | "queue_full" | "clock_skew_refusing" | "link_down" | "no_peers" | "syncing" | "flow_hold" | "clock_skew"
  | "ops_log_high" | "origin_silent" | "origin_stale" | "frames_dropped" | "stream_tag_conflict" | "config_mismatch"
  | "mixed_versions" | "gc_by_age_only" | "replica_of_mm"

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
/** `mm_mesh_closed:0` must hold for this many reads before the `gc_by_age_only` alert: it is 0 for a moment after a load. */
export const MESH_OPEN_READS = 3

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

  if (node.status === "disabled") {
    add({
      code: "replica_of_mm",
      severity: "info",
      message: "Plain replica of a multi-master node: it applies the frames of its primary with the multi-master rules.",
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
      message: node.status === "disabled"
        ? `The link to the primary ${link.address} is ${link.state}.`
        : `The link to ${link.address} is ${link.state}. The node keeps its writes for the peer (${link.pendingFrames} frames wait).`,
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
        message: `Stale origin ${shortId(origin.id)} (an old id after a restart?): no link names it and it has made no progress for ${origin.ageSeconds} s. GC by progress waits for it.`,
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
  if (node.meshClosed === false && (trend?.meshOpenReads ?? 0) >= MESH_OPEN_READS && node.peersConfigured > 0 && node.status !== "disabled") {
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
  node: MultimasterNode
  configs?: Record<string, string> | null
  /** The trend of the node over the reads of this connection, for the counter alerts. */
  trend?: MultimasterTrend
}

/** Alerts that need more than one node: configs that must be equal and differ. */
export const meshAlerts = (reports: MeshReport[]): MultimasterAlert[] => {
  const withConfigs = reports.filter((r) => r.configs)
  if (withConfigs.length < 2) return []
  return MULTIMASTER_CONFIGS.filter(({ mustMatch }) => mustMatch).flatMap(({ name }) => {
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

/** One member of a mesh. */
export interface MeshMember {
  /** The origin id, or `addr:<host:port>` while the origin is not known. */
  id: string
  originId?: string
  address?: string
  /** The report of this member, when a connection of Valkey Admin reads it. */
  reportKey?: string
  status?: string
  severity?: MultimasterSeverity
}

/** One link `from -> to`: `from` has a `master_<n>` line for `to`. */
export interface MeshEdge {
  from: string
  to: string
  link: MultimasterLink
}

export interface Mesh {
  members: MeshMember[]
  edges: MeshEdge[]
  /** The keys of the reports in this mesh. */
  reportKeys: string[]
}

const addressKey = (address: string) => `addr:${address}`

/**
 * The meshes of a set of reports. A member is an origin: the origin of a
 * report, of a link or of an auto-mesh entry. Two reports are in one mesh
 * when they are connected through the links that they report. A link whose
 * peer origin is not known yet names the peer by its address; when a report
 * or another link has that address with an origin, the two are one member.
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
  const touch = (id: string, patch: Partial<MeshMember>) => {
    const before = members.get(id)
    members.set(id, { ...before, ...patch, id, address: before?.address ?? patch.address })
    if (!parent.has(id)) parent.set(id, id)
    const address = members.get(id)!.address
    if (address && !addressToId.has(address)) addressToId.set(address, id)
  }

  for (const report of reports) {
    const id = report.node.originId ?? addressKey(report.address)
    touch(id, {
      originId: report.node.originId,
      address: report.address,
      reportKey: report.key,
      status: report.node.status,
      severity: report.node.severity,
    })
    addressToId.set(report.address, id)
  }
  for (const report of reports) {
    for (const link of report.node.links) {
      if (link.origin) touch(link.origin, { originId: link.origin, address: link.address })
    }
    for (const entry of report.node.autoMeshEntries) {
      if (entry.state === "member" && !entry.self) touch(entry.origin, { originId: entry.origin, address: entry.address })
    }
  }

  const memberOfLink = (link: MultimasterLink) => link.origin ?? addressToId.get(link.address) ?? addressKey(link.address)
  const edges: MeshEdge[] = []
  for (const report of reports) {
    const from = report.node.originId ?? addressKey(report.address)
    for (const link of report.node.links) {
      const to = memberOfLink(link)
      if (!members.has(to)) touch(to, { address: link.address })
      union(from, to)
      edges.push({ from, to, link })
    }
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

/** Group the reports by `mm_digest`. */
export const digestAgreement = (reports: MeshReport[]): DigestAgreement => {
  const groups = new Map<string, string[]>()
  for (const { address, node } of reports) {
    const digest = node.convergence.digest
    if (digest === undefined) continue
    groups.set(digest, [...(groups.get(digest) ?? []), address])
  }
  return {
    groups: [...groups.entries()].map(([digest, addresses]) => ({ digest, addresses })),
    comparable: reports.length > 1 && reports.every(({ node }) => node.synced && pendingFramesOf(node) === 0),
    agree: groups.size <= 1,
  }
}

/** The multi-master state of one node of a connection, as the server sends it. */
export interface MultimasterNodeReport {
  /** The node id of the node (`host-port`), the same as the dashboard and the cluster topology use. */
  nodeId: string
  /** `host:port` of the node. */
  address: string
  /** `null`: the node has no multi-master section (a plain Valkey). Absent when the read failed. */
  multimaster?: MultimasterNode | null
  /** The `CONFIG GET` reply for `MULTIMASTER_CONFIG_NAMES`. `null` when it failed (`configError`). */
  configs?: Record<string, string> | null
  configError?: string
  /** The INFO read of this node failed. */
  error?: string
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
  pending_frames: pendingFramesOf(node),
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
