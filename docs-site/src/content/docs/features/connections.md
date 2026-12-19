---
title: Connections
description: Connecting to Valkey instances using node endpoints and discovery endpoints
---

Valkey Admin supports connecting to both standalone Valkey instances and clusters. The connection modal provides two endpoint types and optional database selection.

![Connection Modal](../../../assets/connection.png)

## Endpoint Types

### Node Endpoint

A node endpoint connects directly to a specific Valkey instance by its host and port. Use this when you know the exact address of the node you want to reach.

After connecting, Valkey Admin checks whether the node belongs to a cluster (`cluster_enabled:1` in `INFO`). If it does, the full cluster topology is discovered automatically from that single node — you still get the complete cluster experience.

**When to use:**
- Connecting to a standalone Valkey instance
- Connecting to a specific node in a cluster when you know its address
- Connecting to managed services where you have a direct node hostname

### Discovery Endpoint

A discovery endpoint connects via a cluster configuration endpoint (e.g., ElastiCache `clustercfg.*` endpoints). These DNS names can resolve to any node in the cluster.

Valkey Admin discovers the full cluster topology from whichever node the DNS resolves to, then starts metrics collection for all primary nodes.

**When to use:**
- Connecting to an ElastiCache cluster via its configuration endpoint
- Any DNS endpoint that load-balances across cluster nodes

:::note
Both endpoint types result in the same cluster experience when connecting to a cluster node. The difference is how the initial connection is established, not what you see after connecting.

### One connection for each cluster

A cluster connection has one client, which reaches every node. The node pages (the node dashboard and Send Command on a node) use that client, so you connect to a cluster once. A second connection to the same cluster, in another database or through another node that you type, is a separate connection with its own client. Node connections that an earlier version saved stay in the connection list. Each one is now a cluster connection through that node.
:::

## Numbered Databases

Valkey supports multiple logical databases per instance (default: 16, numbered `0` through `15`, configurable via `databases`). The connection modal exposes a **Database** number field accepting any non-negative integer — there is no static upper bound in the UI, because the valid range depends on the target server.

At connect time the server validates the requested index against the live server's configured count (`CONFIG GET databases`, or `cluster-databases` for Valkey 9+ clusters) and rejects out-of-range values with a message naming the configured count and valid range. Once connected, the learned count is shown in the Edit Connection form as the valid range for that server.

Each `(host, port, db)` combination creates an independent client connection. Switching databases opens a new connection rather than running `SELECT` on an existing one — operations in one database never affect another.

### Cluster Mode

- **Valkey 9.0+**: Multiple databases are supported in cluster mode. Set `--cluster-databases <n>` on every cluster node to enable.
- **Below 9.0**: Only `db 0` is available in cluster mode. The server rejects non-zero values with a clear error naming the cluster version.

### Standalone Mode

All Valkey versions support numbered databases in standalone mode, up to the server's configured `databases` limit.

## Authentication

Valkey Admin supports three authentication methods:

### Password Authentication

Provide a username and password. If no username is specified, the default ACL user is used. If you give a username without a password, Valkey Admin sends no credentials and the connection runs as the `default` user.

