# AWS IAM

IAM decides who can do what in your AWS account. Use these classes for permissions that several users or roles share, and for the identity providers that they sign in with.

| Class                                                               | Manages                                                       | Status       |
| :------------------------------------------------------------------ | :------------------------------------------------------------ | :----------- |
| [`IAMPolicy`](#policy)                                              | A policy that you can attach to users, groups and roles       | Tested       |
| [`IAMPolicyVersion`](#policy-version)                               | Another version of a policy                                   | Tested       |
| [`IAMRole`](#role)                                                  | An identity that AWS services, users and workloads can assume | Tested       |
| [`IAMGroup`](#group)                                                | A group of users                                              | Tested       |
| [`IAMGroupPolicy`](#group-policy)                                   | A policy that is part of a group                              | Tested       |
| [`IAMUser`](#user)                                                  | A user, without a password or keys                            | Tested       |
| [`IAMUserPolicy`](#user-policy)                                     | A policy that is part of a user                               | Tested       |
| [`IAMAccessKey`](#access-key)                                       | A long-term access key of a user                              | Tested       |
| [`IAMSSHPublicKey`](#ssh-public-key)                                | An SSH key of a user for CodeCommit                           | Tested       |
| [`IAMSigningCertificate`](#signing-certificate)                     | A certificate with which a user signs requests                | **Untested** |
| [`IAMGroupMembership`](#group-membership)                           | A user in a group                                             | Tested       |
| [`IAMUserPolicyAttachment`](#attach-a-policy)                       | A managed policy of a user                                    | Tested       |
| [`IAMGroupPolicyAttachment`](#attach-a-policy)                      | A managed policy of a group                                   | Tested       |
| [`IAMServiceLinkedRole`](#service-linked-role)                      | A role that an AWS service uses                               | Tested       |
| [`IAMRolePolicy`](#role-policy)                                     | A policy that is part of a role                               | Tested       |
| [`IAMInstanceProfile`](#instance-profile)                           | The role that EC2 instances get                               | Tested       |
| [`IAMOpenIdConnectProvider`](#openid-connect-provider)              | An OpenID Connect provider, such as GitHub Actions            | Tested       |
| [`IAMSamlProvider`](#saml-provider)                                 | A SAML 2.0 provider                                           | Tested       |
| [`IAMWorkloadIdentityProvider`](#workload-identity-provider)        | An issuer of workload identities                              | **Untested** |
| [`IAMServerCertificate`](#server-certificate)                       | A TLS certificate that you upload                             | **Untested** |
| [`IAMAccountAlias`](#account-alias)                                 | The name in the sign-in address of the AWS account            | **Untested** |
| [`IAMAccountPasswordPolicy`](#password-policy)                      | The rules for the passwords of IAM users                      | **Untested** |
| [`IAMOutboundWebIdentityFederation`](#outbound-identity-federation) | Tokens with which your apps sign in to other services         | **Untested** |

> **Untested resources only follow AWS's documentation.** Try them on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them.

A Lambda function already gets its own role, so you don't need `IAMRole` for it. To give it permissions, see [IAM policies](./lambda.md#iam-policies) of Lambda.

Deploy fails if a policy, role, group, user, instance profile, provider or server certificate with the same name already exists. It never takes over or deletes one that it didn't create.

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

`IAMPolicy` doesn't attach the policy. [Attach it](#attach-a-policy) to a user or a group with the output `Arn`. To attach it to a role, use another tool.

**A change of `PolicyDocument` applies at once to everyone who has the policy.** IAM can't edit a document, so deploy makes a new version the default, and then deletes the version that was the default before. If someone changed the default version outside Notation, deploy replaces that one in the same way. It never deletes the other versions. A policy can have 5 versions, so if other tools made 4 more, delete one before you change the document.

These changes are different:

| Change                  | What happens                                                                                                   |
| :---------------------- | :------------------------------------------------------------------------------------------------------------- |
| `PolicyName`            | Deploy creates a new policy, then deletes the old one. IAM refuses the delete while the old policy is attached |
| `Path` or `Description` | Deploy refuses it, because IAM can't change them. Declare a policy with another ID and name                    |

Before you delete a policy, detach it everywhere and delete its other versions. IAM refuses the delete otherwise.

| Parameter        | Description                                                                                                       |
| :--------------- | :---------------------------------------------------------------------------------------------------------------- |
| `PolicyName`     | Required. 1 to 128 letters, digits and `_+=,.@-`. It must be unique in the account, whatever its letter case      |
| `PolicyDocument` | Required. The policy as an object, with up to 6,144 characters. `Resource` can contain outputs of other resources |
| `Path`           | Starts and ends with a slash, such as `/shop/`. Defaults to `/`                                                   |
| `Description`    | Up to 1,000 characters                                                                                            |
| `Tags`           | Up to 50 tags as an object. A key can't start with `aws:`                                                         |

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

**A change of `PolicyArn` or `PolicyDocument` replaces the version.** Deploy deletes the old version, then creates one with a new number. IAM refuses to delete the default version, so nobody loses access. If someone made the version the default, the deploy fails and keeps it. Choose another default before you change the version or remove it from your code.

To keep the old version, declare another one with a new resource ID. A policy can have 5 versions.

Live tests on AWS cover the create, a replacement, a version that someone deleted, and a version that someone made the default. They don't cover a policy that already has 5 versions. Deploy doesn't compare the document with AWS, because a version can't change there.

Don't make a version the default if an `IAMPolicy` in your code manages the policy. The next deploy would put back the document from your code and delete the version.

## Role

AWS services, users and workloads assume a role to get temporary credentials. The trust policy of the role says who can assume it. This role is for EC2 instances:

```ts [infra/servers.ts]
import { iam } from "@notation/aws/resources";

export const server = new iam.IAMRole("server", {
  config: {
    RoleName: "shop-web-server",
    AssumeRolePolicyDocument: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "ec2.amazonaws.com" },
          Action: "sts:AssumeRole",
        },
      ],
    }),
    PermissionsBoundary: {
      PermissionsBoundaryArn: "arn:aws:iam::aws:policy/ReadOnlyAccess",
    },
  },
});
```

**A new role has no permissions.** `IAMRole` doesn't manage the policies of the role. Add inline policies with [`IAMRolePolicy`](#role-policy), and attach managed policies with another tool. A permissions boundary grants nothing. It only limits what the policies can grant. Without `PermissionsBoundary`, deploy removes a boundary that was added outside Notation.

Deploy changes the trust policy, the description, the session limits, the boundary and the tags in place. AWS services can take a few seconds to see a change or a new role.

**Deploy refuses a new `RoleName` or `Path`, because only a new role can have it.** To replace the role anyway, pass both `--replace` and `--override-loss-protection` with its ID, and approve the loss. Deploy then deletes the old role before it creates the new one:

- Deploy also deletes and creates again each `IAMRolePolicy` that takes its `RoleName` from the role. IAM refuses to delete a role that has any other policy or is in an instance profile. Deploy then fails and the old role stays. To move to a new name without a gap, declare a second role with another ID and name, move everything to it, and then remove the first one.
- A role that is created again with the same name gets a new `RoleId`. Policies of other resources that name the old role stop matching, so save them again.

The same applies when you remove the role from your code. If you remove such an `IAMRolePolicy` too, deploy deletes it before the role. Remove the other policies and take it out of its instance profiles first.

| Parameter                  | Description                                                                                                                                                                                                      |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RoleName`                 | Required. 1 to 64 letters, digits and `_+=,.@-`. It must be unique in the account, whatever its letter case                                                                                                      |
| `AssumeRolePolicyDocument` | Required. The trust policy as a JSON string, with up to 2,048 characters by default. White space outside strings doesn't count                                                                                   |
| `Path`                     | Starts and ends with a slash, such as `/shop/`. Defaults to `/`                                                                                                                                                  |
| `Description`              | Up to 1,000 characters                                                                                                                                                                                           |
| `MaxSessionDuration`       | The longest session in seconds, from 3,600 to 43,200. Defaults to 3,600                                                                                                                                          |
| `MaxSigninSessionDuration` | The longest session of `aws login` in seconds, from 3,600 to 7,776,000. Without it, IAM uses `MaxSessionDuration`. Deploy can't remove it once it is set, so set it to the value of `MaxSessionDuration` instead |
| `PermissionsBoundary`      | An object with the `PermissionsBoundaryArn` of a managed policy                                                                                                                                                  |
| `Tags`                     | Up to 50 tags as an object. Keys that differ only in letter case count as the same key                                                                                                                           |

The outputs are `Arn` and `RoleId`.

## Group

```ts [infra/access.ts]
import { iam } from "@notation/aws/resources";

export const support = new iam.IAMGroup("support", {
  config: { GroupName: "shop-support" },
});
```

`IAMGroup` doesn't manage the users of the group or the policies attached to it. Add them with a [group membership](#group-membership) and a [policy attachment](#attach-a-policy). Deploy deletes those in your code before the group. Remove all others first, because IAM refuses the delete otherwise.

Deploy refuses a new `GroupName`, because the new group would have no users. Declare a group with another ID and name, and move the users to it. A new `Path` changes the group in place, and also its `Arn`. **Policies that name the old ARN stop matching the group.**

| Parameter   | Description                                      |
| :---------- | :----------------------------------------------- |
| `GroupName` | Required. 1 to 128 letters, digits and `_+=,.@-` |
| `Path`      | Starts and ends with a slash. Defaults to `/`    |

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

| Parameter        | Description                                                                                   |
| :--------------- | :-------------------------------------------------------------------------------------------- |
| `GroupName`      | Required. The name of the group                                                               |
| `PolicyName`     | Required. 1 to 128 letters, digits and `_+=,.@-`                                              |
| `PolicyDocument` | Required. The policy as an object. All policies of a group together can have 5,120 characters |

## User

Create a user for an app that runs outside AWS and can't use a role:

```ts [infra/access.ts]
import { iam } from "@notation/aws/resources";

export const backup = new iam.IAMUser("backup", {
  config: { UserName: "shop-backup", Tags: { team: "shop" } },
});
```

The new user has no password, keys or permissions. Give it permissions with a [user policy](#user-policy), an [attached policy](#attach-a-policy) or a [group](#group-membership), and a key with an [access key](#access-key). Notation doesn't manage its password or MFA devices.

**Deploy removes a permissions boundary or a tag that isn't in your code.** If someone else sets the user's boundary, add it to your code first.

Deploy refuses a new `UserName`, because the new user would have none of the old one's keys, groups and policies. A new `Path` changes the user in place, and also its `Arn`. **Policies that name the old ARN stop matching the user.**

IAM refuses to delete a user that still has a password, keys, MFA devices, groups or policies. Deploy deletes the policies, attachments, memberships and access keys of the user that are in your code first. Remove everything else with another tool.

| Parameter             | Description                                                                                                   |
| :-------------------- | :------------------------------------------------------------------------------------------------------------ |
| `UserName`            | Required. 1 to 64 letters, digits and `_+=,.@-`. It must be unique in the account, whatever its letter case   |
| `Path`                | Starts and ends with a slash. Defaults to `/`                                                                 |
| `PermissionsBoundary` | The ARN of the managed policy that limits what the user can do. Without it, or with `null`, the user has none |
| `Tags`                | Up to 50 tags as an object. A key can't start with `aws:`                                                     |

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

| Parameter        | Description                                                                                  |
| :--------------- | :------------------------------------------------------------------------------------------- |
| `UserName`       | Required. The name of the user                                                               |
| `PolicyName`     | Required. 1 to 128 letters, digits and `_+=,.@-`                                             |
| `PolicyDocument` | Required. The policy as an object. All policies of a user together can have 2,048 characters |

## Access key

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

| Parameter  | Description                                                               |
| :--------- | :------------------------------------------------------------------------ |
| `UserName` | Required. The name of the user. Can't change                              |
| `Status`   | `"Active"` or `"Inactive"`. Without it, deploy leaves the status as it is |

To turn a key off without deleting it, set `Status: "Inactive"`. You can't create a key as inactive. Deploy doesn't change the status of a key that IAM reports as expired.

**Deploy refuses to replace a key**, such as after a change of `UserName`, because apps that use the old key would lose access.

Live tests on AWS sign in with a new key, check that the state doesn't contain the secret, turn a key off and on, and create a key again after someone deleted it. They also test that deploy refuses a replacement. They don't cover an expired key or a create whose answer is lost.

## SSH public key

With an SSH key, a user signs in to CodeCommit from a Git client:

```ts [infra/access.ts]
import { readFileSync } from "node:fs";

export const laptop = new iam.IAMSSHPublicKey("ana:laptop", {
  config: {
    UserName: "ana",
    SSHPublicKeyBody: readFileSync("keys/ana.pub", "utf8"),
  },
});
```

The output `SSHPublicKeyId` is the user name that the Git client needs. `Fingerprint` is the MD5 digest of the key.

| Parameter          | Description                                                                      |
| :----------------- | :------------------------------------------------------------------------------- |
| `UserName`         | Required and fixed. The name of the user                                         |
| `SSHPublicKeyBody` | Required and fixed. The public key as `ssh-rsa` or PEM, with at least 2,048 bits |
| `Status`           | `"Active"` or `"Inactive"`. Without it, deploy leaves the status as it is        |

- **Use only the public key.** Deploy refuses a private one, because the state holds this value as plain text.
- **Deploy refuses to replace a key**, because a deleted key never gets its ID back. To use another key or user, declare another key with a new ID, move the Git clients to it, and then remove the old one. A user can have 5 keys.
- You can't create a key as inactive. Deploy doesn't change the status of a key that IAM reports as expired.
- IAM refuses a key that the user already has. If a deploy was interrupted and the next one reports a duplicate, delete the key in IAM and deploy again.

Live tests on AWS cover an `ssh-rsa` key: its upload, a change of its status, a key that someone deleted, a duplicate and a refused replacement. They don't cover a key in PEM format, an expired key, or signing in to CodeCommit.

## Signing certificate

> **Signing certificates are Untested**, as the [note above](#aws-iam) explains.

Some older AWS tools sign their requests with an X.509 certificate instead of an access key:

```ts [infra/access.ts]
export const signer = new iam.IAMSigningCertificate("ana:signer", {
  config: {
    UserName: "ana",
    CertificateBody: readFileSync("certs/ana.pem", "utf8"),
  },
});
```

`CertificateBody` is the certificate in PEM format. Its private key stays with you, and deploy refuses a value that contains one. `UserName`, `Status` and the rules for a replacement and a duplicate are the same as for an [SSH public key](#ssh-public-key). A user can have 2 certificates. The output `CertificateId` is the ID that IAM gives the certificate.

## Group membership

This puts the user `backup` into the group `support`:

```ts [infra/access.ts]
export const backupInSupport = new iam.IAMGroupMembership("support:backup", {
  config: {
    GroupName: support.outputRef("GroupName"),
    UserName: backup.outputRef("UserName"),
  },
});
```

The user gets all permissions of the group, and loses them when you remove the resource. The resource covers one user in one group. Deploy leaves other users of the group, and other groups of the user, as they are. A user can be in 10 groups.

| Parameter   | Description                                                                  |
| :---------- | :--------------------------------------------------------------------------- |
| `GroupName` | Required and fixed. The name of the group, in the same letter case as in IAM |
| `UserName`  | Required and fixed. The name of the user                                     |

**Deploy refuses to replace a membership**, because the user would lose the permissions of the group. To move a user to another group, add a membership with a new ID, deploy, and then remove the old one.

Deploy fails if the user is already in the group. If someone adds the user between that check and the create, deploy takes the membership for its own, and later removes it. If a deploy is interrupted during the create, the next one refuses the membership that it finds. Remove the user from the group if the membership is yours, then deploy again.

Live tests on AWS cover the create, a user that someone removed from the group, a membership that exists and a refused replacement. They don't check what the user can do in the group.

## Attach a policy

`IAMUserPolicyAttachment` gives a managed policy to a user, and `IAMGroupPolicyAttachment` gives one to all users of a group:

```ts [infra/access.ts]
export const supportReadsFiles = new iam.IAMGroupPolicyAttachment(
  "support:read-files",
  {
    config: {
      GroupName: support.outputRef("GroupName"),
      PolicyArn: readFiles.outputRef("Arn"),
    },
  },
);

export const backupReads = new iam.IAMUserPolicyAttachment("backup:read-only", {
  config: {
    UserName: backup.outputRef("UserName"),
    PolicyArn: "arn:aws:iam::aws:policy/ReadOnlyAccess",
  },
});
```

| Parameter                 | Description                                                              |
| :------------------------ | :----------------------------------------------------------------------- |
| `UserName` or `GroupName` | Required and fixed. The name, not the ARN                                |
| `PolicyArn`               | Required and fixed. The whole ARN of a policy from your code or from AWS |

Deploy leaves the other policies of the user or the group attached. A user can have 10 managed policies by default, and so can a group.

**Deploy refuses to replace an attachment**, because the user or the group would lose the permissions of the policy. To attach another policy instead, add an attachment with a new ID, deploy, and then remove the old one. **Deploy can't rename an `IAMPolicy` while an attachment uses it**, because that would replace the attachment.

Deploy fails if the policy is already attached. If someone attaches it between that check and the create, deploy takes the attachment for its own, and later detaches it. If a deploy is interrupted during the create, the next one refuses the attachment that it finds. Detach the policy if the attachment is yours, then deploy again.

Live tests on AWS attach policies from your own account. They cover the create, a policy that someone detached, an attachment that exists and a refused replacement. They don't cover policies from AWS, or what the user or the group can do with the policy.

## Service-linked role

Some AWS services work in your account through a role of their own. The service defines what the role can do. **Most services create their role when you first use them**, so declare it only if a service tells you to create it:

```ts [infra/access.ts]
export const autoScalingRole = new iam.IAMServiceLinkedRole("auto-scaling", {
  config: {
    AWSServiceName: "autoscaling.amazonaws.com",
    CustomSuffix: "shop",
    Description: "Auto Scaling groups of the shop",
  },
});
```

| Parameter        | Description                                                                                                                                   |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `AWSServiceName` | Required and fixed. The service that uses the role                                                                                            |
| `CustomSuffix`   | Fixed. The end of the role's name, for a second role of the same service. 1 to 64 letters, digits and `_+=,.@-`. Only some services accept it |
| `Description`    | Up to 1,000 Latin characters. Without it, deploy leaves the description as it is. Once set, it can't be removed, but it can be `""`           |

The outputs are `RoleName` and `Arn`.

- **The role belongs to the whole account.** Other apps and stages can rely on it, so declare it in one place. Deploy asks you to approve its deletion.
- Deploy fails if the account has the role, and never takes it over. Leave the role out of your code then. If a deploy was interrupted during the create, it may have made the role. Delete the role in IAM and deploy again.
- Deploy waits until the service has agreed to the deletion. If something still uses the role, the deletion fails and the error names what the service reports. Delete that first.
- **Deploy refuses to replace the role**, such as after a change of `CustomSuffix`, because the service would lose it. Declare another role with a new ID instead.
- Notation doesn't manage the tags of the role.

Live tests on AWS cover a role of EC2 Auto Scaling with a `CustomSuffix`: a change of its description, its deletion, a role that exists and a refused replacement. They don't cover other services, a role without a suffix, or the deletion of a role that is in use.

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

| Parameter        | Description                                                                                          |
| :--------------- | :--------------------------------------------------------------------------------------------------- |
| `RoleName`       | Required. The name of the role, such as `server.outputRef("RoleName")` of an [`IAMRole`](#role)      |
| `PolicyName`     | Required. 1 to 128 letters, digits and `_+=,.@-`                                                     |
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

Deploy never deletes the role. It refuses a change of `Path`, because IAM can't change it. After you approve it, a new `InstanceProfileName` creates the new profile before it deletes the old one.

| Parameter             | Description                                                                                                       |
| :-------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `InstanceProfileName` | Required. 1 to 128 letters, digits and `_+=,.@-`                                                                  |
| `RoleName`            | The name of the role. Without it, the profile has no role, and deploy removes one that was added outside Notation |
| `Path`                | Starts and ends with a slash. Defaults to `/`                                                                     |
| `Tags`                | Up to 50 tags as an object                                                                                        |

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

After you delete the provider, nobody can assume a role through it. IAM leaves the trust policies as they are. **Deploy refuses to replace the provider** for the same reason. For another `Url`, declare a provider with a new ID, name it in the trust policies, and then remove the old one.

| Parameter        | Description                                                                                                                                                                                                                                     |
| :--------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Url`            | Required. The issuer of the tokens. It starts with `https://` and can't have a query. It can't change                                                                                                                                           |
| `ClientIDList`   | Up to 100 audiences that a token can be for                                                                                                                                                                                                     |
| `ThumbprintList` | Up to 5 certificate thumbprints, each of 40 characters in lower case. Without it, IAM connects to the issuer and chooses one, so the deploy fails if it can't reach the issuer. If you remove it from your code, IAM keeps the last thumbprints |
| `Tags`           | Up to 50 tags as an object                                                                                                                                                                                                                      |

Notation doesn't manage trusted identity propagation, which is the context provider and the IAM Identity Center instance.

Live tests on AWS cover a provider with `ThumbprintList`: changes of its audiences, thumbprints and tags, a provider that someone deleted, a URL that is taken and a refused replacement. They don't cover a provider without `ThumbprintList`, or a role that a token assumes.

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

The metadata expires at the time in the output `ValidUntil`. Replace the file before then and deploy. After you delete the provider, nobody can assume a role through it. **Deploy refuses to replace the provider** for the same reason. For another `Name`, declare a provider with a new ID, name it in the trust policies, and then remove the old one.

| Parameter              | Description                                                     |
| :--------------------- | :-------------------------------------------------------------- |
| `Name`                 | Required. 1 to 128 letters, digits and `_.-`. It can't change   |
| `SAMLMetadataDocument` | Required. The XML metadata, from 1,000 to 10,000,000 characters |
| `Tags`                 | Up to 50 tags as an object                                      |

The other output is `Arn`. Notation doesn't manage encrypted assertions, their private keys or trusted identity propagation. Don't use this class for a provider with encrypted assertions, because AWS doesn't say whether an update of the metadata keeps the private keys.

Live tests on AWS cover changes of the metadata and the tags, a provider that someone deleted, a name that is taken and a refused replacement. They don't cover a user who signs in, or metadata that has expired.

## Workload identity provider

A workload identity provider is an issuer in IAM that gives identities to your workloads:

```ts [infra/identity.ts]
import { iam } from "@notation/aws/resources";

export const payments = new iam.IAMWorkloadIdentityProvider(
  "identity:payments",
  {
    config: {
      ProviderName: "payments",
      Description: "Identities of the payment services",
      Scheme: "SPIFFE",
      WorkloadIdentityDomain: "payments.example.com",
    },
  },
);

export const paymentsArn = payments.outputRef("Arn");
```

| Parameter                | Description                                                                                 |
| :----------------------- | :------------------------------------------------------------------------------------------ |
| `ProviderName`           | Required. 1 to 128 letters, digits and `_.-`                                                |
| `Scheme`                 | Required. `"NONE"` or `"SPIFFE"`                                                            |
| `Description`            | Up to 255 characters                                                                        |
| `WorkloadIdentityDomain` | The domain of the identities, up to 64 characters                                           |
| `ResourceScope`          | `"ACCOUNT"` by default, or `"ORGANIZATION"`, which needs IAM's organization-level resources |

- **Nothing can change after the create.** Deploy refuses a change of a parameter, and can't see whether one differs from your code. It only checks that the provider still exists.
- **Deleting the provider deletes its signing keys and its issuer**, so the identities that it signed can no longer be checked. First remove its templates and X.509 signers.
- IAM deletes the provider in the background, and deploy waits until it is gone. If it takes too long, check in IAM whether the deletion failed.
- The resource doesn't manage tags, templates, resource policies or X.509 signers.

## Server certificate

Use a server certificate only where AWS Certificate Manager isn't available. Keep the private key in a [credential source](../../core/secrets.md), so that it never reaches the state:

```ts [infra/certificate.ts]
import { readFileSync } from "node:fs";
import { iam } from "@notation/aws/resources";
import { sources } from "@notation/std/resources";

const key = new sources.Env("certificate-key", {
  config: { key: "SHOP_TLS_KEY", track: "hmac" },
});

export const shop = new iam.IAMServerCertificate("certificate:shop", {
  config: {
    ServerCertificateName: "shop-2027",
    CertificateBody: readFileSync("certs/shop.pem", "utf8"),
    CertificateChain: readFileSync("certs/chain.pem", "utf8"),
    PrivateKey: key.credentials.value,
  },
});
```

Set `NOTATION_TRACK_KEY` too, which `track: "hmac"` needs.

| Parameter               | Description                                                                          |
| :---------------------- | :----------------------------------------------------------------------------------- |
| `ServerCertificateName` | Required and fixed. 1 to 128 letters, digits and `_+=,.@-`                           |
| `CertificateBody`       | Required and fixed. The certificate in PEM format                                    |
| `PrivateKey`            | Required and fixed. The private key in PEM format, without a password                |
| `CertificateChain`      | Fixed. The certificates of the issuers in PEM format                                 |
| `Path`                  | `"/"` by default. For CloudFront, it must start with `/cloudfront/` and end with `/` |

- **Deleting the certificate deletes its private key from IAM**, and AWS can't give it back. Keep a copy.
- **A load balancer that still uses a deleted certificate might stop accepting traffic.** Point it to another certificate first.
- To renew a certificate, declare another one with a new ID and a new name. Then move the load balancers to it, and remove the old one.
- Notation doesn't manage the tags.

## Account alias

> **The account alias is Untested**, as the [note above](#aws-iam) explains.

The alias replaces the number of your AWS account in its sign-in address, such as `https://shop-prod.signin.aws.amazon.com/console`:

```ts [infra/account.ts]
import { iam } from "@notation/aws/resources";

export const alias = new iam.IAMAccountAlias("account:alias", {
  config: { AccountAlias: "shop-prod" },
});
```

An alias has 3 to 63 lowercase letters, digits and single hyphens. No other AWS account can have the same one.

**An AWS account has only one alias, so declare it in one stage of one app.** Deploy fails if the account has an alias already. If someone sets one between that check and the create, deploy replaces it.

**When you change or remove the alias, the old sign-in address stops working**, and another AWS account can take the name. If someone changes the alias outside deploy, the next deploy sets yours again, but a destroy leaves the other one in place.

## Password policy

> **The password policy is Untested**, as the [note above](#aws-iam) explains.

These rules apply to the passwords of all IAM users in the AWS account, but not to the root user:

```ts [infra/account.ts]
export const passwords = new iam.IAMAccountPasswordPolicy("account:passwords", {
  config: {
    MinimumPasswordLength: 14,
    RequireSymbols: true,
    RequireNumbers: true,
    RequireUppercaseCharacters: true,
    RequireLowercaseCharacters: true,
    AllowUsersToChangePassword: true,
    PasswordReusePrevention: 5,
  },
});
```

| Parameter                                                                                      | Description                                                                                         | Without it |
| :--------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------- | :--------- |
| `MinimumPasswordLength`                                                                        | 6 to 128                                                                                            | 6          |
| `RequireSymbols`, `RequireNumbers`, `RequireUppercaseCharacters`, `RequireLowercaseCharacters` | Whether a password needs one of these characters                                                    | `false`    |
| `AllowUsersToChangePassword`                                                                   | Whether users can change their own password in the console                                          | `false`    |
| `MaxPasswordAge`                                                                               | 1 to 1,095 days until a password expires                                                            | Never      |
| `PasswordReusePrevention`                                                                      | 1 to 24 earlier passwords that a user can't use again                                               | None       |
| `HardExpiry`                                                                                   | Whether an expired password locks the user out of the console until an administrator sets a new one | `false`    |

**The policy replaces the whole default policy of AWS.** The last column applies to each rule that you leave out, so a short config can make passwords weaker. List every rule that you need.

**A lower `MaxPasswordAge` can expire existing passwords at once.** With `HardExpiry`, this can lock out every user, including the one that deploys.

- An AWS account has only one policy. Deploy fails if there is one already. If someone sets one between that check and the create, deploy overwrites it.
- An update keeps a rule that someone else set and that your code never had. If you remove a rule from your code, the last column applies again.
- When you remove the resource, the default policy of AWS applies again.

## Outbound identity federation

> **Outbound identity federation is Untested**, as the [note above](#aws-iam) explains.

With this, the roles and users of your AWS account can get short-lived tokens from AWS, and sign in to another service without a stored secret:

```ts [infra/account.ts]
export const issuer = new iam.IAMOutboundWebIdentityFederation(
  "account:issuer",
);
```

The output `IssuerIdentifier` is the URL of the issuer. Register it in the other service, so that it trusts the tokens.

An AWS account has one issuer. Deploy fails if the federation is already on.

**When you remove the resource, no app in the AWS account can get a new token.** The tokens that AWS has already issued still work until they expire. Whether the issuer has the same URL when you turn it on again is: Not known.

## AWS permissions

Deploy needs these `iam` actions for each resource that you use:

| Resource                     | Actions                                                                                                                                                                                                                                                                      |
| :--------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Policy                       | `CreatePolicy`, `GetPolicy`, `GetPolicyVersion`, `CreatePolicyVersion`, `DeletePolicyVersion`, `DeletePolicy`, `TagPolicy`, `UntagPolicy`                                                                                                                                    |
| Policy version               | `CreatePolicyVersion`, `GetPolicyVersion`, `DeletePolicyVersion`                                                                                                                                                                                                             |
| Role                         | `CreateRole`, `GetRole`, `UpdateRole`, `UpdateAssumeRolePolicy`, `DeleteRole`, `TagRole`, `UntagRole`, `PutRolePermissionsBoundary`, `DeleteRolePermissionsBoundary`                                                                                                         |
| Group                        | `CreateGroup`, `GetGroup`, `UpdateGroup`, `DeleteGroup`                                                                                                                                                                                                                      |
| Group policy                 | `PutGroupPolicy`, `GetGroupPolicy`, `DeleteGroupPolicy`                                                                                                                                                                                                                      |
| User                         | `CreateUser`, `GetUser`, `UpdateUser`, `DeleteUser`, `TagUser`, `UntagUser`, `PutUserPermissionsBoundary`, `DeleteUserPermissionsBoundary`                                                                                                                                   |
| User policy                  | `PutUserPolicy`, `GetUserPolicy`, `DeleteUserPolicy`                                                                                                                                                                                                                         |
| Access key                   | `CreateAccessKey`, `ListAccessKeys`, `UpdateAccessKey`, `DeleteAccessKey`                                                                                                                                                                                                    |
| SSH public key               | `UploadSSHPublicKey`, `GetSSHPublicKey`, `UpdateSSHPublicKey`, `DeleteSSHPublicKey`                                                                                                                                                                                          |
| Signing certificate          | `UploadSigningCertificate`, `ListSigningCertificates`, `UpdateSigningCertificate`, `DeleteSigningCertificate`                                                                                                                                                                |
| Group membership             | `AddUserToGroup`, `ListGroupsForUser`, `RemoveUserFromGroup`                                                                                                                                                                                                                 |
| User policy attachment       | `AttachUserPolicy`, `ListAttachedUserPolicies`, `DetachUserPolicy`                                                                                                                                                                                                           |
| Group policy attachment      | `AttachGroupPolicy`, `ListAttachedGroupPolicies`, `DetachGroupPolicy`                                                                                                                                                                                                        |
| Service-linked role          | `CreateServiceLinkedRole`, `GetRole`, `UpdateRoleDescription`, `DeleteServiceLinkedRole`, `GetServiceLinkedRoleDeletionStatus`, and `PutRolePolicy` for some services                                                                                                        |
| Role policy                  | `PutRolePolicy`, `GetRolePolicy`, `DeleteRolePolicy`                                                                                                                                                                                                                         |
| Instance profile             | `CreateInstanceProfile`, `GetInstanceProfile`, `AddRoleToInstanceProfile`, `RemoveRoleFromInstanceProfile`, `DeleteInstanceProfile`, `TagInstanceProfile`, `UntagInstanceProfile`, and `PassRole` for the role, and for the old one when it changes                          |
| OpenID Connect provider      | `CreateOpenIDConnectProvider`, `GetOpenIDConnectProvider`, `AddClientIDToOpenIDConnectProvider`, `RemoveClientIDFromOpenIDConnectProvider`, `UpdateOpenIDConnectProviderThumbprint`, `DeleteOpenIDConnectProvider`, `TagOpenIDConnectProvider`, `UntagOpenIDConnectProvider` |
| SAML provider                | `CreateSAMLProvider`, `GetSAMLProvider`, `UpdateSAMLProvider`, `DeleteSAMLProvider`, `TagSAMLProvider`, `UntagSAMLProvider`                                                                                                                                                  |
| Workload identity provider   | `CreateWorkloadIdentityProvider`, `GetWorkloadIdentityProvider`, `DeleteWorkloadIdentityProvider`                                                                                                                                                                            |
| Server certificate           | `UploadServerCertificate`, `GetServerCertificate`, `UpdateServerCertificate`, `DeleteServerCertificate`                                                                                                                                                                      |
| Account alias                | `CreateAccountAlias`, `ListAccountAliases`, `DeleteAccountAlias`                                                                                                                                                                                                             |
| Password policy              | `UpdateAccountPasswordPolicy`, `GetAccountPasswordPolicy`, `DeleteAccountPasswordPolicy`                                                                                                                                                                                     |
| Outbound identity federation | `EnableOutboundWebIdentityFederation`, `GetOutboundWebIdentityFederationInfo`, `DisableOutboundWebIdentityFederation`                                                                                                                                                        |

**Anyone with these permissions can give themselves more access.** Limit `Resource` to the names and paths that you deploy.
