import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bucket } from "src/resources/s3";
import {
  deployments,
  fakeS3,
  lostReply,
  newBucket,
  refusal,
  type FakeS3,
} from "./fake-s3";

type Config = ConstructorParameters<typeof Bucket>[1]["config"];

const name = "shop-uploads";
const target = { Bucket: name, ExpectedBucketOwner: "123456789012" };
const block = {
  BlockPublicAcls: true,
  IgnorePublicAcls: true,
  BlockPublicPolicy: true,
  RestrictPublicBuckets: true,
};
const kmsRule = {
  ApplyServerSideEncryptionByDefault: {
    SSEAlgorithm: "aws:kms" as const,
    KMSMasterKeyID: "alias/uploads",
  },
  BucketKeyEnabled: true,
};
const everything = {
  PublicAccessBlockConfiguration: { ...block, BlockPublicPolicy: false },
  ObjectOwnership: "ObjectWriter" as const,
  ServerSideEncryptionConfiguration: { Rules: [kmsRule] },
  VersioningConfiguration: { Status: "Enabled" as const },
  Tags: { team: "shop" },
} satisfies Partial<Config>;

let s3: FakeS3;
let stage: ReturnType<typeof deployments>;

beforeEach(() => {
  s3 = fakeS3();
  stage = deployments();
});

