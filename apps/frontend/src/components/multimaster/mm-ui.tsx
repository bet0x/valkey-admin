import { statusSeverity, type MultimasterSeverity } from "@common/src/multimaster.ts"
import { Badge } from "../ui/badge"
import { TooltipIcon } from "../ui/tooltip-icon"
import { fmtNumber } from "./mm-model"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

const SEVERITY_VARIANT = {
  ok: "success",
  info: "secondary",
  warning: "warning",
  critical: "destructive",
} as const

/** A small badge coloured by a severity. */
export function SeverityBadge({ severity, children, className }: { severity: MultimasterSeverity; children: ReactNode; className?: string }) {
  return (
    <Badge className={cn("px-2 py-0.5 text-xs whitespace-nowrap", className)} variant={SEVERITY_VARIANT[severity]}>
      {children}
    </Badge>
  )
}

/** The `mm_status` of a node, coloured by its severity. */
export function StatusBadge({ status, prefix, className }: { status: string; prefix?: string; className?: string }) {
  return (
    <SeverityBadge className={className} severity={statusSeverity(status)}>
      {prefix ? `${prefix} ${status}` : status}
    </SeverityBadge>
  )
}

/** A yes / no badge. `good` says which answer is the healthy one; with none, both are neutral. */
export function YesNo({ value, good }: { value: boolean; good?: boolean }) {
  const severity: MultimasterSeverity = good === undefined ? "info" : value === good ? "ok" : "warning"
  return <SeverityBadge severity={severity}>{value ? "yes" : "no"}</SeverityBadge>
}

const SEVERITY_DOT = {
  ok: "",
  info: "bg-muted-foreground",
  warning: "bg-yellow-500",
  critical: "bg-destructive",
} as const

/** The status dot of the sidebar item: none for `ok`. */
export function SeverityDot({ severity, className }: { severity: MultimasterSeverity | undefined; className?: string }) {
  if (!severity || severity === "ok") return null
  return (
    <span
      aria-label={`Multi-master ${severity}`}
      className={cn("absolute size-2.5 rounded-full ring-2 ring-white dark:ring-tw-dark-primary", SEVERITY_DOT[severity], className)}
      data-severity={severity}
      role="status"
    />
  )
}

/** A table with a header row, in the style of the app tables. */
export function DataTable({ head, children, className, label }: { head: ReactNode; children: ReactNode; className?: string; label: string }) {
  return (
    <div className={cn("border border-input rounded-md shadow-xs overflow-x-auto", className)}>
      <table aria-label={label} className="w-full text-sm">
        <thead className="border-b-2 dark:border-tw-dark-border text-left">
          <tr>{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function Th({ children, className, tooltip }: { children?: ReactNode; className?: string; tooltip?: string }) {
  return (
    <th className={cn("px-3 py-2 font-semibold whitespace-nowrap", className)} scope="col">
      <span className="inline-flex items-center gap-1">
        {children}
        {tooltip && <TooltipIcon description={tooltip} size={12} />}
      </span>
    </th>
  )
}

export function Td({ children, className, colSpan }: { children?: ReactNode; className?: string; colSpan?: number }) {
  return <td className={cn("px-3 py-2 whitespace-nowrap", className)} colSpan={colSpan}>{children}</td>
}

/** A row of a table, tinted by a severity. */
export function Tr({ children, severity }: { children: ReactNode; severity?: MultimasterSeverity }) {
  return (
    <tr className={cn(
      "border-b last:border-b-0 border-input",
      severity === "critical" && "bg-destructive/10",
      severity === "warning" && "bg-yellow-50 dark:bg-yellow-500/10",
    )}>
      {children}
    </tr>
  )
}

/** A label and a value of a panel, with an optional description. */
export function Field({ label, value, tooltip, tone }: { label: string; value: ReactNode; tooltip?: string; tone?: MultimasterSeverity }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1 text-sm">
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        {label}
        {tooltip && <TooltipIcon description={tooltip} size={12} />}
      </span>
      <span className={cn(
        "font-medium tabular-nums text-right",
        tone === "warning" && "text-yellow-700 dark:text-yellow-400",
        tone === "critical" && "text-destructive",
      )}>
        {value}
      </span>
    </div>
  )
}

/** A bar of `value` out of `max`, with its numbers. */
export function Meter({ label, value, max, format = fmtNumber, tooltip }: {
  label: string; value?: number; max?: number; format?: (n: number) => string; tooltip?: string
}) {
  const share = value !== undefined && max ? Math.min(1, value / max) : 0
  const tone = share > 0.8 ? "bg-destructive" : share > 0.5 ? "bg-yellow-500" : "bg-primary"
  return (
    <div className="py-1">
      <div className="flex justify-between text-sm">
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          {label}
          {tooltip && <TooltipIcon description={tooltip} size={12} />}
        </span>
        <span className="font-mono text-xs tabular-nums">
          {value === undefined ? "—" : format(value)}{max ? ` of ${format(max)}` : ""}
        </span>
      </div>
      <div className="mt-1 h-1.5 rounded bg-muted">
        <div className={cn("h-1.5 rounded", tone)} style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
    </div>
  )
}

/** A titled panel of the Health tab. */
export function MmPanel({ title, icon, aside, children }: { title: string; icon?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="p-4 border border-input rounded-md shadow-xs bg-white dark:bg-input/30">
      <header className="flex items-center justify-between mb-2">
        <h3 className="flex items-center gap-2 font-semibold text-sm">{icon}{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  )
}
