---
title: Multi-Master
description: The mesh, the health and the configs of a multi-master Valkey deployment
---

The Multi-Master page shows a mesh of Valkey nodes that run with `active-replica yes` and `multi-master yes`: each node takes writes and replicates them to its peers. The page shows the peer links, whether the nodes converge, and the multi-master configs.

The page is for a Valkey build with multi-master. A plain Valkey has no `# Multimaster` section in its `INFO`, so Valkey Admin shows no **Multi-Master** item, no multi-master card and no multi-master alert for it, and its pages are the same as before. A direct link to the page of a plain Valkey says "This is not a multi-master node".

## How Valkey Admin reads the mesh

- The page reads `INFO replication multimaster` and `CONFIG GET` of the multi-master configs through your own connection, with your Valkey user. It needs no [collector](/configuration/collectors/). For a cluster connection it reads each primary.
- Valkey has no command that lists the peers with their state, and Valkey Admin keeps no passwords on the server. So the mesh is what the open connections report: each node reports its own links, and the page joins the reports of all your open connections that are linked to the current one. A peer with no open connection shows as **not connected**, with a **Connect** button.
- **Connect** opens a connection to the peer with the user, password, auth type, TLS settings and database of the current connection, as a new connection that you add by hand. When that connect fails, or when the browser does not keep the password of the current connection (the web app does not keep passwords), the **Add Connection** form opens with the peer and these settings filled in.
- The page reads every 5 s while it is open. In the background, Valkey Admin reads each open multi-master connection every 30 s, for the sidebar dot and the badges on the Connections page.

## Sidebar and badges

The **Multi-Master** item shows in the sidebar after **Send Command** when the current connection reads a multi-master node. Its dot shows the worst alert of the mesh: none when all is well, yellow for a warning, red for a critical alert. On the Connections page, an open multi-master connection has an `MM <status>` badge with the worst `mm_status` of its nodes.

## Topology tab

- **Summary cards:** **Mesh status** (the worst `mm_status` of the nodes that report), **Nodes** (nodes that report, of all members that the links name), **Links up** (links in state `up`, of all links), **Pending frames** (sum of `mm_pending_frames`: frames sent to peers that wait for an ACK) and **Max apply lag** (the largest `replay_lag_ms`).
- **Mesh graph:** one box for each member, with its address, the first 8 characters of its origin id and its `mm_status`. A line joins two members with links. Each half of a line is the link that the node next to it reports: blue for up, yellow for a full sync or repair, red and dashed for down, grey and dashed when that node does not report (no open connection). The label of a half is the apply lag and the frames without ACK. Above 4 members, the links table comes first and the graph opens with **Show graph**.
- **Links:** one row for each `master_<n>` line of each node, down links first: from, to, state, stream (**primary stream** is the link to `master_host:master_port` of `INFO replication`; the others are **forward** links), apply lag, pending frames against `rreplay-pending-max-entries` (at the cap the node drops frames and repairs them with a sync), backlog, clock offset, RTT, last I/O, sync (`fullsync required` or `repair pending`) and the multi-master features that an older peer does not support.
- **Read replicas:** plain replicas of each node (`slave<n>` lines whose origin is not a peer).
- **Peer clusters:** in cluster mode, the `mm_cluster_peer<n>` lines: seed, state (`ok`, `stale` or `unknown`), primaries, slots, links, waiting frames and map age.

## Health tab

