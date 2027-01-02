import { afterEach, beforeEach, expect, it } from "vitest";
import {
  StepFunctionsStateMachineAlias,
  StepFunctionsStateMachineVersion,
} from "src/resources/sfn";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const StateMachineArn =
  "arn:aws:states:us-west-2:123456789012:stateMachine:orders";
let versions: Set<string>;
let aliases: Map<string, any>;
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  versions = new Set();
  aliases = new Map();
  fake = fakeDeploys(
    sdkClient("sfn", "SFNClient"),
    [StepFunctionsStateMachineAlias, StepFunctionsStateMachineVersion],
    {
      ListStateMachineVersions: () => ({ stateMachineVersions: [] }),
      PublishStateMachineVersion({ stateMachineArn }) {
        const stateMachineVersionArn = `${stateMachineArn}:1`;
        versions.add(stateMachineVersionArn);
        return { stateMachineVersionArn, creationDate: new Date() };
      },
      DescribeStateMachine: ({ stateMachineArn }) => ({
        stateMachineArn,
        status: "ACTIVE",
      }),
      DescribeStateMachineAlias({ stateMachineAliasArn }) {
        const alias = aliases.get(stateMachineAliasArn);
        if (!alias) throw awsError("ResourceNotFound");
        return { ...alias, stateMachineAliasArn };
      },
      CreateStateMachineAlias(input) {
        const stateMachineAliasArn = `${StateMachineArn}:${input.name}`;
        aliases.set(stateMachineAliasArn, input);
        return { stateMachineAliasArn };
      },
    },
  );
});
afterEach(() => fake.restore());

it("refuses another name for an alias, which its callers use", async () => {
  const deploy = (Name: string) =>
    fake.deploy(
      () =>
        new StepFunctionsStateMachineAlias("live", {
          config: {
            Name,
            RoutingConfiguration: [
              { stateMachineVersionArn: `${StateMachineArn}:1`, weight: 100 },
            ],
          },
        }),
    );
  await deploy("live");
  fake.takeWrites();
  await expect(deploy("other")).rejects.toThrow("would break the callers");
  expect(fake.takeWrites()).toEqual([]);
});

it("refuses to publish a version again for another state machine", async () => {
  const deploy = (name: string) =>
    fake.deploy(
      () =>
        new StepFunctionsStateMachineVersion("v1", {
          config: { StateMachineArn: `${StateMachineArn}${name}` },
        }),
    );
  await deploy("");
  fake.takeWrites();
  await expect(deploy("-2")).rejects.toThrow("delete the published copy");
  expect(fake.takeWrites()).toEqual([]);
});
