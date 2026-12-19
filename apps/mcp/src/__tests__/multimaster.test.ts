import { describe, it } from "node:test"
import assert from "node:assert"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { VALKEY, parseMultimasterInfo, type MultimasterPayload } from "valkey-common"
import { READS, fetchMultimasterStatus, toStatus } from "../tools/multimaster"
import type { AdminClient } from "../admin-client"

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../common/src/__tests__/fixtures/multimaster")
const fixture = (name: string) => readFileSync(path.join(fixturesDir, `${name}.info.txt`), "utf8")

type Node = ReturnType<typeof parseMultimasterInfo>

const payload = (name: string, port: number, fetchedAt: number, edit = (n: Node) => n): MultimasterPayload => ({
  connectionId: `127-0-0-1-${port}-db0`,
  fetchedAt,
  nodes: [{
    nodeId: `127-0-0-1-${port}`,
    address: `127.0.0.1:${port}`,
    multimaster: edit(parseMultimasterInfo(fixture(name))) ?? null,
    configs: { "rreplay-pending-max-entries": "50000" },
  }],
})

/** An admin client that answers each request with the next payload, and records the requests. */
const fakeAdmin = (replies: MultimasterPayload[]) => {
  const requests: { type: string; payload: Record<string, unknown> }[] = []
  const admin: AdminClient = {
    connectionId: "127-0-0-1-7891-db0",
    request: async (type, payload) => {
      requests.push({ type, payload: payload({}) })
      return { type: VALKEY.MULTIMASTER.multimasterFulfilled, payload: replies.shift() as unknown as Record<string, unknown> }
    },
    requestWithAccess: async () => { throw new Error("not used") },
  }
  return { admin, requests }
}

describe("get_multimaster_status", () => {
  it("reads a multi-master node several times and reports its links, origins and alerts", async () => {
    const { admin, requests } = fakeAdmin([1, 2, 3].map((i) => payload("link-down-7891", 7891, i * 1000)))
    const status = await fetchMultimasterStatus(admin, async () => {})
    assert.strictEqual(requests.length, READS)
    assert.deepStrictEqual(requests[0], { type: VALKEY.MULTIMASTER.multimasterRequested, payload: { connectionId: "127-0-0-1-7891-db0" } })
    const [node] = status.nodes
    assert.strictEqual(node.status, "degraded")
    assert.deepStrictEqual(node.links!.map((l) => [l.peer, l.state, l.primaryStream, l.pendingCap]), [
      ["127.0.0.1:7892", "up", true, 50000], ["127.0.0.1:7893", "disconnected", false, 50000],
    ])
    assert.deepStrictEqual(node.alerts!.map((a) => a.code), ["link_down"])
  })

  it("reports dropped frames only when the counter grew between the reads", () => {
    const grow = (dropped: number) => (n: Node) => ({ ...n!, frames: { ...n!.frames, pendingDropped: dropped } })
    const steady = toStatus([payload("healthy-7891", 7891, 1000, grow(9)), payload("healthy-7891", 7891, 2000, grow(9))])
    assert.deepStrictEqual(steady.nodes[0].alerts, [])
    const growing = toStatus([payload("healthy-7891", 7891, 1000, grow(9)), payload("healthy-7891", 7891, 2000, grow(12))])
    assert.deepStrictEqual(growing.nodes[0].alerts!.map((a) => a.code), ["frames_dropped"])
  })

  it("reads a plain Valkey once and says it is not multi-master", async () => {
    const { admin, requests } = fakeAdmin([payload("plain-valkey-9.2.2", 7894, 1000)])
    const status = await fetchMultimasterStatus(admin, async () => {})
    assert.strictEqual(requests.length, 1)
    assert.deepStrictEqual(status, { nodes: [{ address: "127.0.0.1:7894", multimaster: false }], meshAlerts: [] })
  })

  it("reports a plain replica of a member as a read replica with its primary, without pending frames", () => {
    const [node] = toStatus([payload("demo-replica", 7925, 1000)]).nodes
    assert.strictEqual(node.status, "disabled")
    assert.strictEqual(node.kind, "replica")
    assert.deepStrictEqual(node.primary, { address: "10.79.20.11:6379", linkStatus: "up", lastIoSeconds: 0, syncInProgress: false })
    assert.strictEqual(node.pendingFrames, undefined)
    assert.deepStrictEqual(node.alerts, [])
  })

  it("says multimaster: false for a node with mm_status:disabled and no multi-master primary", () => {
    assert.deepStrictEqual(toStatus([payload("detached-7895", 7895, 1000)]).nodes, [{ address: "127.0.0.1:7895", multimaster: false }])
  })
})
