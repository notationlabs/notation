// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { errorMetadata } from "@notation/blueprints-core";
import { awsPartition } from "@notation/utils";
import { region } from "src/resources/config";
import { Bucket } from "src/resources/s3/bucket";
import { orMissing } from "src/resources/utils/calls";
import { mapToCreatedError } from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { keepContext, waiting } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { accountId, s3ControlCalls } from "./calls";
import { s3ControlGlobalClient } from "./client";

const NAME = "S3ControlMultiRegionAccessPoint";

/**
 * How often create asks whether S3 has made the access point, in about 40
 * minutes. Deploy gives up after 30 attempts, and some are for the settings.
 */
const CREATE_ATTEMPTS = 20;

const bucketName = v.pipe(v.string(), v.minLength(3), v.maxLength(255));

const uniqueBuckets = <Entry extends { Bucket: string }>(entries: Entry[]) =>
  new Set(entries.map(({ Bucket }) => Bucket)).size === entries.length;

const regions = v.pipe(
  v.array(
    v.strictObject({
      Bucket: bucketName,
      /** The account of the bucket, if it is another one. */
      BucketAccountId: v.optional(accountId),
    }),
  ),
  v.minLength(1),
  v.maxLength(17),
  v.check(uniqueBuckets, "Expected each bucket once"),
);

const routes = v.pipe(
  v.array(
    v.strictObject({
      Bucket: bucketName,
      /** 100 sends requests to the bucket, and 0 sends none. */
      TrafficDialPercentage: v.picklist([0, 100]),
    }),
  ),
  v.minLength(1),
  v.maxLength(17),
  v.check(uniqueBuckets, "Expected each bucket once"),
);

const publicAccessBlock = v.strictObject({
  BlockPublicAcls: v.optional(v.boolean()),
  IgnorePublicAcls: v.optional(v.boolean()),
  BlockPublicPolicy: v.optional(v.boolean()),
  RestrictPublicBuckets: v.optional(v.boolean()),
});

export type S3ControlMultiRegionAccessPointKey = {
  AccountId: string;
  Name: string;
};

export type S3ControlMultiRegionAccessPointUpdateParams = {
  Policy?: PolicyDocument;
  Routes?: v.InferOutput<typeof routes>;
};

export type S3ControlMultiRegionAccessPointCreateParams =
  S3ControlMultiRegionAccessPointKey & {
    Regions: v.InferOutput<typeof regions>;
    PublicAccessBlock?: v.InferOutput<typeof publicAccessBlock>;
  } & S3ControlMultiRegionAccessPointUpdateParams;

export type S3ControlMultiRegionAccessPointSchema = {
  Key: S3ControlMultiRegionAccessPointKey;
  CreateParams: S3ControlMultiRegionAccessPointCreateParams;
  UpdateParams: S3ControlMultiRegionAccessPointUpdateParams;
  ReadResult: { Alias: string; Arn: string };
};

/**
 * Untested. Replacement is disabled. One global address for S3 buckets in
 * several regions, with its policy and its routes. S3 can take many minutes to
 * create or delete it. Create fails if the account has one with the name. AWS
 * never gives out a deleted alias again.
 *
 * Follows the blueprint `aws/s3-control/multi-region-access-point` at version
 * 1.0.0.
 */
