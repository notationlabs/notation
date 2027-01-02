// Checking level: standard
import { matchError } from "@notation/blueprints-core";
import type {
  CreateFunctionInput,
  UpdateFunctionInput,
} from "@notation/blueprints-aws-cloudfront";
import { resource, ResourceDeletionRefusedError } from "@notation/resource";
import * as v from "valibot";
import { tagsValue } from "src/resources/tags";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, finishCreate } from "src/resources/utils/finish-create";
import {
  settingsOfOthers,
  withLiveMembers,
} from "src/resources/utils/live-members";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { tagList, type Tags } from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { cloudFrontClient } from "./client";
import { changedSince, readTags, setTags } from "./shared";

const values = (
  await optionalPackage(
    "cloudfront",
    () => import("@notation/blueprints-aws-cloudfront/function"),
  )
).values;

const functionConfigValue = v.pipe(
  v.strictObject({
    /**
     * What the function is for. It can be empty.
     *
     * Constraint: up to 128 characters
     */
    Comment: v.pipe(
      v.string(),
      v.check(
        (comment) => [...comment].length <= 128,
        "Expected at most 128 characters",
      ),
    ),
    /** The version of the JavaScript runtime. */
    Runtime: v.picklist(values["FunctionConfig.Runtime"]),
    /**
     * The key-value store that the function can read. A function can have one,
     * and needs the runtime `cloudfront-js-2.0` for it.
     */
    KeyValueStoreAssociations: v.optional(
      v.strictObject({
        Quantity: v.literal(1),
        Items: v.pipe(
          v.array(
            v.strictObject({
              /** The ARN of the store, such as the `ARN` output of a `CloudFrontKeyValueStore`. */
              KeyValueStoreARN: v.string(),
            }),
          ),
          v.length(1, "Expected one key-value store"),
        ),
      }),
    ),
  }),
  v.check(
    (config) =>
      config.KeyValueStoreAssociations === undefined ||
      config.Runtime === "cloudfront-js-2.0",
    "A key-value store needs the Runtime cloudfront-js-2.0",
  ),
);

type FunctionConfig = v.InferOutput<typeof functionConfigValue>;

export type CloudFrontFunctionKey = { Name: string };

export type CloudFrontFunctionUpdateParams = {
  FunctionConfig: FunctionConfig;
  FunctionCode: string;
  Tags?: Tags;
};

export type CloudFrontFunctionCreateParams = CloudFrontFunctionKey &
  CloudFrontFunctionUpdateParams;

export type CloudFrontFunctionSchema = {
  Key: CloudFrontFunctionKey;
  CreateParams: CloudFrontFunctionCreateParams;
  UpdateParams: CloudFrontFunctionUpdateParams;
  ReadResult: { Arn: string };
};

const NAME = "CloudFrontFunction";

const cloudFrontFunctionSchema = resource<CloudFrontFunctionSchema>({
  type: "aws/cloudfront/CloudFrontFunction",
  provider: "@notation/aws/resources/cloudfront",
  deletes: false,
  requireCreateResult: true,
  // Only a new name replaces a function, so both can exist.
  replaceCreatesFirst: true,
}).defineSchema({
  /**
   * The name of the function. A new name makes a new function.
   *
   * Constraint: 1 to 64 letters, digits, hyphens and underscores. Unique in
   * the account.
   */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9_-]{1,64}$/,
        "Expected 1 to 64 letters, digits, hyphens and underscores",
      ),
    ),
  },
  /** The comment, the runtime and the key-value store. */
  FunctionConfig: {
    propertyType: "param",
    presence: "required",
    value: functionConfigValue,
  },
  /**
   * The JavaScript code, which defines `handler(event)`. CloudFront accepts
   * code that doesn't compile.
   *
   * Constraint: 1 to 10,240 bytes
   */
  FunctionCode: {
    propertyType: "param",
    presence: "required",
    // Code often has a password or a token in it, so the state gets only a hash.
    sensitive: true,
    value: v.pipe(
      v.string(),
      v.minBytes(1, "Expected code"),
      v.maxBytes(10_240, "Expected at most 10,240 bytes"),
    ),
  },
  /**
   * The tags of the function.
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: tagsValue,
  },
  /** The ARN of the function, which a cache behavior of a distribution takes. */
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const cloudFrontFunction = cloudFrontFunctionSchema.defineOperations({
  create: async (params, context) => {
    const { Name } = params;
    // An earlier attempt has the ETag only if it made the function.
    let ETag = context?.etag as string | undefined;
    if (ETag === undefined) ETag = await createFunction(params);
    await finishCreate(NAME, Name, { ...context, etag: ETag }, () =>
      cloudFrontClient().publishFunction({ Name, IfMatch: ETag }),
    );
  },

  // Distributions run the LIVE copy, so deploy compares that one.
  read: async (key, _context, params) => {
    const { Name } = key;
    checkCreated(NAME, Name);
    const live = await orMissing(describeCopy(Name, "LIVE"));
    const copy = live ?? (await describeCopy(Name, "DEVELOPMENT"));
    const { FunctionConfig: config, FunctionMetadata } = copy.FunctionSummary;
    const Arn = FunctionMetadata.FunctionARN;
    return {
      ...key,
      FunctionConfig: onlyConfigured(
        config,
        params?.FunctionConfig,
      ) as FunctionConfig,
      // A function that was never published has no code that runs. Deploy takes
      // that for a change, and publishes it.
      FunctionCode: (live ? await readCode(Name) : null) as string,
      Tags: await readTags(NAME, Arn),
      Arn,
    };
  },

  update: async (key, patch, params, state) => {
    const { Name } = key;
    const draft = await describeCopy(Name, "DEVELOPMENT");
    if ("FunctionConfig" in patch || "FunctionCode" in patch) {
      // Someone can have changed the other copy without publishing it.
      const live = await orMissing(describeCopy(Name, "LIVE"));
      const config = configToSend(
        (live ?? draft).FunctionSummary.FunctionConfig as FunctionConfig,
        state.FunctionConfig,
        params.FunctionConfig,
      );
      await updateFunction(Name, draft.ETag, config, params);
    }
    if ("Tags" in patch) {
      const Arn = draft.FunctionSummary.FunctionMetadata.FunctionARN;
      await setTags(NAME, Arn, params.Tags ?? {});
    }
  },

  delete: async ({ Name }) => {
    const draft = await orMissing(describeCopy(Name, "DEVELOPMENT"));
    if (!draft) return;
    const cloudFront = cloudFrontClient();
    try {
      await cloudFront.deleteFunction({ Name, IfMatch: draft.ETag });
    } catch (error) {
      const known = matchError(error, cloudFront.deleteFunction);
      if (known?.kind === "not found") return;
      if (known?.code === "FunctionInUse") {
        throw new ResourceDeletionRefusedError(
          `CloudFront refused to delete the function ${Name}: ${(error as Error).message}. Remove the function from the cache behaviors of these distributions, then try again.`,
          { cause: error },
        );
      }
      throw (
        changedSince(error, `function ${Name}`) ??
        mapToStandardError(error, { known })
      );
    }
  },
});

