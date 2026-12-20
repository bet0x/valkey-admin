import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it, expect, vi } from "vitest"
vi.mock("@valkey/valkey-glide", () => ({
  GlideClusterClient: class GlideClusterClient {},
  InfoOptions: { Memory: "memory", Keyspace: "keyspace", Cpu: "cpu" },
  Decoder: { Bytes: 0, String: 1 },
}))

import { parseMultimasterInfo } from "valkey-common"
import multimasterFold from "../analyzers/multimaster-metrics.js"
import { MULTIMASTER_PEER, multimasterObservations } from "../otel/metric-registry.js"
import { makeNodeFetcher, multimasterRows } from "./fetchers.js"

// Real INFO replies of a multi-master node (build 0f3cdac95) and of Valkey 9.2.2, shared with valkey-common.
const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../common/src/__tests__/fixtures/multimaster")
const fixture = (name) => readFileSync(path.join(fixturesDir, `${name}.info.txt`), "utf8")

const TARGET = { nodeId: "127-0-0-1-7891", host: "127.0.0.1", port: 7891 }

const fetcherWith = (reply) => {
  const results = []
  const infos = []
  const client = { info: vi.fn(async () => (reply instanceof Error ? Promise.reject(reply) : reply)) }
  const fetcher = makeNodeFetcher(client, {
    targets: () => [TARGET],
    isCluster: false,
    onInfo: (_target, kind, data) => infos.push({ kind, data }),
    onNodeResult: (nodeId, epic, error, unavailable) => results.push({ nodeId, epic, error, unavailable }),
  })
  return { fetcher, client, results, infos }
}

describe("multimaster fetcher", () => {
  it("stores one row for each history metric of a multi-master node", async () => {
    const { fetcher, client, results, infos } = fetcherWith(fixture("flow-hold-7891"))
    const items = await fetcher.multimaster()
    expect(client.info).toHaveBeenCalledWith(["replication", "multimaster"])
    const byMetric = Object.fromEntries(items.map(({ row }) => [row.metric, row.value]))
    expect(byMetric.pending_frames).toBe(2999)
    expect(byMetric.flow_holding).toBe(1)
    expect(byMetric.flow_link_lag_ms).toBe(1489)
    expect(byMetric.max_link_lag_ms).toBe(1494)
    expect(byMetric.links_down).toBe(0)
    expect(items.every(({ nodeId }) => nodeId === TARGET.nodeId)).toBe(true)
    expect(results).toEqual([{ nodeId: TARGET.nodeId, epic: "multimaster", error: null, unavailable: false }])
    expect(infos.map((i) => i.kind)).toEqual(["multimaster"])
    expect(infos[0].data.flow.holding).toBe(true)
  })

  it("skips a plain Valkey as unavailable, with no rows", async () => {
    const { fetcher, results, infos } = fetcherWith(fixture("plain-valkey-9.2.2"))
    expect(await fetcher.multimaster()).toEqual([])
    expect(results).toEqual([{ nodeId: TARGET.nodeId, epic: "multimaster", error: "the node is not a multi-master node", unavailable: true }])
    expect(infos).toEqual([])
  })

  it("reports a failed node", async () => {
    const { fetcher, results } = fetcherWith(new Error("timeout"))
    expect(await fetcher.multimaster()).toEqual([])
    expect(results[0]).toMatchObject({ error: "timeout", unavailable: false })
  })

  it("leaves out a metric that the node does not report", () => {
    const node = parseMultimasterInfo("mm_status:ok\r\nmm_peers_configured:1\r\nmm_peers_connected:1\r\nmm_pending_frames:3\r\n")
    const metrics = multimasterRows(node, 1).map((r) => r.metric)
    expect(metrics).toContain("pending_frames")
    expect(metrics).not.toContain("flow_link_lag_ms")
    expect(metrics).not.toContain("max_link_lag_ms")
  })
})

describe("multimasterFold", () => {
  it("groups the rows by metric inside the time window", () => {
    const fold = multimasterFold({ since: 10, until: 30 })
    const rows = [
      { ts: 5, metric: "pending_frames", value: 9 },
      { ts: 10, metric: "pending_frames", value: 1 },
      { ts: 20, metric: "flow_link_lag_ms", value: 600 },
      { ts: 25, metric: "unknown_metric", value: 1 },
      { ts: 40, metric: "pending_frames", value: 7 },
    ]
    const acc = fold.finalize(rows.filter(fold.filterFn).reduce(fold.reducer, fold.seed))
    expect(acc.pending_frames.series).toEqual([{ timestamp: 10, value: 1 }])
    expect(acc.flow_link_lag_ms.series).toEqual([{ timestamp: 20, value: 600 }])
    expect(Object.hasOwn(acc, "unknown_metric")).toBe(false)
  })
})

describe("multimasterObservations", () => {
  it("exports the node metrics and each link with its peer", () => {
    const points = multimasterObservations(parseMultimasterInfo(fixture("link-down-7891")))
    const of = (name, peer) => points.find((p) => p.name === name && (peer === undefined || p.attributes[MULTIMASTER_PEER] === peer))
    expect(of("valkey.multimaster.pending_frames").value).toBe(50)
    expect(of("valkey.multimaster.peers.connected").value).toBe(1)
    expect(of("valkey.multimaster.synced").value).toBe(0)
    expect(of("valkey.multimaster.link.up", "127.0.0.1:7892").value).toBe(1)
    expect(of("valkey.multimaster.link.up", "127.0.0.1:7893").value).toBe(0)
    expect(of("valkey.multimaster.link.pending_frames", "127.0.0.1:7893").value).toBe(50)
  })

  it("exports nothing for a node without multi-master", () => {
    expect(multimasterObservations(undefined)).toEqual([])
  })
})

describe("multimaster export of a plain replica", () => {
  it("exports mm_pending_frames as the server reports it for mm_status:disabled", () => {
    const points = multimasterObservations(parseMultimasterInfo(fixture("rx-replica")))
    expect(points.find((p) => p.name === "valkey.multimaster.pending_frames")?.value).toBe(0)
    expect(points.find((p) => p.name === "valkey.multimaster.peers.configured")).toBeDefined()
  })
})