export const S3ControlMultiRegionAccessPoint =
  resource<S3ControlMultiRegionAccessPointSchema>({
    type: "aws/s3-control/S3ControlMultiRegionAccessPoint",
    provider: "@notation/aws/resources/s3-control",
    deletes: "alias of the access point, which AWS never gives out again",
    untested: true,
    requireCreateResult: true,
    // S3 needs the access point to go before a bucket of it.
    blocksDeleteOf: [Bucket.type],
  })
    .defineSchema({
      AccountId: {
        propertyType: "param",
        presence: "required",
        secondaryKey: true,
        immutable: true,
        value: accountId,
      },
      Name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: v.pipe(
          v.string(),
          v.regex(
            /^[a-z0-9][-a-z0-9]{1,48}[a-z0-9]$/,
            "Expected 3 to 50 lowercase letters, digits and hyphens, with a letter or digit at both ends",
          ),
        ),
      },
      /** The buckets, each in another region. */
      Regions: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: regions,
        rejectReplace: () =>
          "AWS can't change the buckets of a Multi-Region Access Point. Set Regions back, or declare another access point with its own ID and Name.",
      },
      /** What S3 blocks of public access. S3 chooses the settings by default. */
      PublicAccessBlock: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: publicAccessBlock,
        rejectReplace: () =>
          "AWS can't change the PublicAccessBlock of a Multi-Region Access Point. Set it back, or declare another access point with its own ID and Name.",
      },
      /** The whole policy of the access point. */
      Policy: {
        propertyType: "param",
        presence: "optional",
        value: policyDocument(20_480),
      },
      /** Which buckets get requests. S3 uses each one by default. */
      Routes: { propertyType: "param", presence: "optional", value: routes },
      /** The name for requests, which AWS makes up. */
      Alias: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      Arn: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: (params, context) =>
        keepContext(context, () => create(params, context)),

      // Regions and PublicAccessBlock are left out, because S3 can't change
      // them.
      read: async (key, context, params) => {
        checkCreated(NAME, key.Name);
        const point = await readPoint(key);
        if (point.Status === "DELETING") throw notFound();
        if (point.Status === "CREATING" || !point.Alias) {
          throw waitingLong(`S3 to create ${key.Name}`, context);
        }
        const Arn = arnOf(key, point.Alias);
        const live = params?.Policy && (await readPolicy(key));
        const dials = params?.Routes && (await readDials(key, Arn));
        return {
          ...key,
          Alias: point.Alias,
          Arn,
          ...(params?.Policy && {
            Policy: live && observedPolicy(live, params.Policy),
          }),
          ...(params?.Routes && {
            Routes: params.Routes.flatMap(({ Bucket }) => {
              const TrafficDialPercentage = dials?.get(Bucket);
              return TrafficDialPercentage === undefined
                ? []
                : [
                    {
                      Bucket,
                      TrafficDialPercentage: TrafficDialPercentage as 0,
                    },
                  ];
            }),
          }),
        };
      },

      update: (key, patch, params, state, context) =>
        keepContext(context, async () => {
          checkPoint({ ...params, Regions: state.Regions });
          await configure(
            key,
            {
              Policy: "Policy" in patch ? params.Policy : undefined,
              Routes: "Routes" in patch ? params.Routes : undefined,
            },
            context,
          );
        }),

      delete: (key, _state, context) =>
        keepContext(context, () => remove(key, context)),

      rejectChange: (previous, desired) => {
        if (!desired || isUnknownAfterApply(desired)) return undefined;
        if (previous.Policy && !desired.Policy) {
          return "AWS can't remove the policy of a Multi-Region Access Point. Set a Policy with the access that you want to keep.";
        }
        const kept = desired.Routes?.map(({ Bucket }) => Bucket) ?? [];
        const removed = previous.Routes?.find(
          ({ Bucket }) => !kept.includes(Bucket),
        );
        return removed
          ? `S3 keeps the route of ${removed.Bucket} if Routes leaves it out. Set the TrafficDialPercentage that you want instead of removing it.`
          : wrongPoint(desired);
      },
    });

export type S3ControlMultiRegionAccessPointInstance = InstanceType<
  typeof S3ControlMultiRegionAccessPoint
>;

type Key = S3ControlMultiRegionAccessPointKey;
type Settings = S3ControlMultiRegionAccessPointUpdateParams;
type Context = ResourceOperationContext | undefined;

const notFound = () => new ResourceNotFoundError(`${NAME} was not found`);

/** Why the routes don't go with the buckets. */
function wrongPoint({
  Regions,
  Routes,
}: Settings & {
  Regions?: { Bucket: string }[];
}): string | undefined {
  if (!Array.isArray(Routes) || !Array.isArray(Regions)) return undefined;
  const buckets = Regions.map(({ Bucket }) => Bucket);
  // At plan, the name of a new bucket can be unknown.
  if (!buckets.every((name) => typeof name === "string")) return undefined;
  const other = Routes.find(
    ({ Bucket }) => typeof Bucket === "string" && !buckets.includes(Bucket),
  );
  if (other) {
    return `Routes has the bucket ${other.Bucket}, which isn't in Regions.`;
  }
  const closed = Routes.filter((route) => route.TrafficDialPercentage === 0);
  return closed.length === buckets.length
    ? "At least one bucket needs a TrafficDialPercentage of 100."
    : undefined;
}

