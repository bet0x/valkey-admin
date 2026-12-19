/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, mock, beforeEach } from "node:test"
import assert from "node:assert"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ClosingError, ConnectionError, GlideClient, TimeoutError, GlideClusterClient } from "@valkey/valkey-glide"
import { MULTIMASTER_CONFIG_NAMES, VALKEY } from "valkey-common"
import { aliasesOf, configReplyToMap, multimasterHistoryRequested, multimasterRequested, readNode } from "../actions/multimaster"
import { createOwnerState, type OwnerState } from "../owner"
import { _resetClusterRecords, joinRecord, recordFor, type ClusterNodeMap } from "../cluster-records"

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../common/src/__tests__/fixtures/multimaster")
const fixture = (name: string) => readFileSync(path.join(fixturesDir, `${name}.info.txt`), "utf8")

const CONN = "127-0-0-1-7891-db0"

/** A client stub of `Proto` that answers INFO and CONFIG GET, and records each call with its options. */
const fakeClient = (Proto: typeof GlideClient | typeof GlideClusterClient, reply: (args: string[], options?: any) => unknown) => {
  const calls: { args: string[]; options: any }[] = []
  const client = Object.create(Proto.prototype)
  client.customCommand = mock.fn(async (args: string[], options?: any) => {
    calls.push({ args, options })
    const value = reply(args, options)
    if (value instanceof Error) throw value
    return value
  })
  return { client, calls }
}

const run = async (owner: OwnerState, client: unknown, payload: Record<string, unknown> = {}) => {
  const messages: any[] = []
  const ws = { readyState: 1, OPEN: 1, send: (m: string) => messages.push(JSON.parse(m)) }
  const clients = new Map([[CONN, { client, ...(payload.clusterId ? { clusterId: payload.clusterId as string } : {}) }]])
  await multimasterRequested({ ws, clients, connectionId: CONN, ownerKey: owner.ownerKey, ownerState: owner, binding: {} } as any)(
    { type: VALKEY.MULTIMASTER.multimasterRequested, payload: { connectionId: CONN, ...payload } } as any,
  )
  return messages
}

describe("multimasterRequested", () => {
  let owner: OwnerState
  beforeEach(() => {
    _resetClusterRecords()
    owner = createOwnerState("password~default@127.0.0.1:7891")
  })

  it("reads INFO and the multi-master configs of a standalone multi-master node", async () => {
    const { client, calls } = fakeClient(GlideClient, (args) =>
      (args[0] === "INFO" ? fixture("healthy-7891") : [{ key: "rreplay-pending-max-entries", value: "50000" }]))
    const [message] = await run(owner, client)
    assert.strictEqual(message.type, VALKEY.MULTIMASTER.multimasterFulfilled)
    assert.deepStrictEqual(calls.map((c) => c.args), [
      ["INFO", "server", "replication", "multimaster", "stats"],
      ["CONFIG", "GET", ...MULTIMASTER_CONFIG_NAMES, "replica-announce-ip", "replica-announce-port"],
    ])
    const [node] = message.payload.nodes
    assert.strictEqual(node.nodeId, "127-0-0-1-7891")
    assert.strictEqual(node.address, "127.0.0.1:7891")
    assert.strictEqual(node.multimaster.status, "ok")
    assert.strictEqual(node.multimaster.links.length, 2)
    assert.deepStrictEqual(node.configs, { "rreplay-pending-max-entries": "50000" })
    assert.strictEqual(typeof message.payload.fetchedAt, "number")
  })

  it("answers multimaster null for a plain Valkey, with no CONFIG GET", async () => {
    const { client, calls } = fakeClient(GlideClient, () => fixture("plain-valkey-9.2.2"))
    const [message] = await run(owner, client)
    assert.strictEqual(message.payload.nodes[0].multimaster, null)
    assert.strictEqual(calls.length, 1)
  })

  it("keeps the INFO data when the ACL denies CONFIG GET", async () => {
    const { client } = fakeClient(GlideClient, (args) =>
      (args[0] === "INFO" ? fixture("diverged-7892") : new Error("NOPERM User has no permissions to run the 'config|get' command")))
    const [{ payload: { nodes: [node] } }] = await run(owner, client)
    assert.strictEqual(node.multimaster.status, "diverged")
    assert.strictEqual(node.configs, null)
    assert.match(node.configError, /NOPERM/)
  })

  it("reports a node whose INFO fails", async () => {
    const { client } = fakeClient(GlideClient, () => new Error("connection closed"))
    const [{ payload: { nodes: [node] } }] = await run(owner, client)
    assert.strictEqual(node.error, "connection closed")
    assert.strictEqual(node.multimaster, undefined)
  })

  it("reports a lost connection as connectRejected with a retry, for a standalone connection", async () => {
    for (const lost of [new ConnectionError("refused"), new TimeoutError("timed out"), new ClosingError("closed")]) {
      const { client } = fakeClient(GlideClient, () => lost)
      const messages = await run(owner, client)
      assert.deepStrictEqual(messages.map((m) => m.type), [VALKEY.MULTIMASTER.multimasterFulfilled, VALKEY.CONNECTION.connectRejected])
      assert.strictEqual(messages[0].payload.nodes[0].connectionLost, true)
      assert.deepStrictEqual(messages[1].payload, {
        connectionId: CONN, errorMessage: `Connection to Valkey instance lost: ${lost.message}`, shouldRetry: true,
      })
    }
    const { client } = fakeClient(GlideClient, () => new Error("NOPERM"))
    assert.deepStrictEqual((await run(owner, client)).map((m) => m.type), [VALKEY.MULTIMASTER.multimasterFulfilled])
  })

  it("reads the run id of each node, multi-master or plain", async () => {
    const info = (name: string) => `# Server\r\nrun_id:0123456789abcdef0123456789abcdef01234567\r\n${fixture(name)}`
    for (const name of ["healthy-7891", "plain-valkey-9.2.2"]) {
      const { client } = fakeClient(GlideClient, (args) => (args[0] === "INFO" ? info(name) : []))
      const [{ payload: { nodes: [node] } }] = await run(owner, client)
      assert.strictEqual(node.runId, "0123456789abcdef0123456789abcdef01234567", name)
    }
  })

  it("reads each primary of a cluster connection, routed by address from the record", async () => {
    const topology: ClusterNodeMap = {
      "10-0-0-1-7000": { host: "10.0.0.1", port: 7000, tls: false, verifyTlsCertificate: false },
      "10-0-0-2-7000": { host: "10.0.0.2", port: 7000, tls: false, verifyTlsCertificate: false },
    }
    const record = recordFor({ identity: owner.identity, seed: { host: "10.0.0.1", port: 7000 }, topology, collectorName: undefined })
    joinRecord(record, { owner, connectionId: CONN, seed: { host: "10.0.0.1", port: 7000 } })
    const { client, calls } = fakeClient(GlideClusterClient, (args, options) =>
      (args[0] === "INFO" ? (options.route.host === "10.0.0.1" ? fixture("healthy-7891") : fixture("plain-valkey-9.2.2")) : {}))
    const [message] = await run(owner, client, { clusterId: record.clusterId })
    assert.strictEqual(message.payload.clusterId, record.clusterId)
    assert.deepStrictEqual(message.payload.nodes.map((n: any) => [n.nodeId, n.address, n.multimaster === null]), [
      ["10-0-0-1-7000", "10.0.0.1:7000", false],
      ["10-0-0-2-7000", "10.0.0.2:7000", true],
    ])
    assert.ok(calls.every((c) => c.options.route.type === "routeByAddress"))
  })

  it("reads a plain replica of a member as a read replica, and a disabled node with no multi-master primary as plain", async () => {
    const target = { nodeId: "replica-6379", host: "replica", port: 6379 }
    const resolve = async () => ["10.79.20.15"]
    const replica = fakeClient(GlideClient, (args) => (args[0] === "INFO" ? fixture("demo-replica") : ["replica-announce-ip", ""]))
    const node = await readNode(replica.client, target, resolve)
    assert.strictEqual(node.multimaster?.kind, "replica")
    assert.strictEqual(node.multimaster?.primary?.address, "10.79.20.11:6379")
    assert.deepStrictEqual(node.aliases, ["10.79.20.15:6379"])
    assert.deepStrictEqual(node.configs, {})
    const detached = fakeClient(GlideClient, () => fixture("detached-7895"))
    const plain = await readNode(detached.client, { nodeId: "n", host: "127.0.0.1", port: 7895 }, resolve)
    assert.strictEqual(plain.multimaster, null)
    assert.strictEqual(detached.calls.length, 1)
  })

  it("answers an error for a connection that is not open", async () => {
    const messages: any[] = []
    const ws = { readyState: 1, OPEN: 1, send: (m: string) => messages.push(JSON.parse(m)) }
    await multimasterRequested({ ws, clients: new Map(), connectionId: CONN, ownerKey: owner.ownerKey, ownerState: owner } as any)(
      { type: VALKEY.MULTIMASTER.multimasterRequested, payload: { connectionId: CONN } } as any,
    )
    assert.strictEqual(messages[0].type, VALKEY.MULTIMASTER.multimasterError)
  })
})

