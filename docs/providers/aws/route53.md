# Amazon Route 53

A traffic policy describes how Route 53 answers DNS queries, such as by location or weight. Each version of the policy has its own document.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`Route53TrafficPolicyVersion`](#traffic-policy-version) | A version of a traffic policy | **Untested** |

Route 53 is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-route53")
```

## Traffic policy version

Import the class from the path of the service, `@notation/aws/resources/route53`. Create the traffic policy outside Notation, and use its ID:

```ts [infra/dns.ts]
import { Route53TrafficPolicyVersion } from "@notation/aws/resources/route53";

export const weighted = new Route53TrafficPolicyVersion("weighted-v2", {
  config: {
    Id: "12345678-1234-1234-1234-123456789012",
    Comment: "Send traffic to the new server",
    Document: JSON.stringify({
      AWSPolicyFormatVersion: "2015-10-01",
      RecordType: "A",
      StartEndpoint: "server",
      Endpoints: { server: { Type: "value", Value: "192.0.2.10" } },
    }),
  },
});
```

**Only `Comment` can change.** To change the document, declare another version with another ID in your code. Point your traffic policy instances at its `Version`, then remove the old one. Notation doesn't manage the instances, and Route 53 refuses to delete a version that an instance uses. A traffic policy can have 1,000 versions, and Route 53 never uses a number again.

Route 53 can still return a version after it is deleted. If someone deletes the version outside Notation, deploy might not notice. Deploy also can't see whether the document differs from your code.

If a deploy stops while it creates a version, Route 53 might have made it although Notation has no record of it. Look at the versions of the policy before you deploy again, and delete the one that you don't need.

## Reference

| Parameter | Description |
| :--- | :--- |
| `Id` | Required. The ID of the traffic policy. Can't change |
| `Document` | Required. The policy as JSON text, up to 102,400 characters. Can't change |
| `Comment` | Required. Up to 1,024 characters |

The output `Version` is the number that Route 53 gave the version.

Deploy needs the permissions `CreateTrafficPolicyVersion`, `GetTrafficPolicy`, `UpdateTrafficPolicyComment` and `DeleteTrafficPolicy` of `route53`.
