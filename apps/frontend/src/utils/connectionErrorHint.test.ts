import { describe, expect, it } from "vitest"
import { withConnectionHint } from "./connectionErrorHint"

describe("withConnectionHint", () => {
  const sslError = "Connection error: SSL routines:ssl3_get_record:wrong version number"

  it("says that the server may not use TLS for a TLS connect that gets wrong version number", () => {
    expect(withConnectionHint(sslError, { tls: true })).toBe(`${sslError} The server may not use TLS: clear Use TLS and connect again.`)
  })

  it("keeps other errors, and the error of a connect without TLS, as they are", () => {
    expect(withConnectionHint(sslError, { tls: false })).toBe(sslError)
    expect(withConnectionHint("Connection refused", { tls: true })).toBe("Connection refused")
  })
})
