---
title: Multi-Master
description: The mesh, the health and the configs of a multi-master Valkey deployment
---

The Multi-Master page shows a mesh of Valkey nodes that run with `active-replica yes` and `multi-master yes`: each node takes writes and replicates them to its peers. The page shows the peer links, whether the nodes converge, and the multi-master configs.

The page is for a Valkey build with multi-master. A plain Valkey has no `# Multimaster` section in its `INFO`, so Valkey Admin shows no **Multi-Master** item, no multi-master card and no multi-master alert for it, and its pages are the same as before. A direct link to the page of a plain Valkey says "This is not a multi-master node".

Valkey Admin sorts the nodes with a `# Multimaster` section into two kinds:

- A **member** of a mesh: `mm_status` is not `disabled`.
- A **read replica** of a member: `mm_status:disabled`, `role:slave` and `mm_rules:1`. It is a plain replica of a member, and it applies the stream of its primary with the multi-master rules. It is part of the mesh of its primary, not a mesh of its own. See [Read replicas](#read-replicas).

A node with `mm_status:disabled` that is not a replica of a member gets the same handling as a plain Valkey. Examples are a former replica after `REPLICAOF NO ONE`, or a node that loaded the RDB file of a member.

## How Valkey Admin reads the mesh

- The page reads `INFO server replication multimaster stats`, `MULTIMASTER PEERS` and `CONFIG GET` of the multi-master configs through your own connection, with your Valkey user. It needs no [collector](/configuration/collectors/). For a cluster connection it reads each primary.
- `MULTIMASTER PEERS` gives the links and the origins of a member as a typed reply (one map for each `master_<n>` line and each `mm_origin_<n>` line). Valkey Admin takes the links and the origins from it, and from `INFO` only the fields that the reply does not have (`epoch`, `gc_settled`, `gap` of an origin). A server of an older version answers "unknown subcommand": Valkey Admin then reads the `master_<n>` and `mm_origin_<n>` lines of `INFO`, and does not send the command to that node again until it restarts (a new `run_id`). When the ACL of your Valkey user denies the command, Valkey Admin reads `INFO` and sends the command again after 60 s. A read replica (`multi-master no`) has no such command: its links come from `INFO`. Below the links table, the page says which nodes give their links from `INFO`.
- `MULTIMASTER PEERS` gives the links of one node only, and Valkey Admin keeps no passwords on the server. So the mesh is what the open connections report: each node reports its own links, and the page joins the reports of all your open connections that are linked to the current one. A peer with no open connection shows as **not connected**, with a **Connect** button.
- The peers of a node name each other in `INFO` by the address that they connect to, often an IP. Your connection can use another name for the same node, such as a host name or a service name. Valkey Admin matches the nodes by their origin id first. Then it matches them by every address form: the address of the connection, the IPs that its host resolves to on the Valkey Admin server, and the `replica-announce-ip` and `replica-announce-port` of the node. The graph and the tables show each node by the address of its connection. Two connections to one node, for example by name and by IP, count as one node.
- **Connect** opens the existing connection to the peer again when there is one: a connection with the origin id of the peer, or with one of its addresses. Valkey Admin never adds a second connection to one node. Else it opens a connection to the peer with the user, password, auth type, TLS settings and database of the current connection, as a new connection that you add by hand. When that connect fails, or when the browser does not keep the password of the current connection (the web app does not keep passwords), the **Add Connection** form opens with the peer and these settings filled in.
- The page reads every second while it is open and its browser tab is visible, for the live traffic of the graph, and every 5 s while the tab is hidden. In the background, Valkey Admin reads each open multi-master connection every 30 s, for the sidebar dot and the badges on the Connections page.

## A node that goes down

When a node does not answer (it stopped, crashed or is paused), the page stays open and keeps the node in the mesh:

- The box of the node keeps the name of its connection, never the address that the peers give, and shows **reconnecting (attempt N, next in X s)** while Valkey Admin connects to it again, or **unreachable**, with the age of its last read. Its border is yellow. The box shows the last read of the node; the lines to it show the state of the links as the peers see them (red and dashed for down).
- The Health tab has a **Node does not answer** alert for it. The other alerts, the mesh status and the digest groups leave out a node that does not answer.
- On the page of the node itself, a banner says that the node does not answer, with the reconnect state.
- When the node answers again, its box shows its status and live traffic again, with no page reload. A node that restarted with a new origin id stays in the same box: the box takes the origin id that its peers give.
- When you close the connection to a member, its box still shows the name of the connection, with **connection closed** and a **Connect** button that opens that connection again.

## Sidebar and badges

The **Multi-Master** item shows in the sidebar after **Send Command** when the current connection reads a member or a read replica of a member. Its dot shows the worst alert of the mesh: none when all is well, yellow for a warning, red for a critical alert. On the Connections page, an open connection to a member has an `MM <status>` badge with the worst `mm_status` of its nodes. A connection to a read replica has a neutral `MM replica` badge.

## Topology tab

- **Summary cards:** **Mesh status** (the worst `mm_status` of the members that report), **Nodes** (members that report, of all members that the links name), **Links up** (links in state `up`, of all links), **Pending frames** (sum of `mm_pending_frames`: frames sent to peers that wait for an ACK) and **Max apply lag** (the largest `replay_lag_ms`).
- **Mesh graph:** one box for each member, with its address, the first 8 characters of its origin id and its `mm_status`. A read replica is a smaller box beyond its primary, joined to it by a thin dotted line. A line joins two members with links. Each half of a line is the link that the node next to it reports: blue for up, yellow for a full sync or repair, red and dashed for down, grey and dashed when that node does not report (no open connection). One label for each line gives the frames per second each way (`2.0K ⇄ 2.0K f/s`, the left node first), then the largest apply lag and the frames without ACK when they are not 0, in the warning colour, and `down`, `sync` or `hold` first when a half is so. Hover or focus a label for each direction: rate, link state, apply lag, frames without ACK, backlog and RTT. Each box shows the address, the origin id, `instantaneous_ops_per_sec` of the node and an area of its last minute (scaled to the minimum and maximum of the minute), then the status. On a screen narrower than 520 px the boxes show only the address and the status, and the rates are in the links table.
- **Live traffic:** the traffic moves along each line from the sender to the receiver, one lane for each direction, 3.5 px apart. A higher rate gives more dots (on a log scale, at most 6 for each lane) and a thicker line; the dots move at one slow speed (40 px/s), whatever the rate. The rate of a lane is the growth of `replay_rx_frames` on the `master_<n>` line of the receiver between two reads, divided by the time between them. A server that does not report `offset_unit` (an older version) counts only some frames there: then the lane takes `replay_tx_frames` of the sender. There is no rate on the first read, after a counter goes down (a restart), or on a link that is down. The line to a read replica moves with the bytes per second of its `slave<n>` offset. While flow control holds the client writes of a node (`mm_flow_holding:1`), its lanes are orange and slower. The **Traffic** switch above the graph picks the style, kept in the browser: **Particles** (dots, the default), **Flow** (dashes that move along the lane) or **Off** (still lines with an arrow for each direction that moves frames). With the system setting for reduced motion, the graph is always still. The animation stops while the tab is hidden.
- Above 4 members, the links table comes first and the graph opens with **Show graph**.
- **Links:** one row for each `master_<n>` line of each member, down links first: from, to (by the address of its connection; the address in `INFO` shows on hover), state (with the time since the link stopped, from `down_seconds`: `down for 12 s`, or `down (never up)`), stream (**primary stream** is the line with `active=1`, or on an older server the link to `master_host:master_port` of `INFO replication`; the others are **forward** links), frames per second that the from node gets and sends on the link (`in / out`, from `replay_rx_frames` and `replay_tx_frames`; `in` is `—` on an older server), apply lag, pending frames against `rreplay-pending-max-entries` (at the cap the node drops frames and repairs them with a sync), backlog, clock offset, RTT, last I/O (on a link that is not up, since the last input; `never` with no input yet), sync (`full sync loads` while the stream link loads a full sync, from `sync_in_progress` of `MULTIMASTER PEERS`; else `fullsync required` or `repair pending`) and the multi-master features that an older peer does not support.
- **Read replicas:** the read replicas of each member: the `slave<n>` lines whose origin is not a peer, and the open connections to a read replica. The columns are the primary, the replica, whether a connection reads it, the state and the ACK lag of the `slave<n>` line, the offset lag (`master_repl_offset` of the primary minus the offset of the line) and the origin of the replica.
- **Peer clusters:** in cluster mode, the `mm_cluster_peer<n>` lines: seed, state (`ok`, `stale` or `unknown`), primaries, slots, links, waiting frames and map age.

## Health tab

- **Alerts:** most severe first, each with the node and the `INFO` field that raises it. See [Alerts](#alerts).
- **Convergence:** one row for each node: `mm_status` (the verdict of the server), ready, synced, peers, pending frames, diverged origins, and divergences detected and repaired. **Digest groups** below the table groups the nodes by `mm_digest`. It is a detail for diagnosis, not a verdict: the digests differ for a moment while frames are in flight, and only the server confirms a divergence.
- **Origins** of the node that you select: origin id (with **retiring** for a retired id whose progress waits until the node has all its frames, `retiring=1`), address (from the links), direct link, digest state, epoch check (`epoch=`), gap, age, waiting frames and GC: **busy** (`gc_busy=1`), **settled** (both GCs have no work and removed the same tombstones, `gc_settled=1`), **not settled**, or **idle** on an older server. An origin that no link names and that has made no progress for 60 s shows as **stale origin (old id after a restart?)**: a node that restarted with a new origin id leaves its old id on its peers. Its tooltip and the alert give the command that removes it, `MULTIMASTER FORGET <origin-id>`. Valkey Admin does not run it.
- **Flow control, Clock, State size and GC, Stale and dropped frames:** the fields of `INFO multimaster` for the node, with the link lag against `multi-master-flow-max-lag` and the op log against `multi-master-ops-max-entries`. Flow control also shows the stalled peers (`mm_flow_stalled_peers`, their origin ids in the tooltip). State size and GC also shows the held keys of a catch-up (`mm_ops_held_keys`, `mm_ops_holds`).
- **Joins and epochs:** on a server that reports them, the first-contact requests of the node (`mm_first_contact_requests`: a full sync with merge that it asked of a new upstream), the first-contact merges (`mm_first_contact_merges`: merges of the data of a peer that asked), the kept replica PSYNCs (`mm_kept_replica_psyncs`) and the flushes that the open epochs took in (`mm_epoch_flushes`).
- **Stream bytes saved:** on a server that reports them, the bytes that the stream to the replicas left out: the own frames of a replica (`mm_echo_skip_frames`, `mm_echo_skip_bytes`) and, in a cycle of primaries, the frames that came from the stream of the replica (`mm_loop_skip_frames`, `mm_loop_skip_bytes`).
- **AOF:** on a server that reports them, the reply blocking mode (`mm_aof_reply_blocking`) and the AOF writes of the BIO thread (`mm_aof_offloaded_flushes`).
- **Received frames and references:** on a server that reports them, the frames that the node gets on the primary link and on forward links, the reference frames (`MMREF`), its own frames that come back, and the reference counters (`mm_ref_sent`, `mm_ref_waits`, `mm_ref_fallbacks`, `mm_ref_via_sent`, `mm_ref_via_drops`).
- **History:** pending frames, flow link lag, max link apply lag and peers connected of the node over the last hour, from the `multimaster` epic of the collector. It needs a collector for the deployment and the [access check](/configuration/collectors/#access-check) of the `multimaster` feature (`INFO multimaster`). Without a collector, the page shows the reason in place of the charts.

## Read replicas

The page of a read replica of a member shows the mesh of its primary, with the replica under its primary:

- **Header:** "*replica* is a read replica of *primary*".
- **Topology tab:** the **Primary** panel shows the primary, `master_link_status`, the last I/O, whether a sync runs, the offset of the replica, the offset lag and the ACK lag. Below it are the graph, the links and the read replicas of the mesh of the primary, with this replica marked "this connection". The primary is `master_host:master_port` of `INFO replication`, so the replica finds it also when only one side has a connection. When no open connection reads a member, the graph shows the primary and the replica only, and the primary has a **Connect** button. It works the same as **Connect** for a peer.
- **Health tab:** the alerts of the replica, its link to its primary, its multi-master rules and its state size. The `mm_digest` of a plain replica is not comparable to the digest of its primary in this Valkey version, so the page says "not comparable on a plain replica". It does not show a mismatch. Read replicas are also not part of the digest groups of the members.
- **Configuration tab:** the configs of the replica only.

On the page of a member, read replicas are not counted as nodes, and the config comparison leaves them out: a replica has `active-replica no`. The node dashboard of a read replica shows **Primary**, **Primary link** and **Last I/O** in place of the member cards.

## Configuration tab

A read-only table of the multi-master configs, with one column for each node that reports: `active-replica`, `multi-master`, `multi-master-no-forward`, `multi-master-auto-mesh`, `multi-master-flow-control`, `multi-master-flow-max-lag`, `rreplay-pending-max-entries`, `multi-master-ops-max-entries`, `mvcc-rdb-clock-max-entries`, `mvcc-tombstone-max-age`, `mm-divergence-confirm-time`, `mm-divergence-repair`, `mm-max-clock-skew`, `multi-master-origin-id`, `multi-master-owned-keys`, `multi-master-key-owner`, `multi-master-owner-timeout`, `multi-master-peers`, `multi-master-peers-map-interval` and `hll-sparse-max-bytes`. The **Nodes** column compares the values as `valkey.conf` says:

| Kind | Configs | Nodes column |
|---|---|---|
| Same on all nodes (scale mark) | `multi-master-auto-mesh`, `multi-master-flow-control`, `mvcc-tombstone-max-age`, `multi-master-owned-keys`, `hll-sparse-max-bytes` | **equal**, or **differs (must be equal)** as a warning, also in the Health tab |
| Per node | `multi-master-origin-id`, `multi-master-key-owner`, `multi-master-peers` | **per node**: each node has its own value, so the values are not compared |
| Free | the others | **equal**, or **differs** as information |

- `multi-master-origin-id` shows, for each node, the effective origin id (`mm_origin_id` of `INFO`, the first 8 characters, with a button that copies the full id) and its source: **set in config**, or **generated** when the config is empty (the node took the id of its RDB file or of its AOF base, or made a random one; the id is kept only in the RDB file and in the RDB base of the AOF, so a node without them gets a new id at each restart). Each node must have a different id: when two nodes (two different `run_id`) have the same effective id, the row shows **same id on two nodes** and the Health tab has the critical alert **Two nodes with one origin id**.
- When the config is empty and the node keeps no RDB base (`save ""`, and no AOF or an AOF with `aof-use-rdb-preamble no`), a note says that a restart can give the node a new origin id. `valkey.conf` says to set the id on a node that uses only AOF. The page reads `save`, `appendonly` and `aof-use-rdb-preamble` for this note.
- A grey value is off or has no effect on that node: an empty `multi-master-owned-keys` or `multi-master-key-owner` shows **off (not used)**; `multi-master-owner-timeout` is grey while `multi-master-owned-keys` is empty; `multi-master-peers` and `multi-master-peers-map-interval` are grey on a standalone node (**only for cluster mode**). A value with no effect is not compared.

A node whose Valkey user may not run `CONFIG GET` shows **not permitted**. The page does not change configs: use [Send Command](/features/send-command/) with `CONFIG SET`.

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
| Config differs | warning | a config that must be the same on all nodes differs between the nodes |
| Two nodes with one origin id | critical | two nodes (two `run_id`) report the same `mm_origin_id` |
| Node does not answer | warning | the connection to the node is down or reconnecting, or its last read failed |
| Stale origin | info | an origin that no link names, with no progress for 60 s |
| Mixed versions | info | a peer that does not support a multi-master feature |
| Mesh not closed | info | `mm_mesh_closed:0` for 3 reads in a row: tombstones go only by `mvcc-tombstone-max-age` |
| Replica link to its primary down | warning | a read replica with `master_link_status` not `up` |

Counters since start (dropped frames, stream tag conflicts) raise an alert only when they grow between two reads, and the alert stays for a minute. A counter above 0 from an earlier event raises nothing.

The [node dashboard](/features/dashboard/) of a multi-master node also shows its `mm_status`, and the [MCP server](/features/mcp/) has a `get_multimaster_status` tool with the same data and alerts. With [OpenTelemetry export](/features/otel-export/#multi-master) on, the collector exports the multi-master metrics.
