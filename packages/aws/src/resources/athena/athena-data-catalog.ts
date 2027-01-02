// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
} from "@notation/resource";
import type {
  CreateDataCatalogInput,
  GetDataCatalogOutput,
  UpdateDataCatalogInput,
} from "@notation/blueprints-aws-athena";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { tagList, type Tags } from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { athenaClient } from "./client";
import { change, find, found, isMissing, readTags, setTags } from "./shared";

const functionArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:[^:]+:lambda:[^:]+:\d{12}:function:.+$/,
    "Expected the ARN of a Lambda function",
  ),
);

const parameters = v.strictObject({
  /** `LAMBDA`: the function that reads both the metadata and the data. */
  function: v.optional(functionArn),
  /** `HIVE` and `LAMBDA`: the function that reads the metadata. */
  "metadata-function": v.optional(functionArn),
  /** `LAMBDA`: the function that reads the data. */
  "record-function": v.optional(functionArn),
  /** `HIVE`: the version of the connector's SDK, such as `1.0`. */
  "sdk-version": v.optional(
    v.pipe(v.string(), v.regex(/^[\w.-]+$/, "Expected a version")),
  ),
  /** `GLUE`: the ID of the account that has the Glue Data Catalog. */
  "catalog-id": v.optional(
    v.pipe(v.string(), v.regex(/^\d{12}$/, "Expected an account ID")),
  ),
});

type Parameters = v.InferOutput<typeof parameters>;

// FEDERATED is left out. Its parameters can hold the password of the data
// source, and it isn't known what a delete removes with it.
const TYPES = ["GLUE", "HIVE", "LAMBDA"] as const;
type CatalogType = (typeof TYPES)[number];

export type AthenaDataCatalogUpdateParams = {
  Parameters: Parameters;
  Description?: string;
  Tags?: Tags;
};

export type AthenaDataCatalogSchema = {
  Key: { Name: string };
  CreateParams: {
    Name: string;
    Type: CatalogType;
  } & AthenaDataCatalogUpdateParams;
  UpdateParams: AthenaDataCatalogUpdateParams;
  ReadResult: {};
};

const athenaDataCatalog = resource<AthenaDataCatalogSchema>({
  type: "aws/athena/AthenaDataCatalog",
  provider: "@notation/aws/resources/athena",
  // The data stays in its source, and deploy can register it again.
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const athenaDataCatalogSchema = athenaDataCatalog.defineSchema({
  /** The name of the catalog in a query, as in `"shop".orders.items`. */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    // Athena finds a catalog by its name in any letter case.
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-z0-9_@-]{1,127}$/,
        "Expected 1 to 127 lowercase letters, digits and _ @ -",
      ),
      v.check(
        (name) => name !== "awsdatacatalog",
        "AWS owns the catalog AwsDataCatalog, and doesn't allow a change",
      ),
    ),
  },
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(TYPES),
    rejectReplace: () =>
      "Athena can't change the Type of a catalog. Declare another catalog with its own ID and name, change your queries, then remove this one.",
  },
  /** Where Athena finds the metadata, which depends on `Type`. */
  Parameters: {
    propertyType: "param",
    presence: "required",
    value: parameters,
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const);

const NAME = "AthenaDataCatalog";

