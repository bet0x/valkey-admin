import { lookup } from "node:dns/promises"
import { ClosingError, ConnectionError, GlideClusterClient, TimeoutError, type GlideClient, type Routes } from "@valkey/valkey-glide"
import {
  MULTIMASTER_CONFIG_READ,
  MULTIMASTER_INFO_SECTIONS,
  VALKEY,
  infoFields,
  isPeersUnsupportedError,
  multimasterFromFields,
  peersReplyFields,
  runIdOf,
  toNodeId,
  type MultimasterNodeReport,
  type MultimasterPayload,
  type MultimasterPeersFields
} from "valkey-common"
import { topologyOf } from "../cluster-records"
import { collectorNodeIdOf, denialText, featureGate, targetOf } from "../user-collectors"
import { type Deps, collectorFetch, nodeTargetOf, safeSend, withDeps, type NodeTarget } from "./utils"
import type WebSocket from "ws"

type Target = { nodeId: string; host: string; port: number; route?: Routes }

/**
 * The nodes that the multi-master view reads: the standalone node of the
 * connection, or each primary of the cluster record of a cluster connection.
 * The address comes from the connection or the record, never from a request.
 */
const targetsOf = (connectionId: string, clusterId: string | undefined, deps: Pick<Deps, "ownerState">): Target[] => {
  const topology = clusterId && deps.ownerState ? topologyOf(deps.ownerState, clusterId) : undefined
  if (topology) {
    return Object.entries(topology).map(([nodeId, node]) => {
      const port = Number(node.port)
      return { nodeId, host: node.host, port, route: { type: "routeByAddress", host: node.host, port } }
    })
  }
  const seed = deps.ownerState?.seed
  return [{ nodeId: toNodeId(connectionId), host: seed?.host ?? "?", port: seed?.port ?? 0 }]
}

