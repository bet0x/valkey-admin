import { describe, it, expect } from "vitest"
import { render, screen, fireEvent, within } from "@testing-library/react"
import { Provider } from "react-redux"
import { MemoryRouter, Route, Routes } from "react-router"
import { configureStore } from "@reduxjs/toolkit"
import { CONNECTED, CONNECTING, VALKEY } from "@common/src/constants"
import { Multimaster } from "./Multimaster"
import { AppSidebar } from "../ui/app-sidebar"
import { MultimasterBadge } from "./mm-badge"
import connectionReducer, {
  closeConnection, closeConnectionFulfilled, connectRejected, startRetry
} from "@/state/valkey-features/connection/connectionSlice"
import clusterReducer from "@/state/valkey-features/cluster/clusterSlice"
import collectorAccessReducer from "@/state/valkey-features/collectorAccess/collectorAccessSlice"
import multimasterReducer, { multimasterFulfilled } from "@/state/valkey-features/multimaster/multimasterSlice"
import { DEMO_NODES, connIdOf, demoConnId, demoLaterPayload, demoPayload, payloadOf, type DemoNode } from "@/test/utils/multimaster-fixtures"

const CONFIGS = {
  "active-replica": "yes", "multi-master": "yes", "hll-sparse-max-bytes": "3000", "rreplay-pending-max-entries": "50000",
}

const makeStore = (ports: number[], password?: string) => configureStore({
  reducer: {
    [VALKEY.CONNECTION.name]: connectionReducer,
    [VALKEY.CLUSTER.name]: clusterReducer,
    [VALKEY.COLLECTOR_ACCESS.name]: collectorAccessReducer,
    [VALKEY.MULTIMASTER.name]: multimasterReducer,
  },
  preloadedState: {
    [VALKEY.CONNECTION.name]: {
      connections: Object.fromEntries(ports.map((p) => [connIdOf(p), {
        status: CONNECTED, errorMessage: null, searchableText: "",
        connectionDetails: {
          host: "127.0.0.1", port: String(p), db: 0, tls: false, authType: "password", endpointType: "node",
          ...(password !== undefined && { password }),
        },
      }])),
    },
  } as never,
  middleware: (getDefault) => getDefault({ thunk: false, serializableCheck: false }),
})

const renderPage = (store: ReturnType<typeof makeStore>, port = 7891) => render(
  <Provider store={store}>
    <MemoryRouter initialEntries={[`/${connIdOf(port)}/multimaster`]}>
      <Routes>
        <Route element={<><AppSidebar /><Multimaster /></>} path="/:id/multimaster" />
      </Routes>
    </MemoryRouter>
  </Provider>,
)