Every command runs as the Valkey user you connected with, and the metrics you see were collected with your credentials. Valkey Admin checks your credentials with the node you name on every connect, also when another user already connected to the same node, and it reaches only the state of your Valkey user on that node. Host names are case-insensitive, and a trailing dot is ignored. The port must be a plain number from 1 to 65535 with no leading zeros. Connections saved by an earlier version with a differently spelled host are renamed when the app loads, so they keep reconnecting. If two saved connections now spell the same host (for example `My-Cache-001.abc123.0001.usw2.cache.amazonaws.com` and `my-cache-001.abc123.0001.usw2.cache.amazonaws.com`), the one already saved under the new spelling is kept as is and the other keeps its old name; edit or delete it. See [Users and Valkey identities](/configuration/server/#users-and-valkey-identities).

In the web app, the browser does not keep the password across a page reload. After a reload, or in a new tab, enter the password again to reconnect. The desktop app with an OS keystore reconnects without asking. IAM, GCP IAM and passwordless connections reconnect automatically.

### Automatic reconnect

When a node stops answering (it stops, crashes, is paused, or the network drops), Valkey Admin connects to it again by itself. The first attempt is after 1 second, the second after 2 seconds, the third after 5 seconds, then one every 5 seconds until the node answers. Each delay varies by up to 20% so that many connections do not retry at the same moment. There is no limit on the attempts. While it waits, the connection shows **Reconnecting (attempt N, next in X s)** on the Connections page, with a countdown. When the node answers again, the connection shows **Connected** and the pages read it again, with no page reload.

The reconnect stops when you close or delete the connection, and when the node asks for a password that the browser does not keep. A connect that you start and that fails is not retried: the error shows once. A node that restarts gets a new run id and, for a multi-master node, often a new origin id. Valkey Admin still knows it as the node of the same connection (see [Multi-Master Nodes](#multi-master-nodes)).

The connection to the Valkey Admin server reconnects in the same way, with no limit on the attempts. While it is down, the reconnect page shows the attempt and the time to the next one, then opens the page that you had open.

Valkey Admin shows **Connected to server successfully!** once, for a connect that you start. The connections that a page load or a reconnect opens again show no message: their status badges show their state.

### Saved pages after a reconnect

A cluster page has the cluster id in its address (`/<clusterId>/<connectionId>/...`). The cluster id is the name of the cluster's [configured collector](/configuration/collectors/), or a server id such as `~k3x9a0bq` when no collector covers the cluster ([Cluster ids](/configuration/server/#users-and-valkey-identities)). A server id can change between two connects. So Valkey Admin opens a saved cluster page with the cluster id from the connect reply.

- **After a page reload**, Valkey Admin shows the connection page at once. When the connection reconnects automatically, the saved page opens after the connect reply. If the connection does not reconnect automatically, you stay on the connection page.
- **After the connection to the Valkey Admin server comes back**, the reconnect page waits for the connect reply, then opens the saved page. It opens the connection page in place of the saved page when:
  - the connection does not reconnect automatically,
  - the server rejects the connect, for example because the web app needs the password again, or
  - no connect reply comes in 10 seconds.

  If you open another page during the wait, Valkey Admin keeps that page.

When the server rejects a request on a page, for example a request for a connection that the browser tab did not open, the page shows the reason from the server. The message goes away when you close it, when the connection connects again, or when cluster data for the connection arrives.

### AWS IAM Authentication

For ElastiCache clusters with IAM authentication enabled, provide:
- **Username**: The IAM-enabled user ID
- **AWS Region**: The region where the cluster is deployed
- **Replication Group ID**: The ElastiCache cluster name

Valkey Admin generates short-lived IAM auth tokens automatically. The server signs each token with its own AWS credentials (from the default AWS credential provider chain: environment variables, shared config files, or the instance or task role) and sends it as the AUTH password to the host you enter, so TLS **with certificate verification** is required; a connection with TLS off is refused. ElastiCache requires in-transit encryption for IAM in any case.

### GCP IAM Authentication

For Memorystore for Valkey instances with IAM authentication enabled, select **GCP IAM**. No username or password is required — Valkey Admin mints a short-lived OAuth2 access token from the ambient Application Default Credentials (Workload Identity in GKE, the metadata server on GCE, or `GOOGLE_APPLICATION_CREDENTIALS` locally) and rotates it before expiry, including across every cluster node. Connections authenticate as the `default` user, which is the only username Memorystore for Valkey supports. TLS **with certificate verification** is required, and the operator must set `VALKEY_CA_CERT_PATH` to the instance's server CA. The token is a bearer credential for the server's whole Google Cloud identity, and that CA file is what limits it to your Memorystore instance: Valkey Admin trusts only that CA, so the token cannot be sent to a host that presents some other certificate. A GCP IAM connection is refused when the variable is not set. The UI has no CA field; a `caCertPath` in a connection request is ignored.

## TLS

Enable TLS for encrypted connections. Optionally verify the server certificate — disable verification only for self-signed certificates in development environments.

## Multi-Master Nodes

An open connection to a [multi-master](/features/multimaster/) node has an `MM <status>` badge next to its status, coloured by its `mm_status`: green for `ok`, yellow for a warning state such as `degraded`, and red for `diverged` or `queue_full`. A connection to a plain read replica of a multi-master node has a neutral `MM replica` badge. A node with `mm_status:disabled` and no multi-master primary has no badge. The **Connect** button of a peer on the Multi-Master page adds a connection with the credentials of the current connection, or opens the existing connection to that node again.

Valkey Admin keeps in the browser what tells the node of each connection: its origin id (multi-master), its run id, and its address forms (the address of the connection and the IPs of its host). Two connections that read one node, for example one by service name and one by IP, have a **Same node as** badge with the name of the other connection. Delete one of them with its delete button. The badge also shows for a connection that is not open, from the last read of its node.

## Next Steps

- Browse keys after connecting with the [Key Browser](/features/key-browser/)
- Monitor performance in [Activity](/features/activity/)
- Configure pre-configured connections via [environment variables](/deployment/docker/#with-pre-configured-connection)
