# Amazon Bedrock Data Automation

Bedrock Data Automation gets structured data out of documents, images, video and audio. A project sets what it extracts, and a library holds words that it should recognise.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                      | Manages                                | Status       |
| :----------------------------------------- | :------------------------------------- | :----------- |
| [`BedrockDataAutomationProject`](#project) | What to extract from each kind of file | **Untested** |
| [`BedrockDataAutomationLibrary`](#library) | A list of your own words and names     | **Untested** |

Bedrock Data Automation is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-bedrock-data-automation")
```

Import the classes from the path of the service, `@notation/aws/resources/bedrock-data-automation`.

## Project

This project reads the text of documents as Markdown:

```ts [infra/documents.ts]
import { BedrockDataAutomationProject } from "@notation/aws/resources/bedrock-data-automation";

export const invoices = new BedrockDataAutomationProject("invoices", {
  config: {
    ProjectName: "shop-invoices",
    ProjectStage: "LIVE",
    StandardOutputConfiguration: {
      document: {
        extraction: {
          granularity: { types: ["DOCUMENT", "PAGE"] },
          boundingBox: { state: "DISABLED" },
        },
        generativeField: { state: "DISABLED" },
        outputFormat: {
          textFormat: { types: ["MARKDOWN"] },
          additionalFileFormat: { state: "DISABLED" },
        },
      },
    },
  },
});
```

`ProjectName`, `ProjectStage` and `ProjectType` can't change. A project can have a `"DEVELOPMENT"` and a `"LIVE"` stage, and this resource manages only the one in `ProjectStage`. **Destroy deletes the whole project, with both stages.**

AWS adds defaults for each kind of file that `StandardOutputConfiguration` leaves out. Deploy compares it as a whole, so it updates the project every time until your code has the values that AWS returns. The same applies to the other configurations.

Deploy refuses to remove `ProjectDescription`, `CustomOutputConfiguration`, `OverrideConfiguration` or `DataAutomationLibraryConfiguration`, because AWS doesn't document how. Set another value instead.

Notation doesn't set a KMS key for a project, because AWS never returns it. AWS then uses a key of its own. An update doesn't send the key either, and AWS doesn't document whether it keeps one that you set elsewhere.

## Library

```ts [infra/documents.ts]
import { BedrockDataAutomationLibrary } from "@notation/aws/resources/bedrock-data-automation";

export const products = new BedrockDataAutomationLibrary("products", {
  config: {
    LibraryName: "shop-products",
    LibraryDescription: "Names of our products",
  },
});
```

To use it, set `DataAutomationLibraryConfiguration` of a project to `{ libraries: [{ libraryArn: products.outputRef("LibraryArn") }] }`. A project can use one library.

A new library is empty. Add the words outside Notation. `LibraryName` and `EncryptionConfiguration` can't change, and deploy refuses to remove the description.

**Destroying a library deletes all its words.** Deploy waits for that, which can take several minutes. AWS refuses it while a project uses the library.

Plans and logs hide the names and descriptions of projects and libraries, but state stores them as plain text.

## Permissions

| Resource | Permissions of `bedrock`                                                                                                |
| :------- | :---------------------------------------------------------------------------------------------------------------------- |
| Project  | `CreateDataAutomationProject`, `GetDataAutomationProject`, `UpdateDataAutomationProject`, `DeleteDataAutomationProject` |
| Library  | `CreateDataAutomationLibrary`, `GetDataAutomationLibrary`, `UpdateDataAutomationLibrary`, `DeleteDataAutomationLibrary` |
| Both     | `ListTagsForResource`, `TagResource`, `UntagResource`                                                                   |

For a library with a KMS key of your own, deploy also needs `kms:DescribeKey`, `kms:GenerateDataKey`, `kms:Decrypt` and `kms:CreateGrant`.
