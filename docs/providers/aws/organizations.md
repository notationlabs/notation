# AWS Organizations

AWS Organizations manages several AWS accounts together. Organizational units group the accounts, and policies limit what the accounts can do. Deploy these resources with credentials of the management account.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`OrganizationsOrganizationalUnit`](#organizational-unit) | A group of accounts | **Untested** |
| [`OrganizationsPolicy`](#policy) | A policy for accounts | **Untested** |

Organizations is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-organizations")
```

Import the classes from the path of the service, `@notation/aws/resources/organizations`.

## Organizational unit

```ts [infra/organization.ts]
import {
  OrganizationsOrganizationalUnit,
  OrganizationsPolicy,
} from "@notation/aws/resources/organizations";

export const workloads = new OrganizationsOrganizationalUnit("org:workloads", {
  config: { ParentId: "r-ab12", Name: "Workloads" },
});
```

`ParentId` is the ID of the root or of another unit. For a unit inside this one, use `workloads.outputRef("Id")`.

Deploy can rename a unit, and its accounts and policies stay in place. `ParentId` can't change, and deploy can't see whether it differs from your code. AWS refuses to delete a unit that still has accounts or other units in it.

## Policy

This policy stops accounts from leaving the organization:

```ts [infra/organization.ts]
export const stay = new OrganizationsPolicy("org:stay", {
  config: {
    Name: "stay-in-organization",
    Description: "Accounts can't leave the organization",
    Type: "SERVICE_CONTROL_POLICY",
    Content: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Deny",
          Action: "organizations:LeaveOrganization",
          Resource: "*",
        },
      ],
    }),
  },
});
```

**A new policy has no effect until you attach it** to the root, a unit or an account. Notation doesn't manage attachments, so attach it with `aws organizations attach-policy`. Turn on the type of the policy for the organization first.

Deploy can change everything except `Type`. **A change of `Content` affects every account that the policy is attached to.** AWS refuses to delete a policy that is still attached.

## Permissions

Deploy needs these permissions of `organizations`:

- `TagResource`, `UntagResource` and `ListTagsForResource` for both
- `CreateOrganizationalUnit`, `DescribeOrganizationalUnit`, `UpdateOrganizationalUnit` and `DeleteOrganizationalUnit` for a unit
- `CreatePolicy`, `DescribePolicy`, `UpdatePolicy` and `DeletePolicy` for a policy
