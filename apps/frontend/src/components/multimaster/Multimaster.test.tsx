import { describe, it, expect } from "vitest"
import { render, screen, fireEvent, within } from "@testing-library/react"
import { Provider } from "react-redux"
import { MemoryRouter, Route, Routes } from "react-router"
import { configureStore } from "@reduxjs/toolkit"
import { CONNECTED, VALKEY } from "@common/src/constants"
import { Multimaster } from "./Multimaster"
import { AppSidebar } from "../ui/app-sidebar"
import connectionReducer from "@/state/valkey-features/connection/connectionSlice"
import clusterReducer from "@/state/valkey-features/cluster/clusterSlice"
import collectorAccessReducer from "@/state/valkey-features/collectorAccess/collectorAccessSlice"
import multimasterReducer, { multimasterFulfilled } from "@/state/valkey-features/multimaster/multimasterSlice"
import { connIdOf, payloadOf } from "@/test/utils/multimaster-fixtures"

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
