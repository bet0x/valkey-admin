import { readFileSync } from "node:fs"
import path from "node:path"
import { parseMultimasterInfo, type MultimasterNodeReport, type MultimasterPayload } from "@common/src/multimaster.ts"

/** Real INFO replies of a 3-node mesh (127.0.0.1:7891-7893) and of Valkey 9.2.2, shared with valkey-common. */
const FIXTURES = path.resolve(__dirname, "../../../../../common/src/__tests__/fixtures/multimaster")

export const fixtureText = (name: string) => readFileSync(path.join(FIXTURES, `${name}.info.txt`), "utf8")

export const connIdOf = (port: number) => `127-0-0-1-${port}-db0`

/** The node report of one fixture, as the server sends it. */
export const nodeReport = (name: string, port: number, configs: Record<string, string> | null = {}): MultimasterNodeReport => {
  const node = parseMultimasterInfo(fixtureText(name))
  return {
    nodeId: `127-0-0-1-${port}`,
    address: `127.0.0.1:${port}`,
    multimaster: node ?? null,
    ...(node && { configs }),
  }
}

/** The `multimasterFulfilled` payload of a standalone connection to one fixture. */
export const payloadOf = (name: string, port: number, configs?: Record<string, string> | null, fetchedAt = 1_000): MultimasterPayload => ({
  connectionId: connIdOf(port),
  nodes: [nodeReport(name, port, configs)],
  fetchedAt,
})

/** The compose demo: mm1 mm2 mm3 (members), plain (Valkey 9) and replica (a plain replica of mm1), connected by service name. */
export const DEMO_NODES = ["mm1", "mm2", "mm3", "plain", "replica"] as const
export type DemoNode = (typeof DEMO_NODES)[number]
const DEMO_IP: Record<DemoNode, string> = {
  mm1: "10.79.20.11", mm2: "10.79.20.12", mm3: "10.79.20.13", plain: "10.79.20.14", replica: "10.79.20.15",
}

export const demoConnId = (name: DemoNode) => `${name}-6379-db0`

/** The `multimasterFulfilled` payload of the connection to a demo node, with the IP of its service name as an alias. */
export const demoPayload = (name: DemoNode, configs: Record<string, string> = {}, fetchedAt = 1_000): MultimasterPayload => {
  const node = parseMultimasterInfo(fixtureText(`demo-${name}`))
  return {
    connectionId: demoConnId(name),
    fetchedAt,
    nodes: [{
      nodeId: `${name}-6379`,
      address: `${name}:6379`,
      aliases: [`${DEMO_IP[name]}:6379`],
      multimaster: node ?? null,
      ...(node && { configs }),
    }],
  }
}

/**
 * A later read of a demo node: `seconds` later, with each peer link
 * `framesPerSec` frames further, each replica `bytesPerSec` bytes further,
 * and `opsPerSec` ops per second.
 */
export const demoLaterPayload = (
  name: DemoNode, seconds: number, { framesPerSec = 5000, bytesPerSec = 1_000_000, opsPerSec = 40_000 } = {},
  configs: Record<string, string> = {},
): MultimasterPayload => {
  const payload = demoPayload(name, configs, 1_000 + seconds * 1_000)
  const node = payload.nodes[0].multimaster
  if (!node) return payload
  node.opsPerSec = opsPerSec
  node.links = node.links.map((l) => ({ ...l, txFrames: (l.txFrames ?? 0) + framesPerSec * seconds }))
  node.replicas = node.replicas.map((r) => ({ ...r, offset: (r.offset ?? 0) + bytesPerSec * seconds }))
  if (node.primary) node.primary = { ...node.primary, replicaOffset: (node.primary.replicaOffset ?? 0) + bytesPerSec * seconds }
  return payload
}