const athenaDataCatalogOperations = athenaDataCatalogSchema.defineOperations({
  create: async (params) => {
    const { Name, Type, Parameters, Description, Tags } = params;
    const problem = invalidParameters(params);
    if (problem) throw new Error(problem);
    if (await findCatalog(Name)) {
      throw new Error(
        `Athena already has a data catalog named ${Name}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name.`,
      );
    }
    try {
      await athenaClient().createDataCatalog({
        Name,
        Type,
        Description,
        Parameters,
        Tags: tagList(Tags, "Key", "Value"),
      } as CreateDataCatalogInput);
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  // Type is left out, because it can't change.
  read: async ({ Name }, _context, params) => {
    const live = found(await findCatalog(Name), NAME);
    return {
      Name,
      Parameters: observedParameters(live.Parameters, params?.Parameters),
      ...(params?.Description !== undefined && {
        Description: live.Description ?? null,
      }),
      Tags: await readTags("datacatalog", Name),
    };
  },

  // An update removes a description that it leaves out. It isn't documented what
  // it does with a parameter.
  update: async ({ Name }, patch, params, state) => {
    if ("Parameters" in patch || "Description" in patch) {
      const problem = invalidParameters(params);
      if (problem) throw new Error(problem);
      const live = found(await findCatalog(Name), NAME);
      checkType(live, params.Type);
      const removed =
        state.Description !== undefined && params.Description === undefined;
      const version = unsetVersion(live, params, state.Parameters);
      try {
        await change(() =>
          athenaClient().updateDataCatalog({
            Name,
            Type: params.Type,
            Description:
              params.Description ?? (removed ? undefined : live.Description),
            Parameters: { ...params.Parameters, ...version },
          } as UpdateDataCatalogInput),
        );
      } catch (error) {
        throw explainUnsetSettings(error, version);
      }
    }
    if ("Tags" in patch) await setTags("datacatalog", Name, params.Tags ?? {});
  },

  delete: async ({ Name }, { Type }) => {
    const live = await findCatalog(Name);
    if (!live) return;
    checkType(live, Type);
    try {
      await athenaClient().deleteDataCatalog({ Name });
    } catch (error) {
      if (isMissing(error)) return;
      throw mapToStandardError(error);
    }
  },

  rejectChange: (_previous, desired, { replace }) =>
    replace || !desired ? undefined : invalidParameters(desired),
});

/**
 * Untested. Replacement is disabled. Registers a source of tables with Athena:
 * the Glue Data Catalog of an account, a Hive metastore, or a connector that
 * runs as a Lambda function. Create fails when a catalog has the name, and
 * deploy doesn't take it over. Delete leaves the data alone, and succeeds when
 * the catalog is already gone.
 *
 * Follows the blueprint `aws/athena/data-catalog` at version 1.0.0.
 */
export const AthenaDataCatalog = refuseCredentials(
  athenaDataCatalogOperations,
  {
    reason:
      "Notation would store it in its state. Keep it in AWS Secrets Manager, where the function of the connector can read it.",
  },
);

export type AthenaDataCatalogInstance = InstanceType<typeof AthenaDataCatalog>;

type LiveCatalog = NonNullable<GetDataCatalogOutput["DataCatalog"]>;

const findCatalog = async (Name: string): Promise<LiveCatalog | undefined> =>
  (await find(() => athenaClient().getDataCatalog({ Name })))?.DataCatalog;

/** A catalog of another type is one that someone else made with the name. */
function checkType(live: LiveCatalog, Type: CatalogType | undefined): void {
  if (Type === undefined || live.Type === Type) return;
  throw new ResourceDeletionRefusedError(
    `The data catalog ${live.Name} has the type ${live.Type} in Athena, not ${Type}, so someone made another one with the same name. Delete that one yourself if nobody needs it, then deploy again.`,
  );
}

/**
 * Returns the live parameters in the form of config. Athena stores `function` as
 * both of the other functions, and adds parameters such as `catalog`.
 */
function observedParameters(
  live: Record<string, string> | undefined,
  wanted: Parameters | undefined,
): Parameters {
  const actual = { ...live };
  if (
    wanted?.function !== undefined &&
    actual["metadata-function"] === actual["record-function"]
  ) {
    actual.function ??= actual["metadata-function"]!;
  }
  return Object.fromEntries(
    Object.keys(wanted ?? {}).flatMap((name) =>
      actual[name] === undefined ? [] : [[name, actual[name]]],
    ),
  );
}

/**
 * Returns the live `sdk-version` if config never had one. Athena derives the
 * other parameters that config can leave out.
 */
function unsetVersion(
  live: LiveCatalog,
  { Type, Parameters }: { Type?: CatalogType; Parameters: Parameters },
  previous: Partial<Parameters> | undefined,
): Parameters {
  const version = live.Parameters?.["sdk-version"];
  return Type === "HIVE" &&
    version &&
    Parameters["sdk-version"] === undefined &&
    previous?.["sdk-version"] === undefined
    ? { "sdk-version": version }
    : {};
}

const FORMS: Record<CatalogType, { sets: string[][]; optional: string[] }> = {
  GLUE: { sets: [["catalog-id"]], optional: [] },
  HIVE: { sets: [["metadata-function"]], optional: ["sdk-version"] },
  LAMBDA: {
    sets: [["function"], ["metadata-function", "record-function"]],
    optional: [],
  },
};

/** Why the parameters don't fit the type. */
function invalidParameters({
  Type,
  Parameters,
}: {
  Type?: CatalogType;
  Parameters?: Parameters;
}): string | undefined {
  const form = Type && FORMS[Type];
  // Another resource can set the parameters, and deploy checks them later.
  if (!form || !Parameters || isUnknownAfterApply(Parameters)) return undefined;
  const names = Object.keys(Parameters).filter(
    (name) => Parameters[name as keyof Parameters] !== undefined,
  );
  const fits = form.sets.some(
    (set) =>
      set.every((name) => names.includes(name)) &&
      names.every((name) => set.includes(name) || form.optional.includes(name)),
  );
  if (fits) return undefined;
  const expected = form.sets.map((set) => set.join(" and ")).join(", or ");
  return `Parameters of the type ${Type} need ${expected}${form.optional.length > 0 ? `, and can have ${form.optional.join(", ")}` : ""}. They are ${names.join(", ") || "empty"}.`;
}
