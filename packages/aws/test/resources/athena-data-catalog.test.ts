import { beforeEach, expect, it } from "vitest";
import { AthenaDataCatalog } from "src/resources/athena";
import { refusal, useFakeAws } from "../fake-aws";
import { sdkClient } from "./fake-aws-deploy";

type Entry = Record<string, any>;
let catalog: Entry | undefined;
let tags: Record<string, string>;
/** The error that the next create throws after it took effect. */
let lost: Error | undefined;

const missing = (dot = ".") =>
  refusal(
    "InvalidRequestException",
    400,
    `DataCatalog shop was not found${dot}`,
  );
const pairs = (list: { Key: string; Value: string }[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));

/** Athena stores `function` as both functions, and adds parameters. */
const stored = ({ function: both, ...rest }: Entry = {}) => ({
  ...rest,
  ...(both && { "metadata-function": both, "record-function": both }),
  catalog: "shop",
});

const aws = useFakeAws({
  client: sdkClient("athena", "AthenaClient"),
  classes: [AthenaDataCatalog],
  answers: {
    GetDataCatalog() {
      if (!catalog) throw missing();
      return { DataCatalog: catalog };
    },
    CreateDataCatalog({ Name, Type, Description, Parameters, Tags }) {
      catalog = { Name, Type, Description, Parameters: stored(Parameters) };
      tags = pairs(Tags);
      if (lost) throw lost;
      return {};
    },
    // Removes the description that the request leaves out.
    UpdateDataCatalog({ Name, Type, Description, Parameters }) {
      catalog = { Name, Type, Description, Parameters: stored(Parameters) };
    },
    DeleteDataCatalog() {
      if (!catalog) throw missing("");
      catalog = undefined;
    },
    ListTagsForResource: () => ({
      Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
    }),
    TagResource: ({ Tags }) => void Object.assign(tags, pairs(Tags)),
    UntagResource({ TagKeys }) {
      for (const key of TagKeys) delete tags[key];
    },
  },
});

const lambda = (name: string) =>
  `arn:aws:lambda:us-west-2:123456789012:function:${name}`;
const connector = {
  Name: "shop",
  Type: "LAMBDA" as const,
  Parameters: { function: lambda("one") },
};
const deploy = (changes: object = {}) =>
  aws.deploy(() => {
    new AthenaDataCatalog("catalog", { config: { ...connector, ...changes } });
  });
const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};

beforeEach(() => {
  catalog = lost = undefined;
  tags = {};
});

it("creates, repairs and deletes a catalog", async () => {
  await deploy({ Description: "Shop", Tags: { team: "shop" } });
  await deploy({ Description: "Shop", Tags: { team: "shop" } });
  expect(takeWrites()).toEqual(["CreateDataCatalog"]);

  catalog!.Parameters["record-function"] = lambda("other");
  catalog!.Description = "Other";
  tags = { extra: "1" };
  await deploy({ Description: "Shop", Tags: { team: "shop" } });
  expect(catalog).toMatchObject({
    Description: "Shop",
    Parameters: {
      "metadata-function": lambda("one"),
      "record-function": lambda("one"),
    },
  });
  expect(tags).toEqual({ team: "shop" });

  await aws.destroy();
  expect(catalog).toBeUndefined();
});

it("removes its own description, and keeps that of someone else", async () => {
  await deploy({ Description: "Shop" });
  await deploy();
  expect(catalog!.Description).toBeUndefined();
  catalog!.Description = "Theirs";
  await deploy({ Parameters: { function: lambda("two") } });
  expect(catalog).toMatchObject({
    Description: "Theirs",
    Parameters: { "record-function": lambda("two") },
  });
});

it("removes its own version of the SDK, and keeps that of someone else", async () => {
  const hive = (name: string, version?: string) => ({
    Type: "HIVE" as const,
    Parameters: {
      "metadata-function": lambda(name),
      ...(version && { "sdk-version": version }),
    },
  });
  await deploy(hive("one", "1.0"));
  await deploy(hive("one"));
  expect(catalog!.Parameters).not.toHaveProperty("sdk-version");
  catalog!.Parameters["sdk-version"] = "2.0";
  await deploy(hive("two"));
  expect(catalog!.Parameters).toMatchObject({
    "metadata-function": lambda("two"),
    "sdk-version": "2.0",
  });
  const sent = aws.calls.filter(([name]) => name === "UpdateDataCatalog");
  expect(sent.at(-1)![1].Parameters).not.toHaveProperty("catalog");
});

it("doesn't take over a catalog, also after a create without an answer", async () => {
  lost = refusal("InternalServerException", 500, "No answer");
  await expect(deploy()).rejects.toThrow();
  lost = undefined;
  expect(catalog).toBeDefined();
  takeWrites();
  await expect(deploy()).rejects.toThrow("already has a data catalog");
  await expect(aws.destroy()).rejects.toThrow("Check ownership");
  expect(takeWrites()).toEqual([]);
});

it("deletes a catalog that is already gone", async () => {
  await deploy();
  catalog = undefined;
  await aws.destroy();
  expect(takeWrites()).toEqual(["CreateDataCatalog"]);
});

it("leaves a catalog of another type alone", async () => {
  await deploy();
  catalog!.Type = "FEDERATED";
  takeWrites();
  await expect(deploy({ Description: "x" })).rejects.toThrow(
    "someone made another one",
  );
  await expect(aws.destroy()).rejects.toThrow("someone made another one");
  expect(takeWrites()).toEqual([]);
});

it.each([
  [{ Type: "GLUE", Parameters: { "catalog-id": "123456789012" } }, "the Type"],
  [{ Parameters: { "metadata-function": lambda("one") } }, "need function"],
  [{ Parameters: { "connection-password": "abc" } }, "connection-password"],
  [{ Name: "Shop" }, "lowercase"],
  [{ Name: "awsdatacatalog" }, "AWS owns"],
])("refuses %o", async (changes, text) => {
  await deploy();
  takeWrites();
  await expect(deploy(changes)).rejects.toThrow(text);
  expect(takeWrites()).toEqual([]);
});
