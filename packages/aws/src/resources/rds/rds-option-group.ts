// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import type { DescribeOptionGroupsOutput } from "@notation/blueprints-aws-rds";
import type { OptionGroupEngineName } from "@notation/blueprints-aws-rds/option-group";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, tagTarget, type Tags } from "src/resources/utils/tags";
import { knownError } from "src/resources/utils/database/errors";
import { databaseName } from "src/resources/utils/database/names";
import { createGroup, groupExists } from "src/resources/utils/database/group";
import { rdsClient } from "./client";
import { rejectGroupChange } from "./group";
import { readTags, writeTags } from "./tags";

const values = (
  await optionalPackage(
    "rds",
    () => import("@notation/blueprints-aws-rds/option-group"),
  )
).values;

export type RDSOption = {
  OptionName: string;
  Port?: number;
  OptionVersion?: string;
  OptionSettings?: { Name: string; Value: string }[];
  VpcSecurityGroupMemberships?: string[];
};

export type RDSOptionGroupKey = { OptionGroupName: string };

export type RDSOptionGroupUpdateParams = {
  Options?: RDSOption[];
  ApplyImmediately?: boolean;
  Tags?: Tags;
};

export type RDSOptionGroupCreateParams = RDSOptionGroupKey &
  RDSOptionGroupUpdateParams & {
    EngineName: OptionGroupEngineName;
    MajorEngineVersion: string;
    OptionGroupDescription: string;
  };

export type RDSOptionGroupSchema = {
  Key: RDSOptionGroupKey;
  CreateParams: RDSOptionGroupCreateParams;
  UpdateParams: RDSOptionGroupUpdateParams;
  ReadResult: { OptionGroupArn: string };
};

type LiveGroup = DescribeOptionGroupsOutput["OptionGroupsList"][number];
type LiveOption = LiveGroup["Options"][number];

const KIND = "option group";

const sameName = (a: string | undefined, b: string) =>
  a?.toLowerCase() === b.toLowerCase();

/** Whether the name of a setting says that its value is a secret. */
const holdsSecret = (name: string) =>
  /PASSW|SECRET|CREDENTIAL|PRIVATE_?KEY|TOKEN/i.test(name);

const once = <T>(nameOf: (entry: T) => string) =>
  v.check(
    (entries: T[]) =>
      new Set(entries.map((entry) => nameOf(entry).toLowerCase())).size ===
      entries.length,
    "Expected each name once",
  );

const optionValue = v.strictObject({
  OptionName: v.pipe(v.string(), v.minLength(1)),
  Port: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65_535)),
  ),
  OptionVersion: v.optional(v.pipe(v.string(), v.minLength(1))),
  OptionSettings: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          Name: v.pipe(
            v.string(),
            v.minLength(1),
            v.check(
              (name) => !holdsSecret(name),
              "Notation can't keep this setting out of its state, because its value is a secret. Set it with another tool",
            ),
          ),
          Value: v.string(),
        }),
      ),
      once((setting) => setting.Name),
    ),
  ),
  VpcSecurityGroupMemberships: v.optional(
    v.array(v.pipe(v.string(), v.startsWith("sg-"))),
  ),
});

const rdsOptionGroup = resource<RDSOptionGroupSchema>({
  type: "aws/rds/RDSOptionGroup",
  provider: "@notation/aws/resources/rds",
  deletes: false,
  requireCreateResult: true,
  // rejectChange asks for a new name with every other change that replaces the
  // group, so both can exist.
  replaceCreatesFirst: true,
});

const rdsOptionGroupSchema = rdsOptionGroup.defineSchema({
  /** The name, in lowercase. */
  OptionGroupName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: databaseName(255),
  },
  EngineName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.EngineName),
  },
  /** The major version of the engine, such as `8.0`. */
  MajorEngineVersion: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  OptionGroupDescription: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * The options that are on. Deploy removes every other option of the group,
   * and gives each setting that isn't listed its default.
   *
   * The settings are visible in the state and in plans, so a setting whose
   * name says that it holds a secret is refused.
   */
  Options: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: v.pipe(
      v.array(optionValue),
      once((option) => option.OptionName),
    ),
  },
  /**
   * Whether the instances that use the group get a change at once. With
   * `false`, they get it in their next maintenance window, which RDS doesn't
   * allow for an option with a port.
   */
  ApplyImmediately: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: tagsValue,
  },
  OptionGroupArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * The optional features of the engine, such as audit logs, for RDS DB
 * instances. Aurora and PostgreSQL don't use option groups. A change reaches
 * every instance that uses the group, and some changes restart them.
 *
 * Create fails when a group has the name, and deploy doesn't take it over. A
 * new name creates the new group before the old one is deleted, and RDS refuses
 * to delete a group that an instance or a snapshot uses.
 *
 * Follows the blueprint `aws/rds/option-group` at version 1.0.0.
 */
