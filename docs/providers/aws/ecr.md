# AWS ECR

Amazon ECR stores container images in private repositories. Notation manages a repository, the rules by which ECR deletes its old images, and the policy that says who can use it. It doesn't build or push images, and **it never deletes the images in a repository itself**.

| Class                                                            | Manages                                                                 |
| :--------------------------------------------------------------- | :---------------------------------------------------------------------- |
| [`ECRRepository`](#repository)                                   | A private repository with its settings and tags                         |
| [`ECRLifecyclePolicy`](#lifecycle-policy)                        | The rules by which ECR archives and deletes images                      |
| [`ECRRepositoryPolicy`](#repository-policy)                      | Who can push and pull the images                                        |
| [`ECRPullTimeUpdateExclusion`](#pull-time-exclusion)             | Who can pull images without changing their last pull time. **Untested** |
| [`ECRPullThroughCacheRule`](#pull-through-cache)                 | A prefix whose images come from another registry. **Untested**          |
| [`ECRRepositoryCreationTemplate`](#repository-creation-template) | The settings of repositories that ECR creates itself. **Untested**      |
| [`ECRRegistryPolicy`](#registry-policy)                          | Which accounts can replicate images into your registry. **Untested**    |
| [`ECRRegistryScanningConfiguration`](#registry-scanning)         | How ECR scans images for vulnerabilities. **Untested**                  |
| [`ECRReplicationConfiguration`](#replication)                    | The registries that get a copy of each new image. **Untested**          |

ECR is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ecr")
```

## Repository

Import the classes from the path of the service, `@notation/aws/resources/ecr`:

```ts [infra/images.ts]
import { ECRRepository } from "@notation/aws/resources/ecr";

export const images = new ECRRepository("images", {
  config: {
    RepositoryName: "shop/api",
    ImageTagMutability: "IMMUTABLE_WITH_EXCLUSION",
    ImageTagMutabilityExclusionFilters: [
      { filterType: "WILDCARD", filter: "latest" },
    ],
    Tags: { team: "shop" },
  },
});
```

Here a push can move the tag `latest` to another image, but no other tag. Push images to the address in the output `RepositoryUri`.

| Parameter                            | Description                                                                                                                                                                                    |
| :----------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RepositoryName`                     | Required. 2 to 256 lowercase letters and digits, with `.`, `_`, `__`, `-` or `/` between them                                                                                                  |
| `ImageTagMutability`                 | `"MUTABLE"`, `"IMMUTABLE"`, `"MUTABLE_WITH_EXCLUSION"` or `"IMMUTABLE_WITH_EXCLUSION"`. Defaults to `"MUTABLE"`                                                                                |
| `ImageTagMutabilityExclusionFilters` | Up to 5 filters for the tags that are the exception to one of the last two values                                                                                                              |
| `ImageScanningConfiguration`         | `scanOnPush` says whether ECR scans each image after a push                                                                                                                                    |
| `EncryptionConfiguration`            | `encryptionType` is `"AES256"`, `"KMS"` or `"KMS_DSSE"`, which is only in AWS GovCloud (US). The last two take a `kmsKey`, and use the key that AWS manages without it. Defaults to `"AES256"` |
| `Tags`                               | Up to 50 tags as an object. A key can't start with `aws:`                                                                                                                                      |

The outputs are `RepositoryName`, `RepositoryArn` and `RepositoryUri`. The repository is in the registry of the account that deploys.

**ECR can't change the name or the encryption of a repository.** Deploy refuses such a change, even with `--override-loss-protection`. Declare another repository with its own ID and name instead, and push the images to it.

AWS is replacing `ImageScanningConfiguration` with a setting for the whole registry, which Notation doesn't manage. Deploy leaves the setting alone unless your code sets it. When your code stops setting it, deploy turns the scans off.

`Tags` holds all the tags of the repository. Deploy removes a tag that someone else added, except the `aws:` tags that AWS adds.

### Delete a repository

ECR deletes only a repository without images. If you remove the repository from your code or run [`notation destroy`](../../cli/destroy.md) while it has any, the command fails and the repository stays. Delete the images yourself if you don't need them, then run the command again.

**The command deletes the policies before it tries to delete the repository.** If the repository then stays because it has images, it has no policies. To keep the repository, put it back in your code and deploy, which writes the policies again.

## Lifecycle policy

A lifecycle policy is a list of rules that say which images ECR archives or deletes. This one deletes untagged images after 14 days:

```ts [infra/images.ts]
import { ECRLifecyclePolicy } from "@notation/aws/resources/ecr";

new ECRLifecyclePolicy("images-lifecycle", {
  config: {
    RepositoryName: images.outputRef("RepositoryName"),
    Policy: {
      rules: [
        {
          rulePriority: 1,
          description: "Delete untagged images",
          selection: {
            tagStatus: "untagged",
            countType: "sinceImagePushed",
            countUnit: "days",
            countNumber: 14,
          },
          action: { type: "expire" },
        },
      ],
    },
  },
});
```

**ECR can delete images within 24 hours after you deploy a rule that matches them.** Notation doesn't ask you to approve this. Preview a new rule in ECR first.

Each rule has a `rulePriority`, a `selection`, an `action` and an optional `description`. A rule with a lower `rulePriority` goes first. A policy can have up to 50 rules. Notation passes `selection` and `action` on as they are, and ECR checks them.

If you remove the lifecycle policy from your code, ECR keeps all images from then on.

## Repository policy

A repository policy is a list of statements that allow or deny requests to the repository. This one lets another AWS account pull the images:

```ts [infra/images.ts]
import { ECRRepositoryPolicy } from "@notation/aws/resources/ecr";

new ECRRepositoryPolicy("images-policy", {
  config: {
    RepositoryName: images.outputRef("RepositoryName"),
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "PartnerPull",
          Effect: "Allow",
          Principal: { AWS: "123456789012" },
          Action: ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"],
        },
      ],
    },
  },
});
```

A statement has no `Resource`, because it applies to the repository.

ECR refuses a policy that would stop you from changing the policy later. It has an option to force such a policy, which Notation doesn't use.

## Policies that already exist

ECR keeps one lifecycle policy and one repository policy for each repository, and a write replaces the whole policy. Put all rules or statements in one resource.

| What deploy finds                                         | What it does               |
| :-------------------------------------------------------- | :------------------------- |
| The repository has a policy before the first deploy       | Fails and keeps the policy |
| Someone changed or deleted the policy that Notation wrote | Writes your policy again   |

To go on after a failure, copy what you need into your code. Then delete the policy in ECR and deploy again. If someone writes a policy in the moment between Notation's check and its first write, their policy is lost.

Deploy also refuses a repository name that is taken, so Notation never takes over a repository that it didn't create. If a deploy stops while it creates a repository or a policy, Notation can't tell whether it made it. Check it in ECR, and delete it only if that deploy created it. Then run the command again (see [Recovery](../../core/recovery.md#unfinished-creates)).

**Don't change the ID of these resources in your code**, such as `"images"`. To Notation, the new ID is a new resource, so deploy fails because the repository or the policy exists.

## Pull time exclusion

ECR records when an image was last pulled, and a lifecycle policy can use this time. An exclusion keeps the pulls of one role or user, such as a scanner, out of it.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production images first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

```ts [infra/images.ts]
import { ECRPullTimeUpdateExclusion } from "@notation/aws/resources/ecr";

export const scanner = new ECRPullTimeUpdateExclusion("scanner", {
  config: { PrincipalArn: "arn:aws:iam::123456789012:role/image-scanner" },
});
```

**The exclusion applies to all repositories of the account in the Region.** If a lifecycle policy deletes images by their last pull time, it can delete images that only this principal pulls. `PrincipalArn` is fixed. Deploy refuses a principal that already has an exclusion.

## Pull through cache

With a pull through cache rule, ECR gets an image from another registry the first time that you pull it, and keeps a copy in a repository of your account. This rule gets images from Docker Hub for names that start with `docker-hub`:

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production images first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/images.ts]
import { ECRPullThroughCacheRule } from "@notation/aws/resources/ecr";

export const dockerHub = new ECRPullThroughCacheRule("docker-hub", {
  config: {
    RegistryId: "123456789012", // <- your account ID
    EcrRepositoryPrefix: "docker-hub",
    UpstreamRegistryUrl: "registry-1.docker.io",
    UpstreamRegistry: "docker-hub",
    CredentialArn:
      "arn:aws:secretsmanager:eu-west-1:123456789012:secret:ecr-pullthroughcache/docker-hub-a1b2c3",
  },
});
```

`CredentialArn` names a secret in AWS Secrets Manager that holds the sign-in to the other registry. Its name must start with `ecr-pullthroughcache/`, and it must be in the same account and region. **Notation never reads the sign-in.** Its state has only the ARN.

- Registries that need no sign-in, such as `public.ecr.aws`, work without `CredentialArn`. For another private ECR registry, set `CustomRoleArn`. For ECR Public Premium, set `CustomRoleArn` and `UpstreamRoleArn` together, or neither.
- You can change `CredentialArn`, `CustomRoleArn` and `UpstreamRoleArn`, but **deploy refuses to remove one**, because AWS doesn't document how. To remove it, remove the rule from your code, deploy, and then declare it again.
- The other parameters are fixed. `EcrRepositoryPrefix` has 2 to 30 characters and no `/` at its end, or is `"ROOT"` for every name that has no other rule.
- Deploy refuses a prefix that already has a rule. If a deploy stops while it creates a rule, check the rule in ECR, and delete it only if that deploy made it.
- **Destroying the rule keeps the repositories and images that ECR cached.** Delete them yourself if you don't need them. Pulls of images that aren't cached fail from then on.

## Repository creation template

ECR creates repositories itself for a pull through cache, for replication, and for a push to a name that doesn't exist. A template sets how it creates those whose name starts with a prefix:

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production images first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/images.ts]
import { ECRRepositoryCreationTemplate } from "@notation/aws/resources/ecr";

export const cached = new ECRRepositoryCreationTemplate("cached-images", {
  config: {
    Prefix: "docker-hub",
    AppliedFor: ["PULL_THROUGH_CACHE"],
    Description: "Copies of images from Docker Hub",
    LifecyclePolicy: {
      rules: [
        {
          rulePriority: 1,
          selection: {
            tagStatus: "any",
            countType: "sinceImagePushed",
            countUnit: "days",
            countNumber: 30,
          },
          action: { type: "expire" },
        },
      ],
    },
  },
});
```

**A change applies only to repositories that ECR creates later.** Those that exist keep their settings. ECR deletes images by the `LifecyclePolicy` of a repository without asking you, so check the rules before you deploy them.

| Parameter                                                  | Description                                                                                                                           |
| :--------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| `Prefix`                                                   | Required. The start of the names, without a `/` at the end, or `"ROOT"` for names that no other template fits. Can't change           |
| `AppliedFor`                                               | Required. Any of `"PULL_THROUGH_CACHE"`, `"REPLICATION"` and `"CREATE_ON_PUSH"`                                                       |
| `Description`                                              | Up to 256 characters                                                                                                                  |
| `ImageTagMutability`, `ImageTagMutabilityExclusionFilters` | The same as for a [repository](#repository)                                                                                           |
| `EncryptionConfiguration`                                  | `encryptionType`, and with KMS the whole ARN of a `kmsKey`                                                                            |
| `ResourceTags`                                             | The tags of the repositories, as an object                                                                                            |
| `RepositoryPolicy`, `LifecyclePolicy`                      | The same documents as the `Policy` of an [`ECRRepositoryPolicy`](#repository-policy) and an [`ECRLifecyclePolicy`](#lifecycle-policy) |
| `CustomRoleArn`                                            | The role that ECR uses to create the repositories. Required with `ResourceTags` or KMS                                                |

- **Deploy refuses to remove an optional parameter**, because AWS doesn't document how. Set it to the value that you want, or remove the template from your code, deploy, and then declare it again. In between, ECR uses its defaults for the repositories of a pull through cache and of replication. A push to a repository that doesn't exist fails, unless another template fits its name.
- Deploy repairs the parameters that your code sets. It leaves the others as they are, and doesn't report a change of them.
- Deploy refuses a prefix that already has a template. If a deploy stops while it creates a template, check the template in ECR, and delete it only if that deploy made it.

## Settings of the registry

An account has one private registry in each region, and a registry has one policy, one scanning configuration and one list of replication rules. The next three resources manage them.

**Each of these resources applies to the whole account in the region, also to repositories that other teams own.** Declare each one in a single stage of a single app. Deploy refuses a registry that already has the setting, and doesn't change it:

| Resource                           | What makes deploy refuse                                                                    |
| :--------------------------------- | :------------------------------------------------------------------------------------------ |
| `ECRRegistryPolicy`                | The registry has a policy                                                                   |
| `ECRRegistryScanningConfiguration` | The registry has anything other than `"BASIC"` scanning without rules, which is the default |
| `ECRReplicationConfiguration`      | The registry has a replication rule                                                         |

To go on, copy what you need into your code. Then delete the setting in ECR, or set the default again, and deploy. If someone writes the setting in the moment between Notation's check and its create, their setting is lost. If a deploy stops while it creates one, the next deploy refuses it too. Once deploy has created the setting, it also undoes what someone else changes in it.

The output of all three is `RegistryId`, which is the ID of your account.

## Registry policy

`ECRRegistryPolicy` says what other accounts can do in your registry. This one lets the account `111122223333` replicate its images to you:

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production images first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/registry.ts]
import { ECRRegistryPolicy } from "@notation/aws/resources/ecr";

export const access = new ECRRegistryPolicy("registry-access", {
  config: {
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "replicate",
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::111122223333:root" },
          Action: ["ecr:CreateRepository", "ecr:ReplicateImage"],
          Resource: "arn:aws:ecr:eu-west-1:123456789012:repository/*", // <- your account
        },
      ],
    },
  },
});
```

Without `ecr:CreateRepository`, the repositories must exist already. `Policy` has at most 10,240 characters as JSON. Put all statements in one resource. Destroying it takes the access away from the other accounts.

## Registry scanning

`ECRRegistryScanningConfiguration` says which repositories ECR scans, and when:

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production images first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/registry.ts]
import { ECRRegistryScanningConfiguration } from "@notation/aws/resources/ecr";

export const scanning = new ECRRegistryScanningConfiguration("scanning", {
  config: {
    ScanType: "BASIC",
    Rules: [
      {
        scanFrequency: "SCAN_ON_PUSH",
        repositoryFilters: [{ filter: "shop/*", filterType: "WILDCARD" }],
      },
    ],
  },
});
```

- Both parameters are required. `Rules` has up to 2 entries, and each has 1 to 100 filters. With `"BASIC"` it can be `[]`, and ECR then scans an image only when someone asks for it.
- **`"ENHANCED"` uses Amazon Inspector, which costs money.** It needs a rule with `"SCAN_ON_PUSH"` or `"CONTINUOUS_SCAN"`. ECR doesn't scan the repositories that no filter names.
- After a change between `"BASIC"` and `"ENHANCED"`, ECR hides the earlier findings. It shows them again if you change back.
- **A registry always has this setting, so destroying the resource sets `"BASIC"` without rules.** ECR then no longer scans images by itself.

## Replication

`ECRReplicationConfiguration` copies each new image to registries in other regions or accounts:

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production images first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/registry.ts]
import { ECRReplicationConfiguration } from "@notation/aws/resources/ecr";

export const replication = new ECRReplicationConfiguration("replication", {
  config: {
    Rules: [
      {
        destinations: [{ region: "eu-north-1", registryId: "123456789012" }],
        repositoryFilters: [{ filter: "shop/", filterType: "PREFIX_MATCH" }], // <- otherwise every repository
      },
    ],
  },
});
```

- ECR copies images that you push or restore after the deploy, and not those that exist. You pay for the stored copies and for the transfer between regions.
- A registry in another account needs an [`ECRRegistryPolicy`](#registry-policy) there that allows the copy.
- **With `deleteReplication: { enabled: true }`, ECR also deletes an image or a tag in the other registries when you delete it here.** It is off unless you set it.
- `Rules` has 1 to 25 entries. AWS's guides disagree about whether the limit is 10 or 25.
- Destroying the resource stops the copying. The copies stay.

## AWS permissions

The identity that deploys needs these actions on `arn:aws:ecr:<region>:<account>:repository/<name>`:

| Used for                                | Actions                                                                                                                                                                                                         |
| :-------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ECRRepository`                         | `ecr:CreateRepository`, `ecr:DescribeRepositories`, `ecr:DeleteRepository`, `ecr:ListTagsForResource`, `ecr:TagResource`, `ecr:UntagResource`, `ecr:PutImageTagMutability`, `ecr:PutImageScanningConfiguration` |
| A repository with a KMS key of your own | `kms:CreateGrant`, `kms:DescribeKey` and `kms:RetireGrant` on the key                                                                                                                                           |
| `ECRLifecyclePolicy`                    | `ecr:GetLifecyclePolicy`, `ecr:PutLifecyclePolicy`, `ecr:DeleteLifecyclePolicy`                                                                                                                                 |
| `ECRRepositoryPolicy`                   | `ecr:GetRepositoryPolicy`, `ecr:SetRepositoryPolicy`, `ecr:DeleteRepositoryPolicy`                                                                                                                              |

`ECRPullTimeUpdateExclusion` needs `ecr:RegisterPullTimeUpdateExclusion`, `ecr:ListPullTimeUpdateExclusions` and `ecr:DeregisterPullTimeUpdateExclusion`. They don't belong to one repository, so allow them on `*`.

`ECRPullThroughCacheRule` needs `ecr:CreatePullThroughCacheRule`, `ecr:DescribePullThroughCacheRules`, `ecr:UpdatePullThroughCacheRule` and `ecr:DeletePullThroughCacheRule`. `ECRRepositoryCreationTemplate` needs `ecr:CreateRepositoryCreationTemplate`, `ecr:DescribeRepositoryCreationTemplates`, `ecr:UpdateRepositoryCreationTemplate`, `ecr:DeleteRepositoryCreationTemplate` and `ecr:CreateRepository`. With a `RepositoryPolicy` it also needs `ecr:SetRepositoryPolicy`, and with a `LifecyclePolicy` `ecr:PutLifecyclePolicy`. Both need `iam:PassRole` on the roles that they name. The first rule in an account also needs `iam:CreateServiceLinkedRole`, because ECR creates a role for it.

The settings of the registry don't belong to one repository, so allow their actions on `*`:

- `ECRRegistryPolicy` needs `ecr:GetRegistryPolicy`, `ecr:PutRegistryPolicy` and `ecr:DeleteRegistryPolicy`.
- `ECRRegistryScanningConfiguration` needs `ecr:GetRegistryScanningConfiguration` and `ecr:PutRegistryScanningConfiguration`. `"ENHANCED"` also makes ECR create a service-linked role for Amazon Inspector, which needs `iam:CreateServiceLinkedRole`.
- `ECRReplicationConfiguration` needs `ecr:DescribeRegistry` and `ecr:PutReplicationConfiguration`, and `iam:CreateServiceLinkedRole` for the first rule of an account.