describe("aliasesOf", () => {
  it("gives the resolved IPs and the announced address of a node, not its own address", async () => {
    assert.deepStrictEqual(
      await aliasesOf(
        { host: "mm1", port: 6379 },
        { "replica-announce-ip": "203.0.113.5", "replica-announce-port": "16379" },
        async () => ["10.79.20.11", "10.79.20.11"],
      ),
      ["10.79.20.11:6379", "203.0.113.5:16379"],
    )
    assert.deepStrictEqual(await aliasesOf({ host: "127.0.0.1", port: 7891 }, undefined, async () => ["127.0.0.1"]), [])
    assert.deepStrictEqual(await aliasesOf({ host: "nohost", port: 1 }, {}, async () => { throw new Error("ENOTFOUND") }), [])
  })
})

describe("configReplyToMap", () => {
  it("reads the RESP3 map shapes and the RESP2 flat list", () => {
    assert.deepStrictEqual({ ...configReplyToMap({ a: "1", b: 2 }) }, { a: "1", b: "2" })
    assert.deepStrictEqual({ ...configReplyToMap([{ key: "a", value: "1" }]) }, { a: "1" })
    assert.deepStrictEqual({ ...configReplyToMap(["a", "1", "b", "2"]) }, { a: "1", b: "2" })
    assert.deepStrictEqual({ ...configReplyToMap(null) }, {})
  })
})

describe("multimasterHistoryRequested", () => {
  it("answers the access state when no collector covers the connection", async () => {
    const messages: any[] = []
    const ws = { readyState: 1, OPEN: 1, send: (m: string) => messages.push(JSON.parse(m)) }
    await multimasterHistoryRequested({ ws, clients: new Map(), connectionId: CONN, ownerKey: undefined, ownerState: undefined } as any)(
      { type: VALKEY.MULTIMASTER.multimasterHistoryRequested, payload: { connectionId: CONN } } as any,
    )
    assert.strictEqual(messages[0].type, VALKEY.MULTIMASTER.multimasterHistoryError)
    assert.deepStrictEqual(
      [messages[0].payload.connectionId, messages[0].payload.errorKind, messages[0].payload.accessState],
      [CONN, "collector-access", "not-bound"],
    )
  })
})
