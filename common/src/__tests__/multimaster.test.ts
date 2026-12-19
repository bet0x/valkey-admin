import { describe, it } from "node:test"
import assert from "node:assert"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  COUNTER_ALERT_WINDOW_MS,
  MESH_OPEN_READS,
  buildMeshes,
  digestAgreement,
  infoFields,
  meshAlerts,
  multimasterHistoryValues,
  multimasterAlerts,
  multimasterFromFields,
  nextTrend,
  parseInfoList,
  pendingFramesOf,
  parseMultimasterInfo,
  statusSeverity,
  worstSeverity,
  type MeshReport,
  type MultimasterNode,
  type MultimasterTrend
} from "../multimaster"

// Real `INFO replication multimaster` replies of a 3-node multi-master mesh (build 0f3cdac95) and of Valkey 9.2.2.
const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "multimaster")
const fixture = (name: string) => readFileSync(path.join(fixturesDir, `${name}.info.txt`), "utf8")
const node = (name: string): MultimasterNode => {
  const parsed = parseMultimasterInfo(fixture(name))
  assert.ok(parsed, `${name} has a multimaster section`)
  return parsed
}
const report = (name: string, address: string, configs?: Record<string, string>): MeshReport =>
  ({ key: address, address, node: node(name), configs })

describe("parseMultimasterInfo", () => {
  it("returns undefined for a plain Valkey", () => {
    assert.strictEqual(parseMultimasterInfo(fixture("plain-valkey-9.2.2")), undefined)
    assert.strictEqual(parseMultimasterInfo(""), undefined)
  })

  it("reads the health summary and the mode of a healthy node", () => {
    const n = node("healthy-7891")
    assert.strictEqual(n.status, "ok")
    assert.strictEqual(n.severity, "ok")
    assert.strictEqual(n.ready, true)
    assert.strictEqual(n.synced, true)
    assert.strictEqual(n.peersConfigured, 2)
    assert.strictEqual(n.peersConnected, 2)
    assert.strictEqual(n.pendingFrames, 0)
    assert.strictEqual(n.originId, "b9444d484b9774da5bf993d92c1fbdea616eab11")
    assert.strictEqual(n.activeReplica, true)
    assert.strictEqual(n.multiMaster, true)
    assert.strictEqual(n.rules, true)
    assert.strictEqual(n.noForward, false)
    assert.strictEqual(n.globalLinkStatus, "up")
    assert.strictEqual(n.meshClosed, true)
    assert.strictEqual(n.aofReplyBlocking, "off")
    assert.strictEqual(n.ownerRole, "none")
    assert.strictEqual(n.cluster, undefined)
  })

  it("reads each peer link with its lag, queue and clock sample", () => {
    const [first, second] = node("healthy-7891").links
    assert.deepStrictEqual(
      { address: first.address, state: first.state, up: first.up, active: first.active, origin: first.origin },
      { address: "127.0.0.1:7892", state: "up", up: true, active: true, origin: "19926ce8cdaa38ae84128d94584cd80083557861" },
    )
    assert.strictEqual(first.replayLagMs, 0)
    assert.strictEqual(first.pendingFrames, 0)
    assert.strictEqual(first.txFrames, 600)
    assert.strictEqual(first.ackFrames, 600)
    assert.strictEqual(first.clockOffsetUs, 18)
    assert.strictEqual(first.clockRttUs, 82)
    assert.strictEqual(first.fullsyncRequired, false)
    assert.strictEqual(first.repairPending, false)
    assert.deepStrictEqual(first.unsupported, [])
    assert.strictEqual(second.address, "127.0.0.1:7893")
    assert.strictEqual(second.active, true)
  })

  it("names the primary stream from master_host and master_port, not from active=1", () => {
    const [first, second] = node("healthy-7891").links
    assert.deepStrictEqual([first.primaryStream, second.primaryStream], [true, false])
    assert.deepStrictEqual(node("healthy-7893").links.map((l) => [l.address, l.active, l.primaryStream]), [
      ["127.0.0.1:7891", true, true], ["127.0.0.1:7892", true, false],
    ])
  })

  it("reads the peers and the plain replicas of INFO replication", () => {
    const replicas = node("healthy-7891").replicas
    assert.deepStrictEqual(replicas.map((r) => [r.address, r.state, r.uuid]), [
      ["127.0.0.1:7892", "online", "19926ce8cdaa38ae84128d94584cd80083557861"],
      ["127.0.0.1:7893", "online", "f4acd421d2c0fb0829a169e80ddac500b610b752"],
    ])
  })

  it("reads the origins with their digest state", () => {
    const origins = node("healthy-7891").origins
    assert.strictEqual(origins.length, 2)
    assert.deepStrictEqual(origins.map((o) => [o.id.slice(0, 8), o.direct, o.digest, o.ageSeconds]), [
      ["19926ce8", true, "match", 1],
      ["f4acd421", true, "match", 1],
    ])
  })

  it("reads the convergence, flow, clock and state size fields", () => {
    const n = node("healthy-7891")
    assert.strictEqual(n.convergence.digest, "49629f5d9772860d")
    assert.strictEqual(n.convergence.divergedOrigins, 0)
    assert.strictEqual(n.flow.control, true)
    assert.strictEqual(n.flow.holding, false)
    assert.strictEqual(n.flow.lagLink, undefined)
    assert.strictEqual(n.flow.maxLagMs, 500)
    assert.strictEqual(n.clock.skewUs, 0)
    assert.strictEqual(n.clock.skewPeers, 2)
    assert.strictEqual(n.stateSize.keyClocks, 217)
    assert.strictEqual(n.stateSize.opsEntries, 0)
    assert.strictEqual(n.frames.progressDropped, 73)
    assert.strictEqual(n.frames.rangeDropped, 27)
  })

  it("keeps only numeric fields in the metrics map", () => {
    const { metrics } = node("healthy-7891")
    assert.strictEqual(metrics.mm_pending_frames, 0)
    assert.strictEqual(metrics.mvcc_key_clock_entries, 217)
    assert.strictEqual(metrics.upstream_runtime_replay_tx_frames, 1200)
    assert.strictEqual(metrics.mm_flow_max_lag, 500)
    for (const key of ["mm_status", "mm_origin_id", "mm_digest", "mm_origin_members", "mm_cover_token", "mm_origin_0"]) {
      assert.strictEqual(Object.hasOwn(metrics, key), false, key)
    }
  })

  it("reads a link that is down", () => {
    const n = node("link-down-7891")
    assert.strictEqual(n.status, "degraded")
    assert.strictEqual(n.peersConnected, 1)
    assert.strictEqual(n.pendingFrames, 50)
    const down = n.links.find((l) => !l.up)!
    assert.strictEqual(down.address, "127.0.0.1:7893")
    assert.strictEqual(down.state, "disconnected")
    assert.strictEqual(down.active, false)
    assert.strictEqual(down.pendingFrames, 50)
  })

  it("reads a diverged node", () => {
    const n = node("diverged-7892")
    assert.strictEqual(n.status, "diverged")
    assert.strictEqual(n.severity, "critical")
    assert.strictEqual(n.convergence.divergedOrigins, 2)
    assert.strictEqual(n.convergence.divergenceDetected, 2)
    assert.deepStrictEqual(n.origins.map((o) => o.digest), ["diverged", "match", "diverged"])
  })

  it("reads a flow hold", () => {
    const n = node("flow-hold-7891")
    assert.strictEqual(n.status, "ok")
    assert.strictEqual(n.flow.holding, true)
    assert.strictEqual(n.flow.lagging, true)
    assert.strictEqual(n.flow.lagLink, "replica 127.0.0.1:7893")
    assert.strictEqual(n.flow.lagReason, "time")
    assert.strictEqual(n.flow.linkLagMs, 1489)
    assert.strictEqual(n.pendingFrames, 2999)
  })

  it("reads a plain replica of a multi-master node", () => {
    const n = node("plain-replica-7895")
    assert.strictEqual(n.status, "disabled")
    assert.strictEqual(n.severity, "info")
    assert.strictEqual(n.activeReplica, false)
    assert.strictEqual(n.rules, true)
    assert.deepStrictEqual(n.links, [])
  })

  it("reads the cluster mode fields", () => {
    const n = multimasterFromFields(infoFields([
      "mm_status:ok",
      "mm_cluster_peer_clusters:1",
      "mm_cluster_moved_lost:0",
      "mm_cluster_merge_failures:0",
      "mm_cluster_merge:none",
      "mm_cluster_peer0:seed=10.0.0.5:7000,state=ok,primaries=3,slots=16384,links=3,waiting_frames=0,waiting_min=0,map_age=4",
    ].join("\r\n")))!
    assert.deepStrictEqual(n.cluster, {
      peerClusters: [{ index: 0, seed: "10.0.0.5:7000", state: "ok", primaries: 3, slots: 16384, links: 3, waitingFrames: 0, mapAgeSeconds: 4 }],
      merge: "none",
      movedLost: 0,
      mergeFailures: 0,
    })
  })

  it("marks the features that an older peer does not support, and a link with no clock sample", () => {
    const n = multimasterFromFields(infoFields(
      "mm_status:ok\nmaster_0:host=h,port=1,state=up,active=1,origin=-,mm_clock_unsupported=1,mm_digest_unsupported=0,"
      + "mm_hold_unsupported=1,clock_offset_us=0,clock_rtt_us=-1",
    ))!
    assert.deepStrictEqual(n.links[0].unsupported, ["clock", "hold"])
    assert.strictEqual(n.links[0].origin, undefined)
    assert.strictEqual(n.links[0].clockOffsetUs, undefined)
    assert.strictEqual(n.links[0].clockRttUs, undefined)
  })

  it("treats a status that this version does not know as a warning", () => {
    assert.strictEqual(statusSeverity("future_state"), "warning")
    assert.strictEqual(worstSeverity(["ok", "info", "critical", "warning"]), "critical")
    assert.strictEqual(worstSeverity([]), "ok")
  })
})

