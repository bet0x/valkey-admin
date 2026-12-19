import { AlertCircle, AlertTriangle, Info } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "../ui/alert"
import { Typography } from "../ui/typography"
import { ALERT_INFO } from "./mm-model"
import type { MultimasterAlert } from "@common/src/multimaster.ts"

const VARIANT = { critical: "destructive", warning: "warning", info: "default" } as const
const ICON = { critical: AlertCircle, warning: AlertTriangle, info: Info } as const

/** The alerts of a mesh, most severe first. */
export function AlertList({ alerts }: { alerts: MultimasterAlert[] }) {
  if (alerts.length === 0) {
    return (
      <Alert variant="success">
        <AlertDescription>No alert: every node that the open connections read is healthy.</AlertDescription>
      </Alert>
    )
  }
  return (
    <ul aria-label="Multi-master alerts" className="flex flex-col gap-2">
      {alerts.map((alert, i) => {
        const Icon = ICON[alert.severity]
        const info = ALERT_INFO[alert.code]
        return (
          <li data-code={alert.code} data-severity={alert.severity} key={`${alert.code}-${alert.node ?? ""}-${alert.peer ?? ""}-${i}`}>
            <Alert variant={VARIANT[alert.severity]}>
              <Icon className="h-4 w-4" />
              <AlertTitle>{info.title}</AlertTitle>
              <AlertDescription>
                {alert.message}
                <Typography as="span" className="block mt-1 font-mono opacity-80" variant="bodyXs">
                  {[alert.node, alert.code, `field ${info.field}`].filter(Boolean).join(" · ")}
                </Typography>
              </AlertDescription>
            </Alert>
          </li>
        )
      })}
    </ul>
  )
}
