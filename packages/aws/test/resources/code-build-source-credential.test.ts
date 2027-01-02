import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import { CodeBuildSourceCredential } from "src/resources/codebuild";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const TOKEN = "ghp_secret-token";
const CONNECTION = "arn:aws:codeconnections:eu-west-1:1:connection/a";

let live: Map<string, Record<string, any>>;
/** Tokens by provider, which AWS never returns. */
let tokens: Map<string, string>;
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  live = new Map();
  tokens = new Map();
  fake = fakeDeploys(
    sdkClient("codebuild", "CodeBuildClient"),
    [CodeBuildSourceCredential],
    {
      ListSourceCredentials: () => ({
        sourceCredentialsInfos: [...live.values()],
      }),
      ImportSourceCredentials({ serverType, authType, token, ...input }) {
        if (live.has(serverType) && input.shouldOverwrite === false) {
          throw awsError("ResourceAlreadyExistsException");
        }
        const arn = `arn:token/${serverType.toLowerCase()}`;
        live.set(serverType, {
          arn,
          serverType,
          authType,
          ...(token.startsWith("arn:") && { resource: token }),
        });
        tokens.set(serverType, token);
        return { arn };
      },
      DeleteSourceCredentials({ arn }) {
        const found = [...live.values()].find((entry) => entry.arn === arn);
        if (!found) throw awsError("ResourceNotFoundException");
        live.delete(found.serverType);
      },
    },
  );
  vi.stubEnv("GIT_TOKEN", TOKEN);
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const deploy = (config: object, version?: string) =>
  fake.deploy(() => {
    new CodeBuildSourceCredential("git", {
      config: {
        ServerType: "GITHUB",
        ...config,
        ...(version && {
          Token: new sources.Env("token", {
            config: { key: "GIT_TOKEN", version },
          }).credentials.value,
        }),
      } as any,
    });
  });
const pat = { AuthType: "PERSONAL_ACCESS_TOKEN" };
const connection = { AuthType: "CODECONNECTIONS", Resource: CONNECTION };

it("imports a token without replacing another, and never stores it", async () => {
  await deploy(pat, "1");
  expect(fake.takeWrites()).toEqual([
    [
      "ImportSourceCredentials",
      {
        serverType: "GITHUB",
        authType: "PERSONAL_ACCESS_TOKEN",
        token: TOKEN,
        shouldOverwrite: false,
      },
    ],
  ]);
  await deploy(pat, "1");
  expect(calls()).toEqual([]);
  vi.stubEnv("GIT_TOKEN", "ghp_secret-second");
  await deploy(pat, "2");
  expect(calls()).toEqual(["ImportSourceCredentials"]);
  expect(tokens.get("GITHUB")).toBe("ghp_secret-second");
  const written = JSON.stringify([
    await fake.runtime.state.values(),
    fake.events,
  ]);
  expect(written).toContain("GITHUB");
  expect(written).not.toContain("ghp_secret");
  await fake.destroy();
  expect(calls()).toEqual(["DeleteSourceCredentials"]);
});

it("doesn't take over the credential of someone else", async () => {
  live.set("GITHUB", { arn: "arn:token/github", serverType: "GITHUB" });
  await expect(deploy(connection)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(calls()).toEqual([]);
  expect(live.size).toBe(1);
});

it("restores the connection, and can change the way to sign in", async () => {
  await deploy(connection);
  calls();
  live.get("GITHUB")!.resource = "arn:other";
  await deploy(connection);
  expect(tokens.get("GITHUB")).toBe(CONNECTION);
  await deploy(pat, "1");
  expect(tokens.get("GITHUB")).toBe(TOKEN);
  expect(calls()).toEqual([
    "ImportSourceCredentials",
    "ImportSourceCredentials",
  ]);
});

it("asks for a token that it needs again", async () => {
  await deploy(pat, "1");
  calls();
  live.get("GITHUB")!.authType = "OAUTH";
  await expect(deploy(pat, "1")).rejects.toThrow("needs the token again");
  expect(calls()).toEqual([]);
  await deploy(pat, "2");
  expect(calls()).toEqual(["ImportSourceCredentials"]);
});

it.each([
  [{ ...pat, Token: TOKEN }, "must be a credential"],
  [pat, "needs Token"],
  [{ AuthType: "SECRETS_MANAGER" }, "needs Resource"],
  [{ ...connection, Username: "me" }, "can't have Username"],
  [{ ...connection, Resource: TOKEN }, "Expected the ARN"],
  [{ AuthType: "OAUTH" }, "Only the CodeBuild console"],
])("refuses %j", async (config, message) => {
  const error: Error = await deploy(config).then(
    () => new Error("none"),
    (error) => error,
  );
  expect(error.message).toContain(message);
  expect(error.message).not.toContain(TOKEN);
  expect(calls()).toEqual([]);
});

it("takes a user name only for Bitbucket", async () => {
  const basic = { AuthType: "BASIC_AUTH", Username: "me@example.com" };
  await expect(deploy(basic, "1")).rejects.toThrow("Only BITBUCKET");
  await deploy({ ...basic, ServerType: "BITBUCKET" }, "1");
  expect(fake.takeWrites()[0]![1]).toMatchObject({
    username: "me@example.com",
    token: TOKEN,
  });
});

it("refuses another provider", async () => {
  await deploy(connection);
  calls();
  await expect(deploy({ ...connection, ServerType: "GITLAB" })).rejects.toThrow(
    "Each ServerType has its own credential",
  );
  expect(calls()).toEqual([]);
});
