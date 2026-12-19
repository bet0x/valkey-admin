import { describe, it, expect, beforeEach } from "vitest"
import { configureStore } from "@reduxjs/toolkit"
import { CONNECTED, ERROR, NOT_CONNECTED, VALKEY } from "@common/src/constants"
import reducer, { IDENTITIES_KEY, loadIdentities, multimasterFulfilled } from "./multimasterSlice"
import {
  connectionForAddress, sameNodeConnections, selectIdentities, selectIsMultimaster, selectMeshView, selectSameNodeConnections
} from "./multimasterSelectors"
import type { MultimasterPayload } from "@common/src/multimaster"
import { DEMO_NODES, demoConnId, demoPayload, type DemoNode } from "@/test/utils/multimaster-fixtures"
import connectionReducer, { deleteConnection } from "@/state/valkey-features/connection/connectionSlice"

type Conn = { status?: string; retrying?: boolean; userDisconnected?: boolean; host?: string; alias?: string }

const HAND_MADE = "10-79-20-13-6379-db0"

const makeStore = (overrides: Partial<Record<DemoNode | "handMade", Conn>> = {}) => configureStore({
  reducer: { [VALKEY.CONNECTION.name]: connectionReducer, [VALKEY.MULTIMASTER.name]: reducer },
  preloadedState: {
    [VALKEY.CONNECTION.name]: {
      connections: Object.fromEntries([...DEMO_NODES, ...(overrides.handMade ? ["handMade" as const] : [])].map((name) => {
        const o = overrides[name] ?? {}
        const id = name === "handMade" ? HAND_MADE : demoConnId(name)
        return [id, {
          status: o.status ?? CONNECTED,
          errorMessage: null,
          searchableText: "",
          connectionDetails: { host: o.host ?? name, port: "6379", db: 0, tls: false, alias: o.alias ?? "" },
          ...(o.retrying && { reconnect: { isRetrying: true, currentAttempt: 2, nextRetryAt: 5_000 } }),
          ...(o.userDisconnected && { userDisconnected: true }),
        }]
      })),
    },
  } as never,
  middleware: (getDefault) => getDefault({ thunk: false, serializableCheck: false }),
})

const loadAll = (store: ReturnType<typeof makeStore>) => {
  for (const name of DEMO_NODES) store.dispatch(multimasterFulfilled(demoPayload(name)))
}

const mm3Origin = () => demoPayload("mm3").nodes[0].multimaster!.originId!

/** A read of `name` whose links name `newOrigin` where they named the origin of mm3: mm3 restarted with a new origin id. */
const withNewMm3Origin = (name: DemoNode, newOrigin: string, fetchedAt = 2_000): MultimasterPayload => {
  const payload = demoPayload(name, {}, fetchedAt)
  const node = payload.nodes[0].multimaster!
  node.links = node.links.map((l) => (l.origin === mm3Origin() ? { ...l, origin: newOrigin } : l))
  return payload
}

/** A failed read of mm3, as the server sends it when the connection is lost. */
const lostMm3 = (fetchedAt = 2_000): MultimasterPayload => ({
  connectionId: demoConnId("mm3"),
  fetchedAt,
  nodes: [{ nodeId: "mm3-6379", address: "mm3:6379", error: "Connection refused", connectionLost: true }],
})

const mm3Member = (store: ReturnType<typeof makeStore>, from: DemoNode = "mm1") => {
  const view = selectMeshView(demoConnId(from))(store.getState())!
  const member = view.members.find((m) => m.addresses.includes("10.79.20.13:6379"))!
  const report = view.reports.find((r) => r.key === member.reportKey)
  return { view, member, report }
}

