// The get_multimaster_status tool: the multi-master state of each node of the
// connection, its peer links, origins, configs and alerts, as on the
// Multi-Master page. It reads INFO through the Valkey Admin server, with no collector.
import { setTimeout as sleep } from "node:timers/promises"
import {
  MESH_OPEN_READS,
  VALKEY,
  meshAlerts,
  multimasterAlerts,
  nextTrend,
  type MultimasterNode,
  type MultimasterPayload,
  type MultimasterTrend
} from "valkey-common"
import { z } from "zod"
import { toolResult } from "./tool-result"
import type { AdminClient } from "../admin-client"
import type { McpServer } from "@modelcontextprotocol/server"

/** The tool reads the nodes this many times, this far apart, so counter alerts see growth and a short mesh-closed dip is ignored. */
export const READS = MESH_OPEN_READS
export const READ_INTERVAL_MS = 1000

const alertSchema = z.object({
  code: z.string(),
  severity: z.enum(["info", "warning", "critical"]),
  message: z.string(),
  node: z.string().optional(),
  peer: z.string().optional(),
})

const linkSchema = z.object({
  peer: z.string(),
  state: z.string(),
  downSeconds: z.number().optional()
    .describe("Seconds since the link stopped: 0 while it is up, -1 if it was never up. Absent on an older server"),
  primaryStream: z.boolean().describe("The link to the primary of the replication stream of the node; else a forward link"),
  applyLagMs: z.number().optional(),
  pendingFrames: z.number().describe("Frames sent that wait for an ACK"),
  pendingCap: z.number().optional().describe("rreplay-pending-max-entries of the node, when CONFIG GET answered"),
  clockOffsetUs: z.number().optional(),
  fullsyncRequired: z.boolean(),
  repairPending: z.boolean(),
  syncInProgress: z.boolean().optional()
    .describe("The stream link loads a full sync now (MULTIMASTER PEERS). Absent when the links come from the INFO text"),
  unsupported: z.array(z.string()),
})

const originSchema = z.object({
  id: z.string(),
  address: z.string().optional(),
  direct: z.boolean(),
  digest: z.string(),
  epoch: z.string().optional().describe("epoch=: the result of the epoch check with this origin. Absent on an older server"),
  gcSettled: z.boolean().optional()
    .describe("gc_settled=: both GCs have no work and removed the same tombstones. Absent on an older server"),
  retiring: z.boolean().describe("retiring=1: a retired origin id whose progress waits until the node has all its frames"),
  ageSeconds: z.number().optional(),
})

const primarySchema = z.object({
  address: z.string(),
  linkStatus: z.string().optional(),
  lastIoSeconds: z.number().optional(),
  syncInProgress: z.boolean(),
})

const nodeSchema = z.object({
  address: z.string(),
  multimaster: z.boolean().describe(
    "false for a plain Valkey (no INFO multimaster section) and for a node with mm_status:disabled that is not a replica of a member",
  ),
  kind: z.enum(["member", "replica"]).optional()
    .describe("member: a node of the mesh; replica: a plain read replica of a member, that applies its frames with the multi-master rules"),
  primary: primarySchema.optional().describe("The primary of a read replica (master_host, master_link_status)"),
  error: z.string().optional(),
  status: z.string().optional().describe("mm_status: the verdict of the server"),
  ready: z.boolean().optional(),
  synced: z.boolean().optional(),
  peersConnected: z.number().optional(),
  peersConfigured: z.number().optional(),
  pendingFrames: z.number().optional(),
  digest: z.string().optional(),
  divergedOrigins: z.number().optional(),
  flowHolding: z.boolean().optional(),
  flowLinkLagMs: z.number().optional(),
  clockSkewUs: z.number().optional(),
  opsEntries: z.number().optional(),
  linkSource: z.enum(["peers", "info"]).optional()
    .describe("peers: links and origins from MULTIMASTER PEERS; info: from the INFO multimaster lines (an older server or a read replica)"),
  links: z.array(linkSchema).optional(),
  origins: z.array(originSchema).optional(),
  configs: z.record(z.string(), z.string()).nullable().optional(),
  configError: z.string().optional(),
  alerts: z.array(alertSchema).optional(),
})

const outputSchema = z.object({
  nodes: z.array(nodeSchema),
  meshAlerts: z.array(alertSchema).describe("Alerts that need several nodes, such as a config that must be equal and differs"),
})

const payloadSchema = z.object({
  connectionId: z.string(),
  clusterId: z.string().optional(),
  fetchedAt: z.number(),
  nodes: z.array(z.object({
    nodeId: z.string(),
    address: z.string(),
    multimaster: z.custom<MultimasterNode>().nullable().optional(),
    configs: z.record(z.string(), z.string()).nullable().optional(),
    configError: z.string().optional(),
    error: z.string().optional(),
  })),
}) satisfies z.ZodType<MultimasterPayload>

const errorSchema = z.object({ error: z.string() })

type Output = z.infer<typeof outputSchema>

const originAddressOf = (node: MultimasterNode, id: string) =>
  node.links.find((l) => l.origin === id)?.address ?? node.autoMeshEntries.find((e) => e.origin === id)?.address

