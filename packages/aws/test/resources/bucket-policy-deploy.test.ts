import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bucket, BucketPolicy } from "src/resources/s3";
import {
  isRecordedPolicy,
  samePolicy,
  type BucketPolicyDocument,
  type BucketPolicyStatement,
} from "src/resources/s3/policy-document";
import {
  deployments,
  fakeS3,
  lostReply,
  newBucket,
  refusal,
  type FakeS3,
} from "./fake-s3";

const name = "shop-uploads";
const role = "arn:aws:iam::123456789012:role/app";

const statement = (changes: Partial<BucketPolicyStatement> = {}) =>
  ({
    Effect: "Allow",
    Principal: { AWS: role },
    Action: ["s3:GetObject"],
    Resource: `arn:aws:s3:::${name}/*`,
    ...changes,
  }) as BucketPolicyStatement;
const policy = (
  changes: Partial<BucketPolicyStatement> = {},
): BucketPolicyDocument => ({
  Version: "2012-10-17",
  Statement: [statement(changes)],
});

const read = policy();
const write = policy({ Action: ["s3:PutObject", "s3:GetObject"] });
const theirs = policy({ Sid: "Theirs", Effect: "Deny", Principal: "*" });

let s3: FakeS3;
let stage: ReturnType<typeof deployments>;

beforeEach(() => {
  s3 = fakeS3();
  stage = deployments();
  s3.buckets.set(name, newBucket());
});

