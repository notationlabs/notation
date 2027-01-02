# AWS Service Catalog

Service Catalog lets the people in your company launch products that you approved. A product is a template, and a portfolio is a group of products. Notation manages the versions of products, and the rules and links around them. Create the products and portfolios outside Notation first.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ServiceCatalogProvisioningArtifact`](#product-version) | A version of a product | **Untested** |
| [`ServiceCatalogPortfolioProductAssociation`](#product-in-a-portfolio) | The link between a product and a portfolio | **Untested** |
| [`ServiceCatalogConstraint`](#constraint) | A rule for a product in a portfolio | **Untested** |
| [`ServiceCatalogPortfolioPrincipalAssociation`](#portfolio-access) | Who can use a portfolio | **Untested** |
| [`ServiceCatalogTagOption`](#tag-option) | A tag key and value that products can use | **Untested** |
| [`ServiceCatalogTagOptionAssociation`](#tag-option-link) | The link between a tag option and a product or portfolio | **Untested** |
| [`ServiceCatalogBudgetAssociation`](#budget) | The link between a budget and a product or portfolio | **Untested** |
| [`ServiceCatalogServiceActionAssociation`](#service-action) | An action that users can run on a product version | **Untested** |

Service Catalog is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-service-catalog")
```

Import the classes from the path of the service, `@notation/aws/resources/service-catalog`.

## Product version

This adds a version to a product, from a CloudFormation template in S3:

```ts [infra/catalog.ts]
import { ServiceCatalogProvisioningArtifact } from "@notation/aws/resources/service-catalog";

export const database = new ServiceCatalogProvisioningArtifact(
  "catalog:database-v2",
  {
    config: {
      ProductId: "prod-example11111",
      Name: "v2",
      Description: "Adds backups",
      Type: "CLOUD_FORMATION_TEMPLATE",
      Info: {
        LoadTemplateFromURL:
          "https://shop-templates.s3.eu-west-1.amazonaws.com/database-v2.yaml",
      },
    },
  },
);
```

`Info` takes `LoadTemplateFromURL`, or `ImportFromPhysicalId` with the ARN of a CloudFormation stack. **Don't use a presigned URL**, because state and plans show `Info` as plain text.

Deploy can change `Name` and `Description`, but refuses to remove them. For another template, declare a version with a new resource ID. You can add versions only to a product of your own account.

Notation doesn't manage whether the version is active, or its guidance. **Destroying the resource deletes the version.** Keep at least one version of the product.

## Product in a portfolio

```ts [infra/catalog.ts]
import { ServiceCatalogPortfolioProductAssociation } from "@notation/aws/resources/service-catalog";

export const databaseForDevelopers =
  new ServiceCatalogPortfolioProductAssociation("catalog:database", {
    config: {
      PortfolioId: "port-example11111",
      ProductId: "prod-example11111",
    },
  });
```

If the product comes from another portfolio, `SourcePortfolioId` is the ID of that one. None of the parameters can change. After a delete, users of the portfolio can no longer launch the product. AWS can refuse the delete while the link is in use, such as by a constraint.

## Constraint

This constraint makes Service Catalog launch a product with its own role, so users don't need permissions for what the product creates:

```ts [infra/catalog.ts]
import { ServiceCatalogConstraint } from "@notation/aws/resources/service-catalog";

export const launchRole = new ServiceCatalogConstraint("catalog:launch-role", {
  config: {
    PortfolioId: "port-example11111",
    ProductId: "prod-example11111",
    Type: "LAUNCH",
    Parameters: JSON.stringify({
      RoleArn: "arn:aws:iam::123456789012:role/catalog-launch",
    }),
  },
});
```

`Type` is `"LAUNCH"`, `"NOTIFICATION"`, `"RESOURCE_UPDATE"`, `"STACKSET"` or `"TEMPLATE"`, and decides what `Parameters` contains. Deploy can change `Parameters` and `Description`. After a delete, the rule no longer applies.

## Portfolio access

