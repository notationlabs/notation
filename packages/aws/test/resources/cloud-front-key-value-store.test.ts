import { afterEach, beforeEach, expect, it } from "vitest";
import { CloudFrontKeyValueStore } from "src/resources/cloudfront";
import { lostReply } from "../settle";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any>;
let store: Live | undefined;
/** The states that the next reads return before that of the store. */
let states: string[];
let tags: Record<string, string>;
let ids: number;
let version: number;
let lost: Error | undefined;
let inUse: boolean;
let importResult: string;
let fake: ReturnType<typeof fakeDeploys>;

const find = () => {
  if (!store)
    throw awsError(
      "EntityNotFound",
      "The specified KeyValueStore does not exist.",
      404,
    );
  return store;
};
const check = (IfMatch: string) => {
  if (IfMatch !== find().ETag) {
    throw awsError("PreconditionFailed", "Changed", 412);
  }
};
const saveTags = ({ Tags }: any) => {
  for (const { Key, Value } of Tags?.Items ?? []) tags[Key] = Value;
};
const newStore = (input: object = {}) => {
  const Id = `id-${++ids}`;
  store = {
    Name: "routes",
    ...input,
    Id,
    ARN: `arn:aws:cloudfront::123456789012:key-value-store/${Id}`,
    Status: importResult,
    ETag: "E1", // <- new stores can share it
  };
};

beforeEach(() => {
  store = undefined;
  states = [];
  tags = {};
  ids = 0;
  version = 1;
  lost = undefined;
  inUse = false;
  importResult = "READY";
  fake = fakeDeploys(
    sdkClient("cloudfront", "CloudFrontClient"),
    [CloudFrontKeyValueStore],
    {
      CreateKeyValueStore({ Name, Comment, ImportSource, Tags }) {
        if (store) throw awsError("EntityAlreadyExists", "Exists", 409);
        newStore({ Name, Comment });
        states = ImportSource ? ["PROVISIONING", "PROVISIONING"] : [];
        saveTags({ Tags });
        if (lost) throw lost;
        return { KeyValueStore: store, ETag: store!.ETag };
      },
      DescribeKeyValueStore() {
        const { ETag, ...KeyValueStore } = find();
        const Status = states.shift() ?? KeyValueStore.Status;
        return { KeyValueStore: { ...KeyValueStore, Status }, ETag };
      },
      UpdateKeyValueStore({ Comment, IfMatch }) {
        check(IfMatch);
        Object.assign(find(), { Comment, ETag: `E${++version}` });
      },
      DeleteKeyValueStore({ IfMatch }) {
        check(IfMatch);
        if (inUse) {
          throw awsError("CannotDeleteEntityWhileInUse", "In use.", 409);
        }
        store = undefined;
      },
      ListTagsForResource: ({ Resource }) => {
        expect(Resource).toBe(find().ARN);
        return {
          Tags: {
            Items: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
          },
        };
      },
      TagResource: saveTags,
      UntagResource({ TagKeys }) {
        for (const key of TagKeys.Items) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

type Config = ConstructorParameters<
  typeof CloudFrontKeyValueStore
>[1]["config"];
const ImportSource = {
  SourceType: "S3",
  SourceARN: "arn:aws:s3:::shop/routes.json",
} as const;
const deploy = (config: Partial<Config> = {}) =>
  fake.deploy(() => {
    new CloudFrontKeyValueStore("routes", {
      config: { Name: "routes", ...config },
    });
  });

it("waits for the import, and then changes nothing", async () => {
  await deploy({ ImportSource, Comment: "Routes", Tags: { team: "shop" } });
  expect(states).toEqual([]);
  expect(calls()).toEqual(["CreateKeyValueStore"]);
  await deploy({ ImportSource, Comment: "Routes", Tags: { team: "shop" } });
  expect(calls()).toEqual([]);
});

it("changes the comment and the tags, and keeps a comment of someone else", async () => {
  await deploy({ Tags: { team: "shop" } });
  calls();
  store!.Comment = "Theirs";
  await deploy({ Tags: { owner: "me" } });
  expect(calls()).toEqual(["UntagResource", "TagResource"]);
  expect(store!.Comment).toBe("Theirs");
  await deploy({ Comment: "Ours" });
  expect(store!.Comment).toBe("Ours");
  await deploy();
  expect(store!.Comment).toBe("");
});

it("keeps a store whose import failed, and says what to do", async () => {
  importResult = "IMPORT_FAILURE";
  await expect(deploy({ ImportSource })).rejects.toThrow(
    "couldn't import the pairs",
  );
  await expect(deploy({ ImportSource })).rejects.toThrow(
    "couldn't import the pairs",
  );
  expect(calls()).toEqual(["CreateKeyValueStore"]);
  importResult = "READY";
  store = undefined;
  await deploy({ ImportSource });
  expect(store).toBeDefined();
});

it("refuses a change of the import, which would lose the pairs", async () => {
  await deploy({ ImportSource });
  calls();
  await expect(
    deploy({
      ImportSource: { ...ImportSource, SourceARN: "arn:aws:s3:::x/y" },
    }),
  ).rejects.toThrow("lose the pairs");
  await expect(deploy()).rejects.toThrow("lose the pairs");
  expect(calls()).toEqual([]);
});

it("refuses to replace the store, which would lose the pairs", async () => {
  await deploy();
  calls();
  await expect(deploy({ Name: "renamed" })).rejects.toThrow(
    "lose the pairs of this one",
  );
  // `--replace` asks for it without a change.
  const reject = CloudFrontKeyValueStore.rejectChange as any;
  const config = { Name: "routes" };
  expect(reject(config, config, { replace: true, requested: true })).toContain(
    "would delete its key-value pairs",
  );
  expect(reject(config, config, { replace: false })).toBeUndefined();
  expect(calls()).toEqual([]);
  expect(store).toMatchObject({ Id: "id-1" });
});

it("never deletes a store that someone else made with the name", async () => {
  await deploy();
  calls();
  newStore();
  await expect(deploy()).rejects.toThrow("already has");
  await expect(deploy({ Comment: "Ours" })).rejects.toThrow();
  expect(store).toMatchObject({ Id: "id-2", ETag: "E1" });
  await fake.destroy();
  expect(store).toBeDefined();
  expect(new Set(calls())).toEqual(new Set(["CreateKeyValueStore"]));
});

it("doesn't take over a store, also not one of a lost create", async () => {
  lost = lostReply();
  await expect(deploy()).rejects.toThrow();
  calls();
  await expect(deploy()).rejects.toThrow("already has a key-value store");
  await fake.destroy().catch(() => {});
  expect(store).toBeDefined();
});

it("reads the store again if it changed in between", async () => {
  await deploy();
  const { ETag } = store!;
  let reads = 0;
  Object.defineProperty(store!, "ETag", {
    enumerable: true,
    configurable: true,
    get: () => (reads++ === 1 ? "E-new" : ETag),
  });
  await fake.destroy();
  expect(store).toBeUndefined();
  expect(calls().filter((call) => call === "DeleteKeyValueStore")).toHaveLength(
    2,
  );
});

it("explains why CloudFront refuses a delete", async () => {
  await deploy();
  inUse = true;
  await expect(fake.destroy()).rejects.toThrow(
    /In use\. Remove the store from the function/,
  );
  expect(store).toBeDefined();
});
