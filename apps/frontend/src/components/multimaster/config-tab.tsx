import { Scale } from "lucide-react"
import { MULTIMASTER_CONFIGS } from "@common/src/multimaster.ts"
import { Typography } from "../ui/typography"
import { DataTable, SeverityBadge, Td, Th, Tr } from "./mm-ui"
import { configAgreement } from "./mm-model"
import type { ConnectionReport } from "@/state/valkey-features/multimaster/multimasterSelectors"

const valueText = (value: string | undefined) => (value === undefined ? "—" : value === "" ? "\"\"" : value)

/** The multi-master configs of each node of the mesh, read only. */
export function ConfigTab({ reports, configErrors }: { reports: ConnectionReport[]; configErrors: Record<string, string | undefined> }) {
  return (
    <div className="flex flex-col gap-3">
      <Typography variant="bodySm">
        Read only (<code>CONFIG GET</code> on each open connection). Change a value with Send Command:{" "}
        <code>CONFIG SET &lt;name&gt; &lt;value&gt;</code>.{" "}
        <Scale className="inline" size={12} /> marks a config that must be equal on all nodes.
      </Typography>
      <DataTable
        head={<>
          <Th>Config</Th>
          {reports.map((r) => <Th className="font-mono" key={r.key}>{r.address}</Th>)}
          <Th>Nodes</Th>
        </>}
        label="Multi-master configuration"
      >
        {MULTIMASTER_CONFIGS.map(({ name, description, mustMatch }) => {
          const values = reports.map((r) => r.configs?.[name])
          const agreement = configAgreement(values, mustMatch)
          return (
            <Tr key={name} severity={agreement === "mismatch" ? "warning" : undefined}>
              <Td className="whitespace-normal">
                <div className="font-mono font-medium flex items-center gap-1">
                  {name}
                  {mustMatch && <Scale aria-label="must be equal on all nodes" size={12} />}
                </div>
                <div className="text-xs text-muted-foreground">{description}</div>
              </Td>
              {reports.map((r, i) => (
                <Td className={`font-mono ${agreement === "differs" || agreement === "mismatch" ? "font-semibold" : ""}`} key={r.key}>
                  {r.configs ? valueText(values[i]) : (
                    <span className="text-muted-foreground" title={configErrors[r.key]}>not permitted</span>
                  )}
                </Td>
              ))}
              <Td>
                {agreement === "mismatch" ? <SeverityBadge severity="warning">differs (must be equal)</SeverityBadge>
                  : agreement === "differs" ? <SeverityBadge severity="info">differs</SeverityBadge>
                    : <span className="text-muted-foreground">{agreement === "equal" ? "equal" : "—"}</span>}
              </Td>
            </Tr>
          )
        })}
      </DataTable>
    </div>
  )
}