```ts [infra/catalog.ts]
import { ServiceCatalogPortfolioPrincipalAssociation } from "@notation/aws/resources/service-catalog";

export const developers = new ServiceCatalogPortfolioPrincipalAssociation(
  "catalog:developers",
  {
    config: {
      PortfolioId: "port-example11111",
      PrincipalARN: "arn:aws:iam::123456789012:role/developers",
      PrincipalType: "IAM",
    },
  },
);
```

With `PrincipalType: "IAM_PATTERN"`, `PrincipalARN` is a pattern for names. **If you share the portfolio together with its principals, a pattern also gives access to matching principals in the other accounts.**

None of the parameters can change. After a delete, the principal loses its access to the portfolio.

## Tag option

```ts [infra/catalog.ts]
import { ServiceCatalogTagOption } from "@notation/aws/resources/service-catalog";

export const costCenter = new ServiceCatalogTagOption("catalog:cost-center", {
  config: { Key: "cost-center", Value: "shop" },
});
```

Deploy can change `Value`, but not `Key`. Notation doesn't manage whether the option is active. AWS refuses to delete an option that is in use.

## Tag option link

```ts [infra/catalog.ts]
import { ServiceCatalogTagOptionAssociation } from "@notation/aws/resources/service-catalog";

export const portfolioCostCenter = new ServiceCatalogTagOptionAssociation(
  "catalog:portfolio-cost-center",
  {
    config: {
      ResourceId: "port-example11111",
      TagOptionId: costCenter.outputRef("Id"),
    },
  },
);
```

`ResourceId` is the ID of a product or a portfolio. None of the parameters can change. A delete removes the link and keeps the option.

## Budget

```ts [infra/catalog.ts]
import { ServiceCatalogBudgetAssociation } from "@notation/aws/resources/service-catalog";

export const budget = new ServiceCatalogBudgetAssociation("catalog:budget", {
  config: { ResourceId: "port-example11111", BudgetName: "shop-monthly" },
});
```

`ResourceId` is the ID of a product or a portfolio. None of the parameters can change. A delete removes the link and keeps the budget.

## Service action

```ts [infra/catalog.ts]
import { ServiceCatalogServiceActionAssociation } from "@notation/aws/resources/service-catalog";

export const restart = new ServiceCatalogServiceActionAssociation(
  "catalog:restart",
  {
    config: {
      ProductId: "prod-example11111",
      ProvisioningArtifactId: "pa-example11111",
      ServiceActionId: "act-example11111",
    },
  },
);
```

`ProvisioningArtifactId` is the ID of the product version. None of the parameters can change. A delete removes the action from this version, and keeps the action itself.

## Existing links

Deploy refuses to take over a product in a portfolio, portfolio access, a tag option link, a budget link or a service action link that already exists. It looks for the link just before it creates it. If someone else creates the same link in between, deploy can take it over, and a later destroy removes it.

## Permissions

Deploy needs these permissions of `servicecatalog`:

| Resource | Permissions |
| :--- | :--- |
| Constraint | `CreateConstraint`, `DescribeConstraint`, `UpdateConstraint`, `DeleteConstraint`, and `iam:PassRole` for a role in `Parameters` |
| Portfolio access | `AssociatePrincipalWithPortfolio`, `ListPrincipalsForPortfolio`, `DisassociatePrincipalFromPortfolio` |
| Tag option | `CreateTagOption`, `DescribeTagOption`, `UpdateTagOption`, `DeleteTagOption` |
| Product version | `CreateProvisioningArtifact`, `DescribeProvisioningArtifact`, `UpdateProvisioningArtifact`, `DeleteProvisioningArtifact`. Also `cloudformation:GetTemplate` for `ImportFromPhysicalId` |
| Product in a portfolio | `AssociateProductWithPortfolio`, `ListPortfoliosForProduct`, `DisassociateProductFromPortfolio` |
| Tag option link | `AssociateTagOptionWithResource`, `ListResourcesForTagOption`, `DisassociateTagOptionFromResource` |
| Budget | `AssociateBudgetWithResource`, `ListBudgetsForResource`, `DisassociateBudgetFromResource` |
| Service action | `AssociateServiceActionWithProvisioningArtifact`, `ListServiceActionsForProvisioningArtifact`, `DisassociateServiceActionFromProvisioningArtifact` |
