# Amazon ECR Public

Amazon ECR Public shares container images with everyone, and lists them in the Amazon ECR Public Gallery. For private images, use [Amazon ECR](./ecr.md).

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                               | Manages                                                  | Status       |
| :-------------------------------------------------- | :------------------------------------------------------- | :----------- |
| [`ECRPublicRepository`](#repository)                | A repository that anyone can pull from                   | **Untested** |
| [`ECRPublicPremiumRepository`](#premium-repository) | A repository for buyers of your AWS Marketplace products | **Untested** |

ECR Public is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ecr-public")
```

Import the classes from the path of the service, `@notation/aws/resources/ecr-public`.

Notation doesn't build or push images.

## Repository

```ts [infra/images.ts]
import { ECRPublicRepository } from "@notation/aws/resources/ecr-public";

export const cli = new ECRPublicRepository("images:cli", {
  config: {
    RepositoryName: "shop-cli",
    CatalogData: {
      description: "The command line of the shop",
      architectures: ["ARM 64", "x86-64"],
      operatingSystems: ["Linux"],
    },
  },
});
```

**Everyone can see and pull what you push to this repository.** The address for a push is in the output `RepositoryUri`.

`CatalogData` is what the gallery shows, and can be `{}`. It can have `description`, `aboutText`, `usageText`, `architectures`, `operatingSystems` and up to 3 `categories`. It can't have `logoImageBlob`, because ECR never returns the logo. If you upload a logo yourself, check it after a deploy that changes `CatalogData`.

`CatalogData` and `Tags` can change. Deploy refuses a change of `RepositoryName`, and fails if the name already exists.

ECR deletes only a repository without images, and deploy never deletes images.

## Premium repository

Only a registered AWS Marketplace seller with a verified public registry and a custom alias can create one:

```ts [infra/marketplace.ts]
import { ECRPublicPremiumRepository } from "@notation/aws/resources/ecr-public";

export const agent = new ECRPublicPremiumRepository("images:agent", {
  config: {
    RepositoryName: "shop-agent",
    CatalogData: { description: "The agent for subscribers" },
    MarketplaceProducts: ["prod-0123456789abc"],
  },
});
```

**The repository starts as a draft, and deploy doesn't publish it.** Change its state to available in ECR when it's ready. It can't become a draft again, and ECR then refuses to remove a product from `MarketplaceProducts`.

ECR deletes only an empty repository. Once it is published, deprecate its images and wait until ECR has removed them.

## Permissions

| Resource           | Permissions of `ecr-public`                                                                                                                                                               |
| :----------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository         | `CreateRepository`, `DescribeRepositories`, `GetRepositoryCatalogData`, `PutRepositoryCatalogData`, `DeleteRepository`                                                                    |
| Premium repository | `CreatePremiumRepository`, `DescribePremiumRepositories`, `GetPremiumRepositoryCatalogData`, `PutPremiumRepositoryCatalogData`, `PutPremiumRepositoryProducts`, `DeletePremiumRepository` |
| Both               | `ListTagsForResource`, `TagResource`, `UntagResource`                                                                                                                                     |
