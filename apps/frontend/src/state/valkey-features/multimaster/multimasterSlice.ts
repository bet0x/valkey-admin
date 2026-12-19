import { createSlice, type PayloadAction } from "@reduxjs/toolkit"
import { VALKEY } from "@common/src/constants.ts"
import {
  nextTrend, type MultimasterErrorPayload, type MultimasterHistoryMetric, type MultimasterPayload, type MultimasterTrend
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

export interface MultimasterState {
  connections: Record<string, MultimasterConnectionEntry>
  history: Record<string, MultimasterHistoryEntry>
  /** The Multi-Master pages that are open: the poll is fast while one is open. */
  openPages: number
}

const initialState: MultimasterState = { connections: {}, history: {}, openPages: 0 }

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
      const before = entry.trends ?? {}
      entry.trends = Object.fromEntries(action.payload.nodes.flatMap((report) => (report.multimaster
        ? [[report.nodeId, nextTrend(before[report.nodeId], report.multimaster, action.payload.fetchedAt)]]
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
      .addCase(deleteConnection, (state, action) => dropConnection(state, action.payload.connectionId))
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
