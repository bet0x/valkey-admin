import { createSlice, type PayloadAction } from "@reduxjs/toolkit"
import { VALKEY } from "@common/src/constants.ts"
import {
  nextTrend, nodeRates, type MultimasterErrorPayload, type MultimasterHistoryMetric, type MultimasterPayload, type MultimasterTrend,
  type NodeRates
} from "@common/src/multimaster.ts"
import { nodeDataKey } from "../node-data-key"
import { closeConnectionFulfilled, deleteConnection } from "@/state/valkey-features/connection/connectionSlice"

/** The last multi-master read of one connection. */
export interface MultimasterConnectionEntry {
  payload?: MultimasterPayload
  error?: string
  loading: boolean
  /** The trend of each multi-master node over the reads of this connection, by node id: the counter alerts and the mesh-closed debounce. */
  trends?: Record<string, MultimasterTrend>
  /** The live traffic of each multi-master node over the last reads of this connection, by node id. */
  traffic?: Record<string, NodeTraffic>
}

/** The live traffic of one node: the rates between the last two reads, and its ops per second over `TRAFFIC_WINDOW_MS`. */
export interface NodeTraffic {
  rates?: NodeRates
  ops: { at: number; value: number }[]
}

/** How long the ops per second of a node stay for its sparkline. */
export const TRAFFIC_WINDOW_MS = 60_000

/** The next traffic of a node from the previous read and this one. */
const nextTraffic = (
  before: NodeTraffic | undefined, previous: MultimasterPayload | undefined, report: MultimasterPayload["nodes"][number], at: number,
): NodeTraffic => {
  if (report.staleSince !== undefined) return { ops: before?.ops ?? [] }
  const previousNode = previous?.nodes.find((n) => n.nodeId === report.nodeId)?.multimaster ?? undefined
  const rates = previous ? nodeRates(previousNode, report.multimaster!, at - previous.fetchedAt) : undefined
  const ops = (before?.ops ?? []).filter((sample) => at - sample.at < TRAFFIC_WINDOW_MS && sample.at < at)
  const value = report.multimaster!.opsPerSec
  return { ...(rates && { rates }), ops: value === undefined ? ops : [...ops, { at, value }] }
}

export type MultimasterHistory = Partial<Record<MultimasterHistoryMetric, { series: { timestamp: number; value: number }[] }>>

/** The collector history of one node, keyed by `nodeDataKey`. */
export interface MultimasterHistoryEntry {
  data?: MultimasterHistory
  error?: string
  /** `collector-access` (see `accessState`) or `unavailable` (the collector has no multi-master data for the node). */
  errorKind?: string
  accessState?: string
  loading: boolean
}

/**
 * What tells the node of a standalone connection from other nodes: its origin
 * id (a multi-master node), its run id, and its address forms (the address of
 * the connection and the aliases that the server found). Kept in local storage,
 * so the mesh and the Connections page know the node of a connection while it
 * is down, and after a reload.
 */
export interface NodeIdentity {
  originId?: string
  runId?: string
  /** `host:port` of the connection, then the other forms. */
  addresses: string[]
}

export interface MultimasterState {
  connections: Record<string, MultimasterConnectionEntry>
  history: Record<string, MultimasterHistoryEntry>
  /** The Multi-Master pages that are open: the poll is fast while one is open. */
  openPages: number
  /** The node of each standalone connection, by connection id (see `NodeIdentity`). */
  identities: Record<string, NodeIdentity>
}

export const IDENTITIES_KEY = "valkey-admin.multimaster.identities"