function checkPoint(params: Parameters<typeof wrongPoint>[0]): void {
  const problem = wrongPoint(params);
  if (problem) throw new Error(problem);
}

async function create(
  params: S3ControlMultiRegionAccessPointCreateParams,
  context: Context,
): Promise<void> {
  const { AccountId, Name, Regions, PublicAccessBlock } = params;
  const key = { AccountId, Name };
  if (!createdKey(context)) {
    checkPoint(params);
    if (typeof context?.operation !== "string") {
      const operation = await start(key, { Regions, PublicAccessBlock });
      throw waitingLong(`S3 to create ${Name}`, context, { operation });
    }
    const { operation } = context;
    const result = await s3ControlCalls.createStatus(
      `S3 to create ${Name}`,
      context,
      () => readOperation(AccountId, operation),
    );
    if (result.failure) {
      throw new Error(
        result.code === "MultiRegionAccessPointAlreadyOwnedByYou"
          ? taken(Name)
          : `S3 couldn't create ${Name}: ${result.failure} If S3 shows a part of the access point, delete it there before you deploy again.`,
      );
    }
    if (!result.done && Number(context.waits ?? 0) < CREATE_ATTEMPTS) {
      throw waitingLong(`S3 to create ${Name}`, context);
    }
    // Deploy records the access point from here on.
    context = { ...context, waits: 0 };
  }
  await finishCreate(NAME, Name, context, (progress) =>
    configure(key, params, progress),
  );
}

/** Returns the token of the request, which takes S3 many minutes. */
async function start(
  { AccountId, Name }: Key,
  details: Pick<
    S3ControlMultiRegionAccessPointCreateParams,
    "Regions" | "PublicAccessBlock"
  >,
): Promise<string> {
  if (awsPartition(region()) !== "aws") {
    throw new Error(
      "Multi-Region Access Points are only in the standard AWS regions.",
    );
  }
  // S3 reports a name that is taken only long after the create.
  const live = await orMissing(readPoint({ AccountId, Name }));
  if (live) {
    throw new Error(
      live.Status === "DELETING"
        ? `S3 is still deleting a Multi-Region Access Point named ${Name}. Deploy again when it is gone.`
        : taken(Name),
    );
  }
  const { RequestTokenARN } = await s3ControlCalls.create(() =>
    s3ControlGlobalClient().createMultiRegionAccessPoint({
      AccountId,
      ClientToken: randomUUID(),
      Details: { Name, ...details },
    }),
  );
  if (!RequestTokenARN) {
    throw mapToCreatedError(
      new Error(`S3 returned no token for the create of ${Name}.`),
    );
  }
  return RequestTokenARN;
}

const taken = (Name: string) =>
  `The account already has a Multi-Region Access Point named ${Name}, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, look at the access point in S3. Delete it and deploy again only if it is yours. Otherwise choose another name.`;

/**
 * Sets the policy, and then the routes. Each waits until S3 uses it. The
 * context has what an earlier attempt did.
 */
