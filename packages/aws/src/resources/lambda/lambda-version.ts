// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetFunctionConfigurationOutput,
  ListVersionsByFunctionOutput,
} from "@notation/blueprints-aws-lambda";
import { lambdaClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { LambdaFunction } from "./lambda";

export type LambdaVersionKey = { FunctionName: string; Version: string };

export type LambdaVersionSchema = {
  Key: LambdaVersionKey;
  CreateParams: { FunctionName: string; Description?: string };
  UpdateParams: {};
  ReadResult: { FunctionArn: string; CodeSha256: string };
};

const lambdaVersion = resource<LambdaVersionSchema>({
  type: "aws/lambda/LambdaVersion",
  provider: "@notation/aws/resources",
  deletes: "published copy of the function's code and configuration",
  // Lambda deletes the versions with the function.
  blocksDeleteOf: [LambdaFunction.type],
});

const lambdaVersionSchema = lambdaVersion.defineSchema({
  /** The function to publish. */
  FunctionName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9-_]{1,64}$/,
        "Expected the name of a function, without an ARN, a version or an alias",
      ),
    ),
  },
  /** The number that Lambda gives the version, which it never uses again. */
  Version: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Without it, the version has the description of the function. */
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.maxLength(256)),
  },
  /** The ARN of the version, which ends with its number. */
  FunctionArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The hash of the version's code. */
  CodeSha256: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

// The versions that this process published. Two resources that publish the
// same change at once can get the same version, which only one of them can own.
const published = new Set<string>();

/**
 * A published copy of a Lambda function that never changes. Create publishes
 * the code and the configuration that the function has at that moment, and
 * fails if Lambda has a version of them already. Delete succeeds when the
 * version is already gone.
 *
 * Follows the blueprint `aws/lambda/version` at version 1.0.0.
 */
export const LambdaVersion = lambdaVersionSchema.defineOperations({
  // If nothing changed since the latest version, PublishVersion returns that
  // version. So create compares the result with the versions from before, and
  // doesn't take one over. The RevisionId makes Lambda refuse the call if
  // someone else publishes or changes the function after that list was read.
  create: async ({ FunctionName, Description }) => {
    const lambda = lambdaClient();
    const RevisionId = await settledRevision(FunctionName);
    const before = await versionNumbers(FunctionName);
    let output;
    try {
      output = await lambda.publishVersion({
        FunctionName,
        Description,
        RevisionId,
      });
    } catch (error) {
      const known = matchError(error, lambda.publishVersion);
      if (known?.code === "PreconditionFailedException") {
        throw new ResourceOperationPendingError(
          `The function ${FunctionName} changed while deploy published it`,
          { retryAfterMs: 1_000, cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
    const { Version, FunctionArn } = output;
    if (!isNumber(Version)) {
      throw new Error(
        `Lambda didn't return the number of the new version of ${FunctionName}. Check its versions before you deploy again.`,
      );
    }
    const identity = `${FunctionArn} ${Version}`;
    if (before.has(Version) || published.has(identity)) {
      throw new Error(
        `The current code and configuration of the function ${FunctionName} are already published as version ${Version}, and Notation can't confirm that this resource published it. Change the function before you publish another version. If an earlier deploy was interrupted, it may have made the version. Delete it and deploy again only if it is yours.`,
      );
    }
    published.add(identity);
    return { Version };
  },

  // The description is left out, because a difference in it would replace the
  // version. Lambda can't change it.
  read: async ({ FunctionName, Version }) => {
    const { State, StateReason, FunctionArn, CodeSha256 } =
      await getConfiguration(FunctionName, Version);
    if (State === "Deleting") {
      throw new ResourceNotFoundError("LambdaVersion is being deleted");
    }
    if (State === "Pending") {
      // With SnapStart, Lambda first takes a snapshot, which can take minutes.
      throw new ResourceOperationPendingError(
        `Waiting for version ${Version} of ${FunctionName} to become active`,
        { retryAfterMs: 10_000 },
      );
    }
    if (State === "Failed") {
      throw new Error(
        `Version ${Version} of the function ${FunctionName} can't run, because its initialization failed: ${StateReason}. Fix the function, remove this LambdaVersion from your code, and declare another one with a new ID.`,
      );
    }
    return { FunctionName, Version, FunctionArn, CodeSha256 };
  },

  delete: async ({ FunctionName, Version }) => {
    // Without a number, Lambda would delete the function and all its versions.
    if (!isNumber(Version)) {
      throw new Error(
        `Expected the number of a version of ${FunctionName}, but got ${Version}`,
      );
    }
    const lambda = lambdaClient();
    try {
      await lambda.deleteFunction({ FunctionName, Qualifier: Version });
    } catch (error) {
      const known = matchError(error, lambda.deleteFunction);
      if (known?.kind === "not found") return;
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `${(error as Error).message} Point each alias to another version first, also in its RoutingConfig.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this LambdaVersion would delete the published copy, and publish the code and configuration that the function has now. Declare another LambdaVersion with a new ID instead."
      : undefined,
});

export type LambdaVersionInstance = InstanceType<typeof LambdaVersion>;

const isNumber = (version: unknown): version is string =>
  typeof version === "string" && /^[1-9]\d*$/.test(version);

/** Reads a version, or the function itself without `Qualifier`. */
async function getConfiguration(
  FunctionName: string,
  Qualifier?: string,
): Promise<GetFunctionConfigurationOutput> {
  const lambda = lambdaClient();
  try {
    return await lambda.getFunctionConfiguration({ FunctionName, Qualifier });
  } catch (error) {
    const known = matchError(error, lambda.getFunctionConfiguration);
    if (known?.kind === "not found" && Qualifier) {
      throw new ResourceNotFoundError("LambdaVersion was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

/** The RevisionId of the function, once no change of it is in progress. */
async function settledRevision(FunctionName: string): Promise<string> {
  const { State, LastUpdateStatus, RevisionId } =
    await getConfiguration(FunctionName);
  if (State === "Pending" || LastUpdateStatus === "InProgress") {
    throw new ResourceOperationPendingError(
      `Waiting for the function ${FunctionName} before publishing it`,
      { retryAfterMs: 1_000 },
    );
  }
  return RevisionId;
}

/** The numbers of all versions of a function. */
async function versionNumbers(FunctionName: string): Promise<Set<string>> {
  const lambda = lambdaClient();
  const numbers = new Set<string>();
  let Marker: string | undefined;
  do {
    let page: ListVersionsByFunctionOutput;
    try {
      page = await lambda.listVersionsByFunction({ FunctionName, Marker });
    } catch (error) {
      const known = matchError(error, lambda.listVersionsByFunction);
      throw mapToStandardError(error, { known });
    }
    for (const { Version } of page.Versions) numbers.add(Version);
    Marker = page.NextMarker || undefined;
  } while (Marker);
  return numbers;
}
