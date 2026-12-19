import { Copy } from "lucide-react"
import { useSelector } from "react-redux"
import type { RootState } from "@/store"
import { selectSameNodeConnections } from "@/state/valkey-features/multimaster/multimasterSelectors"

/**
 * A badge on a connection that reads the same node as another connection
 * (same origin id, same run id, or a common address form): "Same node as mm3".
 * Its title says to delete one of them. Nothing when the node is unique.
 */
export function SameNodeBadge({ connectionId }: { connectionId: string }) {
  const others = useSelector(selectSameNodeConnections(connectionId))
  const names = useSelector((state: RootState) => others.map((id) => {
    const details = state.valkeyConnection.connections[id]?.connectionDetails
    return details?.alias || (details ? `${details.host}:${details.port}` : id)
  }))
  if (names.length === 0) return null
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-full bg-amber-100 dark:bg-amber-900/30
        text-amber-800 dark:text-amber-400"
      data-testid="same-node-badge"
      title={`This connection and ${names.join(", ")} read one node (the same origin id, run id or address). `
        + "Delete one of them with its delete button."}
    >
      <Copy size={12} />
      Same node as {names.join(", ")}
    </span>
  )
}
