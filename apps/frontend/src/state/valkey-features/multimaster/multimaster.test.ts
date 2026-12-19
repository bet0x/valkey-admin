import { describe, it, expect } from "vitest"
import { configureStore } from "@reduxjs/toolkit"
import { CONNECTED, ERROR, VALKEY } from "@common/src/constants"
import reducer, {
  multimasterFulfilled, multimasterHistoryError, multimasterHistoryFulfilled, multimasterPageClosed, multimasterPageOpened,
  multimasterRequested
} from "./multimasterSlice"
import {
  meshViewOf, selectIsMultimaster, selectMeshSeverity, selectMeshView, selectMultimasterPagesOpen
} from "./multimasterSelectors"
import { connIdOf, nodeReport, payloadOf } from "@/test/utils/multimaster-fixtures"
import connectionReducer, { closeConnectionFulfilled } from "@/state/valkey-features/connection/connectionSlice"

const connection = (port: number, status: string = CONNECTED) => ({
  status, errorMessage: null, searchableText: "", connectionDetails: { host: "127.0.0.1", port: String(port), db: 0, tls: false },
})

const makeStore = (ports: number[], statuses: Record<number, string> = {}) => configureStore({
  reducer: { [VALKEY.CONNECTION.name]: connectionReducer, [VALKEY.MULTIMASTER.name]: reducer },
  preloadedState: {
    [VALKEY.CONNECTION.name]: { connections: Object.fromEntries(ports.map((p) => [connIdOf(p), connection(p, statuses[p])])) },
  } as never,
  middleware: (getDefault) => getDefault({ thunk: false, serializableCheck: false }),
})

describe("multimaster slice", () => {
  it("stores each read, and keeps a trend for the counter alerts", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterRequested({ connectionId: connIdOf(7891) }))
    expect(store.getState()[VALKEY.MULTIMASTER.name].connections[connIdOf(7891)].loading).toBe(true)
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891)))
    const entry = store.getState()[VALKEY.MULTIMASTER.name].connections[connIdOf(7891)]
    expect(entry.loading).toBe(false)
    expect(entry.trends!["127-0-0-1-7891"]).toMatchObject({ at: 1_000, meshOpenReads: 0 })
  })

  it("raises frames_dropped only when the counter grows between reads", () => {
    const store = makeStore([7891])
    const read = (dropped: number, at: number) => {
      const payload = payloadOf("healthy-7891", 7891, {}, at)
      payload.nodes[0].multimaster!.frames.pendingDropped = dropped
      store.dispatch(multimasterFulfilled(payload))
      return selectMeshView(connIdOf(7891))(store.getState())!.alerts.map((a) => a.code)
    }
    expect(read(500, 1_000)).toEqual([])
    expect(read(500, 6_000)).toEqual([])
    expect(read(700, 11_000)).toEqual(["frames_dropped"])
    expect(read(700, 80_000)).toEqual([])
  })

  it("counts the open pages, and drops a connection that closes", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterPageOpened({ connectionId: connIdOf(7891) }))
    expect(selectMultimasterPagesOpen(store.getState())).toBe(true)
    store.dispatch(multimasterPageClosed())
    expect(selectMultimasterPagesOpen(store.getState())).toBe(false)
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891)))
    store.dispatch(closeConnectionFulfilled({ connectionId: connIdOf(7891) }))
    expect(store.getState()[VALKEY.MULTIMASTER.name].connections[connIdOf(7891)]).toBeUndefined()
  })

  it("keeps the history of a node, or its error", () => {
    const store = makeStore([7891])
    const series = { pending_frames: { series: [{ timestamp: 1, value: 2 }] } }
    store.dispatch(multimasterHistoryFulfilled({ connectionId: connIdOf(7891), history: series }))
    expect(store.getState()[VALKEY.MULTIMASTER.name].history[connIdOf(7891)].data).toEqual(series)
    store.dispatch(multimasterHistoryError({ connectionId: connIdOf(7891), error: "no epic", errorKind: "unavailable" }))
    expect(store.getState()[VALKEY.MULTIMASTER.name].history[connIdOf(7891)]).toMatchObject({ error: "no epic", errorKind: "unavailable" })
    expect(store.getState()[VALKEY.MULTIMASTER.name].history[connIdOf(7891)].data).toBeUndefined()
  })
})

