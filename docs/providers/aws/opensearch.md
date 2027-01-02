# Amazon OpenSearch Service

Amazon OpenSearch Service runs OpenSearch clusters, which it calls domains. Notation manages one part of it: accepting a connection from another domain. [OpenSearch Serverless](./opensearchserverless.md) is a separate service.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                | Manages                                             | Status       |
| :--------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`OpenSearchInboundConnection`](#inbound-connection) | Your acceptance of a connection from another domain | **Untested** |

OpenSearch Service is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-opensearch")
```

## Inbound connection

A connection lets one domain search another. The owner of the source domain requests it, and gets an ID. The owner of the destination domain accepts it with that ID:

```ts [infra/search.ts]
import { OpenSearchInboundConnection } from "@notation/aws/resources/opensearch";

export const partner = new OpenSearchInboundConnection("search:partner", {
  config: { ConnectionId: "ocs-0a1b2c3d4e5f6a7b8" },
});
```

**Deploy accepts the request without checking who made it.** Look at the source domain and its account in AWS before you add the ID to your code.

Deploy counts a request that is still pending as a resource that doesn't exist yet. It refuses a connection that was already accepted. If someone else accepts the request just before deploy does, deploy can take the connection over. Then deploy waits until the connection is active.

**A destroy deletes the connection for both domains.** The source must then send a new request, which has a new ID. `ConnectionId` is fixed, so declare the new connection with another ID in your code too.

Deploy needs the permissions `es:AcceptInboundConnection`, `es:DescribeInboundConnections` and `es:DeleteInboundConnection`.
