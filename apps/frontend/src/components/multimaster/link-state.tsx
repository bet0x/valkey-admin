import { useSelector } from "react-redux"
import type { LinkState } from "@/state/valkey-features/multimaster/multimasterSelectors"
import type { RootState } from "@/store"
import { useNow } from "@/hooks/use-now"
import { reconnectText } from "@/utils/reconnect-text"
import { cn } from "@/lib/utils"

/** `12 s`, `4 min`, `2 h`: how long ago `since` was. */
const agoText = (since: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - since) / 1000))
  if (seconds < 60) return `${seconds} s`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  return `${Math.round(seconds / 3600)} h`
}

/**
 * The state of the link of Valkey Admin to a node that does not answer:
 * `reconnecting (attempt 3, next in 4 s)` with a live countdown,
 * `unreachable`, or `closed`; with the age of the last good read when known.
 */
export function LinkStateText({ connectionId, state, since, className }: {
  connectionId?: string; state: LinkState | "unreachable"; since?: number; className?: string
}) {
  const reconnect = useSelector((s: RootState) => (connectionId ? s.valkeyConnection.connections[connectionId]?.reconnect : undefined))
  const now = useNow(1000, state === "reconnecting" || since !== undefined)
  const text = state === "reconnecting" ? reconnectText(reconnect, now) : state === "closed" ? "connection closed" : "unreachable"
  return (
    <span
      className={cn("text-xs", state === "closed" ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400", className)}
      data-link-state={state}
      role="status"
    >
      {text}
      {since !== undefined && <span className="block text-[10px] text-muted-foreground">last read {agoText(since, now)} ago</span>}
    </span>
  )
}
