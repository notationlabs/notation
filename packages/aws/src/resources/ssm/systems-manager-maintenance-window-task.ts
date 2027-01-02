// Checking level: untested
import { readFile } from "node:fs/promises";
import * as v from "valibot";
import { fromProjectRoot } from "@notation/core/paths";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
} from "@notation/resource";
import type {
  GetMaintenanceWindowTaskOutput,
  RegisterTaskWithMaintenanceWindowInput,
  UpdateMaintenanceWindowTaskInput,
} from "@notation/blueprints-aws-ssm";
import { isSet, refusePlainSecret } from "src/resources/utils/config-params";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { hideSentBack } from "src/resources/utils/sent-back";
import { observedSettings } from "src/resources/utils/settings";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { systemsManagerClient } from "./client";
import { contentHash } from "./content-hash";
import { ssmCalls } from "./errors";
import { SystemsManagerMaintenanceWindow } from "./systems-manager-maintenance-window";
import { SystemsManagerMaintenanceWindowTarget } from "./systems-manager-maintenance-window-target";

const values = (
  await optionalPackage(
    "ssm",
    () => import("@notation/blueprints-aws-ssm/maintenance-window-task"),
  )
).values;

const NAME = "SystemsManagerMaintenanceWindowTask";

const text = (min: number, max: number) =>
  v.pipe(v.string(), v.minLength(min), v.maxLength(max));
const documentVersion = v.pipe(
  v.string(),
  v.regex(
    /^(\$LATEST|\$DEFAULT|[1-9][0-9]*)$/,
    "Expected $LATEST, $DEFAULT or the number of a version",
  ),
);
const roleArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:[^:]+:iam::\d{12}:role\/.+$/,
    "Expected the ARN of an IAM role",
  ),
);

const targets = v.pipe(
  v.array(
    v.strictObject({
      /** Such as `WindowTargetIds` or `InstanceIds`. */
      Key: text(1, 163),
      Values: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(50)),
    }),
  ),
  v.minLength(1),
  v.maxLength(5),
);

const alarmConfiguration = v.strictObject({
  /** Whether to go on if AWS can't read the state of the alarm. */
  IgnorePollAlarmFailure: v.optional(v.boolean()),
  Alarms: v.pipe(v.array(v.strictObject({ Name: text(1, 255) })), v.length(1)),
});

const RUN_COMMAND = "TaskInvocationParameters.RunCommand";
const invocationParameters = v.strictObject({
  RunCommand: v.optional(
    v.strictObject({
      Comment: v.optional(text(1, 100)),
      CloudWatchOutputConfig: v.optional(
        v.strictObject({
          CloudWatchLogGroupName: v.optional(text(1, 512)),
          CloudWatchOutputEnabled: v.optional(v.boolean()),
        }),
      ),
      DocumentHash: v.optional(text(1, 256)),
      DocumentHashType: v.optional(
        v.picklist(values[`${RUN_COMMAND}.DocumentHashType`]),
      ),
      DocumentVersion: v.optional(documentVersion),
      NotificationConfig: v.optional(
        v.strictObject({
          NotificationArn: v.optional(text(1, 2_048)),
          NotificationEvents: v.optional(
            v.array(
              v.picklist(
                values[`${RUN_COMMAND}.NotificationConfig.NotificationEvents`],
              ),
            ),
          ),
          NotificationType: v.optional(
            v.picklist(
              values[`${RUN_COMMAND}.NotificationConfig.NotificationType`],
            ),
          ),
        }),
      ),
      /** The bucket for the output of the commands. */
      OutputS3BucketName: v.optional(text(3, 63)),
      OutputS3KeyPrefix: v.optional(text(1, 500)),
      /** The role with which Run Command sends notifications. */
      ServiceRoleArn: v.optional(roleArn),
      /** How long a command can wait until it starts. */
      TimeoutSeconds: v.optional(
        v.pipe(v.number(), v.integer(), v.minValue(30), v.maxValue(2_592_000)),
      ),
    }),
  ),
  Automation: v.optional(
    v.strictObject({ DocumentVersion: v.optional(documentVersion) }),
  ),
  StepFunctions: v.optional(
    v.strictObject({
      /** The name of the execution. */
      Name: v.optional(text(1, 80)),
    }),
  ),
  Lambda: v.optional(
    v.strictObject({
      /** A version or an alias of the function. */
      Qualifier: v.optional(text(1, 128)),
    }),
  ),
});

