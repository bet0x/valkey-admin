import { describe, expect, it } from "vitest"
import { MULTIMASTER_CONFIGS, parseMultimasterInfo } from "@common/src/multimaster.ts"
import { configCell, configVerdict } from "./mm-model"
import type { ConnectionReport } from "@/state/valkey-features/multimaster/multimasterSelectors"
import { fixtureText } from "@/test/utils/multimaster-fixtures"

const spec = (name: string) => MULTIMASTER_CONFIGS.find((c) => c.name === name)!
const node = parseMultimasterInfo(fixtureText("healthy-7891"))!

/** A report of a standalone node with these configs; `origin` and `runId` change the effective origin id and the run. */
const report = (address: string, configs: Record<string, string>, { origin = node.originId, runId = address, cluster = false } = {}) =>
  ({
    key: address, address, connectionId: address, nodeId: address, runId, configs,
    node: { ...node, originId: origin, ...(cluster && { cluster: { peerClusters: [] } }) },
  }) as unknown as ConnectionReport

describe("the Configuration tab model", () => {
  it("does not compare a per-node config: origin id, key owner, peers", () => {
    const a = report("a:1", { "multi-master-origin-id": "", "multi-master-key-owner": "self" }, { origin: "1".repeat(40) })
    const b = report("b:2", { "multi-master-origin-id": "", "multi-master-key-owner": "a:1" }, { origin: "2".repeat(40) })
    expect(configVerdict(spec("multi-master-origin-id"), [a, b])).toBe("per-node")
    expect(configVerdict(spec("multi-master-key-owner"), [a, b])).toBe("per-node")
    expect(configVerdict(spec("multi-master-peers"), [a, b])).toBe("per-node")
  })

  it("is a duplicate when two nodes have one effective origin id, also with an empty config on both", () => {
    const a = report("a:1", { "multi-master-origin-id": "" }, { origin: "1".repeat(40), runId: "r1" })
    const b = report("b:2", { "multi-master-origin-id": "1".repeat(40) }, { origin: "1".repeat(40), runId: "r2" })
    expect(configVerdict(spec("multi-master-origin-id"), [a, b])).toBe("duplicate")
  })

  it("keeps the verdict of the configs that must be the same, and shows an empty owned-keys as off", () => {
    const off = [report("a:1", { "multi-master-owned-keys": "" }), report("b:2", { "multi-master-owned-keys": "" })]
    expect(configVerdict(spec("multi-master-owned-keys"), off)).toBe("equal")
    expect(configCell(spec("multi-master-owned-keys"), off[0])).toMatchObject({ text: "off (not used)", inactive: true })
    expect(configCell(spec("multi-master-key-owner"), report("a:1", { "multi-master-key-owner": "" })).text).toBe("off (not used)")
    const differ = [report("a:1", { "multi-master-owned-keys": "id:*" }), report("b:2", { "multi-master-owned-keys": "" })]
    expect(configVerdict(spec("multi-master-owned-keys"), differ)).toBe("mismatch")
    const flow = [report("a:1", { "multi-master-flow-max-lag": "500" }), report("b:2", { "multi-master-flow-max-lag": "200" })]
    expect(configVerdict(spec("multi-master-flow-max-lag"), flow)).toBe("differs")
  })

  it("greys out the owner timeout without owned keys, and the cluster configs on a standalone node", () => {
    const timeout = (owned: string) =>
      configCell(spec("multi-master-owner-timeout"), report("a:1", { "multi-master-owner-timeout": "5000", "multi-master-owned-keys": owned }))
    expect(timeout("")).toMatchObject({ text: "5000", inactive: true, applies: false })
    expect(timeout("id:*")).toEqual({ value: "5000", text: "5000" })
    expect(configCell(spec("multi-master-peers"), report("a:1", { "multi-master-peers": "" })))
      .toMatchObject({ text: "only for cluster mode", inactive: true, applies: false })
    expect(configCell(spec("multi-master-peers"), report("a:1", { "multi-master-peers": "" }, { cluster: true })).text).toBe("\"\"")
    const intervals = [report("a:1", { "multi-master-peers-map-interval": "10" }), report("b:2", { "multi-master-peers-map-interval": "20" })]
    expect(configVerdict(spec("multi-master-peers-map-interval"), intervals)).toBe("unknown")
  })
})