describe("parseInfoList", () => {
  it("keeps values with colons and equal signs", () => {
    assert.deepStrictEqual({ ...parseInfoList("seed=::1:7000,addr=a=b") }, { seed: "::1:7000", addr: "a=b" })
  })
})

describe("multimasterAlerts", () => {
  const codes = (n: MultimasterNode, configs?: Record<string, string>) => multimasterAlerts(n, configs, "n").map((a) => `${a.severity}:${a.code}`)

  it("gives no alert for a healthy node", () => {
    assert.deepStrictEqual(codes(node("healthy-7891")), [])
  })

  it("warns about a link that is down", () => {
    const alerts = multimasterAlerts(node("link-down-7891"), null, "127.0.0.1:7891")
    assert.deepStrictEqual(alerts.map((a) => [a.severity, a.code, a.peer, a.node]), [
      ["warning", "link_down", "127.0.0.1:7893", "127.0.0.1:7891"],
    ])
  })

  it("is critical when no peer link is up", () => {
    const n = node("link-down-7891")
    assert.deepStrictEqual(codes({ ...n, peersConnected: 0, links: n.links.map((l) => ({ ...l, up: false, state: "down" })) }), [
      "critical:link_down", "critical:link_down",
    ])
  })

  it("is critical for a divergence, and names the diverged peer", () => {
    const alerts = multimasterAlerts(node("diverged-7891"))
    assert.strictEqual(alerts[0].code, "diverged")
    assert.strictEqual(alerts[0].severity, "critical")
    assert.match(alerts[0].message, /127\.0\.0\.1:7892/)
  })

  it("warns about a silent origin with a known address, and marks one with no address as stale (info)", () => {
    const n = node("diverged-7893")
    const aged = { ...n, origins: n.origins.map((o) => ({ ...o, ageSeconds: 120 })) }
    const alerts = multimasterAlerts(aged)
    const silent = alerts.filter((a) => a.code === "origin_silent")
    const stale = alerts.filter((a) => a.code === "origin_stale")
    assert.ok(silent.length > 0 && silent.every((a) => a.severity === "warning" && /^127\.0\.0\.1:/.test(a.peer!)))
    assert.ok(stale.length > 0 && stale.every((a) => a.severity === "info" && /restart/.test(a.message)))
  })

  it("warns about a flow hold and names the lagging link", () => {
    const [alert] = multimasterAlerts(node("flow-hold-7891"))
    assert.strictEqual(alert.code, "flow_hold")
    assert.strictEqual(alert.peer, "127.0.0.1:7893")
    assert.match(alert.message, /1489 ms of 500 ms, time mark/)
  })

  it("raises no alert for a full link queue: the links table shows it against its cap", () => {
    assert.ok(!codes(node("flow-hold-7891"), { "rreplay-pending-max-entries": "4000" }).some((c) => c.includes("pending")))
  })

  it("warns about the op log near its limit", () => {
    const n = node("healthy-7891")
    const big = { ...n, stateSize: { ...n.stateSize, opsEntries: 900 } }
    assert.deepStrictEqual(codes(big, { "multi-master-ops-max-entries": "1000" }), ["warning:ops_log_high"])
  })

  it("covers clock skew, a refused write state and a full queue", () => {
    const n = node("healthy-7891")
    assert.deepStrictEqual(codes({ ...n, clock: { ...n.clock, skewUs: -1_500_000 } }), ["warning:clock_skew"])
    const refusing = { ...n, status: "clock_skew", clock: { ...n.clock, skewUs: 2_000_000, refusing: true } }
    assert.deepStrictEqual(codes(refusing), ["critical:clock_skew_refusing"])
    assert.deepStrictEqual(codes({ ...n, status: "queue_full" }), ["critical:queue_full"])
  })

  it("reports a plain replica of a multi-master node as info", () => {
    assert.deepStrictEqual(codes(node("plain-replica-7895")), ["info:replica_of_mm"])
  })

  it("reports a sync on a link that is up, and older peers", () => {
    const n = node("healthy-7891")
    const changed: MultimasterNode = {
      ...n,
      links: [{ ...n.links[0], fullsyncRequired: true }, { ...n.links[1], unsupported: ["cover"] }],
    }
    assert.deepStrictEqual(codes(changed), ["warning:syncing", "info:mixed_versions"])
  })

  it("does not raise syncing for a link that is down", () => {
    const n = node("link-down-7891")
    const down = { ...n, links: n.links.map((l) => (l.up ? l : { ...l, fullsyncRequired: true })) }
    assert.deepStrictEqual(codes(down), ["warning:link_down"])
  })

  it("raises counter alerts only when the counter grew in the last minute", () => {
    const n = node("healthy-7891")
    const burst: MultimasterNode = { ...n, frames: { ...n.frames, pendingDropped: 50, streamTagConflicts: 2 } }
    const first = nextTrend(undefined, burst, 1_000)
    assert.deepStrictEqual(multimasterAlerts(burst, null, "n", first), [], "a lifetime counter above 0 is the baseline")
    const more: MultimasterNode = { ...burst, frames: { ...burst.frames, pendingDropped: 80, streamTagConflicts: 3 } }
    const grew = nextTrend(first, more, 6_000)
    assert.deepStrictEqual(grew.framesDroppedGrowth, { at: 6_000, by: 30 })
    const alerts = multimasterAlerts(more, null, "n", grew)
    assert.deepStrictEqual(alerts.map((a) => a.code), ["frames_dropped", "stream_tag_conflict"])
    assert.match(alerts[0].message, /^30 frames .* \(80 since start\)/)
    const still = nextTrend(grew, more, 6_000 + COUNTER_ALERT_WINDOW_MS)
    assert.strictEqual(multimasterAlerts(more, null, "n", still).length, 2, "the alert stays for the window")
    const later = nextTrend(still, more, 6_001 + COUNTER_ALERT_WINDOW_MS)
    assert.deepStrictEqual(multimasterAlerts(more, null, "n", later), [])
    assert.strictEqual(nextTrend(later, n, 70_000).framesDroppedGrowth?.at, 6_000, "a restart lowers the counter: no growth")
  })

  it("raises gc_by_age_only only after mm_mesh_closed:0 holds for several reads", () => {
    const n = { ...node("healthy-7891"), meshClosed: false }
    let trend: MultimasterTrend | undefined
    const seen: string[][] = []
    for (let i = 0; i < MESH_OPEN_READS; i++) {
      trend = nextTrend(trend, n, i)
      seen.push(codes2(n, trend))
    }
    assert.deepStrictEqual(seen, [...Array(MESH_OPEN_READS - 1).fill([]), ["info:gc_by_age_only"]])
    assert.strictEqual(nextTrend(trend, { ...n, meshClosed: true }, 9).meshOpenReads, 0)
    assert.deepStrictEqual(codes2(n, undefined), [], "one read cannot tell")
  })
})