type InvocationParameters = v.InferOutput<typeof invocationParameters>;
type TaskType = (typeof values)["TaskType"][number];

/** The member of TaskInvocationParameters for each type of task. */
const MEMBER = {
  RUN_COMMAND: "RunCommand",
  AUTOMATION: "Automation",
  STEP_FUNCTIONS: "StepFunctions",
  LAMBDA: "Lambda",
} as const satisfies Record<TaskType, keyof InvocationParameters>;

export type SystemsManagerMaintenanceWindowTaskKey = {
  WindowId: string;
  WindowTaskId: string;
};

export type SystemsManagerMaintenanceWindowTaskUpdateParams = {
  Name: string;
  TaskArn: string;
  Targets?: v.InferOutput<typeof targets>;
  MaxConcurrency?: string;
  MaxErrors?: string;
  TaskInvocationParameters?: InvocationParameters;
  TaskInput?: string;
  TaskInputFile?: string;
  TaskInputFrom: "credential" | "file" | "nothing";
  TaskInputSha256?: string;
  ServiceRoleArn?: string;
  Priority?: number;
  Description?: string;
  CutoffBehavior?: (typeof values)["CutoffBehavior"][number];
  AlarmConfiguration?: v.InferOutput<typeof alarmConfiguration>;
};

export type SystemsManagerMaintenanceWindowTaskCreateParams =
  SystemsManagerMaintenanceWindowTaskUpdateParams & {
    WindowId: string;
    TaskType: TaskType;
  };

export type SystemsManagerMaintenanceWindowTaskSchema = {
  Key: SystemsManagerMaintenanceWindowTaskKey;
  CreateParams: SystemsManagerMaintenanceWindowTaskCreateParams;
  UpdateParams: SystemsManagerMaintenanceWindowTaskUpdateParams;
  ReadResult: {};
};

const systemsManagerMaintenanceWindowTask =
  resource<SystemsManagerMaintenanceWindowTaskSchema>({
    type: "aws/ssm/SystemsManagerMaintenanceWindowTask",
    provider: "@notation/aws/resources/ssm",
    deletes: "input of the task, if it was set outside Notation",
    untested: true,
    blocksDeleteOf: [
      // The task belongs to the window, and is lost with it.
      SystemsManagerMaintenanceWindow.type,
      // AWS refuses to remove a target that a task uses.
      SystemsManagerMaintenanceWindowTarget.type,
    ],
  });

const systemsManagerMaintenanceWindowTaskSchema =
  systemsManagerMaintenanceWindowTask.defineSchema({
    WindowTaskId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    WindowId: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^mw-[0-9a-f]{17}$/,
          "Expected the ID of a maintenance window, such as mw-0123456789abcdef0",
        ),
      ),
    },
    TaskType: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.picklist(values.TaskType),
      rejectReplace: () =>
        "AWS can't change the TaskType of a task. Set it back, or declare another task with its own ID and Name.",
    },
    /** Deploy refuses to create a task with a name that the window has. */
    Name: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9_\-.]{3,128}$/,
          "Expected 3 to 128 letters, digits and _ - .",
        ),
      ),
    },
    /** What to run: the name of a document, or the ARN of something else. */
    TaskArn: {
      propertyType: "param",
      presence: "required",
      value: text(1, 1_600),
    },
    /** The servers to run on, by the ID of a server or a window target. */
    Targets: { propertyType: "param", presence: "optional", value: targets },
    /** How many targets run at once, as a number or a percentage. */
    MaxConcurrency: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.maxLength(7),
        v.regex(
          /^([1-9][0-9]*|[1-9][0-9]%|[1-9]%|100%)$/,
          'Expected a number or a percentage above 0, such as "1" or "10%"',
        ),
      ),
    },
    /** How many errors stop the task from reaching more targets. */
    MaxErrors: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.maxLength(7),
        v.regex(
          /^([1-9][0-9]*|0|[1-9][0-9]%|[0-9]%|100%)$/,
          'Expected a number or a percentage, such as "0" or "10%"',
        ),
      ),
    },
    /** How to run the task. Only the member for the TaskType can be set. */
    TaskInvocationParameters: {
      propertyType: "param",
      presence: "optional",
      value: invocationParameters,
    },
    /**
     * What the task gets, as JSON in a credential: the Parameters of a document,
     * the Input of a state machine or the Payload of a function.
     */
    TaskInput: {
      propertyType: "param",
      presence: "optional",
      sensitive: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** A file with the same, relative to the project root. */
    TaskInputFile: {
      propertyType: "param",
      presence: "optional",
      hidden: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** Tells an input that config has removed from a credential without news. */
    TaskInputFrom: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(["credential", "file", "nothing"]),
    },
    /** Stands for the text of the file in state, plans and comparisons. */
    TaskInputSha256: {
      propertyType: "param",
      presence: "optional",
      value: v.string(),
    },
    /** The role of the task. AWS uses the one of Systems Manager by default. */
    ServiceRoleArn: {
      propertyType: "param",
      presence: "optional",
      value: roleArn,
    },
    /** The task with the lowest number runs first. */
    Priority: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.number(), v.integer(), v.minValue(0)),
      default: 0,
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: text(1, 128),
    },
    /** What happens to a running task at the cutoff of the window. */
    CutoffBehavior: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.CutoffBehavior),
      default: "CONTINUE_TASK",
    },
    /** An alarm that stops the task. */
    AlarmConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: alarmConfiguration,
    },
  } as const);

