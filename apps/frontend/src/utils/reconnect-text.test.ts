import { describe, expect, it } from "vitest"
import { reconnectText } from "./reconnect-text"

describe("reconnectText", () => {
  it("gives the attempt and the seconds to the next one", () => {
    expect(reconnectText({ isRetrying: true, currentAttempt: 3, nextRetryAt: 10_000 }, 6_100)).toBe("reconnecting (attempt 3, next in 4 s)")
    expect(reconnectText({ isRetrying: true, currentAttempt: 4, nextRetryAt: 10_000 }, 10_500)).toBe("reconnecting (attempt 4, now)")
    expect(reconnectText({ isRetrying: true, currentAttempt: 1 }, 0)).toBe("reconnecting (attempt 1)")
    expect(reconnectText(undefined, 0)).toBe("reconnecting")
  })
})
