import { describe, it } from "node:test"
import assert from "node:assert"
import { RECONNECT_DELAYS_MS, RECONNECT_JITTER, reconnectDelay } from "../constants"

describe("reconnectDelay", () => {
  it("waits 1 s, 2 s, 5 s, then 5 s for each later attempt, without a limit", () => {
    const middle = () => 0.5
    assert.deepStrictEqual([1, 2, 3, 4, 10, 1000].map((n) => reconnectDelay(n, middle)), [1000, 2000, 5000, 5000, 5000, 5000])
  })

  it("adds a jitter of ±20%", () => {
    assert.strictEqual(reconnectDelay(1, () => 0), 1000 * (1 - RECONNECT_JITTER))
    assert.strictEqual(reconnectDelay(3, () => 0.999999), Math.round(5000 * (1 + RECONNECT_JITTER * 0.999998)))
    for (let i = 0; i < 200; i++) {
      const delay = reconnectDelay(4)
      assert.ok(delay >= 4000 && delay <= 6000, `${delay}`)
    }
  })

  it("treats an attempt below 1 as the first", () => {
    assert.strictEqual(reconnectDelay(0, () => 0.5), RECONNECT_DELAYS_MS[0])
  })
})