const TARGETING = ["Targets", "MaxConcurrency", "MaxErrors"] as const;

/** The settings that AWS can remove only with an update that sends them all. */
const REMOVABLE = [
  ...TARGETING,
  "ServiceRoleArn",
  "Description",
  "AlarmConfiguration",
] as const;

const OBSERVED = [...REMOVABLE, "TaskInvocationParameters"] as const;

const maintenanceWindowTaskOperations =
  systemsManagerMaintenanceWindowTaskSchema.defineOperations({
    create: async (params) => {
      checkTask(params);
      const { WindowId, TaskType, Name } = params;
      const input = await newInput(params);
      const member = { ...settingsIn(params, TaskType), ...input };
      await refuseTakenName(WindowId, Name);
      try {
        const { WindowTaskId } = await ssmCalls.create(() =>
          systemsManagerClient().registerTaskWithMaintenanceWindow({
            WindowId,
            TaskType,
            ...settingsRequest(params),
            TaskInvocationParameters: invocation(TaskType, member),
          }),
        );
        if (!WindowTaskId) {
          throw new Error(
            `Systems Manager returned no ID for the task ${Name}. Look at the tasks of the window ${WindowId} before you deploy again.`,
          );
        }
        return { WindowTaskId };
      } catch (error) {
        throw hideInput(error, input);
      }
    },

    // TaskType is left out, because AWS can't change it.
    read: async (key, _context, params) => {
      const live = await readTask(key);
      const input = liveInput(live);
      return {
        ...key,
        Name: live.Name,
        TaskArn: live.TaskArn,
        Priority: live.Priority ?? 0,
        CutoffBehavior: live.CutoffBehavior ?? "CONTINUE_TASK",
        ...observedSettings<Settings>(OBSERVED, liveSettings(live), params),
        ...(params?.TaskInputFile !== undefined && {
          TaskInputSha256:
            input === undefined ? null : contentHash(input, "JSON"),
        }),
      };
    },

    update: async (key, patch, params, state) => {
      const { TaskType } = state;
      checkTask({ ...params, TaskType });
      const live = await readTask(key);
      const type = live.TaskType;
      const liveMember = live.TaskInvocationParameters?.[MEMBER[type]] ?? {};
      const secret = secretPart(type, liveMember);
      const request: Omit<UpdateMaintenanceWindowTaskInput, keyof typeof key> =
        {};

      const replace = REMOVABLE.some(
        (name) => name in patch && params[name] === undefined,
      );
      const inputChanges = INPUT_PARAMS.some((name) => name in patch);
      if (replace || inputChanges || "TaskInvocationParameters" in patch) {
        const input = inputChanges
          ? await changedInput(params, TaskType, secret)
          : secret;
        request.TaskInvocationParameters = invocation(type, {
          // AWS removes each member that the request leaves out.
          ...withOutside(
            withoutSecret(type, liveMember),
            settingsIn(params, type),
            settingsIn(state, type),
          ),
          ...input,
        });
      }

      let unset: Partial<Settings> = {};
      if (replace) {
        // Replace resets each setting that the request leaves out.
        unset = unsetSettings<Settings>(patch, params, liveSettings(live), [
          // AWS takes the two limits only with Targets.
          ...(params.Targets || !live.Targets?.length ? [] : TARGETING),
          "ServiceRoleArn",
          "Description",
          "AlarmConfiguration",
        ]);
        Object.assign(request, settingsRequest({ ...params, ...unset }), {
          LoggingInfo: live.LoggingInfo,
          TaskParameters: notEmpty(live.TaskParameters),
          Replace: true,
        });
      } else {
        // Without Replace, AWS keeps what the request leaves out.
        for (const [name, value] of Object.entries(settingsRequest(params))) {
          if (name in patch) Object.assign(request, { [name]: value });
        }
      }
      if (Object.keys(request).length === 0) return;
      try {
        await ssmCalls.change(() =>
          systemsManagerClient().updateMaintenanceWindowTask({
            ...key,
            ...request,
          }),
        );
      } catch (error) {
        // AWS can quote an input, which can be a secret.
        throw hideInput(
          explainUnsetSettings(error, unset),
          secret,
          secretPart(
            type,
            request.TaskInvocationParameters?.[MEMBER[type]] ?? {},
          ),
          live.TaskParameters,
        );
      }
    },

    delete: async (key) => {
      await ssmCalls.remove(
        () => systemsManagerClient().deregisterTaskFromMaintenanceWindow(key),
        "",
      );
    },

    rejectChange: (_previous, desired) =>
      !desired || isUnknownAfterApply(desired) ? undefined : wrongTask(desired),

    deriveParams: async ({ config }) => {
      refusePlainSecret(config, "TaskInput");
      const credential = isSet(config, "TaskInput");
      const file = isSet(config, "TaskInputFile");
      if (credential && file) {
        throw new Error("Set either TaskInput or TaskInputFile, not both.");
      }
      if (!file)
        return { TaskInputFrom: credential ? "credential" : "nothing" };
      return {
        TaskInputFrom: "file",
        TaskInputSha256: contentHash(
          await readInputFile(config.TaskInputFile as string),
          "JSON",
        ),
      };
    },
  });

