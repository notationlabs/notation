// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type {
  DescribeParametersOutput,
  GetParameterOutput,
  PutParameterInput,
} from "@notation/blueprints-aws-ssm";
import type { ParameterType } from "@notation/blueprints-aws-ssm/parameter";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { waiting } from "src/resources/utils/wait";
import { systemsManagerClient } from "./client";
import { knownError } from "./errors";
import { readTags, writeTags } from "./tags";

const values = (
  await optionalPackage(
    "ssm",
    () => import("@notation/blueprints-aws-ssm/parameter"),
  )
).values;

export type SystemsManagerParameterKey = { Name: string };

export type SystemsManagerParameterUpdateParams = {
  Value: string;
  Description?: string;
  AllowedPattern?: string;
  KeyId?: string;
  Tier?: "Standard" | "Advanced";
  Tags?: Tags;
};

export type SystemsManagerParameterCreateParams = SystemsManagerParameterKey &
  SystemsManagerParameterUpdateParams & { Type: ParameterType };

export type SystemsManagerParameterSchema = {
  Key: SystemsManagerParameterKey;
  CreateParams: SystemsManagerParameterCreateParams;
  UpdateParams: SystemsManagerParameterUpdateParams;
  ReadResult: { ARN: string; Version: number };
};

const systemsManagerParameter = resource<SystemsManagerParameterSchema>({
  type: "aws/ssm/SystemsManagerParameter",
  provider: "@notation/aws/resources/ssm",
  deletes: "value and version history",
  requireCreateResult: true,
  // Only a new name replaces a parameter, so both can exist.
  replaceCreatesFirst: true,
  // The blueprint calls the results of DescribeParameters best effort, without
  // a limit for how old they can be. This is the lag that Topic allows for.
  readLag: 60,
});

const systemsManagerParameterSchema = systemsManagerParameter.defineSchema({
  /** The full name. A name with a hierarchy starts with a slash. */
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(1_011),
      v.regex(
        /^(?!\/?(aws|ssm))([\w.-]+|(\/[\w.-]+)+)$/i,
        "Expected letters, digits and _ . - with a slash before each level of a hierarchy. A name can't start with aws or ssm",
      ),
    ),
  },
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.Type),
    rejectReplace: () =>
      "AWS can't change the type of a parameter. Declare a parameter with another ID and name instead, and move its readers to it.",
  },
  /** The value. A `StringList` separates its entries with commas. */
  Value: {
    propertyType: "param",
    presence: "required",
    sensitive: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(1_024)),
    default: "",
  },
  /** A regular expression that AWS checks the value against. */
  AllowedPattern: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(1_024)),
    default: "",
  },
  /**
   * The KMS key of a `SecureString`. Without it, AWS uses the account's
   * default key. Deploy can't see a change that was made outside it, but an
   * update keeps the other key if the config doesn't set one.
   */
  KeyId: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9:/_-]{1,256}$/,
        "Expected the ID, ARN or alias of a KMS key",
      ),
    ),
  },
  /** AWS charges for `Advanced`, and can't change it back to `Standard`. */
  Tier: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["Standard", "Advanced"]),
    default: "Standard",
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  ARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The number of the latest version. */
  Version: {
    propertyType: "computed",
    presence: "required",
    value: v.number(),
  },
} as const);

/**
 * A parameter in the Parameter Store of AWS Systems Manager. Create fails when
 * a parameter has the name, and deploy doesn't take it over. Each update of
 * anything but the tags makes a new version. Delete removes all versions, and
 * succeeds when the parameter is already gone.
 *
 * A read never returns the value, so deploy can't see a value that was changed
 * outside it.
 *
 * Follows the blueprint `aws/ssm/parameter` at version 1.0.0.
 */
