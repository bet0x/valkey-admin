import { fromEvent, merge, of, timer } from "rxjs"
import { distinctUntilChanged, ignoreElements, map, switchMap, tap } from "rxjs/operators"
import {
  CONNECTED, MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS, MULTIMASTER_LIVE_POLL_INTERVAL_MS, MULTIMASTER_POLL_INTERVAL_MS, VALKEY
} from "@common/src/constants.ts"
import { action$, select, selectMany } from "../middleware/rxjsMiddleware/rxjsMiddleware.ts"
import { clusterConnectFulfilled, deleteConnection, standaloneConnectFulfilled } from "../valkey-features/connection/connectionSlice"
import {
  IDENTITIES_KEY,
  multimasterFulfilled,
  multimasterHistoryRequested,
  multimasterPageClosed,
  multimasterPageOpened,
  multimasterRequested,
  type MultimasterState
} from "../valkey-features/multimaster/multimasterSlice"
import { isMultimasterEntry } from "../valkey-features/multimaster/multimasterSelectors"
import { getSocket } from "./wsEpics"
import type { PayloadAction, Store } from "@reduxjs/toolkit"

/** Send the multi-master requests to the server. */
export const multimasterRequestEpic = () =>
  merge(action$.pipe(select(multimasterRequested)), action$.pipe(select(multimasterHistoryRequested))).pipe(
    tap((action) => {
      try {
        getSocket().next(action as unknown as PayloadAction)
      } catch (error) {
        console.error("[multimasterRequestEpic] Error sending action:", error)
      }
    }),
    ignoreElements(),
  )

/** Read the multi-master state of each connection when it connects, so the sidebar knows whether to show the page. */
export const multimasterOnConnectEpic = (store: Store) =>
  action$.pipe(
    selectMany(standaloneConnectFulfilled, clusterConnectFulfilled),
    tap(({ payload: { connectionId } }) => {
      const clusterId = store.getState()[VALKEY.CONNECTION.name].connections[connectionId]?.connectionDetails?.clusterId
      store.dispatch(multimasterRequested({ connectionId, ...(clusterId && { clusterId }) }))
    }),
    ignoreElements(),
  )

const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden"

/** The poll interval: every second while a Multi-Master page is open and visible (the live traffic), else slower. */
const pollInterval = (store: Store) => {
  const open = ((store.getState()[VALKEY.MULTIMASTER.name] as MultimasterState).openPages ?? 0) > 0
  if (!open) return MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS
  return pageHidden() ? MULTIMASTER_POLL_INTERVAL_MS : MULTIMASTER_LIVE_POLL_INTERVAL_MS
}

/**
 * Poll every open multi-master connection: every second while a Multi-Master
 * page is open and the tab is visible, every 5 s while the tab is hidden, and
 * every 30 s in the background. A connection that is not multi-master is read
 * only when it connects and when its Multi-Master page opens.
 */
export const multimasterPollingEpic = (store: Store) =>
  merge(
    of(null),
    action$.pipe(selectMany(multimasterPageOpened, multimasterPageClosed)),
    typeof document === "undefined" ? of(null) : fromEvent(document, "visibilitychange"),
  ).pipe(
    map(() => pollInterval(store)),
    distinctUntilChanged(),
    switchMap((every) => timer(every, every)),
    tap(() => {
      const state = store.getState()
      const entries = (state[VALKEY.MULTIMASTER.name] as MultimasterState).connections
      const connections = state[VALKEY.CONNECTION.name].connections
      for (const [connectionId, entry] of Object.entries(entries)) {
        const connection = connections[connectionId]
        if (connection?.status !== CONNECTED || !isMultimasterEntry(entry)) continue
        const clusterId = connection.connectionDetails?.clusterId
        store.dispatch(multimasterRequested({ connectionId, ...(clusterId && { clusterId }) }))
      }
    }),
    ignoreElements(),
  )

/** Keep the node identities of the connections in local storage when they change. */
export const multimasterIdentitiesEpic = (store: Store) => {
  let saved = ""
  return action$.pipe(
    selectMany(multimasterFulfilled, deleteConnection),
    tap(() => {
      const text = JSON.stringify((store.getState()[VALKEY.MULTIMASTER.name] as MultimasterState).identities ?? {})
      if (text === saved) return
      saved = text
      try {
        localStorage.setItem(IDENTITIES_KEY, text)
      } catch (error) {
        console.error("[multimasterIdentitiesEpic] Cannot save the node identities:", error)
      }
    }),
    ignoreElements(),
  )
}

export const multimasterEpics = (store: Store) => merge(
  multimasterIdentitiesEpic(store),
  multimasterRequestEpic(),
  multimasterOnConnectEpic(store),
  multimasterPollingEpic(store),
)