/**
 * Untested. Replacement is disabled. A task that a maintenance window runs: a
 * command, a runbook, a Lambda function or a state machine. Create fails if the
 * window has a task with the name. The input of the task can hold secrets, so it
 * comes from a credential or a file, and state never holds it.
 *
 * Follows the blueprint `aws/ssm/maintenance-window-task` at version 1.0.0.
 */
export const SystemsManagerMaintenanceWindowTask = refuseCredentials(
  maintenanceWindowTaskOperations,
  {
    allowed: ["TaskInput"],
    reason:
      "Notation would store it in its state. Only TaskInput can take a credential.",
  },
);

export type SystemsManagerMaintenanceWindowTaskInstance = InstanceType<
  typeof SystemsManagerMaintenanceWindowTask
>;

type Params = SystemsManagerMaintenanceWindowTaskUpdateParams;
type Settings = Pick<Params, (typeof OBSERVED)[number]>;
type LiveTask = GetMaintenanceWindowTaskOutput;
type Member = Record<string, unknown>;

const INPUT_PARAMS = ["TaskInput", "TaskInputFrom", "TaskInputSha256"] as const;

/** Why the params don't go together, as far as they are known. */
function wrongTask(
  params: Partial<SystemsManagerMaintenanceWindowTaskCreateParams>,
): string | undefined {
  const { TaskType, Targets, MaxConcurrency, MaxErrors } = params;
  if (TaskType === "RUN_COMMAND" && Targets === undefined) {
    return "A RUN_COMMAND task needs Targets.";
  }
  if (
    Targets !== undefined &&
    (MaxConcurrency === undefined || MaxErrors === undefined)
  ) {
    return "A task with Targets needs MaxConcurrency and MaxErrors.";
  }
  if (
    Targets === undefined &&
    (MaxConcurrency !== undefined || MaxErrors !== undefined)
  ) {
    return "A task without Targets can't have MaxConcurrency or MaxErrors.";
  }
  const invocationParams = params.TaskInvocationParameters;
  if (typeof TaskType !== "string" || !isPlainObject(invocationParams)) return;
  const other = Object.keys(invocationParams).find(
    (name) => name !== MEMBER[TaskType],
  );
  return other
    ? `A ${TaskType} task can only have ${MEMBER[TaskType]} in TaskInvocationParameters, not ${other}.`
    : undefined;
}