/** The identities of the last session, from local storage. */
export const loadIdentities = (): Record<string, NodeIdentity> => {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(IDENTITIES_KEY) : null
    const parsed = saved ? JSON.parse(saved) : {}
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const initialState = (): MultimasterState => ({ connections: {}, history: {}, openPages: 0, identities: loadIdentities() })

export interface MultimasterRequestPayload {
  connectionId: string
  clusterId?: string
}

export interface MultimasterHistoryRequestPayload {
  connectionId: string
  clusterId?: string
  nodeId?: string
  timeRange?: number
}

type HistoryReply = { connectionId: string; clusterId?: string; nodeId?: string }

const entryOf = (state: MultimasterState, connectionId: string) =>
  (state.connections[connectionId] ??= { loading: false })

const historyOf = (state: MultimasterState, reply: HistoryReply) =>
  (state.history[nodeDataKey(reply)] ??= { loading: false })

const dropConnection = (state: MultimasterState, connectionId: string) => {
  delete state.connections[connectionId]
  delete state.history[connectionId]
}

const multimasterSlice = createSlice({
  name: VALKEY.MULTIMASTER.name,
  initialState,
  reducers: {
    multimasterRequested: (state, action: PayloadAction<MultimasterRequestPayload>) => {
      entryOf(state, action.payload.connectionId).loading = true
    },
    multimasterFulfilled: (state, action: PayloadAction<MultimasterPayload>) => {
      const entry = entryOf(state, action.payload.connectionId)
      const previous = entry.payload
      const nodes = action.payload.nodes.map((report) => {
        if (report.multimaster !== undefined || !report.error) return report
        const before = previous?.nodes.find((n) => n.nodeId === report.nodeId)
        if (!before?.multimaster) return report
        return {
          ...before,
          error: report.error,
          ...(report.connectionLost && { connectionLost: true }),
          staleSince: before.staleSince ?? previous!.fetchedAt,
        }
      })
      action = { ...action, payload: { ...action.payload, nodes } }
      const [single] = nodes
      if (!action.payload.clusterId && nodes.length === 1 && single.staleSince === undefined && !single.error) {
        state.identities[action.payload.connectionId] = {
          ...(single.multimaster?.originId && { originId: single.multimaster.originId }),
          ...(single.runId && { runId: single.runId }),
          addresses: [single.address, ...(single.aliases ?? [])],
        }
      }
      const before = entry.trends ?? {}
      entry.trends = Object.fromEntries(action.payload.nodes.flatMap((report) => (report.multimaster
        ? [[report.nodeId, nextTrend(before[report.nodeId], report.multimaster, action.payload.fetchedAt)]]
        : [])))
      const traffic = entry.traffic ?? {}
      entry.traffic = Object.fromEntries(action.payload.nodes.flatMap((report) => (report.multimaster
        ? [[report.nodeId, nextTraffic(traffic[report.nodeId], entry.payload, report, action.payload.fetchedAt)]]
        : [])))
      entry.payload = action.payload
      entry.loading = false
      delete entry.error
    },
    multimasterError: (state, action: PayloadAction<MultimasterErrorPayload>) => {
      const entry = entryOf(state, action.payload.connectionId)
      entry.error = action.payload.error
      entry.loading = false
    },
    multimasterHistoryRequested: (state, action: PayloadAction<MultimasterHistoryRequestPayload>) => {
      historyOf(state, action.payload).loading = true
    },
    multimasterHistoryFulfilled: (state, action: PayloadAction<HistoryReply & { history: MultimasterHistory }>) => {
      const entry = historyOf(state, action.payload)
      entry.data = action.payload.history
      entry.loading = false
      delete entry.error
      delete entry.errorKind
      delete entry.accessState
    },
    multimasterHistoryError: (
      state,
      action: PayloadAction<HistoryReply & { error: string; errorKind?: string; accessState?: string }>,
    ) => {
      const entry = historyOf(state, action.payload)
      const { error, errorKind, accessState } = action.payload
      Object.assign(entry, { error, errorKind, accessState, loading: false })
      delete entry.data
    },
    multimasterPageOpened: {
      reducer: (state) => {
        state.openPages += 1
      },
      prepare: (payload: MultimasterRequestPayload) => ({ payload }),
    },
    multimasterPageClosed: (state) => {
      state.openPages = Math.max(0, state.openPages - 1)
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(closeConnectionFulfilled, (state, action) => dropConnection(state, action.payload.connectionId))
      .addCase(deleteConnection, (state, action) => {
        dropConnection(state, action.payload.connectionId)
        delete state.identities[action.payload.connectionId]
      })
  },
})

export default multimasterSlice.reducer
export const {
  multimasterRequested,
  multimasterFulfilled,
  multimasterError,
  multimasterHistoryRequested,
  multimasterHistoryFulfilled,
  multimasterHistoryError,
  multimasterPageOpened,
  multimasterPageClosed,
} = multimasterSlice.actions