describe("mesh view", () => {
  it("joins the reports of all open connections of one mesh", () => {
    const store = makeStore([7891, 7892, 7893])
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891)))
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7892", 7892)))
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7893", 7893)))
    const view = selectMeshView(connIdOf(7892))(store.getState())!
    expect(view.reports.map((r) => r.address)).toEqual(["127.0.0.1:7892", "127.0.0.1:7891", "127.0.0.1:7893"])
    expect(view.mesh.members).toHaveLength(3)
    expect(view.mesh.edges).toHaveLength(6)
    expect(view.status).toBe("ok")
    expect(view.severity).toBe("ok")
    expect(view.digest.agree).toBe(true)
    expect(selectMeshSeverity(connIdOf(7892))(store.getState())).toBe("ok")
  })

  it("shows the peers of one connection as members that do not report", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891)))
    const view = selectMeshView(connIdOf(7891))(store.getState())!
    expect(view.mesh.members.map((m) => [m.address, m.reportKey !== undefined]).sort()).toEqual([
      ["127.0.0.1:7891", true], ["127.0.0.1:7892", false], ["127.0.0.1:7893", false],
    ])
  })

  it("leaves out a connection that is not open", () => {
    const store = makeStore([7891, 7892], { 7892: ERROR })
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891)))
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7892", 7892)))
    expect(selectMeshView(connIdOf(7891))(store.getState())!.reports).toHaveLength(1)
    expect(selectMeshView(connIdOf(7892))(store.getState())).toBeUndefined()
  })

  it("is critical for a diverged mesh, from the server verdict", () => {
    const store = makeStore([7891, 7892, 7893])
    for (const port of [7891, 7892, 7893]) store.dispatch(multimasterFulfilled(payloadOf(`diverged-${port}`, port)))
    const view = selectMeshView(connIdOf(7891))(store.getState())!
    expect(view.severity).toBe("critical")
    expect(view.status).toBe("diverged")
    expect(view.alerts[0].code).toBe("diverged")
  })

  it("warns for a link that is down", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterFulfilled(payloadOf("link-down-7891", 7891)))
    const view = selectMeshView(connIdOf(7891))(store.getState())!
    expect(view.severity).toBe("warning")
    expect(view.alerts.map((a) => [a.code, a.peer])).toEqual([["link_down", "127.0.0.1:7893"]])
  })

  it("hides everything for a plain Valkey", () => {
    const store = makeStore([7894])
    store.dispatch(multimasterFulfilled(payloadOf("plain-valkey-9.2.2", 7894)))
    expect(selectIsMultimaster(connIdOf(7894))(store.getState())).toBe(false)
    expect(selectMeshView(connIdOf(7894))(store.getState())).toBeUndefined()
    expect(selectMeshSeverity(connIdOf(7894))(store.getState())).toBeUndefined()
  })

  it("reads each primary of a cluster connection, and lists the nodes that failed", () => {
    const entries = {
      c: {
        loading: false,
        payload: {
          connectionId: "c", clusterId: "k", fetchedAt: 1,
          nodes: [nodeReport("healthy-7891", 7891), { nodeId: "127-0-0-1-7999", address: "127.0.0.1:7999", error: "timeout" }],
        },
      },
    }
    const view = meshViewOf(entries, { c: connection(7891) } as never, "c")!
    expect(view.reports.map((r) => r.key)).toEqual(["c|127-0-0-1-7891"])
    expect(view.errors.map((e) => e.address)).toEqual(["127.0.0.1:7999"])
  })
})
