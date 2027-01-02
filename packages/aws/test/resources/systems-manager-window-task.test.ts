import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { sources } from "@notation/std/resources";
import { SystemsManagerMaintenanceWindowTask } from "src/resources/ssm";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const WindowId = "mw-00000000000000001";
const role = (name: string) => `arn:aws:iam::123456789012:role/${name}`;
const AWS_ROLE = role("aws-service-role/ssm.amazonaws.com/AWSServiceRole");

let tasks: Map<string, any>;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const live = ({ WindowTaskId }: any = { WindowTaskId: "task-1" }) => {
  const task = tasks.get(WindowTaskId);
  if (!task) throw awsError("DoesNotExistException");
  return task;
};
const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );

beforeEach(() => {
  tasks = new Map();
  failures = {};
  fake = fakeDeploys(
    sdkClient("ssm", "SSMClient"),
    [SystemsManagerMaintenanceWindowTask],
    {
      DescribeMaintenanceWindowTasks: () => ({
        Tasks: [...tasks.values()].map(({ WindowTaskId, Name }) => ({
          WindowTaskId,
          Name,
        })),
      }),
      RegisterTaskWithMaintenanceWindow(input) {
        const WindowTaskId = `task-${tasks.size + 1}`;
        failing("RegisterTaskWithMaintenanceWindow");
        tasks.set(WindowTaskId, {
          ServiceRoleArn: AWS_ROLE,
          ...defined(input),
          WindowTaskId,
        });
        failing("RegisterTaskWithMaintenanceWindow:reply");
        return { WindowTaskId };
      },
      // AWS returns the input of a task as it is.
      GetMaintenanceWindowTask: (input) => live(input),
      UpdateMaintenanceWindowTask({ WindowTaskId, Replace, ...input }) {
        failing("UpdateMaintenanceWindowTask");
        const task = live({ WindowTaskId });
        if (!Replace) return void Object.assign(task, defined(input));
        // With Replace, AWS resets each field that the request leaves out.
        if (input.Priority === undefined) throw awsError("ValidationException");
        tasks.set(WindowTaskId, {
          TaskType: task.TaskType,
          ServiceRoleArn: AWS_ROLE,
          ...defined(input),
          WindowTaskId,
        });
      },
      DeregisterTaskFromMaintenanceWindow: ({ WindowTaskId }) =>
        void tasks.delete(WindowTaskId),
    },
  );
});

afterEach(() => fake.restore());

const folder = mkdtempSync(join(tmpdir(), "ssm-task-"));
afterAll(() => rmSync(folder, { recursive: true }));
const TaskInputFile = join(folder, "input.json");

type Config = ConstructorParameters<
  typeof SystemsManagerMaintenanceWindowTask
>[1]["config"];
const command: Config = {
  WindowId,
  Name: "restart",
  TaskType: "RUN_COMMAND",
  TaskArn: "AWS-RunShellScript",
  Targets: [{ Key: "WindowTargetIds", Values: ["target-1"] }],
  MaxConcurrency: "1",
  MaxErrors: "0",
};
const lambda: Config = {
  WindowId,
  Name: "report",
  TaskType: "LAMBDA",
  TaskArn: "arn:aws:lambda:us-west-2:123456789012:function:report",
};
const deploy = (config: Config) =>
  fake.deploy(
    () => void new SystemsManagerMaintenanceWindowTask("task", { config }),
  );
/**
 * Deploys with the input in a credential, whose version is given. The process
 * keeps the value of a version, so each test has its own versions.
 */
const deploySecret = (config: Config, input: string, version: string) =>
  fake.deploy(() => {
    vi.stubEnv("TASK_INPUT", input);
    const { value } = new sources.Env("input", {
      config: {
        key: "TASK_INPUT",
        version: `${expect.getState().currentTestName} ${version}`,
      },
    }).credentials;
    new SystemsManagerMaintenanceWindowTask("task", {
      config: { ...config, TaskInput: value },
    });
  });
const calls = () => fake.takeWrites().map(([call]) => call);
const saved = async () =>
  JSON.stringify([await fake.runtime.state.values(), fake.events]);
const parameters = (task = live()) =>
  task.TaskInvocationParameters.RunCommand.Parameters;