describe("a member that goes down and comes back", () => {
  beforeEach(() => localStorage.clear())

  it("keeps the last read of a node whose read fails, as a stale report with its name", () => {
    const store = makeStore()
    loadAll(store)
    store.dispatch(multimasterFulfilled(lostMm3()))
    const { view, member, report } = mm3Member(store)
    expect(view.members).toHaveLength(3)
    expect(member.address).toBe("mm3:6379")
    expect(report).toMatchObject({ stale: true, staleSince: 1_000, address: "mm3:6379" })
    expect(report!.node.links).toEqual([])
    expect(view.alerts.filter((a) => a.node === "mm3:6379").map((a) => a.code)).toEqual(["node_unreachable"])
    expect(view.memberReports.map((r) => r.address).sort()).toEqual(["mm1:6379", "mm2:6379"])
    expect(selectIsMultimaster(demoConnId("mm3"))(store.getState())).toBe(true)
  })

  it("shows the node of a reconnecting connection as reconnecting, and its own page too", () => {
    const store = makeStore({ mm3: { status: ERROR, retrying: true } })
    loadAll(store)
    expect(mm3Member(store).report).toMatchObject({ stale: true, linkState: "reconnecting", address: "mm3:6379" })
    expect(selectMeshView(demoConnId("mm3"))(store.getState())!.linkState).toBe("reconnecting")
  })

  it("names a member by the connection of the user while that connection is closed, never by the peer IP", () => {
    const closed = makeStore({ mm3: { status: NOT_CONNECTED, userDisconnected: true } })
    loadAll(closed)
    const state = closed.getState()
    const view = selectMeshView(demoConnId("mm1"))(state)!
    const member = view.members.find((m) => m.addresses.includes("10.79.20.13:6379"))!
    expect(member.reportKey).toBeUndefined()
    expect(view.connectionOf[member.id]).toEqual({ connectionId: demoConnId("mm3"), address: "mm3:6379", linkState: "closed" })
  })

  it("keeps the member and its name when the node restarts with the same origin id", () => {
    const store = makeStore({ mm3: { status: ERROR, retrying: true } })
    loadAll(store)
    expect(mm3Member(store).member.originId).toBe(mm3Origin())
    const back = makeStore()
    loadAll(back)
    back.dispatch(multimasterFulfilled(lostMm3()))
    back.dispatch(multimasterFulfilled(demoPayload("mm3", {}, 3_000)))
    const { member, report } = mm3Member(back)
    expect(report?.stale).toBeUndefined()
    expect([member.address, member.originId]).toEqual(["mm3:6379", mm3Origin()])
  })

  it("moves the stale report of the node to the new origin id that its peers give after a restart", () => {
    const store = makeStore({ mm3: { status: ERROR, retrying: true } })
    loadAll(store)
    store.dispatch(multimasterFulfilled(withNewMm3Origin("mm1", "f".repeat(40))))
    store.dispatch(multimasterFulfilled(withNewMm3Origin("mm2", "f".repeat(40))))
    const { view, member, report } = mm3Member(store)
    expect(view.members).toHaveLength(3)
    expect([member.address, member.originId, report?.linkState]).toEqual(["mm3:6379", "f".repeat(40), "reconnecting"])
    expect(view.mesh.edges.filter((e) => e.to === member.id)).toHaveLength(2)
  })

  it("takes the new origin id of the node when its connection is back", () => {
    const store = makeStore()
    loadAll(store)
    const fresh = demoPayload("mm3", {}, 3_000)
    fresh.nodes[0].multimaster!.originId = "e".repeat(40)
    store.dispatch(multimasterFulfilled(fresh))
    expect(selectIdentities(store.getState())[demoConnId("mm3")].originId).toBe("e".repeat(40))
  })
})

describe("node identities", () => {
  beforeEach(() => localStorage.clear())

  it("keeps the origin id, run id and address forms of each standalone connection, and drops them on delete", () => {
    const store = makeStore()
    const payload = demoPayload("mm3")
    payload.nodes[0].runId = "a".repeat(40)
    store.dispatch(multimasterFulfilled(payload))
    expect(selectIdentities(store.getState())[demoConnId("mm3")]).toEqual({
      originId: mm3Origin(), runId: "a".repeat(40), addresses: ["mm3:6379", "10.79.20.13:6379"],
    })
    store.dispatch(multimasterFulfilled(lostMm3()))
    expect(selectIdentities(store.getState())[demoConnId("mm3")].runId).toBe("a".repeat(40))
    store.dispatch(deleteConnection({ connectionId: demoConnId("mm3") }))
    expect(selectIdentities(store.getState())[demoConnId("mm3")]).toBeUndefined()
  })

  it("loads the identities of the last session, and ignores a damaged value", () => {
    localStorage.setItem(IDENTITIES_KEY, JSON.stringify({ a: { addresses: ["x:1"] } }))
    expect(loadIdentities()).toEqual({ a: { addresses: ["x:1"] } })
    localStorage.setItem(IDENTITIES_KEY, "{not json")
    expect(loadIdentities()).toEqual({})
  })
})