const codes2 = (n: MultimasterNode, trend?: MultimasterTrend) => multimasterAlerts(n, null, "n", trend).map((a) => `${a.severity}:${a.code}`)

describe("pendingFramesOf", () => {
  it("ignores mm_pending_frames of a plain replica of a multi-master node", () => {
    assert.strictEqual(pendingFramesOf(node("plain-replica-7895")), undefined)
    assert.strictEqual(pendingFramesOf(node("flow-hold-7891")), node("flow-hold-7891").pendingFrames)
    assert.strictEqual(multimasterHistoryValues(node("plain-replica-7895")).pending_frames, undefined)
  })
})

describe("meshAlerts", () => {
  it("warns when a config that must be equal differs", () => {
    const alerts = meshAlerts([
      report("healthy-7891", "a:1", { "multi-master-auto-mesh": "no", "hll-sparse-max-bytes": "3000" }),
      report("healthy-7892", "b:2", { "multi-master-auto-mesh": "yes", "hll-sparse-max-bytes": "3000" }),
    ])
    assert.deepStrictEqual(alerts.map((a) => a.code), ["config_mismatch"])
    assert.match(alerts[0].message, /multi-master-auto-mesh/)
  })

  it("needs two nodes with configs", () => {
    assert.deepStrictEqual(meshAlerts([report("healthy-7891", "a:1", { "multi-master-auto-mesh": "no" })]), [])
  })
})

