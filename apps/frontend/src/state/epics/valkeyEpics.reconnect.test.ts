import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { configureStore } from "@reduxjs/toolkit"
import { CONNECTED, CONNECTING, ERROR, VALKEY } from "@common/src/constants"
import { connectionEpic, valkeyRetryEpic } from "./valkeyEpics"
import { rxjsMiddleware } from "@/state/middleware/rxjsMiddleware/rxjsMiddleware"
import connectionReducer, {
  closeConnection, connectPending, connectRejected, standaloneConnectFulfilled
} from "@/state/valkey-features/connection/connectionSlice"

const sent = vi.fn()
vi.mock("./wsEpics", () => ({ getSocket: () => ({ next: sent }) }))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))

const A = "127-0-0-1-7891-db0"
const B = "127-0-0-1-7892-db0"
const details = (port: number) => ({ host: "127.0.0.1", port: String(port), db: 0, tls: false, password: "" })

const makeStore = () => configureStore({
  reducer: { [VALKEY.CONNECTION.name]: connectionReducer },
  preloadedState: {
    [VALKEY.CONNECTION.name]: {
      connections: Object.fromEntries([[A, 7891], [B, 7892]].map(([id, port]) => [id, {
        status: CONNECTED, errorMessage: null, searchableText: "", connectionDetails: details(port as number),
        connectionHistory: [{ timestamp: 1, event: CONNECTED }],
      }])),
    },
  } as never,
  middleware: (getDefault) => getDefault({ thunk: false, serializableCheck: false }).concat(rxjsMiddleware),
})

const retries = (connectionId: string) =>
  sent.mock.calls.filter(([a]) => a.type === connectPending.type && a.payload.connectionId === connectionId && a.payload.isRetry).length

const lost = (connectionId: string) => connectRejected({ connectionId, errorMessage: "Connection to Valkey instance lost", shouldRetry: true })

describe("the reconnect of a Valkey connection", () => {
  let subs: { unsubscribe: () => void }[]
  let store: ReturnType<typeof makeStore>
  const conn = (id: string) => store.getState()[VALKEY.CONNECTION.name].connections[id]

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    sent.mockClear()
    Object.values(toasts).forEach((t) => t.mockClear())
    store = makeStore()
    subs = [valkeyRetryEpic(store).subscribe(), connectionEpic(store).subscribe()]
  })

  afterEach(() => {
    subs.forEach((s) => s.unsubscribe())
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** Fail each retry of `id` until `attempts` retries are sent. */
  const failRetries = async (id: string, attempts: number) => {
    for (let i = retries(id); i < attempts; i++) {
      await vi.advanceTimersByTimeAsync(conn(id).reconnect!.nextRetryDelay!)
      store.dispatch(lost(id))
    }
  }

  it("retries after 1 s, 2 s, 5 s, then every 5 s, with no limit", async () => {
    store.dispatch(lost(A))
    expect(conn(A).reconnect).toMatchObject({ isRetrying: true, currentAttempt: 1, nextRetryDelay: 1000 })
    const delays: number[] = []
    for (let i = 0; i < 12; i++) {
      delays.push(conn(A).reconnect!.nextRetryDelay!)
      await vi.advanceTimersByTimeAsync(conn(A).reconnect!.nextRetryDelay! - 1)
      expect(retries(A)).toBe(i)
      await vi.advanceTimersByTimeAsync(1)
      expect(retries(A)).toBe(i + 1)
      expect(conn(A).status).toBe(CONNECTING)
      store.dispatch(lost(A))
    }
    expect(delays).toEqual([1000, 2000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000])
    expect(conn(A).reconnect).toMatchObject({ isRetrying: true, currentAttempt: 13 })
    expect(conn(A).reconnect!.nextRetryAt).toBe(Date.now() + 5000)
  })

  it("goes back to connected without a toast, and the next loss starts again at 1 s", async () => {
    store.dispatch(lost(A))
    await failRetries(A, 3)
    await vi.advanceTimersByTimeAsync(5000)
    store.dispatch(standaloneConnectFulfilled({ connectionId: A, connectionDetails: details(7891) } as never))
    expect([conn(A).status, conn(A).reconnect]).toEqual([CONNECTED, undefined])
    expect(toasts.success).not.toHaveBeenCalled()
    expect(toasts.error).not.toHaveBeenCalled()
    store.dispatch(lost(A))
    expect(conn(A).reconnect).toMatchObject({ currentAttempt: 1, nextRetryDelay: 1000 })
  })

  it("counts one attempt for each wait, whatever the number of requests that fail meanwhile", async () => {
    store.dispatch(lost(A))
    store.dispatch(lost(A))
    store.dispatch(lost(A))
    expect(conn(A).reconnect).toMatchObject({ currentAttempt: 1, nextRetryDelay: 1000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(retries(A)).toBe(1)
    store.dispatch(lost(A))
    store.dispatch(lost(A))
    expect(conn(A).reconnect).toMatchObject({ currentAttempt: 2, nextRetryDelay: 2000 })
  })

  it("keeps one schedule for each connection: a loss of one does not stop the retry of another", async () => {
    store.dispatch(lost(A))
    await vi.advanceTimersByTimeAsync(500)
    store.dispatch(lost(B))
    await vi.advanceTimersByTimeAsync(500)
    expect([retries(A), retries(B)]).toEqual([1, 0])
    await vi.advanceTimersByTimeAsync(500)
    expect([retries(A), retries(B)]).toEqual([1, 1])
  })

  it("stops when the user closes the connection, and when the server asks for the password", async () => {
    store.dispatch(lost(A))
    store.dispatch(closeConnection({ connectionId: A }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(retries(A)).toBe(0)
    store.dispatch(lost(B))
    store.dispatch(connectRejected({ connectionId: B, errorMessage: "NOAUTH", requiresAuth: true }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect([retries(B), conn(B).reconnect?.isRetrying]).toEqual([0, false])
  })

  it("does not retry a connect that the user started and that failed, and says it once", async () => {
    store.dispatch(connectPending({ connectionId: "new-db0", connectionDetails: details(7899) }))
    store.dispatch(connectRejected({ connectionId: "new-db0", errorMessage: "Connection refused" }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(retries("new-db0")).toBe(0)
    expect(store.getState()[VALKEY.CONNECTION.name].connections["new-db0"].status).toBe(ERROR)
    expect(toasts.error).toHaveBeenCalledTimes(1)
  })
})

describe("the connect toasts", () => {
  let subs: { unsubscribe: () => void }[]
  let store: ReturnType<typeof makeStore>

  beforeEach(() => {
    sent.mockClear()
    Object.values(toasts).forEach((t) => t.mockClear())
    localStorage.clear()
    store = makeStore()
    subs = [connectionEpic(store).subscribe()]
  })

  afterEach(() => subs.forEach((s) => s.unsubscribe()))

  it("says nothing for the connections that a page load opens again, and once for a connect of the user", () => {
    for (const id of [A, B]) {
      store.dispatch(connectPending({ connectionId: id, connectionDetails: details(7891), autoConnect: true }))
      store.dispatch(standaloneConnectFulfilled({ connectionId: id, connectionDetails: details(7891) } as never))
    }
    expect(toasts.success).not.toHaveBeenCalled()
    store.dispatch(connectPending({ connectionId: A, connectionDetails: details(7891) }))
    store.dispatch(standaloneConnectFulfilled({ connectionId: A, connectionDetails: details(7891) } as never))
    expect(toasts.success).toHaveBeenCalledTimes(1)
  })
})