describe("Multi-Master page", () => {
  it("shows the mesh of three open connections, healthy", () => {
    const store = makeStore([7891, 7892, 7893])
    for (const port of [7891, 7892, 7893]) store.dispatch(multimasterFulfilled(payloadOf(`healthy-${port}`, port, CONFIGS)))
    renderPage(store)
    expect(screen.getByTitle("Multi-Master")).toBeInTheDocument()
    expect(screen.queryByRole("status", { name: /Multi-master/ })).toBeNull()
    const graph = screen.getByTestId("mesh-graph")
    expect(within(graph).getAllByText("ok")).toHaveLength(3)
    expect(within(graph).queryByText("Connect")).toBeNull()
    const links = screen.getByRole("table", { name: "Multi-master links" })
    expect(within(links).getAllByText("primary stream")).toHaveLength(3)
    expect(within(links).getAllByText("forward")).toHaveLength(3)
    fireEvent.click(screen.getByText("Health"))
    expect(screen.getByText(/No alert/)).toBeInTheDocument()
    expect(screen.getByTestId("digest-groups")).toHaveTextContent("All nodes that report have the same digest.")
  })

  it("offers Connect for a peer that no connection reads", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891, CONFIGS)))
    renderPage(store)
    expect(within(screen.getByTestId("mesh-graph")).getAllByText("Connect")).toHaveLength(2)
  })

  it("opens the Add Connection form with the peer filled in when the password is not in memory", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891, CONFIGS)))
    renderPage(store)
    const card = screen.getByTestId("mesh-graph").querySelector("[data-member=\"127.0.0.1:7892\"]") as HTMLElement
    fireEvent.click(within(card).getByText("Connect"))
    expect(screen.getByText("Add Connection")).toBeInTheDocument()
    expect(screen.getByText(/does not keep the password/)).toBeInTheDocument()
    expect(screen.getByDisplayValue("7892")).toBeInTheDocument()
  })

  it("connects to a peer with the credentials of the current connection when it has no password", () => {
    const store = makeStore([7891], "")
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891, CONFIGS)))
    renderPage(store)
    const card = screen.getByTestId("mesh-graph").querySelector("[data-member=\"127.0.0.1:7893\"]") as HTMLElement
    fireEvent.click(within(card).getByText("Connect"))
    const peer = store.getState()[VALKEY.CONNECTION.name].connections[connIdOf(7893)]
    expect(peer.status).toBe("Connecting")
    expect(peer.connectionDetails).toMatchObject({ host: "127.0.0.1", port: "7893", password: "", db: 0, endpointType: "node" })
  })

  it("shows a link that is down, with a warning dot", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterFulfilled(payloadOf("link-down-7891", 7891, CONFIGS)))
    renderPage(store)
    expect(screen.getByRole("status", { name: "Multi-master warning" })).toBeInTheDocument()
    const rows = within(screen.getByRole("table", { name: "Multi-master links" })).getAllByRole("row")
    expect(rows[1]).toHaveTextContent("127.0.0.1:7893")
    expect(rows[1]).toHaveTextContent("disconnected")
    expect(rows[1]).toHaveTextContent("50 / 50,000")
    fireEvent.click(screen.getByText("Health"))
    const alerts = screen.getByRole("list", { name: "Multi-master alerts" })
    expect(within(alerts).getByText("Link down")).toBeInTheDocument()
  })

  it("is critical for a diverged mesh, and keeps the digest groups as a detail", () => {
    const store = makeStore([7891, 7892, 7893])
    for (const port of [7891, 7892, 7893]) store.dispatch(multimasterFulfilled(payloadOf(`diverged-${port}`, port, CONFIGS)))
    renderPage(store)
    expect(screen.getByRole("status", { name: "Multi-master critical" })).toBeInTheDocument()
    fireEvent.click(screen.getByText("Health"))
    expect(screen.getAllByText("Digest diverged").length).toBeGreaterThan(0)
    expect(screen.getByText(/Digest groups/)).toBeInTheDocument()
  })

  it("marks a config that must be equal and differs", () => {
    const store = makeStore([7891, 7892])
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891, CONFIGS)))
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7892", 7892, { ...CONFIGS, "hll-sparse-max-bytes": "4000" })))
    renderPage(store)
    fireEvent.click(screen.getByText("Configuration"))
    const row = screen.getByText("hll-sparse-max-bytes").closest("tr")!
    expect(row).toHaveTextContent("differs (must be equal)")
  })

  it("shows the origin id of each node with its source and no equal verdict, and owned keys as off", () => {
    const store = makeStore([7891, 7892])
    const both = { ...CONFIGS, "multi-master-owned-keys": "", "multi-master-peers": "" }
    const noBase = { save: "", appendonly: "yes", "aof-use-rdb-preamble": "no", "multi-master-origin-id": "" }
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891, { ...both, ...noBase })))
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7892", 7892, {
      ...both, save: "3600 1", appendonly: "no", "multi-master-origin-id": "ab".repeat(20),
    })))
    renderPage(store)
    fireEvent.click(screen.getByText("Configuration"))
    const row = screen.getByText("multi-master-origin-id").closest("tr")!
    expect(row).toHaveTextContent("per node")
    expect(row).not.toHaveTextContent("equal")
    expect(within(row).getAllByTestId("origin-source").map((e) => e.textContent)).toEqual([
      "generated (kept in mm-node.local and the RDB or AOF base)", "set in config",
    ])
    expect(within(row).getAllByTestId("origin-hint")).toHaveLength(1)
    expect(within(row).getAllByRole("button", { name: /Copy the origin id/ })).toHaveLength(2)
    const owned = screen.getByText("multi-master-owned-keys").closest("tr")!
    expect(within(owned).getAllByText("off (not used)")).toHaveLength(2)
    expect(owned).toHaveTextContent("equal")
    expect(screen.getByText("multi-master-peers").closest("tr")!).toHaveTextContent("only for cluster mode")
  })

  it("shows not permitted for a node whose ACL denies CONFIG GET", () => {
    const store = makeStore([7891])
    store.dispatch(multimasterFulfilled(payloadOf("healthy-7891", 7891, null)))
    renderPage(store)
    fireEvent.click(screen.getByText("Configuration"))
    expect(screen.getAllByText("not permitted").length).toBeGreaterThan(0)
  })

  it("says that a plain Valkey is not a multi-master node, and hides the sidebar item", () => {
    const store = makeStore([7894])
    store.dispatch(multimasterFulfilled(payloadOf("plain-valkey-9.2.2", 7894)))
    renderPage(store, 7894)
    expect(screen.getByText("This is not a multi-master node")).toBeInTheDocument()
    expect(screen.queryByTitle("Multi-Master")).toBeNull()
  })
})

