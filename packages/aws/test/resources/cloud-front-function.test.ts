import { afterEach, beforeEach, expect, it } from "vitest";
import { CloudFrontFunction } from "src/resources/cloudfront";
import { lostReply } from "../settle";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Copy = { config: any; code: string };
type Live = { draft: Copy; live?: Copy; version: number };
let fn: Live | undefined;
let tags: Record<string, string>;
let createFails: Error | undefined;
let publishFails: Error[];
let inUse: boolean;
let fake: ReturnType<typeof fakeDeploys>;

const ARN = "arn:aws:cloudfront::123456789012:function/redirect";
const store = (id: string) => ({
  Quantity: 1 as const,
  Items: [
    {
      KeyValueStoreARN: `arn:aws:cloudfront::123456789012:key-value-store/${id}`,
    },
  ],
});
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();
const etag = () => `E${fn!.version}`;
const missing = () =>
  awsError(
    "NoSuchFunctionExists",
    "The specified function does not exist.",
    404,
  );
const copyOf = (Stage: string) => {
  const copy = Stage === "LIVE" ? fn?.live : fn?.draft;
  if (!copy) throw missing();
  return copy;
};
const check = (IfMatch: string) => {
  if (!fn) throw missing();
  if (IfMatch !== etag()) throw awsError("PreconditionFailed", "Changed", 412);
};
const saveTags = ({ Tags }: any) => {
  for (const { Key, Value } of Tags?.Items ?? []) tags[Key] = Value;
};

beforeEach(() => {
  fn = undefined;
  tags = {};
  createFails = undefined;
  publishFails = [];
  inUse = false;
  fake = fakeDeploys(
    sdkClient("cloudfront", "CloudFrontClient"),
    [CloudFrontFunction],
    {
      CreateFunction({ FunctionConfig, FunctionCode, Tags }) {
        if (fn) throw awsError("FunctionAlreadyExists", "UnknownError", 409);
        const draft = { config: FunctionConfig, code: text(FunctionCode) };
        fn = { draft, version: 1 };
        saveTags({ Tags });
        if (createFails) throw createFails;
        return { ETag: etag() };
      },
      DescribeFunction: ({ Name, Stage }) => ({
        FunctionSummary: {
          Name,
          Status: "UNASSOCIATED",
          FunctionConfig: copyOf(Stage).config,
          FunctionMetadata: { FunctionARN: ARN, Stage },
        },
        ETag: Stage === "LIVE" ? "of-live" : etag(),
      }),
      GetFunction: ({ Stage }) => ({
        FunctionCode: Buffer.from(copyOf(Stage).code),
      }),
      UpdateFunction({ IfMatch, FunctionConfig, FunctionCode }) {
        check(IfMatch);
        fn!.draft = { config: FunctionConfig, code: text(FunctionCode) };
        fn!.version++;
        return { ETag: etag() };
      },
      PublishFunction({ IfMatch }) {
        check(IfMatch);
        const failure = publishFails.shift();
        if (failure) throw failure;
        fn!.live = fn!.draft;
      },
      DeleteFunction({ IfMatch }) {
        check(IfMatch);
        if (inUse) {
          throw awsError(
            "FunctionInUse",
            "Cannot delete function redirect, it is in use by 1 distributions",
            409,
          );
        }
        fn = undefined;
      },
      ListTagsForResource: () => ({
        Tags: {
          Items: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
        },
      }),
      TagResource: saveTags,
      UntagResource({ TagKeys }) {
        for (const key of TagKeys.Items) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

type Config = ConstructorParameters<typeof CloudFrontFunction>[1]["config"];
const FunctionConfig = {
  Comment: "Redirects",
  Runtime: "cloudfront-js-2.0",
} as const;
const deploy = (config: Partial<Config> = {}) =>
  fake.deploy(() => {
    new CloudFrontFunction("redirect", {
      config: {
        Name: "redirect",
        FunctionConfig,
        FunctionCode: "// one",
        ...config,
      },
    });
  });
const denied = () => awsError("AccessDenied", "Not allowed", 403);

it("publishes the function and each change, and then changes nothing", async () => {
  await deploy();
  expect(calls()).toEqual(["CreateFunction", "PublishFunction"]);

  await deploy();
  expect(calls()).toEqual([]);

  await deploy({ FunctionCode: "// two" });
  expect(calls()).toEqual(["UpdateFunction", "PublishFunction"]);
  expect(fn!.live).toEqual({ config: FunctionConfig, code: "// two" });
});

it("publishes a new function in the next deploy if the first one couldn't", async () => {
  publishFails = [denied()];
  await expect(deploy()).rejects.toThrow("couldn't configure it");
  expect(fn!.live).toBeUndefined();

  await deploy();
  expect(fn!.live!.code).toBe("// one");
  expect(calls().filter((call) => call === "CreateFunction")).toHaveLength(1);
});

it("publishes a change again if the publish failed", async () => {
  await deploy();
  publishFails = [denied()];
  await expect(deploy({ FunctionCode: "// two" })).rejects.toThrow();
  expect(fn!.live!.code).toBe("// one");

  await deploy({ FunctionCode: "// two" });
  expect(fn!.live!.code).toBe("// two");
});

it("repairs the published code, and keeps the code out of the state", async () => {
  await deploy({ FunctionCode: "// token: hunter2" });
  const state = JSON.stringify(await fake.runtime.state.values());
  expect(state).toContain("redirect");
  expect(state).not.toContain("hunter2");

  fn!.live = { ...fn!.live!, code: "// someone else" };
  await deploy({ FunctionCode: "// token: hunter2" });
  expect(fn!.live!.code).toBe("// token: hunter2");
});

it("keeps a key-value store that someone added, until the runtime can't use it", async () => {
  await deploy();
  const added = {
    ...FunctionConfig,
    KeyValueStoreAssociations: store("added"),
  };
  fn!.draft = fn!.live = { ...fn!.live!, config: added };
  fake.takeWrites();

  await deploy();
  expect(calls()).toEqual([]);
  await deploy({ FunctionCode: "// two" });
  expect(fn!.live!.config).toEqual(added);

  const Runtime = "cloudfront-js-1.0";
  await deploy({ FunctionConfig: { ...FunctionConfig, Runtime } });
  expect(fn!.live!.config.KeyValueStoreAssociations).toBeUndefined();
});

it("removes the key-value store that config no longer has", async () => {
  await deploy({
    FunctionConfig: {
      ...FunctionConfig,
      KeyValueStoreAssociations: store("routes"),
    },
  });
  await deploy();
  expect(fn!.live!.config).toEqual(FunctionConfig);
});

it("doesn't take over a function, also after a lost reply", async () => {
  createFails = lostReply();
  await expect(deploy()).rejects.toThrow();
  createFails = undefined;
  await expect(deploy()).rejects.toThrow("already has a function");
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(fn).toBeDefined();
});

it("refuses to delete a function that a distribution uses", async () => {
  await deploy();
  inUse = true;
  await expect(fake.destroy()).rejects.toThrow("in use by 1 distributions");
  inUse = false;
  await fake.destroy();
  expect(fn).toBeUndefined();
});