/** The tool output of the last read, with the alerts of the trend of all reads. */
export const toStatus = (reads: MultimasterPayload[]): Output => {
  const trends = new Map<string, MultimasterTrend>()
  for (const read of reads) {
    for (const report of read.nodes) {
      if (report.multimaster) trends.set(report.nodeId, nextTrend(trends.get(report.nodeId), report.multimaster, read.fetchedAt))
    }
  }
  const last = reads[reads.length - 1]
  const nodes = last.nodes.map((report): z.infer<typeof nodeSchema> => {
    const node = report.multimaster
    if (report.error) return { address: report.address, multimaster: false, error: report.error }
    if (!node) return { address: report.address, multimaster: false }
    const cap = Number(report.configs?.["rreplay-pending-max-entries"])
    const plainReplica = node.kind === "replica"
    return {
      address: report.address,
      multimaster: true,
      kind: node.kind,
      ...(plainReplica && node.primary && {
        primary: {
          address: node.primary.address,
          linkStatus: node.primary.linkStatus,
          lastIoSeconds: node.primary.lastIoSeconds,
          syncInProgress: node.primary.syncInProgress,
        },
      }),
      status: node.status,
      ready: node.ready,
      synced: node.synced,
      peersConnected: node.peersConnected,
      peersConfigured: node.peersConfigured,
      pendingFrames: node.pendingFrames,
      digest: node.convergence.digest,
      divergedOrigins: node.convergence.divergedOrigins,
      flowHolding: node.flow.holding,
      flowLinkLagMs: node.flow.linkLagMs,
      clockSkewUs: node.clock.skewUs,
      opsEntries: node.stateSize.opsEntries,
      linkSource: node.linkSource,
      links: node.links.map((link) => ({
        peer: link.address,
        state: link.state,
        ...(link.downSeconds !== undefined && { downSeconds: link.downSeconds }),
        primaryStream: link.primaryStream,
        applyLagMs: link.replayLagMs,
        pendingFrames: link.pendingFrames,
        ...(cap > 0 && { pendingCap: cap }),
        clockOffsetUs: link.clockOffsetUs,
        fullsyncRequired: link.fullsyncRequired,
        repairPending: link.repairPending,
        ...(link.syncInProgress !== undefined && { syncInProgress: link.syncInProgress }),
        unsupported: link.unsupported,
      })),
      origins: node.origins.map((o) => ({
        id: o.id,
        address: originAddressOf(node, o.id),
        direct: o.direct,
        digest: o.digest,
        ...(o.epoch !== undefined && { epoch: o.epoch }),
        ...(o.gcSettled !== undefined && { gcSettled: o.gcSettled }),
        retiring: o.retiring,
        ageSeconds: o.ageSeconds,
      })),
      configs: report.configs ?? null,
      ...(report.configError && { configError: report.configError }),
      alerts: multimasterAlerts(node, report.configs, report.address, trends.get(report.nodeId)),
    }
  })
  const reports = last.nodes.flatMap((r) => (r.multimaster
    ? [{ key: r.nodeId, address: r.address, node: r.multimaster, configs: r.configs }]
    : []))
  return { nodes, meshAlerts: meshAlerts(reports) }
}

const readOnce = async (admin: AdminClient): Promise<MultimasterPayload> => {
  const reply = await admin.request(
    VALKEY.MULTIMASTER.multimasterRequested,
    ({ clusterId }) => ({ connectionId: admin.connectionId, ...(clusterId && { clusterId }) }),
    [VALKEY.MULTIMASTER.multimasterFulfilled, VALKEY.MULTIMASTER.multimasterError],
  )
  if (reply.type === VALKEY.MULTIMASTER.multimasterError) {
    throw new Error(errorSchema.safeParse(reply.payload).data?.error ?? "Valkey Admin could not read the multi-master state")
  }
  return payloadSchema.parse(reply.payload)
}

/** Reads the nodes `READS` times; a plain Valkey is read once. */
export const fetchMultimasterStatus = async (admin: AdminClient, wait: (ms: number) => Promise<unknown> = sleep) => {
  const reads = [await readOnce(admin)]
  if (!reads[0].nodes.some((n) => n.multimaster)) return toStatus(reads)
  while (reads.length < READS) {
    await wait(READ_INTERVAL_MS)
    reads.push(await readOnce(admin))
  }
  return toStatus(reads)
}

// Registers get_multimaster_status on the MCP server.
export const registerMultimasterStatus = (server: McpServer, admin: AdminClient) =>
  server.registerTool(
    "get_multimaster_status",
    {
      title: "Multi-master status (via Valkey Admin)",
      description:
        "Returns the multi-master state of each node of the connection, as on the Valkey Admin Multi-Master page: mm_status " +
        "(the server's verdict), peers, frames that wait for an ACK, each peer link with its apply lag and queue, the origins " +
        "with their digest state, the multi-master configs and the alerts. A plain Valkey returns multimaster: false. " +
        "A plain read replica of a member has kind: replica and its primary. " +
        "The tool reads the nodes 3 times 1 s apart, so an alert on a counter (dropped frames) means that it grew now.",
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async () => toolResult(await fetchMultimasterStatus(admin)),
  )
