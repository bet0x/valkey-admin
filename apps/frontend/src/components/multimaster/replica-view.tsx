import { BookCopy, Database, Link2, Plug } from "lucide-react"
import { SectionHeader } from "../ui/section-header"
import { Button } from "../ui/button"
import { Typography } from "../ui/typography"
import { AlertList } from "./alert-list"
import { MeshGraph, MeshLegend } from "./mesh-graph"
import { Field, MmPanel, SeverityBadge, StatusBadge, YesNo } from "./mm-ui"
import { fmtNumber, fmtSeconds, readReplicaRows } from "./mm-model"
import { TopologyTab } from "./topology-tab"
import type { ConnectionReport, MeshView } from "@/state/valkey-features/multimaster/multimasterSelectors"

interface ReplicaProps {
  view: MeshView
  /** The report of the read replica that the current connection reads. */
  own: ConnectionReport
}

/** The primary of the read replica and the state of its replication link. */
function PrimaryPanel({ view, own, onConnect }: ReplicaProps & { onConnect?: (address: string, connectionId?: string) => void }) {
  const link = own.node.primary
  const primary = view.replica?.primary
  const row = readReplicaRows(view).find((r) => r.member.reportKey === own.key)
  const address = primary?.address ?? link?.address ?? "—"
  return (
    <MmPanel
      aside={<SeverityBadge severity={link?.up ? "ok" : "warning"}>{link?.linkStatus ?? "unknown"}</SeverityBadge>}
      icon={<Link2 className="text-primary" size={16} />}
      title="Primary"
    >
      <Field
        label="Primary"
        value={
          <span className="flex items-center gap-2 font-mono">
            {address}
            {primary?.reportKey && primary.status ? <StatusBadge status={primary.status} /> : (
              <>
                <span className="font-sans text-xs text-muted-foreground">not connected</span>
                {link && onConnect && (
                  <Button className="h-7" onClick={() => onConnect(link.address)} size="sm" variant="outline">
                    <Plug size={12} /> Connect
                  </Button>
                )}
              </>
            )}
          </span>
        }
      />
      {primary?.address && link && primary.address !== link.address && (
        <Field
          label="Address in INFO"
          tooltip="master_host:master_port of the replica."
          value={<span className="font-mono">{link.address}</span>}
        />
      )}
      <Field
        label="Link"
        tone={link?.up ? undefined : "warning"}
        tooltip="master_link_status of the replica."
        value={link?.linkStatus ?? "—"}
      />
      <Field label="Last I/O" tooltip="master_last_io_seconds_ago." value={fmtSeconds(link?.lastIoSeconds)} />
      <Field label="Sync in progress" value={<YesNo good={false} value={link?.syncInProgress ?? false} />} />
      <Field
        label="Replica offset"
        tooltip="slave_repl_offset: the stream offset that the replica processed."
        value={fmtNumber(link?.replicaOffset)}
      />
      <Field
        label="Offset lag"
        tooltip="master_repl_offset of the primary minus the offset of its slave<n> line for this replica. Needs a connection to the primary."
        value={row?.offsetLag === undefined ? "—" : `${fmtNumber(row.offsetLag)} B`}
      />
      <Field
        label="ACK lag"
        tooltip="lag of the slave<n> line of the primary: seconds since the last ACK."
        value={fmtSeconds(row?.line?.lagSeconds)}
      />
    </MmPanel>
  )
}

interface ReplicaTopologyProps extends ReplicaProps {
  ownKeys: Set<string>
  memberErrors: Record<string, string | undefined>
  onConnect?: (address: string, connectionId?: string) => void
}

/**
 * The Topology tab of a read replica: its primary and link, then the mesh of
 * its primary with the replica under it. Without a connection to a member,
 * the graph shows the primary with a Connect button.
 */
export function ReplicaTopology({ view, own, ownKeys, memberErrors, onConnect }: ReplicaTopologyProps) {
  return (
    <div className="flex flex-col gap-4">
      <PrimaryPanel onConnect={onConnect} own={own} view={view} />
      {view.memberReports.length > 0 ? (
        <TopologyTab memberErrors={memberErrors} onConnect={onConnect} ownKeys={ownKeys} view={view} />
      ) : (
        <section className="p-4 border border-input rounded-md shadow-xs">
          <header className="flex items-center justify-between mb-2">
            <h3 className="font-semibold">Mesh of the primary</h3>
          </header>
          <Typography variant="bodySm">
            No open connection reads a member of the mesh. Connect to the primary to see its peers and links.
          </Typography>
          <MeshGraph memberErrors={memberErrors} onConnect={onConnect} ownKeys={ownKeys} view={view} />
          <MeshLegend />
        </section>
      )}
    </div>
  )
}

/** The Health tab of a read replica: its alerts, its replication link and the multi-master state that a replica keeps. */
export function ReplicaHealth({ view, own }: ReplicaProps) {
  const alerts = view.alerts.filter((a) => a.node === own.address)
  const { node } = own
  return (
    <div className="flex flex-col gap-4">
      <div>
        <SectionHeader>Alerts</SectionHeader>
        <AlertList alerts={alerts} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <PrimaryPanel own={own} view={view} />
        <MmPanel
          aside={<SeverityBadge severity="info">read replica</SeverityBadge>}
          icon={<BookCopy className="text-primary" size={16} />}
          title="Multi-master rules"
        >
          <Typography className="mb-2" variant="bodySm">
            A plain read replica of a member: it takes no writes and has no peer links. It applies the stream of its primary
            with the multi-master rules (last-writer-wins clocks, tombstones), so it keeps the same clocks as its primary.
          </Typography>
          <Field
            label="Multi-master rules"
            tooltip="mm_rules: the replica follows the rules of its primary."
            value={<YesNo good value={node.rules} />}
          />
          <Field label="Origin" value={<span className="font-mono">{node.originId ?? "—"}</span>} />
          <Field
            label="Digest vs primary"
            tooltip="The mm_digest of a plain replica is not comparable to the mm_digest of its primary today (val-specs T-226)."
            value={<span className="text-muted-foreground">not comparable on a plain replica</span>}
          />
        </MmPanel>
        <MmPanel icon={<Database className="text-primary" size={16} />} title="State size">
          <Field label="Key clocks" value={fmtNumber(node.stateSize.keyClocks)} />
          <Field label="Element clocks" value={fmtNumber(node.stateSize.elementClocks)} />
          <Field label="List keys" value={fmtNumber(node.stateSize.listKeys)} />
          <Field label="Stream last ids" value={fmtNumber(node.stateSize.streamLastIds)} />
          <Field label="Type conflicts" value={fmtNumber(node.frames.typeConflicts)} />
        </MmPanel>
      </div>
    </div>
  )
}
