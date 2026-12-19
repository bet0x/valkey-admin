import { useSelector } from "react-redux"
import { statusSeverity, worseSeverity } from "@common/src/multimaster.ts"
import { StatusBadge } from "./mm-ui"
import type { RootState } from "@/store"
import { reportsOf, selectIsMultimaster, selectMultimasterEntry } from "@/state/valkey-features/multimaster/multimasterSelectors"

/** `MM <status>` next to the status of an open multi-master connection: the worst `mm_status` of its nodes. Nothing for a plain Valkey. */
export function MultimasterBadge({ connectionId }: { connectionId: string }) {
  const isMultimaster = useSelector((state: RootState) => selectIsMultimaster(connectionId)(state))
  const entry = useSelector((state: RootState) => selectMultimasterEntry(connectionId)(state))
  if (!isMultimaster) return null
  const status = reportsOf(connectionId, entry)
    .map((r) => r.node.status)
    .reduce((worst, s) => (worseSeverity(statusSeverity(worst), statusSeverity(s)) === statusSeverity(worst) ? worst : s))
  return <StatusBadge prefix="MM" status={status} />
}
