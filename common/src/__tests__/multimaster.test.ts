import { describe, it } from "node:test"
import assert from "node:assert"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  COUNTER_ALERT_WINDOW_MS,
  MESH_OPEN_MS,
  MESH_OPEN_READS,
  buildMeshes,
  digestAgreement,
  duplicateOrigins,
  hasNoRdbBase,
  infoFields,
  isMultimasterInfo,
  isPeersUnsupportedError,
  MULTIMASTER_CONFIGS,
  meshAlerts,
  multimasterKindOf,
  nodeRates,
  ratePerSecond,
  multimasterHistoryValues,
  multimasterAlerts,
  multimasterFromFields,
  nextTrend,
  parseInfoList,
  linkStateText,
  parseMultimasterInfo,
  peersReplyFields,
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

// Real replies of the compose demo: mm1 mm2 mm3 (10.79.20.11-13), plain Valkey 9 (.14) and a plain replica of mm1 (.15).
// Valkey Admin connects to them as `<name>:6379`; the peers name each other by IP.
const DEMO_IP: Record<string, string> = {
  mm1: "10.79.20.11", mm2: "10.79.20.12", mm3: "10.79.20.13", plain: "10.79.20.14", replica: "10.79.20.15",
}
const demo = (name: string, { aliases = true } = {}): MeshReport => ({
  key: name, address: `${name}:6379`, node: node(`demo-${name}`), ...(aliases && { aliases: [`${DEMO_IP[name]}:6379`] }),
})
const MM1_ORIGIN = "11664d92d6606e83b23ebebe22a3d862acec822d"
const REPLICA_ORIGIN = "b9a2ab5b7f0a7ea75e102b725bf109a493f6de70"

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
    assert.strictEqual(n.kind, "replica")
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

describe("multimasterKindOf", () => {
  it("classifies the members of the demo mesh", () => {
    for (const name of ["mm1", "mm2", "mm3"]) assert.strictEqual(node(`demo-${name}`).kind, "member", name)
  })

  it("classifies a plain replica of a member as a read replica, with its primary", () => {
    for (const name of ["demo-replica", "replica-of-mm-7895"]) {
      const n = node(name)
      assert.strictEqual(n.kind, "replica", name)
      assert.strictEqual(n.status, "disabled")
      assert.strictEqual(n.role, "slave")
      assert.strictEqual(n.primary?.up, true)
      assert.strictEqual(n.primary?.syncInProgress, false)
    }
    const replica = node("demo-replica")
    assert.strictEqual(replica.primary?.address, "10.79.20.11:6379")
    assert.strictEqual(replica.primary?.replicaOffset, 8955652)
    assert.strictEqual(replica.originId, REPLICA_ORIGIN)
  })

  it("treats a node with mm_status:disabled and no multi-master primary as a plain Valkey", () => {
    const fields = infoFields(fixture("detached-7895"))
    assert.strictEqual(fields.mm_status, "disabled")
    assert.strictEqual(fields.role, "master")
    assert.strictEqual(multimasterKindOf(fields), undefined)
    assert.strictEqual(isMultimasterInfo(fields), false)
    assert.strictEqual(parseMultimasterInfo(fixture("detached-7895")), undefined)
    assert.strictEqual(multimasterKindOf({ mm_status: "disabled", role: "slave", master_host: "h", master_port: "1", mm_rules: "0" }), undefined)
  })

  it("treats plain Valkey and a former replica of a member that synced from plain Valkey as plain", () => {
    for (const name of ["demo-plain", "replica-of-plain-7895", "plain-valkey-9.2.2"]) {
      assert.strictEqual(parseMultimasterInfo(fixture(name)), undefined, name)
    }
  })
})

