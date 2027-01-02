# AWS Organizations

AWS Organizations manages several AWS accounts together. Organizational units group the accounts, and policies limit what the accounts can do. Deploy these resources with credentials of the management account.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                             | Manages                                                  | Status       |
| :---------------------------------------------------------------- | :------------------------------------------------------- | :----------- |
| [`OrganizationsOrganizationalUnit`](#organizational-unit)         | A group of accounts                                      | **Untested** |
| [`OrganizationsAccount`](#account)                                | An AWS account                                           | **Untested** |
| [`OrganizationsPolicy`](#policy)                                  | A policy for accounts                                    | **Untested** |
| [`OrganizationsPolicyAttachment`](#policy-attachment)             | Where a policy applies                                   | **Untested** |
| [`OrganizationsDelegatedAdministrator`](#delegated-administrator) | An account that runs an AWS service for the organization | **Untested** |
| [`OrganizationsResourcePolicy`](#resource-policy)                 | Who can manage policies besides the management account   | **Untested** |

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

## Account

```ts [infra/organization.ts]
import { OrganizationsAccount } from "@notation/aws/resources/organizations";

export const shop = new OrganizationsAccount("org:shop", {
  config: {
    Email: "aws-shop@example.com",
    Name: "Shop",
    ParentId: workloads.outputRef("Id"),
    RoleName: "OrganizationAdmin",
    OnDelete: "REMOVE",
  },
});
```

AWS creates the account in the root, and deploy then moves it to `ParentId`. **Until the move, the policies of the unit don't apply to the account.** The output `Id` is the number of the account.

Deploy can change `ParentId`, `Tags` and `OnDelete`. A move changes which policies apply to the account.

### Delete an account

Destroy, and a deploy without the account in your code, refuse to delete the account until you choose what happens to it. Set `OnDelete`, deploy, and then delete the account:

| `OnDelete` | What a delete does                                                                                                                                                         |
| :--------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not set    | Notation refuses it                                                                                                                                                        |
| `"REMOVE"` | AWS takes the account out of the organization. The account keeps everything in it, but loses its tags and the limits of your policies                                      |
| `"CLOSE"`  | **AWS closes the account, and you lose everything in it.** AWS keeps a closed account for 90 days, and then deletes it for good. AWS also closes a linked GovCloud account |

- AWS removes an account only if it's at least four days old, has its own billing and contact information, and is no delegated administrator.
- AWS limits how many accounts you can close, and only closes accounts of an organization that has all features turned on.
- If someone else closes the account, deploy stops with an error, and never creates another account in its place. To accept the closed account, set `OnDelete: "CLOSE"` and deploy with `--no-drift-detection`. With `OnDelete: "CLOSE"`, deploy accepts the closed account and **doesn't tell you that it's closed**.

### Limits of an account

- **Email and name** – Deploy can only set `Email`, `Name`, `RoleName` and `IamUserAccessToBilling` when it creates the account. It doesn't see a later change in the account, so leave the values in your code as they are.
- **Personal data** – Plans, logs and errors hide `Email` and `Name`. The [state](../../core/state.md#secret-values) has only a salted hash of each, but someone who reads it can guess the value and check the guess.
- **Interrupted deploys** – If a deploy stops while AWS creates the account, the next one can fail because the email address is taken. Look for the account in AWS Organizations. Notation doesn't take it over.
- **Existing accounts** – Notation doesn't invite accounts, and doesn't create GovCloud accounts.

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

**A new policy has no effect until you [attach it](#policy-attachment)** to the root, a unit or an account. Turn on the type of the policy for the organization first.

Deploy can change everything except `Type`. **A change of `Content` affects every account that the policy is attached to.** AWS refuses to delete a policy that is still attached.

## Policy attachment

```ts [infra/organization.ts]
import { OrganizationsPolicyAttachment } from "@notation/aws/resources/organizations";

export const stayInWorkloads = new OrganizationsPolicyAttachment(
  "org:stay-in-workloads",
  {
    config: {
      PolicyId: stay.outputRef("Id"),
      TargetId: workloads.outputRef("Id"),
    },
  },
);
```

`TargetId` is the ID of the root, a unit or an account. **The policy applies to all accounts below the target at once**, so a mistake can stop work in every one of them. Try it on a unit with one test account first.

Nothing can change after the create. Deploy refuses a policy that is already attached to the target.

**Destroy detaches the policy, and the accounts are then free of its limits.** AWS refuses to detach the last service control policy of a target, and never detaches `RCPFullAWSAccess`.

## Delegated administrator

A delegated administrator is a member account that runs an AWS service for the whole organization:

```ts [infra/organization.ts]
import { OrganizationsDelegatedAdministrator } from "@notation/aws/resources/organizations";

export const security = new OrganizationsDelegatedAdministrator(
  "org:security",
  {
    config: {
      AccountId: "111122223333",
      ServicePrincipal: "access-analyzer.amazonaws.com",
    },
  },
);
```

The service must support delegated administrators. Turn on its trusted access in AWS Organizations first. Nothing can change after the create, and deploy refuses an account that is already registered for the service.

**Destroy takes the service away from the account.** What the account set up in the service can stop working, so check the service's own documentation first.

## Resource policy

The resource policy lets member accounts manage the policies of the organization. This one lets an account read them:

```ts [infra/organization.ts]
import { OrganizationsResourcePolicy } from "@notation/aws/resources/organizations";

export const delegation = new OrganizationsResourcePolicy("org:delegation", {
  config: {
    Content: {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "ReadPolicies",
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::111122223333:root" },
          Action: [
            "organizations:DescribePolicy",
            "organizations:ListPolicies",
          ],
          Resource: "*",
        },
      ],
    },
  },
});
```

`Content` is the whole policy, and can have at most 40,000 characters. AWS accepts no `NotAction` and no `NotResource` in it. **A wrong `Principal` can give another account control of your policies.**

An organization has only one resource policy. Deploy refuses to take over one that exists. If someone replaces the policy with another one, destroy leaves theirs alone.

If someone else creates a policy while deploy creates yours, deploy can overwrite theirs. AWS only prevents this if your policy has `Tags`. Destroy takes the access away from the member accounts.

## Interrupted deploys

If a deploy stops while it creates an attachment, a delegated administrator or the resource policy, the next deploy can refuse it because it already exists. Check in AWS Organizations that it is yours, remove it there and deploy again.

## Permissions

Deploy needs these permissions of `organizations`:

- `TagResource`, `UntagResource` and `ListTagsForResource` for a unit, an account, a policy and the resource policy
- `CreateOrganizationalUnit`, `DescribeOrganizationalUnit`, `UpdateOrganizationalUnit` and `DeleteOrganizationalUnit` for a unit
- `CreateAccount`, `DescribeCreateAccountStatus`, `DescribeAccount`, `ListParents` and `MoveAccount` for an account, and `CloseAccount` or `RemoveAccountFromOrganization` to delete it
- `CreatePolicy`, `DescribePolicy`, `UpdatePolicy` and `DeletePolicy` for a policy
- `AttachPolicy`, `ListTargetsForPolicy` and `DetachPolicy` for an attachment
- `RegisterDelegatedAdministrator`, `ListDelegatedServicesForAccount` and `DeregisterDelegatedAdministrator` for a delegated administrator
- `PutResourcePolicy`, `DescribeResourcePolicy` and `DeleteResourcePolicy` for the resource policy