const demoStore = (names: readonly DemoNode[]) => configureStore({
  reducer: {
    [VALKEY.CONNECTION.name]: connectionReducer,
    [VALKEY.CLUSTER.name]: clusterReducer,
    [VALKEY.COLLECTOR_ACCESS.name]: collectorAccessReducer,
    [VALKEY.MULTIMASTER.name]: multimasterReducer,
  },
  preloadedState: {
    [VALKEY.CONNECTION.name]: {
      connections: Object.fromEntries(names.map((name) => [demoConnId(name), {
        status: CONNECTED, errorMessage: null, searchableText: "",
        connectionDetails: { host: name, port: "6379", db: 0, tls: false, authType: "password", endpointType: "node", password: "" },
      }])),
    },
  } as never,
  middleware: (getDefault) => getDefault({ thunk: false, serializableCheck: false }),
})

const renderDemo = (store: ReturnType<typeof demoStore>, name: DemoNode) => render(
  <Provider store={store}>
    <MemoryRouter initialEntries={[`/${demoConnId(name)}/multimaster`]}>
      <Routes>
        <Route element={<><AppSidebar /><Multimaster /><MultimasterBadge connectionId={demoConnId(name)} /></>} path="/:id/multimaster" />
      </Routes>
    </MemoryRouter>
  </Provider>,
)

