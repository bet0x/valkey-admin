import { Copy, Info, Scale } from "lucide-react"
import { toast } from "sonner"
import { MULTIMASTER_CONFIGS, hasNoRdbBase, type MultimasterConfigSpec } from "@common/src/multimaster.ts"
import { Button } from "../ui/button"
import { Typography } from "../ui/typography"
import { DataTable, SeverityBadge, Td, Th, Tr } from "./mm-ui"
import { configCell, configVerdict, shortOrigin, type ConfigVerdict } from "./mm-model"
import type { ConnectionReport } from "@/state/valkey-features/multimaster/multimasterSelectors"
import { cn } from "@/lib/utils"

const ORIGIN_ID = "multi-master-origin-id"

/** Copy a text to the clipboard, with a toast. */
const copy = (text: string) => {
  navigator.clipboard?.writeText(text).then(
    () => toast.success("Origin id copied"),
    () => toast.error("Cannot copy to the clipboard"),
  )
}

/**
 * The origin id of one node: the effective id (`mm_origin_id`) in short form
 * with a copy button, and its source: the config, or an id that the node made
 * and keeps. A hint when the node keeps no RDB base and the config is not set.
 */
function OriginIdCell({ report }: { report: ConnectionReport }) {
  const configured = report.configs?.[ORIGIN_ID]
  const effective = report.node.originId
  const noBase = configured === "" && hasNoRdbBase(report.configs) === true
  return (
    <div className="flex flex-col gap-0.5 whitespace-normal">
      <span className="flex items-center gap-1">
        <span title={effective}>{shortOrigin(effective)}</span>
        {effective && (
          <Button
            aria-label={`Copy the origin id of ${report.address}`}
            className="h-5 w-5 p-0"
            onClick={() => copy(effective)}
            size="sm"
            title="Copy the full origin id"
            variant="ghost"
          >
            <Copy size={11} />
          </Button>
        )}
      </span>
      <span className="font-sans text-xs text-muted-foreground" data-testid="origin-source">
        {configured === undefined ? "source unknown"
          : configured !== "" ? "set in config"
            : "generated (kept in mm-node.local and the RDB or AOF base)"}
      </span>
      {noBase && (
        <span className="flex gap-1 font-sans text-xs text-sky-700 dark:text-sky-400" data-testid="origin-hint">
          <Info className="shrink-0 mt-0.5" size={11} />
          This node keeps no RDB base (no RDB saves, and no AOF with an RDB preamble): a restart can give it a new
          origin id. Set multi-master-origin-id to keep it.
        </span>
      )}
    </div>
  )
}

/** The value of a config on one node. */
function ValueCell({ spec, report, verdict }: { spec: MultimasterConfigSpec; report: ConnectionReport; verdict: ConfigVerdict }) {
  if (spec.name === ORIGIN_ID) return <OriginIdCell report={report} />
  const cell = configCell(spec, report)
  const loud = (verdict === "differs" || verdict === "mismatch") && cell.applies !== false
  return (
    <span className={cn(cell.inactive && "text-muted-foreground", loud && "font-semibold")} title={cell.note}>{cell.text}</span>
  )
}

/** The Nodes column: the verdict over the nodes. */
function Verdict({ verdict }: { verdict: ConfigVerdict }) {
  if (verdict === "duplicate") return <SeverityBadge severity="critical">same id on two nodes</SeverityBadge>
  if (verdict === "mismatch") return <SeverityBadge severity="warning">differs (must be equal)</SeverityBadge>
  if (verdict === "differs") return <SeverityBadge severity="info">differs</SeverityBadge>
  return <span className="text-muted-foreground">{verdict === "equal" ? "equal" : verdict === "per-node" ? "per node" : "—"}</span>
}

/**
 * The multi-master configs of each node of the mesh, read only. A config that
 * must be the same on all nodes gets a warning when it differs; a config of
 * each node (origin id, key owner, peers) is not compared.
 */
export function ConfigTab({ reports, configErrors }: { reports: ConnectionReport[]; configErrors: Record<string, string | undefined> }) {
  return (
    <div className="flex flex-col gap-3">
      <Typography variant="bodySm">
        Read only (<code>CONFIG GET</code> on each open connection). Change a value with Send Command:{" "}
        <code>CONFIG SET &lt;name&gt; &lt;value&gt;</code>.{" "}
        <Scale className="inline" size={12} /> marks a config that must be the same on all nodes. A <em>per node</em> config
        has its own value on each node and is not compared. A grey value is off or has no effect on that node.
      </Typography>
      <DataTable
        head={<>
          <Th>Config</Th>
          {reports.map((r) => <Th className="font-mono" key={r.key}>{r.address}</Th>)}
          <Th>Nodes</Th>
        </>}
        label="Multi-master configuration"
      >
        {MULTIMASTER_CONFIGS.map((spec) => {
          const verdict = configVerdict(spec, reports)
          return (
            <Tr
              key={spec.name}
              severity={verdict === "duplicate" ? "critical" : verdict === "mismatch" ? "warning" : undefined}
            >
              <Td className="whitespace-normal">
                <div className="font-mono font-medium flex items-center gap-1">
                  {spec.name}
                  {spec.scope === "same" && <Scale aria-label="must be the same on all nodes" size={12} />}
                </div>
                <div className="text-xs text-muted-foreground">{spec.description}</div>
              </Td>
              {reports.map((r) => (
                <Td className="font-mono" key={r.key}>
                  {r.configs ? <ValueCell report={r} spec={spec} verdict={verdict} /> : (
                    <span className="text-muted-foreground" title={configErrors[r.key]}>not permitted</span>
                  )}
                </Td>
              ))}
              <Td><Verdict verdict={verdict} /></Td>
            </Tr>
          )
        })}
      </DataTable>
    </div>
  )
}