describe("the input", () => {
  const input = (word: string) =>
    JSON.stringify({ commands: [`echo ${word}-4711`] });

  it("comes from a credential, and isn't in state", async () => {
    await deploySecret(command, input("first"), "1");
    expect(parameters()).toEqual({ commands: ["echo first-4711"] });
    expect(await saved()).not.toContain("first-4711");
    calls();
    await deploySecret(command, input("first"), "1");
    expect(calls()).toEqual([]);

    await deploySecret(command, input("second"), "2");
    expect(parameters()).toEqual({ commands: ["echo second-4711"] });
    expect(await saved()).not.toContain("second-4711");
  });

  it("stays when another setting changes or goes", async () => {
    const all = {
      ...command,
      Description: "Restarts the shop",
      TaskInvocationParameters: { RunCommand: { TimeoutSeconds: 60 } },
    };
    await deploySecret(all, input("first"), "1");
    await deploySecret({ ...all, MaxErrors: "1" }, input("first"), "1");
    expect(parameters()).toEqual({ commands: ["echo first-4711"] });
    await deploySecret(
      {
        ...all,
        TaskInvocationParameters: { RunCommand: { TimeoutSeconds: 90 } },
      },
      input("first"),
      "1",
    );
    expect(live().TaskInvocationParameters.RunCommand).toEqual({
      TimeoutSeconds: 90,
      Parameters: { commands: ["echo first-4711"] },
    });
    await deploySecret({ ...all, Description: undefined }, input("first"), "1");
    expect(live().Description).toBeUndefined();
    expect(parameters()).toEqual({ commands: ["echo first-4711"] });
  });

  it("goes when config no longer has it", async () => {
    await deploySecret(command, input("first"), "1");
    await deploy(command);
    expect(parameters()).toBeUndefined();
  });

  it("stays if someone else set it and config never did", async () => {
    await deploy(command);
    live().TaskInvocationParameters.RunCommand.Parameters = {
      commands: ["theirs-4711"],
    };
    await deploy({
      ...command,
      TaskInvocationParameters: { RunCommand: { Comment: "Shop" } },
    });
    expect(parameters()).toEqual({ commands: ["theirs-4711"] });
    expect(await saved()).not.toContain("theirs-4711");
  });

  it("is refused as plain text, and with a file", async () => {
    await expect(
      deploy({ ...command, TaskInput: input("plain") }),
    ).rejects.toThrow("TaskInput");
    writeFileSync(TaskInputFile, input("file"));
    await expect(
      deploySecret({ ...command, TaskInputFile }, input("first"), "1"),
    ).rejects.toThrow("not both");
    expect(calls()).toEqual([]);
  });

  it("comes from a file, of which state has only the hash", async () => {
    writeFileSync(TaskInputFile, input("file"));
    await deploy({ ...command, TaskInputFile });
    expect(parameters()).toEqual({ commands: ["echo file-4711"] });
    expect(await saved()).not.toContain("file-4711");
    calls();
    await deploy({ ...command, TaskInputFile });
    expect(calls()).toEqual([]);

    // A change outside deploy shows by the hash.
    live().TaskInvocationParameters.RunCommand.Parameters = { commands: ["x"] };
    await deploy({ ...command, TaskInputFile });
    expect(parameters()).toEqual({ commands: ["echo file-4711"] });
  });

  it("isn't in an error, neither of Notation nor of AWS", async () => {
    const wrong = deploySecret(command, "no-json-4711", "1");
    await expect(wrong).rejects.toThrow("has to be a JSON object");
    await expect(wrong).rejects.not.toThrow("no-json-4711");

    writeFileSync(TaskInputFile, input("file"));
    failures.RegisterTaskWithMaintenanceWindow = [
      awsError("ValidationException", "bad value echo file-4711"),
    ];
    const refused = deploy({ ...command, TaskInputFile });
    await expect(refused).rejects.toThrow("bad value");
    await expect(refused).rejects.not.toThrow("file-4711");

    await deploy({ ...command, TaskInputFile });
    failures.UpdateMaintenanceWindowTask = [
      awsError("ValidationException", "bad value echo file-4711"),
    ];
    const update = deploy({
      ...command,
      TaskInputFile,
      TaskInvocationParameters: { RunCommand: { Comment: "Shop" } },
    });
    await expect(update).rejects.toThrow("bad value");
    await expect(update).rejects.not.toThrow("file-4711");
  });

  it("is the payload of a function, with the context of someone else", async () => {
    writeFileSync(TaskInputFile, '{"a":1}');
    await deploy({ ...lambda, TaskInputFile });
    const member = () => live().TaskInvocationParameters.Lambda;
    expect(new TextDecoder().decode(member().Payload)).toBe('{"a":1}');
    member().ClientContext = "theirs";
    writeFileSync(TaskInputFile, '{"a":2}');
    await deploy({ ...lambda, TaskInputFile });
    expect(new TextDecoder().decode(member().Payload)).toBe('{"a":2}');
    expect(member().ClientContext).toBe("theirs");
  });

  it("isn't in an error that quotes the payload of a function", async () => {
    const payload = '{"token":"file-4711"}';
    writeFileSync(TaskInputFile, payload);
    failures.RegisterTaskWithMaintenanceWindow = [
      awsError("ValidationException", `bad value ${payload}`),
    ];
    const refused = deploy({ ...lambda, TaskInputFile });
    await expect(refused).rejects.toThrow("bad value");
    await expect(refused).rejects.not.toThrow("file-4711");
  });

  it("is the input of a state machine, up to 4,096 bytes", async () => {
    const machine: Config = {
      ...lambda,
      TaskType: "STEP_FUNCTIONS",
      TaskArn: "arn:aws:states:us-west-2:123456789012:stateMachine:report",
    };
    await expect(deploySecret(machine, "x".repeat(4_097), "1")).rejects.toThrow(
      "up to 4,096 bytes",
    );
    await deploySecret(machine, '{"a":1}', "2");
    expect(live().TaskInvocationParameters).toEqual({
      StepFunctions: { Input: '{"a":1}' },
    });
  });
});

