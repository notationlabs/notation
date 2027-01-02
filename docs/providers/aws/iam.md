# AWS IAM

IAM decides who can do what in your AWS account. Use these classes for permissions that several users or roles share, and for the identity providers that they sign in with.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`IAMPolicy`](#policy) | A policy that you can attach to users, groups and roles | |
| [`IAMPolicyVersion`](#policy-version) | Another version of a policy | **Untested** |
| [`IAMGroup`](#group) | A group of users | |
| [`IAMGroupPolicy`](#group-policy) | A policy that is part of a group | |
| [`IAMUser`](#user) | A user, without a password or keys | |
| [`IAMUserPolicy`](#user-policy) | A policy that is part of a user | |
| [`IAMAccessKey`](#access-key) | A long-term access key of a user | **Untested** |
| [`IAMRolePolicy`](#role-policy) | A policy that is part of a role | |
| [`IAMInstanceProfile`](#instance-profile) | The role that EC2 instances get | |
| [`IAMOpenIdConnectProvider`](#openid-connect-provider) | An OpenID Connect provider, such as GitHub Actions | **Untested** |
| [`IAMSamlProvider`](#saml-provider) | A SAML 2.0 provider | **Untested** |
| [`IAMWorkloadIdentityProvider`](#workload-identity-provider) | An issuer of workload identities | **Untested** |

> **Untested resources only follow AWS's documentation.** Try them on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them.

A Lambda function already gets its own role. To give it permissions, see [IAM policies](./lambda.md#iam-policies) of Lambda.

Deploy fails if a policy, group, user, instance profile or provider with the same name already exists. It never takes over or deletes one that it didn't create.

## Policy

This policy lets its users read the files of a shop:

```ts [infra/access.ts]
import { iam } from "@notation/aws/resources";

export const readFiles = new iam.IAMPolicy("read-files", {
  config: {
    PolicyName: "shop-read-files",
    PolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: ["s3:GetObject"],
          Resource: "arn:aws:s3:::shop-files/*",
        },
      ],
    },
  },
});
```

Notation doesn't attach the policy. Attach it with another tool, and use the output `Arn`.

**A change of `PolicyDocument` applies at once to everyone who has the policy.** IAM can't edit a document, so deploy makes a new version the default, and then deletes the version that was the default before. If someone changed the default version outside Notation, deploy replaces that one in the same way. It never deletes the other versions. A policy can have 5 versions, so if other tools made 4 more, delete one before you change the document.

These changes are different:

| Change | What happens |
| :--- | :--- |
| `PolicyName` | Deploy creates a new policy, then deletes the old one. IAM refuses the delete while the old policy is attached |
| `Path` or `Description` | Deploy refuses it, because IAM can't change them. Declare a policy with another ID and name |

Before you delete a policy, detach it everywhere and delete its other versions. IAM refuses the delete otherwise.

| Parameter | Description |
| :--- | :--- |
| `PolicyName` | Required. 1 to 128 letters, digits and `_+=,.@-`. It must be unique in the account, whatever its letter case |
| `PolicyDocument` | Required. The policy as an object, with up to 6,144 characters. `Resource` can contain outputs of other resources |
| `Path` | Starts and ends with a slash, such as `/shop/`. Defaults to `/` |
| `Description` | Up to 1,000 characters |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

The outputs are `Arn`, `PolicyId` and `DefaultVersionId`.

## Policy version

This adds a version to a policy that Notation doesn't manage, so that you can review it before it takes effect:

```ts [infra/access.ts]
import { iam } from "@notation/aws/resources";

export const readOnly = new iam.IAMPolicyVersion("admin-policy:read-only", {
  config: {
    PolicyArn: "arn:aws:iam::123456789012:policy/admin",
    PolicyDocument: JSON.stringify({
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: "s3:Get*", Resource: "*" }],
    }),
  },
});
```

**Deploy never makes the version the default**, so it has no effect until you make it the default in the AWS console or with the AWS CLI. The output `VersionId` is its number, such as `v2`.

A version can't change, so declare another one with a new resource ID instead. IAM refuses to delete the default version. Choose another default before you remove it from your code.

Don't make a version the default if an `IAMPolicy` in your code manages the policy. The next deploy would put back the document from your code and delete the version.

## Group

```ts [infra/access.ts]
import { iam } from "@notation/aws/resources";

export const support = new iam.IAMGroup("support", {
  config: { GroupName: "shop-support" },
});
```

Notation doesn't manage the users of a group or the policies attached to it. Add them with another tool. Remove them all before you delete the group, because IAM refuses the delete otherwise.

Deploy refuses a new `GroupName`, because the new group would have no users. Declare a group with another ID and name, and move the users to it. A new `Path` changes the group in place, and also its `Arn`. **Policies that name the old ARN stop matching the group.**

| Parameter | Description |
| :--- | :--- |
| `GroupName` | Required. 1 to 128 letters, digits and `_+=,.@-` |
| `Path` | Starts and ends with a slash. Defaults to `/` |

The outputs are `Arn` and `GroupId`.

## Group policy

A group policy belongs to one group and can't be attached to another. This one lets the group above read the logs:

```ts [infra/access.ts]
export const readLogs = new iam.IAMGroupPolicy("support:read-logs", {
  config: {
    GroupName: support.outputRef("GroupName"),
    PolicyName: "read-logs",
    PolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: ["logs:GetLogEvents", "logs:FilterLogEvents"],
          Resource: "*",
        },
      ],
    },
  },
});
```

Deploy changes the document in place. A new `PolicyName` or `GroupName` creates the new policy before it deletes the old one.

| Parameter | Description |
| :--- | :--- |
| `GroupName` | Required. The name of the group |
| `PolicyName` | Required. 1 to 128 letters, digits and `_+=,.@-` |
| `PolicyDocument` | Required. The policy as an object. All policies of a group together can have 5,120 characters |

## User

Create a user for an app that runs outside AWS and can't use a role:

```ts [infra/access.ts]
import { iam } from "@notation/aws/resources";

export const backup = new iam.IAMUser("backup", {
  config: { UserName: "shop-backup", Tags: { team: "shop" } },
});
```

The new user has no password, keys or permissions. Give it permissions with a [user policy](#user-policy), and a key with an [access key](#access-key). Notation doesn't manage its password, MFA devices, groups or attached policies.

**Deploy removes a permissions boundary or a tag that isn't in your code.** If someone else sets the user's boundary, add it to your code first.

Deploy refuses a new `UserName`, because the new user would have none of the old one's keys, groups and policies. A new `Path` changes the user in place, and also its `Arn`. **Policies that name the old ARN stop matching the user.**

IAM refuses to delete a user that still has a password, keys, MFA devices, groups or policies. Deploy deletes the `IAMUserPolicy` and `IAMAccessKey` resources in your code first. Remove everything else with another tool.

| Parameter | Description |
| :--- | :--- |
| `UserName` | Required. 1 to 64 letters, digits and `_+=,.@-`. It must be unique in the account, whatever its letter case |
| `Path` | Starts and ends with a slash. Defaults to `/` |
| `PermissionsBoundary` | The ARN of the managed policy that limits what the user can do. Without it, or with `null`, the user has none |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

The outputs are `Arn` and `UserId`.

## User policy

A user policy belongs to one user. This one lets the user above write backups:

```ts [infra/access.ts]
export const writeBackups = new iam.IAMUserPolicy("backup:write", {
  config: {
    UserName: backup.outputRef("UserName"),
    PolicyName: "write-backups",
    PolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: ["s3:PutObject"],
          Resource: "arn:aws:s3:::shop-backups/*",
        },
      ],
    },
  },
});
```

Deploy changes the document in place. A new `PolicyName` or `UserName` creates the new policy before it deletes the old one.

Deploy fails if the user already has a policy with the name. IAM can't check this itself, so **don't let another tool write a policy with the same name during a deploy**. Deploy could overwrite it.

| Parameter | Description |
| :--- | :--- |
| `UserName` | Required. The name of the user |
| `PolicyName` | Required. 1 to 128 letters, digits and `_+=,.@-` |
| `PolicyDocument` | Required. The policy as an object. All policies of a user together can have 2,048 characters |

## Access key

> **Access keys are Untested**, as the [note above](#aws-iam) explains.

An access key works until you delete it. Use a role instead where you can. Where you can't, store the secret in the same deploy, such as in a [`SecureString` parameter](./ssm.md#store-a-secret):

```ts [infra/access.ts]
import { SystemsManagerParameter } from "@notation/aws/resources/ssm";

export const backupKey = new iam.IAMAccessKey("backup:key-1", {
  config: { UserName: backup.outputRef("UserName") },
});

export const backupSecret = new SystemsManagerParameter("backup:secret-1", {
  config: {
    Name: "/shop/prod/backup-secret-1",
    Type: "SecureString",
    Value: backupKey.credentials.SecretAccessKey,
  },
});
```

The output `AccessKeyId` is the public part of the key.

**IAM returns the secret only once, when it creates the key.** State, plans and logs never contain it, so only the deploy that creates the key can pass it on. If that deploy stops before it stores the secret, or you need the secret in another resource later, declare another key.

To rotate the key, or to replace one whose secret you lost:

1. Add an `IAMAccessKey` with a new ID, and a resource that stores its secret, then deploy. A user can have 2 keys.
2. Move every app to the new key.
3. Remove the old key from your code and deploy. Deploy asks you to approve the loss.

If a deploy can't tell whether IAM created a key, it fails and says so. The next deploy creates another key. Check the user's keys, and delete one that nothing uses.

| Parameter | Description |
| :--- | :--- |
| `UserName` | Required. The name of the user. Can't change |
| `Status` | `"Active"` or `"Inactive"`. Without it, deploy leaves the status as it is |

To turn a key off without deleting it, set `Status: "Inactive"`. You can't create a key as inactive. Deploy doesn't change the status of a key that IAM reports as expired.

## Role policy

A role policy belongs to one role. This one lets the workers of a shop read its orders:

```ts [infra/access.ts]
export const readOrders = new iam.IAMRolePolicy("worker:read-orders", {
  config: {
    RoleName: "shop-worker",
    PolicyName: "read-orders",
    PolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: ["dynamodb:GetItem", "dynamodb:Query"],
          Resource: "arn:aws:dynamodb:eu-north-1:123456789012:table/orders",
        },
      ],
    },
  },
});
```

To give permissions to a Lambda function in your code, use its [`policy`](./lambda.md#iam-policies) instead.

It changes and fails in the same way as a [user policy](#user-policy).

| Parameter | Description |
| :--- | :--- |
| `RoleName` | Required. The name of the role |
| `PolicyName` | Required. 1 to 128 letters, digits and `_+=,.@-` |
| `PolicyDocument` | Required. The policy as an object. All inline policies of a role together can have 10,240 characters |

## Instance profile

An instance profile gives a role to the EC2 instances that use it. The role must allow `ec2.amazonaws.com` to assume it:

```ts [infra/servers.ts]
import { iam } from "@notation/aws/resources";

export const web = new iam.IAMInstanceProfile("web", {
  config: {
    InstanceProfileName: "shop-web",
    RoleName: "shop-web-server",
  },
});
```

**Instances lose their AWS permissions when you delete the profile or remove its role.** IAM doesn't check whether an instance uses the profile. Move the instances to another profile first.

IAM can't swap roles in one step, so a profile has no role for a moment when `RoleName` changes. Instances can keep the old role for a while. To apply the change, stop and start them.

If IAM doesn't find the new role, deploy tries again for about 20 seconds, and the profile has no role during that time. If IAM still doesn't accept the new role, deploy adds the old one again and fails. This needs `PassRole` for the old role too. If the old role can't be added either, the error says that the profile may have no role. Fix the cause and deploy again, or add a role to the profile yourself.

Deploy never deletes the role. It refuses a change of `Path`, because IAM can't change it. A new `InstanceProfileName` creates the new profile before it deletes the old one.

| Parameter | Description |
| :--- | :--- |
| `InstanceProfileName` | Required. 1 to 128 letters, digits and `_+=,.@-` |
| `RoleName` | The name of the role. Without it, the profile has no role, and deploy removes one that was added outside Notation |
| `Path` | Starts and ends with a slash. Defaults to `/` |
| `Tags` | Up to 50 tags as an object |

The outputs are `Arn` and `InstanceProfileId`.

## OpenID Connect provider

An OpenID Connect provider lets workloads outside AWS assume a role without an access key. This one is for GitHub Actions:

```ts [infra/ci.ts]
import { iam } from "@notation/aws/resources";

export const github = new iam.IAMOpenIdConnectProvider("github", {
  config: {
    Url: "https://token.actions.githubusercontent.com",
    ClientIDList: ["sts.amazonaws.com"],
  },
});
```

**The provider alone gives no access.** The trust policy of a role decides which tokens can assume it. Name the output `Arn` there, and limit the token's subject to your repository.

After you delete the provider, nobody can assume a role through it. IAM leaves the trust policies as they are.

| Parameter | Description |
| :--- | :--- |
| `Url` | Required. The issuer of the tokens. It starts with `https://` and can't have a query. It can't change |
| `ClientIDList` | Up to 100 audiences that a token can be for |
| `ThumbprintList` | Up to 5 certificate thumbprints, each of 40 characters in lower case. Without it, IAM chooses one. If you remove it from your code, IAM keeps the last thumbprints |
| `Tags` | Up to 50 tags as an object |

Notation doesn't manage trusted identity propagation, which is the context provider and the IAM Identity Center instance.

## SAML provider

A SAML provider lets the users of a company directory assume a role. Download the metadata file from your identity provider:

```ts [infra/sign-in.ts]
import { readFileSync } from "node:fs";
import { iam } from "@notation/aws/resources";

export const directory = new iam.IAMSamlProvider("directory", {
  config: {
    Name: "shop-directory",
    SAMLMetadataDocument: readFileSync("saml-metadata.xml", "utf8"),
  },
});
```

The metadata expires at the time in the output `ValidUntil`. Replace the file before then and deploy. After you delete the provider, nobody can assume a role through it.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 1 to 128 letters, digits and `_.-`. It can't change |
| `SAMLMetadataDocument` | Required. The XML metadata, from 1,000 to 10,000,000 characters |
| `Tags` | Up to 50 tags as an object |

The other output is `Arn`. Notation doesn't manage encrypted assertions, their private keys or trusted identity propagation. Don't use this class for a provider with encrypted assertions, because AWS doesn't say whether an update of the metadata keeps the private keys.

## Workload identity provider

A workload identity provider is an issuer in IAM that gives identities to your workloads:

```ts [infra/identity.ts]
import { iam } from "@notation/aws/resources";

export const payments = new iam.IAMWorkloadIdentityProvider("identity:payments", {
  config: {
    ProviderName: "payments",
    Description: "Identities of the payment services",
    Scheme: "SPIFFE",
    WorkloadIdentityDomain: "payments.example.com",
  },
});

export const paymentsArn = payments.outputRef("Arn");
```

| Parameter | Description |
| :--- | :--- |
| `ProviderName` | Required. 1 to 128 letters, digits and `_.-` |
| `Scheme` | Required. `"NONE"` or `"SPIFFE"` |
| `Description` | Up to 255 characters |
| `WorkloadIdentityDomain` | The domain of the identities, up to 64 characters |
| `ResourceScope` | `"ACCOUNT"` by default, or `"ORGANIZATION"`, which needs IAM's organization-level resources |

- **Nothing can change after the create.** Deploy refuses a change of a parameter, and can't see whether one differs from your code. It only checks that the provider still exists.
- **Deleting the provider deletes its signing keys and its issuer**, so the identities that it signed can no longer be checked. First remove its templates and X.509 signers.
- IAM deletes the provider in the background, and deploy waits until it is gone. If it takes too long, check in IAM whether the deletion failed.
- The resource doesn't manage tags, templates, resource policies or X.509 signers.

## AWS permissions

Deploy needs these `iam` actions for each resource that you use:

| Resource | Actions |
| :--- | :--- |
| Policy | `CreatePolicy`, `GetPolicy`, `GetPolicyVersion`, `CreatePolicyVersion`, `DeletePolicyVersion`, `DeletePolicy`, `TagPolicy`, `UntagPolicy` |
| Policy version | `CreatePolicyVersion`, `GetPolicyVersion`, `DeletePolicyVersion` |
| Group | `CreateGroup`, `GetGroup`, `UpdateGroup`, `DeleteGroup` |
| Group policy | `PutGroupPolicy`, `GetGroupPolicy`, `DeleteGroupPolicy` |
| User | `CreateUser`, `GetUser`, `UpdateUser`, `DeleteUser`, `TagUser`, `UntagUser`, `PutUserPermissionsBoundary`, `DeleteUserPermissionsBoundary` |
| User policy | `PutUserPolicy`, `GetUserPolicy`, `DeleteUserPolicy` |
| Access key | `CreateAccessKey`, `ListAccessKeys`, `UpdateAccessKey`, `DeleteAccessKey` |
| Role policy | `PutRolePolicy`, `GetRolePolicy`, `DeleteRolePolicy` |
| Instance profile | `CreateInstanceProfile`, `GetInstanceProfile`, `AddRoleToInstanceProfile`, `RemoveRoleFromInstanceProfile`, `DeleteInstanceProfile`, `TagInstanceProfile`, `UntagInstanceProfile`, and `PassRole` for the role, and for the old one when it changes |
| OpenID Connect provider | `CreateOpenIDConnectProvider`, `GetOpenIDConnectProvider`, `AddClientIDToOpenIDConnectProvider`, `RemoveClientIDFromOpenIDConnectProvider`, `UpdateOpenIDConnectProviderThumbprint`, `DeleteOpenIDConnectProvider`, `TagOpenIDConnectProvider`, `UntagOpenIDConnectProvider` |
| SAML provider | `CreateSAMLProvider`, `GetSAMLProvider`, `UpdateSAMLProvider`, `DeleteSAMLProvider`, `TagSAMLProvider`, `UntagSAMLProvider` |
| Workload identity provider | `CreateWorkloadIdentityProvider`, `GetWorkloadIdentityProvider`, `DeleteWorkloadIdentityProvider` |

**Anyone with these permissions can give themselves more access.** Limit `Resource` to the names and paths that you deploy.
