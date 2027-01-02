# AWS ECR

Amazon ECR stores container images in private repositories. Notation manages a repository, the rules by which ECR deletes its old images, and the policy that says who can use it. It doesn't build or push images, and **it never deletes the images in a repository itself**.

| Class                                       | Manages                                            |
| :------------------------------------------ | :------------------------------------------------- |
| [`ECRRepository`](#repository)              | A private repository with its settings and tags    |
| [`ECRLifecyclePolicy`](#lifecycle-policy)   | The rules by which ECR archives and deletes images |
| [`ECRRepositoryPolicy`](#repository-policy) | Who can push and pull the images                   |
| [`ECRPullTimeUpdateExclusion`](#pull-time-exclusion) | Who can pull images without changing their last pull time. **Untested** |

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

## AWS permissions

The identity that deploys needs these actions on `arn:aws:ecr:<region>:<account>:repository/<name>`:

| Used for                                | Actions                                                                                                                                                                                                         |
| :-------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ECRRepository`                         | `ecr:CreateRepository`, `ecr:DescribeRepositories`, `ecr:DeleteRepository`, `ecr:ListTagsForResource`, `ecr:TagResource`, `ecr:UntagResource`, `ecr:PutImageTagMutability`, `ecr:PutImageScanningConfiguration` |
| A repository with a KMS key of your own | `kms:CreateGrant`, `kms:DescribeKey` and `kms:RetireGrant` on the key                                                                                                                                           |
| `ECRLifecyclePolicy`                    | `ecr:GetLifecyclePolicy`, `ecr:PutLifecyclePolicy`, `ecr:DeleteLifecyclePolicy`                                                                                                                                 |
| `ECRRepositoryPolicy`                   | `ecr:GetRepositoryPolicy`, `ecr:SetRepositoryPolicy`, `ecr:DeleteRepositoryPolicy`                                                                                                                              |

`ECRPullTimeUpdateExclusion` needs `ecr:RegisterPullTimeUpdateExclusion`, `ecr:ListPullTimeUpdateExclusions` and `ecr:DeregisterPullTimeUpdateExclusion`. They don't belong to one repository, so allow them on `*`.
