/** The reconnect state of a connection, as `ConnectionState.reconnect` keeps it. */
export interface ReconnectInfo {
  isRetrying: boolean
  currentAttempt: number
  nextRetryAt?: number
}

/** `reconnecting (attempt 3, next in 4 s)`, or `reconnecting (attempt 3, now)` when the next attempt is due. */
export const reconnectText = (reconnect: ReconnectInfo | undefined, now: number): string => {
  if (!reconnect?.isRetrying) return "reconnecting"
  const seconds = reconnect.nextRetryAt === undefined ? undefined : Math.ceil((reconnect.nextRetryAt - now) / 1000)
  const next = seconds === undefined ? "" : seconds > 0 ? `, next in ${seconds} s` : ", now"
  return `reconnecting (attempt ${reconnect.currentAttempt}${next})`
}
