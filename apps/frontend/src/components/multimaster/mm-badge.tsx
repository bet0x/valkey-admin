import { useSelector } from "react-redux"
import { statusSeverity, worseSeverity } from "@common/src/multimaster.ts"
import { SeverityBadge, StatusBadge } from "./mm-ui"
import type { RootState } from "@/store"
import {
  reportsOf, selectIsMultimaster, selectMultimasterEntry, selectMultimasterKind
} from "@/state/valkey-features/multimaster/multimasterSelectors"

/**
 * `MM <status>` next to the status of an open multi-master connection: the
 * worst `mm_status` of its members. `MM replica` for a read replica of a
 * member. Nothing for a plain Valkey.
 */
export function MultimasterBadge({ connectionId }: { connectionId: string }) {
  const isMultimaster = useSelector((state: RootState) => selectIsMultimaster(connectionId)(state))
  const kind = useSelector((state: RootState) => selectMultimasterKind(connectionId)(state))
  const entry = useSelector((state: RootState) => selectMultimasterEntry(connectionId)(state))
  if (!isMultimaster) return null
  if (kind === "replica") {
    return (
      <span title="A plain read replica of a multi-master node">
        <SeverityBadge severity="info">MM replica</SeverityBadge>
      </span>
    )
  }
  const status = reportsOf(connectionId, entry)
    .filter((r) => r.node.kind === "member")
    .map((r) => r.node.status)
    .reduce((worst, s) => (worseSeverity(statusSeverity(worst), statusSeverity(s)) === statusSeverity(worst) ? worst : s))
  return <StatusBadge prefix="MM" status={status} />
}
