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
