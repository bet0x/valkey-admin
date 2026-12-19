import { describe, it, expect } from "vitest"
import { configureStore } from "@reduxjs/toolkit"
import { CONNECTED, ERROR, NOT_CONNECTED, VALKEY } from "@common/src/constants"
import reducer, {
  multimasterFulfilled, multimasterHistoryError, multimasterHistoryFulfilled, multimasterPageClosed, multimasterPageOpened,
  multimasterRequested
} from "./multimasterSlice"
import {
  meshViewOf, selectIsMultimaster, selectMeshSeverity, selectMeshView, selectMultimasterKind, selectMultimasterPagesOpen
} from "./multimasterSelectors"
import { DEMO_NODES, connIdOf, demoConnId, demoLaterPayload, demoPayload, nodeReport, payloadOf } from "@/test/utils/multimaster-fixtures"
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

const demoStore = () => configureStore({
  reducer: { [VALKEY.CONNECTION.name]: connectionReducer, [VALKEY.MULTIMASTER.name]: reducer },
  preloadedState: {
    [VALKEY.CONNECTION.name]: {
      connections: Object.fromEntries(DEMO_NODES.map((name) => [demoConnId(name), {
        status: CONNECTED, errorMessage: null, searchableText: "", connectionDetails: { host: name, port: "6379", db: 0, tls: false },
      }])),
    },
  } as never,
  middleware: (getDefault) => getDefault({ thunk: false, serializableCheck: false }),
})

describe("the demo mesh with 5 connections by service name", () => {
  const loaded = () => {
    const store = demoStore()
    for (const name of DEMO_NODES) store.dispatch(multimasterFulfilled(demoPayload(name)))
    return store
  }

  it("shows the 3 members and the replica under mm1 from each member", () => {
    const store = loaded()
    for (const name of ["mm1", "mm2", "mm3"] as const) {
      const view = selectMeshView(demoConnId(name))(store.getState())!
      expect(view.self).toBe("member")
      expect(view.members.map((m) => [m.address, Boolean(m.reportKey)]).sort()).toEqual([
        ["mm1:6379", true], ["mm2:6379", true], ["mm3:6379", true],
      ])
      const mm1 = view.members.find((m) => m.address === "mm1:6379")!
      expect(view.replicas.map((m) => [m.address, m.primaryId, Boolean(m.reportKey)])).toEqual([["replica:6379", mm1.id, true]])
      expect(view.mesh.edges).toHaveLength(6)
      expect(view.memberReports).toHaveLength(3)
    }
  })

  it("gives the replica a replica view of the mesh of mm1", () => {
    const view = selectMeshView(demoConnId("replica"))(loaded().getState())!
    expect(view.self).toBe("replica")
    expect(view.replica?.member.address).toBe("replica:6379")
    expect(view.replica?.primary?.address).toBe("mm1:6379")
    expect(view.members).toHaveLength(3)
    expect(view.status).not.toBe("disabled")
  })

  it("shows the replica with its primary only, and Connect, when no member is connected", () => {
    const store = demoStore()
    store.dispatch(multimasterFulfilled(demoPayload("replica")))
    const view = selectMeshView(demoConnId("replica"))(store.getState())!
    expect(view.replica?.primary).toMatchObject({ address: "10.79.20.11:6379", kind: "member" })
    expect(view.replica?.primary?.reportKey).toBeUndefined()
    expect(view.memberReports).toEqual([])
  })

  it("classifies the connections: members, a read replica and plain Valkey", () => {
    const state = loaded().getState()
    expect(DEMO_NODES.map((name) => selectMultimasterKind(demoConnId(name))(state)))
      .toEqual(["member", "member", "member", undefined, "replica"])
    expect(selectIsMultimaster(demoConnId("plain"))(state)).toBe(false)
  })

  it("treats a node with mm_status:disabled and no multi-master primary as plain", () => {
    const store = makeStore([7895])
    store.dispatch(multimasterFulfilled(payloadOf("detached-7895", 7895)))
    expect(selectIsMultimaster(connIdOf(7895))(store.getState())).toBe(false)
    expect(selectMeshView(connIdOf(7895))(store.getState())).toBeUndefined()
  })

  it("joins two connections to one node by its origin id", () => {
    const store = loaded()
    const byIp = { ...demoPayload("mm2"), connectionId: "10-79-20-12-6379-db0" }
    store.dispatch(multimasterFulfilled(byIp))
    const view = selectMeshView(demoConnId("mm1"))(store.getState())!
    expect(view.memberReports).toHaveLength(3)
  })
})

describe("multimaster slice", () => {
  it("keeps the live traffic of each node: no rate on the first read, rates per second after, none after a reset", () => {
    const store = demoStore()
    const traffic = () => store.getState()[VALKEY.MULTIMASTER.name].connections[demoConnId("mm1")].traffic!["mm1-6379"]
    store.dispatch(multimasterFulfilled(demoPayload("mm1")))
    expect(traffic().rates).toBeUndefined()
    expect(traffic().ops).toEqual([])
    store.dispatch(multimasterFulfilled(demoLaterPayload("mm1", 2)))
    expect(traffic().rates!.seconds).toBe(2)
    expect(traffic().rates!.links["10.79.20.12:6379"].txPerSec).toBe(5000)
    expect(traffic().rates!.replicas["10.79.20.15:6379"]).toBe(1_000_000)
    expect(traffic().ops).toEqual([{ at: 3_000, value: 40_000 }])
    store.dispatch(multimasterFulfilled(demoLaterPayload("mm1", 3, { framesPerSec: 10_000 / 3, opsPerSec: 100 })))
    expect(traffic().rates!.links["10.79.20.12:6379"].txPerSec).toBe(0)
    expect(traffic().ops.map((o) => o.value)).toEqual([40_000, 100])
    store.dispatch(multimasterFulfilled(demoPayload("mm1", {}, 5_000)))
    expect(traffic().rates!.links["10.79.20.12:6379"].txPerSec).toBeUndefined()
    store.dispatch(multimasterFulfilled(demoLaterPayload("mm1", 70)))
    expect(traffic().ops).toEqual([{ at: 71_000, value: 40_000 }])
  })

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

  it("leaves out a closed connection, and keeps a broken one as a stale report", () => {
    const store = makeStore([7891, 7892, 7893], { 7892: ERROR, 7893: NOT_CONNECTED })
    for (const port of [7891, 7892, 7893]) store.dispatch(multimasterFulfilled(payloadOf(`healthy-${port}`, port)))
    const view = selectMeshView(connIdOf(7891))(store.getState())!
    expect(view.reports.map((r) => [r.address, Boolean(r.stale), r.linkState])).toEqual([
      ["127.0.0.1:7891", false, undefined], ["127.0.0.1:7892", true, "down"],
    ])
    expect(view.memberReports).toHaveLength(1)
    expect(selectMeshView(connIdOf(7892))(store.getState())!.linkState).toBe("down")
    expect(selectMeshView(connIdOf(7893))(store.getState())).toBeUndefined()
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
