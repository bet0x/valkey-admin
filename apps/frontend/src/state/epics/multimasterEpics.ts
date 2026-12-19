import { merge, of, timer } from "rxjs"
import { distinctUntilChanged, ignoreElements, map, switchMap, tap } from "rxjs/operators"
import { CONNECTED, MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS, MULTIMASTER_POLL_INTERVAL_MS, VALKEY } from "@common/src/constants.ts"
import { action$, select, selectMany } from "../middleware/rxjsMiddleware/rxjsMiddleware.ts"
import { clusterConnectFulfilled, standaloneConnectFulfilled } from "../valkey-features/connection/connectionSlice"
import {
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

/**
 * Poll every open multi-master connection: fast while a Multi-Master page is
 * open, slow in the background. A connection that is not multi-master is read
 * only when it connects and when its Multi-Master page opens.
 */
export const multimasterPollingEpic = (store: Store) =>
  merge(of(null), action$.pipe(selectMany(multimasterPageOpened, multimasterPageClosed))).pipe(
    map(() => ((store.getState()[VALKEY.MULTIMASTER.name] as MultimasterState).openPages ?? 0) > 0),
    distinctUntilChanged(),
    switchMap((open) => {
      const every = open ? MULTIMASTER_POLL_INTERVAL_MS : MULTIMASTER_BACKGROUND_POLL_INTERVAL_MS
      return timer(every, every)
    }),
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

export const multimasterEpics = (store: Store) => merge(
  multimasterRequestEpic(),
  multimasterOnConnectEpic(store),
  multimasterPollingEpic(store),
)