function checkTask(
  params: Partial<SystemsManagerMaintenanceWindowTaskCreateParams>,
): void {
  const problem = wrongTask(params);
  if (problem) throw new Error(problem);
}

const settingsRequest = (
  params: Omit<Params, "TaskInputFrom">,
): Omit<
  RegisterTaskWithMaintenanceWindowInput,
  "WindowId" | "TaskType" | "TaskInvocationParameters"
> => ({
  Name: params.Name,
  TaskArn: params.TaskArn,
  Targets: params.Targets,
  MaxConcurrency: params.MaxConcurrency,
  MaxErrors: params.MaxErrors,
  ServiceRoleArn: params.ServiceRoleArn,
  Priority: params.Priority ?? 0,
  Description: params.Description,
  CutoffBehavior: params.CutoffBehavior ?? "CONTINUE_TASK",
  AlarmConfiguration: params.AlarmConfiguration,
});

const invocation = (type: TaskType, member: Member) =>
  ({
    [MEMBER[type]]: member,
  }) as RegisterTaskWithMaintenanceWindowInput["TaskInvocationParameters"];

const settingsIn = (
  params: Pick<Params, "TaskInvocationParameters">,
  type: TaskType,
): Member => params.TaskInvocationParameters?.[MEMBER[type]] ?? {};

/** The members that can hold a secret. */
const SECRET_MEMBERS: Record<TaskType, string[]> = {
  RUN_COMMAND: ["Parameters"],
  AUTOMATION: ["Parameters"],
  STEP_FUNCTIONS: ["Input"],
  // The resource has no ClientContext. An update keeps the one of someone else.
  LAMBDA: ["Payload", "ClientContext"],
};

const isSecret = (type: TaskType, name: string) =>
  SECRET_MEMBERS[type].includes(name);

const membersOf = (member: Member, keep: (name: string) => boolean): Member =>
  Object.fromEntries(Object.entries(member).filter(([name]) => keep(name)));

const secretPart = (type: TaskType, member: Member) =>
  membersOf(member, (name) => isSecret(type, name));

/** Hides the inputs from an error, also a payload, which is bytes. */
const hideInput = <T>(error: T, ...inputs: (object | undefined)[]): T =>
  hideSentBack(
    error,
    inputs.flatMap((input) =>
      Object.values(input ?? {}).flatMap((value) =>
        value instanceof Uint8Array
          ? [
              new TextDecoder().decode(value),
              Buffer.from(value).toString("base64"),
            ]
          : [value],
      ),
    ),
  );

const withoutSecret = (type: TaskType, member: Member) =>
  membersOf(member, (name) => !isSecret(type, name));

const notEmpty = <T extends object>(value: T | undefined): T | undefined =>
  value && Object.keys(value).length > 0 ? value : undefined;

/** The live settings that state can hold. */
function liveSettings(live: LiveTask): Settings {
  const type = live.TaskType;
  const member = live.TaskInvocationParameters?.[MEMBER[type]] ?? {};
  return {
    Targets: live.Targets?.length
      ? (live.Targets as Settings["Targets"])
      : undefined,
    MaxConcurrency: live.MaxConcurrency,
    MaxErrors: live.MaxErrors,
    // AWS returns its own role for a task that has none.
    ServiceRoleArn: live.ServiceRoleArn?.includes(":role/aws-service-role/")
      ? undefined
      : live.ServiceRoleArn || undefined,
    Description: live.Description || undefined,
    AlarmConfiguration: live.AlarmConfiguration?.Alarms?.length
      ? live.AlarmConfiguration
      : undefined,
    TaskInvocationParameters: {
      [MEMBER[type]]: withoutSecret(type, member),
    } as InvocationParameters,
  };
}

/**
 * Adds to the wanted settings each live one that neither this config nor the
 * one of the last deploy has, because someone else has set it.
 */
function withOutside(live: Member, wanted: Member, previous: Member): Member {
  const merged = { ...wanted };
  for (const [name, value] of Object.entries(live)) {
    if (value === undefined) continue;
    const sent = merged[name];
    const before = previous[name];
    if (sent === undefined) {
      if (before === undefined) merged[name] = value;
    } else if (isPlainObject(sent) && isPlainObject(value)) {
      merged[name] = withOutside(
        value,
        sent,
        isPlainObject(before) ? before : {},
      );
    }
  }
  return merged;
}