describe("buildMeshes", () => {
  it("builds one mesh of three members from one node", () => {
    const [mesh, ...rest] = buildMeshes([report("healthy-7891", "localhost:7891")])
    assert.strictEqual(rest.length, 0)
    assert.strictEqual(mesh.members.length, 3)
    assert.deepStrictEqual(mesh.reportKeys, ["localhost:7891"])
    assert.strictEqual(mesh.edges.length, 2)
    const self = mesh.members.find((m) => m.reportKey)!
    assert.strictEqual(self.address, "localhost:7891")
    assert.deepStrictEqual(mesh.members.filter((m) => !m.reportKey).map((m) => m.address).sort(), ["127.0.0.1:7892", "127.0.0.1:7893"])
  })

  it("joins the reports of all nodes into one mesh with six links", () => {
    const meshes = buildMeshes([
      report("healthy-7891", "127.0.0.1:7891"),
      report("healthy-7892", "127.0.0.1:7892"),
      report("healthy-7893", "127.0.0.1:7893"),
    ])
    assert.strictEqual(meshes.length, 1)
    assert.strictEqual(meshes[0].members.length, 3)
    assert.strictEqual(meshes[0].edges.length, 6)
    assert.strictEqual(meshes[0].reportKeys.length, 3)
  })

  it("keeps unrelated nodes in separate meshes", () => {
    const lone = multimasterFromFields({ mm_status: "no_peers", mm_origin_id: "c".repeat(40) })!
    const meshes = buildMeshes([report("healthy-7891", "a:1"), { key: "z", address: "z:9", node: lone }])
    assert.strictEqual(meshes.length, 2)
  })
})