/**
 * JavaScript that CloudFront runs at its edge locations for each request or
 * response of a cache behavior. Deploy publishes each change, so the
 * distributions that use the function get it at once. CloudFront refuses a name
 * that is taken, and refuses to delete a function that a distribution uses.
 *
 * Deploy compares the published copy with the config. An update overwrites a
 * change that someone saved but didn't publish. It keeps a key-value store that
 * the config leaves out, unless the runtime is `cloudfront-js-1.0`.
 *
 * Follows the blueprint `aws/cloudfront/function` at version 1.5.0.
 */
export const CloudFrontFunction = refuseCredentials(cloudFrontFunction, {
  reason:
    "CloudFront returns the code and the settings of a function as plain text, and an update needs all of them again. Put the value into a key-value store that the function reads.",
});

export type CloudFrontFunctionInstance = InstanceType<
  typeof CloudFrontFunction
>;

const describeCopy = (Name: string, Stage: "DEVELOPMENT" | "LIVE") =>
  readOrMissing(NAME, () =>
    cloudFrontClient().describeFunction({ Name, Stage }),
  );

async function readCode(Name: string): Promise<string> {
  const { FunctionCode } = await readOrMissing(NAME, () =>
    cloudFrontClient().getFunction({ Name, Stage: "LIVE" }),
  );
  return Buffer.from(FunctionCode).toString("utf8");
}

/** Makes the function and returns the ETag with which to publish it. */
async function createFunction(
  params: CloudFrontFunctionCreateParams,
): Promise<string> {
  const Items = tagList(params.Tags, "Key", "Value");
  try {
    const { ETag } = await cloudFrontClient().createFunction({
      Name: params.Name,
      FunctionConfig:
        params.FunctionConfig as CreateFunctionInput["FunctionConfig"],
      FunctionCode: Buffer.from(params.FunctionCode),
      Tags: Items && { Items },
    });
    return ETag;
  } catch (error) {
    const known = matchError(error);
    if (known?.kind !== "already exists") {
      throw mapToStandardCreateError(error, { known });
    }
    throw new Error(
      `CloudFront already has a function named ${params.Name}, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it. If it is yours and no distribution uses it, delete it and deploy again. Otherwise, choose another name.`,
      { cause: error },
    );
  }
}

/** The config with a key-value store that it never had, if the runtime can use it. */
function configToSend(
  live: FunctionConfig,
  previous: FunctionConfig | undefined,
  wanted: FunctionConfig,
): FunctionConfig {
  const config = withLiveMembers(live, previous, wanted) ?? wanted;
  return wanted.Runtime === "cloudfront-js-2.0"
    ? config
    : { ...config, KeyValueStoreAssociations: undefined };
}

async function updateFunction(
  Name: string,
  IfMatch: string,
  config: FunctionConfig,
  params: CloudFrontFunctionUpdateParams,
): Promise<void> {
  const cloudFront = cloudFrontClient();
  try {
    const { ETag } = await cloudFront.updateFunction({
      Name,
      IfMatch,
      FunctionConfig: config as UpdateFunctionInput["FunctionConfig"],
      FunctionCode: Buffer.from(params.FunctionCode),
    });
    // If this fails, the next read still finds the old LIVE copy.
    await cloudFront.publishFunction({ Name, IfMatch: ETag });
  } catch (error) {
    throw explainUnsetSettings(
      changedSince(error, `function ${Name}`) ?? mapToStandardError(error),
      settingsOfOthers(config, params.FunctionConfig, "FunctionConfig"),
    );
  }
}