describe("connections to one node", () => {
  beforeEach(() => localStorage.clear())

  it("finds a hand-made connection by IP as the same node as mm3, by its address forms", () => {
    const store = makeStore({ handMade: { host: "10.79.20.13" } })
    loadAll(store)
    expect(selectSameNodeConnections(HAND_MADE)(store.getState())).toEqual([demoConnId("mm3")])
    expect(selectSameNodeConnections(demoConnId("mm3"))(store.getState())).toEqual([HAND_MADE])
    expect(selectSameNodeConnections(demoConnId("mm1"))(store.getState())).toEqual([])
  })

  it("finds two connections to one node by origin id, and two plain nodes by run id", () => {
    const store = makeStore({ handMade: { host: "10.79.20.99" } })
    loadAll(store)
    const viaOtherName = demoPayload("mm3")
    viaOtherName.connectionId = HAND_MADE
    viaOtherName.nodes[0] = { ...viaOtherName.nodes[0], address: "10.79.20.99:6379", aliases: [] }
    store.dispatch(multimasterFulfilled(viaOtherName))
    expect(selectSameNodeConnections(HAND_MADE)(store.getState())).toEqual([demoConnId("mm3")])

    const state = store.getState()
    const connections = state[VALKEY.CONNECTION.name].connections
    const identities = {
      [demoConnId("plain")]: { runId: "r1", addresses: ["plain:6379"] },
      [HAND_MADE]: { runId: "r1", addresses: ["other:1"] },
    }
    expect(sameNodeConnections(HAND_MADE, connections, identities)).toEqual([demoConnId("plain")])
  })

  it("finds the connection of a peer address from the identities, after a restart with a new origin id", () => {
    const store = makeStore()
    loadAll(store)
    const state = store.getState()
    const connections = state[VALKEY.CONNECTION.name].connections
    expect(connectionForAddress("10.79.20.13:6379", connections, selectIdentities(state))).toBe(demoConnId("mm3"))
    expect(connectionForAddress("mm2:6379", connections, selectIdentities(state))).toBe(demoConnId("mm2"))
    expect(connectionForAddress("10.79.20.77:6379", connections, selectIdentities(state))).toBeUndefined()
  })
})

describe("two reports with one origin id", () => {
  beforeEach(() => localStorage.clear())

  const withRun = (payload: MultimasterPayload, runId: string) => ({ ...payload, nodes: [{ ...payload.nodes[0], runId }] })

  it("keeps two nodes (two run ids) apart, with a critical duplicate_origin alert", () => {
    const store = makeStore({ handMade: { host: "10.79.20.99" } })
    loadAll(store)
    store.dispatch(multimasterFulfilled(withRun(demoPayload("mm3"), "run-mm3")))
    const copy = withRun(demoPayload("mm3"), "run-copy")
    copy.connectionId = HAND_MADE
    copy.nodes[0] = { ...copy.nodes[0], nodeId: "copy", address: "10.79.20.99:6379", aliases: [] }
    store.dispatch(multimasterFulfilled(copy))
    const view = selectMeshView(demoConnId("mm1"))(store.getState())!
    expect(view.memberReports.filter((r) => r.node.originId === mm3Origin()).map((r) => r.address).sort())
      .toEqual(["10.79.20.99:6379", "mm3:6379"])
    expect(view.alerts.filter((a) => a.code === "duplicate_origin").map((a) => a.severity)).toEqual(["critical"])
  })

  it("gives one report for two connections to one node (one run id), the good read over a stale one", () => {
    const store = makeStore({ handMade: { host: "10.79.20.13" }, mm3: { status: ERROR, retrying: true } })
    loadAll(store)
    const viaIp = withRun(demoPayload("mm3"), "run-mm3")
    viaIp.connectionId = HAND_MADE
    viaIp.nodes[0] = { ...viaIp.nodes[0], nodeId: "ip", address: "10.79.20.13:6379", aliases: [] }
    store.dispatch(multimasterFulfilled(viaIp))
    const view = selectMeshView(demoConnId("mm1"))(store.getState())!
    const mm3 = view.reports.filter((r) => r.node.originId === mm3Origin())
    expect(mm3.map((r) => [r.address, Boolean(r.stale)])).toEqual([["10.79.20.13:6379", false]])
    expect(view.alerts.some((a) => a.code === "duplicate_origin")).toBe(false)
    const own = selectMeshView(demoConnId("mm3"))(store.getState())!
    expect(own.reports.filter((r) => r.node.originId === mm3Origin()).map((r) => [r.address, Boolean(r.stale)]))
      .toEqual([["10.79.20.13:6379", false]])
  })
})
