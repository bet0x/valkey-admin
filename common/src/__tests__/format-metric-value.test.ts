import { describe, it } from "node:test"
import assert from "node:assert"
import { formatMetricValue } from "../format-metric-value"

describe("formatMetricValue", () => {
  it("formats the INFO text of the memory and uptime metrics of the dashboard", () => {
    assert.strictEqual(formatMetricValue("used_memory", "1048576", "bytes"), "1 MB")
    assert.strictEqual(formatMetricValue("total_net_input_bytes", "2048", "mixed"), "2 KB")
    assert.strictEqual(formatMetricValue("uptime_in_seconds", "3661", "mixed"), "1h 1m 1s")
    assert.strictEqual(formatMetricValue("connected_clients", "7", "number"), "7")
    assert.strictEqual(formatMetricValue("used_memory", null, "bytes"), "N/A")
  })
})
