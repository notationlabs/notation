// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type {
  CreateDiskInput,
  GetDiskOutput,
} from "@notation/blueprints-aws-lightsail";
import { tagsValue } from "src/resources/tags";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import type { Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { lightsailClient } from "./client";
import {
  addOnChanges,
  checkInstanceExists,
  createNamed,
  deleteNamed,
  diskAddOnsValue,
  findInstance,
  findNamed,
  liveTags,
  makeChanges,
  nameValue,
  observedAddOns,
  optional,
  orNull,
  output,
  required,
  restoreDateValue,
  restoreProblem,
  send,
  tagChanges,
  tagRequest,
  text,
  type AutoSnapshot,
  type Change,
  type Context,
} from "./shared";

export type LightsailDiskKey = { DiskName: string };

export type LightsailDiskUpdateParams = {
  AttachedTo?: string;
  Path?: string;
  AddOns?: AutoSnapshot[];
  Tags?: Tags;
};

export type LightsailDiskCreateParams = LightsailDiskKey &
  LightsailDiskUpdateParams & {
    AvailabilityZone: string;
    SizeInGb: number;
    DiskSnapshotName?: string;
    SourceDiskName?: string;
    RestoreDate?: string;
    UseLatestRestorableAutoSnapshot?: true;
  };

export type LightsailDiskSchema = {
  Key: LightsailDiskKey;
  CreateParams: LightsailDiskCreateParams;
  UpdateParams: LightsailDiskUpdateParams;
  ReadResult: { Arn?: string };
};

const NAME = "LightsailDisk";

const fixed = (
  name: string,
  why = `Lightsail can't change ${name} of a disk`,
) =>
  ({
    immutable: true,
    rejectReplace: () =>
      `${why}, and a new disk would be empty or hold older files. Set ${name} back, or declare another disk with its own ID and name, copy the files, and then remove this one.`,
  }) as const;

const lightsailDiskSchema = resource<LightsailDiskSchema>({
  type: "aws/lightsail/LightsailDisk",
  provider: "@notation/aws/resources/lightsail",
  deletes: "files and automatic snapshots",
  requireCreateResult: true,
  readLagsCreate: true,
  untested: true,
}).defineSchema({
  DiskName: {
    ...required,
    ...fixed("DiskName"),
    primaryKey: true,
    value: nameValue,
  },
  /** The zone of the instance that uses the disk, such as `eu-west-1a`. */
  AvailabilityZone: {
    ...required,
    ...fixed("AvailabilityZone"),
    value: text,
  },
  SizeInGb: {
    ...required,
    ...fixed(
      "SizeInGb",
      "Lightsail can't resize a disk. It can only make a larger one from a snapshot",
    ),
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(16_000, "Expected at most 16,000 GB"),
    ),
  },
  /** The manual snapshot that the new disk is a copy of. */
  DiskSnapshotName: {
    ...optional,
    ...fixed("DiskSnapshotName"),
    value: nameValue,
  },
  /** The disk whose automatic snapshot the new disk is a copy of. */
  SourceDiskName: {
    ...optional,
    ...fixed("SourceDiskName"),
    value: nameValue,
  },
  RestoreDate: {
    ...optional,
    ...fixed("RestoreDate"),
    value: restoreDateValue,
  },
  UseLatestRestorableAutoSnapshot: {
    ...optional,
    ...fixed("UseLatestRestorableAutoSnapshot"),
    value: v.literal(true),
  },
  /**
   * The name of the instance that uses the disk. Needs `Path`. Without both,
   * deploy leaves an attachment that someone else made as it is.
   */
  AttachedTo: { ...optional, value: nameValue },
  /** The device path in the instance, such as `/dev/xvdf`. */
  Path: { ...optional, value: text },
  /** Daily snapshots. Without it, deploy leaves this setting as it is. */
  AddOns: { ...optional, value: diskAddOnsValue },
  Tags: { ...optional, default: {}, value: tagsValue },
  Arn: output,
} as const);

/**
 * Untested. Replacement is disabled. A disk that an instance can use next to
 * its system disk. Deploy detaches it only from a stopped instance.
 *
 * Follows the blueprint `aws/lightsail/disk` at version 1.0.0.
 */
