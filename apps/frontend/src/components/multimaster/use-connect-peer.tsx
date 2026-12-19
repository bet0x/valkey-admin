import { useEffect, useState } from "react"
import { useSelector } from "react-redux"
import { toast } from "sonner"
import * as R from "ramda"
import { buildConnectionId, normalizeEndpoint } from "@common/src/connection-id.ts"
import { CONNECTED, ERROR } from "@common/src/constants.ts"
import ConnectionForm from "../ui/connection-form"
import { splitAddress } from "./mm-model"
import { useAppDispatch } from "@/hooks/hooks"
import { connectPending, type ConnectionDetails } from "@/state/valkey-features/connection/connectionSlice"
import { selectConnections, selectIsAtConnectionLimit } from "@/state/valkey-features/connection/connectionSelectors"
import { connectionForAddress, selectIdentities } from "@/state/valkey-features/multimaster/multimasterSelectors"

/** The fields that belong to one node, not to the credentials. */
const NODE_FIELDS = ["clusterId", "role", "alias", "keyEvictionPolicy", "jsonModuleAvailable", "databasesCount"] as const

type Pending = { peerId: string; details: ConnectionDetails }
type FormState = { details: Partial<ConnectionDetails>; reason: string }

/**
 * Connect to a peer of the mesh with the credentials of the current
 * connection (user, password, auth type, TLS, database). When that connect
 * fails, or when the password of the current connection is not in memory (a
 * browser does not keep it), the Add Connection form opens with the peer and
 * these settings filled in, so the user enters what is missing.
 *
 * A connection to the same node that exists already (the one the mesh gives,
 * one with the peer address, or one whose node identity has this address) is
 * opened again with its own settings: no second connection to one node.
 */
export function useConnectPeer(connectionId: string) {
  const dispatch = useAppDispatch()
  const connections = useSelector(selectConnections)
  const atLimit = useSelector(selectIsAtConnectionLimit)
  const identities = useSelector(selectIdentities)
  const [pending, setPending] = useState<Pending | undefined>()
  const [form, setForm] = useState<FormState | undefined>()
  const current = connections[connectionId]

  const detailsFor = (address: string): Pending | undefined => {
    const parts = splitAddress(address)
    if (!current || !parts) return undefined
    const { host, port } = normalizeEndpoint(parts.host, parts.port)
    const peerId = buildConnectionId(host, port, current.connectionDetails.db)
    const shared = R.omit(NODE_FIELDS, current.connectionDetails)
    return {
      peerId,
      details: { ...shared, host, port: String(port), alias: connections[peerId]?.connectionDetails.alias ?? "", endpointType: "node" },
    }
  }

  const prefilled = (details: ConnectionDetails): Partial<ConnectionDetails> => R.omit(["password"], details)

  const reopen = (existingId: string, address: string) => {
    const existing = connections[existingId]
    const name = existing.connectionDetails.alias || `${existing.connectionDetails.host}:${existing.connectionDetails.port}`
    if (existing.status === CONNECTED) {
      toast.info(`${address} is the node of the connection ${name}, which is open.`)
      return
    }
    const { password, authType } = existing.connectionDetails
    if ((authType ?? "password") === "password" && R.isNil(password)) {
      setForm({
        details: prefilled(existing.connectionDetails),
        reason: `Open the connection ${name} to the peer ${address} again. This browser does not keep its password: enter it.`,
      })
      return
    }
    dispatch(connectPending({
      connectionId: existingId,
      connectionDetails: existing.connectionDetails,
      preservedHistory: existing.connectionHistory,
    }))
    setPending({ peerId: existingId, details: existing.connectionDetails })
    toast.info(`Opening the connection ${name} to ${address} again.`)
  }

  const connect = (address: string, connectionIdOfPeer?: string) => {
    const existingId = [connectionIdOfPeer, connectionForAddress(address, connections, identities)]
      .find((id): id is string => id !== undefined && connections[id] !== undefined)
    if (existingId) {
      reopen(existingId, address)
      return
    }
    if (atLimit) {
      toast.error("The connection limit is reached. Close a connection first.")
      return
    }
    let target: Pending | undefined
    try {
      target = detailsFor(address)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      return
    }
    if (!target) return
    if (connections[target.peerId]) {
      reopen(target.peerId, address)
      return
    }
    const needsPassword = (current.connectionDetails.authType ?? "password") === "password"
      && current.connectionDetails.password === undefined
    if (needsPassword) {
      setForm({
        details: prefilled(target.details),
        reason: `Connect to the peer ${address} of the mesh. This browser does not keep the password of the current connection: enter it.`,
      })
      return
    }
    dispatch(connectPending({
      connectionId: target.peerId,
      connectionDetails: target.details,
      ...(current.isPasswordEncrypted !== undefined && { isPasswordEncrypted: current.isPasswordEncrypted }),
      preservedHistory: connections[target.peerId]?.connectionHistory,
    }))
    setPending(target)
    toast.info(`Connecting to ${address} with the credentials of the current connection.`)
  }

  const pendingStatus = pending ? connections[pending.peerId]?.status : undefined
  const pendingError = pending ? connections[pending.peerId]?.errorMessage : undefined
  useEffect(() => {
    if (!pending) return
    if (pendingStatus === CONNECTED) setPending(undefined)
    if (pendingStatus === ERROR) {
      setForm({
        details: prefilled(pending.details),
        reason: `The connect to ${pending.details.host}:${pending.details.port} with the credentials of the current connection failed`
          + `${pendingError ? ` (${pendingError})` : ""}. Check the settings and enter the password of this node.`,
      })
      setPending(undefined)
    }
  }, [pending, pendingStatus, pendingError])

  const modal = form ? (
    <ConnectionForm description={form.reason} initialDetails={form.details} onClose={() => setForm(undefined)} />
  ) : null

  return { connect, modal, canConnect: Boolean(current) && !atLimit }
}
