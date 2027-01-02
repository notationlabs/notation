# AWS Firewall Manager

AWS Firewall Manager applies firewall policies to the accounts of an organization. A resource set is a list of existing firewalls that a policy can manage.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                                | Manages                      | Status       |
| :------------------------------------------------------------------- | :--------------------------- | :----------- |
| [`FirewallManagerResourceSetAssociation`](#resource-set-association) | A firewall in a resource set | **Untested** |

Firewall Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-fms")
```

Import the class from the path of the service, `@notation/aws/resources/fms`.

Notation has no resource for policies, resource sets or third-party firewalls. Create them outside Notation. To make your account the administrator of a third-party firewall, use the AWS console. When that ends, the vendor deletes all its firewalls for the account, so Notation doesn't manage it.

## Resource set association

```ts [infra/firewalls.ts]
import { FirewallManagerResourceSetAssociation } from "@notation/aws/resources/fms";

export const edge = new FirewallManagerResourceSetAssociation("edge", {
  config: {
    ResourceSetIdentifier: "AbCdEfGhIjKlMnOpQrStUv",
    URI: "arn:aws:network-firewall:eu-west-1:111122223333:firewall/edge",
  },
});
```

`URI` is the ARN of an AWS Network Firewall. Both parameters are fixed. To change one, declare another association with a new ID, then remove the old one.

- **AWS doesn't check that the firewall exists.** A wrong ARN gives no error.
- **The association outlives the firewall.** If a firewall with the same ARN is created later, the policy applies to it again.
- **Destroying the association takes the firewall out of the set**, so the policies of the set stop managing it. The firewall stays.

Deploy refuses an association that already exists. If someone else creates the same one just before deploy does, deploy takes it over.

## Permissions

Deploy needs `fms:BatchAssociateResource`, `fms:ListResourceSetResources` and `fms:BatchDisassociateResource`, in the administrator account of Firewall Manager.
