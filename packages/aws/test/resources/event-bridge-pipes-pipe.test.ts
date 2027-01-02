import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBridgePipesPipe } from "src/resources/pipes";
import { lostReply } from "../settle";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any>;
let pipe: Live | undefined;
/** The states that the next reads return before that of the pipe. */
let states: string[];
/** The state in which the next change ends. */
let ends: string | undefined;
let createFails: Error | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const ARN = "arn:aws:pipes:eu-west-1:123456789012:pipe/orders";
const sqs = (name: string) => `arn:aws:sqs:eu-west-1:123456789012:${name}`;
const lambda = "arn:aws:lambda:eu-west-1:123456789012:function:ship";
const api = (stage: string) =>
  `arn:aws:execute-api:eu-west-1:123456789012:abc/${stage}/GET/orders/*`;

const find = () => {
  if (!pipe) {
    throw awsError("NotFoundException", "Pipe orders does not exist.", 404);
  }
  return pipe;
};
const settle = (changing: string) => {
  states = [changing, changing];
  find().CurrentState = ends ?? find().DesiredState;
  ends = undefined;
};
const service = (arn: string) => arn.split(":")[2];

// Merges like Pipes: it keeps a group that an update leaves out, and replaces
// one that the update has.
const merge = (name: string, sent: Live | undefined) => {
  const live = find();
  if (!sent) return;
  const groups = { ...live[name] };
  for (const [member, value] of Object.entries(sent)) {
    if (value === undefined) continue;
    const empty = value === "" || Object.keys(value).length === 0;
    if (empty && ["InputTemplate", "FilterCriteria"].includes(member)) {
      delete groups[member];
      continue;
    }
    groups[member] = value;
    // Only a create takes this one, and an update keeps it.
    for (const kept of ["StartingPosition", "BatchSize"]) {
      if (live[name][member]?.[kept] === undefined) continue;
      groups[member] = { [kept]: live[name][member][kept], ...groups[member] };
    }
  }
  live[name] = groups;
};