export const SystemsManagerParameter =
  systemsManagerParameterSchema.defineOperations({
    // AWS refuses a name that exists unless Overwrite is set. The error is a
    // plain one, because deploy takes over a resource that is reported as
    // existing.
    create: async (params) => {
      const systemsManager = systemsManagerClient();
      try {
        await systemsManager.putParameter({
          ...putRequest(params, params.Value),
          Overwrite: false,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "already exists") {
          throw new Error(
            `A parameter named ${params.Name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the parameter. Check the parameter in Systems Manager. Delete it and deploy again only if it is yours and you don't need its value.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // Type is left out, because a difference in it would replace the
    // parameter. AWS can return KeyId in another form than the config has, so
    // it is left out too.
    read: async ({ Name }) => {
      const parameter = await getParameter(Name);
      const [metadata, tags] = await Promise.all([
        describeParameter(Name),
        readTags("Parameter", Name),
      ]);
      return {
        Name,
        ARN: parameter.ARN,
        Version: parameter.Version,
        // The list can lack a new parameter for a while.
        ...(metadata && {
          Description: metadata.Description ?? "",
          AllowedPattern: metadata.AllowedPattern ?? "",
          Tier: metadata.Tier === "Advanced" ? "Advanced" : "Standard",
        }),
        Tags: tags,
      };
    },

    update: async ({ Name }, patch, params, _state, context) => {
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        // A credential that didn't change is undefined, but AWS needs a value.
        const value =
          params.Value ?? (await getParameter(Name, { decrypt: true })).Value;
        // Without a key, AWS encrypts the value with the default one.
        const live =
          params.Type === "SecureString" ? await describeParameter(Name) : {};
        if (!live && !params.KeyId && !("KeyId" in patch)) {
          throw waiting("Systems Manager to list the parameter", context);
        }
        const unset = unsetSettings(patch, params, live ?? {}, ["KeyId"]);
        try {
          await systemsManagerClient().putParameter({
            ...putRequest({ ...params, ...unset }, value),
            Overwrite: true,
          });
        } catch (error) {
          throw explainUnsetSettings(
            mapToStandardError(error, { known: knownError(error) }),
            unset,
          );
        }
      }
      if ("Tags" in patch)
        await writeTags("Parameter", Name, params.Tags ?? {});
    },

    delete: async ({ Name }) => {
      const systemsManager = systemsManagerClient();
      try {
        await systemsManager.deleteParameter({ Name });
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired, { replace, requested }) => {
      if (requested) {
        return `AWS needs 30 seconds after a delete before a parameter can have the same name, so a replacement of ${previous.Name} can fail after the old value is gone. Change its Name instead.`;
      }
      // A new name makes a new parameter, which can have any tier.
      if (replace || !desired) return undefined;
      if (previous.Tier === "Advanced" && desired.Tier !== "Advanced") {
        return `AWS can't change the advanced parameter ${previous.Name} back to Standard. Keep Tier set to "Advanced", or declare a parameter with another ID and name.`;
      }
      return undefined;
    },

    deriveParams: ({ config }) => {
      if (config.KeyId !== undefined && config.Type !== "SecureString") {
        throw new Error(
          "KeyId needs the Type SecureString. AWS doesn't encrypt other parameters with it.",
        );
      }
      return {};
    },
  });

export type SystemsManagerParameterInstance = InstanceType<
  typeof SystemsManagerParameter
>;

/** Sends every field, because AWS doesn't say that an update keeps the rest. */
function putRequest(
  params: SystemsManagerParameterCreateParams,
  Value: string,
): PutParameterInput {
  return {
    Name: params.Name,
    Type: params.Type,
    Value,
    Description: params.Description ?? "",
    AllowedPattern: params.AllowedPattern ?? "",
    KeyId: params.KeyId,
    Tier: params.Tier ?? "Standard",
  };
}

async function getParameter(
  Name: string,
  { decrypt = false } = {},
): Promise<GetParameterOutput["Parameter"]> {
  const systemsManager = systemsManagerClient();
  try {
    const { Parameter } = await systemsManager.getParameter({
      Name,
      WithDecryption: decrypt,
    });
    return Parameter;
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("SystemsManagerParameter was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

/** Only this list returns the description, the pattern and the tier. */
async function describeParameter(
  Name: string,
): Promise<DescribeParametersOutput["Parameters"][number] | undefined> {
  const systemsManager = systemsManagerClient();
  return findEntry(
    async (NextToken) => {
      try {
        const page = await systemsManager.describeParameters({
          ParameterFilters: [{ Key: "Name", Option: "Equals", Values: [Name] }],
          NextToken,
        });
        return { entries: page.Parameters, next: page.NextToken };
      } catch (error) {
        throw mapToStandardError(error, { known: knownError(error) });
      }
    },
    (entry) => [entry.Name],
    [Name],
  );
}