- **Alerts:** most severe first, each with the node and the `INFO` field that raises it. See [Alerts](#alerts).
- **Convergence:** one row for each node: `mm_status` (the verdict of the server), ready, synced, peers, pending frames, diverged origins, and divergences detected and repaired. **Digest groups** below the table groups the nodes by `mm_digest`. It is a detail for diagnosis, not a verdict: the digests differ for a moment while frames are in flight, and only the server confirms a divergence.
- **Origins** of the node that you select: origin id, address (from the links), direct link, digest state, gap, age, waiting frames and GC busy. An origin that no link names and that has made no progress for 60 s shows as **stale origin (old id after a restart?)**: a node that restarted with a new origin id leaves its old id on its peers.
- **Flow control, Clock, State size and GC, Stale and dropped frames:** the fields of `INFO multimaster` for the node, with the link lag against `multi-master-flow-max-lag` and the op log against `multi-master-ops-max-entries`.
- **History:** pending frames, flow link lag, max link apply lag and peers connected of the node over the last hour, from the `multimaster` epic of the collector. It needs a collector for the deployment and the [access check](/configuration/collectors/#access-check) of the `multimaster` feature (`INFO multimaster`). Without a collector, the page shows the reason in place of the charts.

## Configuration tab

A read-only table of the multi-master configs, with one column for each node that reports: `active-replica`, `multi-master`, `multi-master-no-forward`, `multi-master-auto-mesh`, `multi-master-flow-control`, `multi-master-flow-max-lag`, `rreplay-pending-max-entries`, `multi-master-ops-max-entries`, `mvcc-rdb-clock-max-entries`, `mvcc-tombstone-max-age`, `mm-divergence-confirm-time`, `mm-divergence-repair`, `mm-max-clock-skew`, `multi-master-origin-id`, `multi-master-owned-keys`, `multi-master-key-owner`, `multi-master-owner-timeout`, `multi-master-peers`, `multi-master-peers-map-interval` and `hll-sparse-max-bytes`. A config that must be equal on all nodes has a scale mark, and a row where it differs is marked **differs (must be equal)**. A node whose Valkey user may not run `CONFIG GET` shows **not permitted**. The page does not change configs: use [Send Command](/features/send-command/) with `CONFIG SET`.

## Alerts

| Alert | Severity | When |
|---|---|---|
| Digest diverged | critical | `mm_status:diverged`, or an origin with `digest=diverged` |
| Writes refused: queue full | critical | `mm_status:queue_full`: clients get `MMQUEUEFULL` |
| Writes refused: clock skew | critical | `mm_clock_skew_refusing:1`: clients get `MMCLOCKSKEW` |
| Link down | critical when no peer link is up, else warning | a `master_<n>` link that is not `up` |
| No peers | warning | `mm_status:no_peers` |
| Full sync or repair | warning | a link that is up with `replay_fullsync_required` or `repair_pending`, or `mm_status` `syncing`, `merging` or `loading` |
| Client writes held | warning | `mm_flow_holding:1`, with the lagging link and its lag, or a hold that a peer asked for |
| Clock skew | warning | `mm_clock_skew_us` above 1 s |
| Op log near its limit | warning | `mm_ops_entries` above 80% of `multi-master-ops-max-entries` |
| Origin silent | warning | an origin with a known address and no progress for 60 s |
| Frames dropped from queues | warning | `upstream_runtime_replay_pending_dropped` or `rreplay_ranges_overflow` grew in the last minute |
| Stream tag conflict | warning | `mm_stream_tag_conflicts` grew in the last minute |
| Config differs | warning | a config that must be equal differs between the nodes |
| Stale origin | info | an origin that no link names, with no progress for 60 s |
| Mixed versions | info | a peer that does not support a multi-master feature |
| Mesh not closed | info | `mm_mesh_closed:0` for 3 reads in a row: tombstones go only by `mvcc-tombstone-max-age` |
| Plain replica | info | `mm_status:disabled`: a plain replica of a multi-master node |

Counters since start (dropped frames, stream tag conflicts) raise an alert only when they grow between two reads, and the alert stays for a minute. A counter above 0 from an earlier event raises nothing. On a plain replica of a multi-master node (`mm_status:disabled`), `mm_pending_frames` is not used: it grows with the load and is never acknowledged there.

The [node dashboard](/features/dashboard/) of a multi-master node also shows its `mm_status`, and the [MCP server](/features/mcp/) has a `get_multimaster_status` tool with the same data and alerts. With [OpenTelemetry export](/features/otel-export/#multi-master) on, the collector exports the multi-master metrics.