describe("digestAgreement", () => {
  it("agrees for a converged mesh", () => {
    const agreement = digestAgreement([
      report("healthy-7891", "a"), report("healthy-7892", "b"), report("healthy-7893", "c"),
    ])
    assert.strictEqual(agreement.agree, true)
    assert.strictEqual(agreement.comparable, true)
    assert.deepStrictEqual(agreement.groups, [{ digest: "49629f5d9772860d", addresses: ["a", "b", "c"] }])
  })

  it("splits a diverged mesh into two groups", () => {
    const agreement = digestAgreement([
      report("diverged-7891", "a"), report("diverged-7892", "b"), report("diverged-7893", "c"),
    ])
    assert.strictEqual(agreement.agree, false)
    assert.deepStrictEqual(agreement.groups.map((g) => g.addresses), [["a", "c"], ["b"]])
    assert.strictEqual(agreement.comparable, false)
  })
})

describe("multimasterHistoryValues", () => {
  it("gives the history row values of a node", () => {
    assert.deepStrictEqual(multimasterHistoryValues(node("flow-hold-7891")), {
      pending_frames: 2999,
      peers_connected: 2,
      peers_configured: 2,
      links_down: 0,
      flow_holding: 1,
      flow_link_lag_ms: 1489,
      max_link_lag_ms: 1494,
      diverged_origins: 0,
      clock_skew_us: 0,
      ops_entries: 0,
      key_clock_entries: node("flow-hold-7891").stateSize.keyClocks,
      stale_relayed: 0,
    })
  })

  it("counts the links that are down", () => {
    assert.strictEqual(multimasterHistoryValues(node("link-down-7891")).links_down, 1)
  })
})