async function configure(
  key: Key,
  { Policy, Routes }: Settings,
  context: Context,
): Promise<void> {
  const { AccountId, Name } = key;
  const point = await readPoint(key);
  if (point.Status === "CREATING" || !point.Alias) {
    throw waitingLong(`S3 to create ${Name}`, context);
  }
  if (Policy) {
    const reason = `S3 to use the policy of ${Name}`;
    const operation = context?.policyOperation;
    if (typeof operation !== "string") {
      const { RequestTokenARN } = await s3ControlCalls.change(() =>
        s3ControlGlobalClient().putMultiRegionAccessPointPolicy({
          AccountId,
          ClientToken: randomUUID(),
          Details: { Name, Policy: JSON.stringify(Policy) },
        }),
      );
      if (!RequestTokenARN) {
        throw new Error(`S3 returned no token for the policy of ${Name}.`);
      }
      throw waiting(reason, context, { policyOperation: RequestTokenARN });
    }
    const result = await readOperation(AccountId, operation);
    if (result.failure) {
      throw new Error(
        `S3 couldn't change the policy of ${Name}: ${result.failure}`,
      );
    }
    if (!result.done) throw waiting(reason, context);
  }
  if (Routes) {
    const Mrap = arnOf(key, point.Alias);
    const dials = await readDials(key, Mrap);
    const RouteUpdates = Routes.filter(
      (route) => dials.get(route.Bucket) !== route.TrafficDialPercentage,
    );
    if (RouteUpdates.length === 0) return;
    // In one call, because S3 refuses to leave no active bucket.
    if (!context?.routesSent) {
      await s3ControlCalls.change(() =>
        s3ControlGlobalClient().submitMultiRegionAccessPointRoutes({
          AccountId,
          Mrap,
          RouteUpdates,
        }),
      );
    }
    throw waiting(`S3 to use the routes of ${Name}`, context, {
      routesSent: true,
    });
  }
}

async function remove(key: Key, context: Context): Promise<void> {
  const { AccountId, Name } = key;
  const reason = `S3 to delete ${Name}`;
  const live = await orMissing(readPoint(key));
  if (!live) return;
  const operation = context?.operation;
  if (typeof operation === "string") {
    const { failure } = await readOperation(AccountId, operation);
    if (failure) throw new Error(`S3 couldn't delete ${Name}: ${failure}`);
  } else if (live.Status !== "DELETING") {
    const output = await s3ControlCalls.remove(
      () =>
        s3ControlGlobalClient().deleteMultiRegionAccessPoint({
          AccountId,
          ClientToken: randomUUID(),
          Details: { Name },
        }),
      "",
    );
    if (!output) return;
    throw waitingLong(reason, context, { operation: output.RequestTokenARN });
  }
  throw waitingLong(reason, context);
}

/**
 * Reads how far a request is. S3 answers with status 200 also for a request
 * that failed.
 */
async function readOperation(AccountId: string, RequestTokenARN: string) {
  const { AsyncOperation } = await s3ControlCalls.change(() =>
    s3ControlGlobalClient().describeMultiRegionAccessPointOperation({
      AccountId,
      RequestTokenARN,
    }),
  );
  const status = AsyncOperation?.RequestStatus;
  const details = AsyncOperation?.ResponseDetails?.ErrorDetails;
  const failed = Boolean(details?.Code) || status === "FAILED";
  return {
    done: status === "SUCCEEDED",
    code: details?.Code,
    failure: failed
      ? `${details?.Code ?? status}: ${details?.Message || "S3 gives no reason."}`
      : undefined,
  };
}

const arnOf = ({ AccountId }: Key, alias: string) =>
  `arn:aws:s3::${AccountId}:accesspoint/${alias}`;

async function readPoint({ AccountId, Name }: Key) {
  const { AccessPoint } = await s3ControlCalls.read(NAME, () =>
    s3ControlGlobalClient().getMultiRegionAccessPoint({ AccountId, Name }),
  );
  if (!AccessPoint) throw notFound();
  return AccessPoint;
}

/** Returns the policy in use, or null. The access point has to exist. */
async function readPolicy({
  AccountId,
  Name,
}: Key): Promise<PolicyDocument | null> {
  const output = await s3ControlCalls.change(async () => {
    try {
      return await s3ControlGlobalClient().getMultiRegionAccessPointPolicy({
        AccountId,
        Name,
      });
    } catch (error) {
      // AWS doesn't name the error for an access point without a policy.
      if (errorMetadata(error)?.status === 404) return undefined;
      throw error;
    }
  });
  return parsePolicy(output?.Policy?.Established?.Policy) ?? null;
}

/** Returns the dial of each bucket. */
async function readDials({ AccountId }: Key, Mrap: string) {
  const { Routes } = await s3ControlCalls.change(() =>
    s3ControlGlobalClient().getMultiRegionAccessPointRoutes({
      AccountId,
      Mrap,
    }),
  );
  return new Map(
    Routes?.map((route) => [route.Bucket, route.TrafficDialPercentage]),
  );
}
