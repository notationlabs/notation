import { afterEach, beforeEach, expect, it } from "vitest";
import { AmazonDataFirehoseDeliveryStream } from "src/resources/firehose";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any>;
let stream: Live | undefined;
/** What the next reads return in place of the live values. */
let reads: Live[];
let tags: Record<string, string>;
let fake: ReturnType<typeof fakeDeploys>;

const ARN = "arn:aws:firehose:eu-west-1:123456789012:deliverystream/orders";
const role = "arn:aws:iam::123456789012:role/delivery";
const secret = "arn:aws:secretsmanager:eu-west-1:123456789012:secret:splunk";
const find = () => {
  if (!stream) throw awsError("ResourceNotFoundException", "Not found");
  return stream;
};
const describe = (destination: Live): Live => {
  const { S3Configuration, S3BackupConfiguration, ...rest } = destination;
  return {
    ...rest,
    ...(S3Configuration && { S3DestinationDescription: S3Configuration }),
    ...(S3BackupConfiguration && {
      S3BackupDescription: S3BackupConfiguration,
    }),
  };
};
const destination = () => find().Destinations[0];

beforeEach(() => {
  stream = undefined;
  reads = [];
  tags = {};
  fake = fakeDeploys(
    sdkClient("firehose", "FirehoseClient"),
    [AmazonDataFirehoseDeliveryStream],
    {
      CreateDeliveryStream({ DeliveryStreamName, Tags, ...input }) {
        const [name, config] = Object.entries(input).find(([key]) =>
          key.endsWith("DestinationConfiguration"),
        )!;
        const described = name.replace(/Configuration$/, "Description");
        stream = {
          DeliveryStreamName,
          DeliveryStreamARN: ARN,
          DeliveryStreamStatus: "ACTIVE",
          VersionId: "1",
          Destinations: [
            { DestinationId: "d-1", [described]: describe(config as Live) },
          ],
        };
        for (const { Key, Value } of Tags ?? []) tags[Key] = Value;
        reads = [{ DeliveryStreamStatus: "CREATING" }];
      },
      DescribeDeliveryStream: () => ({
        DeliveryStreamDescription: { ...find(), ...reads.shift() },
      }),
      UpdateDestination({ CurrentDeliveryStreamVersionId, ...input }) {
        const live = find();
        expect(CurrentDeliveryStreamVersionId).toBe(live.VersionId);
        const { DeliveryStreamName, DestinationId, ...update } = input;
        const [name, { S3Update, ...sent }] = Object.entries<Live>(update)[0]!;
        const described = name.replace(/Update$/, "Description");
        live.Destinations = [
          {
            DestinationId,
            [described]: {
              ...destination()[described],
              ...sent,
              ...(S3Update && { S3DestinationDescription: S3Update }),
            },
          },
        ];
        reads = [{}, { VersionId: live.VersionId }];
        live.VersionId = String(Number(live.VersionId) + 1);
      },
      StartDeliveryStreamEncryption(input) {
        const next = input.DeliveryStreamEncryptionConfigurationInput;
        find().DeliveryStreamEncryptionConfiguration = {
          ...next,
          Status: "ENABLED",
        };
        reads = [
          {
            DeliveryStreamEncryptionConfiguration: {
              ...next,
              Status: "ENABLING",
            },
          },
        ];
      },
      StopDeliveryStreamEncryption() {
        find().DeliveryStreamEncryptionConfiguration = { Status: "DISABLED" };
      },
      DeleteDeliveryStream() {
        find().DeliveryStreamStatus = "DELETING";
        setTimeout(() => (stream = undefined), 1_000);
      },
      ListTagsForDeliveryStream: () => ({
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
        HasMoreTags: false,
      }),
      TagDeliveryStream({ Tags }) {
        for (const { Key, Value } of Tags) tags[Key] = Value;
      },
      UntagDeliveryStream({ TagKeys }) {
        for (const key of TagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = ConstructorParameters<
  typeof AmazonDataFirehoseDeliveryStream
>[1]["config"];
const deploy = (config: object) =>
  fake.deploy(() => {
    new AmazonDataFirehoseDeliveryStream("orders", {
      config: { DeliveryStreamName: "orders", ...config } as Config,
    });
  });
const bucket = { RoleARN: role, BucketARN: "arn:aws:s3:::orders" };
const s3 = (settings: object = {}) => ({
  ExtendedS3DestinationConfiguration: { ...bucket, ...settings },
});
const splunk = (settings: object = {}) => ({
  SplunkDestinationConfiguration: {
    HECEndpoint: "https://splunk.example.com",
    HECEndpointType: "Event",
    S3Configuration: bucket,
    SecretsManagerConfiguration: { Enabled: true, SecretARN: secret },
    ...settings,
  },
});
const calls = () => fake.takeWrites().map(([call]) => call);

it("sends only what changed, and waits for the new version", async () => {
  const hints = { SizeInMBs: 5, IntervalInSeconds: 60 };
  await deploy({ ...s3({ BufferingHints: hints }), Tags: { team: "shop" } });
  // Firehose fills these in, and someone else has set the prefix.
  Object.assign(destination().ExtendedS3DestinationDescription, {
    CompressionFormat: "UNCOMPRESSED",
    Prefix: "theirs/",
  });
  expect(calls()).toEqual(["CreateDeliveryStream"]);
  await deploy({ ...s3({ BufferingHints: hints }), Tags: { team: "shop" } });
  expect(calls()).toEqual([]);

  await deploy(s3({ BufferingHints: { ...hints, SizeInMBs: 9 } }));
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateDestination",
      {
        DeliveryStreamName: "orders",
        CurrentDeliveryStreamVersionId: "1",
        DestinationId: "d-1",
        ExtendedS3DestinationUpdate: {
          BufferingHints: { SizeInMBs: 9, IntervalInSeconds: 60 },
        },
      },
    ],
    ["UntagDeliveryStream", expect.anything()],
  ]);
  expect(destination().ExtendedS3DestinationDescription.Prefix).toBe("theirs/");
  await fake.destroy();
  expect(stream).toBeUndefined();
});

it("keeps a live setting inside an object, but not the other kind of encryption", async () => {
  const none = { NoEncryptionConfig: "NoEncryption" };
  const kms = { KMSEncryptionConfig: { AWSKMSKeyARN: "arn:aws:kms:key" } };
  await deploy(
    splunk({ S3Configuration: { ...bucket, EncryptionConfiguration: none } }),
  );
  const live = destination().SplunkDestinationDescription;
  live.S3DestinationDescription.Prefix = "theirs/";
  fake.takeWrites();
  await deploy(
    splunk({ S3Configuration: { ...bucket, EncryptionConfiguration: kms } }),
  );
  expect(fake.takeWrites()[0]![1].SplunkDestinationUpdate).toEqual({
    S3Update: {
      ...bucket,
      Prefix: "theirs/",
      EncryptionConfiguration: kms,
    },
  });
});

it("ignores the parameters that Firehose adds to a processor", async () => {
  const LambdaArn = { ParameterName: "LambdaArn", ParameterValue: "arn:fn" };
  const config = s3({
    ProcessingConfiguration: {
      Enabled: true,
      Processors: [{ Type: "Lambda", Parameters: [LambdaArn] }],
    },
  });
  await deploy(config);
  const live = destination().ExtendedS3DestinationDescription;
  live.ProcessingConfiguration.Processors[0].Parameters.push({
    ParameterName: "NumberOfRetries",
    ParameterValue: "3",
  });
  fake.takeWrites();
  await deploy(config);
  expect(calls()).toEqual([]);
});

it("changes the encryption and the destination once each", async () => {
  await deploy(s3());
  fake.takeWrites();
  const encrypted = {
    ...s3({ Prefix: "orders/" }),
    DeliveryStreamEncryptionConfigurationInput: { KeyType: "AWS_OWNED_CMK" },
  };
  await deploy(encrypted);
  expect(calls()).toEqual([
    "UpdateDestination",
    "StartDeliveryStreamEncryption",
  ]);
  await deploy(encrypted);
  expect(calls()).toEqual([]);
  await deploy(s3({ Prefix: "orders/" }));
  expect(calls()).toEqual(["StopDeliveryStreamEncryption"]);
});

it("sends the whole destination when its type changes", async () => {
  await deploy(s3());
  fake.takeWrites();
  await deploy(splunk());
  const { S3Configuration, ...rest } = splunk().SplunkDestinationConfiguration;
  expect(fake.takeWrites()[0]![1].SplunkDestinationUpdate).toEqual({
    ...rest,
    S3Update: S3Configuration,
  });
});

it("refuses what Firehose can't change", async () => {
  await deploy(s3({ Prefix: "orders/" }));
  fake.takeWrites();
  await expect(deploy(s3())).rejects.toThrow("can't remove Prefix");
  await expect(
    deploy({
      AmazonopensearchserviceDestinationConfiguration: {
        RoleARN: role,
        DomainARN: "arn:aws:es:domain",
        IndexName: "orders",
        S3Configuration: bucket,
      },
    }),
  ).rejects.toThrow("from or to an OpenSearch Service domain");
  await expect(
    deploy({ ...s3({ Prefix: "orders/" }), ...splunk() }),
  ).rejects.toThrow("exactly one destination");
  expect(calls()).toEqual([]);
});

it("refuses a secret in the config", async () => {
  await expect(deploy(splunk({ HECToken: "hunter2" }))).rejects.toThrow(
    "HECToken",
  );
  await expect(
    deploy({
      HttpEndpointDestinationConfiguration: {
        EndpointConfiguration: { Url: "https://example.com/?key=hunter2" },
        S3Configuration: bucket,
      },
    }),
  ).rejects.toThrow("without a user, a query");
  expect(calls()).toEqual([]);
});