describe("Multi-Master page of the demo (5 connections by service name)", () => {
  const loaded = () => {
    const store = demoStore(DEMO_NODES)
    for (const name of DEMO_NODES) store.dispatch(multimasterFulfilled(demoPayload(name, CONFIGS)))
    return store
  }

  it("shows the 3 members and the replica under mm1 on the page of mm2, with the links by member name", () => {
    renderDemo(loaded(), "mm2")
    const graph = screen.getByTestId("mesh-graph")
    const shown = [...graph.querySelectorAll("[data-member]")].map((e) => [e.getAttribute("data-member"), e.getAttribute("data-kind")])
    expect(shown.sort()).toEqual([["mm1:6379", null], ["mm2:6379", null], ["mm3:6379", null], ["replica:6379", "replica"]])
    expect(within(graph).queryByText("Connect")).toBeNull()
    const links = screen.getByRole("table", { name: "Multi-master links" })
    expect(within(links).queryByText(/10\.79\.20\./)).toBeNull()
    const replicas = screen.getByRole("table", { name: "Read replicas" })
    expect(within(replicas).getByText("replica:6379")).toBeInTheDocument()
    expect(within(replicas).getByText("mm1:6379")).toBeInTheDocument()
    expect(screen.getByText("MM diverged")).toBeInTheDocument()
  })

  it("gives the replica a replica view: its primary, the mesh of mm1 with the replica highlighted, and its health", () => {
    renderDemo(loaded(), "replica")
    expect(screen.getByText(/is a read replica of/)).toBeInTheDocument()
    expect(screen.getByText("MM replica")).toBeInTheDocument()
    expect(screen.getAllByText("Primary").length).toBeGreaterThan(0)
    expect(screen.getAllByText("mm1:6379").length).toBeGreaterThan(1)
    const own = screen.getByTestId("mesh-graph").querySelector("[data-kind=\"replica\"]")!
    expect(own).toHaveTextContent("this connection")
    expect(screen.getByTestId("mesh-graph").querySelectorAll("[data-member]")).toHaveLength(4)
    expect(screen.queryByText("No peer link")).toBeNull()
    fireEvent.click(screen.getByText("Health"))
    expect(screen.getByText("not comparable on a plain replica")).toBeInTheDocument()
    expect(screen.queryByText("Convergence")).toBeNull()
    fireEvent.click(screen.getByText("Configuration"))
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Config", "replica:6379", "Nodes"])
  })

  it("shows the live traffic in text: one label per link with both rates, bytes per second to the replica, ops per second", () => {
    const store = loaded()
    for (const name of DEMO_NODES) store.dispatch(multimasterFulfilled(demoLaterPayload(name, 1, {}, CONFIGS)))
    store.dispatch(multimasterFulfilled(demoLaterPayload("mm1", 2, {}, CONFIGS)))
    renderDemo(store, "mm1")
    const graph = screen.getByTestId("mesh-graph")
    const labels = within(graph).getAllByTestId("link-label")
    expect(labels).toHaveLength(3)
    for (const label of labels) expect(label).toHaveTextContent(/^5\.0K ⇄ 5\.0K f\/s/)
    expect(labels.map((l) => l.textContent).join(" ")).toMatch(/mm1:6379 → mm2:6379: 5,000 frames per second, link up, apply lag 0 ms/)
    expect(within(graph).getByTestId("replica-rate")).toHaveTextContent("1M B/s")
    expect(within(graph).getAllByText("40K ops/s")).toHaveLength(4)
    expect(within(graph).getAllByTestId("ops-sparkline")).toHaveLength(1)
    expect(within(graph).getByTestId("mesh-flow")).toHaveAttribute("data-style", "particles")
  })

  it("adds the frames without ACK to a label only when they are not 0", () => {
    const store = loaded()
    for (const name of DEMO_NODES) {
      const later = demoLaterPayload(name, 1, {}, CONFIGS)
      const node = later.nodes[0].multimaster
      if (node) node.links = node.links.map((l) => ({ ...l, pendingFrames: name === "mm2" ? 7 : 0 }))
      store.dispatch(multimasterFulfilled(later))
    }
    renderDemo(store, "mm1")
    const texts = within(screen.getByTestId("mesh-graph")).getAllByTestId("link-label").map((l) => l.textContent!.split(". ")[0])
    expect(texts.filter((t) => t.includes("7 pending"))).toHaveLength(2)
    expect(texts.filter((t) => t.includes("pending"))).toHaveLength(2)
  })

  it("marks the links of a node whose client writes flow control holds", () => {
    const store = loaded()
    for (const name of DEMO_NODES) {
      const later = demoLaterPayload(name, 1, {}, CONFIGS)
      if (name === "mm2") later.nodes[0].multimaster!.flow.holding = true
      store.dispatch(multimasterFulfilled(later))
    }
    renderDemo(store, "mm1")
    const held = within(screen.getByTestId("mesh-graph")).getAllByTestId("link-label").filter((l) => l.textContent!.startsWith("hold · "))
    expect(held).toHaveLength(2)
    for (const label of held) expect(label).toHaveTextContent(/mm2:6379 → [^:]+:6379: .*flow control holds its client writes/)
  })

  it("shows no rate before the second read", () => {
    renderDemo(loaded(), "mm1")
    const graph = screen.getByTestId("mesh-graph")
    for (const label of within(graph).getAllByTestId("link-label")) expect(label).toHaveTextContent(/^— ⇄ — f\/s/)
    expect(within(graph).queryByTestId("replica-rate")).toBeNull()
  })

  it("keeps the traffic style in local storage", () => {
    localStorage.removeItem("valkey-admin.multimaster.graph-motion")
    const { unmount } = renderDemo(loaded(), "mm1")
    fireEvent.click(within(screen.getByTestId("motion-switch")).getByText("Flow"))
    expect(screen.getByTestId("mesh-flow")).toHaveAttribute("data-style", "flow")
    expect(localStorage.getItem("valkey-admin.multimaster.graph-motion")).toBe("flow")
    unmount()
    renderDemo(loaded(), "mm1")
    expect(screen.getByTestId("mesh-flow")).toHaveAttribute("data-style", "flow")
    localStorage.removeItem("valkey-admin.multimaster.graph-motion")
  })

  it("keeps the graph still when the system asks for reduced motion", () => {
    const matchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({ ...matchMedia(query), matches: query.includes("reduce") })) as typeof window.matchMedia
    renderDemo(loaded(), "mm1")
    expect(screen.getByTestId("motion-switch")).toHaveTextContent("reduced motion")
    expect(screen.getByTestId("mesh-flow")).toHaveAttribute("data-style", "off")
    window.matchMedia = matchMedia
  })

  it("shows the primary of a replica with Connect when no member is connected", () => {
    const store = demoStore(["replica"])
    store.dispatch(multimasterFulfilled(demoPayload("replica", CONFIGS)))
    renderDemo(store, "replica")
    const graph = screen.getByTestId("mesh-graph")
    expect(graph.querySelector("[data-member=\"10.79.20.11:6379\"]")).toHaveTextContent("Connect")
    expect(screen.getAllByText("Connect").length).toBeGreaterThanOrEqual(2)
    fireEvent.click(screen.getAllByText("Connect")[0])
    expect(store.getState()[VALKEY.CONNECTION.name].connections["10-79-20-11-6379-db0"].connectionDetails)
      .toMatchObject({ host: "10.79.20.11", port: "6379", password: "" })
  })

  it("names a node that reconnects by its connection and shows the attempt, on the page of a peer and on its own page", () => {
    const store = loaded()
    store.dispatch(connectRejected({ connectionId: demoConnId("mm3"), errorMessage: "Connection to Valkey instance lost", shouldRetry: true }))
    store.dispatch(startRetry({ connectionId: demoConnId("mm3"), attempt: 2, nextRetryDelay: 2000, nextRetryAt: Date.now() + 2000 }))
    const page = renderDemo(store, "mm1")
    const box = screen.getByTestId("mesh-graph").querySelector("[data-member=\"mm3:6379\"]")!
    expect(box).toHaveTextContent(/reconnecting \(attempt 2, next in 2 s\)/)
    expect(box).not.toHaveTextContent("Connect")
    expect(within(screen.getByRole("table", { name: "Multi-master links" })).queryByText(/10\.79\.20\./)).toBeNull()
    page.unmount()
    renderDemo(store, "mm3")
    expect(screen.getByTestId("link-state-alert")).toHaveTextContent(/reconnecting \(attempt 2/)
  })

  it("opens the closed connection of a member again on Connect, and adds no connection by IP", () => {
    const store = loaded()
    store.dispatch(closeConnection({ connectionId: demoConnId("mm3") }))
    store.dispatch(closeConnectionFulfilled({ connectionId: demoConnId("mm3") }))
    renderDemo(store, "mm1")
    const box = screen.getByTestId("mesh-graph").querySelector("[data-member=\"mm3:6379\"]")!
    expect(box).toHaveTextContent("connection closed")
    fireEvent.click(within(box as HTMLElement).getByText("Connect"))
    const connections = store.getState()[VALKEY.CONNECTION.name].connections
    expect(Object.keys(connections).sort()).toEqual(DEMO_NODES.map(demoConnId).sort())
    expect(connections[demoConnId("mm3")].status).toBe(CONNECTING)
  })
})