describe("nodeRates", () => {
  const withCounters = (base: MultimasterNode, tx: number, rx: number, offset: number): MultimasterNode => ({
    ...base,
    links: base.links.map((l) => ({ ...l, txFrames: tx, rxFrames: rx })),
    replicas: base.replicas.map((r) => ({ ...r, offset })),
  })
  const mm1 = node("demo-mm1")

  it("gives the frames per second of each link and the bytes per second to each replica", () => {
    const rates = nodeRates(withCounters(mm1, 1000, 10, 5000), withCounters(mm1, 3000, 30, 9000), 2000)!
    assert.strictEqual(rates.seconds, 2)
    assert.deepStrictEqual(rates.links["10.79.20.12:6379"], { txPerSec: 1000, rxPerSec: 10 })
    assert.deepStrictEqual(rates.replicas["10.79.20.15:6379"], 2000)
  })

  it("has no rate on the first read or with no elapsed time", () => {
    assert.strictEqual(nodeRates(undefined, mm1, 1000), undefined)
    assert.strictEqual(nodeRates(mm1, mm1, 0), undefined)
  })

  it("has no rate after a counter reset (a restart of the node or of the link)", () => {
    const rates = nodeRates(withCounters(mm1, 5000, 50, 9000), withCounters(mm1, 100, 0, 100), 1000)!
    assert.deepStrictEqual(rates.links["10.79.20.12:6379"], { txPerSec: undefined, rxPerSec: undefined })
    assert.strictEqual(rates.replicas["10.79.20.15:6379"], undefined)
    assert.strictEqual(ratePerSecond(10, 5, 1), undefined)
    assert.strictEqual(ratePerSecond(undefined, 5, 1), undefined)
    assert.strictEqual(ratePerSecond(5, 15, 2), 5)
  })

  it("gives 0 on a link that is down, and no rate for a link that was not there before", () => {
    const down = node("link-down-7891")
    const rates = nodeRates({ ...down, links: down.links.filter((l) => l.up) }, down, 1000)!
    const dead = down.links.find((l) => !l.up)!
    assert.deepStrictEqual(rates.links[dead.address], { txPerSec: 0, rxPerSec: 0 })
    const fresh = nodeRates({ ...mm1, links: [] }, mm1, 1000)!
    assert.deepStrictEqual(fresh.links["10.79.20.12:6379"], { txPerSec: undefined, rxPerSec: undefined })
  })

  it("gives the bytes per second that a read replica gets from its primary", () => {
    const replica = node("demo-replica")
    const at = (offset: number, up = true): MultimasterNode => ({ ...replica, primary: { ...replica.primary!, replicaOffset: offset, up } })
    assert.strictEqual(nodeRates(at(1000), at(4000), 1500)!.fromPrimary, 2000)
    assert.strictEqual(nodeRates(at(1000), at(4000, false), 1500)!.fromPrimary, 0)
    assert.strictEqual(nodeRates(mm1, mm1, 1000)!.fromPrimary, undefined)
  })

  it("reads the ops per second of the node from INFO stats", () => {
    assert.strictEqual(parseMultimasterInfo(`${fixture("demo-mm1")}\n# Stats\ninstantaneous_ops_per_sec:5142\n`)?.opsPerSec, 5142)
    assert.strictEqual(mm1.opsPerSec, undefined)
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
    assert.ok(stale.every((a) => /MULTIMASTER FORGET [0-9a-f]{40}\.$/.test(a.message)))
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

  it("gives a read replica no alert while its link to the primary is up, and a warning when it is down", () => {
    const replica = node("demo-replica")
    assert.deepStrictEqual(codes(replica), [])
    const down = { ...replica, primary: { ...replica.primary!, up: false, linkStatus: "down", lastIoSeconds: 12 } }
    const alerts = multimasterAlerts(down, null, "replica:6379")
    assert.deepStrictEqual(alerts.map((a) => `${a.severity}:${a.code}`), ["warning:primary_link_down"])
    assert.match(alerts[0].message, /primary 10\.79\.20\.11:6379 is down \(last I\/O 12 s ago\)/)
    assert.strictEqual(alerts[0].peer, "10.79.20.11:6379")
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

  it("raises gc_by_age_only only after mm_mesh_closed:0 holds for several reads and MESH_OPEN_MS", () => {
    const n = { ...node("healthy-7891"), meshClosed: false }
    let trend: MultimasterTrend | undefined
    const seen: string[][] = []
    for (let i = 0; i < MESH_OPEN_READS; i++) {
      trend = nextTrend(trend, n, i * MESH_OPEN_MS)
      seen.push(codes2(n, trend))
    }
    assert.deepStrictEqual(seen, [...Array(MESH_OPEN_READS - 1).fill([]), ["info:gc_by_age_only"]])
    assert.strictEqual(nextTrend(trend, { ...n, meshClosed: true }, 9).meshOpenReads, 0)
    let fast: MultimasterTrend | undefined
    for (let i = 0; i <= MESH_OPEN_READS * 2; i++) fast = nextTrend(fast, n, 1_000 * i)
    assert.deepStrictEqual(codes2(n, fast), [], "reads 1 s apart: not yet")
    assert.deepStrictEqual(codes2(n, nextTrend(fast, n, 1_000 + MESH_OPEN_MS)), ["info:gc_by_age_only"])
    assert.deepStrictEqual(codes2(n, undefined), [], "one read cannot tell")
  })
})

const codes2 = (n: MultimasterNode, trend?: MultimasterTrend) => multimasterAlerts(n, null, "n", trend).map((a) => `${a.severity}:${a.code}`)

// Real `INFO replication` and `INFO multimaster` of the compose demo on build 233ee52c9: mm1 and its plain replica.
describe("server fields of build 233ee52c9", () => {
  const mm1Text = fixture("rx-mm1")
  const mm1 = node("rx-mm1")
  const withLine = (index: number, change: (line: string) => string) => parseMultimasterInfo(mm1Text
    .replace(new RegExp(`^(master_${index}:)(.*)$`, "m"), (_, key: string, value: string) => key + change(value)))!

  it("reads offset_unit, down_seconds and that replay_rx_frames counts each frame", () => {
    assert.deepStrictEqual(mm1.links.map((l) => [l.address, l.active, l.primaryStream, l.offsetUnit, l.downSeconds, l.rxCountsAll]), [
      ["10.79.20.12:6379", true, true, "bytes", 0, true], ["10.79.20.13:6379", false, false, "clock", 0, true],
    ])
    assert.ok(node("healthy-7891").links.every((l) => !l.rxCountsAll && l.offsetUnit === undefined && l.downSeconds === undefined))
  })

  it("names the primary stream from active=1, not from master_host, on a server that reports offset_unit", () => {
    const moved = parseMultimasterInfo(mm1Text.replace(/^master_host:.*$/m, "master_host:10.79.20.13"))!
    assert.deepStrictEqual(moved.links.map((l) => l.primaryStream), [true, false])
  })

  it("says how long a link is down", () => {
    const down = withLine(1, (v) => v.replace("state=up", "state=down").replace("down_seconds=0", "down_seconds=12"))
    assert.strictEqual(linkStateText(down.links[1]), "down for 12 s")
    assert.strictEqual(linkStateText({ state: "down", up: false, downSeconds: -1 }), "down (never up)")
    assert.strictEqual(linkStateText({ state: "disconnected", up: false }), "disconnected")
    assert.strictEqual(linkStateText(mm1.links[0]), "up")
    assert.match(multimasterAlerts(down).find((a) => a.code === "link_down")!.message, /is down for 12 s\./)
  })

  it("reads the receive and reference counters", () => {
    assert.deepStrictEqual(Object.keys(mm1.received).sort(), [
      "echoFrames", "peerFrames", "refFallbacks", "refFrames", "refSent", "refViaDrops", "refViaSent", "refWaits", "streamFrames",
    ])
    assert.ok(Object.values(mm1.received).every((n) => typeof n === "number"))
    assert.strictEqual(mm1.flow.stalledPeers, 0)
    assert.strictEqual(mm1.flow.stalledIds, undefined)
    assert.strictEqual(mm1.metrics.mm_epoch_flushes, 0)
    assert.strictEqual(node("healthy-7891").received.streamFrames, undefined)
  })

  it("uses mm_pending_frames of a plain replica as the server reports it", () => {
    const replica = node("rx-replica")
    assert.strictEqual(replica.kind, "replica")
    assert.strictEqual(replica.pendingFrames, 0)
    assert.strictEqual(multimasterHistoryValues(replica).pending_frames, 0)
  })
})

// Real replies of the compose demo on build 3fcfa42fa: INFO and MULTIMASTER PEERS of mm1 (RESP3 and RESP2, as the
// GLIDE client gives them) and of its plain replica (PEERS gives an error there).
describe("MULTIMASTER PEERS of build 3fcfa42fa", () => {
  const peersJson = (name: string) => JSON.parse(readFileSync(path.join(fixturesDir, `${name}.json`), "utf8")) as unknown
  const infoText = fixture("peers-mm1")
  const resp3 = peersReplyFields(peersJson("peers-mm1.peers-resp3"))!
  const resp2 = peersReplyFields(peersJson("peers-mm1.peers-resp2"))!
  const fromInfo = parseMultimasterInfo(infoText)!
  const fromPeers = parseMultimasterInfo(infoText, resp3)!

  it("reads the typed reply in RESP3 and RESP2 to the same fields", () => {
    assert.ok(resp3 && resp2)
    assert.deepStrictEqual(resp2, resp3)
    assert.strictEqual(resp3.links.length, 2)
    assert.strictEqual(resp3.links[0].sync_in_progress, "0")
    assert.deepStrictEqual(Object.keys(resp3.origins[0]), ["id", "direct", "clock", "cover", "age", "digest", "retiring"])
  })

  it("gives no fields for an error or another reply", () => {
    assert.strictEqual(peersReplyFields(peersJson("peers-replica.peers")), undefined)
    assert.strictEqual(peersReplyFields("OK"), undefined)
    assert.strictEqual(peersReplyFields(null), undefined)
    assert.strictEqual(peersReplyFields([{ key: "rreplay-pending-max-entries", value: "50000" }]), undefined)
    assert.deepStrictEqual(peersReplyFields(new Map<string, unknown>([["links", []], ["origins", []]])), { links: [], origins: [] })
  })

  it("tells an older server from another error", () => {
    assert.ok(isPeersUnsupportedError("ERR unknown subcommand 'PEERS'. Try MULTIMASTER HELP."))
    assert.ok(isPeersUnsupportedError("ERR unknown command 'MULTIMASTER', with args beginning with: 'PEERS'"))
    assert.ok(!isPeersUnsupportedError("ERR MULTIMASTER PEERS requires multi-master yes"))
    assert.ok(!isPeersUnsupportedError("NOPERM User admin has no permissions to run the 'multimaster|peers' command"))
  })

  it("takes the links from the reply with the same values as the INFO lines, and sync_in_progress", () => {
    assert.strictEqual(fromPeers.linkSource, "peers")
    assert.strictEqual(fromInfo.linkSource, "info")
    const strip = (link: (typeof fromPeers.links)[number]) => {
      const rest: Partial<typeof link> = { ...link }
      delete rest.syncInProgress
      delete rest.lastIoSeconds
      return rest
    }
    assert.deepStrictEqual(fromPeers.links.map(strip), fromInfo.links.map((l) => strip({ ...l, index: fromInfo.links.indexOf(l) })))
    assert.deepStrictEqual(fromPeers.links.map((l) => [l.primaryStream, l.offsetUnit, l.syncInProgress]), [
      [false, "clock", false], [true, "bytes", false],
    ])
    assert.ok(fromInfo.links.every((l) => l.syncInProgress === undefined))
    assert.strictEqual(linkStateText({ state: "down", up: false, downSeconds: 3, syncInProgress: true }), "down for 3 s (loads a full sync)")
  })

  it("takes the origins from the reply and keeps the fields that only INFO has", () => {
    assert.deepStrictEqual(fromPeers.origins.map((o) => [o.id.slice(0, 8), o.digest, o.epoch, o.gcSettled, o.retiring, o.heartbeat]), [
      ["23f87324", "match", "match", true, false, true], ["bb2eeba8", "match", "match", true, false, true],
    ])
    assert.deepStrictEqual(fromInfo.origins.map((o) => [o.epoch, o.gcSettled, o.retiring, o.busy]), [
      ["match", true, false, false], ["match", true, false, false],
    ])
    const older = node("healthy-7891").origins[0]
    assert.strictEqual(older.epoch, undefined)
    assert.strictEqual(older.gcSettled, undefined)
  })

  it("reads the new counters, and leaves them undefined on an older server", () => {
    assert.deepStrictEqual(fromPeers.joins, { firstContactRequests: 0, firstContactMerges: 0, keptReplicaPsyncs: 0 })
    assert.deepStrictEqual(Object.keys(fromPeers.streamSaved), ["echoFrames", "echoBytes", "loopFrames", "loopBytes"])
    assert.ok(Object.values(fromPeers.streamSaved).every((n) => typeof n === "number"))
    assert.strictEqual(fromPeers.stateSize.opsHeldKeys, 0)
    assert.strictEqual(fromPeers.stateSize.opsHolds, 0)
    assert.strictEqual(fromPeers.convergence.epochFlushes, 0)
    assert.strictEqual(fromPeers.aofReplyBlocking, "off")
    assert.strictEqual(fromPeers.aofOffloadedFlushes, 0)
    const older = node("healthy-7891")
    assert.deepStrictEqual(older.joins, { firstContactRequests: undefined, firstContactMerges: undefined, keptReplicaPsyncs: undefined })
    assert.strictEqual(older.streamSaved.echoBytes, undefined)
  })

  it("reads the plain replica from INFO only", () => {
    const replica = node("peers-replica")
    assert.strictEqual(replica.kind, "replica")
    assert.strictEqual(replica.linkSource, "info")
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

  it("does not compare the per-node configs: each node has its own origin id and key owner", () => {
    assert.deepStrictEqual(meshAlerts([
      report("healthy-7891", "a:1", { "multi-master-origin-id": "", "multi-master-key-owner": "self" }),
      report("healthy-7892", "b:2", { "multi-master-origin-id": "f".repeat(40), "multi-master-key-owner": "a:1" }),
    ]), [])
  })

  it("is critical when two nodes (two run ids) have one origin id, and not for two connections to one node", () => {
    const one = { ...report("healthy-7891", "a:1"), runId: "r1" }
    const twin = { ...report("healthy-7891", "b:2"), runId: "r2" }
    const alerts = meshAlerts([one, twin])
    assert.deepStrictEqual(alerts.map((a) => `${a.severity}:${a.code}`), ["critical:duplicate_origin"])
    assert.match(alerts[0].message, /a:1, b:2 have the same origin id/)
    assert.deepStrictEqual([...duplicateOrigins([one, twin]).keys()], [one.node.originId])
    assert.deepStrictEqual(meshAlerts([one, { ...twin, runId: "r1" }]), [])
    assert.deepStrictEqual(meshAlerts([one, { ...twin, runId: undefined }]), [])
  })
})

describe("MULTIMASTER_CONFIGS", () => {
  it("classifies each config as in valkey.conf: per node, same on all nodes, or free", () => {
    const scope = Object.fromEntries(MULTIMASTER_CONFIGS.map((c) => [c.name, c.scope]))
    assert.deepStrictEqual(
      ["multi-master-origin-id", "multi-master-key-owner", "multi-master-peers"].map((n) => scope[n]), ["per-node", "per-node", "per-node"])
    assert.deepStrictEqual(
      ["multi-master-owned-keys", "multi-master-auto-mesh", "multi-master-flow-control", "mvcc-tombstone-max-age", "hll-sparse-max-bytes"]
        .map((n) => scope[n]),
      ["same", "same", "same", "same", "same"])
    assert.strictEqual(MULTIMASTER_CONFIGS.find((c) => c.name === "multi-master-owner-timeout")?.needs, "multi-master-owned-keys")
  })
})

describe("hasNoRdbBase", () => {
  it("is true without RDB snapshots and without an AOF with an RDB preamble", () => {
    assert.strictEqual(hasNoRdbBase({ save: "", appendonly: "yes", "aof-use-rdb-preamble": "no" }), true)
    assert.strictEqual(hasNoRdbBase({ save: "", appendonly: "no", "aof-use-rdb-preamble": "yes" }), true)
    assert.strictEqual(hasNoRdbBase({ save: "", appendonly: "yes", "aof-use-rdb-preamble": "yes" }), false)
    assert.strictEqual(hasNoRdbBase({ save: "3600 1 300 100", appendonly: "yes", "aof-use-rdb-preamble": "no" }), false)
    assert.strictEqual(hasNoRdbBase({ "multi-master": "yes" }), undefined)
    assert.strictEqual(hasNoRdbBase(null), undefined)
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

  it("shows the 3 members and the replica under mm1 from any member and from the replica (demo, all 5 connections)", () => {
    const all = ["mm1", "mm2", "mm3", "plain", "replica"].flatMap((name) => (name === "plain" ? [] : [demo(name)]))
    assert.strictEqual(parseMultimasterInfo(fixture("demo-plain")), undefined)
    const meshes = buildMeshes(all)
    assert.strictEqual(meshes.length, 1)
    const [mesh] = meshes
    const memberAddresses = mesh.members.filter((m) => m.kind === "member").map((m) => m.address).sort()
    assert.deepStrictEqual(memberAddresses, ["mm1:6379", "mm2:6379", "mm3:6379"])
    assert.ok(mesh.members.filter((m) => m.kind === "member").every((m) => m.reportKey))
    const replicas = mesh.members.filter((m) => m.kind === "replica")
    assert.deepStrictEqual(
      replicas.map((m) => [m.id, m.address, m.primaryId, m.reportKey]),
      [[REPLICA_ORIGIN, "replica:6379", MM1_ORIGIN, "replica"]],
    )
    assert.strictEqual(mesh.edges.length, 6)
    const names = new Map(mesh.members.map((m) => [m.id, m.address]))
    assert.ok(mesh.edges.every((e) => names.get(e.to)?.endsWith(":6379") && !names.get(e.to)?.startsWith("10.")))
    assert.deepStrictEqual(mesh.reportKeys.sort(), ["mm1", "mm2", "mm3", "replica"])
  })

  it("finds the replica from the slave line of its primary, with no replica connection", () => {
    const [mesh] = buildMeshes([demo("mm2")])
    const replica = mesh.members.find((m) => m.kind === "replica")!
    assert.strictEqual(replica, undefined, "mm2 has no read replica: its slave line is the peer mm3")
    const [fromMm1] = buildMeshes([demo("mm1")])
    const read = fromMm1.members.filter((m) => m.kind === "replica")
    assert.deepStrictEqual(
      read.map((m) => [m.id, m.address, m.primaryId, m.reportKey]),
      [[REPLICA_ORIGIN, "10.79.20.15:6379", MM1_ORIGIN, undefined]],
    )
    assert.strictEqual(fromMm1.members.filter((m) => m.kind === "member").length, 3)
  })

  it("matches the members by address form when the links name no origin", () => {
    const strip = (r: MeshReport): MeshReport =>
      ({ ...r, node: { ...r.node, links: r.node.links.map((link) => ({ ...link, origin: undefined })) } })
    const [mesh, ...rest] = buildMeshes(["mm1", "mm2", "mm3"].map((n) => strip(demo(n))))
    assert.strictEqual(rest.length, 0)
    const memberAddresses = mesh.members.filter((m) => m.kind === "member").map((m) => m.address).sort()
    assert.deepStrictEqual(memberAddresses, ["mm1:6379", "mm2:6379", "mm3:6379"])
    assert.ok(mesh.members.find((m) => m.address === "mm2:6379")!.addresses.includes("10.79.20.12:6379"))
  })

  it("puts a replica whose primary has no connection under its primary address", () => {
    const [mesh, ...rest] = buildMeshes([demo("replica")])
    assert.strictEqual(rest.length, 0)
    const primary = mesh.members.find((m) => m.kind === "member")!
    assert.deepStrictEqual([primary.id, primary.address, primary.reportKey], ["addr:10.79.20.11:6379", "10.79.20.11:6379", undefined])
    assert.strictEqual(mesh.members.find((m) => m.kind === "replica")!.primaryId, primary.id)
    const [withMm1] = buildMeshes([demo("replica"), demo("mm1")])
    assert.strictEqual(withMm1.members.find((m) => m.kind === "replica")!.primaryId, MM1_ORIGIN)
    assert.ok(!withMm1.members.some((m) => m.id.startsWith("addr:")))
  })

  it("leaves the read replica out of the digest groups and the config comparison", () => {
    const configs = (active: string) => ({ "active-replica": active, "multi-master": active })
    const reports = [
      { ...demo("mm1"), configs: configs("yes") }, { ...demo("mm2"), configs: configs("yes") }, { ...demo("replica"), configs: configs("no") },
    ]
    assert.deepStrictEqual(meshAlerts(reports), [])
    assert.ok(digestAgreement(reports).groups.every((g) => !g.addresses.includes("replica:6379")))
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