describe("the other settings", () => {
  it("keeps what someone else set when it sends all settings", async () => {
    await deploy({
      ...command,
      Description: "Restarts the shop",
      AlarmConfiguration: { Alarms: [{ Name: "errors" }] },
    });
    Object.assign(live(), {
      ServiceRoleArn: role("theirs"),
      LoggingInfo: { S3BucketName: "logs", S3Region: "us-west-2" },
    });
    await deploy({
      ...command,
      AlarmConfiguration: { Alarms: [{ Name: "errors" }] },
    });
    expect(live()).toMatchObject({
      ServiceRoleArn: role("theirs"),
      LoggingInfo: { S3BucketName: "logs" },
      AlarmConfiguration: { Alarms: [{ Name: "errors" }] },
      MaxConcurrency: "1",
    });
    expect(live().Description).toBeUndefined();
  });

  it("keeps the targets that someone else set", async () => {
    await deploy({ ...lambda, Description: "Reports" });
    const theirs = {
      Targets: [{ Key: "WindowTargetIds", Values: ["theirs"] }],
      MaxConcurrency: "2",
      MaxErrors: "3",
    };
    Object.assign(live(), theirs);
    await deploy(lambda);
    expect(live()).toMatchObject(theirs);
    expect(live().Description).toBeUndefined();
  });

  it("removes the targets with both limits", async () => {
    const limits = { MaxConcurrency: "1", MaxErrors: "0" };
    await deploy({ ...lambda, Targets: command.Targets, ...limits });
    await deploy(lambda);
    expect(live().Targets).toBeUndefined();
    expect(live().MaxErrors).toBeUndefined();
  });

  it("doesn't send the role of AWS back", async () => {
    await deploy({ ...command, Description: "Restarts the shop" });
    fake.takeWrites();
    await deploy(command);
    const [[, request]] = fake.takeWrites() as any;
    expect(request.Replace).toBe(true);
    expect(request.ServiceRoleArn).toBeUndefined();
  });

  it("removes a role that config no longer has", async () => {
    await deploy({ ...command, ServiceRoleArn: role("shop") });
    await deploy(command);
    expect(live().ServiceRoleArn).toBe(AWS_ROLE);
  });

  it("sends only what changed", async () => {
    await deploy(command);
    fake.takeWrites();
    await deploy({ ...command, Priority: 5 });
    const [[, request]] = fake.takeWrites() as any;
    expect(defined(request)).toEqual({
      WindowId,
      WindowTaskId: "task-1",
      Priority: 5,
    });
  });

  it("removes an invocation setting, and keeps one of someone else", async () => {
    await deploy({
      ...command,
      TaskInvocationParameters: {
        RunCommand: { Comment: "Shop", TimeoutSeconds: 60 },
      },
    });
    live().TaskInvocationParameters.RunCommand.OutputS3KeyPrefix = "theirs";
    await deploy({
      ...command,
      TaskInvocationParameters: { RunCommand: { TimeoutSeconds: 60 } },
    });
    expect(live().TaskInvocationParameters.RunCommand).toEqual({
      TimeoutSeconds: 60,
      OutputS3KeyPrefix: "theirs",
    });
  });
});

it.each<[Partial<Config>, string]>([
  [{ Targets: undefined }, "needs Targets"],
  [{ MaxErrors: undefined }, "needs MaxConcurrency and MaxErrors"],
  [
    { TaskInvocationParameters: { Lambda: { Qualifier: "1" } } },
    "can only have RunCommand",
  ],
  [{ ...lambda, Targets: undefined }, "can't have MaxConcurrency"],
])("refuses %j", async (changes, message) => {
  await expect(deploy({ ...command, ...changes })).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

it("refuses a name that the window has, such as after a lost answer", async () => {
  failures["RegisterTaskWithMaintenanceWindow:reply"] = [
    awsError("InternalServerError", "lost", 500),
  ];
  await expect(deploy(command)).rejects.toThrow();
  await expect(deploy(command)).rejects.toThrow(
    "already has a task named restart",
  );
  expect(tasks.size).toBe(1);
});

it("refuses to change the type of a task", async () => {
  await deploy(lambda);
  await expect(
    deploy({ ...lambda, TaskType: "STEP_FUNCTIONS" }),
  ).rejects.toThrow("can't change the TaskType");
  expect(tasks.size).toBe(1);
});

it("removes the task, also if it is gone", async () => {
  await deploy(command);
  await fake.destroy();
  expect(tasks.size).toBe(0);
  await deploy(command);
  tasks.clear();
  await fake.destroy();
  expect(await fake.runtime.state.values()).toEqual([]);
});
