import * as R from "ramda"
import { MULTIMASTER_HISTORY_METRICS } from "valkey-common"
import { finalizeDownsample } from "./memory-metrics.js"

const allowed = new Set(MULTIMASTER_HISTORY_METRICS)

const seed = () => Object.fromEntries(MULTIMASTER_HISTORY_METRICS.map((metric) => [metric, { series: [] }]))

const filterFn = ({ since, until } = {}) => ({ metric, ts }) =>
  allowed.has(metric)
  && (R.isNil(since) || Number(ts) >= Number(since))
  && (R.isNil(until) || Number(ts) <= Number(until))

const reducer = (acc, { ts, metric, value }) => {
  acc[metric].series.push({ timestamp: Number(ts), value: Number(value) })
  return acc
}

/**
 * The multi-master series of one node: one series for each metric of
 * `MULTIMASTER_HISTORY_METRICS`, downsampled to `maxPoints` with the min and
 * the max of each bucket, so a short lag peak stays in the chart.
 */
const multimasterFold = ({ maxPoints, since, until } = {}) => ({
  seed: seed(),
  filterFn: filterFn({ since, until }),
  reducer,
  finalize: R.isNil(maxPoints) ? R.identity : finalizeDownsample({ maxPoints }),
})

export default multimasterFold
