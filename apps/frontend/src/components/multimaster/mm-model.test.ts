import { describe, expect, it } from "vitest"
import {
  BASE_WEIGHT, FLOW_SPEED, HELD_SPEED, MAX_PARTICLES, flowOf, fmtCompact, fmtRate, laneRate, rateWords, replicaRate, weightOf
} from "./mm-model"
import type { MeshEdge, MeshMember, MultimasterLink } from "@common/src/multimaster.ts"
import type { ConnectionReport } from "@/state/valkey-features/multimaster/multimasterSelectors"

const link = (address: string, rxFrames = 0, rxCountsAll = false) => ({ address, up: true, rxFrames, rxCountsAll }) as MultimasterLink
const edge = (from: string, to: string, l: MultimasterLink): MeshEdge => ({ from, to, link: l })
const report = (links: Record<string, { txPerSec?: number; rxPerSec?: number }>, replicas = {}, fromPrimary?: number) =>
  ({
    traffic: { ops: [], rates: { seconds: 1, links, replicas, ...(fromPrimary !== undefined && { fromPrimary }) } },
  }) as unknown as ConnectionReport

describe("flowOf", () => {
  it("has no particles when idle or not known", () => {
    expect(flowOf(undefined, "frames")).toBeUndefined()
    expect(flowOf(0, "frames")).toBeUndefined()
    expect(weightOf(undefined)).toBe(BASE_WEIGHT)
  })

  it("shows the rate as the number of particles (log scale, capped) and the weight, at one speed", () => {
    const flows = [1, 10, 100, 1_000, 10_000, 1_000_000].map((n) => flowOf(n, "frames")!)
    expect(flows.map((f) => f.particles)).toEqual([1, 2, 4, 5, MAX_PARTICLES, MAX_PARTICLES])
    expect(new Set(flows.map((f) => f.speed))).toEqual(new Set([FLOW_SPEED]))
    for (let i = 1; i < 5; i++) expect(flows[i].weight).toBeGreaterThan(flows[i - 1].weight)
    expect(flows[5].weight).toBe(BASE_WEIGHT + 1.5)
    expect(flowOf(64_000, "bytes")).toEqual(flowOf(1_000, "frames"))
  })

  it("slows a held lane", () => {
    expect(flowOf(1_000, "frames", true)!.speed).toBe(HELD_SPEED)
  })
})

describe("rates", () => {
  it("formats rates short, and in words for screen readers", () => {
    expect(fmtRate(5_123, "f/s")).toBe("5.1K f/s")
    expect(fmtRate(0.25, "f/s")).toBe("0.3 f/s")
    expect(fmtRate(undefined, "B/s")).toBe("—")
    expect([fmtCompact(2_030), fmtCompact(16_420), fmtCompact(950.4), fmtCompact(0.25), fmtCompact(1_500_000)])
      .toEqual(["2.0K", "16.4K", "950", "0.3", "1.5M"])
    expect(rateWords(5_123.4, "frames")).toBe("5,123 frames per second")
    expect(rateWords(undefined, "bytes")).toBe("no bytes per second yet")
  })

  it("takes the frames of a lane from the receiver when its server counts each frame it gets", () => {
    const ab = edge("a", "b", link("b:1"))
    const ba = edge("b", "a", link("a:1", 0, true))
    expect(laneRate(report({ "b:1": { txPerSec: 0 } }), ab, report({ "a:1": { rxPerSec: 40 } }), ba)).toBe(40)
    expect(laneRate(report({ "b:1": { txPerSec: 7 } }), ab, report({ "a:1": {} }), ba)).toBe(7)
  })

  it("takes the frames of a lane from an older sender, else from the receiver when it counts them", () => {
    const ab = edge("a", "b", link("b:1"))
    const ba = edge("b", "a", link("a:1", 10))
    expect(laneRate(report({ "b:1": { txPerSec: 7 } }), ab, undefined, undefined)).toBe(7)
    expect(laneRate(undefined, undefined, report({ "a:1": { rxPerSec: 3 } }), ba)).toBe(3)
    expect(laneRate(undefined, undefined, report({ "a:1": { rxPerSec: 0 } }), edge("b", "a", link("a:1", 0)))).toBeUndefined()
  })

  it("takes the bytes to a replica from the primary, else from the replica", () => {
    const replica = { id: "r", kind: "replica", address: "replica:6379", addresses: ["10.0.0.5:6379"] } as MeshMember
    expect(replicaRate(report({}, { "10.0.0.5:6379": 900 }), replica, report({}, {}, 5))).toBe(900)
    expect(replicaRate(undefined, replica, report({}, {}, 5))).toBe(5)
    expect(replicaRate(undefined, replica, undefined)).toBeUndefined()
  })
})
