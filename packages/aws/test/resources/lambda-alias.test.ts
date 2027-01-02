import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";
import { lambda } from "src/resources";
import { refusal, useFakeAws } from "../fake-aws";

const { LambdaAlias, LambdaFunctionUrl } = lambda;

const require = createRequire(import.meta.url);
const { LambdaClient } = createRequire(
  require.resolve("@notation/blueprints-aws-lambda"),
)("@aws-sdk/client-lambda");

let aliases: Map<string, any>;
let urls: Map<string, any>;

const read = (live: Map<string, any>, id: string) => {
  if (!live.has(id)) throw refusal("ResourceNotFoundException", 404);
  return live.get(id);
};
const aliasOf = ({ FunctionName, Name }: any) => `${FunctionName}:${Name}`;
const urlOf = ({ FunctionName, Qualifier }: any) =>
  `${FunctionName}:${Qualifier}`;

const aws = useFakeAws({
  client: LambdaClient,
  classes: [LambdaAlias, LambdaFunctionUrl],
  answers: {
    GetAlias: (input) => read(aliases, aliasOf(input)),
    CreateAlias: (input) =>
      void aliases.set(aliasOf(input), { Description: "", ...input }),
    GetFunctionUrlConfig: (input) => read(urls, urlOf(input)),
    CreateFunctionUrlConfig: (input) =>
      void urls.set(urlOf(input), { InvokeMode: "BUFFERED", ...input }),
  },
});

beforeEach(() => {
  aliases = new Map();
  urls = new Map();
});

describe("A change that would replace an alias or its URL", () => {
  const deploy = (alias: object = {}, url: object = {}) =>
    aws.deploy(() => {
      new LambdaAlias("live", {
        config: {
          FunctionName: "shop",
          Name: "live",
          FunctionVersion: "1",
          ...alias,
        },
      });
      new LambdaFunctionUrl("url", {
        config: {
          FunctionName: "shop",
          Qualifier: "live",
          AuthType: "AWS_IAM",
          ...url,
        },
      });
    });

  it.each([
    [{ Name: "next" }, {}, "LambdaAlias would cut off its callers"],
    [{ FunctionName: "orders" }, {}, "LambdaAlias would cut off its callers"],
    [{}, { Qualifier: "next" }, "LambdaFunctionUrl would cut off its callers"],
    [{}, { FunctionName: "orders" }, "the new URL has another address"],
  ])("is refused for %j and %j", async (alias, url, message) => {
    await deploy();
    const writes = aws.writes();
    await expect(deploy(alias, url)).rejects.toThrow(message);
    expect(aws.writes()).toEqual(writes);
  });
});
