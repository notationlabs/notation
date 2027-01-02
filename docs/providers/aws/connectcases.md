# Amazon Connect Cases

Amazon Connect Cases keeps track of customer issues in a contact center. A domain contains the cases, and the fields, layouts and templates that describe them.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                           | Manages                 | Status       |
| :------------------------------ | :---------------------- | :----------- |
| [`ConnectCasesDomain`](#domain) | The container for cases | **Untested** |

Amazon Connect Cases is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-connectcases")
```

Import the class from the path of the service, `@notation/aws/resources/connectcases`.

Notation doesn't manage fields, layouts or templates. Create them outside Notation.

## Domain

```ts [infra/support.ts]
import { ConnectCasesDomain } from "@notation/aws/resources/connectcases";

export const support = new ConnectCasesDomain("support:cases", {
  config: { DomainName: "shop-support" },
});
```

The output `DomainId` is the ID of the domain. Deploy waits until the domain is active.

**Destroying the domain deletes its cases.** `DomainName` can't change, and the resource has no tags.

Deploy doesn't connect the domain to an Amazon Connect instance. Do that with the `CreateIntegrationAssociation` call of Amazon Connect. The instance also needs Customer Profiles. After you destroy the domain, remove the association with `DeleteIntegrationAssociation` before you use Cases with that instance again.

The name must be unique in the account, and deploy refuses a domain that already exists. If someone else creates a domain with the same name just before deploy does, deploy can take it over. **A later destroy would then delete that domain.**

## Permissions

Deploy needs `CreateDomain`, `GetDomain`, `ListDomains` and `DeleteDomain` of `cases`.