export const LightsailDisk = lightsailDiskSchema.defineOperations({
  create: async (params, context) => {
    const { DiskName } = params;
    if (!createdKey(context)) {
      const problem = invalidSettings(params);
      if (problem) throw new Error(problem);
      await createNamed(
        nameOf(DiskName),
        () => findDisk(DiskName),
        () => createDisk(params),
      );
    }
    if (params.AttachedTo === undefined) return;
    await finishCreate(NAME, DiskName, context, async (current) => {
      const live = await findDisk(DiskName);
      if (!live) {
        throw waiting(`Lightsail to create ${nameOf(DiskName)}`, current);
      }
      checkSettled(live, current);
      await makeChanges(attachment(live, params, undefined), current);
    });
  },

  // The params that can't change are left out.
  read: async ({ DiskName }, context, params) => {
    checkCreated(NAME, DiskName);
    const live = await readDisk(DiskName);
    checkSettled(live, context);
    return {
      DiskName,
      ...(params?.AttachedTo !== undefined && {
        AttachedTo: orNull(instanceOf(live)),
        Path: orNull(instanceOf(live) && live.path),
      }),
      ...observedAddOns(live, params?.AddOns),
      Tags: liveTags(live),
      Arn: live.arn,
    };
  },

  update: async ({ DiskName }, patch, params, state, context) =>
    keepContext(context, async () => {
      const problem = attachmentProblem(params);
      if (problem) throw new Error(problem);
      const live = await readDisk(DiskName);
      checkSettled(live, context);
      const changes: Change[] = [];
      if ("AttachedTo" in patch || "Path" in patch) {
        changes.push(...attachment(live, params, state.AttachedTo));
      }
      if ("AddOns" in patch) {
        changes.push(
          ...addOnChanges(DiskName, live, params.AddOns, state.AddOns),
        );
      }
      if ("Tags" in patch) {
        changes.push(...tagChanges(DiskName, live, params.Tags));
      }
      await makeChanges(changes, context);
    }),

  delete: async ({ DiskName }, _state, context) =>
    deleteNamed(nameOf(DiskName), context, {
      find: () => findDisk(DiskName),
      before: async (live) => {
        const instance = instanceOf(live);
        if (instance === undefined) return;
        if (!context?.detaching) {
          const problem = await runningProblem(DiskName, instance);
          if (problem) throw new ResourceDeletionRefusedError(problem);
          await send(`detach ${nameOf(DiskName)}`, () =>
            lightsailClient().detachDisk({ diskName: DiskName }),
          );
        }
        throw waiting(`Lightsail to detach ${nameOf(DiskName)}`, context, {
          detaching: true,
        });
      },
      // Lightsail keeps a disk that has add-ons without this.
      remove: () =>
        lightsailClient().deleteDisk({
          diskName: DiskName,
          forceDeleteAddOns: true,
        }),
    }),

  rejectChange: (_previous, desired, { replace }) =>
    replace
      ? "Replacing this LightsailDisk would delete its files and automatic snapshots."
      : desired && attachmentProblem(desired),
});

export type LightsailDiskInstance = InstanceType<typeof LightsailDisk>;

type LiveDisk = GetDiskOutput["disk"];
type Attachment = Pick<LightsailDiskCreateParams, "AttachedTo" | "Path">;

const nameOf = (name: string) => `the disk ${name}`;
const instanceOf = (live: LiveDisk) =>
  live.isAttached || live.state === "in-use" ? live.attachedTo : undefined;

const findDisk = async (diskName: string) =>
  (await findNamed(NAME, () => lightsailClient().getDisk({ diskName })))?.disk;

async function readDisk(name: string): Promise<LiveDisk> {
  const live = await findDisk(name);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

const checkSettled = (live: LiveDisk, context: Context) =>
  checkState(
    nameOf(live.name),
    live.state,
    { changing: ["pending"], failed: ["error"] },
    context,
  );

const attachmentProblem = ({ AttachedTo, Path }: Attachment) =>
  (AttachedTo === undefined) === (Path === undefined)
    ? undefined
    : "An attached disk needs both AttachedTo and Path.";

const invalidSettings = (params: LightsailDiskCreateParams) =>
  attachmentProblem(params) ??
  restoreProblem(
    params,
    ["DiskSnapshotName", params.DiskSnapshotName],
    ["SourceDiskName", params.SourceDiskName],
  );

function createDisk(params: LightsailDiskCreateParams) {
  const lightsail = lightsailClient();
  const request: CreateDiskInput = {
    diskName: params.DiskName,
    availabilityZone: params.AvailabilityZone,
    sizeInGb: params.SizeInGb,
    addOns: params.AddOns?.length ? params.AddOns : undefined,
    tags: tagRequest(params.Tags),
  };
  if (!params.DiskSnapshotName && !params.SourceDiskName) {
    return lightsail.createDisk(request);
  }
  return lightsail.createDiskFromSnapshot({
    ...request,
    diskSnapshotName: params.DiskSnapshotName,
    sourceDiskName: params.SourceDiskName,
    restoreDate: params.RestoreDate,
    useLatestRestorableAutoSnapshot: params.UseLatestRestorableAutoSnapshot,
  });
}

/**
 * Why deploy doesn't detach a disk. A running instance can still write to it,
 * and would lose what it hasn't written yet.
 */
async function runningProblem(
  disk: string,
  instanceName: string,
): Promise<string | undefined> {
  const instance = await findInstance(instanceName);
  const state = instance?.state?.name;
  if (!instance || state === "stopped") return undefined;
  return `${disk} is attached to the instance ${instanceName}, which is ${state}. Deploy detaches a disk only from a stopped instance, because files can be lost otherwise. Unmount the disk, stop the instance in Lightsail, and then try again.`;
}

/** `recorded` is the instance that config had before. */
function attachment(
  live: LiveDisk,
  { DiskName, AttachedTo, Path }: LightsailDiskKey & Attachment,
  recorded: string | undefined,
): Change[] {
  const lightsail = lightsailClient();
  const current = instanceOf(live);
  const inPlace =
    current !== undefined && current === AttachedTo && live.path === Path;
  return [
    {
      name: `detach ${nameOf(DiskName)}`,
      needed:
        current !== undefined &&
        (AttachedTo === undefined ? current === recorded : !inPlace),
      send: async () => {
        if (AttachedTo !== undefined) await checkInstanceExists(AttachedTo);
        const problem = await runningProblem(DiskName, current!);
        if (problem) throw new Error(problem);
        return lightsail.detachDisk({ diskName: DiskName });
      },
    },
    {
      name: `attach ${nameOf(DiskName)} to ${AttachedTo}`,
      needed: AttachedTo !== undefined && !inPlace,
      send: () =>
        lightsail.attachDisk({
          diskName: DiskName,
          instanceName: AttachedTo!,
          diskPath: Path!,
        }),
    },
  ];
}