afterEach(() => {
  stage.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const deploy = (config: Partial<Config> = {}) =>
  stage.run("deploy", () => {
    new Bucket("uploads", { config: { Bucket: name, ...config } });
  });
const destroy = () => stage.run("destroy", () => {});
const writes = () => s3.writes().map((call) => call.name);
const live = () => s3.buckets.get(name)!;

/** Makes the next call of the name fail once. */
function failOnce(call: string, error: Error, when: "before" | "after") {
  s3[when] = ({ name }) => {
    if (name !== call) return;
    s3[when] = () => {};
    throw error;
  };
}

describe("settings", () => {
  it("doesn't read, change or repair a setting that config never set", async () => {
    await deploy();
    expect(writes()).toEqual(["CreateBucket"]);

    // Another team manages the settings.
    const theirs = {
      ...newBucket(),
      blocks: undefined,
      ownership: "ObjectWriter",
      encryption: kmsRule,
      versioning: "Enabled",
      tags: [{ Key: "team", Value: "security" }],
    };
    s3.buckets.set(name, structuredClone(theirs));
    s3.calls.length = 0;
    await deploy();
    expect(new Set(s3.calls.map((call) => call.name))).toEqual(
      new Set(["HeadBucket"]),
    );

    // A change to one setting leaves the others alone.
    await deploy({ VersioningConfiguration: { Status: "Suspended" } });
    expect(writes()).toEqual(["PutBucketVersioning"]);
    expect(live()).toEqual({ ...theirs, versioning: "Suspended" });
  });

  it("leaves other settings alone after an interrupted update", async () => {
    await deploy();
    live().tags = [{ Key: "team", Value: "security" }];
    live().ownership = "ObjectWriter";
    failOnce("PutBucketVersioning", lostReply(), "after");
    const config = { VersioningConfiguration: { Status: "Enabled" as const } };
    await expect(deploy(config)).rejects.toThrow("socket hang up");

    await deploy(config);
    expect(live()).toMatchObject({
      versioning: "Enabled",
      ownership: "ObjectWriter",
      tags: [{ Key: "team", Value: "security" }],
    });
  });

  it("keeps another team's value after S3 refused the first write", async () => {
    await deploy();
    live().tags = [{ Key: "team", Value: "security" }];
    failOnce(
      "PutBucketTagging",
      refusal("AccessDenied", 403, "Access Denied"),
      "before",
    );
    await expect(deploy({ Tags: { team: "shop" } })).rejects.toThrow(
      "Access Denied",
    );
    await deploy();
    expect(live().tags).toEqual([{ Key: "team", Value: "security" }]);
  });

  it("writes and repairs what config sets, and is then unchanged", async () => {
    await deploy(everything);
    expect(live()).toMatchObject({
      blocks: everything.PublicAccessBlockConfiguration,
      ownership: "ObjectWriter",
      encryption: kmsRule,
      versioning: "Enabled",
      tags: [{ Key: "team", Value: "shop" }],
    });
    for (const { input } of s3.writes().slice(1)) {
      expect(input).toMatchObject(target);
    }
    s3.calls.length = 0;
    await deploy(everything);
    expect(writes()).toEqual([]);

    // Without the configuration, S3 blocks nothing.
    live().blocks = undefined;
    live().ownership = "BucketOwnerEnforced";
    live().encryption = newBucket().encryption;
    live().versioning = "Suspended";
    live().tags = [{ Key: "added", Value: "outside" }];
    await deploy(everything);
    expect(live()).toMatchObject({
      blocks: everything.PublicAccessBlockConfiguration,
      ownership: "ObjectWriter",
      encryption: kmsRule,
      versioning: "Enabled",
      tags: [{ Key: "team", Value: "shop" }],
    });
  });

  it("puts back what a new bucket has when config stops setting them", async () => {
    await deploy({
      ...everything,
      VersioningConfiguration: { Status: "Suspended" },
    });
    await deploy();
    expect(live()).toEqual({ ...newBucket(), versioning: "Suspended" });

    s3.calls.length = 0;
    await deploy();
    expect(writes()).toEqual([]);
  });

  it("refuses to stop setting versioning while it is on", async () => {
    await deploy(everything);
    const { VersioningConfiguration: _, ...rest } = everything;
    s3.calls.length = 0;
    await expect(deploy(rest)).rejects.toThrow(
      "S3 can't remove versioning from a bucket",
    );
    expect(writes()).toEqual([]);
  });

  it("refuses to stop setting versioning that an interrupted deploy turned on", async () => {
    await deploy({ VersioningConfiguration: { Status: "Suspended" } });
    failOnce("PutBucketVersioning", lostReply(), "after");
    await expect(
      deploy({ VersioningConfiguration: { Status: "Enabled" } }),
    ).rejects.toThrow("socket hang up");
    await expect(deploy()).rejects.toThrow(
      "S3 can't remove versioning from a bucket",
    );
    await deploy({ VersioningConfiguration: { Status: "Suspended" } });
    await deploy();
    expect(live().versioning).toBe("Suspended");
  });

  it("keeps the tags that AWS adds", async () => {
    const system = { Key: "aws:cloudformation:stack-name", Value: "shop" };
    await deploy({ Tags: { team: "shop" } });
    live().tags.push(system);
    s3.calls.length = 0;
    await deploy({ Tags: { team: "shop" } });
    expect(writes()).toEqual([]);

    await deploy({ Tags: { team: "web" } });
    expect(live().tags).toEqual([system, { Key: "team", Value: "web" }]);
    await deploy({ Tags: {} });
    expect(live().tags).toEqual([system]);
  });

  it("ignores the encryption defaults that config leaves out", async () => {
    const rule = (extra: object = {}) => ({
      ServerSideEncryptionConfiguration: {
        Rules: [
          {
            ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" },
            ...extra,
          },
        ] as [any],
      },
    });
    const planned = async (config: Partial<Config>) => {
      s3.calls.length = 0;
      await deploy(config);
      return writes();
    };
    await deploy(rule());
    expect(await planned(rule())).toEqual([]);

    // S3 may return NONE or no types for a bucket that allows SSE-C.
    const none = rule({ BlockedEncryptionTypes: { EncryptionType: ["NONE"] } });
    expect(await planned(none)).toEqual(["PutBucketEncryption"]);
    expect(await planned(none)).toEqual([]);
    delete live().encryption.BlockedEncryptionTypes;
    expect(await planned(none)).toEqual([]);

    // Someone else turned on what config leaves out.
    expect(await planned(rule())).toEqual(["PutBucketEncryption"]);
    live().encryption.BucketKeyEnabled = true;
    expect(await planned(rule())).toEqual(["PutBucketEncryption"]);
    live().encryption.BlockedEncryptionTypes = { EncryptionType: ["NONE"] };
    expect(await planned(rule())).toEqual(["PutBucketEncryption"]);
  });
});

describe("create", () => {
  it.each([
    ["of this account", newBucket()],
    ["of another account", newBucket("999999999999")],
  ])("doesn't take over or delete a bucket %s", async (_, theirs) => {
    s3.buckets.set(name, structuredClone(theirs));
    await expect(deploy(everything)).rejects.toThrow("is taken");
    await destroy();
    expect(writes()).toEqual([]);
    expect(live()).toEqual(theirs);
  });

  it.each([
    ["a lost reply", lostReply(), "socket hang up"],
    // The SDK sent the request again after it lost the reply to the first.
    ["a repeated request", refusal("BucketAlreadyOwnedByYou", 409), "is taken"],
  ])("keeps a bucket after %s until someone deletes it", async (...given) => {
    const [, answer, message] = given;
    failOnce("CreateBucket", answer, "after");
    await expect(deploy()).rejects.toThrow(message);

    await expect(deploy()).rejects.toThrow("is taken");
    await expect(destroy()).rejects.toThrow("Cannot confirm");
    expect(live()).toBeDefined();

    s3.buckets.delete(name);
    await deploy();
    await destroy();
    expect(s3.buckets.size).toBe(0);
  });

  it("creates the bucket once when a setting needs another try", async () => {
    failOnce(
      "PutPublicAccessBlock",
      refusal("OperationAborted", 409),
      "before",
    );
    await deploy(everything);
    expect(writes().filter((call) => call === "CreateBucket")).toHaveLength(1);
    expect(live().versioning).toBe("Enabled");
  });

  it("deletes the new bucket when S3 refuses a setting", async () => {
    const refuse = () =>
      failOnce("PutBucketTagging", refusal("InvalidTag", 400), "before");
    refuse();
    await expect(deploy(everything)).rejects.toThrow(
      "deleted the empty bucket again: InvalidTag",
    );
    expect(s3.buckets.size).toBe(0);

    // Someone may already have uploaded an object.
    refuse();
    s3.after = ({ name }) => {
      if (name === "CreateBucket") live().objects = 1;
    };
    await expect(deploy(everything)).rejects.toThrow("was created, but");
    expect(live().objects).toBe(1);
    await expect(destroy()).rejects.toThrow("Cannot confirm");
    expect(live().objects).toBe(1);
  });
});

describe("delete", () => {
  it("never deletes objects", async () => {
    await deploy();
    live().objects = 1;
    s3.calls.length = 0;
    await expect(destroy()).rejects.toThrow("Notation never deletes objects");
    expect(writes()).toEqual(["DeleteBucket"]);

    live().objects = 0;
    await destroy();
    expect(s3.buckets.size).toBe(0);
  });

  it("doesn't delete a bucket that another account made with the name", async () => {
    await deploy();
    s3.buckets.set(name, newBucket("999999999999"));
    await expect(destroy()).rejects.toThrow("Access Denied");
    expect(live()).toBeDefined();
  });

  it("refuses to rename or replace a bucket", async () => {
    await deploy();
    s3.calls.length = 0;
    await expect(deploy({ Bucket: "shop-files" })).rejects.toThrow(
      "can't be renamed",
    );
    expect(
      Bucket.rejectChange!({ Bucket: name }, { Bucket: name }, {
        replace: true,
        requested: true,
      } as any),
    ).toMatch("the replace fails while the bucket has objects");
    expect(writes()).toEqual([]);
  });
});

describe("config", () => {
  const declare = (config: object) => () =>
    new Bucket("uploads", { config: { Bucket: name, ...config } as Config });
  const encryption = (rule: object) => ({
    ServerSideEncryptionConfiguration: { Rules: [rule] },
  });

  it.each([
    "Uploads",
    "up",
    "a".repeat(64),
    "up..loads",
    "up-.loads",
    "-uploads",
    "192.168.0.1",
    "xn--uploads",
    "uploads-s3alias",
  ])("refuses the name %s", (Bucket) => {
    expect(declare({ Bucket })).toThrow(/bucket name/);
  });

  it("accepts a name with periods and hyphens", () => {
    expect(declare({ Bucket: "up.loads-2" })).not.toThrow();
  });

  it.each([
    { PublicAccessBlockConfiguration: { BlockPublicAcls: true } },
    { Tags: { "aws:team": "shop" } },
    { VersioningConfiguration: { Status: "Disabled" } },
    encryption({
      ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "aws:kms" },
    }),
    encryption({
      ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" },
      BucketKeyEnabled: true,
    }),
  ])("refuses %j", (config) => {
    expect(declare(config)).toThrow("Invalid");
  });
});