afterEach(() => {
  stage.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const deploy = (
  Policy?: BucketPolicyDocument,
  bucket = name,
  options?: Parameters<typeof stage.run>[2],
) =>
  stage.run(
    "deploy",
    () => {
      if (Policy) {
        new BucketPolicy("uploads-policy", {
          config: { Bucket: bucket, Policy },
        });
      }
    },
    options,
  );
const notOurs = "isn't the one that Notation last recorded";
const destroy = () => stage.run("destroy", () => {});
const writes = () => s3.writes().map((call) => call.name);
const live = (bucket = name) =>
  JSON.parse(s3.buckets.get(bucket)!.policy ?? "null");
const setLive = (document: object) => {
  s3.buckets.get(name)!.policy = JSON.stringify(document);
};
const loseReplyOf = (call: string) => {
  s3.after = ({ name }) => {
    if (name !== call) return;
    s3.after = () => {};
    throw lostReply();
  };
};

describe("ownership", () => {
  it("writes, changes and deletes its own policy", async () => {
    await deploy(read);
    expect(live()).toEqual(read);
    await deploy(write);
    expect(live()).toEqual(write);
    s3.calls.length = 0;
    await deploy(write);
    expect(writes()).toEqual([]);
    await deploy();
    expect(live()).toBeNull();
  });

  it("refuses a bucket that already has a policy", async () => {
    setLive(theirs);
    await expect(deploy(read)).rejects.toThrow("already has a policy");
    // Even the same policy can be someone else's.
    setLive(read);
    await expect(deploy(read)).rejects.toThrow("already has a policy");
    await destroy();
    expect(writes()).toEqual([]);
    expect(live()).toEqual(read);
  });

  it("refuses to change or delete a policy that someone else wrote", async () => {
    await deploy(read);
    setLive(theirs);
    s3.calls.length = 0;
    // The first is a read of drift, and the second a change of config.
    await expect(deploy(read)).rejects.toThrow(notOurs);
    await expect(deploy(write)).rejects.toThrow(notOurs);
    await expect(deploy()).rejects.toThrow(notOurs);
    await expect(destroy()).rejects.toThrow(notOurs);
    expect(writes()).toEqual([]);
    expect(live()).toEqual(theirs);

    s3.buckets.get(name)!.policy = undefined;
    await deploy(write);
    expect(live()).toEqual(write);
  });

  it("keeps a policy whose create lost its reply until someone deletes it", async () => {
    loseReplyOf("PutBucketPolicy");
    await expect(deploy(read)).rejects.toThrow("socket hang up");
    await expect(deploy(read)).rejects.toThrow("already has a policy");
    await expect(destroy()).rejects.toThrow("Cannot confirm");
    expect(live()).toEqual(read);

    s3.buckets.get(name)!.policy = undefined;
    await deploy(read);
    expect(live()).toEqual(read);
  });

  it("finishes an update that lost its reply", async () => {
    await deploy(read);
    loseReplyOf("PutBucketPolicy");
    await expect(deploy(write)).rejects.toThrow("socket hang up");
    s3.calls.length = 0;
    await deploy(write);
    expect(writes()).toEqual([]);
    expect(live()).toEqual(write);
    await destroy();
    expect(live()).toBeNull();
  });

  // A policy that deploy only read must never count as its own.
  it("never takes a policy from a read for its own", async () => {
    // Someone replaces the policy between the write and its read.
    s3.after = ({ name }) => {
      if (name === "PutBucketPolicy") setLive(theirs);
    };
    await expect(deploy(read)).rejects.toThrow(notOurs);
    s3.after = () => {};
    await expect(deploy(read)).rejects.toThrow(notOurs);
    await expect(deploy(write)).rejects.toThrow(notOurs);
    await expect(
      deploy(write, name, { driftDetection: false }),
    ).rejects.toThrow(notOurs);
    await expect(destroy()).rejects.toThrow(notOurs);
    expect(live()).toEqual(theirs);

    s3.buckets.get(name)!.policy = undefined;
    await deploy(write);
    expect(live()).toEqual(write);
  });

  it.each(["read after a create", "delete"])(
    "keeps a policy that someone wrote after a failed %s",
    async (step) => {
      const call = step === "delete" ? "DeleteBucketPolicy" : "GetBucketPolicy";
      let armed = false;
      s3.before = ({ name }) => {
        if (name === "PutBucketPolicy") armed = true;
        if (name !== call || !armed) return;
        throw refusal("AccessDenied", 403, "Access Denied");
      };
      if (step === "delete") {
        await deploy(read);
        await expect(destroy()).rejects.toThrow("Access Denied");
      } else {
        await expect(deploy(read)).rejects.toThrow("Access Denied");
      }
      s3.before = () => {};

      setLive(theirs);
      await expect(deploy(read)).rejects.toThrow(notOurs);
      await expect(
        deploy(read, name, { driftDetection: false }),
      ).rejects.toThrow(notOurs);
      await expect(destroy()).rejects.toThrow(notOurs);
      expect(live()).toEqual(theirs);
    },
  );

  it("keeps the old bucket's policy when the new bucket has one", async () => {
    await deploy(read);
    s3.buckets.set("shop-files", {
      ...newBucket(),
      policy: JSON.stringify(theirs),
    });
    await expect(deploy(write, "shop-files")).rejects.toThrow(
      "already has a policy",
    );
    expect(live()).toEqual(read);
    expect(live("shop-files")).toEqual(theirs);
  });

  it("deletes the policy before its bucket", async () => {
    s3.buckets.clear();
    await stage.run("deploy", () => {
      const bucket = new Bucket("uploads", { config: { Bucket: name } });
      new BucketPolicy("uploads-policy", {
        config: { Bucket: bucket.outputRef("Bucket"), Policy: read },
      });
    });
    s3.calls.length = 0;
    await destroy();
    expect(writes()).toEqual(["DeleteBucketPolicy", "DeleteBucket"]);
  });
});

it("waits for S3 to know a new role", async () => {
  s3.before = (call) => {
    if (call.name !== "PutBucketPolicy") return;
    s3.before = () => {};
    throw refusal("MalformedPolicy", 400, "Invalid principal in policy");
  };
  await deploy(read);
  expect(live()).toEqual(read);
});

it("is unchanged when S3 returns the policy in another form", async () => {
  const written = {
    Version: "2012-10-17" as const,
    Statement: [
      statement({ Sid: "One", Principal: { AWS: "123456789012" } }),
      statement({ Sid: "Two", Action: ["s3:PutObject", "s3:GetObject"] }),
    ],
  };
  s3.storePolicy = () =>
    JSON.stringify({
      Statement: [
        statement({ Sid: "Two", Action: ["s3:GetObject", "s3:PutObject"] }),
        statement({
          Sid: "One",
          Principal: { AWS: "arn:aws:iam::123456789012:root" },
          Action: "s3:GetObject",
        }),
      ],
      Version: "2012-10-17",
    });
  await deploy(written);
  s3.calls.length = 0;
  await deploy(written);
  expect(writes()).toEqual([]);
  await destroy();
  expect(live()).toBeNull();
});

describe("samePolicy", () => {
  it.each<[string, Partial<BucketPolicyStatement>, object]>([
    ["a list of one", { Resource: ["a"] }, { Resource: "a" }],
    ["the order of a list", { Action: ["a", "b"] }, { Action: ["b", "a"] }],
    ["the form of everyone", { Principal: "*" }, { Principal: { AWS: "*" } }],
    [
      "a condition value that isn't a string",
      { Condition: { Bool: { "aws:SecureTransport": false } } },
      { Condition: { Bool: { "aws:SecureTransport": "false" } } },
    ],
  ])("ignores %s", (_, a, b) => {
    expect(samePolicy(policy(a), policy(b))).toBe(true);
  });

  it.each<[string, Partial<BucketPolicyStatement>, object]>([
    ["effect", {}, { Effect: "Deny" }],
    ["action", {}, { Action: ["s3:*"] }],
    ["principal", {}, { Principal: { AWS: `${role}2` } }],
    ["kind of principal", {}, { Principal: { Service: role } }],
    ["account", {}, { Principal: { AWS: "123456789012" } }],
    ["condition", {}, { Condition: { Bool: { a: "true" } } }],
    ["Sid", {}, { Sid: "Other" }],
    ["negation", {}, { Principal: undefined, NotPrincipal: { AWS: role } }],
  ])("sees another %s", (_, a, b) => {
    expect(samePolicy(policy(a), policy(b as object))).toBe(false);
  });

  it("sees another version, ID or number of statements", () => {
    expect(samePolicy(read, { ...read, Version: "2008-10-17" })).toBe(false);
    expect(samePolicy(read, { ...read, Id: "other" })).toBe(false);
    expect(
      samePolicy(read, { ...read, Statement: [statement(), statement()] }),
    ).toBe(false);
  });
});

it("knows its policy after a role in it is deleted", () => {
  const orphaned = policy({ Principal: { AWS: "AROAEXAMPLEID" } });
  expect(samePolicy(orphaned, read)).toBe(false);
  expect(isRecordedPolicy(orphaned, read)).toBe(true);
  expect(isRecordedPolicy(orphaned, write)).toBe(false);
  // Someone also put another role in the place of ours.
  const [app, dead, partner] = ["app", "dead", "partner"].map((name) =>
    role.replace("app", name),
  );
  const both = policy({ Principal: { AWS: [app!, dead!] } });
  const live = (other: string) =>
    policy({ Principal: { AWS: ["AROAEXAMPLEID", other] } });
  expect(isRecordedPolicy(live(app!), both)).toBe(true);
  expect(isRecordedPolicy(live(partner!), both)).toBe(false);
  expect(
    isRecordedPolicy(policy({ Principal: { AWS: `${role}2` } }), read),
  ).toBe(false);
});

it.each<[string, object]>([
  ["no statement", { ...read, Statement: [] }],
  ["no version", { Statement: read.Statement }],
  ["no principal", policy({ Principal: undefined })],
  ["both actions", policy({ NotAction: "s3:*" } as object)],
  ["an unknown field", policy({ Principle: "*" } as object)],
])("refuses a policy with %s", (_, Policy) => {
  expect(
    () =>
      new BucketPolicy("uploads-policy", {
        config: { Bucket: name, Policy: Policy as BucketPolicyDocument },
      }),
  ).toThrow("Invalid Policy");
});