export const RDSOptionGroup = rdsOptionGroupSchema.defineOperations({
  create: async (params, context) => {
    const name = params.OptionGroupName;
    const rds = rdsClient();
    await createGroup(name, context, {
      create: async () => {
        if (await findGroup(name)) throw groupExists(KIND, name);
        try {
          await rds.createOptionGroup({
            OptionGroupName: name,
            EngineName: params.EngineName,
            MajorEngineVersion: params.MajorEngineVersion,
            OptionGroupDescription: params.OptionGroupDescription,
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          const known = knownError(error);
          if (known?.kind === "already exists") {
            throw groupExists(KIND, name, error);
          }
          throw mapToStandardCreateError(error, { known });
        }
      },
      configure: () => writeOptions(name, params),
      remove: () => deleteGroup(name),
    });
  },

  // The engine, its version and the description are left out, because a
  // difference in them would replace the group.
  read: async ({ OptionGroupName }, _context, params) => {
    const group = await requireGroup(OptionGroupName);
    return {
      OptionGroupName,
      OptionGroupArn: group.OptionGroupArn,
      Options: readOptions(
        group.Options,
        Array.isArray(params?.Options) ? params.Options : [],
      ),
      Tags: await readTags(tagTarget(group.OptionGroupArn, "OptionGroupArn")),
    };
  },

  update: async ({ OptionGroupName }, patch, params) => {
    if ("Options" in patch) {
      await writeOptions(OptionGroupName, params);
    }
    if ("Tags" in patch) {
      const group = await requireGroup(OptionGroupName);
      await writeTags(
        tagTarget(group.OptionGroupArn, "OptionGroupArn"),
        params.Tags ?? {},
      );
    }
  },

  delete: async ({ OptionGroupName }) => deleteGroup(OptionGroupName),

  rejectChange: (previous, desired, context) => {
    const rejected = rejectGroupChange(
      KIND,
      "OptionGroupName",
      ["EngineName", "MajorEngineVersion", "OptionGroupDescription"],
      previous,
      desired,
      context,
    );
    if (rejected || !desired || context.replace) return rejected;
    if (!Array.isArray(desired.Options)) return undefined;
    for (const option of previous.Options ?? []) {
      const kept = desired.Options.find(({ OptionName }) =>
        sameName(OptionName, option.OptionName),
      );
      const removed =
        kept && UNSETTABLE.find((name) => option[name] && !kept[name]);
      if (removed) {
        return `AWS doesn't say how to remove ${removed} from the option ${option.OptionName}. Set it to another value instead, or remove the option, deploy, and add it again.`;
      }
    }
    return undefined;
  },
});

export type RDSOptionGroupInstance = InstanceType<typeof RDSOptionGroup>;

const UNSETTABLE = [
  "Port",
  "OptionVersion",
  "VpcSecurityGroupMemberships",
] as const;

async function findGroup(
  OptionGroupName: string,
): Promise<LiveGroup | undefined> {
  const rds = rdsClient();
  try {
    const { OptionGroupsList } = await rds.describeOptionGroups({
      OptionGroupName,
    });
    return OptionGroupsList.find(
      (group) => group.OptionGroupName === OptionGroupName,
    );
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function requireGroup(name: string): Promise<LiveGroup> {
  const group = await findGroup(name);
  if (!group) throw new ResourceNotFoundError("The option group was not found");
  return group;
}

async function deleteGroup(OptionGroupName: string): Promise<void> {
  const rds = rdsClient();
  try {
    await rds.deleteOptionGroup({ OptionGroupName });
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") return;
    if (known?.kind === "refused") {
      throw new ResourceDeletionRefusedError(
        `${(error as Error).message} RDS only deletes an option group that no DB instance and no manual or automated snapshot uses. Move the instances and the manual snapshots to another group, and wait until the automated snapshots expire.`,
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}

/**
 * Returns the options to compare with the config: each of `wanted` with the
 * live values of the members that it sets, and then the name of each other
 * option.
 */
function readOptions(
  live: LiveOption[] = [],
  wanted: RDSOption[],
): RDSOption[] {
  const known = wanted.flatMap((option) => {
    const found = live.find(({ OptionName }) =>
      sameName(OptionName, option.OptionName),
    );
    return found ? [readOption(found, option)] : [];
  });
  const others = live
    .filter(
      ({ OptionName }) =>
        !wanted.some((option) => sameName(OptionName, option.OptionName)),
    )
    .map(({ OptionName = "" }) => ({ OptionName }));
  return [...known, ...others];
}

function readOption(live: LiveOption, wanted: RDSOption): RDSOption {
  const read: RDSOption = { OptionName: wanted.OptionName };
  if (wanted.Port !== undefined) read.Port = live.Port;
  if (wanted.OptionVersion !== undefined) {
    read.OptionVersion = live.OptionVersion;
  }
  const named = (wanted.OptionSettings ?? []).flatMap(({ Name }) => {
    const found = live.OptionSettings?.find((entry) =>
      sameName(entry.Name, Name),
    );
    return found ? [{ Name, Value: found.Value ?? "" }] : [];
  });
  // RDS returns every setting. Of those that `wanted` doesn't name, only one
  // that someone has changed is a difference. A secret must not get into a
  // plan, so writeOptions looks for those.
  const others = changedSettings(live).filter(
    ({ Name }) =>
      !holdsSecret(Name) && !named.some((entry) => sameName(entry.Name, Name)),
  );
  if (wanted.OptionSettings || others.length > 0) {
    read.OptionSettings = [...named, ...others];
  }
  if (wanted.VpcSecurityGroupMemberships) {
    const groups = (live.VpcSecurityGroupMemberships ?? []).flatMap(
      ({ VpcSecurityGroupId }) => VpcSecurityGroupId ?? [],
    );
    read.VpcSecurityGroupMemberships = sameValue(
      [...groups].sort(),
      [...wanted.VpcSecurityGroupMemberships].sort(),
    )
      ? wanted.VpcSecurityGroupMemberships
      : groups;
  }
  return Object.fromEntries(
    Object.entries(read).filter(([, value]) => value !== undefined),
  ) as RDSOption;
}

/** The settings of an option that don't have their default. */
const changedSettings = (live: LiveOption) =>
  (live.OptionSettings ?? []).flatMap(
    ({ Name = "", Value, DefaultValue, IsModifiable }) =>
      IsModifiable && Value && Value !== DefaultValue ? [{ Name, Value }] : [],
  );

/**
 * Makes the options of a group equal to `params`, in one request. RDS gives a
 * setting that the request for an option leaves out its default.
 */
async function writeOptions(
  OptionGroupName: string,
  params: RDSOptionGroupUpdateParams,
): Promise<void> {
  const wanted = params.Options ?? [];
  const live = (await requireGroup(OptionGroupName)).Options ?? [];
  const current = readOptions(live, wanted);

  const OptionsToRemove = current
    .map(({ OptionName }) => OptionName)
    .filter(
      (name) => !wanted.some(({ OptionName }) => sameName(OptionName, name)),
    );
  const OptionsToInclude = wanted.filter(
    (option) => !current.some((other) => sameValue(other, option)),
  );
  if (OptionsToRemove.length === 0 && OptionsToInclude.length === 0) return;
  for (const { OptionName } of OptionsToInclude) {
    const found = live.find((option) =>
      sameName(option.OptionName, OptionName),
    );
    const secret =
      found && changedSettings(found).find(({ Name }) => holdsSecret(Name));
    if (secret) {
      throw new Error(
        `A change of the option ${OptionName} would reset its setting ${secret.Name}, which holds a secret that Notation doesn't know. Make the change with another tool, and then change your code.`,
      );
    }
  }

  const rds = rdsClient();
  try {
    await rds.modifyOptionGroup({
      OptionGroupName,
      OptionsToInclude:
        OptionsToInclude.length > 0 ? OptionsToInclude : undefined,
      OptionsToRemove: OptionsToRemove.length > 0 ? OptionsToRemove : undefined,
      ApplyImmediately: params.ApplyImmediately ?? true,
    });
  } catch (error) {
    throw mapToStandardError(error, {
      known: knownError(error),
    });
  }
}
