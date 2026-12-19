import * as React from "react"
import { CircleDotIcon, AlertCircleIcon, CircleSmallIcon, RefreshCwIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { useNow } from "@/hooks/use-now"
import { reconnectText, type ReconnectInfo } from "@/utils/reconnect-text"

interface ConnectionStatusBadgeProps extends React.ComponentProps<"span"> {
  status: "connected" | "error" | "disconnected" | "reconnecting"
  /** The reconnect state, for `reconnecting`: the attempt and the time to the next one. */
  reconnect?: ReconnectInfo
}

const statusConfig = {
  connected: {
    icon: CircleDotIcon,
    label: "Connected",
    className: "bg-teal-100 dark:bg-teal-900/30 text-teal-700 dark:text-teal-400",
  },
  error: {
    icon: AlertCircleIcon,
    label: "Error",
    className: "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400",
  },
  disconnected: {
    icon: CircleSmallIcon,
    label: "Not Connected",
    className: "bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400",
  },
  reconnecting: {
    icon: RefreshCwIcon,
    label: "Reconnecting",
    className: "bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-400",
  },
}

/** The state of a connection; while it reconnects, the attempt and a countdown to the next one. */
function ConnectionStatusBadge({ status, reconnect, className, ...props }: ConnectionStatusBadgeProps) {
  const config = statusConfig[status]
  const Icon = config.icon
  const now = useNow(1000, status === "reconnecting")
  const label = status === "reconnecting" ? reconnectText(reconnect, now).replace(/^r/, "R") : config.label

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-full",
        config.className,
        className,
      )}
      {...props}
    >
      <Icon size={12} />
      {label}
    </span>
  )
}

export { ConnectionStatusBadge }
