import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { configureStore } from "@reduxjs/toolkit"
import {
  CONNECTED, MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS, MULTIMASTER_LIVE_POLL_INTERVAL_MS, MULTIMASTER_POLL_INTERVAL_MS, VALKEY
} from "@common/src/constants"
import { multimasterEpics } from "./multimasterEpics"
import { rxjsMiddleware } from "@/state/middleware/rxjsMiddleware/rxjsMiddleware"
import connectionReducer, { standaloneConnectFulfilled } from "@/state/valkey-features/connection/connectionSlice"
import multimasterReducer, {
  multimasterFulfilled, multimasterPageClosed, multimasterPageOpened
} from "@/state/valkey-features/multimaster/multimasterSlice"
import { connIdOf, payloadOf } from "@/test/utils/multimaster-fixtures"
import { connectFulfilled as wsConnectFulfilled } from "@/state/wsconnection/wsConnectionSlice"

const sent = vi.fn()
vi.mock("./wsEpics", () => ({ getSocket: () => ({ next: sent }) }))

const MM = connIdOf(7891)
const PLAIN = connIdOf(7894)

const makeStore = () => configureStore({
  reducer: { [VALKEY.CONNECTION.name]: connectionReducer, [VALKEY.MULTIMASTER.name]: multimasterReducer },
  preloadedState: {
    [VALKEY.CONNECTION.name]: {
      connections: Object.fromEntries([MM, PLAIN].map((id) => [id, {
        status: CONNECTED, errorMessage: null, searchableText: "", connectionDetails: { host: "127.0.0.1", port: "1", db: 0 },
      }])),
    },
  } as never,
  middleware: (getDefault) => getDefault({ thunk: false, serializableCheck: false }).concat(rxjsMiddleware),
})

const requests = (connectionId: string) =>
  sent.mock.calls.filter(([a]) => a.type === VALKEY.MULTIMASTER.multimasterRequested && a.payload.connectionId === connectionId).length

describe("multimaster epics", () => {
  let sub: { unsubscribe: () => void }
  let store: ReturnType<typeof makeStore>

  beforeEach(() => {
    vi.useFakeTimers()
    sent.mockClear()
    store = makeStore()
    sub = multimasterEpics(store).subscribe()
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891)))
    store.dispatch(multimasterFulfilled(payloadOf("plain-valkey-9.2.2", 7894)))
  })

  afterEach(() => {
    sub.unsubscribe()
    vi.useRealTimers()
  })

  it("reads the state of a connection when it connects", () => {
    store.dispatch(standaloneConnectFulfilled({ connectionId: PLAIN, connectionDetails: {} } as never))
    expect(requests(PLAIN)).toBe(1)
  })

  it("polls the multi-master connections every 30 s, every second while a page is open, every 5 s while it is hidden", () => {
    vi.advanceTimersByTime(MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS)
    expect([requests(MM), requests(PLAIN)]).toEqual([1, 0])
    store.dispatch(multimasterPageOpened({ connectionId: MM }))
    vi.advanceTimersByTime(MULTIMASTER_LIVE_POLL_INTERVAL_MS * 3)
    expect(requests(MM)).toBe(4)
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    document.dispatchEvent(new Event("visibilitychange"))
    vi.advanceTimersByTime(MULTIMASTER_POLL_INTERVAL_MS - 1)
    expect(requests(MM)).toBe(4)
    vi.advanceTimersByTime(1)
    expect(requests(MM)).toBe(5)
    visibility.mockRestore()
    document.dispatchEvent(new Event("visibilitychange"))
    vi.advanceTimersByTime(MULTIMASTER_LIVE_POLL_INTERVAL_MS)
    expect(requests(MM)).toBe(6)
    store.dispatch(multimasterPageClosed())
    vi.advanceTimersByTime(MULTIMASTER_POLL_INTERVAL_MS * 3)
    expect(requests(MM)).toBe(6)
    expect(requests(PLAIN)).toBe(0)
  })

  it("keeps one poll loop after WebSocket reconnects and connection reconnects", () => {
    for (let i = 0; i < 3; i++) {
      store.dispatch(wsConnectFulfilled())
      store.dispatch(standaloneConnectFulfilled({ connectionId: MM, connectionDetails: {} } as never))
    }
    const atStart = requests(MM)
    vi.advanceTimersByTime(MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS)
    expect(requests(MM) - atStart).toBe(1)
  })

  it("keeps polling a node whose read failed, so it comes back without a reload", () => {
    store.dispatch(multimasterFulfilled({
      connectionId: MM, fetchedAt: 2_000, nodes: [{ nodeId: "127-0-0-1-7891", address: "127.0.0.1:7891", error: "Connection refused" }],
    }))
    vi.advanceTimersByTime(MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS)
    expect(requests(MM)).toBe(1)
  })
})