/** A `CONFIG GET` reply as a map: RESP3 gives a map (a record or `{ key, value }` rows), RESP2 a flat list. */
export const configReplyToMap = (reply: unknown): Record<string, string> => {
  const out: Record<string, string> = Object.create(null)
  if (Array.isArray(reply)) {
    if (reply.every((e) => e !== null && typeof e === "object" && "key" in e && "value" in e)) {
      for (const { key, value } of reply as { key: unknown; value: unknown }[]) out[String(key)] = String(value)
    } else {
      for (let i = 0; i + 1 < reply.length; i += 2) out[String(reply[i])] = String(reply[i + 1])
    }
  } else if (reply !== null && typeof reply === "object") {
    for (const [key, value] of Object.entries(reply)) out[key] = String(value)
  }
  return out
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

type Client = GlideClient | GlideClusterClient

const send = (client: Client, args: string[], route: Routes | undefined): Promise<unknown> =>
  client instanceof GlideClusterClient
    ? client.customCommand(args, route ? { route } : undefined)
    : (client as GlideClient).customCommand(args)

/** The configs that give the announced address of a node: an alias of the node, not shown with the multi-master configs. */
const ANNOUNCE_CONFIGS = ["replica-announce-ip", "replica-announce-port"] as const

type Resolve = (host: string) => Promise<string[]>

/** How long a resolved host stays in the cache: the Multi-Master page reads each node every second. */
const RESOLVE_TTL_MS = 30_000
const resolved = new Map<string, { at: number; ips: string[] }>()

const resolveHost: Resolve = async (host) => {
  const hit = resolved.get(host)
  if (hit && Date.now() - hit.at < RESOLVE_TTL_MS) return hit.ips
  const ips = (await lookup(host, { all: true })).map(({ address }) => address)
  resolved.set(host, { at: Date.now(), ips })
  return ips
}

/**
 * The other `host:port` forms of a node: the IPs of its host, and its
 * announced address. The peers of a node name it in INFO by the address that
 * they connect to (often an IP), which can differ from the host of the
 * connection. A host that does not resolve gives no IP.
 */
export const aliasesOf = async (
  target: Pick<Target, "host" | "port">,
  configs: Record<string, string> | undefined,
  resolve: Resolve = resolveHost,
): Promise<string[]> => {
  const ips = await resolve(target.host).catch(() => [])
  const announcedIp = configs?.["replica-announce-ip"]
  const announcedPort = Number(configs?.["replica-announce-port"]) || target.port
  const forms = [...ips.map((ip) => `${ip}:${target.port}`), ...(announcedIp ? [`${announcedIp}:${announcedPort}`] : [])]
  const own = `${target.host}:${target.port}`
  return [...new Set(forms)].filter((form) => form !== own)
}

/** How long a client does not ask a node `MULTIMASTER PEERS` again after another error (ACL NOPERM, a timeout). */
const PEERS_RETRY_MS = 60_000
/** The most run ids of older servers that the server keeps. */
const UNSUPPORTED_RUNS_MAX = 1024
/** The `run_id` of each node run that has no `MULTIMASTER PEERS` (an older server). A restart gives a new run id. */
const unsupportedRuns = new Set<string>()
/**
 * For each client (one Valkey user), the nodes (`run_id`, else `host:port`)
 * that gave another error, until the epoch ms to ask again.
 */
let failedUntil = new WeakMap<Client, Map<string, number>>()

/**
 * The typed links and origins of a member with `multi-master yes`, from
 * `MULTIMASTER PEERS`. `undefined` when the node does not give them: an
 * older server ("unknown subcommand", remembered for the run of the node),
 * or another error (remembered for this client for `PEERS_RETRY_MS`, so a
 * denied command does not fill the ACL log). The caller then parses the
 * INFO text lines.
 */
export const readPeers = async (
  client: Client,
  target: Target,
  runId: string | undefined,
  now: number = Date.now(),
): Promise<MultimasterPeersFields | undefined> => {
  if (runId && unsupportedRuns.has(runId)) return undefined
  const key = runId ?? `${target.host}:${target.port}`
  const failed = failedUntil.get(client)
  if (now < (failed?.get(key) ?? 0)) return undefined
  try {
    const peers = peersReplyFields(await send(client, ["MULTIMASTER", "PEERS"], target.route))
    failed?.delete(key)
    return peers
  } catch (error) {
    if (runId && isPeersUnsupportedError(errorText(error))) {
      if (unsupportedRuns.size >= UNSUPPORTED_RUNS_MAX) unsupportedRuns.delete(unsupportedRuns.values().next().value!)
      unsupportedRuns.add(runId)
    } else {
      failedUntil.set(client, (failed ?? new Map()).set(key, now + PEERS_RETRY_MS))
    }
    return undefined
  }
}

/** Forget the `MULTIMASTER PEERS` answers of all nodes (tests). */
export const resetPeersCache = () => {
  unsupportedRuns.clear()
  failedUntil = new WeakMap()
}

/**
 * The multi-master state of one node: `INFO server replication multimaster
 * stats`, then `MULTIMASTER PEERS` on a member with `multi-master yes` (the
 * links and origins as a typed reply; the INFO text lines on an older
 * server), then, on a multi-master node or a read replica of one only,
 * `CONFIG GET` of the multi-master configs, of the persistence configs (for
 * the origin id hint) and of the announced address. A failed `CONFIG GET`
 * (an ACL that denies it) keeps the INFO data. `aliases` lists the other
 * address forms of the node, so the mesh can match it with what its peers report.
 */
export const readNode = async (client: Client, target: Target, resolve: Resolve = resolveHost): Promise<MultimasterNodeReport> => {
  const base = { nodeId: target.nodeId, address: `${target.host}:${target.port}` }
  let info: unknown
  try {
    info = await send(client, ["INFO", ...MULTIMASTER_INFO_SECTIONS], target.route)
  } catch (error) {
    const lost = error instanceof ConnectionError || error instanceof TimeoutError || error instanceof ClosingError
    return { ...base, error: errorText(error), ...(lost && { connectionLost: true }) }
  }
  const text = typeof info === "string" ? info : String(info ?? "")
  const runId = runIdOf(text)
  const fields = infoFields(text)
  let multimaster = multimasterFromFields(fields)
  if (multimaster?.kind === "member" && multimaster.multiMaster) {
    const peers = await readPeers(client, target, runId)
    if (peers) multimaster = multimasterFromFields(fields, peers)
  }
  if (!multimaster) return { ...base, multimaster: null, ...(runId && { runId }) }
  try {
    const all = configReplyToMap(await send(client, ["CONFIG", "GET", ...MULTIMASTER_CONFIG_READ, ...ANNOUNCE_CONFIGS], target.route))
    const configs = Object.fromEntries(Object.entries(all).filter(([name]) => MULTIMASTER_CONFIG_READ.includes(name)))
    return { ...base, ...(runId && { runId }), aliases: await aliasesOf(target, all, resolve), multimaster, configs }
  } catch (error) {
    return {
      ...base,
      ...(runId && { runId }),
      aliases: await aliasesOf(target, undefined, resolve),
      multimaster,
      configs: null,
      configError: errorText(error),
    }
  }
}

/**
 * The multi-master state of the nodes of a connection, read with the
 * connection's own client (the user's credentials and ACL), as the cluster
 * topology reads INFO. No collector is involved. A plain Valkey node answers
 * `multimaster: null`.
 */
export const multimasterRequested = withDeps<Deps, void>(
  async ({ ws, clients, connectionId, action, ownerState }) => {
    const clusterId = typeof action.payload.clusterId === "string" && action.payload.clusterId ? action.payload.clusterId : undefined
    const connection = clients.get(connectionId)
    if (!connection) {
      safeSend(ws, JSON.stringify({
        type: VALKEY.MULTIMASTER.multimasterError,
        payload: { connectionId, ...(clusterId && { clusterId }), error: "The connection is not open" },
      }))
      return
    }
    const targets = targetsOf(connectionId, clusterId, { ownerState })
    const nodes = await Promise.all(targets.map((target) => readNode(connection.client, target)))
    const payload: MultimasterPayload = { connectionId, ...(clusterId && { clusterId }), nodes, fetchedAt: Date.now() }
    safeSend(ws, JSON.stringify({ type: VALKEY.MULTIMASTER.multimasterFulfilled, payload }))
    if (!clusterId && nodes.length === 1 && nodes[0].connectionLost) {
      safeSend(ws, JSON.stringify({
        type: VALKEY.CONNECTION.connectRejected,
        payload: { connectionId, errorMessage: `Connection to Valkey instance lost: ${nodes[0].error}`, shouldRetry: true },
      }))
    }
  },
)

/** A history error. `errorKind` is `collector-access` with the access state, or `unavailable` for a node with no history. */
const sendHistoryError = (
  ws: WebSocket,
  replyId: NodeTarget["replyId"],
  error: unknown,
  { accessState, unavailable = false }: { accessState?: string; unavailable?: boolean } = {},
) => {
  if (!accessState && !unavailable) console.error(error)
  const kind = accessState ? { errorKind: "collector-access", accessState } : unavailable ? { errorKind: "unavailable" } : {}
  safeSend(ws, JSON.stringify({
    type: VALKEY.MULTIMASTER.multimasterHistoryError,
    payload: { ...replyId, error: errorText(error), ...kind },
  }))
}

/**
 * The multi-master history of one node, from the `multimaster` epic of the
 * collector that bound the connection, after the access check of the
 * `multimaster` feature of the node dashboard page.
 */
export const multimasterHistoryRequested = withDeps<Deps, void>(
  async ({ ws, action, connectionId, ownerState }) => {
    const { nodeId: requestedNodeId, timeRange } = action.payload as { nodeId?: string; timeRange?: number }
    const { nodeId, replyId } = nodeTargetOf(connectionId, requestedNodeId, ownerState)
    const recordNodeId = "nodeId" in replyId ? nodeId : undefined
    const gate = await featureGate(ws, ownerState, connectionId, "multimaster", recordNodeId)
    if ("denied" in gate) {
      sendHistoryError(ws, replyId, new Error(denialText(gate.denied)), { accessState: gate.denied.state })
      return
    }
    const collectorNodeId = collectorNodeIdOf(gate.handle, ownerState!, connectionId, recordNodeId)
    if (!collectorNodeId) {
      sendHistoryError(ws, replyId, new Error("The node is not collected now"), { accessState: "not-verified" })
      return
    }
    try {
      const range = typeof timeRange === "number" && timeRange > 0 ? timeRange : 60 * 60 * 1000
      const response = await collectorFetch(targetOf(gate.handle), "GET", `/nodes/${encodeURIComponent(collectorNodeId)}/multimaster`, {
        since: Date.now() - range, maxPoints: 120,
      })
      if (response.status === 503) {
        const body = await response.json().catch(() => ({})) as { error?: string }
        sendHistoryError(ws, replyId, new Error(body.error ?? "The collector has no multi-master data for this node"), { unavailable: true })
        return
      }
      if (!response.ok) throw new Error(`Collector responded with ${response.status}`)
      safeSend(ws, JSON.stringify({
        type: VALKEY.MULTIMASTER.multimasterHistoryFulfilled,
        payload: { ...replyId, history: await response.json() },
      }))
    } catch (error) {
      sendHistoryError(ws, replyId, error)
    }
  },
)