/** The live input as the text that a config gives. */
function liveInput(live: LiveTask): string | undefined {
  const { RunCommand, Automation, StepFunctions, Lambda } =
    live.TaskInvocationParameters ?? {};
  switch (live.TaskType) {
    case "RUN_COMMAND":
    case "AUTOMATION": {
      const parameters = notEmpty((RunCommand ?? Automation)?.Parameters);
      return parameters && JSON.stringify(parameters);
    }
    case "STEP_FUNCTIONS":
      return StepFunctions?.Input || undefined;
    case "LAMBDA":
      return Lambda?.Payload?.length
        ? new TextDecoder().decode(Lambda.Payload)
        : undefined;
  }
}

/** Returns the input of the config as AWS takes it, or nothing. */
async function newInput(
  params: Params & { TaskType: TaskType },
): Promise<Member> {
  const input =
    params.TaskInputFrom === "file"
      ? await fileInput(params)
      : params.TaskInput;
  return input === undefined ? {} : inputMember(params.TaskType, input);
}

/** Returns the input after a change of it, with what someone else has set. */
async function changedInput(
  params: Params,
  TaskType: TaskType,
  live: Member,
): Promise<Member> {
  // A credential that didn't change is undefined.
  if (params.TaskInputFrom === "credential" && params.TaskInput === undefined) {
    return live;
  }
  const kept = membersOf(live, (name) => name === "ClientContext");
  return { ...kept, ...(await newInput({ ...params, TaskType })) };
}

/** Never quotes the text, because it can be a secret. */
function inputMember(type: TaskType, input: string): Member {
  if (type === "STEP_FUNCTIONS" || type === "LAMBDA") {
    const size = Buffer.byteLength(input);
    if (size > 4_096) {
      throw new Error(
        `The input of a ${type} task can have up to 4,096 bytes, but it has ${size}.`,
      );
    }
    return type === "LAMBDA"
      ? { Payload: new TextEncoder().encode(input) }
      : { Input: input };
  }
  let Parameters: unknown;
  try {
    Parameters = JSON.parse(input);
  } catch {
    // The message of the parser has a part of the text.
  }
  if (!v.is(v.record(v.string(), v.array(v.string())), Parameters)) {
    throw new Error(
      `The input of a ${type} task has to be a JSON object with a list of strings for each parameter, such as {"commands":["uptime"]}.`,
    );
  }
  return { Parameters };
}

async function readInputFile(file: string): Promise<string> {
  const content = await readFile(fromProjectRoot(file), "utf8");
  if (!content.trim()) throw new Error(`The input file ${file} is empty.`);
  return content;
}

/** An interrupted deploy goes on with the hash that it recorded. */
async function fileInput(params: Params): Promise<string> {
  const content = await readInputFile(params.TaskInputFile!);
  if (contentHash(content, "JSON") !== params.TaskInputSha256) {
    throw new Error(
      `The file ${params.TaskInputFile} changed after the deploy started. Deploy again.`,
    );
  }
  return content;
}

const readTask = (key: SystemsManagerMaintenanceWindowTaskKey) =>
  ssmCalls.read(NAME, () =>
    systemsManagerClient().getMaintenanceWindowTask({
      WindowId: key.WindowId,
      WindowTaskId: key.WindowTaskId,
    }),
  );

/**
 * AWS gives each task an ID and allows two with the same name. So this finds the
 * task of an interrupted create, which would otherwise run twice.
 */
async function refuseTakenName(WindowId: string, Name: string): Promise<void> {
  let NextToken: string | undefined;
  do {
    const page = await ssmCalls.change(() =>
      systemsManagerClient().describeMaintenanceWindowTasks({
        WindowId,
        NextToken,
      }),
    );
    const found = page.Tasks?.find((task) => task.Name === Name);
    if (found) {
      throw new Error(
        `The maintenance window ${WindowId} already has a task named ${Name}, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the task ${found.WindowTaskId}. Remove it from the window and deploy again only if it is yours. Otherwise choose another name.`,
      );
    }
    NextToken = page.NextToken || undefined;
  } while (NextToken);
}