beforeEach(() => {
  pipe = undefined;
  states = [];
  ends = undefined;
  createFails = undefined;
  fake = fakeDeploys(
    sdkClient("pipes", "PipesClient"),
    [EventBridgePipesPipe],
    {
      CreatePipe(input) {
        if (pipe) {
          throw awsError(
            "ConflictException",
            "Pipe orders already exists.",
            409,
          );
        }
        pipe = {
          DesiredState: "RUNNING",
          SourceParameters: {},
          EnrichmentParameters: {},
          TargetParameters: {},
          Tags: {},
          StateReason: "No permission to read the source",
          ...structuredClone(input),
          Arn: ARN,
        };
        settle("CREATING");
        if (createFails) throw createFails;
      },
      DescribePipe() {
        const live = find();
        return { ...live, CurrentState: states.shift() ?? live.CurrentState };
      },
      UpdatePipe(input) {
        const live = find();
        const { SourceParameters, EnrichmentParameters, TargetParameters } =
          input;
        if (input.Target && service(input.Target) !== service(live.Target)) {
          const { InputTemplate } = live.TargetParameters;
          live.TargetParameters = InputTemplate ? { InputTemplate } : {};
        }
        merge("SourceParameters", SourceParameters);
        merge("EnrichmentParameters", EnrichmentParameters);
        merge("TargetParameters", TargetParameters);
        for (const name of [
          "Description",
          "DesiredState",
          "Enrichment",
          "KmsKeyIdentifier",
          "LogConfiguration",
          "RoleArn",
          "Target",
        ]) {
          if (input[name] === "") delete live[name];
          else if (input[name] !== undefined) live[name] = input[name];
        }
        settle("UPDATING");
      },
      DeletePipe() {
        find();
        states = ["DELETING", "DELETING"];
        if (ends) pipe!.CurrentState = ends;
        else {
          const gone = pipe;
          // The pipe stays readable for a while.
          pipe = new Proxy(gone!, {
            get: (live, name) =>
              name === "CurrentState" ? "DELETING" : live[name as string],
          });
          queueMicrotask(() => (pipe = undefined));
        }
      },
      TagResource: ({ tags }) => void Object.assign(find().Tags, tags),
      UntagResource({ tagKeys }) {
        for (const key of tagKeys) delete find().Tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const updates = () =>
  fake
    .takeWrites()
    .filter(([call]) => call === "UpdatePipe")
    .map(([, input]) => input);

type Config = ConstructorParameters<typeof EventBridgePipesPipe>[1]["config"];
const deploy = (config: Partial<Config> = {}) =>
  fake.deploy(() => {
    new EventBridgePipesPipe("orders", {
      config: {
        Name: "orders",
        Source: sqs("source"),
        Target: sqs("target"),
        RoleArn: "arn:aws:iam::123456789012:role/pipe",
        ...config,
      } as Config,
    });
  });

it("waits for the pipe, and then changes nothing", async () => {
  const config: Partial<Config> = {
    Description: "Orders",
    SourceParameters: { SqsQueueParameters: { BatchSize: 5 } },
    Tags: { team: "shop" },
  };
  await deploy(config);
  expect(states).toEqual([]);
  expect(calls()).toEqual(["CreatePipe"]);
  await deploy(config);
  expect(calls()).toEqual([]);

  await deploy({ ...config, Tags: { team: "web" } });
  expect(calls()).toEqual(["TagResource"]);
  await fake.destroy();
  expect(pipe).toBeUndefined();
});

it("reports why a new pipe failed, and tries it again in the next deploy", async () => {
  ends = "CREATE_FAILED";
  await expect(deploy()).rejects.toThrow("No permission to read the source");
  expect(calls()).toEqual(["CreatePipe"]);

  await deploy();
  expect(calls()).toEqual(["UpdatePipe"]);
  expect(pipe!.CurrentState).toBe("RUNNING");
});

it("fails when an update fails, and repeats it in the next deploy", async () => {
  await deploy();
  ends = "UPDATE_FAILED";
  await expect(deploy({ Description: "New" })).rejects.toThrow("UPDATE_FAILED");
  await deploy({ Description: "New" });
  expect(pipe).toMatchObject({ Description: "New", CurrentState: "RUNNING" });
});

it("clears each setting that config no longer has", async () => {
  await deploy({
    Description: "Orders",
    DesiredState: "STOPPED",
    KmsKeyIdentifier: "alias/pipes",
    SourceParameters: {
      FilterCriteria: { Filters: [{ Pattern: '{"body":["a"]}' }] },
      SqsQueueParameters: { MaximumBatchingWindowInSeconds: 10 },
    },
    Enrichment: lambda,
    EnrichmentParameters: { InputTemplate: "<$.body>" },
    TargetParameters: {
      InputTemplate: "<$.id>",
      SqsQueueParameters: { MessageGroupId: "orders" },
    },
    LogConfiguration: {
      Level: "ERROR",
      CloudwatchLogsLogDestination: { LogGroupArn: "arn:aws:logs:::log" },
    },
  });
  await deploy();
  expect(updates()).toEqual([
    {
      Name: "orders",
      RoleArn: "arn:aws:iam::123456789012:role/pipe",
      Target: sqs("target"),
      Description: "",
      DesiredState: "RUNNING",
      KmsKeyIdentifier: "",
      Enrichment: "",
      SourceParameters: { FilterCriteria: {}, SqsQueueParameters: {} },
      TargetParameters: { InputTemplate: "", SqsQueueParameters: {} },
      LogConfiguration: { Level: "OFF" },
    },
  ]);
  await deploy();
  expect(calls()).toEqual([]);

  // Pipes still has the template of the enrichment that was removed.
  await deploy({ Enrichment: lambda });
  expect(pipe!.EnrichmentParameters).toEqual({});
});

it("keeps what someone else has set", async () => {
  const config: Partial<Config> = {
    SourceParameters: { SqsQueueParameters: { BatchSize: 5 } },
    TargetParameters: { InputTemplate: "one" },
  };
  await deploy(config);
  Object.assign(pipe!, { Description: "theirs", DesiredState: "STOPPED" });
  pipe!.SourceParameters.SqsQueueParameters.MaximumBatchingWindowInSeconds = 7;
  pipe!.TargetParameters.SqsQueueParameters = { MessageGroupId: "theirs" };
  fake.takeWrites();

  await deploy(config);
  expect(calls()).toEqual([]);
  await deploy({
    SourceParameters: { SqsQueueParameters: { BatchSize: 6 } },
    TargetParameters: { InputTemplate: "two" },
  });
  expect(pipe).toMatchObject({
    Description: "theirs",
    DesiredState: "STOPPED",
    SourceParameters: {
      SqsQueueParameters: { BatchSize: 6, MaximumBatchingWindowInSeconds: 7 },
    },
    TargetParameters: {
      InputTemplate: "two",
      SqsQueueParameters: { MessageGroupId: "theirs" },
    },
  });
});

it("sends only the new parameters when the target is of another kind", async () => {
  await deploy({
    TargetParameters: { SqsQueueParameters: { MessageGroupId: "orders" } },
  });
  fake.takeWrites();
  await deploy({
    Target: lambda,
    TargetParameters: {
      LambdaFunctionParameters: { InvocationType: "FIRE_AND_FORGET" },
    },
  });
  expect(updates()[0]!.TargetParameters).toEqual({
    LambdaFunctionParameters: { InvocationType: "FIRE_AND_FORGET" },
  });
});

it("doesn't send the settings of a stream that can't change", async () => {
  const stream = (retries = {}): Partial<Config> => ({
    Source: "arn:aws:kinesis:eu-west-1:123456789012:stream/orders",
    SourceParameters: {
      KinesisStreamParameters: {
        StartingPosition: "LATEST",
        ...retries,
      },
    },
  });
  await deploy(stream({ MaximumRetryAttempts: 3 }));
  await deploy(stream());
  expect(updates()[0]!.SourceParameters).toEqual({
    KinesisStreamParameters: {},
  });
  await deploy(stream());
  expect(calls()).toEqual([]);

  await expect(
    deploy({
      ...stream(),
      SourceParameters: {
        KinesisStreamParameters: { StartingPosition: "TRIM_HORIZON" },
      },
    }),
  ).rejects.toThrow("can't change SourceParameters");
});

it("refuses to replace a pipe or to remove what Pipes keeps", async () => {
  const logs = {
    Level: "ERROR",
    CloudwatchLogsLogDestination: { LogGroupArn: "arn:aws:logs:::log" },
  } as const;
  const config: Partial<Config> = {
    SourceParameters: { SqsQueueParameters: { BatchSize: 5 } },
    LogConfiguration: { ...logs, IncludeExecutionData: ["ALL"] },
  };
  await deploy(config);
  fake.takeWrites();
  await expect(deploy({ ...config, Source: sqs("other") })).rejects.toThrow(
    "Replacing a pipe",
  );
  await expect(
    deploy({ ...config, SourceParameters: undefined }),
  ).rejects.toThrow("keeps the BatchSize");
  await expect(deploy({ ...config, LogConfiguration: logs })).rejects.toThrow(
    "keeps IncludeExecutionData",
  );
  expect(calls()).toEqual([]);
});

it("keeps the values of headers out of the state", async () => {
  const config = (key: string): Partial<Config> => ({
    Target: api("prod"),
    TargetParameters: {
      HttpParameters: { HeaderParameters: { "x-api-key": key } },
    },
  });
  await deploy(config("hunter2"));
  const state = JSON.stringify(await fake.runtime.state.values());
  expect(state).toContain("x-api-key");
  expect(state).not.toContain("hunter2");
  await deploy(config("hunter2"));
  expect(calls()).toEqual(["CreatePipe"]);

  await deploy(config("hunter3"));
  expect(pipe!.TargetParameters).toEqual(config("hunter3").TargetParameters);
});

it("refuses a secret in place of its ARN", async () => {
  await expect(
    deploy({
      SourceParameters: {
        ActiveMQBrokerParameters: {
          QueueName: "orders",
          Credentials: { BasicAuth: "user:hunter2" },
        },
      },
    }),
  ).rejects.toThrow("ARN of a Secrets Manager secret");
});

it("doesn't take over a pipe, also after a lost reply", async () => {
  createFails = lostReply();
  await expect(deploy()).rejects.toThrow();
  createFails = undefined;
  await expect(deploy()).rejects.toThrow("already has a pipe");
  expect(pipe).toBeDefined();
});

it("fails when Pipes can't delete the pipe", async () => {
  await deploy();
  ends = "DELETE_FAILED";
  await expect(fake.destroy()).rejects.toThrow("DELETE_FAILED");
});
