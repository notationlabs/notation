import { createRequire } from "node:module";
import { STSClient } from "@aws-sdk/client-sts";
import { vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Bucket, BucketPolicy } from "src/resources/s3";

// The fake replaces the `send` of the SDK's client, below the Blueprints
// client. The errors are then matched as those of S3 are.
const require = createRequire(import.meta.url);
const { S3Client } = createRequire(
  require.resolve("@notation/blueprints-aws-s3/bucket"),
)("@aws-sdk/client-s3");

const account = "123456789012";

export type FakeBucket = {
  owner: string;
  objects: number;
  blocks?: object;
  ownership?: string;
  encryption: any;
  versioning?: string;
  tags: { Key: string; Value: string }[];
  policy?: string;
};

type Call = { name: string; input: any };

/** An answer of S3 that isn't a success. */
export const refusal = (code: string, status: number, message = code) =>
  Object.assign(new Error(message), {
    name: code,
    $metadata: { httpStatusCode: status },
  });

export const lostReply = () => new Error("socket hang up");

/** What S3 gives a new bucket. */
export const newBucket = (owner = account): FakeBucket => ({
  owner,
  objects: 0,
  blocks: {
    BlockPublicAcls: true,
    IgnorePublicAcls: true,
    BlockPublicPolicy: true,
    RestrictPublicBuckets: true,
  },
  ownership: "BucketOwnerEnforced",
  encryption: {
    ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" },
    BucketKeyEnabled: false,
    BlockedEncryptionTypes: { EncryptionType: ["SSE-C"] },
  },
  tags: [],
});

export function fakeS3() {
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: account,
    Arn: `arn:aws:iam::${account}:user/test`,
  }));

  const buckets = new Map<string, FakeBucket>();
  const calls: Call[] = [];
  const fake = {
    buckets,
    calls,
    /** Runs before each call. What it throws is the answer. */
    before: (_call: Call): void => {},
    /** Runs after each call that S3 accepted. */
    after: (_call: Call): void => {},
    /** Changes what S3 makes of a policy that it stores. */
    storePolicy: (policy: string) => policy,
    writes: () => calls.filter(({ name }) => !/^(Get|Head)/.test(name)),
  };

  const find = (input: any) => {
    const found = buckets.get(input.Bucket);
    if (!found) {
      throw refusal("NoSuchBucket", 404, "The specified bucket does not exist");
    }
    if (input.ExpectedBucketOwner && input.ExpectedBucketOwner !== found.owner)
      throw refusal("AccessDenied", 403, "Access Denied");
    return found;
  };
  const answers: Record<string, (input: any) => unknown> = {
    HeadBucket(input) {
      const found = buckets.get(input.Bucket);
      if (!found) throw refusal("NotFound", 404);
      if (found.owner !== account) throw refusal("403", 403);
      return {
        BucketArn: `arn:aws:s3:::${input.Bucket}`,
        BucketRegion: "us-west-2",
      };
    },
    CreateBucket({ Bucket }) {
      const found = buckets.get(Bucket);
      if (found) {
        throw found.owner === account
          ? refusal("BucketAlreadyOwnedByYou", 409)
          : refusal(
              "BucketAlreadyExists",
              409,
              "The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.",
            );
      }
      buckets.set(Bucket, newBucket());
    },
    DeleteBucket(input) {
      if (find(input).objects > 0) throw refusal("BucketNotEmpty", 409);
      buckets.delete(input.Bucket);
    },
    GetPublicAccessBlock(input) {
      const { blocks } = find(input);
      if (!blocks) {
        throw refusal(
          "NoSuchPublicAccessBlockConfiguration",
          404,
          "The public access block configuration was not found",
        );
      }
      return { PublicAccessBlockConfiguration: blocks };
    },
    PutPublicAccessBlock(input) {
      find(input).blocks = input.PublicAccessBlockConfiguration;
    },
    GetBucketOwnershipControls(input) {
      const { ownership } = find(input);
      if (!ownership) {
        throw refusal(
          "OwnershipControlsNotFoundError",
          404,
          "The bucket ownership controls were not found",
        );
      }
      return {
        OwnershipControls: { Rules: [{ ObjectOwnership: ownership }] },
      };
    },
    PutBucketOwnershipControls(input) {
      find(input).ownership = input.OwnershipControls.Rules[0].ObjectOwnership;
    },
    GetBucketEncryption: (input) => ({
      ServerSideEncryptionConfiguration: { Rules: [find(input).encryption] },
    }),
    // S3 fills in what the rule leaves out.
    PutBucketEncryption(input) {
      find(input).encryption = {
        ...newBucket().encryption,
        ...input.ServerSideEncryptionConfiguration.Rules[0],
      };
    },
    DeleteBucketEncryption(input) {
      find(input).encryption = newBucket().encryption;
    },
    GetBucketVersioning: (input) => ({ Status: find(input).versioning }),
    PutBucketVersioning(input) {
      find(input).versioning = input.VersioningConfiguration.Status;
    },
    GetBucketTagging(input) {
      const { tags } = find(input);
      if (tags.length === 0) {
        throw refusal("NoSuchTagSet", 404, "The TagSet does not exist");
      }
      return { TagSet: tags };
    },
    PutBucketTagging(input) {
      const found = find(input);
      const kept = JSON.stringify(input.Tagging.TagSet);
      for (const tag of found.tags) {
        if (tag.Key.startsWith("aws:") && !kept.includes(JSON.stringify(tag))) {
          throw refusal(
            "InvalidTag",
            400,
            "System tags cannot be added/updated by requester",
          );
        }
      }
      found.tags = input.Tagging.TagSet;
    },
    DeleteBucketTagging(input) {
      const found = find(input);
      found.tags = found.tags.filter(({ Key }) => Key.startsWith("aws:"));
    },
    GetBucketPolicy(input) {
      const { policy } = find(input);
      if (!policy) {
        throw refusal(
          "NoSuchBucketPolicy",
          404,
          "The bucket policy does not exist",
        );
      }
      return { Policy: policy };
    },
    PutBucketPolicy(input) {
      find(input).policy = fake.storePolicy(input.Policy);
    },
    DeleteBucketPolicy(input) {
      find(input).policy = undefined;
    },
  };

  vi.spyOn(S3Client.prototype, "send").mockImplementation((async (
    command: any,
  ) => {
    const name = command.constructor.name.replace(/Command$/, "");
    const call = { name, input: command.input };
    calls.push(call);
    fake.before(call);
    // Any other call, such as one that deletes objects, fails the test.
    const answer = answers[name];
    if (!answer) throw new Error(`The fake has no ${name}`);
    const output = answer(command.input);
    fake.after(call);
    return structuredClone(output ?? {});
  }) as any);
  return fake;
}

export type FakeS3 = ReturnType<typeof fakeS3>;

/** Runs whole deploys, because the engine decides what an interrupted run owns. */
export function deployments() {
  const scope = { app: "shop", stage: "dev" };
  const runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  let executions = 0;
  return {
    close: () => runtime.close(),
    async run(
      workflowId: "deploy" | "destroy",
      declare: () => void,
      options: { driftDetection?: boolean } = {},
    ) {
      const { resources } = await collectResourceGraph(declare, { scope });
      const common = {
        runtime,
        resources,
        registry: createResourceRegistry([Bucket, BucketPolicy]),
        emit: () => {},
        executionId: `${workflowId}-${++executions}`,
        ...options,
      };
      await (workflowId === "deploy"
        ? runHoldingDeployment({ ...common, workflowId })
        : runHoldingDeployment({
            ...common,
            workflowId,
            params: { approval: "all" },
          }));
    },
  };
}
