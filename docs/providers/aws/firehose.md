# Amazon Data Firehose

A delivery stream collects records, such as events or logs, and writes them in batches to a bucket, a database or a service. You don't run anything yourself, and can change the records on the way with a Lambda function.

| Class                                                           | Manages                                      | Status       |
| :-------------------------------------------------------------- | :------------------------------------------- | :----------- |
| [`AmazonDataFirehoseDeliveryStream`](#create-a-delivery-stream) | A stream with its source and one destination | **Untested** |

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a stream, even with `--override-loss-protection`. You can still update it in place or destroy it.

Firehose is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-firehose")
```

## Create a delivery stream

Import the class from the path of the service, `@notation/aws/resources/firehose`. This stream writes compressed files to a bucket, at least every 5 minutes while there are records:

```ts [infra/events.ts]
import { AmazonDataFirehoseDeliveryStream } from "@notation/aws/resources/firehose";

export const events = new AmazonDataFirehoseDeliveryStream("events", {
  config: {
    DeliveryStreamName: "shop-events",
    ExtendedS3DestinationConfiguration: {
      RoleARN: "arn:aws:iam::123456789012:role/shop-firehose",
      BucketARN: "arn:aws:s3:::shop-events",
      Prefix: "events/",
      BufferingHints: { SizeInMBs: 64, IntervalInSeconds: 300 },
      CompressionFormat: "GZIP",
    },
    Tags: { team: "shop" },
  },
});
```

The role must trust `firehose.amazonaws.com` and can write to the bucket. If deploy creates the role too, AWS can need a few seconds before Firehose accepts it. Deploy again if the first deploy fails for that reason. The output is `DeliveryStreamARN`.

## Source and destination

Your application sends the records itself, unless you set another `DeliveryStreamType` with the configuration of that source: `KinesisStreamAsSource`, `MSKAsSource` or `DatabaseAsSource`. The source can't change.

Set exactly one destination:

| Parameter                                            | Delivers to                                                    | Signs in with                      |
| :--------------------------------------------------- | :------------------------------------------------------------- | :--------------------------------- |
| `ExtendedS3DestinationConfiguration`                 | An S3 bucket                                                   | The role                           |
| `IcebergDestinationConfiguration`                    | Apache Iceberg tables                                          | The role                           |
| `AmazonopensearchserviceDestinationConfiguration`    | An OpenSearch Service domain, also one that runs Elasticsearch | The role                           |
| `AmazonOpenSearchServerlessDestinationConfiguration` | An OpenSearch Serverless collection                            | The role                           |
| `RedshiftDestinationConfiguration`                   | A Redshift table                                               | A secret                           |
| `SnowflakeDestinationConfiguration`                  | A Snowflake table                                              | A secret                           |
| `SplunkDestinationConfiguration`                     | Splunk                                                         | A secret                           |
| `HttpEndpointDestinationConfiguration`               | An HTTP endpoint                                               | A secret, if the endpoint needs it |

Every destination but S3 also needs an `S3Configuration`, for records on their way or those that Firehose couldn't deliver.

## Secrets

**Deploy takes a password or key only from AWS Secrets Manager**, because Notation would otherwise store it in its state. Set the ARN of the secret, and give the role permission to read it:

```ts
SecretsManagerConfiguration: {
  Enabled: true,
  SecretARN: "arn:aws:secretsmanager:eu-west-1:123456789012:secret:splunk-AbCdEf",
  RoleARN: "arn:aws:iam::123456789012:role/shop-firehose",
}
```

So these settings of Firehose are left out, and deploy refuses them:

- `Username` and `Password` of Redshift
- `User`, `PrivateKey` and `KeyPassphrase` of Snowflake
- `HECToken` of Splunk
- `AccessKey` and `CommonAttributes` of an HTTP endpoint

Deploy also refuses a key or a password in the `CopyOptions` of Redshift, and a user, a query or a fragment in the `Url` of an HTTP endpoint. **The state holds the rest of the URL as text**, so don't use one that has a secret in its path.

`S3DestinationConfiguration` and `ElasticsearchDestinationConfiguration` are left out too, because the parameters in the table replace them.

## Changes

Deploy changes the destination, the encryption and the tags in place, and waits until Firehose has a new version of the stream. It can take a few minutes until Firehose uses the new settings.

- **Deploy refuses to remove a setting of the destination**, because Firehose keeps what an update leaves out. Set another value instead. For example, set `EncryptionConfiguration: { NoEncryptionConfig: "NoEncryption" }` to stop the encryption in the bucket.
- You can change to another type of destination, but not from or to an OpenSearch Service domain.
- `VpcConfiguration` and `S3BackupMode` of both OpenSearch destinations can't change, nor can `SnowflakeVpcConfiguration`. Deploy doesn't notice if they differ in AWS.
- Deploy compares only the settings in your code. If someone sets another one in AWS, the plan doesn't show it, and an update keeps it. An update that changes the `Processors` replaces the whole list, also parameters that someone else added.
- If someone sets `CommonAttributes` or an `AccessKey` in AWS, a change of `RequestConfiguration` or `EndpointConfiguration` in your code might remove it.
- `DeliveryStreamEncryptionConfigurationInput` encrypts the records inside a stream without another source. If you remove it, deploy turns the encryption off.

**Destroying a stream loses the records that it hasn't delivered yet.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. Records that Firehose has delivered stay where they are.

Deploy fails if the name already exists, and never takes over a stream. If Firehose can't create the stream, delete it in Firehose, fix the cause and deploy again.

## AWS permissions

The identity that deploys needs these actions:

| For                      | Actions                                                                                                                                                                                                                                                                |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each stream              | `firehose:CreateDeliveryStream`, `firehose:DescribeDeliveryStream`, `firehose:UpdateDestination`, `firehose:DeleteDeliveryStream`, `firehose:ListTagsForDeliveryStream`, `firehose:TagDeliveryStream`, `firehose:UntagDeliveryStream`, and `iam:PassRole` on each role |
| Encryption in the stream | `firehose:StartDeliveryStreamEncryption`, `firehose:StopDeliveryStreamEncryption`, and `kms:CreateGrant` on a key of your own                                                                                                                                          |
