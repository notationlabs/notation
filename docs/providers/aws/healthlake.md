# AWS HealthLake

AWS HealthLake stores health records in the FHIR format, and answers FHIR requests.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                    | Manages                 | Status       |
| :--------------------------------------- | :---------------------- | :----------- |
| [`HealthLakeFhirDatastore`](#data-store) | A store of FHIR records | **Untested** |

AWS HealthLake is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-healthlake")
```

Import the class from the path of the service, `@notation/aws/resources/healthlake`.

## Data store

This creates an empty data store that uses your own KMS key:

```ts [infra/records.ts]
import { HealthLakeFhirDatastore } from "@notation/aws/resources/healthlake";

export const records = new HealthLakeFhirDatastore("records", {
  config: {
    DatastoreName: "clinic-records",
    DatastoreTypeVersion: "R4",
    SseConfiguration: {
      KmsEncryptionConfig: {
        CmkType: "CUSTOMER_MANAGED_KMS_KEY",
        KmsKeyId:
          "arn:aws:kms:eu-west-1:123456789012:key/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
      },
    },
  },
});
```

**Destroying a data store deletes all its health records.** Export them first. Deploy doesn't check whether the store is empty, and Notation can't create a data store from a backup.

- `DatastoreTypeVersion`, `SseConfiguration` and `PreloadDataConfig` can't change. `PreloadDataConfig: { PreloadDataType: "SYNTHEA" }` fills a new store with made-up patients for a test.
- You can change the other settings, but not remove them.
- If you set `BackupConfiguration` or `IdentityProviderConfiguration`, set every member that you care about. AWS fills in the rest, and deploy could then see a change each time.
- `NlpConfiguration` only works after AWS Support has turned it on for your account. `BackupConfiguration` is a preview feature of AWS.
- `Tags` is an object. Deploy removes a tag that isn't in your code.

## Permissions

Deploy needs `CreateFHIRDatastore`, `DescribeFHIRDatastore`, `UpdateFHIRDatastore`, `DeleteFHIRDatastore`, `ListTagsForResource`, `TagResource` and `UntagResource` of `healthlake`. With your own key, it also needs `kms:DescribeKey`, `kms:CreateGrant` and `kms:GenerateDataKey` for the key.
